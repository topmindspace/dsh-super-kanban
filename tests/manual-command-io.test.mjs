import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { zstdCompressSync } from "node:zlib";
import { setTimeout as sleep } from "node:timers/promises";
import { createKanbanService } from "../server/service.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { request } from "./helpers/card-write-fixture.mjs";

const quote = "Check the synthetic import plan";
async function fixture(t, count = 0, llm = null) {
  const prev = process.env.DSH_HOME, home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-manual-session-"));
  process.env.DSH_HOME = home;
  let service;
  t.after(() => {
    try { service?.stop(); } finally {
      if (prev === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prev;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
  const file = path.join(home, "sessions", "fixture-ws", "fixture-session", SESSION_FILE_NAME);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const ts = Date.now() - 120_000;
  const event = (type, seq, data) => ({ type, seq, time: ts + seq, data });
  const events = [event("session", 1, { id: "fixture-session", createdAt: ts, cwd: home }),
    event("user/message", 2, { content: [{ type: "text", text: quote }] })];
  for (let i = 0; i < count; i++) events.push(event("assistant/message", 3 + i, {
    message: { content: [{ type: "text", text: i + "synthetic note. ".repeat(24) }] },
  }));
  events.push(event("todo/write", count + 3, { todos: [
    { content: "Synthetic step A", status: "completed" }, { content: "Synthetic step B", status: "pending" },
  ] }), event("turn/end", count + 4, { reason: { kind: "completed" } }));
  const raw = Buffer.from(events.map((row) => JSON.stringify(row)).join("\n") + "\n");
  fs.writeFileSync(file, zstdCompressSync(raw));
  const append = () => fs.appendFileSync(file, zstdCompressSync(Buffer.from(
    JSON.stringify(event("assistant/message", count + 5, { message: { content: [{ type: "text", text: "Updated log." }] } })) + "\n")));
  const state = createEmptyState();
  state.settings.autoScan = false;
  state.settings.aiEnabled = Boolean(llm);
  createStore({ dshHome: home }).saveState(state);
  service = createKanbanService({ ctx: { logger: { info() {}, warn() {} }, get(key) {
    if (key === "llm") return llm;
    if (key === "agentDefaultModel" && llm) return { currentSelection: () => ({ provider: "fake", model: "test" }) };
  } } });
  const cmd = (op, payload) => request(service, "/command", { op, payload });
  const created = await cmd("task.create", { title: "Synthetic card", sessionId: "fixture-session" });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  return { service, home, size: raw.length, cmd, task: created.data.data, append };
}

function model(onCall = () => {}) {
  return { listProviders: () => [{ id: "fake" }], async *stream() {
    await onCall();
    yield { type: "text-delta", index: 0, text: JSON.stringify({ sessionSummary: "fixture", tasks: [
      { title: "Fixture verdict", status: "in_progress", evidence: [{ kind: "user", text: "Source proof", quote, seq: 99999 }] },
    ] }) };
    yield { type: "usage", usage: { inputTokens: 16, outputTokens: 7, totalTokens: 23 } };
    yield { type: "finish", reason: { kind: "stop" } };
  } };
}

// The real lane still handles every job; only its dispatch time is gated in
// race tests. Observe the actual worker projection, not an HTTP timing guess.
function tapWorker(t) {
  const watchers = new Map(), original = Worker.prototype.postMessage;
  t.mock.method(Worker.prototype, "postMessage", function(msg, ...args) {
    const watch = watchers.get(msg?.task?.kind);
    if (!watch) return original.call(this, msg, ...args);
    watchers.delete(msg.task.kind);
    this.once("message", ({ value }) => watch.result.resolve(value));
    const dispatch = () => original.call(this, msg, ...args);
    if (!watch.hold) dispatch();
    watch.started.resolve(dispatch);
  });
  return (kind, hold = false) => {
    const started = Promise.withResolvers(), result = Promise.withResolvers();
    watchers.set(kind, { hold, started, result });
    return { started: started.promise, result: result.promise };
  };
}

test("manual import and analyze on a cold 10+ MiB log keep /ping responsive and transfer only bounded projections", { timeout: 15_000 }, async (t) => {
  const { service, home, cmd, task, append, size } = await fixture(t, 26_000);
  assert.ok(size > 10 * 1024 * 1024);
  const watch = tapWorker(t), hits = [], root = path.join(home, "sessions");
  for (const method of ["readdirSync", "readFileSync", "statSync", "lstatSync"]) {
    const orig = fs[method];
    t.mock.method(fs, method, function(file, ...args) {
      if (typeof file === "string" && (file === root || file.startsWith(root + path.sep))) {
        hits.push(method); throw new Error("host touched fixture session files");
      }
      return orig.call(this, file, ...args);
    });
  }
  for (const [op, kind] of [["task.importTodos", "taskTodos"], ["task.analyze", "taskRules"]]) {
    if (kind === "taskRules") append(); // a second cold parse, not an LRU hit
    const job = watch(kind), before = performance.now();
    let done = false;
    const pending = cmd(op, { id: task.id }).then((res) => { done = true; return res; });
    await job.started;
    await sleep(2);
    const ping = await request(service, "/ping");
    assert.equal(ping.status, 200);
    assert.equal(done, false, op + " did not overlap the host request");
    const pingMs = performance.now() - before, result = await pending;
    const projectionBytes = Buffer.byteLength(JSON.stringify(await job.result));
    assert.ok(projectionBytes < 32 * 1024, kind + " projection: " + projectionBytes);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    const data = result.data.data;
    if (kind === "taskRules") assert.equal(data.engine, "rules");
    const card = data.task || data;
    assert.equal(card.sessionContext.todoTotal, 2);
    assert.ok(card.subtasks.some((s) => s.text === "Synthetic step B"));
    t.diagnostic(op + ": " + (size / 1048576).toFixed(1) + " MiB, /ping " + pingMs.toFixed(1)
      + " ms, command " + (performance.now() - before).toFixed(1) + " ms, worker result " + projectionBytes + " B");
  }
  assert.deepEqual(hits, []);
});

test("manual import cannot take a different log version while the checklist read is queued", { timeout: 10_000 }, async t => {
  const { cmd, task, service, append } = await fixture(t);
  const held = tapWorker(t)("taskTodos", true);
  const read = () => cmd("task.importTodos", { id: task.id, expectedUpdatedAt: task.updatedAt });
  const pending = read();
  const dispatch = await held.started;
  append();
  dispatch();
  assert.equal((await pending).status, 409);
  const [unchanged] = (await request(service, "/state")).data.tasks;
  assert.equal(unchanged.updatedAt, task.updatedAt);
  assert.deepEqual(unchanged.subtasks, task.subtasks);
  const retry = await read();
  assert.equal(retry.status, 200);
  assert.equal(retry.data.data.subtasks.length, 2);
});

test("manual import cannot overwrite a relink or resurrect a deleted card while the worker runs", { timeout: 10_000 }, async (t) => {
  const { cmd, task, service } = await fixture(t);
  const watch = tapWorker(t);
  const old = await cmd("task.importTodos", { id: task.id, expectedUpdatedAt: "stale" });
  assert.equal(old.status, 409);
  const held = watch("taskTodos", true), read = cmd("task.importTodos", { id: task.id });
  const release = await held.started;
  const relink = await cmd("task.relink", { id: task.id, sessionIds: ["other-session"] });
  assert.equal(relink.status, 200);
  release();
  assert.equal((await read).status, 409);
  const fresh = (await request(service, "/state")).data.tasks[0];
  assert.equal(fresh.primarySessionId, "other-session");
  assert.equal(fresh.subtasks.length, 0);

  await cmd("task.relink", { id: task.id, sessionIds: ["fixture-session"] });
  const again = watch("taskTodos", true), readAgain = cmd("task.importTodos", { id: task.id });
  const resume = await again.started;
  assert.equal((await cmd("task.delete", { id: task.id })).status, 200);
  resume();
  assert.equal((await readAgain).status, 404);
  assert.equal((await request(service, "/state")).data.tasks.length, 0);
});

test("editing during analyze preparation uses no model budget and never rolls back the user's edit", { timeout: 10_000 }, async (t) => {
  let calls = 0;
  const { cmd, task, service } = await fixture(t, 0, model(() => { calls++; }));
  const watch = tapWorker(t), held = watch("taskRules", true);
  const analyze = cmd("task.analyze", { id: task.id, expectedUpdatedAt: task.updatedAt });
  const release = await held.started;
  assert.equal((await cmd("task.update", { id: task.id, patch: { notes: "Keep the user's edit" } })).status, 200);
  release();
  assert.equal((await analyze).status, 409);
  const board = (await request(service, "/state")).data;
  assert.equal(board.tasks[0].notes, "Keep the user's edit");
  assert.equal(board.usage.budgetUsed, 0);
  assert.equal(calls, 0);
});

test("ignore stale log verdict after model call, charge the spent unit once, and recover exact quote on retry", { timeout: 10_000 }, async (t) => {
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const { cmd, task, service, append } = await fixture(t, 0, model(() => { entered.resolve(); return resume.promise; }));
  const pending = cmd("task.analyze", { id: task.id });
  await entered.promise;
  append(); resume.resolve();
  const stale = await pending;
  assert.equal(stale.status, 409, JSON.stringify(stale.data));
  const board = (await request(service, "/state")).data;
  assert.equal(board.tasks[0].updatedAt, task.updatedAt);
  assert.equal(board.usage.budgetUsed, 1);
  const retry = await cmd("task.analyze", { id: task.id });
  assert.equal(retry.status, 200, JSON.stringify(retry.data));
  assert.equal(retry.data.data.engine, "llm");
  const proof = retry.data.data.task.evidence.find((e) => e.quote === quote);
  assert.deepEqual([proof?.seq, proof?.kind, proof?.text], [2, "user", quote]);
  assert.ok(retry.data.data.task.evidence.every((e) => e.text !== "Source proof"));
});
