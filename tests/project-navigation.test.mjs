import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

// Keep the shipped agenda, signals, paging and action handlers. No directory
// lookups, timers, stored settings or external services are needed.
const board = new vm.Script(assembleClient({ web: true }) +
  "\n;({ ProjectsView, ProjectOverview, projectSnapshot, taskSignal, taskCollectionRows })");
const today = "2026-03-16";
const project = (id, props = {}) => ({ id, name: id, ...props });
const card = (id, projectId, props = {}) => ({ id, projectId, title: id, status: "backlog", priority: "P2", ...props });
const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) :
  tree && typeof tree === "object" ? [tree, ...nodes(tree.children)] : [];
const text = tree => Array.isArray(tree) ? tree.map(text).join("") :
  tree && typeof tree === "object" ? text(tree.children) : String(tree ?? "");
const find = (tree, cls) => nodes(tree).find(node => node.props.className?.split(" ").includes(cls));
const headings = tree => nodes(tree).filter(node => node.type === "h4").map(text);
const filter = (tree, label) => nodes(find(tree, "sk-project-filters")).find(node => node.props["aria-label"] === label);
const click = node => node.props.onClick({ currentTarget: { closest() { return null; } } });

function fixture() {
  const cells = [], opened = [];
  let hook;
  const React = {
    Component: class {},
    createElement(type, props, ...children) { return { type, props: props || {}, children }; },
    useState(initial) {
      const key = hook++;
      if (!(key in cells)) cells[key] = typeof initial === "function" ? initial() : initial;
      return [cells[key], value => { cells[key] = typeof value === "function" ? value(cells[key]) : value; }];
    },
    useRef(value) { return cells[hook++] ??= { current: value }; },
    useLayoutEffect(run) { run(); },
    useEffect() {},
  };
  const api = board.runInNewContext({ React, document: { documentElement: { lang: "zh" } } });
  const signals = tasks => {
    const index = new Map(tasks.map(task => [task.id, task]));
    return new Map(tasks.map(task => [task.id, api.taskSignal(task, index, new Date(today + "T12:00:00").getTime())]));
  };
  const render = (projects, tasks, extra = {}) => {
    hook = 0;
    return api.ProjectsView({
      projects, tasks, today, workspaces: [], historicalIds: new Set(), signals: signals(tasks),
      onInspect: (task, section) => opened.push(["task", task.id, section]),
      onOpen: (id, mode) => opened.push(["project", id, mode]),
      onWorkspace: (id, mode) => opened.push(["workspace", id, mode]), ...extra,
    });
  };
  const overview = (task, extra = {}) => {
    const tasks = task ? [task] : [];
    return api.ProjectOverview({ tasks, today, total: 1, historicalOpen: 0, ...extra,
      summary: api.projectSnapshot(tasks, signals(tasks)), onOpen: (id, section) => opened.push(["task", id, section]) });
  };
  const priorityRows = tasks => api.taskCollectionRows(tasks, "list", "priority", signals(tasks), Date.parse(today)).rows;
  return { render, overview, opened, priorityRows };
}

test("Follow-up includes a due handoff once, keeps urgent replies first and omits future waits", () => {
  const { render, opened } = fixture();
  const projects = ["proof", "calls", "fair"].map(id => project(id));
  const tasks = [
    card("print", "proof", { status: "in_progress", subtasks: [{ text: "Other step" }], followUpDate: today }),
    card("tomorrow", "calls", { status: "in_progress", updatedAt: "2026-01-01" }),
    card("later", "calls", { status: "in_progress", followUpDate: "2026-03-17" }),
    card("urgent", "fair", { attention: "waiting_user" }),
    card("handoff", "fair"),
  ];
  const handoffDates = new Map([["print", today], ["tomorrow", "2026-03-17"], ["urgent", today], ["handoff", today]]);
  const view = () => render(projects, tasks, { projectChoices: { handoffDates } });
  click(filter(view(), "待跟进"));
  assert.equal(text(filter(view(), "待跟进")), "待跟进2");
  assert.deepEqual(headings(view()), ["fair", "proof"]);
  const [multi, one] = nodes(view()).filter(node => node.props.className === "sk-project-attention");
  assert.match(text(multi), /2 项待处理任务.*urgent/);
  assert.match(text(one), /核对交接回复.*print/);
  assert.doesNotMatch(text(one), /Other step/);
  click(multi);
  click(one);
  assert.deepEqual(opened, [["project", "fair", "attention"], ["task", "print", "handoff"]]);
  handoffDates.delete("print");
  view();
  click(one);
  assert.equal(opened.length, 2, "the old trigger is retired when the target changes");
});

