import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { setTimeout as sleep } from "node:timers/promises";
import { zstdCompressSync } from "node:zlib";
import { createKanbanService } from "../server/service.mjs";
import { createStore, createEmptyState, stableTaskId, truncateTask } from "../server/store.mjs";
import { extractSubtasks, SESSION_FILE_NAME } from "../server/sessions.mjs";
import { cardFixture, request } from "./helpers/card-write-fixture.mjs";

const id = "card-0", sid = "session-0";
function fixture(t, prepare) {
  const f = cardFixture({ createKanbanService, createStore, createEmptyState }, 1, state => {
    Object.assign(state.tasks[0], { subtasks: [], origin: "auto", history: [], acceptanceCriteria: "Review before accepting." });
    prepare?.(state);
  });
  t.after(f.dispose);
  const command = (op, payload = {}) => f.command(op, { id, ...payload });
  async function ok(op, payload = {}) {
    const r = await command(op, payload);
    assert.equal(r.status, 200, op + ": " + r.data.message);
    return r.data.data;
  }
  async function scan(mode = "incremental") {
    await ok("scan.start", { mode });
    for (let i = 0; i < 1000; i++) {
      const board = (await f.board()).data;
      if (board.scan.state !== "running") { assert.equal(board.scan.resultKind, "complete"); return board; }
      await sleep(5);
    }
    assert.fail("scan did not finish");
  }
  const file = path.join(f.home, "sessions", "fixture", sid, SESSION_FILE_NAME);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const stamp = Date.now() - 120_000; let seq = 0;
  function append(type, data) {
    const row = { type, seq: ++seq, time: stamp + seq * 10, data };
    fs.appendFileSync(file, zstdCompressSync(Buffer.from(JSON.stringify(row) + "\n")));
    return seq;
  }
  append("session", { id: sid, createdAt: stamp, cwd: f.home });
  append("user/message", { content: [{ type: "text", text: "Implement the release checklist, verify the artifacts and prepare delivery." }] });
  append("turn/start", { turn: 1 });
  const snapshot = rows => append("todo/write", { todos: rows.map(([content, done]) => ({ content, status: done ? "completed" : "pending" })) });
  const end = () => append("turn/end", { reason: { kind: "completed" } });
  return { f, file, command, ok, scan, append, snapshot, end, card: () => f.disk().tasks.find(x => x.id === id) };
}
const rows = card => card.subtasks.map(x => x.text);
function legacy(sessionId, seq, text) {
  const [row] = extractSubtasks({ id: sessionId, todoSnapshots: [{ seq, todos: [{ content: text, status: "pending" }] }] });
  delete row.sessionId; return row;
}

test("an authoritative import removes expired source rows and releases acceptance; an empty snapshot clears generated progress", async t => {
  const { f, ok, command, snapshot, end, card, file } = fixture(t);
  snapshot([["Verified", true], ["Retired", false]]); end();
  assert.equal((await ok("task.importTodos")).progress, 50);
  snapshot([["Verified", true]]); end();
  const narrowed = await ok("task.importTodos"); assert.deepEqual(rows(narrowed), ["Verified"]);
  assert.equal(narrowed.progress, 100); assert.equal(narrowed.subtasks[0].sessionId, sid);
  assert.equal((await ok("task.accept")).completionBasis, "user");
  snapshot([["Keep working", false]]); end();
  assert.equal((await ok("task.importTodos")).status, "in_progress");
  const revision = card().updatedAt; snapshot([]); end();
  const sourceBytes = fs.readFileSync(file);
  const cleared = await ok("task.importTodos"); assert.deepEqual(cleared.subtasks, []); assert.equal(cleared.progress, null);
  assert.equal((await command("task.importTodos", { expectedUpdatedAt: revision })).status, 409);
  f.restart(); assert.deepEqual(card(), cleared);
  assert.deepEqual(await ok("task.importTodos"), cleared, "same authoritative snapshot cannot add history or change the revision");
  assert.deepEqual(fs.readFileSync(file), sourceBytes);
});

