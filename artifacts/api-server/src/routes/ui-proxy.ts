import { Router, type IRouter, type Request } from "express";
import http from "node:http";
import querystring from "node:querystring";
import { requireAuth } from "../middleware/auth";
import { getRunningContainer, getSessionRow } from "../lib/docker/manager";
import { getLabByIdAsync } from "../lib/labs/registry";
import { logger } from "../lib/logger";

const router: IRouter = Router();

/**
 * Transparent HTTP proxy for service-based lab UIs (e.g. Jenkins).
 *
 * Route: /labs/:labId/ui/* → proxied to the container's published port.
 *
 * Jenkins is configured with --prefix=/jenkins so all its internal links
 * are /jenkins/... The proxy rewrites those to /api/labs/:labId/ui/jenkins/...
 * in HTML and JS responses and Location headers so in-page navigation stays
 * inside the iframe rather than breaking out to the Replit root.
 *
 * Key behaviours:
 *  - Accept-Encoding stripped from upstream request so Jenkins never gzips —
 *    gzipped bytes can't be string-replaced for path rewrites.
 *  - Location header rewrites handle both absolute (http://host/jenkins/...)
 *    and relative (/jenkins/...) forms.
 *  - Form POST bodies forwarded verbatim via req.rawBody (set by app.ts verify
 *    callback) so repeated/array keys are never dropped by re-encoding.
 *  - HTML, CSS, and JS responses rewritten; all other content types piped as-is.
 */
