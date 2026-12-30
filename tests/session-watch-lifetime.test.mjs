import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { replay } from "../scripts/replay.mjs";
import { createSessionReadLane } from "../server/session-reads.mjs";
import { createSessionSource } from "../server/sessions.mjs";

function homeFor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kanban-watch-"));
  fs.mkdirSync(path.join(home, "sessions"));
  fs.mkdirSync(path.join(home, "storages", "session_projcache", "sessions"), { recursive: true });
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

// A watch may outlive the directory on Windows. No implicit error or
// close notification can be relied on during synchronous fixture teardown.
function watchProbe(t) {
  const open = new Set(), removedWhileOpen = [];
  let created = 0, peak = 0;
  t.mock.method(fs, "watch", file => {
    const watcher = new EventEmitter();
    watcher.file = file;
    watcher.close = () => assert.ok(open.delete(watcher), "watch closed twice");
    open.add(watcher);
    created++;
    peak = Math.max(peak, open.size);
    return watcher;
  });
  const remove = fs.rmSync;
  t.mock.method(fs, "rmSync", (root, options) => {
    for (const watcher of open) {
      const child = path.win32.relative(String(root).toUpperCase(), watcher.file);
      if (!child.startsWith("..") && !path.win32.isAbsolute(child)) removedWhileOpen.push(child);
    }
    return remove(root, options);
  });
  return { open, removedWhileOpen, counts: () => [created, peak, open.size] };
}

test("replay releases the old projection watch on every restart and before removing the board", async t => {
  const probe = watchProbe(t);
  assert.equal((await replay()).ok, true);
  assert.deepEqual(probe.removedWhileOpen, []);
  const [created, peak, remaining] = probe.counts();
  assert.ok(created > 1);
  assert.deepEqual([peak, remaining], [1, 0]);
});

test("replacing, losing and closing a projection watch release each handle exactly once", t => {
  const probe = watchProbe(t);
  const source = createSessionSource({ dshHome: homeFor(t) });
  const discover = () => source.discover({ trackParents: true });
  discover();
  const [first] = probe.open;
  discover();
  first.emit("error", new Error("late directory error"));
  assert.deepEqual(probe.counts(), [2, 1, 1]);
  const [second] = probe.open;
  second.emit("error", new Error("directory removed"));
  assert.equal(probe.open.size, 0);
  discover();
  source.close();
  source.close();
  assert.deepEqual(probe.counts(), [3, 1, 0]);
});

for (const idle of [false, true]) test("read worker closes its watch on " + (idle ? "idle retirement" : "service stop"),
  { timeout: 10000 }, async t => {
    const home = homeFor(t);
    const counts = new Int32Array(new SharedArrayBuffer(8));
    let exited;
    // Production deliberately unrefs the idle timer and worker. Advance
    // the clock here so the test runner cannot exit before retirement.
    if (idle) t.mock.timers.enable({ apis: ["setTimeout"] });
    const lane = createSessionReadLane(home, { idleMs: 15000, makeWorker() {
      const worker = new Worker(new URL("./helpers/watched-session-worker.mjs", import.meta.url),
        { workerData: { sessionReads: true, home, counts } });
      exited = once(worker, "exit");
      return worker;
    } });
    t.after(() => lane.stop());
    await lane.read({ kind: "discover" }, new AbortController().signal);
    if (idle) t.mock.timers.tick(15000);
    else lane.stop();
    await exited;
    assert.deepEqual([...counts], [1, 1]);
  });
