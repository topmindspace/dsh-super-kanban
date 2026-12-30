import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { checkPinnedPackage } from "../scripts/release.mjs";
import { installGuideErrors, miniMaxPublicVersion, runCheckDocs } from "../scripts/check-docs.mjs";
import { runCheckVersion } from "../scripts/check-version.mjs";

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sk-quality-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// npm, the Mini App ZIP and the import tree retain these guides after promotion.
// Only the dated reference may pin a public example from the build date.
for (const file of ["README.md", "README.en.md", "platform/minimax/README.md", "platform/minimax/README.zh-CN.md"]) {
  test(file + " keeps fixed examples out of installation and upgrade instructions", () => {
    const guide = fs.readFileSync(new URL("../" + file, import.meta.url), "utf8");
    const root = path.join(import.meta.dirname, "..");
    const plugin = JSON.parse(fs.readFileSync(path.join(root, "platform/minimax/.minimax-plugin/plugin.json"), "utf8"));
    assert.deepEqual(installGuideErrors(file, guide, plugin, miniMaxPublicVersion(root, plugin.version)), []);
  });
}

test("check:docs catches missing Mini App release labels and undated historical links before packaging", t => {
  const root = temporary(t);
  const file = "platform/minimax/README.md";
  fs.writeFileSync(path.join(root, "package.json"), '{"name":"synthetic"}');
  for (const dir of [".github", "platform/minimax/.minimax-plugin"]) fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, "platform/minimax/.minimax-plugin/plugin.json"), '{"name":"super-kanban","version":"0.2.4"}');
  fs.writeFileSync(path.join(root, ".github/minimax-preview.json"), '{"candidate":"0.2.4","latest":"0.2.3"}');
  const repo = "https://github.com/topmindspace/dsh-super-kanban";
  const zip = repo + "/releases/download/minimax-v0.2.3/super-kanban.zip";
  const guide = [
    "[Releases](" + repo + "/releases) minimax-v super-kanban.zip.sha256",
    "<details><summary>2026-12-30 upgrade checks</summary>",
    "Mini App candidate `0.2.4` and public release `0.2.3`",
    "[source](" + repo + "/tree/minimax-v0.2.3) [ZIP](" + zip + ") [checksum](" + zip + ".sha256)",
    "</details>",
  ].join("\n");
  const check = text => {
    fs.writeFileSync(path.join(root, file), text);
    return runCheckDocs({ root }).failures.filter(message => message.startsWith(file + ":"));
  };
  assert.deepEqual(check(guide), []);
  assert.match(check(guide.replace("Mini App candidate", "This package")).join(), /candidate/);
  assert.match(check(guide.replace("2026-12-30", "")).join(), /YYYY-MM-DD/);
  assert.match(check(guide.replace("[ZIP](" + zip + ")", "")).join(), /ZIP/);
});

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
  const english = path.join(root, "README.en.md");
  const clean = fs.readFileSync(english, "utf8");
  save("README.en.md", clean.replace(pkg.engines.dsh, pkg.engines.dsh + " || 0.4.0-rc.99"));
  assert.ok(check().some(msg => msg.includes("README.en.md") && msg.includes("DSH")));
  save("README.en.md", clean);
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

test("both READMEs and installation guide keep unreleased hosts separate from the npm range", t => {
  const root = temporary(t);
  for (const name of [".github", "docs"]) fs.mkdirSync(path.join(root, name));
  const version = "1.2.10", name = "dsh-super-kanban";
  const published = ">=0.2.1-rc.5 <0.3.0-0", pin = "0.4.0-rc.1";
  const save = (file, obj) => fs.writeFileSync(path.join(root, file), JSON.stringify(obj));
  save("package.json", { name, version, engines: { dsh: published + " || " + pin, node: ">=22.19.0" } });
  save(".github/unreleased-dsh.json", { version, additional: [pin] });
  save("docs/index.json", { plugins: [{ name, versions: [{ version, engines: { dsh: published } }] }] });
  for (const file of ["README.md", "README.en.md", "docs/INSTALL.md"]) {
    const guide = path.join(root, file);
    const errors = () => runCheckVersion({ root }).failures.filter(msg => msg.startsWith(file + ":"));
    const label = file.endsWith(".en.md") ? "**Unreleased source only**" : "**仅限未发布源码**";
    const text = "dsh-super-kanban@1.2.10 `>=22.19.0`\nDSH `" + published + "`\n" + label + "　DSH `" + pin + "`";
    fs.writeFileSync(guide, text);
    assert.deepEqual(errors(), []);
    for (const bad of [text.replace(label, ""), text.replace(pin, "0.4.0-rc.2"),
      text.replace(published, published + " || " + pin), text + "\nDSH `" + published + " || 0.4.0-rc.99`"]) {
      fs.writeFileSync(guide, bad);
      assert.ok(errors().length > 0);
    }
  }
});

