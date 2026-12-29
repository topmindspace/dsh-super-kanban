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

function home(t, withModel, { ignoreAfterFirst = false } = {}) {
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
  let calls = 0;
  const ctx = { logger: { info() {}, warn() {} }, get(k) {
    if (k === "llm") return { listProviders: () => [{ id: "mock" }], async *stream() {
      const result = ignoreAfterFirst && calls++ > 0 ? { ignore: true, tasks: [] }
        : { tasks: [{ title: "Dashboard", status: "done", progress: 100 }] };
      yield { type: "text-delta", index: 0, text: JSON.stringify(result) };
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

for (const withModel of [false, true]) test((withModel ? "model + fallback" : "rules") +
  ": unfinished verification beats all checked boxes, survives restart and clears after a real follow-up", async t => {
  const f = home(t, withModel);
  const first = await f.scan();
  assert.equal(first.status, "done");
  f.append("user/message", 8, f.txt("补完真机验证。"));
  f.append("turn/start", 9, {});
  f.append("todo/write", 10, { todos: [{ content: "Prepare the build", status: "completed" }] });
  f.append("assistant/message", 11, { message: f.txt("构建已完成，还没验证完。") });
  f.append("turn/end", 12, { reason: { kind: "completed" } });
  const check = card => {
    assert.equal(card.status, "in_progress");
    assert.equal(card.progress, null);
    assert.equal(card.sessionContext.verificationPending, true);
    assert.equal(card.completionBasis, null);
    assert.ok(card.subtasks[0].done, "preserve the actual checklist");
  };
  check(await f.scan());
  const review = async () => (await f.cmd("task.analyze", { id: first.id })).data.data;
  const verdict = await review();
  assert.equal(verdict.aiCalls, withModel ? 1 : 0);
  check(verdict.task);
  assert.match(verdict.task.ai.reason, /验证/);
  const draft = (await f.cmd("task.continuePrompt", { id: first.id })).data.data;
  assert.match(draft.prompt, /验证尚未完成/);
  assert.match(draft.prompt, /通过、失败或无法验证/);
  assert.doesNotMatch(draft.prompt, /进度 100%/);
  f.restart();
  check(await f.scan("full"));
  f.append("user/message", 13, f.txt("继续验证"));
  f.append("turn/start", 14, {});
  f.append("todo/write", 15, { todos: [{ content: "Device check", status: "completed" }] });
  f.append("assistant/message", 16, { message: f.txt("真机验证已通过。") });
  f.append("turn/end", 17, { reason: { kind: "completed" } });
  const complete = (await review()).task;
  assert.equal(complete.status, "done");
  assert.equal(complete.completionBasis, "session_todos");
  assert.equal(complete.progress, 100);
  assert.equal(complete.sessionContext.verificationPending, false);
});

test("a discussion cannot replace a bound checklist or progress, even after an explicit review", async t => {
  const f = home(t, true);
  f.append("user/message", 8, f.txt("Prepare a release and verify it"));
  f.append("turn/start", 9, {});
  f.append("todo/write", 10, { todos: [{ content: "Prepare", status: "completed" }, { content: "Verify", status: "pending" }] });
  f.append("turn/end", 11, { reason: { kind: "completed" } });
  const card = await f.scan();
  assert.equal(card.status, "in_progress");
  assert.equal(card.progress, 50);
  f.append("user/message", 12, f.txt("只讨论测试失败后的发布策略，先不动手。"));
  f.append("turn/start", 13, {});
  f.append("todo/write", 14, { todos: [{ content: "Brainstorm", status: "completed" }] });
  f.append("assistant/message", 15, { message: f.txt("可以分批发布。") });
  f.append("turn/end", 16, { reason: { kind: "completed" } });
  const assertSameWork = current => {
    assert.equal(current.status, card.status);
    assert.equal(current.progress, card.progress);
    assert.deepEqual(current.subtasks, card.subtasks);
  };
  assertSameWork(await f.scan("full"));
  const verdict = (await f.cmd("task.analyze", { id: card.id })).data.data;
  assert.equal(verdict.aiCalls, 0);
  assert.match(verdict.message, /讨论/);
  assertSameWork(verdict.task);
  f.restart();
  assertSameWork(await f.scan());
});

test("new session todos do not turn into fake checkmarks on a manually accepted task", async t => {
  const f = home(t, false);
  const card = await f.scan();
  const accepted = (await f.cmd("task.accept", { id: card.id })).data.data;
  f.append("user/message", 8, f.txt("Please also verify staging."));
  f.append("turn/start", 9, {});
  f.append("todo/write", 10, { todos: [{ content: "New staging check", status: "pending" }] });
  f.append("turn/end", 11, { reason: { kind: "completed" } });
  for (const saved of [await f.scan(), (await f.cmd("task.analyze", { id: card.id })).data.data.task]) {
    assert.equal(saved.status, "done");
    assert.equal(saved.completionBasis, "user");
    assert.equal(saved.acceptedAt, accepted.acceptedAt);
    assert.deepEqual(saved.subtasks, accepted.subtasks);
    assert.equal(saved.sessionContext.todoDone, 0);
    assert.deepEqual(saved.scopeProposal.subtasks, ["New staging check"]);
  }
  const imported = (await f.cmd("task.importTodos", { id: card.id })).data.data;
  assert.equal(imported.status, "in_progress");
  assert.ok(imported.subtasks.some(item => item.text === "New staging check" && !item.done));
});

test("a completed earlier checklist cannot stand in for an unanswered part of a later request", async t => {
  const f = home(t, true);
  const original = await f.scan();
  assert.equal(original.status, "done");
  await f.cmd("settings.update", { patch: { aiEnabled: false } });
  f.append("user/message", 8, f.txt("Also deliver the deployment notes."));
  f.append("turn/start", 9, {});
  f.append("assistant/message", 10, { message: f.txt("I will start on that next.") });
  f.append("turn/end", 11, { reason: { kind: "completed" } });
  const after = await f.scan();
  assert.equal(after.status, "in_progress");
  assert.equal(after.progress, null);
  assert.deepEqual(after.subtasks, original.subtasks);
  assert.equal(after.sessionContext.progressUnconfirmed, true);
});

test("a prior half-finished checklist remains readable without estimating a new request from it", async t => {
  const f = home(t, false);
  f.append("todo/write", 8, { todos: [
    { content: "Prepare staging", status: "completed" }, { content: "Verify staging", status: "pending" },
  ] });
  f.append("turn/end", 9, { reason: { kind: "completed" } });
  const original = await f.scan();
  assert.equal(original.progress, 50);
  f.append("user/message", 10, f.txt("Write a guide to the deployment process."));
  f.append("turn/start", 11, {});
  f.append("assistant/message", 12, { message: f.txt("I will start on that next.") });
  f.append("turn/end", 13, { reason: { kind: "completed" } });
  const after = await f.scan();
  assert.equal(after.sessionContext.previousChecklist, true);
  assert.equal(after.progress, null);
  assert.deepEqual(after.subtasks, original.subtasks);
  f.append("todo/write", 14, { todos: [{ content: "Write the guide", status: "pending" }] });
  const fresh = await f.scan();
  assert.ok(!fresh.sessionContext.previousChecklist);
  assert.equal(fresh.progress, 0);
});

test("model ignore cannot keep a superseded automatic completion after the owner requests follow-up work", async t => {
  const f = home(t, true, { ignoreAfterFirst: true });
  const first = await f.scan();
  assert.equal(first.completionBasis, "session_todos");
  f.append("user/message", 8, f.txt("Also prepare the deployment guide."));
  f.append("turn/start", 9, {});
  f.append("assistant/message", 10, { message: f.txt("I will start on that next.") });
  f.append("turn/end", 11, { reason: { kind: "completed" } });
  const verdict = (await f.cmd("task.analyze", { id: first.id })).data.data;
  assert.equal(verdict.aiCalls, 1);
  assert.equal(verdict.task.status, "in_progress");
  assert.equal(verdict.task.progress, null);
  assert.equal(verdict.task.completionBasis, null);
  assert.equal(verdict.engine, "rules");
  f.restart();
  const replay = await f.scan("full");
  assert.equal(replay.status, "in_progress");
  assert.equal(replay.progress, null);
});

test("fresh clipped plans measure all rows even between a follow-up request and turn end", async t => {
  const f = home(t, false);
  const first = await f.scan();
  assert.equal(first.status, "done");
  f.append("user/message", 8, f.txt("Verify the twenty target environments."));
  const todos = Array.from({ length: 20 }, (_, i) => ({ content: "Target " + i, status: i ? "completed" : "pending" }));
  f.append("todo/write", 9, { todos });
  const current = await f.scan();
  assert.equal(current.sessionContext.pendingUserSeq, 8);
  assert.equal(current.sessionContext.todoCoverage, "clipped");
  assert.equal(current.progress, 95);
});

test("releasing an accepted status lets a new plan reopen work while the model is offline", async t => {
  const f = home(t, true);
  const original = await f.scan();
  await f.cmd("settings.update", { patch: { aiEnabled: false } });
  const accepted = (await f.cmd("task.accept", { id: original.id })).data.data;
  assert.equal(accepted.completionBasis, "user");
  const restored = (await f.cmd("task.unlock", { id: original.id, fields: ["status"] })).data.data;
  assert.equal(restored.status, "done");
  assert.equal(restored.acceptedAt, accepted.acceptedAt);
  f.restart();
  f.append("user/message", 8, f.txt("Please also verify staging."));
  f.append("turn/start", 9, {});
  f.append("todo/write", 10, { todos: [{ content: "Verify staging", status: "pending" }] });
  f.append("turn/end", 11, { reason: { kind: "completed" } });
  const next = await f.scan();
  assert.equal(next.status, "in_progress");
  assert.equal(next.completionBasis, null);
  assert.equal(next.subtasks[0].done, false);
  assert.equal(next.progress, 0);
});

for (const unlocked of [false, true]) test("an old receipt without a lock is not permission to adopt a new goal (explicit unlock " + unlocked + ")", async t => {
  const f = home(t, false);
  const original = await f.scan();
  const accepted = (await f.cmd("task.accept", { id: original.id })).data.data;
  if (unlocked) await f.cmd("task.unlock", { id: original.id, fields: ["status"] });
  f.restart(() => {
    if (unlocked) return;
    const file = path.join(path.dirname(f.cacheFile), "state.json");
    const state = JSON.parse(fs.readFileSync(file, "utf8"));
    const [task] = state.tasks;
    task.lockedFields = [];
    delete task.acceptedScope;
    task.history = [];
    fs.writeFileSync(file, JSON.stringify(state));
  });
  f.append("user/message", 8, f.txt("新目标：申请展位"));
  f.append("turn/start", 9, {});
  f.append("todo/write", 10, { todos: [{ content: "邮寄材料", status: "pending" }] });
  f.append("turn/end", 11, { reason: { kind: "completed" } });
  const next = await f.scan();
  assert.equal(next.acceptedAt, accepted.acceptedAt);
  assert.deepEqual(next.goal, accepted.goal);
  assert.deepEqual(next.subtasks, accepted.subtasks);
  assert.equal(next.scopeProposal.goal, "申请展位");
  assert.deepEqual(next.scopeProposal.subtasks, ["邮寄材料"]);
});
