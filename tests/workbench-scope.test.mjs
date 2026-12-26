import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

const helpers = new vm.Script(assembleClient({ web: true }) + `
  ;({ visibleDependencySignals, projectMemorySeed, projectTaskAction, taskViewFilters, attentionTaskCount, otherTaskMatches, reviewEvidence, reviewSignals, taskSignal,
    todayCollection, awaitsAcceptance, dailyBrief, projectReviewSnapshot, portfolioReviewSnapshot, portfolioGroups })`);
const api = helpers.runInNewContext({ React: { Component: class {}, createElement() {} } });
const now = Date.parse("2026-12-24T06:00:00Z");
const saved = Object.freeze({ tools: [], hiddenTags: [], query: "receipt", showArchived: true,
  onlyArchived: true, activity: "history" });

test("temporary archive, file and timeline modes leave the saved task scope intact", () => {
  const today = api.taskViewFilters(saved, "today", true);
  assert.equal(today.showArchived || today.onlyArchived, false);
  assert.equal(today.activity, "all");
  assert.equal(api.taskViewFilters(saved, "artifacts", false).query, "");
  assert.equal(api.taskViewFilters(saved, "timeline", true), saved);
  assert.equal(api.taskViewFilters(saved, "attention", false), saved);
  assert.equal(saved.query, "receipt");
  assert.equal(saved.onlyArchived, true);
});

test("target count honors query, history and hidden tags when leaving files or a scan", () => {
  const tasks = ["receipt", "other", "receipt private", "receipt recent"].map((title, i) =>
    ({ id: String(i), title, tags: i === 2 ? ["private"] : [] }));
  const signals = new Map(tasks.map(task => [task.id, {}]));
  const filters = { ...saved, hiddenTags: ["private"], showArchived: false, onlyArchived: false };
  const count = (source, visible, scan) => api.attentionTaskCount(tasks, visible, source, filters, scan, null,
    false, (task, terms) => terms.every(word => task.title.includes(word)), new Set(["0","1","2"]), signals);
  assert.equal(count(api.taskViewFilters(filters, "artifacts", false), tasks, null), 1);
  assert.equal(count(filters, [], new Set()), 1);
  assert.equal(count(filters, [tasks[0]], null), 1);
});

test("search preview stays bounded and never adds deferred or completed cards to today's plan", () => {
  const tasks = Array.from({ length: 5000 }, (_, id) => ({ id: String(id), status: id === 0 ? "in_progress" : "done" }));
  tasks[1] = { ...tasks[1], dueDate: "2099-01-01", status: "backlog" };
  const { rows } = api.todayCollection(tasks, new Map(), now);
  assert.deepEqual(Array.from(api.otherTaskMatches(tasks, rows), t => t.id), ["1","2","3"]);
  assert.deepEqual(Array.from(rows, t => t.id), ["0"]);
});

function mixedTask(extra = {}) {
  const at = new Date(now - 3600000).toISOString();
  const v = (key, decision, observed = "") => ({ key: JSON.stringify(key),
    versions: [{ id: "v_" + decision, at, decision, reviewedAt: at, observed, reviewNote: "private review" }] });
  return { id: "one", title: "First", projectId: "alpha", status: "backlog", reportedFiles: ["private.pdf"],
    artifacts: [{ kind: "deliverable", name: "host.pdf", path: "/host.pdf", time: 7 }],
    localFiles: [{ name: "local.pdf", tool: "codex", id: "1", modified: at }],
    deliverySeries: [v(["reported","private.pdf"], "revise"), v(["host",[null,"/host.pdf"]], "accepted", "[null,0,7]"),
      v(["snapshot",["codex","1"]], "accepted", JSON.stringify(at)), v(["reported","retired.pdf"], "revise")], ...extra };
}
function scope(task, tools) {
  const tasks = [task], index = new Map([[task.id, task]]);
  const all = new Map([[task.id, api.taskSignal(task, index, now)]]);
  const signals = api.reviewSignals(all, tasks, tools, index, now);
  return { scoped: api.reviewEvidence(task, tools), signals, all };
}

test("tool-scoped brief, project and portfolio omit other verdicts, but retain explicit recovery", () => {
  const task = mixedTask();
  const original = JSON.stringify(task);
  const { scoped, signals, all } = scope(task, ["codex"]);
  assert.equal(scoped.deliverySeries.length, 1);
  assert.equal(signals.size, 0);
  const brief = api.dailyBrief([scoped], signals, now);
  assert.equal(brief.actions.length, 0);
  assert.equal(brief.days[0].revise, 0);
  assert.equal(brief.days[0].passed, 1);
  const project = api.projectReviewSnapshot({ scope: "project:alpha", tasks: [scoped], signals, now });
  assert.equal(project.versions.accepted, 1);
  assert.equal(project.versions.revise + project.reported + project.delivered, 0);
  const groups = api.portfolioGroups([scoped, { id: "two", title: "Second", status: "backlog", projectId: "beta" }],
    [{ id: "alpha", name: "Alpha" }, { id: "beta", name: "Beta" }]);
  const portfolio = api.portfolioReviewSnapshot(groups, signals, now);
  assert.equal(portfolio.attention, 0);
  assert.doesNotMatch(project.input + portfolio.input, /private|host\.pdf|需修改 [1-9]/);
  assert.equal(api.todayCollection([task], signals, now, all).versions.length, 1);
  assert.equal(api.reviewEvidence(task, []), task);
  assert.equal(JSON.stringify(task), original);
});

test("hiding a version cannot unlock quick acceptance or remove a task-level issue", () => {
  const task = mixedTask({ attention: "acceptance", acceptanceCriteria: "sign off" });
  const { signals, scoped } = scope(task, ["codex"]);
  const signal = signals.get(task.id);
  assert.equal(signal.kind, "acceptance");
  assert.equal(signal.hasHiddenVersions, true);
  assert.equal(api.projectTaskAction(scoped, signal).section, null, "a hidden report must not be the suggested next action");
  assert.equal(api.projectTaskAction(task, signal).section, "delivery", "the complete card still owns the evidence");
  assert.equal(api.awaitsAcceptance(task, signal, null), false);
  assert.doesNotMatch(JSON.stringify(signal), /private|host\.pdf/);
  assert.equal(scope(mixedTask({ status: "blocked" }), ["dsh"]).signals.get("one").kind, "blocked");
});

test("a hidden prerequisite still blocks work without advertising its title or an out-of-scope shortcut", () => {
  const target = { id: "t", title: "Hidden prerequisite", tags: ["later"] };
  const index = new Map([["t", target]]);
  const task = { id: "x", relations: [{ type: "depends_on", taskId: "t" }] };
  const all = new Map([["x", api.taskSignal(task, index, now)]]);
  const signal = api.visibleDependencySignals(all, index, ["later"], false).get("x");
  assert.equal(signal.kind, "dependency");
  assert.ok(!signal.text && !signal.taskId);
  assert.equal(api.visibleDependencySignals(all, index, ["later"], true).get("x").text, target.title);
  assert.equal(api.visibleDependencySignals(all, index, [], false), all);
});

test("project memory never proposes obsolete instructions from a completed task", () => {
  const task = { title: "Invoice", nextSteps: ["Ask for approval"], status: "done", goal: { text: "Reconciliation" } };
  assert.doesNotMatch(api.projectMemorySeed(task), /Ask for approval/);
  assert.match(api.projectMemorySeed(task), /Reconciliation/);
  assert.match(api.projectMemorySeed({ ...task, status: "in_progress" }), /Ask for approval/);
});
