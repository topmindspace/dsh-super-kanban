import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

const app = new vm.Script(assembleClient({ web: true }) + `
  ;command = submit;
  ({ taskSignal, manualCompletionInfo, isReviewCard, TaskCard, todayCollection, todayRow, projectReviewSnapshot,
    taskCollectionRows, createTaskSearch, projectTaskAction, scopeQueueSnapshot, ScopeResult,
    ScopeProposal: typeof ScopeProposal === "function" ? ScopeProposal : null })`);
const now = Date.UTC(2026, 5, 10, 12);
const stamp = new Date(now - 60_000).toISOString();
const proposal = Object.freeze({ id: "proposal-synthetic", title: "Booth application", goal: "Request a booth",
  nextSteps: ["Mail forms"], subtasks: ["Collect signatures"], sessionId: "source-synthetic", seq: 12, engine: "llm" });
const card = Object.freeze({ id: "fixture-task", title: "Repair login", status: "done", projectId: "one",
  acceptedAt: stamp, completionBasis: "user", createdAt: stamp, updatedAt: stamp, scopeProposal: proposal });
const nodes = value => Array.isArray(value) ? value.flatMap(nodes) :
  value && typeof value === "object" ? [value, ...nodes(value.children)] : [];
const text = value => Array.isArray(value) ? value.map(text).join("") : value && typeof value === "object"
  ? text(value.children) : typeof value === "string" || typeof value === "number" ? String(value) : "";
const button = (tree, label) => nodes(tree).find(node => node.type === "button" && text(node) === label);
function fixture(lang = "zh", submit = () => {}) {
  const cells = [], messages = [], opened = [];
  let at = 0, reloads = 0;
  const React = {
    Component: class {},
    createElement(type, props, ...children) { return { type, props, children }; },
    useRef(current) { return cells[at++] ??= { current }; },
    useState(initial) {
      const ref = this.useRef(initial);
      return [ref.current, next => { ref.current = typeof next === "function" ? next(ref.current) : next; }];
    },
    useLayoutEffect(fn) { fn(); },
  };
  const api = app.runInNewContext({ React, submit, document: { documentElement: { lang } } });
  function render(task = card, disabled = false) {
    at = 0;
    return api.ScopeProposal({ task, disabled, beforeLeave: () => true, openSourceSession: id => opened.push(id),
      onChanged: async () => { reloads++; }, pushToast: message => messages.push(message) });
  }
  return { api, render, opened, messages, reloads: () => reloads };
}

test("the card and Today separate the old receipt from the unaccepted proposal", () => {
  const { api } = fixture();
  const signal = api.taskSignal(card, new Map(), now);
  assert.equal(api.manualCompletionInfo(card).label, "原范围已验收");
  assert.equal(api.isReviewCard(card), true);
  const today = api.todayCollection([card], new Map([[card.id, signal]]), now);
  assert.equal(today.groups[0].key, "review");
  const boardCard = api.TaskCard({ task: card, signal, taskActions: { handlers() {}, button() {} }, onAccept: assert.fail });
  const row = api.todayRow(card, "review", signal, today.today);
  for (const view of [boardCard, row]) {
    assert.match(text(view), /原范围已验收/);
    assert.match(text(view), /新范围待核对/);
    assert.doesNotMatch(text(view), /确认验收|重新验收/);
  }
  const resolved = { ...card, scopeProposal: undefined };
  assert.equal(api.taskSignal(resolved, new Map(), now), null);
  assert.equal(api.manualCompletionInfo(resolved).label, "已人工验收");
});

test("scope review filters active proposals independently of the leading signal and searches only visible suggestions", () => {
  const { api } = fixture();
  const other = { ...card, id: "ordinary", scopeProposal: null, needsAcceptanceReview: true };
  const archived = { ...card, id: "archived", archived: true };
  const pending = { ...card, pendingSessions: [{ label: "Respond first" }] };
  const signal = api.taskSignal(pending, new Map(), now);
  assert.equal(signal.rank, 0);
  assert.notEqual(api.projectTaskAction(pending, signal).section, "scope");
  assert.equal(api.projectTaskAction(card, api.taskSignal(card, new Map(), now)).section, "scope");
  for (const mode of ["list", "project", "hierarchy"]) {
    const rows = api.taskCollectionRows([pending, archived, other], mode, "scope", new Map(), now).rows;
    assert.deepEqual(Array.from(rows, row => row.id), [card.id]);
  }
  const match = api.createTaskSearch();
  assert.ok(match(card, ["application", "request", "mail", "signatures"]));
  assert.ok(!match(card, ["source-synthetic"]) && !match(card, ["proposal-synthetic"]));
  assert.ok(!match(archived, ["booth"]));
  assert.ok(!match({ ...card, scopeProposal: null }, ["booth"]));
});

