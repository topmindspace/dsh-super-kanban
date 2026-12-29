import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

const api = vm.runInNewContext(assembleClient({ web: true }) + `
  ;({ dependencyIndex, dependencyImpact, projectImpactTasks, taskSignal, visibleDependencySignals,
    todayCollection, todaySuggestions, dailyRankRequest, readTodayLater })`,
  { React: { Component: class {} }, document: { documentElement: { lang: "zh" } } });
const today = "2026-08-22";
const project = id => ({ id, name: id });
const projects = ["hall", "print", "opening"].map(project).concat({ ...project("old"), archived: true });
const link = taskId => ({ type: "depends_on", taskId });
const card = (id, deps = [], extra = {}) => ({ id, title: id, status: "backlog", priority: "P2", projectId: "hall",
  relations: deps.map(link), ...extra });
function impact(tasks, inventory = tasks) {
  const index = new Map(inventory.map(t => [t.id, t]));
  const signals = new Map(tasks.map(t => [t.id, api.taskSignal(t, index, Date.parse(today + "T12:00:00"))]));
  return api.dependencyImpact(api.dependencyIndex(tasks, projects), signals, today);
}
const ranked = result => Array.from(result.ranked, entry => entry.task.id);
const reasons = entry => Object.fromEntries(Array.from(entry.affected, row => [row.task.id, row.reason]));

test("rank direct prerequisites by what each can actually release, without changing a user's order", () => {
  const rows = [card("single"), card("joint"), card("venue"), card("finished", [], { status: "done" }),
    card("desk", ["single"]), card("posters", ["venue", "finished", "venue"], { projectId: "print" }),
    card("doors", ["venue"], { projectId: "opening" }),
    card("stage", ["joint", "venue"]), card("permit", ["joint"], { status: "blocked" }),
    card("schedule", ["joint"], { issues: [{ text: "missing stamp" }] }),
    card("call", ["joint"], { attention: "waiting_user" }), card("next", ["doors"]),
    card("side", [], { relations: [{ type: "parent", taskId: "venue" }, { type: "related", taskId: "venue" }] })];
  const saved = structuredClone(rows);
  const result = impact(rows);
  assert.deepEqual(ranked(result), ["venue", "single", "joint"]);
  const first = result.ranked[0];
  assert.equal(first.ready, 2);
  assert.equal(first.projects, 3);
  assert.deepEqual(reasons(first), { posters: "", doors: "", stage: "还有其他前置任务" });
  assert.deepEqual(reasons(result.byTask.get("joint")), { stage: "还有其他前置任务", permit: "仍有待处理问题",
    schedule: "仍有待处理问题", call: "等你回应" });
  assert.deepEqual(rows, saved);
});

test("the filtered input alone determines visibility, including ambiguous and retired prerequisites", () => {
  const venue = card("venue"), hidden = card("private", ["venue"], { title: "Not for display" });
  const rows = [venue, card("doors", ["venue", "private", "missing"]),
    card("signs", ["venue", "oldProof"]), card("oldProof", [], { status: "done", projectId: "old" }),
    card("retired", ["venue"], { archived: true }), card("gone", ["venue"], { projectId: "old" }),
    card("finished", ["venue"], { status: "done" }), card("missingProject", ["venue"], { projectId: "absent" }),
    card("outside", ["venue", "retired"]), card("alsoMissing", ["venue", "alsoMissing"])];
  const result = impact(rows, [hidden, ...rows]);
  assert.deepEqual(ranked(result), ["venue"]);
  assert.equal(result.ranked[0].ready, 0);
  assert.equal(result.ranked[0].projects, 1);
  assert.deepEqual(reasons(result.ranked[0]), { doors: "前置任务待核实", signs: "前置任务待核实",
    outside: "前置任务待核实", alsoMissing: "前置任务待核实" });
  assert.deepEqual(Array.from(result.index.keys()), ["venue", "doors", "signs", "finished", "outside", "alsoMissing"]);
  assert.equal(impact([venue], [venue, hidden]).ranked.length, 0);
});

test("an earlier hidden prerequisite does not suppress an actionable link or change the impact", () => {
  const hidden = card("private", [], { tags: ["secret"] }), visible = card("public");
  for (const ids of [["private", "public"], ["public", "private"]]) {
    const task = card("later", ids);
    const index = new Map([task, hidden, visible].map(row => [row.id, row]));
    const signals = new Map([[task.id, api.taskSignal(task, index, Date.now())]]);
    const scope = api.dependencyIndex([task, visible], projects);
    for (const filtered of [api.visibleDependencySignals(signals, index, ["secret"], false),
      api.visibleDependencySignals(signals, index, [], false, scope)]) {
      assert.equal(filtered.get(task.id).taskId, visible.id);
      assert.doesNotMatch(JSON.stringify(filtered.get(task.id)), /private/);
      assert.equal(api.dependencyImpact(scope, filtered, today).ranked[0].ready, 0);
    }
  }
});

