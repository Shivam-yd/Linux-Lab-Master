import { randomUUID } from "node:crypto";

/** Run the unchanged shell grader inside the student's actual Jenkins JVM. */
export async function runJenkinsVerifier(urls: string[], script: string): Promise<{ exitCode: number; output: string }> {
  const authorization = `Basic ${Buffer.from("admin:admin").toString("base64")}`;
  let base = "";
  let response: Response | undefined;
  for (const url of urls) {
    try {
      response = await fetch(`${url}/crumbIssuer/api/json`, {
        headers: { authorization }, signal: AbortSignal.timeout(3000),
      });
      base = url;
      break;
    } catch { /* Try the next private Docker network route. */ }
  }
  if (!response?.ok) throw new Error(`Jenkins verification could not authenticate${response ? ` (HTTP ${response.status})` : ""}. Your work has been preserved.`);
  const crumb = await response.json() as { crumbRequestField: string; crumb: string };
  const marker = `LAB_VERIFY_${randomUUID().replaceAll("-", "")}`;
  // Run as Jenkins' existing non-root user, with a bounded child process and
  // bounded output. No Docker socket, privilege change or fake check results.
  const groovy = `
def script = new String('${Buffer.from(script).toString("base64")}'.decodeBase64(), "UTF-8")
def process = new ProcessBuilder("/usr/bin/timeout", "25s", "/bin/bash", "-lc", script)
  .directory(new File("/var/jenkins_home")).redirectErrorStream(true).start()
def output = process.inputStream.readNBytes(2097153)
if (output.length > 2097152) { process.destroyForcibly(); throw new IOException("Verification output limit exceeded") }
def code = process.waitFor()
print new String(output, "UTF-8")
println "\\n${marker}:" + code
`;
  const result = await fetch(`${base}/scriptText`, {
    method: "POST",
    signal: AbortSignal.timeout(30_000),
    headers: {
      authorization,
      Cookie: response.headers.getSetCookie().map(cookie => cookie.split(";")[0]).join("; "),
      [crumb.crumbRequestField]: crumb.crumb,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ script: groovy }),
  });
  if (!result.ok) throw new Error(`Jenkins verification failed (HTTP ${result.status}). Your work has been preserved.`);
  const text = await result.text();
  const boundary = text.lastIndexOf(`\n${marker}:`);
  const exitCode = Number(text.slice(boundary + marker.length + 2).trim());
  if (boundary < 0 || !Number.isInteger(exitCode)) throw new Error("Jenkins did not finish verification. Your work has been preserved.");
  return { exitCode, output: text.slice(0, boundary) };
}
