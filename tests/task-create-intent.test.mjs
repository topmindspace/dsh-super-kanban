import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmdirSync, statSync } from "node:fs";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

function start(t, ...args) {
  const f = cardFixture({ createEmptyState, createStore, createKanbanService }, ...args);
  t.after(f.dispose);
  return f;
}
const create = (f, data) => f.command("task.create", data);

test("task creation survives lost delivery and restart; replay returns later edits without another disk write", async t => {
  const f = start(t, 0), requestId = randomUUID(), id = "t_" + requestId;
  const initial = await f.board();
  assert.equal(initial.data.capabilities.taskCreateReceipts, true);
  const draft = { requestId, title: "  Launch  ", goal: " user goal ", notes: " input ", status: "in_progress", progress: "11", priority: "P1" };
  const [a, b] = await Promise.all([create(f, draft), create(f, draft)]);
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.equal(a.data.data.id, id); assert.equal(b.data.data.id, id); assert.equal(f.disk().tasks.length, 1);
  assert.equal((await f.command("task.update", { id, patch: { title: "Updated by owner", notes: "Later" } })).status, 200);
  f.restart();
  const before = readFileSync(f.stateFile), ino = statSync(f.stateFile, { bigint: true }).ino;
  const retry = await create(f, { ...draft, requestId: requestId.toUpperCase(), title: "Launch", goal: { text: "user goal" },
    notes: "input", progress: 11, dueDate: "", ifMissingAt: initial.data.storage.savedAt });
  assert.equal(retry.status, 200); assert.equal(retry.data.data.title, "Updated by owner"); assert.equal(retry.data.data.notes, "Later");
  assert.deepEqual(readFileSync(f.stateFile), before); assert.equal(statSync(f.stateFile, { bigint: true }).ino, ino);
  for (const change of [{ notes: "different" }, { workspaceId: "different" }, { sessionId: "different" }, { status: "done" }]) {
    const response = await create(f, { ...draft, ...change });
    assert.equal(response.status, 409); assert.equal(response.data.error, "revision-conflict");
  }
  assert.deepEqual(readFileSync(f.stateFile), before);
  // Same contents may be created intentionally again; old clients still work.
  assert.equal((await create(f, { ...draft, requestId: randomUUID() })).status, 200);
  assert.equal((await create(f, { title: "Launch" })).status, 200); assert.equal(f.disk().tasks.length, 3);
});

test("removed, merged or replaced cards are never recreated by uncertain retries, even without the recovery history", async t => {
  const f = start(t, 1), p = { title: "Synthetic", requestId: randomUUID() }, id = "t_" + p.requestId;
  const ifMissingAt = (await f.board()).data.storage.savedAt;
  assert.equal((await create(f, p)).status, 200);
  assert.equal((await f.command("task.merge", { id: "card-0", sourceId: id })).status, 200);
  assert.equal((await create(f, p)).status, 409);
  assert.equal((await f.command("task.restore", { id })).status, 200);
  assert.equal((await create(f, p)).status, 200);
  assert.equal((await f.command("task.delete", { id })).status, 200);
  f.restart(); assert.equal((await create(f, p)).status, 409);
  const other = start(t, 0);
  const clean = other.disk().savedAt;
  assert.equal((await create(other, { ...p, ifMissingAt:clean })).status, 200, "unknown request safely retries on unchanged board");
  const missingIntent = { title: "No longer present", requestId: randomUUID(), ifMissingAt: clean };
  // A stale retry after undo history was replaced has no record to match;
  // an unchanged board is the only safe case for an absent intent.
  assert.notEqual(other.disk().savedAt, clean);
  assert.equal((await create(other, missingIntent)).status, 409);
  assert.equal(other.disk().tasks.length, 1);
});

test("invalid or colliding IDs cannot adopt unrelated tasks or reserve creations; legacy and nested callers stay independent", async t => {
  const requestId = randomUUID();
  const f = start(t, 1, s => { s.tasks[0].id = "t_" + requestId; }); // imported with no receipt
  assert.equal((await create(f, { requestId, title: "Unrelated" })).status, 409);
  const fresh = randomUUID();
  for (const bad of [null, "", 7, "nope"]) assert.equal((await create(f, { requestId: bad, title: "Test" })).status, 400);
  assert.equal((await create(f, { requestId: fresh, title: "   " })).status, 400);
  assert.equal((await create(f, { requestId: fresh, title: "Synthetic", dueDate: "invalid" })).status, 400);
  assert.equal((await create(f, { requestId: fresh, title: "Synthetic" })).status, 200);
  const idea = (await f.command("idea.add", { text: "Nested" })).data.data;
  const nested = await f.command("idea.promote", { id: idea.id, requestId: fresh });
  assert.equal(nested.status, 200); assert.notEqual(nested.data.data.id, "t_" + fresh);
  assert.equal(nested.data.data.createIntent, undefined);
});

test("a storage rejection rolls back the keyed creation and never leaves a phantom receipt", async t => {
  const f = start(t, 0), draft = { title: "Synthetic storage failure", requestId: randomUUID() };
  const path = f.stateFile, held = path + ".held";
  renameSync(path, held); mkdirSync(path);
  try {
    const failure = await create(f, draft);
    assert.equal(failure.status, 503); assert.equal(failure.data.error, "storage-unavailable");
    assert.equal((await f.board()).data.tasks.length, 0);
  } finally { rmdirSync(path); renameSync(held, path); }
  assert.equal((await create(f, draft)).status, 200);
  assert.equal(f.disk().tasks.length, 1); assert.equal(f.disk().tasks[0].id, "t_" + draft.requestId);
});
