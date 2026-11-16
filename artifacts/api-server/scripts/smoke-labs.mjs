import { randomUUID } from "node:crypto";
import Docker from "dockerode";
import { labs } from "./audit-labs.mjs";

// Real disposable containers, without touching students, progress, or existing sandboxes.
// This is a startup/grader smoke check, not proof that every documented solution works.
const docker = new Docker({ socketPath: "/var/run/docker.sock" });
const requested = new Set(process.argv.slice(2));
const selected = labs.filter(({ lab }) => !requested.size || requested.has(lab.id));
const results = [];
async function exec(container, cmd, user = "root", cwd) {
  const execution = await container.exec({ Cmd: cmd, User: user, WorkingDir: cwd, AttachStdout: true, AttachStderr: true });
  const stream = await execution.start({ hijack: true, stdin: false });
  let output = "";
  stream.on("data", (data) => { if (output.length < 30_000) output += data.toString(); });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { stream.destroy(); reject(new Error("command exceeded 180 seconds")); }, 180_000);
    stream.on("end", () => { clearTimeout(timer); resolve(); });
    stream.on("error", (error) => { clearTimeout(timer); reject(error); });
  });
  return { code: (await execution.inspect()).ExitCode, output };
}
for (const { lab } of selected) {
  if (lab.privileged || lab.useImageCmd || lab.track === "kubernetes") {
    results.push({ id: lab.id, status: "SKIP", reason: lab.privileged ? "privileged host required" : lab.track === "kubernetes" ? "simulated cluster; not a real-cluster test" : "service-image test requires app readiness/proxy flow" });
    continue;
  }
  let container;
  try {
    try { await docker.getImage(lab.image).inspect(); }
    catch {
      const pull = await docker.pull(lab.image);
      await new Promise((resolve, reject) => docker.modem.followProgress(pull, (error) => error ? reject(error) : resolve()));
    }
    container = await docker.createContainer({
      Image: lab.image,
      name: `linuxlabs-audit-${randomUUID()}`,
      ...(lab.entrypoint ? { Entrypoint: lab.entrypoint, Cmd: [] } : { Cmd: ["sleep", "infinity"] }),
      ...(lab.env ? { Env: lab.env } : {}),
      Labels: { "linuxlabs.audit": "true" },
      HostConfig: { Init: true, Memory: 384 * 1024 * 1024, NanoCpus: 1_000_000_000, PidsLimit: 256 },
    });
    await container.start();
    const setup = await exec(container, [lab.shell ?? "sh", "-lc", lab.setupScript]);
    if (setup.code !== 0) throw new Error(`setup exited ${setup.code}: ${setup.output.slice(-700)}`);
    for (const terminal of lab.terminals) {
      const check = await exec(container, ["sh", "-lc", `cd ${JSON.stringify(terminal.cwd)} && id -u`], terminal.user);
      if (check.code !== 0) throw new Error(`terminal ${terminal.name}: ${check.output.slice(-300)}`);
    }
    const verify = await exec(container, [lab.shell ?? "sh", "-lc", lab.verifyScript], "root", lab.terminals[0]?.cwd);
    const checks = [...verify.output.matchAll(/CHECK:([\w-]+):(PASS|FAIL):/g)];
    const ids = new Set(checks.map((match) => match[1]));
    const missing = lab.tasks.filter((task) => !ids.has(task.id));
    if (missing.length) throw new Error(`grader omitted tasks: ${missing.map((task) => task.id).join(", ")}; ${verify.output.slice(-500)}`);
    if (checks.every((check) => check[2] === "PASS")) throw new Error("all tasks passed before student work");
    results.push({ id: lab.id, status: "PASS", checks: ids.size });
  } catch (error) {
    results.push({ id: lab.id, status: "FAIL", reason: error.message });
  } finally {
    if (container) await container.remove({ force: true }).catch(() => {});
  }
  console.log(JSON.stringify(results.at(-1)));
}
console.log(JSON.stringify({ summary: results.reduce((counts, row) => ({ ...counts, [row.status]: (counts[row.status] ?? 0) + 1 }), {}), skipped: results.filter((row) => row.status === "SKIP") }));
if (results.some((row) => row.status === "FAIL")) process.exitCode = 1;
