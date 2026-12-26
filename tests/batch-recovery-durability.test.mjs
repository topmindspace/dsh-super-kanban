import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore, RECOVERY_LIMIT, TASK_BATCH_LIMIT } from "../server/store.mjs";
import { cardFixture, request } from "./helpers/card-write-fixture.mjs";

const ids = (count, start = 0) => Array.from({ length: count }, (_, i) => "card-" + (start + i));
function fixture(t, count, prepare) {
  let service;
  const board = cardFixture({
    createStore, createEmptyState,
    createKanbanService: options => (service = createKanbanService(options)),
  }, count, state => {
    // Keep repeated real writes small while retaining distinct cards and timestamps.
    state.tasks = state.tasks.map(({ id, title, origin, status, createdAt, updatedAt }) =>
      ({ id, title, origin, status, createdAt, updatedAt }));
    prepare?.(state);
  });
  t.after(board.dispose);
  return {
    ...board,
    route: (route, data) => request(service, route, data),
    trash: (ids, extra = {}) => board.command("task.batch", { ids, delete: true, ...extra }),
    restore: id => board.command("task.restore", { id }),
  };
}
const recoveryIds = state => state.recovery.map(entry => entry.task.id);
const success = response => assert.equal(response.status, 200, JSON.stringify(response.data).slice(0, 500));

test("a full 200-card delete retains all 50 older entries, survives restart and portable restore, and every member is restorable", async t => {
  const legacy = ids(50).map(id => "legacy-" + id);
  const board = fixture(t, 201, state => {
    state.recovery = legacy.map(id => ({
      kind: "delete", at: state.tasks[0].createdAt, task: { ...state.tasks[0], id, title: "Legacy " + id },
    }));
  });
  const batch = ids(200);
  const result = await board.trash(batch);
  success(result);
  assert.equal(result.data.data.count, TASK_BATCH_LIMIT);
  const saved = board.disk();
  assert.deepEqual(recoveryIds(saved), [...legacy, ...batch]);
  assert.equal(saved.recovery.length, RECOVERY_LIMIT);
  assert.equal(saved.deletedLog.length, 50, "trace history is separate from recovery");
  const batchIds = new Set(saved.recovery.slice(legacy.length).map(entry => entry.batchId));
  assert.equal(batchIds.size, 1);
  assert.ok([...batchIds][0]);
  assert.ok(saved.recovery.slice(0, legacy.length).every(entry => !entry.batchId));
  board.restart();
  const menu = (await board.board()).data.maintenance.recovery;
  assert.deepEqual(menu.map(entry => entry.id), [...legacy, ...batch]);
  const exported = await board.route("/export");
  success(exported);
  const backup = exported.data;
  assert.deepEqual(recoveryIds(backup.state), [...legacy, ...batch]);
  // Actually change the board; only the portable backup can put the first entry back in the bin.
  success(await board.restore(batch[0]));
  const preview = await board.route("/backup", { op: "backup.preview", payload: { backup } });
  success(preview);
  success(await board.route("/backup", { op: "backup.restore", payload: { backup, ...preview.data.data } }));
  board.restart();
  assert.deepEqual(recoveryIds(board.disk()), [...legacy, ...batch]);
  for (const id of batch) success(await board.restore(id));
  const after = board.disk();
  assert.deepEqual(recoveryIds(after), legacy);
  assert.deepEqual(new Set(after.tasks.map(task => task.id)), new Set(ids(201)));
});

test("overflow discards the entire oldest batch of 51, never a misleading 50-card tail", async t => {
  const board = fixture(t, 251);
  const oldBatch = ids(51);
  const newBatch = ids(200, 51);
  success(await board.trash(oldBatch));
  assert.deepEqual(recoveryIds(board.disk()), oldBatch);
  success(await board.trash(newBatch));
  board.restart();
  assert.deepEqual((await board.board()).data.maintenance.recovery.map(entry => entry.id), newBatch);
  assert.deepEqual(recoveryIds(board.disk()), newBatch);
  assert.equal((await board.restore(oldBatch.at(-1))).status, 404);
  success(await board.restore(newBatch.at(-1)));
  success(await board.restore(newBatch[0]));
});

test("oversized, stale or failed writes never partially delete a selection or change the recovery window", async t => {
  const board = fixture(t, 80);
  const before = board.disk();
  const bytes = fs.readFileSync(board.stateFile);
  const unchanged = async () => {
    assert.deepEqual(fs.readFileSync(board.stateFile), bytes);
    const state = (await board.board()).data;
    assert.deepEqual(state.tasks.map(task => task.id), before.tasks.map(task => task.id));
    assert.deepEqual(state.maintenance.recovery, []);
  };
  assert.equal((await board.trash(ids(201))).status, 400);
  assert.equal((await board.trash(ids(80), { revisions: { "card-79": "old" } })).status, 409);
  await unchanged();
  const rename = fs.renameSync;
  const fault = t.mock.method(fs, "renameSync", function (src, dest) {
    if (dest === board.stateFile) throw Object.assign(new Error("synthetic write failure"), { code: "EIO" });
    return rename.call(this, src, dest);
  });
  const failed = await board.trash(ids(80));
  fault.mock.restore();
  assert.equal(failed.status, 503);
  assert.equal(failed.data.error, "storage-unavailable");
  await unchanged();
  success(await board.command("storage.retry", {}));
  success(await board.trash(ids(80)));
  assert.deepEqual(recoveryIds(board.disk()), ids(80));
});