router.use("/labs/:labId/ui", requireAuth, async (req, res): Promise<void> => {
  const rawLabId = req.params.labId;
  const labId = Array.isArray(rawLabId) ? rawLabId[0] : rawLabId;
  if (!labId) {
    res.status(400).json({ error: "Lab ID is required" });
    return;
  }

  const lab = await getLabByIdAsync(labId);
  if (!lab?.ports?.[0]) {
    res.status(404).json({ error: "Lab has no UI port" });
    return;
  }

  const session = await getSessionRow(req.studentId, labId);
  if (session?.status !== "running") {
    res.status(503).json({ error: "Lab UI is still provisioning" });
    return;
  }

  const container = await getRunningContainer(req.studentId, labId);
  if (!container) {
    res.status(503).json({ error: "Lab session is not running" });
    return;
  }

  const info = await container.inspect();
  const containerPort = lab.ports[0];
  const bindings = (info.NetworkSettings.Ports as Record<string, { HostPort: string; HostIp?: string }[] | null>)[`${containerPort}/tcp`];
  const hostPort = bindings?.[0]?.HostPort;
  const networks = info.NetworkSettings.Networks as Record<string, { IPAddress?: string }> | undefined;
  const containerIp = Object.values(networks ?? {})
    .map((network) => network.IPAddress)
    .find((ip): ip is string => Boolean(ip));
  const dockerGateway = Object.values(networks ?? {})
    .map((network) => (network as { Gateway?: string }).Gateway)
    .find((ip): ip is string => Boolean(ip));
  const nodeIp = process.env.NODE_IP;

  // The API may run in a different container from the lab. In that layout,
  // localhost:<published-port> points back at the API container, not at the
  // Docker host where the lab port is published. In k3s, the API pod also
  // cannot always route to Docker's bridge IP, so try the node's host port
  // before falling back to the lab container IP and local development paths.
  if (!containerIp && !hostPort) {
    res.status(503).json({ error: "Container UI port is not available yet" });
    return;
  }

  // proxyPrefix is the path prefix the browser uses to reach this proxy.
  // All /jenkins/* links must be rewritten to go through this prefix.
  const proxyPrefix = `/api/labs/${labId}/ui`;
  const proxyJenkinsPrefix = `${proxyPrefix}/jenkins`;
  // A request to the bare proxy endpoint has no Jenkins prefix. Use the
  // configured service path instead of forwarding "/" to Jenkins, which
  // returns 404 when started with --prefix=/jenkins.
  const configuredUiPath = lab.uiPath
    ?? (lab.image.startsWith("jenkins/") ? "/jenkins/" : undefined);
  const upstreamPrefix = configuredUiPath?.replace(/\/+$/, "") || "";
  const rawRequestPath = req.url || "/";
  // Express normally strips the mounted router path, but some proxy setups
  // preserve it. Normalize both shapes before forwarding upstream.
  const normalizedRequestPath = rawRequestPath.startsWith(proxyPrefix)
    ? rawRequestPath.slice(proxyPrefix.length) || "/"
    : rawRequestPath;
  // Jenkins may redirect to the prefix without its trailing slash after login.
  // Keep the upstream context path canonical so /jenkins and /jenkins/ do not
  // land on different Jenkins routes.
  const requestPath = configuredUiPath &&
    (normalizedRequestPath === upstreamPrefix || normalizedRequestPath.startsWith(`${upstreamPrefix}?`))
     ? `${configuredUiPath}${normalizedRequestPath.slice(upstreamPrefix.length)}`
     : (!normalizedRequestPath || normalizedRequestPath === "/") && configuredUiPath
      ? configuredUiPath
       : normalizedRequestPath;
  // Jenkins occasionally emits root-relative links such as /job/... even
  // when it is running with --prefix=/jenkins. Normalize those escaped links
  // before forwarding so the upstream server does not return its own 404.
  const proxyPath = upstreamPrefix &&
    requestPath !== upstreamPrefix &&
    !requestPath.startsWith(`${upstreamPrefix}/`)
    ? `${upstreamPrefix}${requestPath.startsWith("/") ? requestPath : `/${requestPath}`}`
    : requestPath;
  // Some Jenkins image/runtime combinations ignore JENKINS_OPTS=--prefix and
  // serve at the root even though the lab definition requests /jenkins.
  // Keep the prefixed request as the primary path, but retry its equivalent
  // root path on a Jenkins 404 so login redirects and form posts still work.
  const rootFallbackPath = upstreamPrefix && proxyPath.startsWith(upstreamPrefix)
    ? (proxyPath.slice(upstreamPrefix.length) || "/")
    : undefined;
  const rewriteText = (text: string): string => {
    // Protect URLs that already point through this proxy before rewriting
    // Jenkins' own /jenkins references. Without this guard, a second pass
    // turns /api/labs/<id>/ui/jenkins into nested proxy paths.
    const marker = "__DEVLAB_JENKINS_PROXY_PATH__";
    const concatenatedSlashMarker = "__DEVLAB_CONCATENATED_ROOT_SLASH__";
    const staplerDataUrlMarker = "__DEVLAB_JENKINS_STAPLER_DATA_URL__";
    const protectedText = text
      .split(proxyJenkinsPrefix).join(marker)
      // bind.js appends data-url to a generated Stapler endpoint. Keep this
      // Jenkins-relative so it is not concatenated with the outer proxy URL.
      .replace(
        /((?:data-url|data-stapler-url)=["'`])\/jenkins(?=\/|["'`)\s?#]|$)/gi,
        `$1${staplerDataUrlMarker}`,
      )
      // Jenkins' JavaScript sometimes builds a relative URL in pieces:
      // `"job/" + parentName + "/api/json"`. The final slash is not a
      // root-relative URL and must not be rewritten into the outer proxy.
      .replace(/(\+\s*["'])\//g, `$1${concatenatedSlashMarker}`);
    const rewritten = protectedText
      // Rewrite Jenkins-prefixed URLs only when they are used as URL values.
      // A global replacement corrupts visible breadcrumbs and inline page data
      // on dynamic pages such as New Item.
      .replace(
        /(["'`=])\/jenkins(?=\/|["'`)\s?#]|$)/g,
        `$1${proxyJenkinsPrefix}`,
      )
      // Jenkins' dynamic configuration markup uses URL-valued attributes such
      // as data-proxy-url and helpURL. Keep those requests inside this proxy.
      .replace(
        /((?:data-proxy-url|helpURL)=["'`])\/jenkins(?=\/|["'`)\s?#]|$)/gi,
        `$1${proxyJenkinsPrefix}`,
      )
      // Some Jenkins responses already include the service mount used by
      // this app (/ui/jenkins). Treat it as the Jenkins context path rather
      // than adding the proxy prefix a second time.
      .replace(
        /(["'`=])\/ui\/jenkins(?=\/|["'`)\s?#]|$)/gi,
        `$1${proxyJenkinsPrefix}`,
      )
      // Keep root-relative Jenkins links inside the lab proxy too.
      .replace(
        /(["'`])\/(?!jenkins(?=\/|["']|$))(?!ui\/jenkins(?=\/|["']|$))(?!api\/labs\/)/g,
        `$1${proxyPrefix}${upstreamPrefix}/`,
      )
      // CSS url(/static/...) has no quote or equals sign before the slash.
      .replace(
        /url\(\s*\/(?!jenkins(?=\/|["')]|$))(?!ui\/jenkins(?=\/|["')]|$))(?!api\/labs\/)/g,
        `url(${proxyPrefix}${upstreamPrefix}/`,
      );
    return rewritten
      .split(marker).join(proxyJenkinsPrefix)
      .split(staplerDataUrlMarker).join("/jenkins")
      .split(concatenatedSlashMarker).join("/");
  };

  type ProxyTarget = { hostname: string; port: number; label: string };
  const targets: ProxyTarget[] = [];
  const addTarget = (target: ProxyTarget): void => {
    if (!targets.some((current) => current.hostname === target.hostname && current.port === target.port)) {
      targets.push(target);
    }
  };
  if (nodeIp && hostPort) {
    addTarget({ hostname: nodeIp, port: Number(hostPort), label: `node ${nodeIp}:${hostPort}` });
  }
  if (containerIp) {
    addTarget({ hostname: containerIp, port: containerPort, label: `container ${containerIp}:${containerPort}` });
  }
  if (dockerGateway && hostPort) {
    addTarget({ hostname: dockerGateway, port: Number(hostPort), label: `Docker gateway ${dockerGateway}:${hostPort}` });
  }
  if (hostPort) {
    addTarget({ hostname: "127.0.0.1", port: Number(hostPort), label: `host port ${hostPort}` });
  }
  const headers: Record<string, string | string[] | undefined> = { ...req.headers };
  headers["host"] = `localhost:${containerPort}`;
  headers["accept-encoding"] = "identity";
  delete (headers as Record<string, unknown>)["content-length"];
  delete (headers as Record<string, unknown>)["transfer-encoding"];

  const sendRequest = (
    targetIndex: number,
    requestTargetPath: string = proxyPath,
    allowRootFallback = true,
  ): void => {
    const target = targets[targetIndex];
    if (!target) {
      if (!res.headersSent) res.status(502).json({ error: "UI service is not reachable yet" });
      return;
    }

    const proxyReq = http.request(
      { hostname: target.hostname, port: target.port, path: requestTargetPath, method: req.method, headers },
      (proxyRes) => {
      if (
        allowRootFallback &&
        rootFallbackPath &&
        proxyRes.statusCode === 404 &&
        rootFallbackPath !== requestTargetPath
      ) {
        logger.info(
          { labId, requestPath: requestTargetPath, fallbackPath: rootFallbackPath, target: target.label },
          "UI proxy: retrying Jenkins request without configured prefix",
        );
        proxyRes.resume();
        sendRequest(targetIndex, rootFallbackPath, false);
        return;
      }

       if (proxyRes.statusCode === 404 && (req.method === "GET" || req.method === "POST")) {
         logger.warn(
           {
             labId,
             method: req.method,
             browserPath: req.url,
             upstreamPath: requestTargetPath,
             rootFallbackPath,
             target: target.label,
           },
           "UI proxy upstream returned 404",
         );
       }

      // Rewrite redirect Location headers so the browser stays inside our proxy.
      if (proxyRes.headers["location"]) {
        let location = proxyRes.headers["location"]
          // Absolute: strip scheme + host, keep path portion starting at /jenkins
          .replace(/^https?:\/\/[^/]+\/jenkins(?=\/|$)/, `${proxyPrefix}/jenkins`)
          // Relative: plain /jenkins/... path
          .replace(/^\/jenkins(?=\/|$)/, `${proxyPrefix}/jenkins`)
        // Root-relative Jenkins redirects can omit the configured prefix.
        if (
          location.startsWith("/") &&
          !location.startsWith(proxyPrefix) &&
          !location.startsWith("/jenkins")
        ) {
          location = `${proxyPrefix}${upstreamPrefix}${location}`;
        }
        // Canonicalize redirects to the bare Jenkins prefix after login.
        location = location.replace(
          new RegExp(`^${proxyJenkinsPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|\\?)`),
          `${proxyJenkinsPrefix}/`,
        );
        proxyRes.headers["location"] = location;
      }

      // Strip headers that prevent iframing.
      delete proxyRes.headers["x-frame-options"];
      delete proxyRes.headers["content-security-policy"];

      // Rewrite Set-Cookie Path so the browser sends session cookies on
      // subsequent requests through the /api/labs/:labId/ui/... prefix.
      const rawCookies = proxyRes.headers["set-cookie"];
      if (rawCookies) {
        proxyRes.headers["set-cookie"] = (rawCookies as string[]).map((c) =>
          c
            .replace(/; Path=\/jenkins(?=;|$)/gi, `; Path=${proxyPrefix}/jenkins`)
            .replace(/; Path=\/(?=;|$)/gi, `; Path=${proxyPrefix}/`),
        );
      }

      const contentType = proxyRes.headers["content-type"] ?? "";
       const isHtml = contentType.includes("text/html");
       const isCss  = contentType.includes("text/css");
       const isJs   = contentType.includes("javascript");
       const isJson = contentType.includes("application/json");

       if (isHtml || isCss || isJs || isJson) {
         // Buffer and rewrite text: replace every /jenkins occurrence with the
         // proxied path so in-page links and rootURL JS variable resolve correctly.
          // CSS also needs rewriting because Jenkins stylesheets contain root-relative
          // image/font URLs. Stapler's JSON responses can contain generated HTML
          // fragments with the same URLs, so they need the same treatment.
         // Because we stripped Accept-Encoding above, this is plain UTF-8 text.
        const chunks: Buffer[] = [];
        proxyRes.on("data", (c: Buffer) => chunks.push(c));
        proxyRes.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
           const rewritten = rewriteText(text);
          const outHeaders = { ...proxyRes.headers };
          delete outHeaders["content-length"]; // byte length changed after rewrite
          res.writeHead(proxyRes.statusCode ?? 200, outHeaders);
          res.end(rewritten);
        });
      } else {
        res.writeHead(proxyRes.statusCode ?? 200, proxyRes.headers);
        proxyRes.pipe(res);
      }
      },
    );

    proxyReq.setTimeout(3_000, () => proxyReq.destroy(new Error("UI proxy upstream connection timed out")));
    proxyReq.on("error", (err) => {
      logger.warn(
        { err, labId, studentId: req.studentId, target: target.label, proxyPath },
        "UI proxy upstream connection failed",
      );
      sendRequest(targetIndex + 1);
    });

    // Reconstruct the request body after Express parsed it. Prefer the raw
    // body so repeated form fields and Jenkins Stapler method invocations are
    // preserved exactly.
    const method = req.method.toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      const rawBody = (req as Request & { rawBody?: string | Buffer }).rawBody;
      const ct = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
      if (rawBody !== undefined) {
        // Jenkins Stapler invocations are JSON arrays sent with a custom
        // content type. Forward the exact bytes; re-encoding the parsed body
        // drops invocation arguments and leaves widgets such as Execute shell
        // and Log Rotation with empty placeholder rows.
        const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, "utf8");
        proxyReq.setHeader("content-length", body.length);
        proxyReq.write(body);
      } else if (Buffer.isBuffer(req.body)) {
        // express.raw() normally stores the same payload in rawBody, but keep
        // the parsed Buffer as a safe fallback for custom media types.
        proxyReq.setHeader("content-length", req.body.length);
        proxyReq.write(req.body);
      } else if (req.body && ct === "application/json") {
        const json = JSON.stringify(req.body);
        proxyReq.setHeader("content-length", Buffer.byteLength(json));
        proxyReq.write(json);
      } else if (req.body && typeof req.body === "object") {
        // Keep Jenkins' form-based dynamic widgets working even when a body
        // parser did not expose the original bytes.
        const form = querystring.stringify(
          req.body as Record<
            string,
            | string
            | number
            | bigint
            | boolean
            | readonly (string | number | bigint | boolean)[]
            | null
            | undefined
          >,
        );
        proxyReq.setHeader("content-length", Buffer.byteLength(form));
        proxyReq.write(form);
      }
    }
    proxyReq.end();
  };

  sendRequest(0);
});

export default router;
