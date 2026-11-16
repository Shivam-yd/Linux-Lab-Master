import assert from "node:assert/strict";
import { build } from "esbuild";
import vm from "node:vm";

const compiled = await build({
  entryPoints: [new URL("../src/lib/jenkins-proxy.ts", import.meta.url).pathname],
  bundle: true, write: false, platform: "node", format: "esm",
});
const { rewriteJenkinsText, preserveJenkinsHead } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].contents).toString("base64")}`);
const prefix = "/api/labs/jenkins-test/ui";
const rewrite = (text) => rewriteJenkinsText(text, prefix, "/jenkins");

// Jenkins adds its data-rooturl itself. These are fragments, not complete links.
for (const code of [
  'jenkins.get("/i18n/resourceBundle?baseName=jenkins.dialogs", callback)',
  'return rootUrl + "/" + url',
  'if (url.startsWith("/")) url = url.substring(1)',
  'return url === "/" ? rootURL : url',
  'const re = /\\//g; const value = "job/" + name + "/api/json"',
  'const re = /jenkins/g',
]) assert.equal(rewrite(code), code, `JavaScript was corrupted: ${code}`);

for (const [input, expected] of [
  ['<head data-rooturl="/jenkins">', `<head data-rooturl="${prefix}/jenkins">`],
  ['<a href="/jenkins/job/hello-world/1/console">', `<a href="${prefix}/jenkins/job/hello-world/1/console">`],
  ['<a href="/job/hello-world/1/console">', `<a href="${prefix}/jenkins/job/hello-world/1/console">`],
  ['<form action="/jenkins/j_spring_security_check">', `<form action="${prefix}/jenkins/j_spring_security_check">`],
  ['<a href="/ui/jenkins/job/hello-world/">', `<a href="${prefix}/jenkins/job/hello-world/">`],
  ['<a href="newJob">', '<a href="newJob">'],
  ['<a href="../configure">', '<a href="../configure">'],
  ['<div data-url="/jenkins/$stapler/bound/x/">', '<div data-url="/jenkins/$stapler/bound/x/">'],
  ['<a href="https://www.jenkins.io/">', '<a href="https://www.jenkins.io/">'],
  ['.icon { background:url(/static/icon.svg) }', `.icon { background:url(${prefix}/jenkins/static/icon.svg) }`],
  ['{"html":"<a href=\\"/job/example/\\">"}', `{"html":"<a href=\\"${prefix}/jenkins/job/example/\\">"}`],
  ['<script src="/jenkins/static/app.js"></script>', `<script src="${prefix}/jenkins/static/app.js?__lab_proxy=2"></script>`],
  ['<script src="/jenkins/static/app.js?x=1"></script>', `<script src="${prefix}/jenkins/static/app.js?x=1&amp;__lab_proxy=2"></script>`],
]) {
  assert.equal(rewrite(input), expected, input);
  assert.equal(rewrite(rewrite(input)), expected, `Second rewrite changed ${input}`);
}
const originalHead = '<head data-rooturl="/jenkins" data-crumb-header="Jenkins-Crumb" data-crumb-value="test-crumb">';
const restoredHtml = preserveJenkinsHead(rewrite(`<!DOCTYPE html><html>${originalHead}<script src="/jenkins/app.js"></script></head><body></body></html>`));
const bootstrap = restoredHtml.match(/<script data-lab-jenkins-head>([\s\S]*?)<\/script>/)?.[1];
assert.ok(bootstrap, "Missing early head-metadata restoration");
assert.ok(restoredHtml.indexOf("data-lab-jenkins-head") < restoredHtml.indexOf('src="'), "Restoration must precede Jenkins scripts");
new vm.Script(bootstrap);
const copied = {};
class DOMParser {
  parseFromString(markup) {
    assert.ok(markup.includes(`${prefix}/jenkins`), "Restored root URL must already use the proxy");
    return { head: { attributes: [
      { name: "data-rooturl", value: `${prefix}/jenkins` },
      { name: "data-crumb-header", value: "Jenkins-Crumb" },
      { name: "data-crumb-value", value: "test-crumb" },
    ] } };
  }
}
vm.runInNewContext(bootstrap, { DOMParser, document: { head: { setAttribute(name, value) { copied[name] = value; } } } });
assert.equal(copied["data-crumb-value"], "test-crumb");
assert.equal(copied["data-rooturl"], `${prefix}/jenkins`);
assert.equal(preserveJenkinsHead("<div>dynamic widget</div>"), "<div>dynamic widget</div>");
assert.ok(!preserveJenkinsHead('<head data-value="</script><script>bad()">').split("data-lab-jenkins-head>")[1].split("</script>")[0].includes("<script>bad()"));
console.log("Jenkins proxy URL and JavaScript-fragment regression checks passed.");