test("project-wide deadlines still apply when a filter hides the open tasks, without exposing those tasks", () => {
  const { overview } = fixture();
  const extra = { project: project("scope", { dueDate: "2026-03-15" }), total: 4, totalOpen: 1 };
  const hidden = overview(null, extra);
  assert.match(text(hidden), /已逾期.*当前范围没有任务/);
  assert.equal(find(hidden, "sk-overview-next"), undefined);
  const done = card("done", "scope", { status: "done" });
  assert.match(text(overview(done, extra)), /已逾期.*当前范围没有待处理事项/);
  assert.doesNotMatch(text(overview(done, { ...extra, totalOpen: 0 })), /已逾期/);
  assert.match(text(overview(null, { project: extra.project, historicalOpen: 1 })), /已逾期.*暂无近期任务.*历史未完成/);
});

test("project filter counts span all pages, honor search and omit inactive scopes, old tasks and archives", () => {
  const { render } = fixture();
  const projects = Array.from({ length: 16 }, (_, i) => project("Group " + i));
  projects.push(project("Retired", { archived: true, dueDate: "2025-01-01" }));
  const tasks = projects.map((p, i) => card("t" + i, p.id, { status: "blocked", archived: i === 0 }));
  tasks.push(card("recent", "Group 1", { dueDate: "2026-03-17" }));
  const view = () => render(projects, tasks, { historicalIds: new Set(["t1"]),
    workspaces: [{ id: "disabled", title: "Not included", included: false }] });
  const initial = view();
  assert.equal(text(filter(initial, "有风险")), "有风险14");
  assert.equal(text(filter(initial, "待跟进")), "待跟进14");
  assert.equal(text(filter(initial, "即将到期")), "即将到期1");
  click(filter(initial, "有风险"));
  const risks = view();
  assert.equal(headings(risks).length, 12);
  assert.equal(text(filter(risks, "即将到期")), "即将到期1");
  nodes(risks).find(n => n.type === "input" && n.props.placeholder).props.onChange({ target: { value: "Group 1" } });
  const searched = view();
  assert.equal(text(filter(searched, "有风险")), "有风险6");
  assert.deepEqual(headings(searched), projects.slice(10, 16).map(p => p.name));
});

test("risk order is calendar-based, followed by blockers; the highlighted task is the one inspected", () => {
  const { render, opened } = fixture();
  const projects = [project("blocked"), project("mixed"), project("milestone", { dueDate: "2026-03-01" }), project("reply")];
  const tasks = [
    card("blocker", "blocked", { status: "blocked" }),
    card("issue", "mixed", { issues: [{ text: "Fix" }], priority: "P0" }),
    card("later", "mixed", { dueDate: "2026-03-12", pinned: true }),
    card("oldest", "mixed", { dueDate: "2026-03-09" }),
    card("question", "reply", { attention: "waiting_user" }),
  ];
  const view = () => render(projects, tasks);
  assert.deepEqual(headings(view()), projects.map(p => p.name));
  click(filter(view(), "有风险"));
  const risks = view();
  assert.deepEqual(headings(risks), ["milestone", "mixed", "blocked"]);
  const target = find(risks, "sk-project-attention");
  assert.match(text(target), /2026-03-09.*oldest/);
  click(target);
  assert.deepEqual(opened, [["task", "oldest", null]]);
  click(filter(risks, "待跟进"));
  assert.equal(headings(view())[0], "reply");
  click(filter(view(), "全部"));
  assert.deepEqual(headings(view()), projects.map(p => p.name));
  assert.deepEqual(opened, [["task", "oldest", null]]);
});

test("focused projects rank workspaces and named projects together, even when their ids match", () => {
  const { render, opened } = fixture();
  const projects = [project("same", { name: "Custom" })];
  const workspaces = [{ id: "same", title: "Workspace" }];
  const tasks = [card("blocked", "", { workspaceId: "same", status: "blocked" }),
    card("late", "same", { dueDate: "2026-03-14" })];
  const view = () => render(projects, tasks, { workspaces });
  assert.deepEqual(headings(view()), ["Workspace", "Custom"]);
  click(filter(view(), "有风险"));
  const risks = view();
  assert.deepEqual(headings(risks), ["Custom", "Workspace"]);
  for (const item of nodes(risks).filter(node => node.props.className?.includes("sk-project-card"))) {
    click(find(item, "sk-project-open"));
  }
  assert.deepEqual(opened, [["project", "same", "board"], ["workspace", "same", "board"]]);
});

