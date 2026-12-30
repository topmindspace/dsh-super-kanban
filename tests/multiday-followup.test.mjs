import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { createKanbanService } from "../server/service.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const api = new vm.Script(assembleClient({ web: true }) + `
  ;({ taskActivityAt, isHistoricalTask, taskSignal, taskScopeLabel, labeledWorkspaces, labeledProjects, reviewNameMap, reviewEvidence,
    dailyBrief, portfolioGroups, portfolioReviewSnapshot, dailyRankRequest, projectReviewSnapshot })`).runInNewContext({
  React: { Component: class {} }, document: { documentElement: { lang: "zh" } },
});
const now = new Date(2027, 0, 4, 9).getTime(), day = 86400000;
const old = now - 12 * day;
const card = { id: "club", title: "The private venue", status: "in_progress", priority: "P2", origin: "auto",
  lastActivityAt: old, createdAt: new Date(now - day).toISOString() };

test("an old activity is not refreshed by reindexing; a real follow-up from any linked tool does refresh it", () => {
  const signal = task => api.taskSignal(task, new Map(), now);
  const stale = { ...card, updatedAt: new Date(now).toISOString() };
  assert.equal(api.taskActivityAt(stale, now), old);
  assert.equal(api.isHistoricalTask(stale, now - 7 * day), true);
  assert.equal(signal(stale).kind, "quiet");
  const recent = now - day;
  for (const delta of [{ captureStamp: recent }, { captureLinks: [{ stamp: recent }] },
    { sessions: [{ inboxStamp: recent }, { inboxStamp: now + day }] },
    { history: [{ by: "user", at: new Date(recent).toISOString() }] }]) {
    const task = { ...stale, ...delta };
    assert.equal(signal(task), null);
    assert.equal(api.isHistoricalTask(task, now - 7 * day, now), false);
  }
  const planned = { ...stale, followUpDate: "2027-01-06" };
  assert.equal(signal(planned), null);
  assert.equal(api.isHistoricalTask(planned, now - 7 * day), false);
  assert.equal(api.taskSignal(planned, new Map(), now + 2 * day).kind, "followup");
  assert.equal(signal({ ...planned, status: "blocked" }).rank, 1);
  assert.equal(signal({ ...planned, status: "done" }), null);
});

test("an incoming update clears a quiet reminder before the next clock tick", () => {
  let clock = now;
  let lastKey, lastResult;
  const hooks = {
    useState: () => [now, () => {}], useEffect() {},
    useMemo(compute, key) {
      if (!lastKey || key.some((value, i) => value !== lastKey[i])) lastResult = compute();
      lastKey = key;
      return lastResult;
    },
  };
  const { useBoardTime, taskSignal } = new vm.Script(assembleClient({ web: true }) + "\n;({ useBoardTime, taskSignal })")
    .runInNewContext({ React: { ...hooks, Component: class {} }, document: { documentElement: { lang: "zh" } },
      Date: class extends Date { static now() { return clock; } } });
  const read = tasks => taskSignal(tasks[0], new Map(), useBoardTime(tasks, 30_000));
  assert.equal(read([card]).kind, "quiet");
  clock += 1500;
  assert.equal(read([{ ...card, sessions: [{ inboxStamp: clock + day }] }]).kind, "quiet");
  clock += 500;
  assert.equal(read([{ ...card, sessions: [{ inboxStamp: clock - 50 }] }]), null);
});

test("scope labels preserve full names, but use clean, trimmed keys for collisions", () => {
  const name = "Very long project name ".repeat(14);
  const project = { id: "long", name };
  const workspace = { id: "ws", title: name };
  assert.equal(api.labeledProjects([project])[0], project);
  assert.equal(api.labeledWorkspaces([workspace], [])[0], workspace);
  assert.equal(api.labeledWorkspaces([workspace], [{ id: "p", name: name.trim() }])[0].displayTitle,
    "工作区：" + name.trim());
  const twins = api.labeledProjects([{ id: "b", name: " Twin " }, { id: "a", name: "Twin" },
    { id: "c", name: "Twin · #1" }, { id: "d", name: "Line\nBreak\u202e" }]);
  assert.equal(twins[0].displayName, "Twin · #3");
  assert.equal(twins[1].displayName, "Twin · #2");
  assert.equal(twins[3].displayName, "Line Break");
});

test("a workspace and a personal project with the same title are separate navigation targets", () => {
  const spaces = [{id: "b", title: "Book club"}, {id: "a", title: "Book club"}, {id: "c", title: "Solo"}];
  const projects = [{id: "p", name: "Book club"}];
  const labeled = api.labeledWorkspaces(spaces, projects);
  assert.equal(labeled[0].displayTitle, "工作区：Book club · #2");
  assert.equal(labeled[1].displayTitle, "工作区：Book club · #1");
  assert.equal(labeled[2], spaces[2]);
  assert.equal(labeled[0].title, "Book club");
  assert.equal(api.labeledWorkspaces(spaces.slice(0, 1), projects)[0].displayTitle, "工作区：Book club");
});

test("filtered project twins keep the same label from inbox to reminder, brief and anonymous ranking", () => {
  const raw = ["d", "c", "b", "a"].map(id => ({ name: "Private event", id }));
  const names = api.reviewNameMap(raw);
  const projects = api.labeledProjects(raw);
  const tasks = projects.slice(0, 2).map(p => ({ ...card, id: "task-" + p.id, projectId: p.id,
    projectName: p.name, projectDisplayName: p.displayName, followUpDate: "2026-12-20" }));
  const signals = new Map(tasks.map(task => [task.id, api.taskSignal(task, new Map(), now)]));
  const brief = api.dailyBrief(tasks, signals, now);
  const portfolio = api.portfolioReviewSnapshot(api.portfolioGroups(tasks, projects), signals, now);
  const rank = api.dailyRankRequest(tasks.map(task => ({ task })), "2027-01-04", signals);
  assert.equal(names.get("d"), "Private event · #4");
  assert.equal(brief.actions.length, 2);
  for (const task of tasks) {
    const name = names.get(task.projectId);
    assert.equal(api.taskScopeLabel(task), name);
    assert.equal(brief.projectLabels.get(task.projectId), name);
    const action = portfolio.priorities.find(p => p.projectId === task.projectId);
    assert.equal(action.name, name);
    assert.ok(action.guidance);
    assert.equal(task.projectName, "Private event");
  }
  for (const request of [rank, portfolio, api.projectReviewSnapshot({ tasks, scope: "project:d", now, signals })]) {
    assert.match(request.input, /跟进提醒/);
    assert.doesNotMatch(request.input, /Private event|private venue|2026-12-20|task-d|task-c/);
  }
  assert.ok(raw.every(p => !Object.hasOwn(p, "displayName")));
});

test("reminders require the exact card and revision, survive reopen and never silently change due dates or locks", async t => {
  const board = cardFixture({ createStore, createKanbanService, createEmptyState }, 2, state => {
    Object.assign(state.tasks[0], { origin: "auto", dueDate: "2027-01-06", lockedFields: ["progress"], progress: 25 });
    state.tasks[1].archived = true;
  });
  t.after(board.dispose);
  const [one, archived] = board.disk().tasks;
  const send = (task, date, fields = {}) => board.command("task.update", { id: task.id, patch: { followUpDate: date },
    expectedUpdatedAt: task.updatedAt, expectedCreatedAt: task.createdAt, ...fields });
  assert.equal((await send(one, null)).status, 200);
  assert.equal(board.disk().tasks[0].origin, "auto");
  assert.equal((await send(one, "2027-02-29")).status, 400);
  for (const fields of [{ expectedUpdatedAt: 1 }, { expectedCreatedAt: null }, { expectedUpdatedAt: undefined }])
    assert.equal((await send(one, "2027-01-04", fields)).status, 409);
  assert.equal((await send(archived, "2027-01-04")).status, 409);
  assert.equal((await send(one, "2027-01-04")).status, 200);
  board.restart();
  const saved = board.disk().tasks[0];
  assert.equal(saved.followUpDate, "2027-01-04");
  for (const field of ["dueDate", "status", "progress", "lockedFields"]) assert.deepEqual(saved[field], one[field]);
  assert.equal((await send(one, null)).status, 409);
  assert.equal((await send(saved, null)).status, 200);
  const cleared = board.disk().tasks[0];
  assert.equal(cleared.followUpDate, null);
  assert.equal(cleared.dueDate, one.dueDate);
  assert.equal(cleared.status, one.status);
});

test("different days of Grok Build, pi and a linked host chat survive aggregation and tool filtering", () => {
  const task = { ...card, projectId: "p", createdAt: new Date(old).toISOString(), lastActivityAt: now - day,
    externalRefs: [{ tool: "pi", at: now - 3 * day }, { tool: "grok", at: now - day }, { tool: "pi", at: now - 3 * day + 5000 }],
    sessions: [{ id: "internal", inboxStamp: now - 2 * day }] };
  const check = (tools, counts) => {
    const scoped = api.reviewEvidence(task, tools);
    const brief = api.dailyBrief([scoped], new Map(), now);
    const project = api.projectReviewSnapshot({ scope: "project:p", tasks: [scoped], signals: new Map(), now });
    assert.deepEqual(Array.from(brief.days.slice(0, 4), day => day.rows.length), counts);
    assert.deepEqual(Array.from(project.days.slice(0, 4), day => day.active), counts);
    assert.equal(project.activeWeek, 1);
    assert.equal(project.acceptedWeek, 0);
    assert.equal(brief.actions.length, 0);
    if (counts[3]) assert.deepEqual([...brief.days[3].rows[0].labels], ["来源会话有动态"]);
  };
  check([], [0, 1, 1, 1]);
  check(["pi"], [0, 0, 0, 1]);
  check(["grok"], [0, 1, 0, 0]);
  check(["dsh"], [0, 0, 1, 0]);
  assert.equal(task.externalRefs.length, 3);
});