test("retire only proved source-owned rows; protect foreign/ambiguous legacy rows, AI rows, and both types of owner work", async t => {
  const foreign = legacy("session-1", 2, "Foreign legacy");
  const known = legacy(sid, 2, "Obsolete legacy");
  const keep = [foreign, { id: "unknown", text: "Unknown owner", source: "todo", seq: 2, done: false },
    { id: "m", text: "Manual", source: "manual", done: false, seq: null },
    { id: "x", text: "Model suggestion", source: "ai", seq: 2, done: false }];
  const { ok, snapshot, end, f, card } = fixture(t, state => { state.tasks[0].subtasks = [known, ...keep]; });
  let old = await ok("task.importTodos");
  assert.ok(rows(old).includes(known.text), "absence of any todo/write must not remove earlier work");
  snapshot([["My checkbox", false]]); end();
  old = await ok("task.importTodos"); assert.ok(!rows(old).includes(known.text));
  const mine = old.subtasks.find(x => x.text === "My checkbox");
  await ok("task.toggleSubtask", { subtaskId: mine.id, done: true });
  snapshot([]); end(); const latest = await ok("task.importTodos");
  assert.deepEqual(new Set(rows(latest)), new Set([...keep.map(x => x.text), mine.text]));
  assert.deepEqual(latest.subtasks.find(x => x.text === mine.text), { ...mine, done: true, doneByUser: true });
  f.restart(); assert.deepEqual(card(), latest);
});

test("merging identical checklist text from two sessions preserves both owners across restart and primary deletion", async t => {
  const { f, ok, command, card, snapshot, end } = fixture(t, state => {
    const main = state.tasks[0], foreignId = "session-1";
    const [foreign] = extractSubtasks({ id: foreignId,
      todoSnapshots: [{ seq: 7, todos: [{ content: "Shared verification", status: "pending" }] }] });
    // Covers a legacy untagged second origin, not only new provenance fields.
    delete foreign.sessionId;
    state.tasks.push({ ...structuredClone(main), id: "card-1", primarySessionId: foreignId,
      sessions: [{ id: foreignId }], subtasks: [foreign] });
  });
  snapshot([["Shared verification", true]]); end(); await ok("task.importTodos");
  const [source] = f.disk().tasks.find(x => x.id === "card-1").subtasks;
  await ok("task.merge", { sourceId: "card-1" });
  assert.deepEqual(rows(card()), ["Shared verification"]); assert.equal(card().subtasks[0].done, true);
  f.restart(); snapshot([]); end();
  assert.deepEqual((await ok("task.importTodos")).subtasks, [source],
    "foreign pending state and command ID return, not the deleted primary's checked state");
  assert.equal((await command("task.accept")).status, 409);
  const single = card(); assert.deepEqual(await ok("task.importTodos"), single);
});

test("stored checklist attributions are bounded and strip unknown backup fields", () => {
  const noisy = Array.from({ length: 100 }, (_, i) => ({ id: String(i), seq: i + 1, done: false,
    sessionId: "src-" + i, huge: "unrelated input" }));
  noisy[0].sessionId = "too long".repeat(50);
  const task = { id, subtasks: [
    { id: "generated", text: "Shared", source: "todo", otherTodoSources: noisy },
    { id: "manual", text: "Mine", source: "manual", otherTodoSources: noisy },
  ] };
  truncateTask(task);
  const owner = task.subtasks.find(row => row.source === "manual");
  const imported = task.subtasks.find(row => row.source === "todo");
  assert.equal(owner.otherTodoSources, undefined);
  assert.ok(imported.otherTodoSources.length > 0 && imported.otherTodoSources.length <= 11);
  assert.ok(imported.otherTodoSources.every(ref => !("huge" in ref) && ref.sessionId.length <= 200));
  assert.equal(imported.todoSourcesIncomplete, true);
});

