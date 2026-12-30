import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

const React = { Component: class {}, createElement: (type, props, ...children) => ({ type, props, children }) };
const api = vm.runInNewContext(assembleClient({ web: true }) +
  "\n;({ ProjectOverview, projectSnapshot, taskSignal, projectAgenda, ProjectReviewAction })",
  { React, document: { documentElement: { lang: "zh" } } });
const day = "2028-02-28", due = "2028-02-29", later = "2028-03-01";
const task = (id, fields) => ({ id, title: id, projectId: "fair", createdAt: id, priority: "P2", status: "backlog", ...fields });
const waits = (...ids) => ids.map(taskId => ({ type: "depends_on", taskId }));
const text = node => node?.children ? node.children.map(text).join("") : String(node || "");

// The full signal can name an invisible source. Only the local members
// should influence an alert, the displayed dates or the drawer destination.
function inspect(tasks, { inventory = tasks, projectDate, today = day, ...choices } = {}) {
  const now = Date.parse(today + "T12:00:00");
  const index = new Map(inventory.map(card => [card.id, card]));
  const signals = new Map(tasks.map(card => [card.id, api.taskSignal(card, index, now)]));
  const summary = api.projectSnapshot(tasks, signals);
  const project = { id: "fair", dueDate: projectDate };
  const projectChoices = { now, activeProjects: new Set(["fair"]), ...choices };
  const agenda = api.projectAgenda(project, tasks, summary, tasks.length, summary.open, today, projectChoices);
  const opened = [];
  const view = api.ProjectOverview({ project, tasks, summary, today, total: tasks.length, projectChoices,
    onOpen: (id, section, choice) => opened.push([id, section, choice.createdAt]) });
  const button = view.children.find(child => child?.props?.className === "sk-overview-decision")
    ?.children.find(child => child?.type === "button");
  const review = api.ProjectReviewAction({ tasks, project, today, projectChoices, signals, checks: tasks });
  return { ...agenda, copy: text(view), review: text(review), open() { button.props.onClick(); return opened[0]; } };
}

test("an ordinary check-in or local handoff after the earlier real deadline points to the right date", () => {
  for (const [projectDate, dueDate] of [[due, null], [due, "2028-04-30"], ["2028-04-30", due], [null, due]]) {
    const card = task("Print", { dueDate, followUpDate: later });
    const before = structuredClone(card);
    const regular = inspect([card], { projectDate });
    assert.equal(regular.riskCount, 1);
    assert.match(regular.copy, /2028-03-01.*晚于.*2028-02-29/);
    assert.match(regular.review, /2028-03-01.*晚于.*2028-02-29/);
    assert.deepEqual(regular.open(), ["Print", "followup", "Print"]);
    const handoffDates = new Map([[card.id, later]]);
    const handoff = inspect([card], { projectDate, handoffDates });
    assert.equal(handoff.riskCount, 1);
    assert.match(handoff.copy, /交接.*2028-03-01.*晚于.*2028-02-29/);
    assert.deepEqual(handoff.open(), ["Print", "handoff", "Print"]);
    assert.deepEqual(card, before);
    assert.equal(inspect([{ ...card, followUpDate: due }], { projectDate, handoffDates }).risk, false);
    assert.equal(inspect([card], { projectDate, handoffDates: new Map([[card.id, due]]) }).risk, false);
    assert.equal(inspect([{ ...card, status: "done" }], { projectDate, handoffDates }).risk, false);
  }
});

test("one visible prerequisite explains its earliest affected delivery and owns the shortcut", () => {
  const proof = task("Proof", { dueDate: "2028-03-05" });
  const print = task("Print", { dueDate: due, relations: waits("Proof", "Proof") });
  const cover = task("Cover", { dueDate: later, relations: waits("Proof") });
  for (const cards of [[proof, print, cover], [cover, print, proof]]) {
    const result = inspect(cards);
    assert.equal(result.riskCount, 1);
    assert.match(result.copy, /Proof.*2028-03-05.*晚于.*Print.*2028-02-29/);
    assert.doesNotMatch(result.copy, /Cover/);
    assert.deepEqual(result.open(), ["Proof", "deadline", "Proof"]);
  }
  const agreed = inspect([print, { ...proof, dueDate: due }]);
  assert.doesNotMatch(agreed.copy, /晚于|交付风险/);
  const resolved = inspect([print, { ...proof, status: "done" }]);
  assert.equal(resolved.risk, false);
  assert.doesNotMatch(resolved.copy, /Proof|交付风险/);
  const lateWait = inspect([print, { ...proof, dueDate: null }], { handoffDates: new Map([[proof.id, later]]) });
  assert.deepEqual(lateWait.open(), ["Proof", "handoff", "Proof"]);
  assert.match(lateWait.copy, /交接.*2028-03-01.*Print.*2028-02-29/);
});

