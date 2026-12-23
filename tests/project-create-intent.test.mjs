import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

function fixture(t) {
  const f = cardFixture({ createKanbanService, createStore, createEmptyState }, 0);
  t.after(f.dispose); return f;
}

test("an empty legacy project revision permits the first edit only", async t => {
  const id = "p_" + randomUUID();
  const f = cardFixture({ createKanbanService, createStore, createEmptyState }, 0,
    state => { state.projects = [{ id, name: "Imported" }]; });
  t.after(f.dispose);
  const expectedUpdatedAt = (await f.board()).data.projects[0].updatedAt;
  assert.equal(expectedUpdatedAt, "");
  const edit = notes => f.command("project.update", { id, expectedUpdatedAt, patch: { notes } });
  assert.equal((await edit("first")).status, 200);
  assert.equal((await edit("stale")).status, 409);
  assert.equal(f.disk().projects[0].notes, "first");
});

test("retries use one durable manual project, including after a later edit and service restart; replay is read-only", async t => {
  const f = fixture(t), requestId = randomUUID();
  assert.equal((await f.board()).data.capabilities.projectCreateReceipts, true);
  const payload = { requestId, name: "  Same name  ", notes: " original ", dueDate: "", workspaceId: "", archived: false };
  const concurrent = await Promise.all([f.command("project.create", payload), f.command("project.create", payload)]);
  assert.deepEqual(concurrent.map(r => r.status), [200, 200]);
  const id = "p_" + requestId;
  assert.deepEqual(concurrent.map(r => r.data.data.id), [id, id]); assert.equal(f.disk().projects.length, 1);
  assert.equal((await f.command("project.update", { id, patch: { notes: "Edited elsewhere", archived: true } })).status, 200);
  f.restart();
  const before = f.disk(), ino = statSync(f.stateFile, { bigint: true }).ino;
  const retry = await f.command("project.create", { requestId: requestId.toUpperCase(), name: "Same name", notes: "original", dueDate: null });
  assert.equal(retry.status, 200); assert.equal(retry.data.data.id, id);
  assert.equal(retry.data.data.notes, "Edited elsewhere"); assert.equal(retry.data.data.archived, true);
  assert.deepEqual(f.disk(), before); assert.equal(statSync(f.stateFile, { bigint: true }).ino, ino);
  assert.equal((await f.command("project.create", { ...payload, requestId: randomUUID() })).status, 200);
  assert.equal(f.disk().projects.length, 2, "a different deliberate intention is not collapsed by its title");
});

test("the creation ID cannot adopt an old/imported project or overwrite the original intent with different fields", async t => {
  const f = fixture(t), requestId = randomUUID();
  const created = await f.command("project.create", { requestId, name: "Project", notes: "first" });
  assert.equal(created.status, 200);
  const old = await f.command("project.create", { name: "Project", notes: "first" }); // no receipt on older callers
  assert.equal(old.status, 200);
  const before = f.disk();
  for (const payload of [{ requestId, name: "Project", notes: "other" }, { requestId, name: "Different", notes: "first" },
    { requestId, name: "Project", notes: "first", dueDate: "2029-01-10" },
    { requestId: old.data.data.id.slice(2), name: "Project", notes: "first" }]) {
    const res = await f.command("project.create", payload);
    assert.equal(res.status, 409); assert.equal(res.data.error, "revision-conflict");
  }
  for (const invalid of [null, "", {}, "not-an-id"]) assert.equal((await f.command("project.create", { requestId: invalid, name: "Project" })).status, 400);
  assert.deepEqual(f.disk(), before);
});

test("known-invalid new-project fields do not reserve the intention; requests without IDs keep the original create semantics", async t => {
  const f = fixture(t), requestId = randomUUID();
  assert.equal((await f.command("project.create", { requestId, name: "Try", dueDate: "bad date" })).status, 400);
  assert.equal(f.disk().projects.length, 0);
  assert.equal((await f.command("project.create", { requestId, name: "Try", dueDate: null })).status, 200);
  const res = await Promise.all([f.command("project.create", { name: "Try" }), f.command("project.create", { name: "Try" })]);
  assert.ok(res.every(r => r.status === 200));
  assert.equal(new Set(f.disk().projects.map(project => project.id)).size, 3);
});

test("an uncertain project create cannot resurrect a project removed by a confirmed backup restore", async t => {
  const f = fixture(t), requestId = randomUUID(), backup = { state: f.disk() };
  const originalRevision = (await f.board()).data.storage.savedAt;
  const draft = { requestId, name: "Recovered workspace project" };
  assert.equal((await f.command("project.create", draft)).status, 200);
  // The first reply was lost. A second window deliberately restored the previous board.
  const { data: { data: confirmation } } = await f.command("backup.preview", { backup });
  assert.equal((await f.command("backup.restore", { backup, ...confirmation })).status, 200);
  const before = f.disk();
  assert.equal(before.projects.length, 0);
  const retry = await f.command("project.retryCreate", { ...draft, ifMissingAt: originalRevision });
  assert.equal(retry.status, 409);
  assert.equal(retry.data.error, "revision-conflict");
  assert.deepEqual(f.disk(), before, "a refused replay does not rewrite the confirmed restore");
  for (const payload of [draft, { ...draft, ifMissingAt: null }, { name: draft.name, ifMissingAt: before.savedAt }]) {
    assert.equal((await f.command("project.retryCreate", payload)).status, 400);
  }
  assert.deepEqual(f.disk(), before, "the retry route cannot turn into an anonymous or unguarded create");
  const board = (await f.board()).data;
  assert.equal(board.capabilities.projectCreateMissingGuard, true);
  // A request that never reached the host can fill in the missing project if the board is unchanged.
  assert.equal((await f.command("project.retryCreate", { ...draft, ifMissingAt: board.storage.savedAt })).status, 200);
  const after = f.disk();
  assert.equal((await f.command("project.retryCreate", { ...draft, ifMissingAt: originalRevision })).status, 200,
    "an already-saved request is confirmed read-only regardless of the board revision");
  assert.deepEqual(f.disk(), after);
});
