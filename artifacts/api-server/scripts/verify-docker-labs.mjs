import { randomUUID } from "node:crypto";
import Docker from "dockerode";
import { labs } from "./audit-labs.mjs";

// One-command verifier for all 11 privileged Docker-in-Docker labs on a real VPS.
// Usage: pnpm --filter @workspace/api-server run verify:docker-labs [lab-id ...]
const docker = new Docker({ socketPath: "/var/run/docker.sock" });
const requested = new Set(process.argv.slice(2));
const dockerLabs = labs
  .filter(({ lab }) => lab.track === "docker" && lab.privileged)
  .filter(({ lab }) => !requested.size || requested.has(lab.id));

async function ensureImage(image) {
  try {
    await docker.getImage(image).inspect();
  } catch {
    console.log(`Pulling ${image}...`);
    const pull = await docker.pull(image);
    await new Promise((resolve, reject) =>
      docker.modem.followProgress(pull, (err) => (err ? reject(err) : resolve())),
    );
  }
}

async function exec(container, cmd, user = "root", cwd, timeoutMs = 120_000) {
  const execution = await container.exec({
    Cmd: cmd,
    User: user,
    WorkingDir: cwd,
    AttachStdout: true,
    AttachStderr: true,
  });
  const stream = await execution.start({ hijack: true, stdin: false });
  let output = "";
  stream.on("data", (chunk) => {
    if (output.length < 30_000) output += chunk.toString();
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stream.destroy();
      reject(new Error(`command timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);
    stream.on("end", () => { clearTimeout(timer); resolve(); });
    stream.on("error", (err) => { clearTimeout(timer); reject(err); });
  });
  return { code: (await execution.inspect()).ExitCode, output };
}

// Step 1: Probe whether this Docker host allows privileged containers.
await ensureImage("alpine:latest");
let probe;
try {
  probe = await docker.createContainer({
    Image: "alpine:latest",
    name: `linuxlabs-priv-probe-${randomUUID()}`,
    Cmd: ["sh", "-c", "mkdir -p /tmp/s && mount -t sysfs sysfs /tmp/s && umount /tmp/s"],
    Labels: { "linuxlabs.audit": "true" },
    HostConfig: { Privileged: true, AutoRemove: false },
  });
  await probe.start();
  const wait = await probe.wait();
  if (wait.StatusCode !== 0) throw new Error(`probe exited with status ${wait.StatusCode}`);
} catch (error) {
  console.error("HOST NOT ELIGIBLE: This Docker host rejects privileged containers required by Docker-in-Docker labs.");
  console.error(`Details: ${error.message}`);
  console.error("Run this script on your real Linux VPS (where installer/setup-server.sh confirms privileged support).");
  process.exitCode = 2;
  if (probe) await probe.remove({ force: true }).catch(() => {});
  process.exit();
} finally {
  if (probe) await probe.remove({ force: true }).catch(() => {});
}

console.log(`Privileged container probe passed. Verifying ${dockerLabs.length} Docker labs...\n`);

const results = [];
for (const { lab } of dockerLabs) {
  let container;
  try {
    await ensureImage(lab.image);
    container = await docker.createContainer({
      Image: lab.image,
      name: `linuxlabs-docker-verify-${randomUUID()}`,
      ...(lab.entrypoint ? { Entrypoint: lab.entrypoint, Cmd: [] } : { Cmd: ["sleep", "infinity"] }),
      ...(lab.env ? { Env: lab.env } : {}),
      Labels: { "linuxlabs.audit": "true" },
      HostConfig: {
        Privileged: true,
        Init: true,
        Memory: 1024 * 1024 * 1024,
        NanoCpus: 1_000_000_000,
        PidsLimit: 1024,
      },
    });
    await container.start();

    const setup = await exec(container, [lab.shell ?? "sh", "-lc", lab.setupScript], "root", undefined, 150_000);
    if (setup.code !== 0) throw new Error(`setup failed (exit ${setup.code}): ${setup.output.slice(-500)}`);

    const daemonCheck = await exec(container, ["sh", "-lc", "docker info >/dev/null 2>&1 && echo DOCKER_OK"]);
    if (daemonCheck.code !== 0 || !daemonCheck.output.includes("DOCKER_OK")) {
      throw new Error("inner dockerd did not become ready after setupScript");
    }

    for (const terminal of lab.terminals) {
      const termCheck = await exec(container, ["sh", "-lc", `cd ${JSON.stringify(terminal.cwd)} && id -u`], terminal.user);
      if (termCheck.code !== 0) throw new Error(`terminal ${terminal.name}: ${termCheck.output.slice(-200)}`);
    }

    const verify = await exec(container, [lab.shell ?? "sh", "-lc", lab.verifyScript], "root", lab.terminals[0]?.cwd);
    const checks = [...verify.output.matchAll(/CHECK:([\w-]+):(PASS|FAIL):/g)];
    const reported = new Set(checks.map((m) => m[1]));
    const missing = lab.tasks.filter((t) => !reported.has(t.id));
    if (missing.length) throw new Error(`missing grader checks: ${missing.map((t) => t.id).join(", ")}`);
    if (checks.every((c) => c[2] === "PASS")) throw new Error("all tasks passed before student work");

    results.push({ id: lab.id, status: "PASS", checks: reported.size });
  } catch (error) {
    results.push({ id: lab.id, status: "FAIL", reason: error.message });
  } finally {
    if (container) await container.remove({ force: true }).catch(() => {});
  }
  const latest = results.at(-1);
  console.log(`${latest.status}  ${latest.id}${latest.reason ? ` — ${latest.reason}` : ` (${latest.checks} checks)`}`);
}

const passed = results.filter((r) => r.status === "PASS").length;
const failed = results.length - passed;
console.log(`\nSummary: ${passed}/${results.length} Docker labs passed, ${failed} failed.`);
if (failed > 0) process.exitCode = 1;
