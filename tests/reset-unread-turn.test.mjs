import test from "node:test";
import assert from "node:assert/strict";
import { createKanbanService } from "../server/service.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

test("reset protects unread turns, even before the live notice has a sequence; explicitly read cards can be rebuilt", async t => {
  const now = Date.now(), pending = (sessionId, seq) => ({ sessionId, seq, at: now, kind: "completed" });
  const f = cardFixture({createStore, createEmptyState, createKanbanService}, 3, state => {
    for (const card of state.tasks) Object.assign(card, {origin:"auto", notes:"", subtasks:[], history:[]});
    state.tasks[0].review = pending("session-0", 19);
    state.tasks[1].review = pending("session-1", 0);
    state.reviewSeen = {"session-0":19, "session-1":15, "session-2":8};
  });
  t.after(f.dispose);
  const preview = async () => (await f.command("board.resetPreview", {})).data.data;
  const reset = async review => f.command("board.reset", {expectedSavedAt:review.expectedSavedAt, rescan:false});
  const plan = await preview();
  assert.deepEqual(plan.titles, ["Planning note 2"]);
  assert.equal((await f.board()).data.maintenance.resetCount, 1);
  const result = await reset(plan);
  assert.equal(result.status, 200); assert.equal(result.data.data.removed, 1);
  f.restart();
  assert.deepEqual((await f.board()).data.tasks.map(card => card.review), [pending("session-0",19), pending("session-1",0)]);
  assert.deepEqual(f.disk().reviewSeen, {"session-0":19,"session-1":15,"session-2":8});
  const first = f.disk().tasks[0];
  assert.equal((await f.command("task.acknowledgeReview", {id:first.id, expectedUpdatedAt:first.updatedAt, ...first.review})).status, 200);
  const next = await preview();
  assert.deepEqual(next.titles, ["Planning note 0"]);
  assert.equal((await reset(next)).data.data.removed,1);
  assert.deepEqual(f.disk().tasks.map(card => card.id), ["card-1"]);
});
