import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createKanbanService } from "../server/service.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

async function setup(t) {
  const f = cardFixture({ createKanbanService, createStore, createEmptyState }, 0);
  t.after(f.dispose);
  assert.equal((await f.board()).data.capabilities.portfolioActions, true);
  const project = (await f.command("project.create", { name: "Review project" })).data.data;
  const task = (await f.command("task.create", { title: "Source", projectId: project.id, status: "blocked" })).data.data;
  const draft = { title: "Synthetic follow-up", projectId: project.id, requestId: randomUUID(),
    notes: "Edited", dueDate: "2030-08-15", priority: "P1", acceptanceCriteria: "Pass tests",
    reviewAction: { sourceId: task.id, createdAt: task.createdAt, updatedAt: task.updatedAt, kind: "ai" } };
  const create = patch => f.command("task.create", { ...draft, ...patch });
  return { f, task, draft, create };
}

test("a confirmed follow-up is one atomic child, even across windows, retries and restarts", async t => {
  const { f, task, create, draft } = await setup(t);
  const before = f.disk().tasks[0];
  const saves = await Promise.all([create(), create()]);
  assert.deepEqual(saves.map(s => s.status), [200, 200]);
  const child = saves[0].data.data;
  assert.equal(child.status, "backlog");
  assert.equal(child.priority, "P1");
  assert.equal(child.acceptanceCriteria, draft.acceptanceCriteria);
  assert.equal(child.projectId, task.projectId);
  assert.deepEqual(child.relations, [{ type: "parent", taskId: task.id }]);
  assert.deepEqual(child.tags, ["review:ai"]);
  assert.deepEqual(f.disk().tasks[0], before);
  assert.equal((await create({ reviewAction: { ...draft.reviewAction, kind: "local" } })).status, 409,
    "receipts are bound to the original source and suggestion");
  assert.equal((await create({ requestId: randomUUID() })).status, 409);
  assert.equal((await f.command("task.update", { id: child.id, patch: { status: "in_progress" } })).status, 200);
  f.restart();
  const replay = await create();
  assert.equal(replay.status, 200);
  assert.equal(replay.data.data.status, "in_progress");
  assert.equal(f.disk().tasks.length, 2);
  assert.deepEqual(f.disk().tasks[1].relations, child.relations);
  assert.deepEqual(f.disk().tasks[1].tags, child.tags);
});

test("stale source, wrong project and malformed actions cannot leave orphan tasks", async t => {
  const { f, task, draft, create } = await setup(t);
  const other = (await f.command("project.create", { name: "Other" })).data.data;
  for (const field of [{ sourceId: "absent" }, { updatedAt: "old" }, { createdAt: "other" }]) {
    assert.equal((await create({ reviewAction: { ...draft.reviewAction, ...field } })).status, 409);
  }
  assert.equal((await create({ projectId: other.id })).status, 409);
  for (const patch of [{ requestId: undefined }, { status: "done" }, { reviewAction: null },
    { reviewAction: { ...draft.reviewAction, kind: "untrusted" } }]) {
    assert.equal((await create(patch)).status, 400);
  }
  await f.command("task.update", { id: task.id, patch: { title: "Renamed" } });
  assert.equal((await create()).status, 409);
  assert.equal(f.disk().tasks.length, 1);
});

test("follow-ups cannot generate nested actions even when due or blocked", async t => {
  const { f, draft, create } = await setup(t);
  const item = (await create({ reviewAction: { ...draft.reviewAction, kind: "local" } })).data.data;
  assert.deepEqual(item.tags, ["review:local"]);
  const nested = await create({ requestId: randomUUID(), reviewAction: { sourceId: item.id, createdAt: item.createdAt,
    updatedAt: item.updatedAt, kind: "ai" } });
  assert.equal(nested.status, 409);
  assert.equal(f.disk().tasks.length, 2);
});