test("cycles, pending sessions, unresolved issues and unknown dependencies never become a start suggestion", () => {
  const rows = [card("A", ["B"]), card("B", ["C"]), card("C", ["A"]), card("self", ["self"]),
    card("unknown", ["X"]), card("waiting", [], { attention: "waiting_user" }), card("live", [], { runningSessions: 1 }),
    card("review", [], { attention: "review" }), card("issue", [], { issues: [{ text: "missing" }] }),
    card("pending", [], { pendingSessions: [{ label: "reply" }] }), card("blocked", [], { status: "blocked" })];
  const result = impact(rows.concat(rows.map(t => card(t.id + "-next", [t.id]))));
  assert.deepEqual(ranked(result), []);
  assert.equal(result.byTask.get("A").ready, 0);
  assert.equal(impact([card("x"), card("y")]).byTask.size, 0);
});

test("an urgent prerequisite keeps precedence even with fewer direct dependents", () => {
  const rows = [card("big"), card("today", [], { dueDate: today }), card("pinned", [], { pinned: true }),
    card("reply", [], { attention: "waiting_user" }), card("a", ["big"]), card("b", ["big"]), card("c", ["today"]),
    card("d", ["pinned"]), card("e", ["reply"])];
  const result = impact(rows);
  assert.deepEqual(ranked(result).sort(), ["big", "pinned", "today"]);
  assert.equal(ranked(result).at(-1), "big");
});

test("Today recommends the shared prerequisite after protected work and keeps impact counts out of model input", () => {
  const route = card("route"), print = card("print", ["route"]), map = card("map", ["route"]);
  const recording = card("recording", ["route", "narrator"]);
  const base = [route, print, map, recording, card("narrator")];
  const now = Date.parse(today + "T12:00:00");
  const check = (rows, deferred = new Map()) => {
    const scope = api.dependencyIndex(rows, projects);
    const signals = new Map(rows.map(t => [t.id, api.taskSignal(t, scope, now)]));
    const view = api.todayCollection(rows, signals, now);
    const result = api.dependencyImpact(scope, signals, today);
    const { candidates, later } = api.todaySuggestions(view.groups, today, now, signals, [], deferred, 12, result);
    const { input } = api.dailyRankRequest(candidates, today, signals, []);
    assert.doesNotMatch(input, /只差这一步|影响|route|narrator|recording/);
    return { ids: Array.from(candidates, row => row.task.id), candidates, later };
  };
  const start = check(base);
  assert.deepEqual(start.ids, ["route", "recording"]);
  assert.equal(start.candidates[0].why, "2 项只差这一步");
  const protectedWork = check(base.concat(card("late", [], { dueDate: "2000-01-01" }), card("now", [], { dueDate: today }),
    card("urgent", [], { priority: "P0" }), card("pin", [], { pinned: true }), card("reply", ["route"], { attention: "waiting_user" })));
  assert.deepEqual(protectedWork.ids.slice(0, 6), ["reply", "late", "pin", "urgent", "now", "route"]);
  const paused = api.readTodayLater(JSON.stringify({ day: today, items: [
    { id: route.id, createdAt: null, priority: "P2", at: 0, lane: "prerequisite" },
  ] }), today);
  assert.equal(check(base, paused).ids.includes(route.id), false);
  assert.equal(check([{ ...route, followUpDate: "2099-01-01" }, print, map]).ids.includes(route.id), false);
  assert.equal(check([{ ...route, dueDate: "2099-01-01" }, print, map]).ids.includes(route.id), false);
  assert.deepEqual(check([{ ...route, status: "done" }, ...base.slice(1)]).ids, ["narrator"]);
  assert.equal(check([{ ...route, archived: true }, ...base.slice(1)]).ids.includes("narrator"), false);
});

test("a project search cannot bring back an unmatched custom project via its workspace", () => {
  const source = card("source", [], { workspaceId: "shared" });
  const hidden = card("hidden", ["source"], { projectId: "print", workspaceId: "shared" });
  const loose = card("loose", ["source"], { projectId: null, workspaceId: "shared" });
  const match = [{ project: project("shared"), isWorkspace: true, members: [source, loose, hidden] },
    { project: project("hall"), members: [source] }];
  const scoped = api.projectImpactTasks(match);
  assert.deepEqual(Array.from(scoped, row => row.id).sort(), ["loose", "source"]);
  assert.deepEqual(reasons(impact(scoped).ranked[0]), { loose: "" });
});

test("long chains are direct only, iterative and read each relation list a bounded number of times", () => {
  let reads = 0;
  const chain = Array.from({ length: 12000 }, (_, i) => ({ ...card(String(i)),
    get relations() { reads++; return i ? [link(String(i - 1))] : []; } }));
  const result = api.dependencyImpact(api.dependencyIndex(chain, projects), new Map(), today);
  assert.deepEqual(ranked(result), ["0"]);
  assert.equal(result.ranked[0].affected.length, 1);
  assert.ok(reads <= 3 * chain.length);
});
