import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { zstdCompressSync } from "node:zlib";
import { analyzeSessionRules } from "../server/analyzer-rules.mjs";
import { createKanbanService } from "../server/service.mjs";
import { createSessionSource, SESSION_FILE_NAME } from "../server/sessions.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { request } from "./helpers/card-write-fixture.mjs";

const oldUser = { seq: 1, text: "Ship the dashboard" }, newUser = { seq: 9, text: "Do not ship: add a regression test" };
function verdict(extra = {}) {
  return analyzeSessionRules({ id: "fixture", title: "Dashboard", users: [oldUser, newUser],
    assistants: [{ seq: 5, text: "Previous work done." }], lastTurnEnd: { seq: 7, kind: "completed" },
    turnStarts: [{ seq: 2 }], lastActivityAt: Date.now(), isLive: false,
    todoSnapshots: [{ seq: 6, todos: [{ content: "Original change", status: "completed" }] }],
    errors: [], toolCalls: [], deliverables: [], ...extra }).tasks[0];
}
test("later human input cannot inherit prior completion, errors, interruptions or a question it just answered", () => {
  for (const data of [{}, { goal: { text: "Dashboard", status: "done" } },
    { lastTurnEnd: { seq: 7, kind: "error" } }, { lastTurnEnd: { seq: 7, kind: "interrupted" } },
    { assistants: [{ seq: 5, text: "Please confirm the target" }], users: [oldUser, { seq: 9, text: "Production" }] }]) {
    const result = verdict(data);
    assert.equal(result.status, "in_progress");
    assert.equal(result.progress, null);
    assert.equal(result.completionBasis, null);
    assert.equal(result.attention, null);
    assert.equal(result.pendingUserSeq, 9);
  }
  assert.equal(verdict({ users: [oldUser, { seq: 9, text: "Thanks!" }] }).status, "done");
  assert.equal(verdict({ assistants: [{ seq: 10, text: "Please confirm the environment" }] }).attention, "waiting_user");
  const current = verdict({ todoSnapshots: [{ seq: 10, todos: [
    { content: "Draft change", status: "completed" }, { content: "Check new test", status: "pending" },
  ] }] });
  assert.equal(current.progress, 50);
  assert.equal(verdict({ users: [oldUser] }).status, "done");
});

function home(t, withModel) {
  const previous = process.env.DSH_HOME;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sk-pending-user-")); process.env.DSH_HOME = root;
  const id = "release-session", stamp = Date.now() - 30_000;
  const file = path.join(root, "sessions", "fixture", id, SESSION_FILE_NAME);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const frame = (type, seq, data) => zstdCompressSync(Buffer.from(JSON.stringify({ type, seq, time: stamp + seq, data }) + "\n"));
  const txt = (s) => ({ content: [{ type: "text", text: s }] });
  const append = (type, seq, data) => fs.appendFileSync(file, frame(type, seq, data));
  for (const [type, seq, data] of [
    ["session", 1, { id, createdAt: stamp, cwd: root }], ["user/message", 2, txt("Complete dashboard migration and test it")],
    ["turn/start", 3, {}], ["assistant/message", 4, { message: txt("Dashboard migration delivered.") }],
    ["deliverables/presented", 5, { files: [{ path: "README.md" }] }],
    ["todo/write", 6, { todos: [{ content: "Original change", status: "completed" }] }],
    ["turn/end", 7, { reason: { kind: "completed" } }],
  ]) append(type, seq, data);
  const state = createEmptyState(); Object.assign(state.settings, { autoScan: false, aiEnabled: withModel });
  createStore({ dshHome: root }).saveState(state);
  const ctx = { logger: { info() {}, warn() {} }, get(k) {
    if (k === "llm") return { listProviders: () => [{ id: "mock" }], async *stream() {
      yield { type: "text-delta", index: 0, text: JSON.stringify({ tasks: [{ title: "Dashboard", status: "done", progress: 100 }] }) };
      yield { type: "usage", usage: { totalTokens: 7 } }; yield { type: "finish", reason: { kind: "stop" } };
    } };
    if (k === "agentDefaultModel") return { currentSelection: () => ({ provider: "mock", model: "fixture" }) };
  } };
  let svc = createKanbanService({ ctx });
  t.after(() => { try { svc.stop(); } finally {
    if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous;
    fs.rmSync(root, { recursive: true, force: true });
  } });
  const cmd = (op, payload = {}) => request(svc, "/command", { op, payload });
  async function scan(mode = "incremental") {
    const start = await cmd("scan.start", { mode }); assert.equal(start.status, 200);
    for (;;) {
      const board = (await request(svc, "/state")).data;
      if (board.scan.state !== "running") { assert.equal(board.scan.resultKind, "complete"); return board.tasks[0]; }
      await new Promise(setImmediate);
    }
  }
  const cacheFile = path.join(root, "storages", "super-kanban", "sessions-cache.json");
  return { root, id, txt, append, scan, cmd, cacheFile, restart(fn) { svc.stop(); fn?.(); svc = createKanbanService({ ctx }); } };
}

