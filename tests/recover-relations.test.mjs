import test from "node:test";
import assert from "node:assert/strict";
import { cardFixture } from "./helpers/card-write-fixture.mjs";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { RELATION_LIMIT, validateRelationGraph } from "../server/task-relations.mjs";

const link = (type, taskId) => ({ type, taskId });

// Exercise the actual command/commit path, including persistence and restarts.
// Fixtures never install or start a host or access an existing user's board.
function board(t, ids, prepare) {
  const fixture = cardFixture({ createKanbanService, createEmptyState, createStore }, 0, (state) => {
    state.tasks = ids.map((id) => ({ id, title: id, origin: "manual", status: "backlog", updatedAt: new Date().toISOString() }));
    prepare?.(state);
  });
  t.after(fixture.dispose);
  async function command(op, payload, expectedStatus = 200) {
    const { status, data } = await fixture.command(op, payload);
    assert.equal(status, expectedStatus, JSON.stringify(data));
    return data.data;
  }
  return {
    saved: fixture.disk, task: (id) => fixture.disk().tasks.find((item) => item.id === id),
    restart: fixture.restart, command,
    relate: (id, type, taskId, extra) => command("task.relate", { id, type, taskId, ...extra }),
    trash: (id) => command("task.delete", { id }),
    restore: (id) => command("task.restore", { id }),
  };
}

test("restore replays valid links alongside later dependency edits and never duplicates them", async (t) => {
  const b = board(t, ["A", "B", "C", "D"]);
  await b.relate("A", "related", "D");
  await b.relate("A", "depends_on", "D");
  await b.relate("B", "parent", "A");
  await b.relate("B", "depends_on", "A");
  await b.trash("A");
  await b.relate("B", "depends_on", "C");
  await b.command("task.update", { id: "B", patch: { notes: "keep this edit" } });
  const before = b.task("B").updatedAt;
  const untouched = b.task("C").updatedAt;
  b.restart();
  const data = await b.restore("A");
  assert.equal(Object.hasOwn(data, "skippedRelations"), false);
  assert.deepEqual(data.relations, [link("related", "D"), link("depends_on", "D")]);
  assert.deepEqual(b.task("B").relations, [link("depends_on", "C"), link("parent", "A"), link("depends_on", "A")]);
  assert.equal(b.task("B").notes, "keep this edit");
  assert.ok(b.task("B").updatedAt > before);
  assert.equal(b.task("C").updatedAt, untouched);
  const boardAfter = b.saved().tasks;
  await b.command("task.restore", { id: "A" }, 404);
  assert.deepEqual(b.saved().tasks, boardAfter);
  assert.deepEqual(validateRelationGraph(boardAfter), { ok: true });
});

test("restore respects both a replacement parent and an explicitly cleared parent across restart", async (t) => {
  const b = board(t, ["A", "child1", "child2", "C"]);
  for (const id of ["child1", "child2"]) await b.relate(id, "parent", "A");
  await b.trash("A");
  for (const id of ["child1", "child2"]) await b.relate(id, "parent", "C");
  await b.relate("child2", "parent", "C", { remove: true });
  const one = b.task("child1"), two = b.task("child2");
  b.restart();
  assert.equal((await b.restore("A")).skippedRelations, 2);
  assert.deepEqual(b.task("child1"), one);
  assert.deepEqual(b.task("child2"), two);
  assert.deepEqual(one.relations, [link("parent", "C")]);
  assert.deepEqual(two.relations, []);
  assert.equal(Object.hasOwn(b.task("A"), "skippedRelations"), false);
});

test("restore skips missing endpoints in either direction and keeps valid siblings", async (t) => {
  const b = board(t, ["A", "B", "child", "keep"]);
  await b.relate("A", "depends_on", "B");
  await b.relate("A", "related", "keep");
  await b.relate("child", "related", "A");
  await b.relate("keep", "depends_on", "A");
  await b.trash("A");
  await b.trash("B");
  await b.trash("child");
  const data = await b.restore("A");
  assert.equal(data.skippedRelations, 2);
  assert.deepEqual(data.relations, [link("related", "keep")]);
  assert.deepEqual(b.task("keep").relations, [link("depends_on", "A")]);
  assert.deepEqual(validateRelationGraph(b.saved().tasks), { ok: true });
});

test("restore cannot close a newly formed dependency cycle or overwrite the newer edge", async (t) => {
  const b = board(t, ["A", "B", "C"]);
  await b.relate("A", "depends_on", "B");
  await b.relate("C", "depends_on", "A");
  await b.trash("A");
  await b.relate("B", "depends_on", "C");
  const before = b.task("C").updatedAt;
  assert.equal((await b.restore("A")).skippedRelations, 1);
  assert.deepEqual(b.task("A").relations, [link("depends_on", "B")]);
  assert.deepEqual(b.task("B").relations, [link("depends_on", "C")]);
  assert.deepEqual(b.task("C").relations, []);
  assert.equal(b.task("C").updatedAt, before);
  assert.deepEqual(validateRelationGraph(b.saved().tasks), { ok: true });
});

