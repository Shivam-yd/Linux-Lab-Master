import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { build } from "esbuild";
import YAML from "yaml";

// Run from any directory: node artifacts/api-server/scripts/audit-labs.mjs
const root = fileURLToPath(new URL("../../../", import.meta.url));
const labDir = path.join(root, "artifacts/api-server/src/lib/labs");
export const labs = [];
async function readLabs(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) await readLabs(file);
    else if (file.endsWith(".yaml")) {
      labs.push({ source: path.relative(root, file), lab: YAML.parse(await readFile(file, "utf8")) });
    }
  }
}
await readLabs(path.join(root, "labs"));
const registry = await readFile(path.join(labDir, "registry.ts"), "utf8");
const imports = [...registry.matchAll(/import \{ (\w+) \} from "(\.\/[^"]+)";/g)];
const compiled = await build({
  stdin: {
    contents: `${imports.map(([line]) => line).join("\n")}\nexport default [${imports.map(([, name]) => name).join(",")}];`,
    resolveDir: labDir,
    loader: "ts",
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
});
const builtins = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].contents).toString("base64")}`);
for (const lab of builtins.default) labs.push({ source: `built-in:${lab.id}`, lab });

const ids = new Set();
const errors = [];
const warnings = [];
for (const { source, lab } of labs) {
  const fail = (message) => errors.push(`${source}: ${message}`);
  for (const key of ["id", "title", "track", "level", "category", "difficulty", "summary", "estimatedMinutes", "order", "objectives", "instructions", "tasks", "image", "terminals", "setupScript", "verifyScript"]) {
    if (lab[key] == null || lab[key] === "" || (Array.isArray(lab[key]) && !lab[key].length)) fail(`missing ${key}`);
  }
  if (ids.has(lab.id)) fail(`duplicate ID ${lab.id}`);
  ids.add(lab.id);
  const tasks = new Set(lab.tasks.map((task) => task.id));
  if (tasks.size !== lab.tasks.length) fail("duplicate task ID");
  const checks = [...lab.verifyScript.matchAll(/CHECK:([\w-]+):(PASS|FAIL):/g)];
  for (const id of tasks) {
    for (const state of ["PASS", "FAIL"]) {
      if (!checks.some((check) => check[1] === id && check[2] === state)) fail(`missing ${state} check for ${id}`);
    }
  }
  for (const [, id] of checks) if (!tasks.has(id)) fail(`unknown check ${id}`);
  for (const field of ["setupScript", "verifyScript"]) {
    const result = spawnSync(lab.shell === "bash" ? "bash" : "sh", ["-n"], { input: lab[field], encoding: "utf8" });
    if (result.status !== 0) fail(`${field}: ${result.stderr.trim()}`);
  }
  if (lab.privileged) warnings.push(`${lab.id}: requires a host that permits privileged containers`);
  if (/\b(?:apt-get|apk add|pip install|npm install|wget|curl|urlopen)\b/.test(lab.setupScript)) {
    warnings.push(`${lab.id}: runtime setup needs network access; not portable to an offline host`);
  }
  if (/interceptor|simulate|shim/i.test(lab.setupScript)) warnings.push(`${lab.id}: contains a simulated or compatibility mechanism; review before claiming real-tool execution`);
  if (lab.entrypoint?.length === 1 && lab.entrypoint[0] === "/bin/bash" && !lab.useImageCmd) {
    fail("bare bash entrypoint exits before setup; use the service image command or an explicit keepalive");
  }
}
console.log(`Audited ${labs.length} labs (${imports.length} built-in, ${labs.length - imports.length} YAML).`);
for (const error of errors) console.error(`ERROR ${error}`);
for (const warning of warnings) console.log(`WARNING ${warning}`);
console.log(`Result: ${errors.length} errors; ${warnings.length} environment/realism warnings.`);
assert.equal(errors.length, 0, "Lab definition audit failed");