test("locked, historical, incomplete or clipped projections do not certify deletion", async t => {
  const { ok, snapshot, append, end, f, card } = fixture(t);
  snapshot([["Keep old step", false]]); end(); await ok("task.importTodos");
  await ok("task.update", { patch: { title: "Locked" }, lockFields: ["subtasks"] });
  snapshot([]); end(); assert.deepEqual(rows(await ok("task.importTodos")), ["Keep old step"]);
  await ok("task.unlock", { fields: ["subtasks"] });
  snapshot([["Different", false]]); end(); append("turn/start", { turn: 2 });
  assert.deepEqual(rows((await ok("task.analyze")).task), ["Keep old step"], "do not use an older unfinished snapshot as replacement");
  // Duplicate rows leave spare visible slots while the authoritative source is larger than the 12-row projection.
  snapshot([...Array.from({ length: 12 }, () => ["Displayed repeated step", false]), ["Keep old step", false]]); end();
  assert.ok(rows(await ok("task.importTodos")).includes("Keep old step"));
  append("todo/write", { todos: [null, { content: "" }] }); end();
  assert.ok(rows(await ok("task.importTodos")).includes("Keep old step"), "malformed input is not a deliberate clear");
  const before = card(); f.restart(); assert.deepEqual(card(), before);
});

for (const engine of ["rules", "llm"]) test(engine + " incremental scan reconciles an unchanged pre-upgrade cache once and notices a later empty snapshot", async t => {
  const { f, ok, card, snapshot, end, scan } = fixture(t, state => {
    if (engine === "llm") state.tasks[0].ai = { engine: "llm", analyzedAt: new Date().toISOString(), reason: "Prior synthetic verdict" };
  });
  snapshot([["Keep result", true], ["Retired", false]]); end(); await scan();
  const obsolete = card().subtasks.find(x => x.text === "Retired"); assert.ok(obsolete);
  snapshot([["Keep result", true]]); end(); await scan();
  assert.deepEqual(rows(card()), ["Keep result"]); assert.equal(card().ai.engine, engine);
  const cacheFile = path.join(f.home, "storages", "super-kanban", "sessions-cache.json");
  const cache = JSON.parse(fs.readFileSync(cacheFile)); delete cache.sessions[sid].meta.todoSyncRev;
  const state = f.disk(); const oldStyle = { ...obsolete }; delete oldStyle.sessionId;
  state.tasks[0].subtasks.push(oldStyle);
  fs.writeFileSync(cacheFile, JSON.stringify(cache)); fs.writeFileSync(f.stateFile, JSON.stringify(state)); f.restart();
  await scan(); const upgraded = card(); assert.deepEqual(rows(upgraded), ["Keep result"]);
  assert.equal(JSON.parse(fs.readFileSync(cacheFile)).sessions[sid].meta.todoSyncRev, 1);
  await scan(); assert.equal(card().updatedAt, upgraded.updatedAt);
  snapshot([]); end(); await scan(); assert.deepEqual(rows(card()), []); assert.equal(card().ai.engine, engine);
  await ok("task.accept");
});

test("archived rules verdict is frozen across drawer and full scans; restore consumes unseen input without duplicating the card", async t => {
  const { f, file, snapshot, end, ok, scan, command, card } = fixture(t, state => { state.tasks[0].acceptanceCriteria = ""; });
  snapshot([["Delivered", true]]); end(); await scan(); assert.equal(card().status, "done");
  const archived = await ok("task.archive"); snapshot([["New work", false]]); end();
  const bytes = fs.readFileSync(f.stateFile);
  const deferred = await command("task.analyze"); assert.equal(deferred.status, 409); assert.match(deferred.data.message, /恢复|restore/i);
  assert.deepEqual(fs.readFileSync(f.stateFile), bytes);
  const b = await scan("full"); assert.equal(b.tasks.length, 1); assert.deepEqual(card(), archived);
  f.restart();
  // Cold LRU, same bytes. The deferred apply must not force the archived
  // session to be reopened on every incremental scan.
  const read = fs.readFileSync; let transcriptReads = 0;
  const spy = t.mock.method(fs, "readFileSync", function(name, ...args) {
    if (name === file) transcriptReads++;
    return read.call(this, name, ...args);
  });
  await scan(); await scan(); assert.equal(transcriptReads, 0); spy.mock.restore();
  await ok("task.archive", { archived: false }); const restored = await scan();
  assert.equal(restored.tasks.length, 1); assert.equal(card().status, "in_progress"); assert.deepEqual(rows(card()), ["New work"]);
});