test("a candidate keeps public npm pins and host support on the indexed release", t => {
  const root = temporary(t);
  for (const name of [".github", "docs"]) fs.mkdirSync(path.join(root, name));
  const name = "dsh-super-kanban", version = "1.3.0", latest = "1.2.10";
  const published = ">=0.2.1-rc.5 <0.3.0-0", pin = "0.4.0-rc.1";
  const save = (file, obj) => fs.writeFileSync(path.join(root, file), JSON.stringify(obj));
  save("package.json", { name, version, engines: { dsh: published + " || " + pin, node: ">=22.19.0" } });
  save(".github/market-preview.json", { candidate: version, latest });
  save("docs/index.json", { plugins: [{ name, versions: [{ version: latest, engines: { dsh: published } }] }] });
  const errors = text => {
    fs.writeFileSync(path.join(root, "README.md"), text);
    return runCheckVersion({ root }).failures.filter(msg => msg.startsWith("README.md:"));
  };
  const text = "dsh-super-kanban@1.2.10 `>=22.19.0`\nDSH `" + published + "`\n**候选版 1.3.0 新增** DSH `" + pin + "`";
  assert.deepEqual(errors(text), []);
  for (const bad of [text + "\ndsh-super-kanban@1.3.0", text.replace(latest, "1.2.9"),
    text.replace("候选版", "正式版"), text.replace(pin, "0.4.0-rc.2"), text.replace(published, published + " || " + pin)]) {
    assert.ok(errors(bad).length > 0);
  }

  // The release job verifies its two-file patch in the tagged checkout.
  // Only that uncommitted promotion still has the candidate's install docs.
  const git = (...args) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", ...args], { cwd: root });
  const previous = JSON.parse(fs.readFileSync(path.join(root, "docs/index.json")));
  assert.deepEqual(errors(text), []);
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "candidate");
  fs.unlinkSync(path.join(root, ".github/market-preview.json"));
  const promoted = structuredClone(previous);
  promoted.plugins[0].versions.unshift({ version, source: { type: "npm" }, engines: { dsh: published + " || " + pin } });
  save("docs/index.json", promoted);
  assert.deepEqual(errors(text), []);
  git("commit", "-qam", "published");
  assert.ok(errors(text).some(msg => msg.includes("stale npm install example")));
});

