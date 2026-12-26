import test from "node:test";
import assert from "node:assert/strict";
import { cardFixture, request } from "./helpers/card-write-fixture.mjs";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { validateRelationGraph, RELATION_LIMIT } from "../server/task-relations.mjs";

const stamp = "2026-12-01T00:00:00Z";
const edges = task => task.relations.map(({ type, taskId }) => type + ":" + taskId).sort();

function board(t, ids, prepare) {
  let service;
  const f = cardFixture({
    createStore, createEmptyState, createKanbanService: options => (service = createKanbanService(options)),
  }, 0, state => {
    state.tasks = ids.map(id => ({ id, title: id, origin: "manual", status: "backlog", createdAt: stamp, updatedAt: stamp }));
    prepare?.(state);
  });
  t.after(f.dispose);
  async function write(op, payload, status = 200) {
    const result = await f.command(op, payload);
    assert.equal(result.status, status, JSON.stringify(result.data));
    return result.data.data;
  }
  return {
    ...f, command: write, task: id => f.disk().tasks.find(row => row.id === id),
    link: (id, type, taskId, extra) => write("task.relate", { id, type, taskId, ...extra }),
    batch: ids => write("task.batch", { ids, delete: true }),
    restore: id => write("task.restore", { id }),
    trash: id => write("task.delete", { id }),
    route: (path, data) => request(service, path, data),
  };
}

for (const deletion of [["A", "B"], ["B", "A"]]) for (const restore of [["A", "B"], ["B", "A"]]) {
  test("batch edges survive deletion " + deletion.join(",") + " and restoration " + restore.join(",") + " across restart", async t => {
    const b = board(t, ["A", "B", "keep"]);
    for (const type of ["parent", "depends_on", "related"]) await b.link("A", type, "B");
    await b.link("B", "related", "A");
    const keep = b.task("keep");
    await b.batch(deletion);
    const first = await b.restore(restore[0]);
    assert.equal(first.deferredRelations, 4);
    assert.equal(first.skippedRelations, undefined);
    assert.deepEqual(edges(b.task(restore[0])), []);
    assert.deepEqual(validateRelationGraph(b.disk().tasks), { ok: true });
    for (const key of ["deferredRelations", "skippedRelations", "pendingBatchPeers"]) assert.equal(Object.hasOwn(b.task(restore[0]), key), false);
    // An unrelated edit to the restored owner is not a superseding relationship decision.
    await b.command("task.update", { id: restore[0], patch: { notes: "keep my latest note" } });
    b.restart();
    const last = await b.restore(restore[1]);
    assert.equal(last.deferredRelations, undefined); assert.equal(last.skippedRelations, undefined);
    assert.deepEqual(edges(b.task("A")), ["depends_on:B", "parent:B", "related:B"]);
    assert.deepEqual(edges(b.task("B")), ["related:A"]);
    assert.equal(b.task(restore[0]).notes, "keep my latest note");
    assert.deepEqual(b.task("keep"), keep);
    assert.deepEqual(validateRelationGraph(b.disk().tasks), { ok: true });
    assert.equal(b.disk().recovery.length, 0);
  });
}

test("only the original batch can wait: separately deleted or separately batched endpoints are skipped, not revived", async t => {
  const b = board(t, ["A", "B", "C", "D", "E"]);
  for (const id of ["B", "C", "D"]) await b.link("A", "depends_on", id);
  await b.batch(["A", "B"]); await b.trash("C"); await b.batch(["D", "E"]);
  const first = await b.restore("A");
  assert.equal(first.deferredRelations, 1); assert.equal(first.skippedRelations, 2);
  assert.deepEqual(edges(b.task("A")), []);
  await b.restore("C"); await b.restore("D"); await b.restore("B");
  assert.deepEqual(edges(b.task("A")), ["depends_on:B"]);
  assert.deepEqual(validateRelationGraph(b.disk().tasks), { ok: true });
});

