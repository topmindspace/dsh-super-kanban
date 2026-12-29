import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { createSessionInsights } from "../server/session-insights.mjs";
import { captureLinks } from "../server/session-plan.mjs";

const rules = createSessionInsights(key => key);
const app = vm.runInNewContext(["task-views", "transcript-review", "session-review", "session-history", "session-feed", "progress-reconcile"]
  .map(file => readFileSync(new URL("../client/" + file + ".js", import.meta.url), "utf8")).join("\n") +
  "\n;({ turnDestinations, suggestedTurnDestination, matchingLogTask, progressAddition, " +
  "compareProgress, nativeProgressSources, transcriptProgressSources, progressGroup, selectedProgress, progressSelectable, " +
  "sessionOwnerLookup, newProgressRows, listedProgressGroups })",
  { ...rules, captureLinks, TEXT_LIMITS: { notes: 4000 }, t: key => key, goalInfoOf: task => task.goal });
const title = "Check exhibition route", first = "Checked the entrance and marked accessible routes.";
const card = { id: "chosen", createdAt: "created", updatedAt: "revised", title, status: "in_progress", projectId: "north" };

test("an exact progress match on a closed task cannot promote a same-title replacement", () => {
  const insight = rules.turnInsight({ title, reply: "Summary: " + first });
  const draft = { ...insight, insight };
  for (const closed of [{ archived: true }, { status: "done" }]) {
    const original = { ...card, ...closed, id: "original", notes: first };
    const cards = [card, original, { ...card, id: "south", projectId: "south" }];
    assert.equal(app.matchingLogTask(cards, "north", draft), original);
    const candidates = app.turnDestinations(cards, draft, "north");
    assert.equal(candidates.length, 1);
    assert.equal(app.suggestedTurnDestination(candidates), null);
    assert.equal(app.suggestedTurnDestination(app.turnDestinations([card, cards[2]], draft, "north")), card);
  }
});

test("late replies from the old goal stay visible but never contribute steps, references or earlier summaries", () => {
  const turns = [
    { request: "任务：核对展厅\n目标：检查北门", reply: "进展：已编号\n下一步：确认路线" },
    { request: "新目标：检查南门", reply: "进展：已记录南门情况" },
    { request: "继续", reply: "目标：检查北门\n进展：北门已检查\n下一步：发北门图纸\n交付物：north.pdf\n进度：75%" },
  ];
  const late = rules.historyInsight(turns);
  assert.equal(late.ambiguousHandoff, true);
  assert.match(late.timeline.at(-1).reply, /北门已检查/);
  assert.deepEqual([...late.nextSteps, ...late.artifacts], []);
  assert.equal(late.progress, null);
  const current = rules.historyInsight([...turns, { request: "新目标：检查南门", reply: "进展：已检查南门" }]);
  assert.deepEqual([...current.earlierSteps, ...current.artifacts], []);
  assert.equal(app.progressAddition({ ...current, insight: current }, current.timeline[2]), null);
});

test("mixed repeat and new results skip recorded whole paragraphs, preserving path case, negation and manual text", () => {
  const notes = "  " + first + "\n\nKeep Report/Plan.md\n\n尚未上线";
  const changed = rules.reviewAdditions({ notes }, first.slice(0, -1) + "\n\nKeep report/Plan.md\n\n上线", []);
  assert.deepEqual(changed.additions, ["Keep report/Plan.md", "上线"]);
  assert.equal(changed.skipped, 1);
});