test("market page takes the package version and supported DSH builds from the same release", async () => {
  const html = fs.readFileSync(new URL("../docs/index.html", import.meta.url), "utf8");
  const latest = { version: "3.2.1", engines: { dsh: ">=1.1.0 <2.0.0-0 || 2.0.0-rc.2" } };
  const index = { plugins: [
    { name: "another", versions: [{ version: "9.9.9" }] },
    { name: "dsh-super-kanban", versions: [latest] },
  ] };
  const range = {}, current = {}, npm = { dataset: { latestVersion: "npm" }, getAttribute: () => "npm" };
  const status = { setAttribute() {} };
  const row = {
    dataset: { copy: "复制包名" },
    querySelector: selector => selector.startsWith("code") ? npm : status,
    insertBefore(button) { button.parentElement = this; this.copy = button; },
    append(button) { this.retry = button; },
  };
  const subtitle = { srclang: "zh", track: Object.assign(new EventTarget(), { mode: "disabled" }), addEventListener() {} };
  const poster = Object.assign(new EventTarget(), { setAttribute() {}, remove() { this.removed = true; } });
  const player = Object.assign(new EventTarget(), {
    paused: true, currentTime: 0, controls: true, textTracks: new EventTarget(),
    classList: { toggle() {} }, querySelectorAll: () => [subtitle],
    after(element) { assert.equal(element, poster); },
  });
  let posterCreated = false;
  const document = {
    createElement(tag) {
      assert.equal(tag, "button");
      if (posterCreated) return { setAttribute() {} };
      posterCreated = true;
      return poster;
    },
    getElementById: id => ({ "index-version": current, "dsh-range": range, "demo-player": player })[id],
    querySelector: selector => selector === ".step-caption" ? {} : null,
    querySelectorAll: selector => selector === "[data-latest-version]" ? [npm] : selector === "[data-copy]" ? [row] : [],
  };
  assert.match(html, /id="dsh-range"/);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const loaded = vm.runInNewContext(script, { document, AbortController, setTimeout, clearTimeout,
    fetch: async () => ({ ok: true, json: async () => index }) });
  assert.equal(row.copy.disabled, true);
  await loaded;
  assert.equal(row.copy.disabled, false);
  assert.equal(row.retry.hidden, true);
  assert.equal(player.controls, false);
  player.dispatchEvent(new Event("error"));
  assert.equal(player.controls, true, "media failure restores native playback controls");
  assert.ok(poster.removed);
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

test("Pages allows only the current Mini App ZIP without freezing the DSH version", t => {
  const root = temporary(t);
  for (const dir of ["docs", "platform/minimax/.minimax-plugin"]) fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), '{"name":"synthetic"}');
  fs.writeFileSync(path.join(root, "platform/minimax/.minimax-plugin/plugin.json"), '{"version":"0.2.0"}');
  const check = (version, label) => {
    const href = "https://github.com/topmindspace/dsh-super-kanban/releases/download/minimax-v" + version + "/super-kanban.zip";
    fs.writeFileSync(path.join(root, "docs/index.html"), '<a href="' + href + '">' + label + '</a>');
    return runCheckDocs({ root }).failures.some(f => f.includes("hard-codes version"));
  };
  assert.equal(check("0.2.0", "ZIP"), false);
  assert.equal(check("0.1.9", "ZIP"), true);
  assert.equal(check("0.2.0", "DSH v0.2.0"), true);
  fs.mkdirSync(path.join(root, ".github"));
  const preview = (candidate, latest) => fs.writeFileSync(path.join(root, ".github/minimax-preview.json"),
    JSON.stringify({ candidate, latest }));
  preview("0.2.0", "0.1.9");
  assert.equal(check("0.1.9", "ZIP"), false);
  assert.equal(check("0.2.0", "ZIP"), true);
  for (const entry of [["0.2.1", "0.1.9"], ["0.2.0", "0.2.0"], ["0.2.0", "0.10.0"], ["0.2.0", "bad"]]) {
    preview(...entry);
    assert.ok(runCheckDocs({ root }).failures.some(f => f.includes("minimax-preview.json")));
  }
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

async function packageFiles() {
  const { REQUIRED_SERVER_FILES } = await import("../scripts/validate.mjs");
  return ["package.json", "README.md", "README.en.md", "LICENSE", "CHANGELOG.md", "index.mjs",
    "client.js", "cordis.patch.yml", "icon.svg", "locale/en.json", "locale/zh.json", "locales/en.mjs",
    "docs/plugin/en.md", "docs/plugin/zh.md", ...REQUIRED_SERVER_FILES];
}

test("pack inventory rejects unexpected root files and checks implicit public docs", async () => {
  const { checkPackReport } = await import("../scripts/check-package.mjs");
  const required = await packageFiles();
  const report = names => [{ files: names.map(path => ({ path })) }];
  assert.equal(checkPackReport(report(required)), required.length);
  assert.equal(checkPackReport(report([...required, "docs/icon.svg"])), required.length + 1);
  assert.throws(() => checkPackReport(report([...required, "scratch-notes.txt"])), /unexpected: scratch-notes.txt/);
  assert.throws(() => checkPackReport(report(required.filter(p => p !== "README.en.md"))), /missing: README.en.md/);
  assert.throws(() => checkPackReport(report([...required, "dev/fixture.json"])), /unexpected: dev/);
  assert.throws(() => checkPackReport([]), /expected one npm pack/);
});

test("DSH preview stages only reviewed bytes with checkout permissions and never changes the source", async t => {
  const { stagePackFiles } = await import("../scripts/check-package.mjs");
  const names = await packageFiles();
  const root = temporary(t), stage = path.join(root, "staged");
  for (const name of names) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), name, { mode: 0o600 });
  }
  const report = [{ files: names.map(path => ({ path })) }];
  const extra = { path: "../unreviewed" };
  assert.throws(() => stagePackFiles(root, stage, [{ files: [...report[0].files, extra] }]), /unexpected/);
  assert.ok(!fs.existsSync(stage));
  stagePackFiles(root, stage, report);
  for (const name of names) {
    const copy = path.join(stage, name);
    assert.equal(fs.readFileSync(copy, "utf8"), name);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(path.join(root, name)).mode & 0o777, 0o600);
      assert.equal(fs.statSync(copy).mode & 0o777, 0o644);
    }
  }
});

test("a new literal API and a changed Mini App version must reach the public guides", t => {
  const root = temporary(t);
  for (const dir of ["docs", "server", "platform/minimax/.minimax-plugin"]) fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), '{"name":"synthetic"}');
  fs.writeFileSync(path.join(root, "docs/CONTRACT.md"), "GET /feature/detail");
  fs.writeFileSync(path.join(root, "server/service.mjs"), 'if (route === "/feature") return;');
  fs.writeFileSync(path.join(root, "platform/minimax/.minimax-plugin/plugin.json"), '{"version":"9.8.7-beta.1"}');
  const { failures, checks } = runCheckDocs({ root });
  assert.ok(failures.some(row => row.includes("missing route /feature")));
  assert.equal(failures.filter(row => row.includes("Mini App version differs")).length, 4);
  assert.ok(!checks.some(row => row.startsWith("required files")));
});