test("an archived first slot never consumes an active sibling's model verdict or causes a duplicate", async t => {
  const archivedId = stableTaskId(sid, 0), activeId = stableTaskId(sid, 1);
  const { f, append, snapshot, end, scan } = fixture(t, state => {
    const first = state.tasks[0]; Object.assign(first, { id: archivedId, archived: true, title: "Archived first slot", status: "done" });
    state.tasks.push({ ...structuredClone(first), id: activeId, archived: false, title: "Active second slot", status: "in_progress",
      ai: { engine: "llm", analyzedAt: new Date().toISOString(), reason: "Prior synthetic verdict" } });
  });
  append("user/message", { content: [{ type: "text", text: "Check the second deliverable before accepting either card." }] });
  snapshot([["Still active", false]]); end();
  const [archived, active] = f.disk().tasks;
  await scan();
  assert.deepEqual(f.disk().tasks, [archived, active],
    "archiving a sibling does not assign the shared session checklist to the remaining card");

  const state = f.disk(); state.settings.aiEnabled = true; createStore({ dshHome: f.home }).saveState(state);
  let calls = 0;
  const llm = { listProviders: () => [{ id: "mock" }], async *stream() {
    calls++;
    yield { type: "text-delta", index: 0, text: JSON.stringify({ tasks: [
      { title: "Active second slot", tags: ["active-slot"], status: "in_progress",
        subtasks: [{ text: "Check this subject", done: false }] },
      { title: "Archived first slot", tags: ["retired-slot"], status: "in_progress" },
    ] }) };
    yield { type: "finish", reason: { kind: "stop" } };
  }};
  const svc = createKanbanService({ ctx: { logger: { info() {}, warn() {} }, get: k => k === "llm" ? llm :
    k === "agentDefaultModel" ? { currentSelection: () => ({ provider: "mock", model: "test" }) } : undefined } });
  t.after(() => svc.stop());
  assert.equal((await request(svc, "/command", { op: "scan.start", payload: { mode: "full" } })).status, 200);
  let board;
  for (let i = 0; i < 1000; i++) {
    board = (await request(svc, "/state")).data;
    if (board.scan.state !== "running") break;
    await sleep(5);
  }
  assert.equal(board.scan.resultKind, "complete"); assert.equal(calls, 1);
  const cards = f.disk().tasks;
  assert.equal(cards.length, 2); assert.deepEqual(cards.find(c => c.id === archivedId), archived);
  assert.deepEqual(cards.find(c => c.id === activeId).tags, ["active-slot"]);
  assert.deepEqual(rows(cards.find(c => c.id === activeId)), ["Check this subject"]);
});

