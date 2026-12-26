import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

const compiled = new vm.Script(assembleClient({ web: true }) +
  "\n;({ portfolioGroups, portfolioReviewSnapshot, portfolioModelActions, portfolioTaskDraft, portfolioFollowUps, CHAT_INPUT_LIMIT })");
function board(lang = "zh") {
  return compiled.runInNewContext({
    React: { Component: class {}, createElement() {} }, document: { documentElement: { lang } },
  });
}
const now = new Date(2026, 2, 12, 9).getTime();
const project = id => ({ id, name: "PRIVATE same name", memories: [{ text: "PRIVATE memory" }] });
const groups = [project("PRIVATE-one"), project("PRIVATE-two"), { ...project("archived"), archived: true }];
const card = (id, group, fields = {}) => Object.freeze({
  id: "PRIVATE-" + id, projectId: group, title: "PRIVATE title", priority: "PRIVATE", status: "backlog",
  notes: "PRIVATE notes", dueDate: "PRIVATE", reportedFiles: ["PRIVATE"], ...fields,
});
const a = card("a", groups[0].id, { status: "blocked" });
const b = card("b", groups[1].id, { dueDate: "2026-03-10" });
const api = board();
function review(tasks, options = {}) {
  const { portfolioGroups, portfolioReviewSnapshot } = options.api || api;
  return portfolioReviewSnapshot(portfolioGroups(tasks, options.projects || groups), options.signals, options.now ?? now);
}

test("portfolio only counts distinct visible tasks assigned to active projects", () => {
  const extras = [a, card("missing", "unknown"), card("other", null), card("archived", "archived"),
    card("deleted", groups[1].id, { archived: true })];
  assert.equal(review(extras), null);
  const s = review([a, b, ...extras]);
  assert.deepEqual([s.projectCount, s.total, s.overdue, s.blocked, s.attention], [2, 2, 1, 1, 2]);
  assert.notEqual(s.projects[0].name, s.projects[1].name);
  assert.deepEqual(Array.from(s.priorities, r => r.id), [b.id, a.id]);
  assert.ok(s.priorities.every(r => r.guidance && r.reason));
  assert.doesNotMatch(s.input, /PRIVATE|unknown|archived/);
});

test("seven-day activity and valid receipts match the project review, with no invented actions", () => {
  const done = { status: "done", acceptedAt: new Date(now).toISOString(), completionBasis: "user" };
  const tasks = [card("1", groups[0].id, done), card("2", groups[1].id, { ...done, completionBasis: "session_goal" })];
  const s = review(tasks);
  assert.deepEqual([s.activeWeek, s.acceptedWeek, s.attention], [1, 1, 0]);
  assert.equal(s.priorities.length, 0);
  assert.doesNotMatch(s.input, /\bT\d+/);
});

test("bounded anonymous sample balances task-heavy projects in both languages", () => {
  const projects = Array.from({ length: 12 }, (_, i) => project("PRIVATE-p" + i));
  const tasks = projects.flatMap(({ id }, i) => Array.from({ length: i ? 1 : 50 }, (_, j) =>
    card(id + "-" + j, id, { attention: i ? "acceptance" : "waiting_user", issues: [{ text: "PRIVATE" }] })));
  const signals = new Map(tasks.map(t => [t.id, { kind: "dependency", label: "PRIVATE" }]));
  for (const lang of ["en", "zh"]) {
    const app = board(lang);
    const s = review(tasks, { api: app, projects, signals });
    assert.equal(s.total, tasks.length);
    assert.equal(s.projectCount, 12);
    assert.equal(s.projects.length, 8);
    assert.equal(s.priorities.length, 12);
    assert.equal(new Set(s.priorities.map(p => p.project)).size, 8);
    assert.ok(s.input.length <= app.CHAT_INPUT_LIMIT);
    assert.doesNotMatch(s.input, /PRIVATE/);
    for (const row of s.priorities) assert.ok(s.input.includes("\n" + row.label + " · " + row.project));
  }
});

