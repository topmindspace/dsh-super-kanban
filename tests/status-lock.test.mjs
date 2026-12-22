import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { zstdCompressSync } from "node:zlib";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const id = "card-0";
function fixture(t) {
  const f = cardFixture({ createKanbanService, createEmptyState, createStore }, 1, state => {
    Object.assign(state.tasks[0], { origin: "auto", subtasks: [] });
  });
  t.after(f.dispose);
  return f;
}

async function ok(f, op, payload = {}) {
  const result = await f.command(op, { id, ...payload });
  assert.equal(result.status, 200, result.data.message);
  return result.data.data;
}

function completedSession(f) {
  const start = Date.now() - 3_600_000;
  const dir = path.join(f.home, "sessions", "synthetic", "session-0");
  fs.mkdirSync(dir, { recursive: true });
  const events = [
    ["session", { id: "session-0", cwd: f.home, createdAt: start }],
    ["user/message", { content: [{ type: "text", text: "Verify the delivery checklist." }] }],
    ["turn/start", { turn: 1 }],
    ["todo/write", { todos: [{ content: "Delivery verified", status: "completed" }] }],
    ["turn/end", { turn: 1, reason: { kind: "completed" } }],
  ].map(([type, data], i) => JSON.stringify({ type, data, seq: i + 1, time: start + i }));
  fs.writeFileSync(path.join(dir, SESSION_FILE_NAME), zstdCompressSync(Buffer.from(events.join("\n") + "\n")));
}

test("merging a locked secondary card cannot freeze the surviving card's status or numeric progress", async t => {
  const f = fixture(t);
  const source = (await f.command("task.create", { title: "Supporting work" })).data.data;
  await ok(f, "task.update", { id: source.id, patch: { status: "blocked", progress: 42 }, lockFields: ["progress"] });
  await ok(f, "task.update", { lockFields: ["priority"] });
  await ok(f, "task.merge", { sourceId: source.id });
  const task = f.disk().tasks.find(card => card.id === id);
  assert.deepEqual(task.lockedFields, ["priority"]);
  assert.equal(task.status, "in_progress");
});

test("a merge preserves a protected category, even when explicitly cleared", async t => {
  const f = fixture(t);
  for (const tags of [["active"], []]) {
    await ok(f, "task.update", { patch: { tags }, lockFields: ["tags"] });
    const source = await ok(f, "task.create", { title: "Later", tags: ["later"] });
    const merged = await ok(f, "task.merge", { sourceId: source.id });
    assert.deepEqual(merged.tags, tags);
    assert.ok(merged.lockedFields.includes("tags"));
  }
  await ok(f, "task.unlock", { fields: ["tags"] });
  const source = await ok(f, "task.create", { title: "Unlabelled" });
  await ok(f, "task.update", { id: source.id, patch: { tags: ["later"] }, lockFields: ["tags"] });
  const merged = await ok(f, "task.merge", { sourceId: source.id });
  assert.deepEqual(merged.tags, ["later"]);
  assert.ok(merged.lockedFields.includes("tags"));
});

test("a category that does not fit during a merge cannot lock the target's existing tags", async t => {
  const f = fixture(t);
  const tags = ["a", "b", "c", "d"];
  await ok(f, "task.update", { patch: { tags } });
  const source = await ok(f, "task.create", { title: "Supporting work", tags: ["later"] });
  const merged = await ok(f, "task.merge", { sourceId: source.id });
  assert.deepEqual(merged.tags, tags);
  assert.ok(!merged.lockedFields.includes("tags"));
});

test("a bare manual status edit survives a scan, restart and explicit reanalysis until unlocked", async t => {
  const f = fixture(t);
  const edited = await ok(f, "task.update", { patch: { status: "blocked" } });
  assert.deepEqual(edited.lockedFields, ["status"]);
  assert.equal(edited.origin, "auto+edited");
  completedSession(f);
  await ok(f, "scan.start", { mode: "full" });
  const deadline = performance.now() + 5000;
  let board;
  do {
    await delay(10);
    board = (await f.board()).data;
  } while (board.scan.state === "running" && performance.now() < deadline);
  assert.equal(board.scan.state, "done");
  const scanned = board.tasks.find(task => task.id === id);
  assert.equal(scanned.subtasks[0]?.text, "Delivery verified", "scan still imports fresh evidence");
  assert.equal(scanned.status, "blocked");
  f.restart();
  const reviewed = (await ok(f, "task.analyze")).task;
  assert.deepEqual(reviewed.lockedFields, ["status"]);
  assert.equal(reviewed.status, "blocked");
  await ok(f, "task.unlock", { fields: ["status"], expectedUpdatedAt: reviewed.updatedAt });
  assert.equal((await ok(f, "task.analyze")).task.status, "done");
});

test("only a real change or an explicit lock pins a status, without preventing deliberate moves", async t => {
  const f = fixture(t);
  for (const status of ["in_progress", "unknown"]) {
    const task = await ok(f, "task.update", { patch: { status } });
    assert.deepEqual(task.lockedFields, []);
    assert.equal(task.origin, "auto");
  }
  const pinned = await ok(f, "task.update", { lockFields: ["status"] });
  assert.deepEqual(pinned.lockedFields, ["status"]);
  assert.equal(pinned.status, "in_progress");
  assert.equal(pinned.history.some(row => row.kind === "status"), false);
  const repeated = await ok(f, "task.update", { lockFields: ["status"] });
  assert.equal(repeated.updatedAt, pinned.updatedAt);
  const moved = await ok(f, "task.move", { status: "backlog", expectedUpdatedAt: pinned.updatedAt });
  assert.equal(moved.status, "backlog");
  assert.deepEqual(moved.lockedFields, ["status"]);
  const accepted = await ok(f, "task.accept", { expectedUpdatedAt: moved.updatedAt });
  assert.equal(accepted.status, "done");
  assert.equal(accepted.completionBasis, "user");
  assert.deepEqual(accepted.lockedFields, ["status"]);
});

test("malformed unlock selections and stale lock edits leave all persisted fields intact", async t => {
  const f = fixture(t);
  const before = (await f.board()).data.tasks[0];
  const locked = await ok(f, "task.update", { lockFields: ["status", "title"], expectedUpdatedAt: before.updatedAt });
  const bytes = fs.readFileSync(f.stateFile);
  for (const fields of [null, [], "status", ["status", 1], ["title", "bogus"], [""]]) {
    const result = await f.command("task.unlock", { id, fields, expectedUpdatedAt: locked.updatedAt });
    assert.equal(result.status, 400, JSON.stringify(fields));
    assert.deepEqual(fs.readFileSync(f.stateFile), bytes);
  }
  for (const [op, payload] of [
    ["task.unlock", { fields: ["status"] }],
    ["task.update", { lockFields: ["goal"] }],
    ["task.update", { patch: { status: "done" } }],
  ]) {
    const result = await f.command(op, { id, ...payload, expectedUpdatedAt: before.updatedAt });
    assert.equal(result.status, 409);
    assert.equal(result.data.error, "revision-conflict");
    assert.deepEqual(fs.readFileSync(f.stateFile), bytes);
  }
  const partial = await ok(f, "task.unlock", { fields: ["title"], expectedUpdatedAt: locked.updatedAt });
  assert.deepEqual(partial.lockedFields, ["status"]);
  const all = await ok(f, "task.unlock", { expectedUpdatedAt: partial.updatedAt });
  assert.deepEqual(all.lockedFields, []);
});