test("archive/restore races cancel analysis reads and model writeback, releasing the lane", { timeout: 15000 }, async t => {
  const { f, snapshot, end } = fixture(t); snapshot([["Draft work", false]]); end();
  const state = f.disk(); state.settings.aiEnabled = true; createStore({ dshHome: f.home }).saveState(state);
  let calls = 0, entered = Promise.withResolvers(), continueCall = Promise.withResolvers();
  const llm = { listProviders: () => [{ id: "mock" }], async *stream() {
    calls++; entered.resolve(); await continueCall.promise;
    yield { type: "text-delta", index: 0, text: JSON.stringify({ tasks: [{ title: "Provider verdict", status: "done" }] }) };
    yield { type: "finish", reason: { kind: "stop" } };
  }};
  const svc = createKanbanService({ ctx: { logger: { info() {}, warn() {} }, get: k => k === "llm" ? llm :
    k === "agentDefaultModel" ? { currentSelection: () => ({ provider: "mock", model: "test" }) } : undefined } });
  t.after(() => svc.stop());
  const cmd = (op, p={}) => request(svc, "/command", { op, payload: { id, ...p } });
  const board = async () => (await request(svc, "/state")).data;
  const original = Worker.prototype.postMessage;
  let reads = 0, hold = null;
  t.mock.method(Worker.prototype, "postMessage", function(msg, ...args) {
    if (msg?.task?.kind === "taskRules") {
      reads++;
      if (hold) { hold.resolve(() => original.call(this, msg, ...args)); return; }
    }
    return original.call(this, msg, ...args);
  });
  assert.equal((await cmd("task.archive")).status, 200);
  assert.equal((await cmd("task.analyze")).status, 409); assert.equal(reads, 0); assert.equal(calls, 0);
  await cmd("task.archive", { archived: false });
  hold = Promise.withResolvers(); const cold = cmd("task.analyze"), release = await hold.promise; hold = null;
  await cmd("task.archive"); await cmd("task.archive", { archived: false }); release();
  assert.equal((await cold).status, 409); assert.equal(calls, 0); assert.equal((await board()).usage.budgetUsed, 0);
  const stale = cmd("task.analyze"); await entered.promise;
  const archived = (await cmd("task.archive")).data.data; continueCall.resolve();
  assert.equal((await stale).status, 409); const b = await board();
  assert.deepEqual(b.tasks[0].updatedAt, archived.updatedAt); assert.equal(b.tasks[0].archived, true);
  assert.equal(b.usage.budgetUsed, 1); assert.equal(calls, 1);
  await cmd("task.archive", { archived: false });
  assert.equal((await cmd("task.analyze")).status, 200); assert.equal(calls, 2);
});

test("a partially readable native checklist never certifies completion, including after a restart or a completed older snapshot", async t => {
  const { f, ok, append, snapshot, end, scan, card } = fixture(t, state => { state.tasks[0].acceptanceCriteria = ""; });
  snapshot([["First milestone", true]]); end(); await scan();
  assert.equal(card().completionBasis, "session_todos");
  append("todo/write", { todos: [{ content: "First milestone", status: "completed" }, { status: "pending" }] }); end();
  await scan(); let current = card();
  assert.notEqual(current.status, "done"); assert.notEqual(current.completionBasis, "session_todos"); assert.equal(current.progress, null);
  assert.equal(current.sessionContext.todoCoverage, "partial");
  assert.ok(current.subtasks.some(item => item.text === "First milestone"), "a broken projection cannot remove known work");
  assert.ok(!/待办 1\/1|子任务完成 1\/1|1\/1 todo/i.test(current.ai.reason + JSON.stringify(current.keyFacts)));
  f.restart(); current = (await ok("task.analyze")).task;
  assert.notEqual(current.status, "done"); assert.equal(current.progress, null);
  // An unrecognized replacement is not permission to reuse yesterday's complete snapshot.
  append("todo/write", { todos: "unsupported shape" }); end(); await scan();
  assert.equal(card().sessionContext.todoCoverage, "partial"); assert.equal(card().progress, null);
  snapshot([["First milestone", true], ["Publish after review", false]]); end(); await scan();
  assert.equal(card().progress, 50); assert.notEqual(card().sessionContext.todoCoverage, "partial");
  snapshot([["First milestone", true], ["Publish after review", true]]); end(); await scan();
  assert.equal(card().status, "done"); assert.equal(card().progress, 100); assert.equal(card().completionBasis, "session_todos");
});

