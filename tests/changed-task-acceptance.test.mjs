import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import { createKanbanService } from "../server/service.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const a = "card-0", b = "card-1", original = "Review original output", changed = "Run checks B and C";
function setup(t) {
  const f = cardFixture({ createStore, createEmptyState, createKanbanService }, 2, state => {
    for (const task of state.tasks) { task.subtasks = []; task.artifacts = []; task.acceptanceCriteria = original; }
  });
  t.after(f.dispose); return f;
}
const ok = async (f, op, payload = { id: a }) => {
  const { status, data } = await f.command(op, payload);
  assert.equal(status, 200, JSON.stringify(data)); return data.data;
};
const byId = (f, id = a) => f.disk().tasks.find(card => card.id === id);
const receipts = task => task.history.filter(entry => entry.action === "accept" && entry.by === "user");
const patch = (f, data, id = a) => ok(f, "task.update", { id, patch: data, expectedUpdatedAt: byId(f, id).updatedAt });
const merge = f => ok(f, "task.merge", { id: a, sourceId: b, expectedUpdatedAt: byId(f).updatedAt, expectedSourceUpdatedAt: byId(f, b).updatedAt });

test("moving to Done cannot bypass individual verification through either batch command", async t => {
  const f = cardFixture({ createStore, createEmptyState, createKanbanService }, 2, state => {
    for (const task of state.tasks) task.subtasks = [];
    state.tasks[1].sessionContext = { sessionId: state.tasks[1].primarySessionId, verificationPending: true };
  });
  t.after(f.dispose);
  for (const status of ["in_progress", "done"]) {
    if (status === "done") await ok(f, "task.move", { id: b, status });
    for (const op of ["task.batch", "task.confirmCompleted"]) {
      const before = f.disk();
      const result = await f.command(op, { ids: [a, b], accept: true });
      assert.equal(result.status, 409);
      assert.deepEqual(f.disk(), before);
    }
  }
  const accepted = await ok(f, "task.confirmCompleted", { id: b, expectedUpdatedAt: byId(f, b).updatedAt });
  assert.equal(receipts(accepted).length, 1);
  await ok(f, "task.batch", { ids: [a, b], accept: true });
  assert.equal(receipts(byId(f, b)).length, 1);
  assert.equal(receipts(byId(f)).length, 1);
});

test("revised and cleared criteria invalidate only the current acceptance; notes and normalized repeats do not", async t => {
  const f = setup(t);
  const first = await ok(f, "task.accept");
  const unchanged = await patch(f, { acceptanceCriteria: "  " + original + "\n" });
  assert.equal(unchanged.updatedAt, first.updatedAt); assert.equal(unchanged.completionBasis, "user");
  const notes = await patch(f, { notes: "Still just a note" });
  assert.equal(notes.needsAcceptanceReview, undefined); assert.equal(notes.completionBasis, "user");
  const next = await patch(f, { acceptanceCriteria: changed, status: "done" });
  assert.equal(next.needsAcceptanceReview, true, "unreviewed criteria retained the old acceptance");
  assert.equal(next.completionBasis, null); assert.equal(next.status, "done");
  assert.deepEqual(next.lockedFields, first.lockedFields);
  assert.equal(next.progress, first.progress); assert.equal(next.goal.status, "done");
  assert.deepEqual(receipts(next), receipts(first));
  const stale = await f.command("task.accept", { id: a, expectedUpdatedAt: notes.updatedAt });
  assert.equal(stale.status, 409); assert.equal(byId(f).needsAcceptanceReview, true);
  const backup = { state: f.disk() };
  await ok(f, "task.accept");
  const preview = await ok(f, "backup.preview", { backup });
  await ok(f, "backup.restore", { ...preview, backup });
  f.restart();
  const pending = byId(f);
  assert.equal(pending.needsAcceptanceReview, true);
  assert.equal((await f.board()).data.tasks.find(task => task.id === a).needsAcceptanceReview, true);
  const reaccepted = await ok(f, "task.accept", { id: a, expectedUpdatedAt: pending.updatedAt });
  assert.equal(reaccepted.completionBasis, "user"); assert.equal(reaccepted.needsAcceptanceReview, undefined);
  assert.equal(receipts(reaccepted).length, 2);
  assert.equal((await ok(f, "task.accept")).updatedAt, reaccepted.updatedAt, "same version remains idempotent");
  const cleared = await patch(f, { acceptanceCriteria: "   " });
  assert.equal(cleared.acceptanceCriteria, ""); assert.equal(cleared.needsAcceptanceReview, true);
  assert.equal(cleared.status, "done"); assert.equal(receipts(await ok(f, "task.accept")).length, 3);
});

