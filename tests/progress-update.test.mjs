import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore, TEXT_LIMITS } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";
import { projectTaskText } from "../server/text-projection.mjs";

// Exercise the exact bundled helpers in both the local review and host write paths.
let api;
const window = { __ModuleLoader__: { load({ factory }) { api = factory(() => ({ Component: class {} })); } } };
vm.runInNewContext(assembleClient().replace("return { apply, inject:",
  "return { taskProgressPlan, taskProgressPayload, taskProgressHints, relatedProgressMentions, taskOverviewProgress, progressOf, taskProgressLabel, localContinuePrompt }; return { apply, inject:"),
  { window, document: { documentElement: { lang: "zh" } }, URL });
const { taskProgressPlan: plan, taskProgressPayload: payload, taskProgressHints: hints } = api;
const task = { id: "t", title: "Brief", createdAt: "first", updatedAt: "v1", notes: "Decision\n\nKeep this", status: "in_progress" };

test("an unlocked explicit percentage appears consistently in cards, lists and continuation drafts", () => {
  const row = { ...task, progress: 37, subtasks: [{ text: "Proof", done: true, source: "manual" }],
    history: [{ kind: "progress", by: "user", to: 37 }, { kind: "edit", by: "user" }] };
  assert.equal(api.progressOf(row), 37);
  assert.equal(api.taskOverviewProgress(row).value, 37);
  assert.equal(api.taskProgressLabel(row), "手动 37%");
  assert.match(api.localContinuePrompt(row, "continue"), /手动 37%/);
  const unknown = { ...row, origin: "manual", history: [{ kind: "edit", by: "user" }] };
  for (const origin of ["manual", "auto"]) {
    assert.equal(api.taskOverviewProgress({ ...unknown, origin }).value, 100);
    assert.equal(api.taskProgressLabel({ ...unknown, origin }), "1/1 项");
  }
  assert.equal(api.taskOverviewProgress({ ...row, sessionContext: { verificationPending: true } }).value, null);
  for (const next of [{ ...row, progress: 70 }, { ...row, history: [...row.history, { kind: "progress", by: "ai", to: 37 }] }]) {
    assert.equal(api.progressOf(next), 100);
    assert.equal(api.taskOverviewProgress(next).value, 100);
  }
});

test("progress preview, deduplication and undo operate on original paragraphs even with an exact display translation", () => {
  const appended = task.notes + "\n\nChecked";
  const messages = { [task.notes]: "Brief notes", [appended]: "Reviewed notes" };
  const view = projectTaskText(task, messages);
  assert.equal(view.notes, "Brief notes");
  assert.equal(payload(plan(view, "Keep this"), view), null);
  const review = plan(view, "Checked");
  assert.equal(payload(review, view).patch.notes, appended);
  const after = projectTaskText({ ...task, notes: appended, updatedAt: "v2" }, messages);
  assert.equal(payload({ ...review, savedAt: "v2" }, after).patch.notes, task.notes);
});

test("review keeps exact paragraphs and rejects duplicates, empty text, credentials and overflowing notes", () => {
  const addition = "First line\nSecond line\n\nOne more paragraph";
  const valid = plan(task, " " + addition + "  ");
  assert.equal(valid.addition, addition);
  assert.equal(valid.notes, task.notes + "\n\n" + addition);
  const limit = TEXT_LIMITS.notes - task.notes.length - 2;
  assert.ok(payload(plan(task, "x".repeat(limit - 2) + "🍐"), task));
  for (const text of ["", "\t\n", "Decision", "Keep this", task.notes, "token: synthetic-value", "x".repeat(limit - 1) + "🍐"]) {
    assert.equal(payload(plan(task, text), task), null);
  }
  const empty = { ...task, notes: "" };
  assert.equal(plan(empty, addition).notes, addition);
  assert.equal(payload(plan(empty, addition), empty).patch.notes, addition);
});

test("append and undo require the same card, displayed target, revision and exact notes", () => {
  const before = plan(task, "Checked layout");
  const after = { ...before, savedAt: "v2" };
  const saved = { ...task, updatedAt: "v2", notes: before.notes };
  for (const [review, current] of [[before, task], [after, saved]]) {
    assert.ok(payload(review, current));
    for (const changed of [{ id: "b" }, { createdAt: "replacement" }, { title: "Another task" }, { projectName: "Moved" },
      { archived: true }, { updatedAt: null }, { updatedAt: "v3" }, { notes: "Other editor" }]) {
      assert.equal(payload(review, { ...current, ...changed }), null);
    }
  }
  assert.equal(payload({ ...after, undone: true }, saved), null);
  assert.equal(payload(after, task), null);
  assert.equal(payload(before, saved), null);
});

