import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../client/settings-modal.js", import.meta.url), "utf8");
const { settingsChanges, settingsPrefChanges } = new vm.Script(source + "\n({settingsChanges,settingsPrefChanges})").runInNewContext();
const plain = data => structuredClone(data);

test("untouched or already-applied server values are not pending and unrelated live edits must not be written", () => {
  const base = { autoScan: false, initialDays: 30, dailyAiCallLimit: 150, excludeWorkspaces: [] };
  const live = { ...base, dailyAiCallLimit: 250 };
  assert.deepEqual(plain(settingsChanges(base, base, live)), { patch: {}, workspaceChanges: [] });
  const next = { ...base, initialDays: 7 };
  assert.deepEqual(plain(settingsChanges(base, next, live)), { patch: { initialDays: 7 }, workspaceChanges: [] });
  assert.deepEqual(plain(settingsChanges(base, next, { ...live, initialDays: 7 })), { patch: {}, workspaceChanges: [] });
});

test("workspace reordering is clean and only pending, deliberately changed exclusions get saved", () => {
  const make = ids => ({ excludeWorkspaces: ids });
  const base = make(["a", "b"]);
  assert.deepEqual(plain(settingsChanges(base, make(["b", "a"]), make(["a", "b", "remote"]))), { patch: {}, workspaceChanges: [] });
  assert.deepEqual(plain(settingsChanges(base, make(["b", "new"]), make(["a", "b", "new", "remote"]))),
    { patch: {}, workspaceChanges: [{ id: "a", excluded: false }] });
});

test("display preferences use actual selected summaries, not array identity or checkbox order", () => {
  const base = { floatSummaries: ["acceptance", "running", "attention"], floatEnabled: true, floatPinned: false };
  const toggledBack = { ...base, floatSummaries: ["running", "attention", "acceptance"] };
  const remote = { ...base, floatPinned: true };
  assert.deepEqual(plain(settingsPrefChanges(base, toggledBack, remote)), {});
  assert.deepEqual(plain(settingsPrefChanges(base, { ...toggledBack, floatEnabled: false }, remote)), { floatEnabled: false });
  assert.deepEqual(plain(settingsPrefChanges(base, { ...base, floatEnabled: false }, { ...remote, floatEnabled: false })), {});
});