test("merging changed criteria needs a new decision; identical/no added criteria and immediate undo preserve the prior receipt", async t => {
  const f = setup(t);
  const initial = await ok(f, "task.accept");
  for (const [value, dirty] of [[original, false], ["", false], [changed, true]]) {
    await patch(f, { acceptanceCriteria: value }, b);
    const joined = await merge(f);
    assert.equal(joined.needsAcceptanceReview === true, dirty);
    assert.equal(joined.completionBasis, dirty ? null : "user"); assert.equal(joined.status, "done");
    assert.deepEqual(receipts(joined), receipts(initial));
    await ok(f, "task.restore", { id: b });
    assert.equal(byId(f).completionBasis, "user"); assert.equal(byId(f).needsAcceptanceReview, undefined);
    assert.equal(byId(f).acceptanceCriteria, original); assert.equal(byId(f, b).acceptanceCriteria, value);
  }
});

test("changed archived terms do not move or unarchive the card; explicit subsequent status changes keep their normal meaning", async t => {
  const f = setup(t);
  await ok(f, "task.accept"); await ok(f, "task.archive", { id: a, archived: true });
  const archived = await patch(f, { acceptanceCriteria: changed });
  assert.equal(archived.needsAcceptanceReview, true); assert.equal(archived.archived, true); assert.equal(archived.status, "done");
  assert.equal((await f.command("task.accept", { id: a })).status, 409);
  const alive = await ok(f, "task.archive", { id: a, archived: false });
  assert.equal(alive.needsAcceptanceReview, true);
  assert.equal((await patch(f, { status: "done" })).needsAcceptanceReview, true);
  const moved = await ok(f, "task.move", { id: a, status: "blocked" });
  assert.equal(moved.needsAcceptanceReview, undefined); assert.equal(moved.status, "blocked");
  const explicit = await patch(f, { acceptanceCriteria: "Different work", status: "done" });
  assert.equal(explicit.completionBasis, "user"); assert.equal(explicit.needsAcceptanceReview, undefined);
});

test("rules analysis cannot manufacture fresh human acceptance of revised terms", async t => {
  const f = setup(t);
  const dir = path.join(f.home, "sessions", "synthetic", "session-0");
  fs.mkdirSync(dir, { recursive: true });
  const at = Date.now() - 60_000;
  const types = [["session", { id: "session-0", createdAt: at, cwd: f.home }],
    ["user/message", { content: [{ type: "text", text: "Check the documented release evidence" }] }],
    ["turn/start", { turn: 1 }], ["todo/write", { todos: [{ content: "Deliver report", status: "completed" }] }],
    ["turn/end", { reason: { kind: "completed" } }]];
  fs.writeFileSync(path.join(dir, SESSION_FILE_NAME), zstdCompressSync(Buffer.from(types.map(([type, data], i) =>
    JSON.stringify({ type, data, seq: i+1, time: at+i })).join("\n")+"\n")));
  await ok(f, "task.accept"); await patch(f, { acceptanceCriteria: changed });
  const judged = await ok(f, "task.analyze");
  assert.equal(judged.engine, "rules"); assert.equal(judged.task.status, "done");
  assert.notEqual(judged.task.completionBasis, "user"); assert.equal(judged.task.needsAcceptanceReview, true);
  assert.equal(receipts(judged.task).length, 1);
});