test("the explicit next action skips replaced cards and proposals and stays inside the original filters", () => {
  const { api } = fixture();
  const rows = ["first", "second", "third"].map(id => ({ ...card, id, title: id }));
  const receipt = { queue: api.scopeQueueSnapshot(card, { key: "view", rows: [card, ...rows] }) };
  const current = [{ ...rows[0], createdAt: "new" }, { ...rows[1], scopeProposal: { id: "new" } }, rows[2]];
  const opened = [];
  const render = (key, tasks) => api.ScopeResult({ receipt, task: card, tasks, queue: { key, rows: tasks },
    onOpenTask: (id, section) => opened.push([id, section]) });
  assert.equal(render("other", current), null);
  assert.equal(render("view", current.slice(0, 2)), null);
  const next = button(render("view", current), "继续核对下一条");
  assert.deepEqual(opened, []);
  next.props.onClick();
  assert.deepEqual(opened, [["third", "scope"]]);
});

test("project review counts the original receipt and separately flags the proposal without sending any private text", () => {
  for (const lang of ["en", "zh"]) {
    const { api } = fixture(lang);
    const review = task => api.projectReviewSnapshot({ scope: "project:one", tasks: [task], now });
    const result = review(card);
    assert.deepEqual([result.done, result.accepted, result.acceptedWeek, result.review], [1, 1, 1, 1]);
    assert.match(result.input, lang === "en" ? /Original scope accepted/ : /原范围已验收/);
    assert.match(result.input, lang === "en" ? /New scope to review/ : /新范围待核对/);
    assert.doesNotMatch(result.input, /Repair login|Booth|booth|Mail|signatures|synthetic/);
    assert.notEqual(result.version, review({ ...card, scopeProposal: { ...proposal, id: "replacement" } }).version);
  }
});

for (const [action, label, confirm] of [
  ["create", "另建任务", "确认另建"], ["reopen", "重开原任务", "确认重开"], ["ignore", "忽略提案", "确认忽略"],
]) test(action + " requires explicit confirmation of the exact reviewed proposal and card", async () => {
  const calls = [];
  const f = fixture("zh", async (op, data) => {
    calls.push([op, { ...data }]);
    return { data: { task: { ...card, scopeProposal: undefined, status: action === "reopen" ? "in_progress" : "done" },
      ...(action === "create" && { created: { id: "new-card", createdAt: stamp, title: proposal.title, status: "backlog" } }) } };
  });
  const panel = f.render();
  for (const value of [proposal.title, proposal.goal, ...proposal.subtasks, ...proposal.nextSteps, "#12"]) {
    assert.ok(text(panel).includes(value), value);
  }
  button(panel, "打开来源会话").props.onClick();
  assert.deepEqual(f.opened, [proposal.sessionId]);
  button(panel, label).props.onClick();
  assert.deepEqual(calls, []);
  const commit = button(f.render(), confirm).props.onClick;
  await Promise.all([commit(), commit()]);
  assert.deepEqual(calls, [["task.resolveScope", { id: card.id, proposalId: proposal.id,
    expectedCreatedAt: stamp, expectedUpdatedAt: stamp, action }]]);
  assert.equal(f.reloads(), 1);
  assert.equal(f.messages.length, 1);
});

test("a replaced proposal, card, or revision invalidates confirmation even if an old handler fires", async () => {
  for (const change of [{ updatedAt: "changed" }, { createdAt: "recreated" },
    { scopeProposal: { ...proposal, id: "other" } }, { scopeProposal: { ...proposal, goal: "different" } }]) {
    let calls = 0;
    const f = fixture("zh", () => { calls++; });
    button(f.render(), "重开原任务").props.onClick();
    const confirm = button(f.render(), "确认重开");
    const stale = f.render({ ...card, ...change });
    assert.match(text(stale), /重新核对/);
    assert.ok(!button(stale, "确认重开") || button(stale, "确认重开").props.disabled);
    await confirm.props.onClick();
    assert.equal(calls, 0);
  }
});

test("a server conflict asks for fresh review and reloads without automatically repeating the command", async () => {
  let calls = 0;
  const f = fixture("zh", async () => { calls++; throw Object.assign(new Error("Conflict"), { status: 409 }); });
  button(f.render(), "忽略提案").props.onClick();
  await button(f.render(), "确认忽略").props.onClick();
  assert.equal(calls, 1);
  assert.equal(f.reloads(), 1);
  assert.match(f.messages[0], /重新核对/);
  assert.ok(!button(f.render(), "确认忽略"));
});
