import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import { zstdCompressSync } from "node:zlib";
import { createKanbanService } from "../server/service.mjs";
import { createSessionReadLane } from "../server/session-reads.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

function setup(t, kind = "human") {
  const id = "session-0", gate = Promise.withResolvers(), decoded = Promise.withResolvers();
  let observe, service, signal, file, root; const reads = [], hostLogReads = [], hostTreeReads = [];
  const f = cardFixture({ createStore, createEmptyState, createKanbanService({ ctx }) {
    service = createKanbanService({ ctx: { ...ctx, on(key, fn) { if (key === "session/event") observe = fn; return () => {}; } },
      makeScanReadLane(home, options) {
        const lane = createSessionReadLane(home, options);
        return { ...lane, async read(job, sig) {
          if (job.kind !== "liveReview") return lane.read(job, sig);
          signal = sig; reads.push(job.sessionId);
          try { const result = await lane.read(job, sig); decoded.resolve(result); await gate.promise; return result; }
          catch (error) { decoded.resolve(null); await gate.promise; throw error; }
        } };
      } });
    return service;
  } }, 1, () => {
    const home = process.env.DSH_HOME;
    root = path.join(home, "sessions"); file = path.join(root, "example", id, SESSION_FILE_NAME);
    if (kind === "missing") return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const time = Date.now() - 5_000, event = (type, seq, data) => ({ type, seq, time: time + seq, data });
    const header = { id: kind === "wrong-id" ? "someone-else" : id, cwd: home, ...(kind === "child" ? { origin: "subagent" } : {}) };
    const text = kind === "machine" ? "[dsh-mnemon:delegated review]\nInspect the synthetic checkpoint" : kind === "reminder" ? "<system-reminder>maintenance context</system-reminder>" : "Review the synthetic fixture";
    const rows = [kind === "legacy" ? { type: "session", seq: 1, time, cwd: home } : event("session", 1, header),
      event("user/message", 2, { content: [{ type: "text", text }] }), event("turn/end", 3, { reason: { kind: "completed" } })];
    fs.writeFileSync(file, kind === "broken" ? Buffer.from("broken fixture") : zstdCompressSync(Buffer.from(rows.map(JSON.stringify).join("\n") + "\n")));
  });
  t.after(() => { gate.resolve(); f.dispose(); });
  const rawRead = fs.readFileSync, walk = fs.readdirSync;
  t.mock.method(fs, "readFileSync", function(p, ...args) { if (p === file) hostLogReads.push(p); return rawRead.call(this, p, ...args); });
  t.mock.method(fs, "readdirSync", function(p, ...args) { if (p === root) hostTreeReads.push(p); return walk.call(this, p, ...args); });
  async function nextReview() {
    const deadline = performance.now() + 3000;
    while (performance.now() < deadline) {
      const item = (await f.board()).data.tasks[0];
      if (item.review) return item.review;
      await tick();
    }
    assert.fail("cold notice did not arrive");
  }
  return { ...f, file, nextReview, reads, decoded: decoded.promise, release: () => gate.resolve(), get signal() { return signal; }, stop: () => service.stop(),
    emit(seq, kind = "completed") { observe({ id }, { type: "turn/end", seq, data: { reason: { kind } } }); },
    hostLogReads, hostTreeReads };
}

test("cold turn/end coalesces without any host tree/log reads, and a classified source still pins immediately", { timeout: 15000 }, async t => {
  const f = setup(t); f.emit(8); f.emit(10, "error"); f.emit(7);
  assert.deepEqual(f.reads, ["session-0"]); assert.ok(await f.decoded);
  assert.equal((await f.board()).data.tasks[0].review, null);
  f.release(); await tick();
  const notice = await f.nextReview();
  assert.deepEqual([notice.seq, notice.kind], [10, "error"]);
  assert.equal((await f.command("scan.start", {})).status, 200);
  for (let tries=0; (await f.board()).data.scan.state === "running"; tries++) { assert.ok(tries < 30000); await tick(); }
  f.emit(20);
  assert.equal((await f.board()).data.tasks[0].review.seq, 20);
  assert.deepEqual(f.reads, ["session-0"]); assert.deepEqual(f.hostLogReads, []); assert.deepEqual(f.hostTreeReads, []);
});

for (const action of ["ignore", "remove-and-restore", "source-replaced", "source-removed", "stop"]) test("cold classification never pins after " + action, { timeout: 15000 }, async t => {
  const f = setup(t); f.emit(10); assert.ok(await f.decoded);
  if (action === "ignore") assert.equal((await f.command("session.ignore", { sessionId: "session-0" })).status, 200);
  else if (action === "source-replaced") fs.writeFileSync(f.file, "replacement");
  else if (action === "source-removed") fs.unlinkSync(f.file);
  else if (action === "stop") { f.stop(); assert.equal(f.signal.aborted, true); }
  else { assert.equal((await f.command("task.delete", { id: "card-0" })).status, 200);
    assert.equal((await f.command("task.restore", { id: "card-0" })).status, 200); }
  // Wait until the post-worker file recheck actually settled (not merely queued).
  const rawStat = fs.promises.lstat, checked = Promise.withResolvers();
  t.mock.method(fs.promises, "lstat", async function(p, ...args) {
    try { return await rawStat.call(this, p, ...args); } finally { if (p === f.file) checked.resolve(); }
  });
  f.release(); if (action !== "stop") await checked.promise; await tick();
  assert.equal((action === "stop" ? f.disk() : (await f.board()).data).tasks[0].review, null);
});

for (const kind of ["machine", "reminder", "child", "wrong-id", "broken", "missing", "legacy"]) test("cold native source: " + kind, { timeout: 15000 }, async t => {
  const f = setup(t, kind); f.emit(11);
  assert.equal(Boolean(await f.decoded), kind === "legacy"); f.release(); await tick();
  const notice = kind === "legacy" ? await f.nextReview() : (await f.board()).data.tasks[0].review;
  assert.equal(notice?.seq ?? null, kind === "legacy" ? 11 : null);
});

test("a committed edit absorbs the outstanding review save without a later revision bump", async t => {
  const f = setup(t);
  f.emit(8);
  assert.ok(await f.decoded);
  f.release();
  await f.nextReview();
  assert.equal((await f.command("task.pin", { id: "card-0", pinned: true })).status, 200);
  const saved = f.disk().savedAt;
  await new Promise(resolve => setTimeout(resolve, 2100));
  assert.equal(f.disk().savedAt, saved);
});