test("a displayed project label is searchable and the matching project alone owns the preview", () => {
  const { render, opened } = fixture();
  const projects = ["a", "b"].map((id, i) => project(id, { name: "Twin", displayName: "Twin · #" + (i + 1) }));
  const view = () => render(projects, projects.map(p => card("task-" + p.id, p.id, { status: "blocked" })));
  nodes(view()).find(n => n.type === "input" && n.props.placeholder).props.onChange({ target: { value: "Twin · #2" } });
  const match = view();
  assert.deepEqual(headings(match), ["Twin · #2"]);
  assert.equal(text(filter(match, "有风险")), "有风险1");
  click(find(match, "sk-project-attention"));
  assert.deepEqual(opened, [["task", "task-b", null]]);
  const workspace = { id: "w", title: "Twin", displayTitle: "工作区：Twin" };
  const show = () => render(projects, [card("workspace-task", "", { workspaceId: "w", status: "blocked" })], { workspaces: [workspace] });
  nodes(show()).find(n => n.type === "input" && n.props.placeholder).props.onChange({ target: { value: workspace.displayTitle } });
  assert.deepEqual(headings(show()), [workspace.displayTitle]);
  click(find(show(), "sk-project-open"));
  assert.deepEqual(opened.at(-1), ["workspace", "w", "board"]);
});

test("a high-priority project leads to its pinned or P0/P1 tasks even without an attention signal", () => {
  const { render, opened } = fixture();
  const projects = [project("mixed"), project("empty")];
  const view = () => render(projects, [card("pinned", "mixed", { pinned: true }), card("urgent", "mixed", { priority: "P0" }),
    card("routine", "mixed"), card("retired", "empty", { priority: "P1", status: "done" })]);
  const initial = view();
  assert.equal(text(filter(initial, "高优先级")), "高优先级1");
  assert.match(text(find(initial, "sk-project-attention")), /pinned.*已置顶/);
  click(find(initial, "sk-project-attention"));
  click(filter(initial, "高优先级"));
  assert.deepEqual(headings(view()), ["mixed"]);
  click(find(view(), "sk-project-attention"));
  assert.deepEqual(opened, [["task", "pinned", null], ["project", "mixed", "priority"]]);
});

test("the focused lead, ordering, and count match the priority list without burying a reply or a due date", () => {
  const { render, opened, priorityRows } = fixture();
  const projects = ["dated", "empty", "mixed", "old", "retired"].map(id => project(id, { archived: id === "retired" }));
  const mixed = [
    card("pin", "mixed", { pinned: true }), card("plain", "mixed"), card("urgent", "mixed", { priority: "P0" }),
    card("reply", "mixed", { priority: "P1", attention: "waiting_user" }),
    card("done", "mixed", { priority: "P1", status: "done" }), card("archive", "mixed", { priority: "P0", archived: true }),
  ];
  assert.deepEqual(Array.from(priorityRows(mixed), task => task.id), ["reply", "pin", "urgent"]);
  const tasks = [...mixed, card("due", "dated", { dueDate: today, priority: "P0" }),
    card("old", "old", { priority: "P0" }), card("hidden", "retired", { priority: "P0" })];
  const view = () => render(projects, tasks, { historicalIds: new Set(["old"]) });
  click(filter(view(), "高优先级"));
  const focused = view();
  assert.deepEqual(headings(focused), ["mixed", "dated"]);
  assert.equal(text(filter(focused, "高优先级")), "高优先级2");
  const [queue, single] = nodes(focused).filter(node => node.props.className === "sk-project-attention");
  assert.match(text(queue), /3 项高优先级任务.*P1.*reply/);
  assert.match(text(single), /今天到期.*P0.*due/);
  click(queue);
  click(single);
  assert.deepEqual(opened, [["project", "mixed", "priority"], ["task", "due", null]]);
});

