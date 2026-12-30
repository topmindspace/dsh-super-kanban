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
import { portableState } from "../server/portable-state.mjs";
import { changedSince, planSync } from "../server/sync-plan.mjs";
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

function home(t, withModel, { ignoreAfterFirst = false, modelTask } = {}) {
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
        : { tasks: [modelTask || { title: "Dashboard", status: "done", progress: 100 }] };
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
  return { root, id, txt, append, scan, cmd, cacheFile, get: route => request(svc, route),
    restart(fn) { svc.stop(); fn?.(); svc = createKanbanService({ ctx }); } };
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

async function proposed(t, newGoal = false) {
  const f = home(t, false, { modelTask: { title: "Different wording", goal: "Rephrased by model",
    status: "in_progress", nextSteps: ["Different step"] } });
  const { id } = await f.scan();
  async function op(name, args = {}) {
    const result = await f.cmd(name, { id, ...args });
    assert.equal(result.status, 200, name + ": " + result.data.message);
    return result.data.data;
  }
  const accepted = await op("task.accept");
  assert.equal(accepted.sessionContext.lastEventSeq, 7);
  function turn(seq, request, todo) {
    f.append("user/message", seq, f.txt(request));
    f.append("turn/start", seq + 1, {});
    f.append("todo/write", seq + 2, { todos: [{ content: todo, status: "pending" }] });
    f.append("turn/end", seq + 3, { reason: { kind: "completed" } });
  }
  turn(8, newGoal ? "新目标：申请展位" : "Please also verify staging.", newGoal ? "邮寄材料" : "New staging check");
  const card = await f.scan();
  assert.equal(card.scopeProposal.seq, 11);
  const task = async () => (await f.get("/state")).data.tasks.find(row => row.id === id);
  const resolve = async action => {
    const current = await task();
    return op("task.resolveScope", { action, proposalId: current.scopeProposal.id,
      expectedCreatedAt: current.createdAt, expectedUpdatedAt: current.updatedAt });
  };
  return { ...f, op, task, turn, resolve, accepted, card, stateFile: path.join(path.dirname(f.cacheFile), "state.json") };
}

for (const action of ["ignore", "create", "reopen"]) {
  test("a resolved input cannot reopen accepted work or propose itself again after " + action, async t => {
    const f = await proposed(t);
    const { task, created } = await f.resolve(action);
    let accepted = f.accepted;
    if (action === "reopen") {
      for (const item of task.subtasks.filter(row => !row.done))
        await f.op("task.toggleSubtask", { subtaskId: item.id, done: true });
      accepted = await f.op("task.accept");
    } else {
      if (action === "create") assert.equal(created.subtasks[0].text, "New staging check");
      await f.op("task.unlock", { fields: ["status"] });
    }
    const backup = (await f.get("/export")).data;
    const preview = await f.op("backup.preview", { backup });
    await f.op("backup.restore", { backup, ...preview });
    f.restart();
    const check = row => {
      assert.equal(row.status, "done");
      assert.equal(row.acceptedAt, accepted.acceptedAt);
      assert.deepEqual(row.subtasks, accepted.subtasks);
      assert.equal(row.scopeProposal, undefined);
    };
    check((await f.op("task.analyze")).task);
    await f.scan("full");
    check(await f.task());
    await f.op("settings.update", { patch: { aiEnabled: true } });
    const reconsidered = await f.op("task.analyze");
    assert.equal(reconsidered.aiCalls, 1);
    check(reconsidered.task);
    await f.op("settings.update", { patch: { aiEnabled: false } });
    f.turn(12, "Please test the fresh installation.", "Clean install");
    const next = (await f.op("task.analyze")).task;
    if (action === "reopen") assert.deepEqual(next.scopeProposal.subtasks, ["Clean install"]);
    else {
      assert.equal(next.status, "in_progress");
      assert.ok(next.subtasks.some(item => item.text === "Clean install" && !item.done));
    }
  });
}

test("merging a pending source cannot discard its decision, and a pending target survives merge and undo", async t => {
  const f = await proposed(t, true);
  const target = await f.op("task.create", { title: "另一个展览任务" });
  const before = fs.readFileSync(f.stateFile);
  const attempt = await f.cmd("task.merge", { id: target.id, sourceId: f.card.id });
  assert.equal(attempt.status, 409);
  assert.match(attempt.data.message, /新范围|scope/i);
  assert.deepEqual(fs.readFileSync(f.stateFile), before);
  const merged = await f.op("task.merge", { sourceId: target.id });
  assert.deepEqual(merged.scopeProposal, f.card.scopeProposal);
  await f.op("task.restore", { id: target.id });
  f.restart();
  assert.deepEqual((await f.task()).scopeProposal, f.card.scopeProposal);
  assert.equal((await f.task()).acceptedAt, f.accepted.acceptedAt);
});

for (const action of ["ignore", "create"]) {
  test("merging a resolved source cannot replay an earlier scope after " + action, async t => {
    const f = await proposed(t, true);
    const { task } = await f.resolve(action);
    const target = await f.op("task.create", { title: "另一个展览任务", goal: "核对海报" });
    const merge = () => f.op("task.merge", { id: target.id, sourceId: task.id });
    const first = await merge();
    assert.deepEqual(first.handledScopes, task.handledScopes);
    f.restart();
    await f.op("task.restore");
    assert.deepEqual((await f.task()).handledScopes, task.handledScopes);
    const other = (await f.get("/state")).data.tasks.find(item => item.id === target.id);
    assert.equal(other.handledScopes, undefined);
    assert.equal(other.primarySessionId, null);

    const merged = await merge();
    f.restart();
    const review = async () => (await f.op("task.analyze", { id: target.id })).task;
    const after = await review();
    assert.deepEqual(after.goal, merged.goal);
    assert.deepEqual(after.subtasks, merged.subtasks);
    assert.equal(after.scopeProposal, undefined);
    assert.deepEqual(after.handledScopes, task.handledScopes);
    f.turn(12, "新目标：复查灯光", "拍照");
    assert.ok((await review()).subtasks.some(row => row.text === "拍照"));
    assert.equal((await f.cmd("task.restore", { id: task.id })).status, 409);
  });
}

test("review decisions are independent across primary sessions and survive switching back", async t => {
  const f = await proposed(t);
  await f.resolve("ignore");
  const sessionId = "other-source";
  const directory = path.join(f.root, "sessions", "fixture", sessionId);
  fs.mkdirSync(directory, { recursive: true });
  const start = Date.now() - 30_000;
  const write = (type, seq, data) => fs.appendFileSync(path.join(directory, SESSION_FILE_NAME),
    zstdCompressSync(Buffer.from(JSON.stringify({ type, seq, data, time: start + seq }) + "\n")));
  write("session", 1, { id: sessionId, createdAt: start, cwd: f.root });
  write("user/message", 2, f.txt("Prepare an independent check."));
  write("turn/end", 3, { reason: { kind: "completed" } });
  await f.op("task.linkSession", { sessionId, primary: true });
  write("user/message", 4, f.txt("Check last week's report."));
  write("turn/start", 5, {});
  write("todo/write", 6, { todos: [{ content: "Independent check", status: "pending" }] });
  write("turn/end", 7, { reason: { kind: "completed" } });
  const other = (await f.op("task.analyze")).task.scopeProposal;
  assert.equal(other.sessionId, sessionId);
  assert.equal(other.seq, 7);
  assert.deepEqual(other.subtasks, ["Independent check"]);
  await f.resolve("ignore");
  await f.op("task.linkSession", { sessionId: f.id, primary: true });
  await f.op("settings.update", { patch: { aiEnabled: true } });
  f.restart();
  const { task } = await f.op("task.analyze");
  assert.equal(task.scopeProposal, undefined);
  assert.deepEqual(task.handledScopes, [{ sessionId: f.id, seq: 11 }, { sessionId, seq: 7 }]);
  assert.equal(task.acceptedAt, f.accepted.acceptedAt);
});

test("a previous release's exact dismissed proposal still blocks an unlocked automatic reopen", async t => {
  const f = await proposed(t);
  await f.resolve("ignore");
  f.restart(() => {
    const state = JSON.parse(fs.readFileSync(f.stateFile));
    delete state.tasks[0].handledScopes;
    fs.writeFileSync(f.stateFile, JSON.stringify(state));
  });
  await f.op("task.unlock", { fields: ["status"] });
  const { task } = await f.op("task.analyze");
  assert.equal(task.acceptedAt, f.accepted.acceptedAt);
  assert.deepEqual(task.subtasks, f.accepted.subtasks);
  assert.equal(task.scopeProposal, undefined);
  // The exact match identified which source input the old hash represented.
  // An alternate model description after restart must use that same decision.
  await f.op("settings.update", { patch: { aiEnabled: true } });
  f.restart();
  assert.equal((await f.op("task.analyze")).task.scopeProposal, undefined);
});

for (const change of ["criteria", "sync", "assistant", "owner edits"]) {
  test("pending or dismissed scope stays isolated when acceptance is invalidated by " + change, async t => {
    const f = await proposed(t, true);
    const criteria = "Owner-edited verification";
    if (change === "sync") {
      f.restart(() => {
        const state = JSON.parse(fs.readFileSync(f.stateFile));
        const { nextBaseline: baseline } = changedSince({ state });
        const incoming = structuredClone(state);
        incoming.tasks[0].acceptanceCriteria = criteria;
        const preview = planSync({ state, incoming, baseline });
        const choices = Object.fromEntries(preview.conflicts.map(c => [c.id, "incoming"]));
        const { merged } = planSync({ state, incoming, baseline, choices });
        fs.writeFileSync(f.stateFile, JSON.stringify(merged));
      });
    } else await f.op("task.update", { patch: { acceptanceCriteria: criteria,
      ...(change === "owner edits" && { title: "Owner title", goal: "Owner goal", nextSteps: ["Owner priority"] }) } });
    const edited = await f.task();
    assert.equal(edited.acceptedAt, undefined);
    assert.equal(edited.acceptanceCriteria, criteria);
    if (change === "assistant") f.append("assistant/message", 12, { message: f.txt("New assistant note") });
    await f.scan(change === "assistant" ? "incremental" : "full");
    const check = async pending => {
      const row = await f.task();
      for (const key of ["title", "goal", "subtasks", "nextSteps", "acceptanceCriteria", "keyFacts", "evidence"])
        assert.deepEqual(row[key], edited[key], key);
      assert.equal(Boolean(row.scopeProposal), pending);
      const snapshot = portableState((await f.get("/export")).data.state);
      assert.doesNotMatch(JSON.stringify(snapshot), /申请展位|邮寄材料|handledScopes|ignoredScope/);
      assert.doesNotMatch((await f.op("task.continuePrompt", { purpose: "portable" })).prompt, /申请展位|邮寄材料/);
    };
    await check(true);
    await f.op("task.analyze");
    await check(true);
    await f.resolve("ignore");
    f.restart();
    await f.scan("full");
    await check(false);
    f.append("assistant/message", 13, { message: f.txt("A late reply without a new owner request.") });
    await f.op("task.analyze");
    await check(false);
    f.turn(14, "新目标：提交许可", "核对条款");
    const fresh = (await f.op("task.analyze")).task;
    assert.equal(fresh.scopeProposal.goal, "提交许可");
    assert.deepEqual(fresh.scopeProposal.subtasks, ["核对条款"]);
    assert.deepEqual(fresh.goal, edited.goal);
  });
}

test("a pending proposal keeps legacy disk-only locks after an edit invalidates the receipt", async t => {
  const f = await proposed(t, true);
  const row = await f.op("task.update", { patch: { acceptanceCriteria: "Check shipment" } });
  assert.equal(row.acceptedAt, undefined);
  const saved = JSON.parse(fs.readFileSync(f.stateFile)).tasks[0];
  assert.equal(saved.scopeProposal.id, row.scopeProposal.id);
  assert.ok(saved.lockedFields.includes("goal"));
  f.restart();
  assert.deepEqual((await f.task()).lockedFields, row.lockedFields);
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