test("explicit later parent or remove decisions prevail, stale removes cannot cancel a waiting edge", async t => {
  const b = board(t, ["child", "parent", "replacement"]);
  for (const type of ["parent", "related", "depends_on"]) await b.link("child", type, "parent");
  await b.batch(["child", "parent"]);
  const child = await b.restore("child");
  assert.equal(child.deferredRelations, 3);
  await b.link("child", "parent", "replacement");
  await b.link("child", "parent", "replacement", { remove: true });
  await b.command("task.relate", { id: "child", type: "depends_on", taskId: "parent", remove: true, expectedUpdatedAt: child.updatedAt }, 409);
  await b.link("child", "related", "parent", { remove: true, expectedUpdatedAt: b.task("child").updatedAt });
  b.restart();
  assert.equal((await b.restore("parent")).skippedRelations, 2);
  assert.deepEqual(edges(b.task("child")), ["depends_on:parent"]);
});

for (const first of ["A", "B"]) test("independently deleting and re-restoring " + first + " cancels its earlier pending edges in both directions", async t => {
  const b = board(t, ["A", "B", "other"]);
  await b.link("A", "parent", "B"); await b.link("B", "related", "A");
  await b.batch(["A", "B"]);
  assert.equal((await b.restore(first)).deferredRelations, 2);
  await b.trash(first);
  b.restart();
  await b.restore(first);
  await b.link(first, "related", "other");
  b.restart();
  await b.restore(first === "A" ? "B" : "A");
  assert.deepEqual(edges(b.task(first)), ["related:other"]);
  assert.deepEqual(edges(b.task(first === "A" ? "B" : "A")), []);
  assert.deepEqual(validateRelationGraph(b.disk().tasks), { ok: true });
});

test("deferred edges consult the current graph: full card keeps all newer decisions", async t => {
  const other = Array.from({ length: RELATION_LIMIT }, (_, i) => "other-" + i);
  const b = board(t, ["A", "B", ...other]);
  await b.link("A", "related", "B"); await b.batch(["A", "B"]);
  assert.equal((await b.restore("A")).deferredRelations, 1);
  for (const id of other) await b.link("A", "related", id);
  const full = b.task("A");
  assert.equal((await b.restore("B")).skippedRelations, 1);
  assert.deepEqual(b.task("A"), full);
});

test("portable backup after the first restore keeps the pending link and revalidates later cycles", async t => {
  const b = board(t, ["A", "B", "C"]);
  await b.link("A", "depends_on", "B"); await b.link("B", "depends_on", "C");
  await b.batch(["A", "B"]); assert.equal((await b.restore("A")).deferredRelations, 1);
  const snapshot = await b.route("/export");
  assert.equal(snapshot.status, 200);
  await b.trash("A"); // invalidate the on-device pending edge; only the portable backup can recover it.
  const backup = snapshot.data;
  const preview = await b.route("/backup", { op: "backup.preview", payload: { backup } });
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  const loaded = await b.route("/backup", { op: "backup.restore", payload: { backup, ...preview.data.data } });
  assert.equal(loaded.status, 200, JSON.stringify(loaded.data));
  b.restart();
  assert.ok(b.task("A"));
  await b.link("C", "depends_on", "A");
  assert.equal((await b.restore("B")).skippedRelations, 1);
  assert.deepEqual(edges(b.task("C")), ["depends_on:A"]);
  assert.deepEqual(edges(b.task("B")), ["depends_on:C"]);
  assert.deepEqual(edges(b.task("A")), []);
  assert.deepEqual(validateRelationGraph(b.disk().tasks), { ok: true });
});

test("reviewed batch undo rolls back if a surviving child has been reparented", async t => {
  const b = board(t, ["parent", "child", "other", "unrelated"]);
  await b.link("child", "parent", "parent");
  const { deletedTasks } = await b.command("task.batch", { ids: ["parent", "unrelated"], delete: true, includeDeleteReceipt: true });
  await b.link("child", "parent", "other");
  const before = b.disk();
  await b.command("task.restoreBatchReviewed", { deletedTasks }, 409);
  assert.deepEqual(b.disk(), before);
  assert.deepEqual((await b.board()).data.tasks.map(row => row.id).sort(), ["child", "other"]);
});
