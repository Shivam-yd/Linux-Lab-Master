// Live integration check. Creates and deletes its own account and Jenkins sandbox.
// Seeds real Jenkins jobs through its XML API, then checks actual builds,
// proxied console/artifact URLs and the four advanced lessons' real graders.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import Docker from "dockerode";
import YAML from "yaml";
import { build } from "esbuild";

const compiled = await build({ entryPoints: [new URL("../src/lib/jenkins-verifier.ts", import.meta.url).pathname], bundle: true, write: false, platform: "node", format: "esm" });
const { runJenkinsVerifier } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].contents).toString("base64")}`);

assert.ok(process.env.REPLIT_DEV_DOMAIN, "Run against the development app only");
const base = `https://${process.env.REPLIT_DEV_DOMAIN}`;
const labId = "jenkins-gui-parameterized-build";
const proxy = `/api/labs/${labId}/ui/jenkins`;
const cookies = new Map();
const authorization = `Basic ${Buffer.from("admin:admin").toString("base64")}`;
const pause = () => new Promise(resolve => setTimeout(resolve, 1000));
const check = (res, label) => assert.ok(res.ok || res.status === 302, `${label}: HTTP ${res.status}`);
const json = body => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
async function request(path, options = {}) {
  const res = await fetch(base + path, {
    ...options, redirect: "manual", signal: AbortSignal.timeout(15000),
    headers: { Origin: base, Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "), ...options.headers },
  });
  for (const c of res.headers.getSetCookie()) {
    const pair = c.split(";")[0], index = pair.indexOf("=");
    cookies.set(pair.slice(0, index), pair.slice(index + 1));
  }
  return res;
}

const cases = [
  { file: "l1-07-gui-parameterized-build.yaml", name: "greet-job", command: 'echo "$GREETING"', text: "Hello World",
    properties: "<hudson.model.ParametersDefinitionProperty><parameterDefinitions><hudson.model.StringParameterDefinition><name>GREETING</name><defaultValue>Hello World</defaultValue></hudson.model.StringParameterDefinition></parameterDefinitions></hudson.model.ParametersDefinitionProperty>", parameter: true },
  { file: "l1-08-gui-scheduled-build.yaml", name: "scheduled-health-check", command: 'echo "Scheduled health check completed"', text: "Scheduled health check completed",
    triggers: "<hudson.triggers.TimerTrigger><spec>H/15 * * * *</spec></hudson.triggers.TimerTrigger>" },
  { file: "l1-09-gui-artifacts.yaml", name: "release-report", command: "mkdir -p build && printf '%s\\n' 'Release report: ready' > build/release-notes.txt", text: "SUCCESS",
    publishers: "<hudson.tasks.ArtifactArchiver><artifacts>build/release-notes.txt</artifacts><allowEmptyArchive>false</allowEmptyArchive><defaultExcludes>true</defaultExcludes><caseSensitive>true</caseSensitive><followSymlinks>true</followSymlinks></hudson.tasks.ArtifactArchiver>", artifact: true },
  { file: "l1-10-gui-build-retention.yaml", name: "retention-demo", command: 'echo "Retention policy check passed"', text: "Retention policy check passed",
    properties: '<jenkins.model.BuildDiscarderProperty><strategy class="hudson.tasks.LogRotator"><daysToKeep>-1</daysToKeep><numToKeep>5</numToKeep><artifactDaysToKeep>-1</artifactDaysToKeep><artifactNumToKeep>-1</artifactNumToKeep></strategy></jenkins.model.BuildDiscarderProperty>' },
  { file: "l1-11-gui-env-vars.yaml", name: "env-inspector", command: 'echo "JOB=$JOB_NAME BUILD=$BUILD_NUMBER WS=$WORKSPACE"', text: "JOB=env-inspector BUILD=1 WS=/" },
  { file: "l1-12-gui-workspace-files.yaml", name: "workspace-builder", command: 'mkdir -p dist && printf "job=%s\\nbuild=%s\\n" "$JOB_NAME" "$BUILD_NUMBER" > dist/build-info.txt && cat dist/build-info.txt', text: "job=workspace-builder" },
];
const escapeXml = s => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
let signedIn = false;
try {
  const signup = await request("/api/auth/sign-up/email", json({
    name: "Disposable Jenkins regression", email: `jenkins-check-${randomUUID()}@example.invalid`, password: `Qa-${randomUUID()}!`,
  }));
  check(signup, "Signup");
  signedIn = true;
  const { user } = await signup.json();
  check(await request("/api/account/plan", json({ plan: "devops-pro" })), "Plan");
  check(await request(`/api/labs/${labId}/session`, { method: "POST" }), "Start");
  let ready = false;
  for (let i = 0; i < 120; i++) {
    const state = await (await request(`/api/labs/${labId}/session`)).json();
    if (state.status === "running") { ready = true; break; }
    if (state.status === "error") throw Error(state.errorMessage);
    await pause();
  }
  assert.ok(ready, "Jenkins readiness timeout");
  const docker = new Docker();
  const containers = await docker.listContainers({ filters: JSON.stringify({ label: [`studentId=${user.id}`, `labId=${labId}`] }) });
  assert.equal(containers.length, 1);
  const container = docker.getContainer(containers[0].Id);
  const info = await container.inspect();
  const ip = Object.values(info.NetworkSettings.Networks).find(n => n.IPAddress).IPAddress;
  const upstream = `http://${ip}:8080/jenkins`;
  // Crumbs are bound to the session AND client route; get a separate crumb
  // for direct API seeding rather than reusing a reverse-proxy session.
  const crumbRes = await fetch(`${upstream}/crumbIssuer/api/json`, { headers: { authorization } });
  check(crumbRes, "Jenkins crumb");
  const crumb = await crumbRes.json();
  const headers = { authorization, [crumb.crumbRequestField]: crumb.crumb,
    Cookie: crumbRes.headers.getSetCookie().map(c => c.split(";")[0]).join("; ") };
  for (const c of cases) {
    const config = `<project><description>Disposable regression</description><keepDependencies>false</keepDependencies><properties>${c.properties || ""}</properties><scm class="hudson.scm.NullSCM"/><canRoam>true</canRoam><disabled>false</disabled><triggers>${c.triggers || ""}</triggers><builders><hudson.tasks.Shell><command>${escapeXml(c.command)}</command></hudson.tasks.Shell></builders><publishers>${c.publishers || ""}</publishers><buildWrappers/></project>`;
    check(await fetch(`${upstream}/createItem?name=${c.name}`, {
      method: "POST", headers: { ...headers, "Content-Type": "application/xml" }, body: config,
    }), `${c.name} configuration`);
    for (const path of [`/job/${c.name}/`, `/job/${c.name}/configure`]) {
      check(await request(proxy + path, { headers: { authorization } }), path);
    }
    check(await fetch(`${upstream}/job/${c.name}/${c.parameter ? "buildWithParameters" : "build"}`, {
      method: "POST", headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded" },
      body: c.parameter ? "GREETING=Hello+World" : "",
    }), `${c.name} build`);
    let success = false;
    for (let i = 0; i < 30; i++) {
      const res = await request(`${proxy}/job/${c.name}/lastBuild/api/json`, { headers: { authorization } });
      if (res.ok) {
        const data = await res.json();
        if (data.result === "SUCCESS") { success = true; break; }
        if (data.result) throw Error(`${c.name}: ${data.result}`);
      }
      await pause();
    }
    assert.ok(success, `${c.name} build timeout`);
    for (const endpoint of ["console", "consoleFull", "consoleText"]) {
      const res = await request(`${proxy}/job/${c.name}/1/${endpoint}`, { headers: { authorization } });
      check(res, `${c.name} ${endpoint}`);
      assert.ok((await res.text()).includes(c.text), `${c.name} ${endpoint}: expected output missing`);
    }
    if (c.artifact) {
      const res = await request(`${proxy}/job/${c.name}/1/artifact/build/release-notes.txt`, { headers: { authorization } });
      check(res, "Archived report URL");
      assert.equal((await res.text()).trim(), "Release report: ready");
    }
    const lab = YAML.parse(readFileSync(new URL(`../../../labs/jenkins/${c.file}`, import.meta.url), "utf8"));
    const { exitCode, output } = await runJenkinsVerifier([upstream], lab.verifyScript);
    assert.equal(exitCode, 0, output);
    for (const task of lab.tasks) assert.ok(output.includes(`CHECK:${task.id}:PASS:`), `${c.name}: failed ${task.id}`);
    assert.ok(!output.includes(":FAIL:"), `${c.name}: grader failure`);
    console.log(`PASS ${lab.id}: real build, console/consoleFull URLs${c.artifact ? ", archived download" : ""}, all objectives`);
  }
  const verified = await request(`/api/labs/${labId}/verify`, { method: "POST" });
  check(verified, "Verify integration");
  assert.equal((await verified.json()).passed, true);
  console.log("PASS integrated grading and sandbox auto-cleanup");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (signedIn) {
    await request(`/api/labs/${labId}/session`, { method: "DELETE" });
    const deleted = await request("/api/account", { method: "DELETE" });
    console.log(`Temporary account cleanup: HTTP ${deleted.status}`);
  }
}
