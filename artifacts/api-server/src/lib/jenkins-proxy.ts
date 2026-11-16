/** Keep Jenkins links inside the lab without changing JavaScript path fragments. */
export function rewriteJenkinsText(text: string, proxyPrefix: string, upstreamPrefix: string): string {
  const proxyJenkinsPrefix = `${proxyPrefix}/jenkins`;
  const marker = "__DEVLAB_JENKINS_PROXY_PATH__";
  const concatenatedSlashMarker = "__DEVLAB_CONCATENATED_ROOT_SLASH__";
  const staplerDataUrlMarker = "__DEVLAB_JENKINS_STAPLER_DATA_URL__";
  const protectedText = text
    .split(proxyJenkinsPrefix).join(marker)
    .replace(
      /((?:data-url|data-stapler-url)=["'`])\/jenkins(?=\/|["'`)\s?#]|$)/gi,
      `$1${staplerDataUrlMarker}`,
    )
    .replace(/(\+\s*["'])\//g, `$1${concatenatedSlashMarker}`);
  const rewritten = protectedText
    .replace(/(["'`])\/jenkins(?=\/|["'`)\s?#]|$)/g, `$1${proxyJenkinsPrefix}`)
    .replace(
      /((?:data-proxy-url|helpURL)=["'`])\/jenkins(?=\/|["'`)\s?#]|$)/gi,
      `$1${proxyJenkinsPrefix}`,
    )
    .replace(/(["'`])\/ui\/jenkins(?=\/|["'`)\s?#]|$)/gi, `$1${proxyJenkinsPrefix}`)
    // Jenkins.get(), baseUrl + "/...", startsWith("/") and split("/")
    // need their original fragments. Only HTML URL attributes are links.
    // The optional backslash handles markup inside JSON Stapler responses.
    .replace(
      /((?:\b(?:href|src|action|poster|helpURL)|\bdata-[\w-]*url)=\\?["'`])\/(?!jenkins(?=\/|["']|$))(?!ui\/jenkins(?=\/|["']|$))(?!api\/labs\/)/gi,
      `$1${proxyPrefix}${upstreamPrefix}/`,
    )
    .replace(
      /url\(\s*\/(?!jenkins(?=\/|["')]|$))(?!ui\/jenkins(?=\/|["')]|$))(?!api\/labs\/)/g,
      `url(${proxyPrefix}${upstreamPrefix}/`,
    );
  return rewritten
    .split(marker).join(proxyJenkinsPrefix)
    .split(staplerDataUrlMarker).join("/jenkins")
    .split(concatenatedSlashMarker).join("/")
    // Jenkins caches these scripts for a year. Do not reuse a browser's
    // previously corrupted proxy response after deploying this fix.
    .replace(
      /(<script\b[^>]*\bsrc=["'])(\/api\/labs\/[^"']+)(["'])/gi,
      (_match, before: string, url: string, after: string) =>
        `${before}${url}${/[?&](?:amp;)?__lab_proxy=/.test(url) ? "" : `${url.includes("?") ? "&amp;" : "?"}__lab_proxy=2`}${after}`,
    );
}

/**
 * A preview may prepend a script before <html>. The browser then creates its
 * own head and ignores attributes on Jenkins' later <head> token. Restore them
 * before Jenkins reads its root URL and CSRF crumb; do not bypass CSRF checks.
 */
export function preserveJenkinsHead(html: string): string {
  return html.replace(/<head\b(?:[^>"']|"[^"]*"|'[^']*')*>/i, (head) => {
    const encodedHead = JSON.stringify(head).replace(/</g, "\\u003c");
    return `${head}<script data-lab-jenkins-head>
{const source=new DOMParser().parseFromString(${encodedHead}+"</head>","text/html").head;
for(const attr of source.attributes)document.head.setAttribute(attr.name,attr.value);}
</script>`;
  });
}
