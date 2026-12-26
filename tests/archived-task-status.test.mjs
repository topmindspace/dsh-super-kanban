import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { createKanbanService } from "../server/service.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

function setup(t) {
  const f = cardFixture({ createEmptyState, createStore, createKanbanService }, 2, state => {
    state.tasks[1].archived = true;
  });
  t.after(f.dispose);
  return f;
}

test("archive receipt contains only new archives, bound to their committed revisions", async t => {
  const f = setup(t);
  const ids = ["card-1", "card-0"];
  const before = f.disk().tasks;
  const result = await f.command("task.batch", { ids, archived: true, includeArchiveReceipt: true });
  assert.equal(result.status, 200);
  const [archived, old] = f.disk().tasks;
  assert.deepEqual(result.data.data, { count: 2, archivedTasks: [
    { id: archived.id, createdAt: archived.createdAt ?? null, updatedAt: archived.updatedAt },
  ] });
  assert.deepEqual(old, before[1]);
  const repeated = await f.command("task.batch", { ids, archived: true, includeArchiveReceipt: true });
  assert.deepEqual(repeated.data.data.archivedTasks, []);
  const legacy = await f.command("task.batch", { ids, archived: true });
  assert.deepEqual(legacy.data.data, { count: 2 });
});

test("an edit after archiving one member invalidates the entire batch undo", async t => {
  const f = setup(t);
  const ids = ["card-0", "card-1"];
  assert.equal((await f.command("task.archive", { id: ids[1], archived: false })).status, 200);
  const batch = await f.command("task.batch", { ids, archived: true, includeArchiveReceipt: true });
  const receipt = batch.data.data.archivedTasks;
  assert.deepEqual(receipt.map(row => row.id), ids);
  const update = await f.command("task.update", { id: ids[1], expectedUpdatedAt: receipt[1].updatedAt,
    patch: { notes: "Updated after archiving" } });
  assert.equal(update.status, 200);
  const beforeUndo = f.disk().tasks;
  const undo = await f.command("task.batch", { ids, archived: false,
    expectedCreatedAts: Object.fromEntries(receipt.map(row => [row.id, row.createdAt])),
    revisions: Object.fromEntries(receipt.map(row => [row.id, row.updatedAt])) });
  assert.equal(undo.status, 409);
  assert.deepEqual(f.disk().tasks, beforeUndo);
  assert.ok(beforeUndo.every(task => task.archived));
});

test("archived cards reject moves (including reorders), and mixed status edits leave no partial changes", async t => {
  const f = setup(t);
  const id = "card-1", before = f.disk(), bytes = fs.readFileSync(f.stateFile);
  for (const [op, payload] of [
    ["task.move", { status: "blocked" }], ["task.move", { status: "in_progress", index: 0 }],
    ["task.update", { patch: { status: "blocked", title: "Do not apply", notes: "Do not apply" } }],
    ["task.batch", { ids: ["card-0", id], status: "blocked", priority: "P0" }],
  ]) {
    const result = await f.command(op, { id, ...payload });
    assert.equal(result.status, 409, op);
    assert.match(result.data.message, /恢复|restore/i);
    assert.deepEqual(fs.readFileSync(f.stateFile), bytes);
    assert.deepEqual((await f.board()).data.tasks.map(item => [item.id, item.status, item.updatedAt]), before.tasks.map(item => [item.id, item.status, item.updatedAt]));
  }
});

test("a batch may edit metadata without locking an archived card's unchanged status", async t => {
  const f = setup(t);
  const id = "card-1";
  const before = f.disk().tasks.find(task => task.id === id);
  const result = await f.command("task.batch", { ids: [id], status: before.status, priority: "P0" });
  assert.equal(result.status, 200);
  const after = f.disk().tasks.find(task => task.id === id);
  assert.equal(after.archived, true);
  assert.equal(after.priority, "P0");
  assert.equal(after.status, before.status);
  assert.equal(after.lockedFields.includes("status"), before.lockedFields.includes("status"));
});

test("archived metadata remains editable and restoring explicitly permits subsequent status transitions", async t => {
  const f = setup(t);
  const id = "card-1";
  const updated = await f.command("task.update", { id, patch: { status: "in_progress", title: "Edited archive title", notes: "Edited archive notes" } });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.data.archived, true);
  const live = await f.command("task.move", { id: "card-0", status: "blocked" });
  assert.equal(live.status, 200);
  assert.equal((await f.command("task.archive", { id, archived: false })).status, 200);
  assert.equal((await f.command("task.move", { id, status: "backlog" })).status, 200);
  assert.equal((await f.command("task.archive", { id, archived: true })).status, 200);
  assert.equal((await f.command("task.batch", { ids: [id], archived: false, status: "blocked" })).status, 200);
  f.restart();
  const task = f.disk().tasks.find(item => item.id === id);
  assert.equal(task.archived, false);
  assert.equal(task.status, "blocked");
  assert.equal(task.title, "Edited archive title");
  assert.equal(task.notes, "Edited archive notes");
});