for (const withModel of [false, true]) test((withModel ? "previously LLM-completed" : "rules-only") +
  " card: machine notices do not reopen it; a real follow-up reopens it without losing checked history or manual acceptance", async t => {
  const f = home(t, withModel);
  const original = await f.scan(); assert.equal(original.status, "done"); assert.equal(original.progress, 100);
  if (withModel) {
    assert.equal(original.ai.engine, "llm");
    assert.equal((await f.cmd("settings.update", { patch: { aiEnabled: false } })).status, 200);
  }
  f.append("user/message", 8, { ...f.txt("Injected context"), source: { kind: "agent-message" } });
  f.append("user/message", 9, f.txt("<system-reminder>Continue background synchronization</system-reminder>"));
  const untouched = await f.scan();
  assert.equal(untouched.status, "done"); assert.equal(untouched.progress, 100);
  f.append("user/message", 10, f.txt("Reopen the migration and verify the rollback test."));
  const pending = await f.scan();
  assert.equal(pending.status, "in_progress"); assert.equal(pending.completionBasis, null);
  assert.equal(pending.sessionContext.pendingUserSeq, 10); assert.equal(pending.progress, null);
  assert.ok(pending.subtasks.some(s => s.text === "Original change" && s.done), "historical checklist retained");
  assert.notEqual(pending.attention, "waiting_user");
  // A fresh todo snapshot restores a measured current percentage.
  f.append("todo/write", 11, { todos: [{ content: "Check rollout", status: "pending" },
    { content: "Inspect rollback", status: "completed" }] });
  assert.equal((await f.scan()).progress, 50);
  // A manual progress lock and explicit acceptance outrank later session judgments.
  assert.equal((await f.cmd("task.update", { id: pending.id, patch: { progress: 37 }, lockFields: ["progress"] })).status, 200);
  f.append("todo/write", 12, { todos: [{ content: "Check rollout", status: "completed" }, { content: "Inspect rollback", status: "completed" }] });
  f.append("turn/end", 13, { reason: { kind: "completed" } });
  assert.equal((await f.scan()).progress, 37);
  assert.equal((await f.cmd("task.accept", { id: pending.id })).status, 200);
  f.append("user/message", 14, f.txt("Another concrete request"));
  const accepted = await f.scan();
  assert.equal(accepted.status, "done"); assert.equal(accepted.completionBasis, "user"); assert.equal(accepted.progress, 37);
});

test("legacy caches with a post-turn event reclassify once, without reopening an untouched completed session", async t => {
  const f = home(t, false);
  const first = await f.scan();
  f.append("user/message", 8, f.txt("Fix the newly reported issue"));
  // Simulate the pre-upgrade compact/card snapshot on an unchanged transcript.
  f.restart(() => {
    const cache = JSON.parse(fs.readFileSync(f.cacheFile));
    const source = createSessionSource({ dshHome: f.root });
    const discovered = source.discover().sessions.find(s => s.id === f.id);
    Object.assign(cache.sessions[f.id], { sigKey: discovered.sigKey, meta: {
      ...cache.sessions[f.id].meta, ...source.metaFromParsed(source.loadParsed(discovered)) } });
    delete cache.sessions[f.id].meta.pendingUserSeq;
    fs.writeFileSync(f.cacheFile, JSON.stringify(cache));
  });
  const upgraded = await f.scan();
  assert.equal(upgraded.id, first.id); assert.equal(upgraded.status, "in_progress"); assert.equal(upgraded.progress, null);
  assert.equal(JSON.parse(fs.readFileSync(f.cacheFile)).sessions[f.id].meta.pendingUserSeq, 8);
  assert.equal((await f.scan()).updatedAt, upgraded.updatedAt);
});