function linked(standalone = false) {
  const task = { ...card, goal: { text: "Keep exits accessible" }, progress: 75, notes: "Manual note\n\nChecked ramps.",
    lockedFields: ["progress", "nextSteps"], nextSteps: ["Ask venue"], subtasks: [{ text: "Order signs", done: true }],
    ...(standalone ? { captureKey: "a".repeat(64), captureStamp: 2, captureLinks: [{ key: "b".repeat(64), stamp: 3 }] } :
      { sessions: [{ id: "first", inboxStamp: 2 }, { id: "second", inboxStamp: 3 }] }) };
  const items = ["Summary: Tape measured\nBoth signed.\nTests passed\nProgress: 40%\nNext: Order signs\nNext step: Call owner",
    "Summary: Checked ramps\nBoth signed\nLights checked\nTests failed\nNext step: Old appointment"].map((text, index) => ({
      id: index ? "second" : "first", title, task, extractedFor: { ...task }, last: {}, proposal: rules.sessionInsight({ text }),
      status: standalone ? "idle" : "completed", stamp: 30 - index, order: 1 + index,
      ...(standalone ? { key: captureLinks(task)[index].key } : { version: "e".repeat(64) }),
    }));
  return { task, items };
}

for (const standalone of [false, true]) {
  test((standalone ? "MiniMax" : "DSH") + " combines linked replies once and leaves conflicts and unchecked steps intact", () => {
    const { task, items } = linked(standalone);
    const snapshot = structuredClone(task);
    const sources = app.nativeProgressSources(items, task);
    assert.equal(sources.length, 2);
    const project = { id: task.projectId, updatedAt: "p1" };
    const group = app.progressGroup(task, sources, project, "first-board");
    const find = text => group.rows.find(row => row.text === text);
    assert.equal(find("Checked ramps").state, "recorded");
    assert.equal(find("Order signs").knownAs, "checked");
    assert.equal(find("Both signed").state, "repeat");
    assert.equal(find("Both signed").peer, sources[0]);
    assert.equal(find("Lights checked").state, "earlier");
    assert.equal(find("Tests failed").conflict, "verification");
    assert.equal(find("Tests passed").reference, "Tests failed");
    assert.equal(find("40%").conflict, "decrease");
    assert.equal(find("Call owner").state, "new");
    assert.deepEqual(Array.from(app.newProgressRows(group.rows), row => row.text), ["Tape measured", "Both signed."]);
    const { payload, notes } = app.selectedProgress(group, group.rows.filter(row => row.kind !== "step"));
    assert.equal(payload.addition, "Lights checked\n\nTape measured\n\nBoth signed.");
    assert.equal(payload.sources.length, 2);
    assert.equal(payload.expectedCreatedAt, task.createdAt);
    assert.equal(payload.expectedUpdatedAt, task.updatedAt);
    assert.equal(payload.expectedProjectUpdatedAt, project.updatedAt);
    assert.equal(payload.boardId, "first-board");
    if (standalone) assert.ok(!payload.sources.some(row => "sessionId" in row));
    const after = app.compareProgress({ ...task, notes }, sources);
    assert.deepEqual(Array.from(after.filter(app.progressSelectable), row => row.text), ["Call owner"]);
    assert.equal(after.filter(row => row.conflict).length, 3);
    assert.equal(rules.reviewAdditions({ notes }, payload.addition, []).additions.length, 0);
    assert.deepEqual(task, snapshot);
    const changed = { ...task, updatedAt: "later" };
    assert.notEqual(group.revision, app.progressGroup(changed, sources, project, "first-board").revision);
    assert.notEqual(group.revision, app.progressGroup(task, sources, project, "second-board").revision);
  });
  test((standalone ? "MiniMax" : "DSH") + " offers only the exact, visible and uniquely linked catch-up list", () => {
    const { task, items } = linked(standalone);
    const rows = items.map(item => ({ ...item, catchup: true, order: 7 }));
    const check = { ids: new Set(rows.map(item => item.id)), order: 7 };
    const projects = [{ id: task.projectId, updatedAt: "p1" }];
    const list = (visible, owners = [task]) => app.listedProgressGroups(visible, check,
      app.sessionOwnerLookup(owners, standalone).unique, projects, "board");
    assert.equal(list(rows).length, 1);
    for (const patch of [{ hidden: true }, { event: true }, { stamp: 0 }, { stamp: 1 }, { order: 8 },
      { status: "running" }, { status: "pending" }, { shared: [task] }, { catchup: false }, { task: null }]) {
      assert.equal(list([{ ...rows[0], ...patch }, rows[1]]).length, 0, JSON.stringify(patch));
    }
    assert.equal(list(rows, [task, { ...task, id: "old", status: "done" }]).length, 0);
    check.ids.delete(rows[0].id);
    assert.equal(list(rows).length, 0);
  });
  test((standalone ? "MiniMax" : "DSH") + " excludes metadata, pending, ambiguous, hidden, superseded and moved sessions", () => {
    const { task, items: [item] } = linked(standalone);
    for (const change of [{ hidden: true }, { event: true }, { shared: [card] }, { proposal: undefined }, { status: "pending" },
      { status: "running" }, { stamp: 0 }, { stamp: 1 }, { extractedFor: { ...task, createdAt: "reused" } },
      { extractedFor: { ...task, projectId: "other" } }, { extractedFor: { ...task, workspaceId: "other" } },
      standalone ? { key: "f".repeat(64) } : { version: null }]) {
      assert.equal(app.nativeProgressSources([{ ...item, ...change }], task).length, 0, Object.keys(change).join());
    }
  });
}

