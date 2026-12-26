import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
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

function browserCreate(command) {
  const source = readFileSync(new URL("../client/task-create.js", import.meta.url), "utf8");
  return vm.runInNewContext(source + "\ncreateManualCard", { command, newCreationIntentId: randomUUID, t: key => key });
}

test("read-only checks cover board writes without blocking reads, export or repair", () => {
  const source = readFileSync(new URL("../client/task-create.js", import.meta.url), "utf8");
  const writes = vm.runInNewContext(source + "\nwritesBoardRecords");
  for (const op of ["task.create", "idea.promote", "idea.add", "task.captureSession", "task.update",
    "task.batch", "source.apply", "project.retryCreate", "scan.start", "scan.retry", "settings.update"]) {
    assert.equal(writes(op), true, op);
  }
  for (const op of ["task.nativeArchivePreview", "task.continuePrompt", "scan.cancel", "scan.history", "source.list",
    "source.preview", "backup.preview", "backup.points", "storage.retry", "board.resetPreview"]) {
    assert.equal(writes(op), false, op);
  }
});

test("a read-only board preserves the draft and its intent until explicit retry", async () => {
  let writes = 0;
  const save = browserCreate(async (_op, payload) => {
    writes++;
    return { data: { id: "t_" + payload.requestId } };
  });
  const slot = { current: null };
  const draft = { title: "Keep me", projectId: "original" };
  const board = { capabilities: { taskCreateReceipts: true }, storage: { writable: false } };
  assert.throws(() => save(slot, draft, board), { code: "storage-unavailable" });
  assert.equal(slot.current, null);
  board.storage.writable = true;
  assert.equal(writes, 0);
  await save(slot, draft, board);
  assert.equal(writes, 1);
});

test("a definite session-read refusal keeps the native-linked draft retryable, even without receipts", async () => {
  for (const supported of [true, false]) {
    const slot = { current: null }, draft = { title: "Same draft", sessionId: "native-session" };
    const calls = [], board = { capabilities: { taskCreateReceipts: supported }, storage: { savedAt: "old" } };
    const save = browserCreate(async (_op, payload) => {
      calls.push(payload);
      const code = ["session-read-unavailable", "session-read-busy"][calls.length - 1];
      if (code) throw Object.assign(new Error("Read refused"), { code, status: 503 });
      return { data: { id: supported ? "t_" + payload.requestId : "legacy-card" } };
    });
    for (const code of ["session-read-unavailable", "session-read-busy"]) {
      await assert.rejects(() => save(slot, draft, board), { code });
      assert.equal(slot.current, null, "a definite first-attempt denial must not lock the source or the legacy submit button");
    }
    assert.ok((await save(slot, draft, board)).data.id);
    assert.equal(calls.length, 3);
    for (const payload of calls) {
      assert.equal(Object.hasOwn(payload, "requestId"), supported);
      assert.equal(Object.hasOwn(payload, "ifMissingAt"), false);
      assert.equal(payload.sessionId, draft.sessionId);
    }
  }
});

test("an ambiguous task creation keeps its original receipt through later definite rejections", async t => {
  const f = start(t, 0), board = (await f.board()).data, slot = { current: null };
  const draft = { title: "Do not duplicate" }, posted = [];
  const save = browserCreate(async (_op, payload) => {
    posted.push(payload);
    // The first write committed; a lost response and rejected reads/writes do not undo it.
    const refusal = [null, "storage-busy", "session-read-busy"][posted.length - 1];
    if (refusal) throw Object.assign(new Error("Busy"), { code: refusal });
    const result = await create(f, payload);
    assert.equal(result.status, 200);
    if (posted.length === 1) throw new TypeError("Acknowledgement lost");
    return result.data;
  });
  await assert.rejects(() => save(slot, draft, board));
  for (const code of ["storage-busy", "session-read-busy"]) {
    await assert.rejects(() => save(slot, draft, board), { code });
    assert.equal(slot.current?.uncertain, true);
  }
  const currentBoard = (await f.board()).data;
  const result = await save(slot, draft, currentBoard);
  assert.deepEqual(posted.map(p => p.requestId), Array(4).fill(posted[0].requestId));
  assert.deepEqual(posted.slice(1).map(p => p.ifMissingAt), Array(3).fill(board.storage.savedAt));
  assert.deepEqual(f.disk().tasks.map(card => card.id), [result.data.id]);
  assert.equal(slot.current, null);
});

test("retired explicit workspace cannot silently rehome a card or consume its source idea", async t => {
  const f = start(t, 0);
  const idea = (await f.command("idea.add", { text: "Source stays actionable" })).data.data;
  const requestId = randomUUID(), draft = { requestId, title: "Isolated test", workspaceId: "withdrawn-workspace" };
  const before = f.disk();
  assert.equal((await create(f, draft)).status, 400);
  assert.equal((await f.command("idea.promote", { id: idea.id, workspaceId: draft.workspaceId })).status, 400);
  assert.deepEqual(f.disk(), before);
  const corrected = await create(f, { ...draft, workspaceId: "" });
  assert.equal(corrected.status, 200); assert.equal(corrected.data.data.workspaceId, null);
});

test("explicit workspace must match a real destination; existing create receipt survives its removal", async t => {
  const f = start(t, 0), workspaceId = "fixture-source", sessionId = "fixture-native";
  const registry = path.join(f.home, "storages", "workspace.json");
  const publish = workspaces => writeFileSync(registry, JSON.stringify({ tables: { workspaces } }));
  publish({ [workspaceId]: { path: f.home, title: "Original destination", sessionIds: [sessionId] } });
  const folder = path.join(f.home, "sessions", workspaceId, sessionId), at = Date.now();
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, SESSION_FILE_NAME), zstdCompressSync(Buffer.from(JSON.stringify({
    type: "session", seq: 1, time: at, data: { id: sessionId, createdAt: at, cwd: f.home },
  }) + "\n")));
  const draft = { requestId: randomUUID(), title: "A named destination", workspaceId, sessionId };
  const stale = await create(f, { ...draft, workspaceId: "retired" }); // Must not fall back to the live session.
  assert.equal(stale.status, 400); assert.equal(f.disk().tasks.length, 0);
  const saved = await create(f, draft);
  assert.equal(saved.status, 200); assert.equal(saved.data.data.workspaceId, workspaceId);
  publish({});
  const before = readFileSync(f.stateFile);
  const retried = await create(f, draft); assert.equal(retried.status, 200); assert.equal(retried.data.data.id, saved.data.data.id);
  assert.deepEqual(readFileSync(f.stateFile), before); // Replay is read-only even with no current destination.
});