test("a blocked late task counts once and its preview reaches the issue instead of a priority backlog", () => {
  const { render, opened } = fixture();
  const projects = [project("release"), project("empty")];
  const tasks = [card("late", "release", { priority: "P0", dueDate: "2026-03-01", status: "blocked", issues: [{ text: "Fix" }] }),
    card("blocked", "release", { status: "blocked" }), card("pin", "release", { pinned: true })];
  click(filter(render(projects, tasks), "有风险"));
  const focused = render(projects, tasks);
  assert.match(text(find(focused, "sk-project-metrics")), /2 项有风险/);
  const lead = find(focused, "sk-project-attention");
  assert.match(text(lead), /查看问题.*2026-03-01.*late/);
  click(lead);
  assert.deepEqual(opened, [["task", "late", "issues"]]);
});

test("review and risk filters page through one project in place and follow the chosen card across a reorder", () => {
  const { render, opened } = fixture();
  const projects = [project("Guide"), project("Retired", { archived: true })];
  const tasks = [
    card("risk", "Guide", { status: "blocked", issues: [{ text: "Missing file" }] }),
    card("late", "Guide", { dueDate: "2026-03-12", status: "blocked" }),
    card("check", "Guide", { attention: "acceptance", subtasks: [{ text: "Proofread" }], pinned: true }),
    card("changed", "Guide", { status: "done", needsAcceptanceReview: true }),
    card("old", "Guide", { attention: "acceptance" }),
    card("hidden", "Guide", { attention: "acceptance", archived: true }),
    card("retired", "Retired", { attention: "acceptance" }),
  ];
  const view = () => render(projects, tasks, { historicalIds: new Set(["old"]) });
  const preview = () => find(view(), "sk-project-attention");
  const next = () => click(nodes(find(view(), "sk-project-card")).find(node => node.props["aria-label"]?.endsWith("下一页")));
  assert.equal(text(filter(view(), "待核对")), "待核对1");
  click(filter(view(), "有风险"));
  assert.match(text(preview()), /late/);
  next();
  click(preview());
  click(filter(view(), "待核对"));
  assert.deepEqual(headings(view()), ["Guide"]);
  const stale = preview();
  assert.match(text(stale), /查看剩余 1 项子任务.*check/);
  click(stale);
  next();
  const current = preview();
  click(stale);
  assert.match(text(current), /待重新验收.*changed/);
  tasks.push(card("urgent", "Guide", { attention: "review", pinned: true, priority: "P0" }));
  assert.match(text(preview()), /changed/);
  click(preview());
  assert.deepEqual(opened, [["task", "risk", "issues"], ["task", "check", "remaining"], ["task", "changed", "acceptance"]]);
});

test("a quiet project shows one current step without reusing an old session checklist", () => {
  const { render, opened } = fixture();
  const task = card("draft", "Guide", { status: "in_progress", subtasks: [{ text: "Verify address" }] });
  const preview = fields => find(render([project("Guide")], [{ ...task, ...fields }]), "sk-project-attention");
  const entry = preview();
  assert.match(text(entry), /draft.*Verify address/);
  click(entry);
  assert.deepEqual(opened, [["task", "draft", "remaining"]]);
  assert.equal(preview({ sessionContext: { pendingUserSeq: 3 } }), undefined);
  assert.equal(preview({ status: "backlog" }), undefined);
  assert.equal(preview({ runningSessions: 1 }), undefined);
});

test("both open-board triggers use history only for projects with no recent tasks", () => {
  for (const workspace of [false, true]) {
    const { render } = fixture();
    const previous = "Previous quarter";
    const closed = card("Closed account", workspace ? "" : previous, { status: "done", workspaceId: workspace ? previous : "" });
    const opened = [], open = (id, mode, activity = "recent") => opened.push([id, mode, activity]);
    const view = tasks => render(workspace ? [] : [project(previous)], tasks, {
      workspaces: workspace ? [{ id: previous, title: previous }] : [], historicalIds: new Set([closed.id]),
      onOpen: open, onWorkspace: open,
    });
    const history = view([closed]);
    click(find(history, "sk-project-open"));
    click(find(history, "sk-project-card"));
    click(nodes(history).find(node => node.type === "button" && text(node).includes("查看历史任务")));
    click(find(view([closed, { ...closed, id: "new" }]), "sk-project-open"));
    click(find(view([]), "sk-project-open"));
    assert.deepEqual(opened, [
      [previous, "board", "history"], [previous, "board", "history"], [previous, "list", "history"],
      [previous, "board", "recent"], [previous, "board", "recent"],
    ]);
  }
});