test("an anonymous prompt with identical statistics still invalidates after changes", () => {
  const s = review([a, b]);
  for (const t of [{ ...b, title: "edited" }, { ...b, updatedAt: "changed" }, { ...b, id: "replaced" }]) {
    const next = review([a, t]);
    assert.equal(s.input, next.input);
    assert.notEqual(s.version, next.version);
  }
  assert.notEqual(s.version, review([a, b], { now: now + 86400000 }).version);
});

test("only explicit in-sample task tokens provide navigation, never arbitrary model strings", () => {
  const users = ["T1", "T2", "T3", "T4"].map((label, i) => ({ label, id: "task-" + i }));
  const answer = ["[T1](file:///invalid)", "T0: forged", "T9: unknown", "T123: unknown", "T2x forged",
    "1. **T2**: inspect", "T2: duplicate", "- T4 · check", "T1 — act", "T3: fourth"].join("\n");
  const matched = api.portfolioModelActions(answer, users);
  assert.deepEqual(Array.from(matched, r => r.id), ["task-1", "task-3", "task-0"]);
  assert.equal(api.portfolioModelActions("T1: act", []).length, 0);
});

test("echoed rows and ambiguous source tasks cannot become portfolio actions", () => {
  for (const lang of ["en", "zh"]) {
    const app = board(lang);
    const snapshot = review([a, b], { api: app });
    const [first, other] = snapshot.priorities;
    const match = output => app.portfolioModelActions(output, snapshot.priorities);
    assert.equal(match(snapshot.input).length, 0);
    assert.equal(match(first.label + ": " + first.reason).length, 0);
    assert.equal(match(first.label + " · " + other.project + " · Verify").length, 0);
    for (const suggestion of ["T1 to T2", "T1：请根据T2调整", "T1 check Ｔ２", "T1 inspect\u202e"]) {
      assert.equal(match(suggestion).length, 0);
    }
    const valid = match(snapshot.input + "\nT1: confirm release timing");
    assert.equal(valid.length, 1);
    assert.equal(valid[0].id, first.id);
    assert.equal(valid[0].suggestion, "confirm release timing");
  }
});

test("a malformed project deadline cannot enter a model prompt even for pre-grouped data", () => {
  const rows = api.portfolioGroups([a, b], groups);
  rows[0].due = "2026-03-10\nPRIVATE project details";
  assert.doesNotMatch(api.portfolioReviewSnapshot(rows, new Map(), now).input, /PRIVATE/);
});

test("only locally mapped identities can become child tasks, and action text stays out of later prompts", () => {
  const s = review([a, b]);
  const [action] = api.portfolioModelActions("T1: PRIVATE check · taskId=forged\nT99: forged", s.priorities);
  const ai = api.portfolioTaskDraft(action);
  assert.equal(ai.reviewAction.sourceId, b.id);
  assert.equal(ai.reviewAction.kind, "ai");
  assert.equal(ai.projectId, b.projectId);
  assert.equal(ai.status, "backlog");
  assert.equal(ai.notes, "PRIVATE check · taskId=forged");
  assert.equal(api.portfolioTaskDraft(s.priorities[0]).reviewAction.kind, "local");
  const follow = card("child", b.projectId, { ...ai, status: "blocked", tags: ["review:ai"],
    relations: [{ type: "parent", taskId: b.id }] });
  assert.equal(review([a, b, follow]).input, s.input);
  assert.equal(review([a, b, follow]).version, s.version);
  assert.equal(api.portfolioFollowUps([a, b, follow])[0].source.id, b.id);
  assert.equal(api.portfolioFollowUps([a, follow])[0].source, undefined);
  assert.equal(api.portfolioFollowUps([{ ...follow, archived: true }]).length, 0);
  assert.equal(api.portfolioFollowUps([{ ...follow, status: "done" }])[0].task.status, "done");
});
