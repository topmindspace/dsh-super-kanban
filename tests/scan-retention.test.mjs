import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createKanbanService } from "../server/service.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { createStore, createEmptyState, stableTaskId } from "../server/store.mjs";
import { request } from "./helpers/card-write-fixture.mjs";

const quote = "A unique phrase available only in the middle of the session.";
const next = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));

function seed(t, { count = 1, onAsk, settings = {}, filler = 0 } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "board-scan-queue-"));
  const oldHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const now = Date.now() - 3600000;
  const ids = Array.from({ length: count }, (_, i) => "synthetic-" + String(i).padStart(3, "0"));
  const file = id => path.join(home, "sessions", "fixture", id, SESSION_FILE_NAME);
  function write(id, extra = false) {
    const ev = (type, seq, data) => ({ type, seq, time: now + seq, data });
    const events = [
      ev("session", 1, { id, createdAt: now, cwd: home }),
      ev("session/title", 2, { title: "Audit " + id }),
      ev("user/message", 3, { content: [{ type: "text", text: "Prepare detailed migration deliverables and validation tests" }] }),
      ev("turn/start", 4, { turn: 1 }),
      ev("assistant/message", 5, { message: { content: [{ type: "text", text: quote }] } }),
      ev("tool/call", 6, { name: "write", callId: "example", arguments: JSON.stringify({ path: "notes.md" }) }),
      ev("todo/write", 7, { todos: [{ content: "Inspect the fixture", status: "pending" }] }),
      ...Array.from({ length: filler }, (_, i) => ev("assistant/message", 8 + i, { message: {
        content: [{ type: "text", text: id + ":" + i + ":" + "0123456789abcdef".repeat(375) }],
      } })),
      ev("deliverables/presented", 8 + filler, { files: [{ path: "notes.md", description: "Draft" }] }),
      ev("assistant/message", 9 + filler, { message: { content: [{ type: "text", text: "Prepared a draft for review." }] } }),
      ev("turn/end", 10 + filler, { turn: 1, reason: { kind: "completed" } }),
    ];
    if (extra) events.push(ev("user/message", 11 + filler, { content: [{ type: "text", text: "New follow-up for an additional migration milestone." }] }));
    fs.mkdirSync(path.dirname(file(id)), { recursive: true });
    fs.writeFileSync(file(id), zlib.zstdCompressSync(Buffer.from(events.map(e => JSON.stringify(e)).join("\n") + "\n")));
  }
  for (const id of ids) write(id);
  const state = createEmptyState();
  Object.assign(state.settings, { aiEnabled: true, autoScan: false, ...settings });
  createStore({ dshHome: home }).saveState(state);
  let calls = 0;
  const llm = {
    async *stream() {
      calls++;
      if (onAsk) await onAsk(calls, { ids, write });
      const tasks = ["Migration", "Verification"].map(title => ({
        title, goal: title + " for the sample project", status: "in_progress", priority: "P1", progress: 30,
        keyFacts: [], issues: [], milestones: [], subtasks: [], nextSteps: [], tags: [], reason: title, confidence: 0.8,
        evidence: [{ kind: "assistant", quote, text: "Middle event citation", seq: 99999 }],
      }));
      yield { type: "text-delta", index: 0, text: JSON.stringify({ sessionSummary: "Plan", ignore: false, tasks }) };
      yield { type: "usage", usage: { totalTokens: 100 } };
      yield { type: "finish", reason: { kind: "stop" } };
    },
    listProviders: () => [{ id: "fixture" }],
    listModels: () => [{ provider: "fixture", id: "fixture-model" }],
  };
  const ctx = { get: id => id === "llm" ? llm : id === "agentDefaultModel" ? {
    currentSelection: () => ({ provider: "fixture", model: "fixture-model" }),
  } : undefined, logger: { info() {}, warn() {} } };
  let service = createKanbanService({ ctx });
  const board = async () => (await request(service, "/state")).data;
  const command = (op, payload) => request(service, "/command", { op, payload });
  t.after(() => {
    try { service.stop(); } finally {
      if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
      fs.rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
    }
  });
  async function scan(mode = "full") {
    assert.equal((await command("scan.start", { mode })).status, 200);
    const until = Date.now() + 25000;
    for (;;) {
      const result = await board();
      if (result.scan.state !== "running") return result;
      assert.ok(Date.now() < until, "scan completion deadline");
      await next();
    }
  }
  return { ids, write, home, now, board, command, scan, calls: () => calls, restart: afterStop => {
    service.stop(); afterStop?.(); service = createKanbanService({ ctx });
  } };
}

test("actual AI split keeps a deleted sibling in the bin across a rescan and restores exact citations after restart", async t => {
  const f = seed(t);
  const [sid] = f.ids, first = stableTaskId(sid, 0), second = stableTaskId(sid, 1);
  const b = await f.scan();
  assert.deepEqual(b.tasks.map(t => t.id).sort(), [first, second].sort());
  const ref = b.tasks.find(t => t.id === second).evidence.find(e => e.text === "Middle event citation");
  assert.equal(ref?.seq, 5); assert.equal(ref?.time, f.now + 5);
  assert.equal((await f.command("task.delete", { id: second })).status, 200);
  f.write(sid, true);
  // The new turn bypasses the normal AI cooldown only when marked as due.
  const cacheFile = path.join(f.home, "storages", "super-kanban", "sessions-cache.json");
  f.restart(() => {
    const cache = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    cache.sessions[sid].meta.aiAt = null;
    fs.writeFileSync(cacheFile, JSON.stringify(cache));
  });
  assert.deepEqual((await f.scan()).tasks.map(t => t.id), [first]);
  assert.ok(f.calls() >= 2, "rescan really attempted to split");
  const restored = await f.command("task.restore", { id: second });
  assert.equal(restored.status, 200, JSON.stringify(restored.data));
  assert.equal(restored.data.data.evidence.find(e => e.text === ref.text)?.seq, 5);
});

test("budgeted jobs recover citations after the read phase; deferred jobs retain deterministic data", async t => {
  const f = seed(t, { count: 9, settings: { aiBudgetMode: "fixed", maxAiCallsPerScan: 5 } });
  const b = await f.scan();
  assert.equal(b.scan.aiCalls, 5); assert.equal(b.scan.aiPending, 4);
  assert.equal(b.tasks.length, 14);
  for (const task of b.tasks) {
    assert.ok(task.subtasks.some(x => x.text === "Inspect the fixture"));
    if (task.ai.engine === "llm") {
      const ref = task.evidence.find(e => e.text === "Middle event citation");
      assert.equal(ref?.seq, 5); assert.equal(ref?.time, f.now + 5);
    }
  }
});

test("a newer log is not judged using an older digest; next incremental scan picks it up", async t => {
  const f = seed(t, { count: 4, onAsk(n, { ids, write }) { if (n === 1) write(ids[3], true); } });
  const b = await f.scan();
  assert.equal(b.scan.aiCalls, 3); assert.equal(b.scan.aiPending, 1);
  assert.equal(b.tasks.some(t => t.primarySessionId === f.ids[3]), false);
  const again = await f.scan("incremental");
  assert.equal(again.tasks.some(t => t.primarySessionId === f.ids[3] && t.sessions[0].seqEnd === 11), true);
});
