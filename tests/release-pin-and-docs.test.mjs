import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { checkPinnedPackage } from "../scripts/release.mjs";
import { runCheckDocs } from "../scripts/check-docs.mjs";
import { runCheckVersion } from "../scripts/check-version.mjs";

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sk-quality-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("release checks catch stale npm commands after rollback instructions and impossible calendar dates", t => {
  const root = temporary(t);
  fs.mkdirSync(path.join(root, "docs"));
  const save = (file, value) => fs.writeFileSync(path.join(root, file), typeof value === "string" ? value : JSON.stringify(value));
  const pkg = { name: "dsh-super-kanban", version: "1.2.10", engines: { dsh: ">=0.2.1-rc.5 <0.3.0-0", node: ">=22.19.0" } };
  save("package.json", pkg);
  save("docs/index.json", { plugins: [{ name: pkg.name, versions: [pkg] }] });
  save("SECURITY.md", "| 1.2.x | ✅ |");
  const changelog = "## [Unreleased]\n## [1.2.10] - 2024-02-29\n[1.2.10]: /tag/v1.2.10\n[Unreleased]: /compare/v1.2.10...HEAD\n";
  save("CHANGELOG.md", changelog);
  for (const file of ["README.md", "README.en.md", "docs/INSTALL.md", "docs/MARKET.md", "docs/DEVELOPMENT.md"]) {
    save(file, "dsh-super-kanban@1.2.10\n" + pkg.engines.dsh + "\n" + pkg.engines.node + "\n");
  }
  const check = () => runCheckVersion({ root }).failures;
  assert.deepEqual(check(), []);
  const guide = path.join(root, "docs/INSTALL.md");
  fs.appendFileSync(guide, "\n## 4. 回滚到旧版本\n\ndsh-super-kanban@0.0.1\n");
  assert.deepEqual(check(), []);
  fs.appendFileSync(guide, "\n## 8. 安装\n\ndsh plugin --profile web add dsh-super-kanban@0.0.1\n");
  fs.appendFileSync(path.join(root, "README.en.md"), "\n`dsh-super-kanban@0.0.2`\n");
  save("CHANGELOG.md", changelog.replace("2024-02-29", "2026-02-29"));
  const failures = check();
  assert.ok(failures.some(msg => msg.includes("invalid date")));
  assert.equal(failures.filter(msg => msg.includes("stale npm install example")).length, 2);
});

test("market page takes the package version and supported DSH builds from the same release", async () => {
  const html = fs.readFileSync(new URL("../docs/index.html", import.meta.url), "utf8");
  const latest = { version: "3.2.1", engines: { dsh: ">=1.1.0 <2.0.0-0 || 2.0.0-rc.2" } };
  const index = { plugins: [
    { name: "another", versions: [{ version: "9.9.9" }] },
    { name: "dsh-super-kanban", versions: [latest] },
  ] };
  const range = {}, current = {}, npm = { getAttribute: () => "npm" };
  const document = {
    getElementById: id => ({ "index-version": current, "dsh-range": range, "demo-player": { addEventListener() {} } })[id],
    querySelectorAll: selector => selector === "[data-latest-version]" ? [npm] : [],
  };
  assert.match(html, /id="dsh-range"/);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  await vm.runInNewContext(script, { document, fetch: async () => ({ ok: true, json: async () => index }) });
  assert.equal(range.textContent, latest.engines.dsh);
  assert.equal(current.textContent, "当前版本 " + latest.version);
  assert.equal(npm.textContent, "dsh-super-kanban@" + latest.version);
});

test("market pin and release require identical installed code, not identical repository trees", t => {
  const cwd = temporary(t);
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const save = () => { git("add", "-A"); return git("write-tree"); }; // tree objects only, no commit or remote
  git("init", "-q");
  fs.mkdirSync(path.join(cwd,"server")); fs.mkdirSync(path.join(cwd,"docs"));
  const runtime = path.join(cwd, "server", "nested.mjs");
  const files = ["server/", "client.js", "docs/plugin/"];
  fs.writeFileSync(runtime, "export const n=0;\n");
  fs.writeFileSync(path.join(cwd,"package.json"), JSON.stringify({ version: "1.2.3", files }));
  fs.writeFileSync(path.join(cwd,"client.js"), "/* browser entry */\n");
  const indexPin = save();
  fs.writeFileSync(path.join(cwd,"docs","index.json"), '{"revision":"new metadata"}\n');
  const indexOnly = save();
  assert.doesNotThrow(() => checkPinnedPackage(cwd,indexPin,indexOnly,files));
  fs.writeFileSync(runtime, "export const n=1;\n");
  const drifted = save();
  assert.throws(() => checkPinnedPackage(cwd,indexPin,drifted,files), /market pin and release package differ: server\/nested.mjs/);
  assert.throws(() => checkPinnedPackage(cwd,indexPin,indexOnly,["src/*.js"]), /cannot verify release package paths/);
});

test("new public guides are checked without adding their file names to a registry", t => {
  const root = temporary(t);
  fs.mkdirSync(path.join(root, "docs"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), '{"name":"synthetic"}\n');
  fs.writeFileSync(path.join(root,"docs","extra-guide.md"), "[Resource](gone.md)\n");
  fs.writeFileSync(path.join(root,"docs","notes.local.md"), "[Local](ignore-notes.md)\n");
  const { failures } = runCheckDocs({ root });
  assert.ok(failures.some(f => /extra-guide.md:1: broken relative link "gone.md"/.test(f)));
  assert.ok(failures.every(f => !f.includes("ignore-notes.md")));
});

test("release parity includes the English README and the published mirror icon", t => {
  const cwd = temporary(t);
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const save = () => { git("add", "-A"); return git("write-tree"); };
  git("init", "-q"); fs.mkdirSync(path.join(cwd, "docs"));
  const files = ["icon.svg"];
  fs.writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ files }));
  for (const name of ["icon.svg", "docs/icon.svg", "README.en.md"]) fs.writeFileSync(path.join(cwd, name), "before\n");
  const pin = save();
  for (const name of ["README.en.md", "docs/icon.svg"]) {
    fs.writeFileSync(path.join(cwd, name), "after\n");
    const tagged = save();
    assert.throws(() => checkPinnedPackage(cwd, pin, tagged, files), /market pin and release package differ/);
    fs.writeFileSync(path.join(cwd, name), "before\n");
  }
});

test("pack inventory rejects unexpected root files and checks implicit public docs", async () => {
  const { checkPackReport } = await import("../scripts/check-package.mjs");
  const { REQUIRED_SERVER_FILES } = await import("../scripts/validate.mjs");
  const required = ["package.json", "README.md", "README.en.md", "LICENSE", "CHANGELOG.md", "index.mjs",
    "client.js", "cordis.patch.yml", "icon.svg", "locale/en.json", "locale/zh.json", "locales/en.mjs",
    "docs/plugin/en.md", "docs/plugin/zh.md", ...REQUIRED_SERVER_FILES];
  const report = names => [{ files: names.map(path => ({ path })) }];
  assert.equal(checkPackReport(report(required)), required.length);
  assert.equal(checkPackReport(report([...required, "docs/icon.svg"])), required.length + 1);
  assert.throws(() => checkPackReport(report([...required, "scratch-notes.txt"])), /unexpected: scratch-notes.txt/);
  assert.throws(() => checkPackReport(report(required.filter(p => p !== "README.en.md"))), /missing: README.en.md/);
  assert.throws(() => checkPackReport(report([...required, "dev/fixture.json"])), /unexpected: dev/);
  assert.throws(() => checkPackReport([]), /expected one npm pack/);
});
