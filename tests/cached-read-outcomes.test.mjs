import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import { zstdCompressSync } from "node:zlib";
import { createKanbanService } from "../server/service.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { createSessionReadLane } from "../server/session-reads.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { request } from "./helpers/card-write-fixture.mjs";

const DAY = 86_400_000;
function fixture(t, rows, beforeProjection) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kanban-cached-read-")), oldHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  let service;
  t.after(() => {
    try { service?.stop(); } finally {
      if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
  const store = createStore({ dshHome: home }), state = createEmptyState();
  Object.assign(state.settings, { autoScan: false, aiEnabled: false, initialDays: 7 });
  store.saveState(state);
  const registry = {}, logs = new Map(), reads = new Map(), now = Date.now();
  for (const [id, workspace, age = 0, valid = false] of rows) {
    const at = now - age * DAY - 60_000, dir = path.join(home, workspace);
    const rec = registry[workspace] ||= { title: workspace, path: dir, sessionIds: [] };
    rec.sessionIds.push(id);
    const file = path.join(home, "sessions", workspace, id, SESSION_FILE_NAME);
    const ev = (type, seq, data) => ({ type, seq, time: at + seq, data });
    const healthy = zstdCompressSync(Buffer.from([
      ev("session", 1, { id, createdAt: at, cwd: dir }),
      ev("user/message", 2, { content: [{ type: "text", text: "Prepare the synthetic validation report" }] }),
      ev("deliverables/presented", 3, { files: [{ path: "report.md", description: "Synthetic report" }] }),
      ev("turn/end", 4, { turn: 1, reason: { kind: "completed" } }),
    ].map(JSON.stringify).join("\n") + "\n"));
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, valid ? healthy : "fixture incomplete");
    fs.utimesSync(file, at / 1000, at / 1000);
    const pj = path.join(home, "storages", "session_projcache", "sessions", id + ".json");
    fs.mkdirSync(path.dirname(pj), { recursive: true });
    fs.writeFileSync(pj, JSON.stringify({ record: { identity: { cwd: dir, createdAt: at }, rows: {
      title: { val: "Fixture " + id }, timeContext: { val: { lastMessageTime: at } },
    } } }));
    logs.set(id, { file, healthy });
  }
  fs.writeFileSync(path.join(home, "storages", "workspace.json"), JSON.stringify({
    global: { workspaceIds: Object.keys(registry) }, tables: { workspaces: registry },
  }));
  // Count real bounded scan-lane projection dispatches rather than unrelated
  // FS operations on the owner HTTP thread. The worker still opens the logs.
  function makeScanReadLane(home, options) {
    const lane = createSessionReadLane(home, options);
    return { ...lane, read(job, signal) {
      if (job.kind === "scanRules") {
        const id = job.meta.id;
        reads.set(id, (reads.get(id) || 0) + 1);
        beforeProjection?.(job);
      }
      return lane.read(job, signal);
    } };
  }
  function restart() { service?.stop(); service = createKanbanService({ makeScanReadLane, ctx: { logger: { info() {}, warn() {} } } }); }
  restart();
  const cmd = (op, payload = {}) => request(service, "/command", { op, payload });
  async function run(payload = {}, op = "scan.start") {
    const start = await cmd(op, payload);
    assert.equal(start.status, 200, JSON.stringify(start.data));
    const { startedAt } = start.data.data;
    for (const limit = performance.now() + 5000; performance.now() < limit;) {
      const { data: board } = await request(service, "/state");
      if (board.scan.startedAt === startedAt && board.scan.state !== "running") {
        const details = (await cmd("scan.details", { startedAt })).data.data;
        return { board, scan: board.scan, failures: details.failures };
      }
      await turn();
    }
    assert.fail("synthetic scan timed out");
  }
  return { home, reads, logs, run, cmd, restart };
}

test("unchanged unreadable data stays partial and individually retryable after restart, without reopening the log", async t => {
  const f = fixture(t, [["broken", "ws"]]);
  const first = await f.run();
  assert.equal(first.scan.resultKind, "partial");
  assert.equal(f.reads.get("broken"), 1);
  assert.equal(first.failures.length, 1);
  assert.equal(first.failures[0].phase, "read");
  f.restart(); f.reads.clear();
  const second = await f.run();
  assert.equal(second.scan.resultKind, "partial");
  assert.equal(second.scan.sessionReadFailures, 1);
  assert.equal(second.board.lastManualScan.startedAt, second.scan.startedAt);
  assert.equal(second.board.maintenance.parseFailures, 1);
  assert.deepEqual(second.failures, first.failures, "same safe, actionable reason and session");
  assert.equal(f.reads.size, 0, "normal incremental refresh did not decompress the same broken bytes");

  const retried = await f.run({ startedAt: second.scan.startedAt, id: "broken" }, "scan.retry");
  assert.equal(retried.scan.retryOf, second.scan.startedAt);
  assert.equal(retried.scan.resultKind, "partial");
  assert.equal(retried.scan.sessionReadFailures, 1);
  assert.deepEqual(retried.failures, second.failures, "one row, not both a fresh and a cached failure");
  assert.equal(f.reads.get("broken"), 1, "explicit retry really re-read the selected source");

  const { file, healthy } = f.logs.get("broken"); fs.writeFileSync(file, healthy);
  const repaired = await f.run({ startedAt: retried.scan.startedAt, id: "broken" }, "scan.retry");
  assert.equal(repaired.scan.resultKind, "complete");
  assert.equal(repaired.scan.sessionReadFailures, 0);
  assert.equal(repaired.board.maintenance.parseFailures, 0);
  assert.equal(repaired.board.tasks[0].primarySessionId, "broken");
  assert.deepEqual(repaired.failures, []);
  const next = await f.run(); assert.equal(next.scan.resultKind, "complete"); assert.deepEqual(next.failures, []);
});

test("cached failures outside a workspace, exclusion or historical window never pollute an incremental result", async t => {
  const f = fixture(t, [["a", "ws-a"], ["b", "ws-b"], ["old", "ws-a", 30]]);
  const first = await f.run({ mode: "full" });
  assert.deepEqual(first.failures.map(r => r.id).sort(), ["a", "b", "old"]);
  f.reads.clear();
  const scoped = await f.run({ workspaceId: "ws-a" });
  assert.equal(scoped.scan.resultKind, "partial");
  assert.equal(scoped.scan.historicalSkipped, 1);
  assert.deepEqual(scoped.failures.map(r => r.id), ["a"]);
  await f.cmd("settings.update", { patch: { excludeWorkspaces: ["ws-a"] } });
  const global = await f.run();
  assert.equal(global.scan.resultKind, "partial");
  assert.deepEqual(global.failures.map(r => r.id), ["b"]);
  assert.equal(global.board.maintenance.parseFailures, 3, "maintenance diagnoses all cached sources, not just this scan");
  assert.equal(f.reads.size, 0);
  fs.writeFileSync(f.logs.get("b").file, f.logs.get("b").healthy);
  const repaired = await f.run();
  assert.equal(repaired.scan.resultKind, "complete");
  assert.equal(repaired.board.maintenance.parseFailures, 2, "excluded failures do not turn a healthy scope partial");
});

test("a recently changed unreadable source stays in scope despite an old projection; relocated bytes are not re-read", async t => {
  const f = fixture(t, [["moving", "ws", 30, true]]);
  const initial = await f.run({ mode: "full" });
  assert.equal(initial.scan.resultKind, "complete");
  const { file } = f.logs.get("moving");
  const moved = path.join(f.home, "sessions", "new-log-location", "moving", SESSION_FILE_NAME);
  fs.mkdirSync(path.dirname(moved), { recursive: true });
  fs.renameSync(file, moved); fs.writeFileSync(moved, "new truncated fixture contents");
  f.reads.clear();
  const changed = await f.run(); assert.equal(changed.scan.resultKind, "partial"); assert.equal(f.reads.get("moving"), 1);
  f.reads.clear();
  const same = await f.run();
  assert.equal(same.scan.resultKind, "partial");
  assert.equal(same.scan.historicalSkipped, 0, "last good activity is old but the unreadable replacement was just modified");
  assert.deepEqual(same.failures.map(r => r.id), ["moving"]);
  assert.equal(f.reads.size, 0);
  const old = (Date.now() - 30 * DAY) / 1000;
  fs.utimesSync(moved, old, old);
  const aged = await f.run();
  assert.equal(aged.scan.resultKind, "complete");
  assert.equal(aged.scan.historicalSkipped, 1);
  assert.deepEqual(aged.failures, []);
});


test("after a worker outage a regular incremental scan retries the same valid bytes, even after restart",async t=>{
  let unavailable=true;
  const f=fixture(t,[["back-online","ws",0,true]],()=>{
    if (unavailable) throw Object.assign(new Error("session-read-unavailable"),{code:"session-read-unavailable"});
  });
  const file=f.logs.get("back-online").file, before=fs.statSync(file);
  assert.equal((await f.run()).scan.resultKind,"partial");
  unavailable=false; f.restart();
  const recovered=await f.run();
  assert.equal(recovered.scan.resultKind,"complete");assert.equal(recovered.board.tasks[0].primarySessionId,"back-online");
  const after=fs.statSync(file);assert.equal(before.mtimeMs,after.mtimeMs);assert.equal(before.size,after.size);
  assert.equal(f.reads.get("back-online"),2);
});

test("actual temporary read permission loss is retried without rewriting or manually refreshing the file",{
  skip:process.platform === "win32" || process.getuid?.() === 0 ? "POSIX read permissions required" : false,
},async t=>{
  const f=fixture(t,[["readable-later","ws",0,true]]),file=f.logs.get("readable-later").file;
  const before=fs.statSync(file);
  try { fs.chmodSync(file,0);const failed=await f.run();assert.equal(failed.scan.resultKind,"partial");assert.equal(failed.board.tasks.length,0); }
  finally {fs.chmodSync(file,before.mode & 0o777);}
  f.restart();const recovered=await f.run();assert.equal(recovered.scan.resultKind,"complete");
  assert.equal(recovered.board.tasks[0].primarySessionId,"readable-later");assert.equal(fs.statSync(file).mtimeMs,before.mtimeMs);
});
