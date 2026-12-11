import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { checkPinnedPackage } from "../scripts/release.mjs";
import { runCheckDocs } from "../scripts/check-docs.mjs";

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sk-quality-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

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