test("unknown, archived and filtered links cannot donate names, dates or shortcuts", () => {
  const print = task("Print", { dueDate: due, relations: waits("Secret") });
  const source = task("Secret", { dueDate: "2028-04-24" });
  const inventory = [print, source];
  for (const tasks of [[print], [print, { ...source, archived: true }], [print, { ...source, projectId: "retired" }]]) {
    const result = inspect(tasks, { inventory, handoffDates: new Map([[source.id, "2028-05-26"]]) });
    assert.doesNotMatch(result.copy + result.review, /Secret|2028-04-24|2028-05-26|交付风险/);
    assert.match(result.copy, /前置任务待核实/);
    assert.deepEqual(result.open(), ["Print", "dependencies", "Print"]);
  }
});

test("a near milestone needs a real blocker or a week of inactivity, and recent activity clears the warning", () => {
  const old = task("Venue", { status: "in_progress", lastActivityAt: "2028-02-19T12:00:00", updatedAt: day });
  const quiet = inspect([old], { projectDate: "2028-03-06" });
  assert.equal(quiet.riskCount, 1);
  assert.match(quiet.copy, /交付风险.*2028-03-06.*2028-02-19/);
  assert.deepEqual(quiet.open(), ["Venue", "progress", "Venue"]);
  assert.equal(inspect([old], { projectDate: "2028-03-07" }).risk, false);
  for (const fields of [{ lastActivityAt: day + "T09:00:00" }, { history: [{ by: "user", at: day + "T09:00:00" }] },
    { runningSessions: 1 }, { sessionContext: { pendingUserSeq: 2 } }, { followUpDate: due }, { status: "done" }]) {
    assert.equal(inspect([{ ...old, ...fields }], { projectDate: due }).risk, false);
  }
  const blocked = task("Permit", { status: "blocked", issues: [{ text: "Private notes" }] });
  const result = inspect([blocked], { projectDate: due });
  assert.match(result.copy, /交付风险.*2028-02-29.*受阻/);
  assert.doesNotMatch(result.copy, /Private notes/);
  assert.deepEqual(result.open(), ["Permit", "issues", "Permit"]);
});

test("ordinary dates, impossible dates, timely waits and deferred suggestions stay quiet", () => {
  for (const fields of [{ dueDate: due }, { dueDate: due, followUpDate: due },
    { dueDate: due, followUpDate: "2028-02-30" }, { dueDate: "2028-02-30", followUpDate: later },
    { dueDate: "2027-02-29", followUpDate: later }, { followUpDate: later }]) {
    assert.equal(inspect([task("Proof", fields)]).risk, false);
  }
  const card = task("Proof", { dueDate: due, followUpDate: later });
  assert.equal(inspect([card], { deferred: new Map([[card.id, { ...card, at: 0 }]]) }).risk, false);
  assert.equal(inspect([card], { today: due }).riskCount, 1);
  const expired = inspect([card], { today: later });
  assert.equal(expired.overdue, 1);
  assert.equal(expired.riskCount, 1);
  assert.match(expired.copy, /已逾期/);
  assert.doesNotMatch(expired.copy, /交付风险/);
});

test("real requests, urgent work, today's focus and due reminders stay ahead of an early alert", () => {
  const risk = task("Print", { dueDate: due, followUpDate: later });
  const focus = task("Host", { status: "in_progress" });
  for (const [fields, options] of [[{ attention: "waiting_user" }], [{ dueDate: day }], [{ dueDate: "2028-02-27" }],
    [{ issues: [{ severity: "high", text: "Fix" }] }], [{ priority: "P0" }], [{ pinned: true }],
    [{ followUpDate: day }], [{}, { picks: [focus] }]]) {
    const result = inspect([risk, { ...focus, ...fields }], options);
    assert.equal(result.open()[0], focus.id);
  }
  const same = inspect([{ ...risk, attention: "waiting_user" }]);
  assert.deepEqual(same.open(), ["Print", "reply", "Print"]);
});

test("a project deadline is never presented as a date assigned to an undated delivery", () => {
  const print = task("Print", { relations: waits("Proof") });
  const proof = task("Proof", { dueDate: later });
  const result = inspect([print, proof], { projectDate: due });
  assert.match(result.copy, /前置到期 2028-03-01，晚于项目截止 2028-02-29/);
  assert.doesNotMatch(result.copy, /「Print」截止/);
  assert.deepEqual(result.open(), ["Proof", "deadline", "Proof"]);
});

test("undated prerequisites need an upcoming delivery, and respect both scheduled check-ins and running work", () => {
  const print = task("Print", { dueDate: due, relations: waits("Proof") });
  const proof = task("Proof", { subtasks: [{ text: "Check layout", done: false }] });
  const result = inspect([print, proof]);
  assert.equal(result.riskCount, 1);
  assert.match(result.copy, /交付风险.*Print.*2028-02-29.*前置任务未完成/);
  assert.deepEqual(result.open(), ["Proof", "remaining", "Proof"]);
  for (const fields of [{ runningSessions: 1 }, { followUpDate: due }, { dueDate: due }]) {
    assert.doesNotMatch(inspect([print, { ...proof, ...fields }]).copy, /交付风险/);
  }
  assert.doesNotMatch(inspect([{ ...print, dueDate: "2028-03-07" }, proof]).copy, /交付风险/);
});
