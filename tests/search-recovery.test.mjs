import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const src = readFileSync(new URL("../client/board-page.js", import.meta.url), "utf8");
const { searchRecovery, boardTaskMatcher } = vm.runInNewContext(src + "\n;({ searchRecovery, boardTaskMatcher })", {
  t: key => key,
});
const filters = { query: "cost", priority: "P0", project: "p", workspace: "w", activity: "recent",
  running: false, tools: [], hiddenTags: ["later"], tag: "client", source: "manual" };
const task = { id: "t", projectId: "p", workspaceId: "w", primarySessionId: "s", title: "Cost",
  priority: "P2", creationSource: "manual", tags: ["client"] };
const matches = (row, terms) => terms.every(term => row.title.toLowerCase().includes(term));
const recover = (row = task, fs = filters, history = [], scan = ["t"]) =>
  searchRecovery([row], fs, new Set(history), "s", true, new Set(scan), matches);

test("no empty-search hint leaks a match from another scope, an archive, an older task or a hidden tag", () => {
  for (const change of [{ projectId: "other" }, { workspaceId: "other" }, { primarySessionId: "other" },
    { title: "Other" }, { archived: true }, { tags: ["client", "later"] }]) {
    assert.equal(recover({ ...task, ...change }), null);
  }
  assert.equal(recover(task, filters, [task.id]), null);
  assert.equal(recover(task, filters, [], []), null);
});

test("recovery loosens only the necessary criteria and the resulting search has a real match", () => {
  const choice = recover();
  assert.equal(filters.priority, "P0");
  const after = { ...filters, ...choice.patch };
  assert.deepEqual({ ...after, tools: Array.from(after.tools) }, { ...filters, priority: "" });
  const match = boardTaskMatcher(after, "s", true, new Set(["t"]), matches);
  assert.ok(match(task));
  for (const delta of [{ tags: [] }, { tags: ["client", "later"] }, { creationSource: "llm" }, { title: "Other" }]) {
    assert.equal(match({ ...task, ...delta }), false);
  }
});

test("peeking and returning preserve the hidden tag list and all the other criteria", () => {
  const hidden = { ...task, priority: "P0", tags: ["later", "client"] };
  const choice = recover(hidden);
  assert.deepEqual({ ...choice.patch }, { onlyHidden: true });
  assert.deepEqual({ ...recover({ ...task, priority: "P0" }, { ...filters, ...choice.patch }).patch }, { onlyHidden: false });
  assert.deepEqual(filters.hiddenTags, ["later"]);
});

test("older archived matches preserve search, project, tags and session boundaries", () => {
  const recover = vm.runInNewContext(src + "\n;archiveSearchRecovery", { t: (key, args) => key.replace("{0}", args?.[0]) });
  const row = { ...task, archived: true, priority: "P0" };
  const ids = new Set(["t"]);
  const match = boardTaskMatcher(filters, "s", true, null, matches);
  const action = recover([row], match, filters, ids);
  assert.equal(action.label, "查看历史归档任务（1）");
  assert.deepEqual({ ...action.patch }, { activity: "history", showArchived: true, onlyArchived: false });
  for (const patch of [{ archived: false }, { projectId: "other" }, { primarySessionId: "other" },
    { tags: ["client", "later"] }, { priority: "P2" }, { title: "other" }]) {
    assert.equal(recover([{ ...row, ...patch }], match, filters, ids), null);
  }
  const archiveOnly = boardTaskMatcher({ ...filters, showArchived: true, onlyArchived: true }, "s", true, null, matches);
  assert.equal(archiveOnly(row), true);
  assert.equal(archiveOnly({ ...row, archived: false }), false);
});
