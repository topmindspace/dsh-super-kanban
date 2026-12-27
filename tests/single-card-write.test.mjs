import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

function setup(t, prepare) {
  const board = cardFixture({ createKanbanService, createEmptyState, createStore }, 6, prepare);
  t.after(board.dispose);
  return board;
}

test("a nested checklist edit changes only its card, honors revisions and survives restart", async t => {
  const board = setup(t);
  const before = board.disk();
  const task = before.tasks[3];
  const payload = { id: task.id, subtaskId: task.subtasks[0].id, expectedUpdatedAt: task.updatedAt };
  const cloned = [];
  const original = globalThis.structuredClone;
  const watch = t.mock.method(globalThis, "structuredClone", function (value, ...rest) {
    if (Array.isArray(value?.tasks)) cloned.push(value.tasks.length);
    return original.call(this, value, ...rest);
  });
  const changed = await board.command("task.toggleSubtask", payload);
  watch.mock.restore();
  assert.equal(changed.status, 200);
  assert.equal(changed.data.data.subtasks[0].done, true);
  assert.ok(!cloned.includes(before.tasks.length), "must not deep-clone all card records for a single edit");
  const saved = board.disk();
  assert.deepEqual(saved.tasks.filter(t => t.id !== task.id), before.tasks.filter(t => t.id !== task.id));
  assert.deepEqual(saved.tasks[3], changed.data.data);
  assert.ok(saved.savedAt > before.savedAt);
  assert.equal((await board.command("task.toggleSubtask", payload)).status, 409);
  assert.equal((await board.command("task.toggleSubtask", { id: "missing", subtaskId: "missing" })).status, 404);
  assert.deepEqual(board.disk(), saved);
  board.restart();
  const reloaded = (await board.board()).data.tasks;
  assert.equal(reloaded.find(t => t.id === task.id).updatedAt, saved.tasks[3].updatedAt);
  assert.equal(reloaded.find(t => t.id === task.id).subtasks[0].done, true);
});

test("closing after a rolled-back edit leaves a second writer's disk revision valid", async t => {
  const board = setup(t);
  const other = createStore({ dshHome: board.home });
  const state = other.load().state;
  const original = fs.readFileSync(board.stateFile, "utf8");
  const rename = fs.renameSync;
  const fault = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === board.stateFile) throw Object.assign(new Error("synthetic failure"), { code: "EIO" });
    return rename(from, to);
  });
  const task = state.tasks[0];
  const failed = await board.command("task.update", {
    id: task.id, expectedUpdatedAt: task.updatedAt, patch: { title: "Rolled back" },
  });
  fault.mock.restore();
  assert.equal(failed.status, 503);
  board.restart();
  assert.equal(board.disk().savedAt, state.savedAt);
  assert.equal(fs.readFileSync(board.stateFile, "utf8"), original);
  state.tasks[0].title = "Other window";
  other.saveState(state);
  assert.equal(board.disk().tasks[0].title, "Other window");
});

test("failed atomic rename rolls back order, review dismissal and timestamp before retry", async t => {
  const board = setup(t, state => {
    state.tasks[0].status = "backlog";
    state.tasks[2].review = { sessionId: "session-2", at: 12345, seq: 7, kind: "completed" };
  });
  const before = board.disk();
  const originalBytes = fs.readFileSync(board.stateFile);
  const task = before.tasks[2];
  const payload = { id: task.id, expectedUpdatedAt: task.updatedAt, status: "backlog", index: 0 };
  const rename = fs.renameSync;
  const fault = t.mock.method(fs, "renameSync", function (src, dest) {
    if (dest === board.stateFile) throw Object.assign(new Error("injected rename failure"), { code: "EIO" });
    return rename.call(this, src, dest);
  });
  const failed = await board.command("task.move", payload);
  fault.mock.restore();
  assert.equal(failed.status, 503);
  assert.equal(failed.data.error, "storage-unavailable");
  assert.deepEqual(fs.readFileSync(board.stateFile), originalBytes);
  assert.equal(fs.readdirSync(path.dirname(board.stateFile)).some(name => name.endsWith(".tmp")), false);
  const memory = (await board.board()).data;
  assert.equal(memory.storage.writable, false);
  assert.deepEqual(memory.tasks.map(t => t.id), before.tasks.map(t => t.id));
  assert.deepEqual(memory.tasks.find(t => t.id === task.id).review, task.review);
  assert.equal((await board.command("storage.retry", {})).status, 200);
  const recovered = board.disk();
  assert.deepEqual(recovered.tasks, before.tasks);
  assert.deepEqual(recovered.reviewSeen, before.reviewSeen);
  assert.deepEqual(recovered.reviewDeferred, before.reviewDeferred);
  assert.equal((await board.command("task.move", payload)).status, 200);
  const saved = board.disk();
  assert.equal(saved.tasks[0].id, task.id);
  assert.equal(saved.tasks[0].review, null);
  assert.equal(saved.reviewSeen["session-2"], 7);
  assert.deepEqual(saved.tasks.slice(1), before.tasks.filter(t => t.id !== task.id));
  board.restart();
  assert.equal((await board.board()).data.tasks[0].id, task.id);
});

test("selective save normalizes the detached task without touching another same-ID record", t => {
  const board = setup(t);
  const store = createStore({ dshHome: board.home });
  const state = store.load().state;
  const selected = state.tasks[1];
  // Even malformed legacy boards can contain duplicate ids. Serializing a
  // shared record is safe; normalizing it in place before rename would not be.
  const untouched = Object.freeze({ ...state.tasks[0], id: selected.id });
  state.tasks[0] = untouched;
  selected.tags = Array(500).fill("tag");
  store.saveState(state, { dirtyTasks: [selected] });
  const saved = board.disk();
  assert.deepEqual(saved.tasks[0], untouched);
  assert.ok(saved.tasks[1].tags.length < 500);
  assert.equal(saved.tasks.length, state.tasks.length);
});

test("multi-card updates still use a full transaction and preserve rollback on a later validation failure", async t => {
  const board = setup(t, state => {
    state.tasks[0].subtasks = [];
  });
  const before = board.disk();
  const failed = await board.command("task.batch", { ids: ["card-0", "card-1"], status: "done" });
  assert.equal(failed.status, 409);
  assert.deepEqual(board.disk(), before);
  const tasks = (await board.board()).data.tasks;
  assert.equal(tasks[0].status, "in_progress");
  assert.equal(tasks[0].updatedAt, before.tasks[0].updatedAt);
});