test("only an active named project can open the inbox and a refreshed menu honors lost access", () => {
  const { render } = fixture();
  const source = project("selected", { createdAt: "before" });
  const chosen = [], onInbox = project => chosen.push(project.id);
  const view = (project = source, grant = true) => render([project], [], {
    workspaces: [{ id: "another", title: "Workspace" }], onInbox: grant ? onInbox : null,
  });
  const open = (tree, index) => nodes(tree).filter(n => n.type?.name === "QuickMenuButton")[index].props.onOpen({ trigger: {} });
  const item = tree => nodes(tree).find(n => n.type?.name === "QuickMenu")?.props.items.find(action => action?.label === "从会话建卡");
  open(view(), 0);
  assert.equal(item(view()), undefined);
  open(view(), 1);
  item(view()).run();
  assert.deepEqual(chosen, ["selected"]);
  assert.equal(item(view(source, false)), undefined);
  assert.equal(item(view({ ...source, archived: true })), undefined);
  assert.equal(item(view({ ...source, createdAt: "replacement" })), undefined);
});

test("standalone project summaries and the destination list both cover historical work", () => {
  const { render, opened } = fixture();
  const old = card("old", "solo", { status: "blocked" });
  const view = standalone => render([project("solo")], [old], { historicalIds: new Set([old.id]), standalone });
  assert.match(text(view(false)), /暂无近期任务.*查看历史任务/);
  const all = view(true);
  assert.doesNotMatch(text(all), /历史任务|暂无近期/);
  click(find(all, "sk-project-attention"));
  assert.deepEqual(opened, [["task", "old", null]]);
});

test("single-task previews and the project board open the same actionable section without granting approvals", () => {
  for (const [fields, section] of [
    [{ attention: "acceptance", reportedFiles: ["proof.txt"] }, "delivery"],
    [{ attention: "acceptance", subtasks: [{ text: "Review", done: false }] }, "remaining"],
    [{ reportedFiles: ["proof.txt"], deliverySeries: [{ key: JSON.stringify(["reported", "proof.txt"]),
      versions: [{ id: "revision", decision: "revise", observed: "" }] }] }, "versions"],
    [{ issues: [{ text: "Fix" }] }, "issues"],
    [{ pendingSessions: [{ title: "Approval", label: "Waiting", canAct: true, canAnswer: () => true }] }, "reply"],
  ]) {
    const { render, overview, opened } = fixture();
    const task = card("selected", "scope", fields);
    const preview = find(render([project("scope")], [task]), "sk-project-attention");
    assert.equal(preview.props["aria-haspopup"], "dialog");
    click(preview);
    click(find(overview(task), "sk-overview-next"));
    assert.deepEqual(opened, [["task", "selected", section], ["task", "selected", section]]);
  }
});

test("the default preview opens one task, while explicit filters retain the workspace queue", () => {
  const { render, opened } = fixture();
  const workspaces = [{ id: "w", title: "Workspace" }];
  const tasks = [card("one", "", { workspaceId: "w", status: "blocked" }),
    card("two", "", { workspaceId: "w", attention: "review", dueDate: "2026-03-18" })];
  const view = () => render([project("project")], tasks, { workspaces });
  click(find(view(), "sk-project-attention"));
  click(filter(view(), "待跟进"));
  click(find(view(), "sk-project-attention"));
  click(filter(view(), "即将到期"));
  const preview = find(view(), "sk-project-upcoming");
  assert.match(text(preview), /2026-03-18.*two/);
  click(preview);
  assert.equal(filter(view(), "即将到期").props["aria-pressed"], true);
  click(find(view(), "sk-project-open"));
  assert.deepEqual(opened, [["task", "two", null], ["workspace", "w", "attention"], ["task", "two", null], ["workspace", "w", "board"]]);
});

test("a queued preview never follows a replaced, hidden, archived or retargeted task", () => {
  for (const patch of [{ createdAt: "replacement" }, { updatedAt: "changed" }, { archived: true },
    { projectId: "other" }, { issues: [{ text: "New issue" }] }]) {
    const { render, opened } = fixture();
    const before = card("same", "scope", { status: "blocked" });
    const view = task => render([project("scope")], [task]);
    const previous = find(view(before), "sk-project-attention");
    view({ ...before, ...patch });
    click(previous);
    assert.deepEqual(opened, []);
  }
});
