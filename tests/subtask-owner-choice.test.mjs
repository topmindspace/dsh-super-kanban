import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import { createKanbanService } from "../server/service.mjs";
import { createStore, createEmptyState, MANUAL_SUBTASK_LIMIT } from "../server/store.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { mergeSubtasks } from "../server/task-merge.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const id = "card-0", owned = "Review release notes", untouched = "Run smoke check";
function fixture(t, prepare) {
  const f = cardFixture({ createStore, createEmptyState, createKanbanService }, 2, state => {
    state.tasks.forEach(task => { task.subtasks = []; });
    prepare?.(state);
  });
  t.after(f.dispose);
  return f;
}
async function ok(f, op, payload = { id }) {
  const { status, data } = await f.command(op, payload);
  assert.equal(status, 200, JSON.stringify(data));
  return data.data;
}
const toggle = (f, item, done) => ok(f, "task.toggleSubtask", { id, subtaskId: item.id, done });
const byText = (card, text) => card.subtasks.find(item => item.text === text);
const dbCard = f => f.disk().tasks.find(task => task.id === id);
function sessionLog(home, initial) {
  const dir = path.join(home, "sessions", "synthetic", "session-0");
  const file = path.join(dir, SESSION_FILE_NAME);
  fs.mkdirSync(dir, { recursive: true });
  const start = Date.now() - 60_000;
  let seq = 0;
  const event = (type, data) => ({ type, seq: ++seq, time: start + seq * 20, data });
  const write = rows => fs.appendFileSync(file, zstdCompressSync(Buffer.from(rows.map(x => JSON.stringify(x)).join("\n") + "\n")));
  write([event("session", { id: "session-0", cwd: home, createdAt: start }),
    event("user/message", { content: [{ type: "text", text: "Review the release checklist and confirm these two steps." }] }),
    event("turn/start", { turn: 1 })]);
  const snapshot = rows => write([event("todo/write", { todos: rows.map(([content, done]) =>
    ({ content, status: done ? "completed" : "pending" })) }), event("turn/end", { reason: { kind: "completed" } })]);
  snapshot(initial);
  return { snapshot, bytes: () => fs.readFileSync(file) };
}

test("drawer toggle survives repeated import, a changed todo snapshot, rules analysis, backup restore and restart", async t => {
  const f = fixture(t);
  const log = sessionLog(f.home, [[owned, false], [untouched, false]]);
  const originalLog = log.bytes();
  const imported = await ok(f, "task.importTodos");
  const original = byText(imported, owned);
  const unchanged = byText(imported, untouched);
  const neutral = await toggle(f, unchanged, false);
  assert.equal(byText(neutral, untouched).doneByUser, undefined, "a same-value request does not claim an item");
  await toggle(f, original, true);
  const repeated = await ok(f, "task.importTodos");
  assert.equal(byText(repeated, owned).done, true, "same source snapshot undid the checkbox");
  assert.equal(repeated.progress, 50);
  assert.deepEqual(log.bytes(), originalLog, "local choices must not edit the source session");
  const saved = { state: f.disk() };
  await toggle(f, original, false);
  const preview = await ok(f, "backup.preview", { backup: saved });
  await ok(f, "backup.restore", { backup: saved, ...preview });
  f.restart();
  log.snapshot([[untouched, true], [owned, false]]); // new order, new seq, newly generated IDs
  const bytes = log.bytes();
  const latest = await ok(f, "task.importTodos");
  assert.equal(byText(latest, untouched).done, true, "untouched items keep following the source");
  assert.notEqual(byText(latest, untouched).seq, unchanged.seq);
  for (const card of [latest, (await ok(f, "task.analyze")).task, dbCard(f)]) {
    assert.equal(card.subtasks.filter(item => item.text === owned).length, 1);
    assert.deepEqual(byText(card, owned), { ...original, done: true, doneByUser: true });
    assert.ok(byText(card, untouched).done);
    assert.equal(card.progress, 100);
  }
  assert.deepEqual(log.bytes(), bytes);
});

