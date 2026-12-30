import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

// Render the shipped recommendation with real attention signals. Keep the
// wider inventory separate so tests can detect out-of-scope shortcuts.
const React = { Component: class {}, createElement: (type, props, ...children) => ({ type, props, children }) };
const source = new vm.Script(assembleClient({ web: true }) +
  "\n;({ ProjectOverview, projectSnapshot, taskSignal, ProjectReviewAction, projectReviewSnapshot })");
const api = source.runInNewContext({ React, document: { documentElement: { lang: "zh" } } });
const today = "2026-03-16", now = Date.parse(today + "T12:00:00");
const task = (id, fields) => ({ id, createdAt: id, title: id, status: "backlog", priority: "P2", ...fields });
const waiting = (id, ...ids) => task(id, { relations: ids.map(taskId => ({ type: "depends_on", taskId })) });
const text = node => node?.children ? node.children.map(text).join("") : String(node || "");

function view(tasks, projectChoices, inventory = tasks) {
  const index = new Map(inventory.map(item => [item.id, item]));
  const signals = new Map(tasks.map(item => [item.id, api.taskSignal(item, index, now)]));
  const opened = [];
  const tree = api.ProjectOverview({ tasks, today, total: inventory.length, summary: api.projectSnapshot(tasks, signals),
    projectChoices, onOpen: (id, section) => opened.push([id, section]) });
  const decision = tree.children.find(item => item?.props?.className === "sk-overview-decision");
  const button = decision?.children.find(item => item?.props?.className === "sk-overview-next");
  return { copy: text(tree), button, open: () => { button.props.onClick(); return opened; } };
}

test("a project starts at a ready prerequisite and explains its direct impact", () => {
  const cards = [waiting("Print", "Draft"), waiting("Draft", "Route"), waiting("Record", "Route"),
    task("Route", { subtasks: [{ text: "Check start" }] })];
  const result = view(cards);
  assert.match(result.copy, /Route.*2 项只差这一步.*Check start/);
  assert.doesNotMatch(result.copy, /Print/);
  assert.deepEqual(result.open(), [["Route", "remaining"]]);
});

test("an unresolved dependency never displaces an urgent independent task", () => {
  const blocked = waiting("Print", "missing");
  const urgent = task("Proof", { priority: "P0", dueDate: today });
  assert.match(view([blocked, urgent]).copy, /Proof.*今天到期/);
});

test("manual focus, real requests and due dates take priority without editing any task", () => {
  const route = task("Route"), answer = task("Answer", { attention: "waiting_user" });
  const cards = [route, waiting("Draft", "Route"), waiting("Tour", "Route"),
    task("Phone", { status: "in_progress", subtasks: [{ text: "Call the host" }] }),
    task("Registration", { priority: "P1" })];
  const before = structuredClone(cards);
  const choices = { picks: [cards[3], cards[4]] };
  assert.match(view(cards, choices).copy, /Phone.*今日重点.*Call the host/);
  assert.match(view(cards).copy, /Registration.*P1/);
  assert.match(view([...cards, task("Late", { dueDate: "2026-03-12" })], choices).copy, /Late.*已逾期/);
  assert.deepEqual(view([...cards, answer], choices).open(), [["Answer", "reply"]]);
  assert.match(view(cards, { picks: [{ id: "Phone", createdAt: "older" }] }).copy, /Registration/);
  assert.deepEqual(cards, before);
});

test("tomorrow's follow-up and today's deferral suppress work until the reminder or a real change", () => {
  const active = task("Phone", { status: "in_progress", subtasks: [{ text: "Call the host" }] });
  const later = "2026-03-17";
  for (const viewState of [view([{ ...active, followUpDate: later }]),
    view([active], { handoffDates: new Map([[active.id, later]]) })]) {
    assert.equal(viewState.button, undefined);
    assert.match(viewState.copy, /Phone.*2026-03-17/);
    assert.doesNotMatch(viewState.copy, /Call the host/);
  }
  const deferred = new Map([[active.id, { id: active.id, createdAt: active.createdAt, lane: "doing", at: 0 }]]);
  assert.match(view([active], { deferred, now }).copy, /今天已暂缓/);
  assert.match(view([{ ...active, lastActivityAt: now }], { deferred, now }).copy, /Call the host/);
  assert.match(view([{ ...active, dueDate: today }], { deferred, now }).copy, /今天到期.*Call the host/);
  assert.deepEqual(view([{ ...active, followUpDate: today }],
    { handoffDates: new Map([[active.id, later]]) }).open(), [["Phone", "followup"]]);
  const handoff = view([{ ...active, followUpDate: later }], { handoffDates: new Map([[active.id, today]]) });
  assert.match(handoff.copy, /交接跟进.*核对交接回复/);
  assert.doesNotMatch(handoff.copy, /Call the host|2026-03-17/);
  assert.deepEqual(handoff.open(), [["Phone", "handoff"]]);
});

