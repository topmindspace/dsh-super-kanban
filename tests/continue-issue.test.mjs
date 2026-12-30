import test from "node:test";
import assert from "node:assert/strict";
import { buildContinuePrompt } from "../server/continue-prompt.mjs";

const issue = { text: "Check the second layout", severity: "medium", id: "layout", sessionId: "second", seq: 4 };
const task = { id: "board-fixture", createdAt: "birth", updatedAt: "revision", sessions: [{ id: "first" }, { id: "second" }],
  notes: "unrelated private notes", issues: [{ text: "first issue" }, issue] };
const focus = { createdAt: "birth", updatedAt: "revision", issue };
const read = (source = task, receipt = focus, target = "second") => buildContinuePrompt(source,
  { target: "session", sessionId: target, issueFocus: receipt }, {
    metaForSessionId: () => assert.fail("must not open another session"), sessionContextFromMeta: () => assert.fail("must not open evidence"), allTasks: [] });
test("focused read returns a minimal read-only receipt for the actual issue, not the whole-card prompt or external context", () => {
  const baseline = structuredClone(task);
  assert.deepEqual(read(), { taskId: task.id, createdAt: task.createdAt, updatedAt: task.updatedAt,
    target: "session", sessionId: "second", verifiedIssue: issue.text });
  assert.deepEqual(task, baseline);
});
test("focused read rejects stale task incarnations, archive, replaced/resolved/ambiguous issues, and unlinked destinations", () => {
  for (const stale of [{ ...task, createdAt: "restored" }, { ...task, updatedAt: "readded" }, { ...task, archived: true },
    { ...task, issues: [] }, { ...task, issues: [{ ...issue, seq: 8 }] }, { ...task, issues: [issue, { ...issue }] }]) {
    assert.throws(() => read(stale), err => err.code === "busy");
  }
  for (const invalid of [null, {}, { ...focus, issue: { text: "" } }, { ...focus, issue: { ...issue, id: "other" } }]) {
    assert.throws(() => read(task, invalid), err => err.code === "busy");
  }
  assert.throws(() => read(task, focus, "other"), err => err.code === "invalid-input");
});

test("a checklist draft verifies one unfinished item without reading sessions or returning sibling work", () => {
  const subtask = { id: "step", text: "Check one button", done: false };
  const context = { metaForSessionId: () => assert.fail("unrelated session read"), allTasks: [] };
  const verify = (patch = {}) => buildContinuePrompt({ ...task, subtasks: [subtask, { ...subtask, id: "other" }], ...patch },
    { target: "session", sessionId: "second", subtaskFocus: { ...focus, subtask } }, context);
  assert.deepEqual(verify(), { taskId: task.id, createdAt: "birth", updatedAt: "revision",
    target: "session", sessionId: "second", verifiedSubtask: subtask.id });
  for (const patch of [{ archived: true }, { status: "done" }, { updatedAt: "new" }, { createdAt: "reused" },
    { subtasks: [{ ...subtask, done: true }] }, { subtasks: [{ ...subtask, text: "different" }] },
    { subtasks: [] }, { subtasks: [subtask, subtask] }]) {
    assert.throws(() => verify(patch), e => e.code === "busy");
  }
});

test("editable drafts keep routing outside user text while API prompts still name the destination", () => {
  const render = destinationInEditor => buildContinuePrompt({ ...task, title: "Example", status: "backlog" },
    { target: "session", sessionId: "second", destinationInEditor },
    { allTasks: [], metaForSessionId: () => null, sessionContextFromMeta: () => null }).prompt;
  assert.match(render(undefined), /当前续做目标/);
  assert.doesNotMatch(render(true), /当前续做目标/);
  assert.match(render(true), /second/);
});