test("reopening a generated item survives a done verdict without locking the rest of the checklist", async t => {
  const f = fixture(t);
  sessionLog(f.home, [[owned, true], [untouched, true]]);
  const imported = await ok(f, "task.importTodos");
  const baseline = await ok(f, "task.analyze");
  assert.equal(baseline.engine, "rules");
  assert.equal(baseline.task.status, "done", "synthetic source must actually recommend completion");
  const original = byText(imported, owned);
  const reopened = await toggle(f, original, false);
  assert.equal(reopened.status, "in_progress");
  const judged = (await ok(f, "task.analyze")).task;
  assert.equal(judged.status, "in_progress", "automatic completion cannot override the owner's reopened work");
  assert.equal(judged.progress, 50);
  assert.deepEqual(byText(judged, owned), { ...original, done: false, doneByUser: true });
  assert.equal(byText(judged, untouched).done, true);
  assert.ok(!judged.lockedFields.includes("subtasks"));
});

test("full owner quota rejects new takeovers/add/merge atomically, not stale or existing owner edits", async t => {
  const f = fixture(t, ({ tasks: [a, b] }) => {
    a.subtasks = Array.from({ length: MANUAL_SUBTASK_LIMIT - 1 }, (_, i) =>
      ({ id: "m" + i, text: "Manual " + i, done: false, source: "manual", seq: null }));
    a.subtasks.push({ id: "A", text: "AI original", done: false, source: "ai", seq: 5 },
      { id: "B", text: "Other item", done: false, source: "todo", seq: 6 });
    b.subtasks = [{ id: "C", text: "Separate owner item", done: false, source: "manual", seq: null }];
  });
  const last = await toggle(f, { id: "A" }, true);
  assert.equal(byText(last, "AI original").done, true);
  assert.equal(byText(last, "AI original").source, "ai");
  const stale = await f.command("task.toggleSubtask", { id, subtaskId: "B", done: true, expectedUpdatedAt: "old" });
  assert.equal(stale.status, 409);
  await toggle(f, { id: "B" }, false); // no-op even when full
  const before = f.disk();
  for (const [op, payload] of [
    ["task.toggleSubtask", { id, subtaskId: "B", done: true }],
    ["task.addSubtask", { id, text: "Another manual" }],
    ["task.merge", { id, sourceId: "card-1" }],
  ]) {
    const result = await f.command(op, payload);
    assert.equal(result.status, 400, op);
    assert.match(result.data.message, /100|手动子任务|manual subtask/i);
    assert.deepEqual(f.disk(), before, "atomic rejection, including history/recovery and timestamps");
  }
  await toggle(f, { id: "A" }, false);
  await ok(f, "task.removeSubtask", { id, subtaskId: "m1" });
  const freed = await toggle(f, { id: "B" }, true);
  assert.ok(byText(freed, "Other item").doneByUser);
});

test("reused AI position IDs do not transfer ownership to a different checklist entry", () => {
  const original = { id: "session_ai_0", text: "Original", done: true, source: "ai", seq: 7, doneByUser: true };
  const candidate = { ...original, text: "New at index zero", done: false, seq: 12 };
  delete candidate.doneByUser;
  const result = mergeSubtasks([candidate], [original]);
  const old = result.find(item => item.text === original.text);
  const added = result.find(item => item.text === candidate.text);
  assert.deepEqual(old, original);
  assert.notEqual(added.id, old.id);
  assert.equal(added.done, false); assert.equal(added.doneByUser, undefined);
  assert.deepEqual(mergeSubtasks([candidate], result), result, "both entries keep distinct stable command targets on replay");
});

test("generated suggestions cannot duplicate owner checkmarks by changing punctuation, spacing or Unicode", () => {
  const owner = { id: "owner", text: "Review café", source: "manual", done: true, seq: null };
  const suggest = text => ({ text, source: "ai", done: false });
  const merged = mergeSubtasks([suggest("review   cafe\u0301!"), suggest("Check list"), suggest("Check list。"),
    suggest("Update src/File.js"), suggest("Update src/file.js")], [owner]);
  assert.deepEqual(merged[0], owner);
  assert.deepEqual(merged.map(item => item.text), ["Review café", "Check list", "Update src/File.js", "Update src/file.js"]);
});
