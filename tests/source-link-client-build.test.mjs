import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

test("source-linked builds preserve the file on no-op and never truncate an open reader", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "board-bundle-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "client.js"), source = path.join(directory, "client/main.js");
  fs.mkdirSync(path.dirname(source));
  for (const relative of ["scripts/build-client.mjs", "server/i18n.mjs", "server/acceptance.mjs", "server/todo-progress.mjs", "locales/en.mjs"]) {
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