test("history labels retain the source tool, earlier resolved work cannot win, and verification conflicts need review", () => {
  const input = rules.parsePasted("User: Goal: Check route\nClaude: Summary: Prior draft\nTests failed\nProgress: 80%\n" +
    "User: Continue\nMiniMax Code: Summary: Lights adjusted\nTests passed\nProgress: 30%");
  const insight = { ...rules.historyInsight(input.pairs), speakers: input.speakers };
  const sources = app.transcriptProgressSources(insight, "Pasted reply", 0);
  const rows = app.compareProgress(card, sources);
  assert.match(sources[1].label, /Claude/);
  assert.match(sources[0].label, /MiniMax Code/);
  assert.equal(rows.find(row => row.text === "30%").conflict, "decrease");
  assert.equal(rows.find(row => row.text === "Prior draft").state, "earlier");
  assert.equal(rows.filter(row => row.conflict === "verification").length, 2);
  const other = app.compareProgress({ ...card, goal: { text: "A different assignment" } }, sources);
  assert.ok(!other.some(app.progressSelectable));
  assert.ok(other.some(row => row.conflict === "goal"));
});

test("cross-host line and paragraph deduplication agrees with the written delta and respects case-sensitive refs", () => {
  const task = { notes: "Initial\nFootnote\n\nConfirmed six seats in Hall A.\n\n下一步\nCall staff", nextSteps: ["Review Docs/A.md"] };
  const text = "Confirmed six seats in Hall A\nFootnote\nChecked sizes\n\nChecked sizes.";
  const delta = rules.reviewAdditions(task, text, ["Call staff!", "Review docs/A.md"]);
  assert.deepEqual(delta.additions, ["Checked sizes"]);
  assert.deepEqual(delta.steps, ["Review docs/A.md"]);
  assert.equal(delta.skipped, 3);
  const repeated = rules.reviewAdditions({ notes: task.notes + "\n\n" + delta.additions[0] }, text, []);
  assert.deepEqual(repeated.additions, []);
});

test("absent an original goal, different explicit goals still require checking both sources", () => {
  const sources = ["Use the north door", "Use the south door"].map((goal, index) => ({
    native: true, stamp: 4 - index, insight: rules.sessionInsight({ text: "Goal: " + goal + "\nSummary: Ready " + index }),
  }));
  const rows = app.compareProgress(card, sources);
  assert.equal(rows.length, 4);
  assert.ok(rows.every(row => row.conflict === "goal" && row.peer && !app.progressSelectable(row)));
  const independent = app.compareProgress(card, [
    { insight: { summary: "Windows tests failed." } }, { insight: { summary: "Linux tests passed." } },
  ]);
  assert.ok(independent.every(row => row.state === "new"));
});
