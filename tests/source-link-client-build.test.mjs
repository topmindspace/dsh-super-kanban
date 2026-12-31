import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { assembleClient } from "../scripts/build-client.mjs";

test("interface IDs are stable and distinguish adapter changes in same-version previews", () => {
  const stamp = adapter => {
    const bundle = assembleClient({ web: true, version: "1.0-test", adapter });
    const marker = bundle.match(/const CLIENT_BUILD = "1\.0-test · ([a-f0-9]{10})";/);
    assert.ok(marker);
    return marker[1];
  };
  assert.equal(stamp("one\r\ntwo"), stamp("one\ntwo"));
  assert.notEqual(stamp("one"), stamp("two"));
});

test("source-linked builds preserve the file on no-op and never truncate an open reader", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "board-bundle-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "client.js"), source = path.join(directory, "client/main.js");
  fs.mkdirSync(path.dirname(source));
  for (const relative of ["package.json", "scripts/build-client.mjs", "server/i18n.mjs", "server/acceptance.mjs", "server/delivery-versions.mjs", "server/todo-progress.mjs", "server/session-plan.mjs", "server/portable-handoff.mjs", "server/analysis-text.mjs", "server/project-plan.mjs", "server/projects.mjs", "server/session-insights.mjs", "server/intake-context.mjs", "server/antigravity-transcript.mjs", "server/manual-transcript.mjs", "server/brief-events.mjs", "server/portfolio-actions.mjs", "server/http.mjs", "locales/en.mjs"]) {
    const target = path.join(directory, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(new URL("../" + relative, import.meta.url), target);
  }

  const run = (...args) => spawnSync(process.execPath, ["scripts/build-client.mjs", ...args], { cwd: directory, encoding: "utf8" });
  const build = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr || result.error);
  };
  const tempFiles = () => fs.readdirSync(directory).filter(name => name.endsWith(".tmp"));
  const windows = process.platform === "win32";
  fs.writeFileSync(source, "    /* include:locale */\n// version A\n");
  build();
  const original = fs.readFileSync(file, "utf8");
  const timestamp = new Date(2001, 0, 2);
  fs.utimesSync(file, timestamp, timestamp);
  if (!windows) fs.chmodSync(file, 0o640);
  const first = fs.statSync(file, { bigint: true });
  build();
  build("--check");
  const unchanged = fs.statSync(file, { bigint: true });
  assert.equal(unchanged.mtimeNs, first.mtimeNs);
  assert.equal(unchanged.ino, first.ino);

  const reader = fs.openSync(file, "r");
  try {
    fs.writeFileSync(source, "    /* include:locale */\n// version B\n");
    const result = run();
    assert.equal(fs.readFileSync(reader, "utf8"), original);
    if (windows && result.status !== 0) {
      assert.match(result.stderr, /Error: (?:EPERM|EACCES|EBUSY):[^\r\n]*\brename\b/);
      assert.equal(fs.readFileSync(file, "utf8"), original);
      assert.equal(fs.statSync(file, { bigint: true }).ino, first.ino);
    } else {
      assert.equal(result.status, 0, result.stderr || result.error);
      assert.match(fs.readFileSync(file, "utf8"), /version B\n$/);
    }
    assert.deepEqual(tempFiles(), []);
  } finally { fs.closeSync(reader); }

  build();
  build("--check");
  assert.match(fs.readFileSync(file, "utf8"), /version B\n$/);
  if (!windows) assert.equal(fs.statSync(file).mode & 0o777, 0o640);
  assert.deepEqual(tempFiles(), []);
});
