import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { isSimpleTodo, sessionStepChoices } from "../server/session-plan.mjs";
import { currentAcceptanceReceipt } from "../server/acceptance.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

function start(t) {
  const f = cardFixture({ createEmptyState, createStore, createKanbanService }, 0);
  t.after(f.dispose);
  return f;
}
const toggle = (task, status) => ({ id: task.id, expectedCreatedAt: task.createdAt,
  expectedUpdatedAt: task.updatedAt, patch: { status }, personalToggle: true });

test("a saved personal plan is a single idempotent creation with the exact reviewed steps", async t => {
  const f = start(t);
  const before = (await f.board()).data;
  assert.match(before.storage.boardId, /^[a-f0-9]{64}$/);
  assert.equal(before.capabilities.personalPlan, true);
  const payload = { requestId: randomUUID(), title: "Book club", plannedSteps: ["Book room", "Print flyers"] };
  const [a, b] = await Promise.all([f.command("task.create", payload), f.command("task.create", payload)]);
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.equal(a.data.data.id, b.data.data.id);
  assert.equal(f.disk().tasks.length, 1);
  const card = f.disk().tasks[0];
  assert.deepEqual(card.subtasks.map(x => x.text), payload.plannedSteps);
  assert.ok(card.subtasks.every(x => x.done === false));
  assert.equal(card.sessions.length, 0);
  assert.equal(card.dueDate, null);
  assert.equal((await f.command("task.update", toggle(card, "done"))).status, 409);
  f.restart();
  assert.equal((await f.board()).data.storage.boardId, before.storage.boardId);
  assert.equal((await f.command("task.create", payload)).status, 200);
  assert.equal((await f.command("task.create", { ...payload, plannedSteps: ["Other"] })).status, 409);
  assert.equal(f.disk().tasks.length, 1);
});

test("empty, partial, duplicate, finished or incorrectly bound plans fail without creating a card", async t => {
  const f = start(t);
  for (const plannedSteps of [null, {}, [], [42], [" "], ["a", "a."], ["a", "a\tb"], ["x".repeat(61)],
    Array.from("123456")]) {
    const res = await f.command("task.create", { title: "Test", plannedSteps });
    assert.equal(res.status, 400);
  }
  for (const patch of [{ status: "done" }, { captureKey: "fake" }, { reviewedSteps: ["one"] }])
    assert.equal((await f.command("task.create", { title: "Test", plannedSteps: ["Plan"], ...patch })).status, 400);
  assert.deepEqual(f.disk().tasks, []);
});

test("personal completion and undo restore the previous status without an acceptance or an extra lock", async t => {
  const f = start(t);
  for (const status of ["backlog", "in_progress"]) {
    const card = (await f.command("task.create", { title: "Hotel", status, notes: "Original", dueDate: "2030-01-01" })).data.data;
    assert.equal(isSimpleTodo(card), true);
    const completed = await f.command("task.update", toggle(card, "done"));
    assert.equal(completed.status, 200);
    const done = completed.data.data;
    assert.equal(done.status, "done");
    assert.equal(currentAcceptanceReceipt(done), null);
    const restored = (await f.command("task.update", toggle(done, status))).data.data;
    assert.equal(restored.status, status);
    assert.equal(restored.notes, card.notes);
    assert.equal(restored.dueDate, card.dueDate);
    assert.deepEqual(restored.lockedFields, card.lockedFields);
    assert.equal(isSimpleTodo(restored), true);
    assert.equal((await f.command("task.update", toggle(done, status))).status, 409);
  }
});

test("reused IDs, concurrent edits and complex work cannot use stale simple completion controls", async t => {
  const f = start(t);
  const card = (await f.command("task.create", { title: "Call" })).data.data;
  const done = toggle(card, "done");
  for (const bad of [{ expectedCreatedAt: "old" }, { expectedUpdatedAt: null }, { expectedUpdatedAt: {} }, { patch: { status: "done", notes: "wrong" } }])
    assert.equal((await f.command("task.update", { ...done, ...bad })).status, 409);
  const updated = (await f.command("task.update", { id: card.id, patch: { acceptanceCriteria: "Check it" } })).data.data;
  assert.equal((await f.command("task.update", done)).status, 409);
  assert.equal((await f.command("task.update", toggle(updated, "done"))).status, 409);
  for (const patch of [{ origin: "auto" }, { artifacts: [{}] }, { captureKey: "chat" }, { issues: [{}] },
    { lockedFields: ["status"] }, { archived: true }, { sessions: [{}] }, { relations: [{}] }, { acceptedAt: "old" }])
    assert.equal(isSimpleTodo({ ...card, ...patch }), false);
});

test("step editor rejects invalid or truncated proposals and keeps the original creation intent distinct", () => {
  const source = ["task-create.js", "personal-tasks.js"].map(file =>
    readFileSync(new URL("../client/" + file, import.meta.url), "utf8")).join("\n");
  const { personalPlanLines: parse, manualCardKey } = vm.runInNewContext(source +
    "\n({personalPlanLines, manualCardKey})", { sessionStepChoices });
  assert.deepEqual([...parse("1. Book a room\n2、 Draft notice\n- [ ] Confirm", true)], ["Book a room", "Draft notice", "Confirm"]);
  for (const text of ["", "A\nA!", "a\nb\nc\nd\ne\nf", "a\n" + "x".repeat(61), "1.\n2. Hello"]) assert.equal(parse(text, true), null);
  assert.deepEqual([...parse("3.14 is pi\n2027.1 跟进")], ["3.14 is pi", "2027.1 跟进"]);
  assert.notEqual(manualCardKey({ title: "Meet", plannedSteps: ["A"] }), manualCardKey({ title: "Meet", plannedSteps: ["B"] }));
});