test("hints use only explicit next steps, open checklist items and visible unfinished dependents", () => {
  const linked = { ...task, id: "link", title: "Publish", relations: [{ type: "depends_on", taskId: task.id }] };
  const message = "Reviewed.\nNext step: Ask for signoff";
  const result = hints(task, [task, linked], message);
  assert.equal(result.text, "Ask for signoff");
  assert.equal(result.dependent, linked.title);
  for (const row of [{ ...linked, archived: true }, { ...linked, status: "done" }, { ...linked, relations: [] }]) {
    assert.equal(hints(task, [row], "Ok").dependent, undefined);
  }
  assert.equal(hints(task, [], "100% complete").text, undefined);
  const list = { ...task, subtasks: [{ done: true, text: "Finished" }, { done: false, text: "Check link" }] };
  assert.equal(hints(list, [], "Ok").text, "Check link");
  assert.equal(hints({ ...list, status: "done" }, [], "Ok").text, undefined);
});

test("real card update and undo touch notes only and reject ID reuse or an intervening edit at the host", async t => {
  const f = cardFixture({ createStore, createEmptyState, createKanbanService }, 2, state => {
    for (const card of state.tasks) Object.assign(card, { notes: task.notes, title: task.title, progress: 45, lockedFields: ["status"] });
  });
  t.after(f.dispose);
  const [original, sameTitle] = f.disk().tasks;
  const review = plan(original, "Revised copy\nNext step: Check print");
  const request = payload(review, original);
  const write = fields => f.command("task.update", fields);
  assert.deepEqual(Object.keys(request.patch), ["notes"]);
  assert.equal(request.expectedCreatedAt, original.createdAt);
  assert.equal(request.expectedUpdatedAt, original.updatedAt);
  assert.equal((await write({ ...request, expectedCreatedAt: "different-generation" })).status, 409);
  assert.deepEqual(f.disk().tasks, [original, sameTitle]);
  const result = await write(request);
  assert.equal(result.status, 200);
  const saved = result.data.data;
  assert.equal(saved.notes, review.notes);
  assert.notEqual(saved.updatedAt, original.updatedAt);
  assert.equal((await write(request)).status, 409, "a repeated append cannot duplicate the paragraph");
  const undo = payload({ ...review, savedAt: saved.updatedAt }, saved);
  assert.equal(undo.expectedUpdatedAt, saved.updatedAt);
  assert.deepEqual(Object.keys(undo.patch), ["notes"]);
  assert.equal((await write(undo)).status, 200);
  const [restored, untouched] = f.disk().tasks;
  assert.equal(f.disk().tasks.length, 2);
  assert.deepEqual(untouched, sameTitle);
  for (const key of ["notes", "status", "progress", "priority", "lockedFields", "sessions", "primarySessionId", "subtasks", "goal"]) {
    assert.deepEqual(restored[key], original[key], key);
  }
  const next = plan(restored, review.addition);
  const again = (await write(payload(next, restored))).data.data;
  const stale = payload({ ...next, savedAt: again.updatedAt }, again);
  assert.equal((await write({ id: again.id, expectedUpdatedAt: again.updatedAt, patch: { notes: "Another person's notes" } })).status, 200);
  assert.equal((await write(stale)).status, 409);
  assert.equal(f.disk().tasks[0].notes, "Another person's notes");
});

test("explicit updates surface only existing same-project mentions and never treat file names as evidence", () => {
  const check = api.relatedProgressMentions;
  const venue = { ...task, projectId: "event", notes: "场地：北厅" };
  const poster = { ...venue, id: "poster", title: "检查海报" };
  const visible = [venue, poster, { ...poster, id: "duplicate", projectId: "other" }, { ...poster, id: "old", archived: true },
    { ...poster, id: "done", status: "done" }, { ...poster, id: "file", notes: "", artifacts: [{ name: "北厅" }] }];
  const change = "北厅改为南厅，时间不变。";
  const mentions = check(venue, visible, change, venue.notes);
  assert.equal(mentions.old, "北厅");
  assert.deepEqual([...mentions.titles], ["检查海报"]);
  assert.equal(check(venue, visible, "场地从北厅换成南厅", venue.notes).old, "北厅");
  assert.equal(check(venue, visible, "场地改到南厅", venue.notes), null);
  assert.equal(check(venue, visible, change, ""), null);
  assert.equal(check(venue, visible, change + "\n周一改为周三", venue.notes), null);
  assert.equal(check({ ...venue, projectId: null }, visible, change, venue.notes), null);
  assert.equal(check(venue, [{ ...poster, notes: "", goal: { text: "Send North Hall invite" } }],
    "From North Hall to South Hall.", "Booked North Hall").old, "North Hall");
});