test("a bounded checklist shows a real open action and uses the whole source denominator, not its first 12 rows", async t => {
  const { f, ok, command, snapshot, end, scan, card } = fixture(t, state => { state.tasks[0].acceptanceCriteria = ""; });
  const sourceRows = Array.from({ length: 12 }, (_, i) => ["Completed " + i, true]);
  snapshot([...sourceRows, ["Unfinished sign-off", false]]); end(); await scan();
  const current = card();
  assert.notEqual(current.status, "done"); assert.equal(current.progress, 92);
  assert.equal(current.sessionContext.todoCoverage, "clipped"); assert.equal(current.sessionContext.todoTotal, 13);
  assert.equal(current.subtasks.length, 12);
  assert.ok(current.subtasks.some(x => x.text === "Unfinished sign-off" && !x.done));
  assert.equal((await command("task.accept")).status, 409, "the actual remaining action is visible and blocks ordinary acceptance");
  f.restart(); assert.equal((await ok("task.analyze")).task.progress, 92);
  await ok("task.update", { patch: { progress: 34 }, lockFields: ["progress"] }); await scan();
  assert.equal(card().progress, 34, "manual progress still wins");
});

for (const previous of ["rules", "llm", "accepted"]) test(previous + ": an unchanged pre-upgrade partial checklist is reconciled without buying another verdict or dropping human acceptance", async t => {
  const { f, append, end, scan, card } = fixture(t, state => { state.tasks[0].acceptanceCriteria = ""; });
  append("todo/write", { todos: [{ content: "Readable step", status: "completed" }, null] }); end(); await scan();
  const cacheFile = path.join(f.home, "storages", "super-kanban", "sessions-cache.json");
  const cache = JSON.parse(fs.readFileSync(cacheFile)); delete cache.sessions[sid].meta.todoSnapshotIncomplete;
  fs.writeFileSync(cacheFile, JSON.stringify(cache));
  const state = f.disk(), before = state.tasks[0], accepted = previous === "accepted";
  delete before.sessionContext.todoCoverage; before.status = "done"; before.progress = 100;
  before.completionBasis = accepted ? "user" : "session_todos"; before.ai.engine = previous === "llm" ? "llm" : "rules";
  if (accepted) { before.lockedFields = ["status"]; before.acceptedAt = new Date().toISOString();
    before.history.push({kind:"status",from:"in_progress",to:"done",by:"user",action:"accept",at:before.acceptedAt}); }
  fs.writeFileSync(f.stateFile, JSON.stringify(state)); f.restart();
  const updated = await scan();
  assert.equal(updated.usage.budgetUsed, 0); assert.equal(card().sessionContext.todoCoverage, "partial");
  assert.equal(card().status === "done", accepted); assert.equal(card().progress, accepted ? 100 : null);
  assert.equal(card().ai.engine, previous === "llm" ? "llm" : "rules");
  if (accepted) assert.equal(card().acceptedAt, before.acceptedAt);
  const stamp = card().updatedAt; await scan(); assert.equal(card().updatedAt, stamp, "migration settles on the same source");
});

test("an explicit mock AI Done and 100% cannot convert partial todos into a current or historical completion", async t => {
  const { f, append, end } = fixture(t, state => { state.tasks[0].acceptanceCriteria = ""; });
  append("todo/write", {todos:[{content:"Readable work",status:"completed"},{status:"pending"}]}); end();
  const state = f.disk(); state.settings.aiEnabled = true; createStore({dshHome:f.home}).saveState(state);
  let calls=0;
  const host = {logger:{warn(){},info(){}},get(name){
    if (name==="agentDefaultModel") return {currentSelection:()=>({provider:"fixture",model:"fixture"})};
    if (name==="llm") return {listProviders:()=>[{id:"fixture"}],async *stream(opts) {
      calls++; assert.match(JSON.stringify(opts.messages),/partial/);
      yield {type:"text-delta",index:0,text:JSON.stringify({tasks:[{title:"Review checklist",status:"done",progress:100}]})};
      yield {type:"finish",reason:{kind:"stop"}};
    }};
  }};
  const service=createKanbanService({ctx:host}); t.after(()=>service.stop());
  const result=await request(service,"/command",{op:"task.analyze",payload:{id}});
  assert.equal(result.status,200); assert.equal(calls,1); assert.equal(result.data.data.engine,"llm");
  const current=result.data.data.task; assert.notEqual(current.status,"done"); assert.equal(current.progress,null);
  assert.equal(current.completionBasis,null);
  const source=await request(service, "/session/"+sid); assert.equal(source.data.session.todoIncomplete,true);
});

