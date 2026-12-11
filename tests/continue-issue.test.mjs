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