test("counts exclude unavailable projects, hidden links, duplicates and independently delayed work", () => {
  const cards = [task("Proof"), waiting("Ready", "Proof", "Proof"),
    waiting("Private", "Proof"), { ...waiting("Retired", "Proof"), projectId: "old" },
    waiting("Unknown", "Proof", "Private"), { ...waiting("Later", "Proof"), followUpDate: "2026-03-17" },
    waiting("Handoff", "Proof"), { ...waiting("Issue", "Proof"), issues: [{ text: "Missing" }] },
    { ...waiting("Finished", "Proof"), status: "done" }];
  const scope = { activeProjects: new Set(["open"]), handoffDates: new Map([["Handoff", "2026-03-18"]]) };
  const result = view(cards.filter(card => card.id !== "Private"), scope, cards);
  assert.match(result.copy, /Proof.*1 项只差这一步/);
  assert.doesNotMatch(result.copy, /Private|Retired|Finished|2 项只差/);
  const hidden = view([waiting("Waiting", "Private")], scope, cards);
  assert.match(hidden.copy, /等待依赖.*前置任务待核实/);
  assert.doesNotMatch(hidden.copy, /Private/);
});

test("cycles, running turns and finished work have no executable step, including picked tasks", () => {
  const cycle = [waiting("A", "B"), waiting("B", "A")].map(card => ({
    ...card, status: "in_progress", subtasks: [{ text: "Stale action" }],
  }));
  const result = view(cycle, { picks: [cycle[1]] });
  assert.match(result.copy, /检查任务依赖/);
  assert.doesNotMatch(result.copy, /建议先做|先做前置|Stale action|只差这一步/);
  assert.deepEqual(result.open(), [["B", "dependencies"]]);
  const finished = task("Done", { status: "done", pinned: true, nextSteps: ["Stale action"] });
  assert.equal(view([finished]).button, undefined);
  const pending = task("Pending", { status: "in_progress", sessionContext: { pendingUserSeq: 7 } });
  assert.match(view([pending]).copy, /等待会话回复/);
  const blocked = view([task("Unsure", { status: "blocked", nextSteps: ["Stale action"] })]);
  assert.match(blocked.copy, /受阻/);
  assert.doesNotMatch(blocked.copy, /建议先做|Stale action/);
});

test("the local review opens a checked identity and restores focus without changing the anonymous outline", () => {
  const tasks = [task("Map", { projectId: "fair", status: "in_progress", subtasks: [{ text: "Check entry" }] }),
    task("Private", { projectId: "other", priority: "P0" })];
  const signals = new Map();
  const snapshot = api.projectReviewSnapshot({ tasks, signals, scope: "project:fair", now });
  const opened = [];
  const review = rows => api.ProjectReviewAction({ tasks: rows, checks: snapshot.checks, signals,
    today, resume: { action: true }, onInspect: (row, section, target) => opened.push([row.id, section, target.action]) });
  const decision = review(tasks);
  const button = decision.children.find(item => item.type === "button");
  assert.equal(button.props["data-sk-initial-focus"], "");
  button.props.onClick();
  assert.deepEqual(opened, [["Map", "remaining", true]]);
  const replaced = review([{ ...tasks[0], createdAt: "replacement" }, tasks[1]]);
  assert.equal(replaced.type, "p");
  assert.equal(replaced.props["data-sk-initial-focus"], "");
  assert.doesNotMatch(text(replaced), /Private|Map/);
  assert.doesNotMatch(snapshot.input, /Map|Private|Check entry/);
});

test("a routine wait cannot bury an available step or a due handoff", () => {
  const blocked = task("Waiting", { status: "blocked" });
  const active = task("Draft", { status: "in_progress", subtasks: [{ text: "Confirm route" }] });
  assert.deepEqual(view([blocked, active]).open(), [["Draft", "remaining"]]);
  const handoffDates = new Map([["Waiting", today]]);
  assert.deepEqual(view([blocked, active], { handoffDates }).open(), [["Waiting", "handoff"]]);
});

test("a scoped version check cannot jump to another tool's first version in the full drawer", () => {
  const file = task("Result", { reportedFiles: ["sample.txt"], deliverySeries: [{
    key: JSON.stringify(["reported", "sample.txt"]), versions: [{ id: "revision", decision: "revise", observed: "" }],
  }] });
  assert.deepEqual(view([file]).open(), [["Result", "versions"]]);
  assert.deepEqual(view([{ ...file, reviewTools: ["codex"] }]).open(), [["Result", null]]);
});