test("Import todos withdraws a superseded native Done immediately, without waiting for a scan", async t => {
  const { ok, append, snapshot, end, scan, card } = fixture(t, state => { state.tasks[0].acceptanceCriteria = ""; });
  snapshot([["Known step", true]]); end(); await scan();
  assert.equal(card().completionBasis, "session_todos");
  append("todo/write", { todos: [null, { content:"Known step", status:"completed" }] }); end();
  const imported = await ok("task.importTodos");
  assert.equal(imported.status, "in_progress"); assert.equal(imported.completionBasis, null); assert.equal(imported.progress, null);
  const replay = await ok("task.importTodos"); assert.equal(replay.updatedAt, imported.updatedAt);
});

for (const label of ["Same check", "One shared checklist label beyond the forty character display limit"]) {
  test("an open task hidden by a repeated or clipped label still counts: " + label, async t => {
    const { f, ok, command, snapshot, end, scan, card } = fixture(t, state => { state.tasks[0].acceptanceCriteria = ""; });
    snapshot([[label, true], [label.length > 40 ? label + " (second)" : label, false]]); end();
    await scan();
    const assertPending = current => {
      assert.equal(current.status, "in_progress");
      assert.equal(current.progress, 50);
      assert.ok(current.subtasks.some(x => !x.done));
    };
    assertPending(card());
    f.restart();
    assertPending(await ok("task.importTodos"));
    assertPending((await ok("task.analyze")).task);
    assert.equal((await command("task.accept")).status, 409);
    snapshot([[label, true]]); end(); await scan();
    assert.equal(card().status, "done");
    assert.equal(card().progress, 100);
  });
}

for (const note of ["构建完成，还没跑测试。", "只完成了第一阶段。"]) {
  test("manual import checks new evidence even when the pending verification leaves the plan intact: " + note, async t => {
    const { f, append, ok, snapshot, end, scan, card } = fixture(t, state => { state.tasks[0].acceptanceCriteria = ""; });
    snapshot([["Build", true]]); end(); await scan();
    const first = card();
    assert.equal(first.status, "done");
    append("user/message", { content: "Finish the follow-up and verify the result." });
    append("turn/start", { turn: 2 });
    append("assistant/message", { message: { content: note } }); end();
    const current = await ok("task.importTodos");
    assert.equal(current.status, "in_progress");
    assert.equal(current.progress, null);
    assert.equal(current.completionBasis, null);
    assert.deepEqual(current.subtasks, first.subtasks);
    assert.equal(current.sessionContext.progressUnconfirmed, true);
    f.restart();
    assert.deepEqual(await ok("task.importTodos"), current);
    await scan();
    assert.equal(card().progress, null);
  });
}

for (const accepted of [false, true]) {
  test("new verification evidence alone preserves " + (accepted ? "manual acceptance" : "a pinned status and progress"), async t => {
    const { append, ok, snapshot, end, scan, card } = fixture(t, state => { state.tasks[0].acceptanceCriteria = ""; });
    snapshot([["Build", true]]); end(); await scan();
    const before = accepted ? await ok("task.accept") :
      await ok("task.update", { lockFields: ["status", "progress"], patch: { progress: 42 } });
    append("user/message", { content: "Check the final deployment." });
    append("turn/start", { turn: 2 });
    append("assistant/message", { message: { content: "Awaiting access. Verification pending." } }); end();
    const imported = await ok("task.importTodos");
    await scan();
    for (const current of [imported, card()]) {
      assert.equal(current.sessionContext.verificationPending, true);
      assert.equal(current.status, "done");
      assert.equal(current.completionBasis, before.completionBasis);
      assert.deepEqual(current.lockedFields, before.lockedFields);
      assert.equal(current.progress, before.progress);
      assert.equal(current.acceptedAt, before.acceptedAt);
    }
  });
}