test("a full surviving card keeps every newer edge instead of making room for a recovered one", async (t) => {
  const targets = Array.from({ length: RELATION_LIMIT }, (_, i) => "target-" + i);
  const b = board(t, ["lost", "source", ...targets]);
  await b.relate("source", "related", "lost");
  await b.trash("lost");
  for (const id of targets) await b.relate("source", "related", id);
  const before = b.task("source");
  assert.equal((await b.restore("lost")).skippedRelations, 1);
  assert.deepEqual(b.task("source"), before);
  assert.equal(before.relations.length, RELATION_LIMIT);
});

test("legacy unmarked parents are not replaced; malformed and repeated reverse edges cannot edit another card", async (t) => {
  const b = board(t, ["A", "B", "C"], (state) => {
    const [deleted, child, parent] = state.tasks;
    state.tasks = [child, parent];
    child.relations = [link("parent", parent.id)];
    // Pre-upgrade recovery records have no "superseded" marker.
    const links = [link("parent", "A"), link("related", "A"), link("related", "C"), null, link("unknown", "A"), link("related", "A")];
    state.recovery = [{ kind: "delete", at: deleted.updatedAt, task: deleted, removedRelations: [{ taskId: "B", links }] }];
  });
  assert.equal((await b.restore("A")).skippedRelations, 4);
  assert.deepEqual(b.task("B").relations, [link("parent", "C"), link("related", "A")]);
  assert.deepEqual(validateRelationGraph(b.saved().tasks), { ok: true });
});

test("a deliberate remove cancels exactly one detached edge and stale revisions cannot cancel another", async (t) => {
  const b = board(t, ["A", "B"]);
  await b.relate("B", "related", "A");
  await b.relate("B", "depends_on", "A");
  const stale = b.task("B").updatedAt;
  await b.trash("A");
  await b.command("task.relate", { id: "B", ...link("depends_on", "A"), remove: true, expectedUpdatedAt: stale }, 409);
  await b.relate("B", "related", "A", { remove: true, expectedUpdatedAt: b.task("B").updatedAt });
  b.restart();
  assert.equal((await b.restore("A")).skippedRelations, 1);
  assert.deepEqual(b.task("B").relations, [link("depends_on", "A")]);
});

function splitFixture(t) {
  return board(t, ["first", "second", "claimant"], state => {
    for (const task of state.tasks.slice(0, 2)) {
      Object.assign(task, { origin: "auto", createdAt: task.updatedAt, primarySessionId: "shared",
        sessions: [{ id: "shared", title: "Artificial split" }] });
    }
  });
}

for (const order of [["first", "second"], ["second", "first"]]) {
  test("split-card siblings restore in " + order.join(" → ") + " order, reviving only the original shared source", async t => {
    const b = splitFixture(t);
    await b.trash("first"); assert.deepEqual(b.saved().suppressedSessions, []);
    await b.trash("second"); assert.deepEqual(b.saved().suppressedSessions, ["shared"]);
    b.restart();
    await b.restore(order[0]); assert.deepEqual(b.saved().suppressedSessions, []);
    await b.restore(order[1]);
    assert.equal(b.saved().tasks.filter(task => task.primarySessionId === "shared").length, 2);
  });
}

test("new claimants, including the old sibling after explicit relink, still block restore", async t => {
  const b = splitFixture(t);
  await b.trash("second");
  await b.command("task.relink", { id: "first", sessionIds: ["changed"] });
  await b.command("task.relink", { id: "claimant", sessionIds: ["shared"] });
  await b.command("task.restore", { id: "second" }, 409);
  await b.command("task.relink", { id: "claimant", sessionIds: ["other"] });
  await b.command("task.relink", { id: "first", sessionIds: ["shared"] });
  await b.command("task.restore", { id: "second" }, 409);
  assert.equal(b.saved().recovery.length, 1);
});

test("portable recovery preserves sibling identity; legacy and malformed metadata cannot waive source conflicts", async t => {
  const b = splitFixture(t);
  await b.trash("second");
  const snapshot = b.saved();
  const entry = snapshot.recovery[0];
  assert.equal(entry.splitSiblings[0].id, "first");
  const normalize = createStore({ dshHome: /* configuration only; no disk required for readBackup */ process.env.DSH_HOME }).readBackup;
  assert.deepEqual(normalize(structuredClone(snapshot)).recovery[0].splitSiblings, entry.splitSiblings);
  for (const malformed of [null, "first", [{ id: "first" }], [{ id: "first", createdAt: "bad" }]]) {
    const raw = structuredClone(snapshot);
    raw.recovery[0].splitSiblings = malformed;
    assert.deepEqual(normalize(raw).recovery[0].splitSiblings, []);
  }
  const legacy = structuredClone(snapshot);
  delete legacy.recovery[0].splitSiblings;
  assert.equal(normalize(legacy).recovery[0].splitSiblings, undefined);
  // A saved board with no provenance keeps the conservative original behavior.
  const old = board(t, [], state => Object.assign(state, legacy));
  await old.command("task.restore", { id: "second" }, 409);
});