test("an explicit batch snapshot must cover every selected card before any write", async t => {
  const board = fixture(t, 3);
  const bytes = fs.readFileSync(board.stateFile);
  const selected = ["card-2", "card-0", "card-2"];
  const stamp = board.disk().tasks[0].updatedAt;
  for (const revisions of [{}, { "card-2": stamp }, ...[null, 42, "", "  ", "stale"].map(value =>
    ({ "card-2": stamp, "card-0": value }))]) {
    for (const [operation, patch] of [["task.batch", { delete: true }], ["task.batch", { priority: "P0" }], ["task.confirmCompleted", {}]]) {
      const result = await board.command(operation, { ...patch, ids: selected, revisions });
      assert.equal(result.status, 409);
      assert.equal(result.data.error, "revision-conflict");
      assert.deepEqual(fs.readFileSync(board.stateFile), bytes);
    }
  }
  success(await board.trash(selected, { revisions: { "card-0": stamp, "card-2": stamp } }));
  assert.deepEqual(recoveryIds(board.disk()), ["card-2", "card-0"]);
  success(await board.trash(["card-1"])); // clients predating snapshots
});

test("legacy cards that would be lost or ambiguous on reload block the whole delete", async t => {
  const board = fixture(t, 5, state => {
    state.tasks[2].title = "";
    state.tasks[4].id = state.tasks[3].id;
  });
  const bytes = fs.readFileSync(board.stateFile);
  for (const target of ["card-2", "card-3"]) {
    assert.equal((await board.trash(["card-0", target])).status, 409);
    assert.deepEqual(fs.readFileSync(board.stateFile), bytes);
    assert.deepEqual((await board.board()).data.maintenance.recovery, []);
  }
});

const shareSource = task => Object.assign(task, {
  origin: "auto", primarySessionId: "split", sessions: [{ id: "split" }],
});
test("more than 50 legitimate split siblings retain their source provenance after restart", async t => {
  const board = fixture(t, 53, state => state.tasks.forEach(shareSource));
  success(await board.trash(ids(53)));
  assert.deepEqual(board.disk().suppressedSessions, ["split"]);
  board.restart();
  for (const id of ids(53).reverse()) success(await board.restore(id));
  assert.equal(board.disk().tasks.length, 53);
  assert.deepEqual(board.disk().suppressedSessions, []);
});

test("unrepresentable split provenance rolls back the earlier manual member too", async t => {
  const board = fixture(t, RECOVERY_LIMIT + 3, state => state.tasks.slice(1).forEach(shareSource));
  const bytes = fs.readFileSync(board.stateFile);
  assert.equal((await board.trash(ids(2))).status, 409);
  assert.deepEqual(fs.readFileSync(board.stateFile), bytes);
  assert.deepEqual((await board.board()).data.maintenance.recovery, []);
});

test("one undo restores only a full reviewed batch, in a single transaction", async t => {
  const board = fixture(t, 5);
  const first = (await board.trash(ids(3), { includeDeleteReceipt: true })).data.data.deletedTasks;
  const second = (await board.trash(ids(2, 3), { includeDeleteReceipt: true })).data.data.deletedTasks;
  assert.deepEqual(first.map(row => row.id), ids(3));
  const undo = deletedTasks => board.command("task.restoreBatchReviewed", { deletedTasks });
  for (const bad of [first.slice(1), [first[0], first[0], first[2]], [first[0], first[1], second[0]],
    [{...first[0], receipt: "stale"}, ...first.slice(1)]]) {
    assert.equal((await undo(bad)).status, 409);
    assert.equal(board.disk().tasks.length, 0);
  }
  const result = await undo(first.toReversed());
  success(result);
  assert.deepEqual(result.data.data, {count:3});
  assert.deepEqual(board.disk().tasks.map(task => task.id).sort(), ids(3));
  assert.equal((await undo(first)).status, 409);
  success(await board.restore(second[0].id));
  assert.equal((await undo(second)).status, 409);
});

test("drag indexes count visible cards and completing a card without steps sets progress", async t => {
  const board = fixture(t, 4, state => { state.tasks[0].archived = true; });
  success(await board.command("task.move", {id:"card-3",status:"in_progress",index:1}));
  assert.deepEqual(board.disk().tasks.filter(card => !card.archived).map(card => card.id), ["card-1","card-3","card-2"]);
  success(await board.command("task.move", {id:"card-3",status:"done"}));
  assert.equal(board.disk().tasks.find(card => card.id === "card-3").progress,100);
});
