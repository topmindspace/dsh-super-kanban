import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

// Exercise the host-independent board code, including its real signal, date,
// filter and pagination helpers, without registering or polling a host.
const board = new vm.Script(assembleClient({ web: true }) + `
  ;useDialogFocus = useBodyScrollLock = () => {};
  ({ todayCollection, TodayView, taskSignal, boardTaskMatcher, createTaskSearch, dailyPlanDraft,
    CHAT_INPUT_LIMIT, currentVersionQueue, dailyRankChoices, TodayRankModal })`);
const midnight = new Date(2026, 11, 24).getTime();
const card = (id, props = {}) => ({ id, title: id, status: "backlog", priority: "P2", ...props });
const rowIds = collection => Array.from(collection.rows, task => task.id);
const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === "object" ? [tree, ...nodes(tree.children)] : [];
const text = tree => Array.isArray(tree) ? tree.map(text).join("") : tree && typeof tree === "object" ? text(tree.children) : String(tree ?? "");
const button = (tree, label) => nodes(tree).find(n => n.type === "button" && (n.props["aria-label"] || text(n)) === label);
const rows = tree => nodes(tree).filter(n => n.props["data-task-id"]);
const pick = (tree, title) => nodes(tree).find(n => n.props.className === "sk-today-pick" && n.props["aria-label"].endsWith(" " + title));
const suggestions = tree => nodes(tree).filter(n => n.props.className === "sk-suggest-open");

function localStore() {
  const values = new Map();
  return { values, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key) };
}

function fixture(fetch, localStorage = localStore()) {
  const pages = new Map(), effects = new Map();
  let groupKey, rootHook, clock;
  const React = {
    Component: class {},
    createElement(type, props, ...children) {
      if (type?.name === "ProjectModelNotice") return type(props);
      if (type?.name === "TodayGroup") {
        groupKey = props.group.key;
        const group = type(props);
        groupKey = undefined;
        return group;
      }
      return { type, props: props || {}, children };
    },
    useMemo(create, deps) {
      const key = rootHook++, last = pages.get(key);
      if (last && deps.every((value, i) => Object.is(value, last.deps[i]))) return last.value;
      const value = create();
      pages.set(key, { value, deps });
      return value;
    },
    useSyncExternalStore(_subscribe, get) { return get(); },
    useState(initial) {
      const key = groupKey ?? rootHook++;
      if (!pages.has(key)) pages.set(key, initial);
      return [pages.get(key), value => pages.set(key, typeof value === "function" ? value(pages.get(key)) : value)];
    },
    useRef(value) {
      const [ref, save] = React.useState(null);
      if (ref) return ref;
      const cell = { current: value };
      save(cell);
      return cell;
    },
    useLayoutEffect(run, deps) {
      const key = rootHook++, last = effects.get(key);
      if (last && deps.every((value, i) => Object.is(value, last.deps[i]))) return;
      last?.cleanup?.();
      effects.set(key, { deps, cleanup: run() });
    },
    useEffect(run) { run(); },
  };
  const api = board.runInNewContext({ React, fetch, URL, TextDecoder, AbortController, setTimeout, clearTimeout, localStorage,
    document: { baseURI: "https://board.invalid/", documentElement: { lang: "zh" } },
    Date: class extends Date { static now() { return clock; } } });
  const render = (tasks, props = {}, now = midnight - 1) => {
    rootHook = 0; clock = now;
    const index = new Map(tasks.map(task => [task.id, task]));
    const signals = new Map(tasks.map(task => [task.id, api.taskSignal(task, index, now)]));
    const filters = { query: "", tools: [], ...props.scopeContext };
    const visible = tasks.filter(api.boardTaskMatcher(filters, "", false, null, api.createTaskSearch()));
    const collection = api.todayCollection(visible, signals, now, signals, props.handoffDates);
    return { collection, tree: api.TodayView({ collection, signals, boardId: "fixture", taskIndex: index, ...props }),
      draft: (snapshot = collection) => api.dailyPlanDraft(snapshot, signals), inputLimit: api.CHAT_INPUT_LIMIT };
  };
  // Mount the dialog in a separate fixture so a background board refresh
  // can invalidate it while the host is still processing a previous request.
  render.rank = props => {
    rootHook = 0; clock = midnight - 1;
    return api.TodayRankModal({ active: true, onClose() {}, ...props });
  };
  render.tick = now => { clock = now; };
  render.unmount = () => { for (const effect of effects.values()) effect.cleanup?.(); };
  return render;
}

test("a local handoff shares the Today row with deadlines and regular reminders without changing drafts", () => {
  const view = fixture();
  const tasks = [card("proof", { dueDate: "2026-12-29" }), card("venue", { followUpDate: "2026-12-23" }),
    card("print", { dueDate: "2026-12-23" }), card("closed", { status: "done" }), card("later", { dueDate: "2026-12-29" })];
  const dates = new Map(tasks.map(task => [task.id, task.id === "later" ? "2026-12-25" : "2026-12-22"]));
  const opened = [];
  const result = view(tasks, { handoffDates: dates, onOpen: (...args) => opened.push(args) });
  assert.deepEqual(rowIds(result.collection).sort(), ["print", "proof", "venue"]);
  assert.equal(rows(result.tree).filter(row => row.props["data-handoff-due"] !== undefined).length, 3);
  const proof = rows(result.tree).find(row => row.props["data-task-id"] === "proof");
  proof.props.onClick();
  assert.deepEqual(opened, [["proof", "handoff"]]);
  assert.doesNotMatch(result.draft().input, /交接跟进|2026-12-22/);
  assert.equal(result.collection.groups[0].key, "today");
  assert.deepEqual(rowIds(view(tasks).collection), ["print", "venue"]);
});

test("today puts each task in its first actionable group and keeps the drawer in that order", () => {
  const due = card("due", { dueDate: "2026-12-23", attention: "acceptance", subtasks: [{ text: "验证", done: false }] });
  const tasks = [
    card("later", { dueDate: "2026-12-29" }), card("p1", { dueDate: "2026-12-29", priority: "P1" }),
    card("pinned", { dueDate: "2026-12-28", pinned: true }), card("p0", { priority: "P0" }), card("next"),
    card("doing", { status: "in_progress", progress: 43, lockedFields: ["status", "progress"], runningSessions: 1 }),
    card("blocked", { status: "blocked" }), card("verify", { status: "in_progress", sessionContext: { verificationPending: true } }),
    card("review", { status: "done", needsAcceptanceReview: true, dueDate: "2026-12-01" }),
    card("question", { status: "blocked", pendingSessions: [{ label: "待回答", title: "继续吗" }] }),
    card("done", { status: "done", dueDate: "2026-12-01" }), card("archived", { archived: true }),
    card("late", { dueDate: "2026-12-22", status: "blocked" }), due, due, card("old", { dueDate: "2026-12-21" }),
  ];
  const before = structuredClone(tasks);
  const { tree, collection } = fixture()(tasks);
  assert.deepEqual(tasks, before);
  assert.deepEqual(Array.from(collection.groups, group => group.key), ["reply", "unblock", "review", "overdue", "doing", "next", "undated"]);
  assert.deepEqual(rowIds(collection), ["question", "late", "blocked", "due", "verify", "review", "old", "doing", "pinned", "p0", "p1", "next"]);
  assert.deepEqual(rows(tree).map(node => node.props["data-task-id"]), rowIds(collection));
  assert.equal(collection.deferred, 1);
  assert.equal(collection.counts.overdue, 2);
  assert.equal(collection.counts.today, 1);
  const label = id => text(rows(tree).find(n => n.props["data-task-id"] === id));
  assert.match(label("due"), /待验收 · 剩 1 项子任务/);
  assert.match(label("question"), /待回答 · 继续吗/);
  assert.match(label("verify"), /待验证/);
  assert.match(label("review"), /待重新验收/);
  assert.match(label("doing"), /状态已固定.*手动 43%.*会话运行中/);
});

test("today rows lead to the indicated check without following hidden references or stale checklists", () => {
  const tasks = [
    card("problem", { issues: [{ text: "Venue closed" }] }),
    card("changed", { status: "done", needsAcceptanceReview: true }),
    card("proof", { attention: "acceptance", reportedFiles: ["sample.pdf"] }),
    card("steps", { status: "in_progress", subtasks: [{ text: "Compare copies" }] }),
    card("running", { status: "in_progress", runningSessions: 1, subtasks: [{ text: "Old step" }] }),
    card("verify", { attention: "review", subtasks: [{ text: "Check date" }] }),
  ];
  const opened = [];
  const render = fixture();
  const visit = (tasks, scopeContext) => {
    const { tree } = render(tasks, { scopeContext, onOpen: (id, section) => opened.push([id, section || null]) });
    for (const task of tasks) rows(tree).find(row => row.props["data-task-id"] === task.id).props.onClick();
  };
  visit(tasks);
  visit([{ ...tasks[2], externalRefs: [{ tool: "codex" }] }], { tools: ["codex"] });
  assert.deepEqual(opened, [["problem", "issues"], ["changed", "acceptance"], ["proof", "delivery"],
    ["steps", "remaining"], ["running", null], ["verify", "remaining"], ["proof", null]]);
});

test("today separates versions from task planning and retires only the superseded reminder", () => {
  const render = fixture();
  const reference = "report.pdf";
  const revised = { id: "v1", observed: "", decision: "revise", reviewNote: "Adjust the title" };
  const task = card("Report", { status: "done", completionBasis: "user", acceptedAt: "2026-12-22T00:00:00.000Z",
    reportedFiles: [reference], deliverySeries: [{ key: JSON.stringify(["reported", reference]), name: reference, versions: [revised] }] });
  let opened;
  const props = { onVersion: (task, v) => { opened = [task.id, v.versionId]; }, onPlan: () => {} };
  const result = render([task, task], props);
  assert.deepEqual(rowIds(result.collection), []);
  assert.equal(result.collection.versions.length, 1);
  assert.match(text(result.tree), /任务已处理完，还有 1 个版本需修改.*report.pdf 第 1 版需修改/);
  assert.doesNotMatch(text(result.tree), /今天没有要跟进的任务|起草今日计划/);
  nodes(result.tree).find(n => n.type === "button" && text(n).includes("查看修改意见")).props.onClick();
  assert.deepEqual(opened, ["Report", "v1"]);
  assert.doesNotMatch(text(render([{ ...task, archived: true }], props).tree), /report.pdf/);
  assert.doesNotMatch(text(render([task, card("future", { dueDate:"2026-12-29" })], props).tree), /任务已处理完/);
  const next = { id: "v2", observed: "" };
  task.deliverySeries[0].versions.push(next);
  assert.match(text(render([task], props).tree), /还有 1 个版本待核对.*第 2 版待核对/);
  next.decision = "accepted";
  assert.match(text(render([task], props).tree), /今天没有要跟进的任务/);
  assert.equal(revised.reviewNote, "Adjust the title");
});

test("the version queue honors tool filters and never silently substitutes new tasks or revisions", () => {
  const api = board.runInNewContext({ React: { Component: class {}, createElement() {} } });
  const task = card("a", { createdAt: "initial", reportedFiles: ["proof.pdf"],
    artifacts: [{ path: "proof.pdf", sessionId: "s", kind: "deliverable", time: 1 }],
    deliverySeries: [
      { key: JSON.stringify(["reported", "proof.pdf"]), versions: [{ id: "ref", observed: "" }] },
      { key: JSON.stringify(["host", ["s", "proof.pdf"]]), versions: [{ id: "host", observed: '["s",0,1]' }] },
    ] });
  assert.ok(api.createTaskSearch()({ ...task, artifacts: [] }, ["proof.pdf"]));
  const targets = task.deliverySeries.map(row => ({ task, key: row.key, id: row.versions[0].id }));
  const queue = (task, tools) => api.currentVersionQueue(targets, [task],
    new Map([[task.id, api.taskSignal(task, new Map(), midnight)]]), tools);
  const ids = rows => Array.from(rows, row => row.version.versionId);
  assert.deepEqual(ids(queue(task, ["dsh"]).visible), ["host"]);
  assert.deepEqual(ids(queue(task, ["dsh"]).hidden), ["ref"]);
  assert.deepEqual(ids(queue(task, []).visible), ["ref", "host"]);
  assert.deepEqual(ids(queue({ ...task, createdAt: "replacement" }, []).visible), []);
  assert.deepEqual(ids(queue({ ...task, archived: true }, []).visible), []);
  task.deliverySeries[0].versions.push({ id: "v2", observed: "" });
  assert.deepEqual(ids(queue(task, []).visible), ["host"]);
});

test("today moves the deadline boundary at local midnight without altering due dates", () => {
  const render = fixture();
  const tasks = [card("a", { dueDate: "2026-12-23" }), card("b", { dueDate: "2026-12-24" })];
  const before = render(tasks);
  const after = render(tasks, {}, midnight);
  assert.deepEqual(rowIds(before.collection), ["a"]);
  assert.deepEqual(rowIds(after.collection), ["a", "b"]);
  assert.equal(after.collection.counts.overdue, 1);
  assert.equal(nodes(after.tree).find(n => n.type === "time").props.dateTime, "2026-12-24");
  assert.equal(tasks[0].dueDate, "2026-12-23");
});

test("today respects project and hidden tag scope, including dependency captions", () => {
  const tasks = [
    card("mine", { projectId: "p", projectName: "当前项目", workspaceTitle: "工作区", relations: [{ type: "depends_on", taskId: "hidden" }] }),
    card("hidden", { projectId: "p", tags: ["archive"] }), card("other", { projectId: "q" }),
  ];
  const scopeContext = { project: "p", hiddenTags: ["archive"] };
  const render = fixture();
  const { collection, tree } = render(tasks, { scopeContext });
  assert.deepEqual(rowIds(collection), ["mine"]);
  assert.match(text(tree), /等待依赖.*工作区/);
  assert.doesNotMatch(text(tree), /hidden|当前项目|other/);
  assert.deepEqual(rowIds(render(tasks, { scopeContext: { ...scopeContext, onlyHidden: true } }).collection), ["hidden"]);
});

test("daily plan snapshots only a bounded set of visible titles and labels, without private signal details", () => {
  const tasks = [
    card("private-id", { title: '核对 "交付"\n- 标题仍是数据', priority: "P1", pinned: true, dueDate: "2026-12-23",
      notes: "private-note", projectName: "项目", nextSteps: ["private-next"], relations: [{ type: "depends_on", taskId: "hidden" }] }),
    card("hidden", { title: "private-hidden", tags: ["hidden"] }),
    card("approval", { pendingSessions: [{ label: "待回答", title: "private-session" }] }),
    card("conflict", { writeOverlap: { path: "private-path" } }),
    card("blocked", { issues: [{ text: "private-issue" }] }),
    card("private-future", { dueDate: "2026-12-26" }),
    ...Array.from({ length: 13 }, (_, i) => card("next-" + i, { title: "🧭".repeat(120) + "private-truncated" })),
  ];
  const { draft, inputLimit } = fixture()(tasks, { scopeContext: { hiddenTags: ["hidden"] } });
  const { count, total, input } = draft();
  assert.equal(total, 17);
  assert.equal(count, 12);
  assert.equal(input.split("\n").length, count + 1);
  assert.ok(input.length <= inputLimit);
  assert.ok(input.includes(JSON.stringify('核对 "交付" - 标题仍是数据')));
  assert.match(input, /高.*2026-12-23.*等待依赖.*项目/);
  assert.doesNotMatch(input, / · P[0-3] · /);
  assert.match(input, /待回答/);
  assert.doesNotMatch(input, /private-/);
});

test("today offers planning only with rows, and preserves capture, filter recovery and board actions", () => {
  const calls = [];
  const props = { onPlan: () => calls.push("plan"), onNew: () => calls.push("new"), onBoard: () => calls.push("board") };
  const render = fixture();
  const welcome = render([], props).tree;
  assert.match(text(welcome), /只需写个标题/);
  assert.equal(button(welcome, "起草今日计划"), undefined);
  button(welcome, "新建任务").props.onClick();
  button(welcome, "查看看板").props.onClick();
  const filtered = render([], { emptyText: "没有匹配的任务", emptyAction: { label: "清空筛选", run: () => calls.push("clear") } }).tree;
  assert.match(text(filtered), /没有匹配的任务/);
  assert.equal(button(filtered, "新建任务"), undefined);
  button(filtered, "清空筛选").props.onClick();
  const later = render([card("later", { dueDate: "2026-12-31" })], props).tree;
  assert.match(text(later), /未来待办/);
  assert.equal(button(later, "起草今日计划"), undefined);
  assert.equal(button(render([card("task")]).tree, "起草今日计划"), undefined);
  button(render([card("task")], props).tree, "起草今日计划").props.onClick();
  assert.deepEqual(calls, ["new", "board", "clear", "plan"]);
});

test("an empty project filter keeps the schedule accessible without adding a brief to first use", () => {
  const render = fixture(), draft = { current: { time: "08:30" } };
  const props = { capture: "capture", briefTasks: [], scheduleDraft: draft };
  const brief = tree => nodes(tree).find(node => node.type?.name === "DailyBrief");
  assert.equal(brief(render([], props).tree), undefined);
  const filtered = render([card("private", { projectId: "A" })], { ...props, scopeContext: { project: "B" } });
  const panel = brief(filtered.tree);
  assert.equal(panel.props.scheduleDraft, draft);
  assert.deepEqual(panel.props.tasks, []);
  assert.doesNotMatch(text(filtered.tree), /private/);
});

test("each group pages independently while the drawer sees all matches, even after a list shrinks", () => {
  const render = fixture();
  const tasks = Array.from({ length: 1001 }, (_, i) => card(String(i), { status: i < 6 ? "in_progress" : "backlog" }));
  let opened;
  const first = render(tasks);
  assert.equal(first.collection.rows.length, tasks.length);
  assert.equal(rows(first.tree).length, 8);
  button(first.tree, "显示更多（还有 992 项）").props.onClick();
  button(first.tree, "进行中下一页").props.onClick();
  const second = render(tasks, { onOpen: id => { opened = id; } });
  assert.deepEqual(rows(second.tree).map(n => n.props["data-task-id"]), ["5", "6", "7", "8", "9", "10"]);
  rows(second.tree)[0].props.onClick();
  assert.equal(opened, "5");
  assert.equal(rows(render(tasks.slice(0, 1)).tree)[0].props["data-task-id"], "0");
  assert.equal(rows(render(tasks).tree)[0].props["data-task-id"], "0");
});

test("today keeps its optional inbox accessible even without tasks or a count", () => {
  const render = fixture();
  let calls = 0;
  const onInbox = () => { calls++; };
  assert.equal(button(render([]).tree, "会话收件箱"), undefined);
  const empty = button(render([], { onInbox }).tree, "会话收件箱");
  assert.equal(text(empty), "会话收件箱");
  const full = button(render([], { onInbox, inboxCount: 138, standalone: true }).tree, "会话收件箱");
  assert.equal(text(full), "会话收件箱138");
  assert.equal(full.props["aria-description"], "138");
  full.props.onClick();
  assert.equal(calls, 1);
});

test("today previews independent queues and plans from the expanded scope without changing the drawer", () => {
  const render = fixture();
  const tasks = [
    ...Array.from({ length: 5 }, (_, i) => card("verify" + i, { attention: "review" })),
    ...Array.from({ length: 6 }, (_, i) => card("ordinary" + i)),
    card("pinned", { pinned: true }), card("important", { priority: "P1" }),
  ];
  const snapshot = structuredClone(tasks);
  let plan;
  const props = { onPlan: value => { plan = value; } };
  const preview = render(tasks, props);
  assert.equal(preview.collection.rows.length, tasks.length);
  button(preview.tree, "起草今日计划").props.onClick();
  assert.deepEqual(rowIds(plan), ["verify0", "verify1", "verify2", "pinned", "important", "ordinary0", "ordinary1", "ordinary2"]);
  const toggle = button(preview.tree, "显示更多（还有 2 项）");
  assert.equal(toggle.props["aria-expanded"], false);
  toggle.props.onClick();
  const expanded = render(tasks, props);
  button(expanded.tree, "起草今日计划").props.onClick();
  assert.deepEqual(rowIds(plan), rowIds(expanded.collection).slice(0, 10));
  assert.deepEqual(rowIds(expanded.collection), rowIds(preview.collection));
  const close = button(expanded.tree, "收起");
  assert.equal(close.props["aria-expanded"], true);
  close.props.onClick();
  assert.equal(rows(render(tasks).tree).length, 8);
  const search = render(tasks, { scopeContext: { query: "ordinary" } });
  assert.equal(rows(search.tree).length, 5);
  assert.equal(button(search.tree, "显示更多（还有 3 项）"), undefined);
  assert.deepEqual(tasks, snapshot);
});

test("explicit priorities beat a stale deadline and stay visible in a busy review queue", () => {
  const tasks = [
    card("stale", { dueDate: "2026-10-01" }), card("urgent", { dueDate: "2026-12-22", priority: "P0" }),
    card("pinned", { dueDate: "2026-12-21", pinned: true }),
    ...Array.from({ length: 6 }, (_, i) => card("review" + i, {
      priority: i < 4 ? "P1" : "P3", status: "in_progress", sessionContext: { verificationPending: true },
    })),
  ];
  const { tree } = fixture()(tasks);
  assert.deepEqual(rows(tree).map(n => n.props["data-task-id"]), ["review0", "review1", "review2", "review3", "pinned", "urgent", "stale"]);
  assert.doesNotMatch(text(tree), /补齐验证并核对结果/);
  assert.match(text(tree), /待验证/);
});

test("pick up to three across groups, draft in pick order, and explicitly restore the unfiltered plan", () => {
  const tasks = [
    card("late", { dueDate: "2026-12-20" }), card("today", { dueDate: "2026-12-23" }),
    card("doing", { status: "in_progress", notes: "private" }), card("other"),
  ];
  const original = structuredClone(tasks), render = fixture();
  const snapshots = [];
  const view = () => render(tasks, { onPlan: value => snapshots.push(value) });
  const initial = view().tree;
  const oldPlan = button(initial, "起草今日计划").props.onClick;
  for (const id of ["doing", "late", "today", "other"]) pick(view().tree, id).props.onClick();
  const focused = view();
  assert.equal(pick(focused.tree, "other").props.disabled, true);
  assert.equal(pick(focused.tree, "doing"), undefined);
  assert.deepEqual(rows(focused.tree).map(n => n.props["data-task-id"]), ["doing", "late", "today", "other"]);
  assert.match(text(focused.tree), /今日重点 3\/3/);
  oldPlan();
  assert.equal(snapshots.length, 0, "a prior full-scope handler cannot widen this selection");
  button(focused.tree, "为 3 项起草").props.onClick();
  assert.deepEqual(rowIds(snapshots[0]), ["doing", "late", "today"]);
  const draft = focused.draft(snapshots[0]);
  assert.equal(draft.count, 3);
  assert.equal(draft.total, 3);
  assert.equal(draft.focused, true);
  assert.match(draft.input, /只安排这些任务/);
  assert.doesNotMatch(draft.input, /private|other/);
  button(focused.tree, "取消今日重点 late").props.onClick();
  const after = view();
  assert.equal(pick(after.tree, "other").props.disabled, false);
  button(after.tree, "清空重点").props.onClick();
  button(view().tree, "起草今日计划").props.onClick();
  assert.deepEqual(rowIds(snapshots[1]), ["late", "today", "doing", "other"]);
  assert.deepEqual(tasks, original);
});

test("clearing search keeps matching focus beyond the three-row preview, including a changed list order", () => {
  const tasks = Array.from({ length: 7 }, (_, i) => card("task" + i));
  const render = fixture(), calls = [];
  const view = (query, cards = tasks) => render(cards, {
    pageKey: query, scopeContext: { query }, onPlan: value => calls.push(rowIds(value)),
  }).tree;
  pick(view("task6"), "task6").props.onClick();
  const widened = view("");
  assert.match(text(widened), /今日重点 1\/3/);
  button(widened, "为 1 项起草").props.onClick();
  button(view("", [card("another", { pinned: true }), ...tasks]), "为 1 项起草").props.onClick();
  assert.deepEqual(calls, [["task6"], ["task6"]]);
  const narrowed = view("task1");
  assert.match(text(narrowed), /当前列表外有 1 项重点/);
  assert.doesNotMatch(text(narrowed), /task6/);
  assert.equal(button(narrowed, "起草重点计划").props.disabled, true);
  assert.ok(button(view(""), "为 1 项起草"));
});

test("ordered focus survives reopening and is isolated by host and board, without storing any task text", () => {
  const storage = localStore(), calls = [];
  const tasks = ["first", "other", "last"].map((id, i) => card(id, {
    createdAt: "stamp" + i, title: "Private " + id, projectId: i === 1 ? "q" : "p", notes: "Hidden note",
    projectName: "Confidential", dueDate: "2026-12-23", primarySessionId: "private session",
  }));
  const before = structuredClone(tasks);
  let render = fixture(undefined, storage);
  const view = (extra = {}) => render(tasks, { onPlan: draft => calls.push(rowIds(draft)), ...extra }).tree;
  const titles = tree => nodes(tree).filter(n => n.props.className === "sk-today-chip").map(n => n.props.title);
  for (const task of tasks) pick(view(), task.title).props.onClick();
  const filtered = () => view({ scopeContext: { project: "p" } });
  const up = button(filtered(), "上移一位 · Private last");
  up.props.onClick({ currentTarget: {} });
  assert.deepEqual(titles(filtered()), ["Private last", "Private first"]);
  assert.doesNotMatch(text(filtered()), /Private other/);
  button(filtered(), "为 2 项起草").props.onClick();
  assert.deepEqual(calls, [["last", "first"]]);
  assert.equal(storage.values.size, 1);
  const [[key, raw]] = storage.values;
  assert.doesNotMatch(key + raw, /Private|Confidential|Hidden|session|2026-12-24/i);
  assert.deepEqual(JSON.parse(raw), { day: "2026-12-23", removed: 0, picks: [2, 1, 0].map(i =>
    ({ id: tasks[i].id, createdAt: tasks[i].createdAt })) });
  render.unmount();
  render = fixture(undefined, storage);
  const expected = ["Private last", "Private other", "Private first"];
  assert.deepEqual(titles(view()), expected);
  assert.deepEqual(titles(view({ boardId: "another" })), []);
  pick(view({ boardId: "another" }), tasks[0].title).props.onClick();
  assert.deepEqual(titles(view({ standalone: true })), []);
  assert.deepEqual(titles(view()), expected);
  button(view(), "清空重点").props.onClick();
  assert.equal(storage.values.has(key), false);
  assert.deepEqual(titles(view({ boardId: "another" })), ["Private first"]);
  assert.deepEqual(tasks, before);
});

test("after midnight only visible, unfinished picks from yesterday can be carried forward by hand", () => {
  const storage = localStore(), calls = [];
  const tasks = ["due", "completed", "hidden", "ordinary"].map(id => card(id, {
    createdAt: "initial", dueDate: "2026-12-23", tags: [id],
  }));
  let render = fixture(undefined, storage);
  const view = (now = midnight - 1, scopeContext = {}) => render(tasks, {
    scopeContext, onPlan: draft => calls.push(rowIds(draft)),
  }, now).tree;
  for (const task of tasks.slice(0, 3)) pick(view(), task.title).props.onClick();
  const yesterday = [...storage.values.values()][0];
  tasks[1].status = "done";
  const snapshot = structuredClone(tasks);
  render.unmount();
  render = fixture(undefined, storage);
  const next = view(midnight, { hiddenTags: ["hidden"] });
  assert.match(text(next), /昨天还有 1 项重点未完成/);
  assert.doesNotMatch(text(next), /hidden|completed|今日重点 1\/3/);
  assert.equal([...storage.values.values()][0], yesterday);
  assert.match(text(view(new Date(2026, 11, 25).getTime())), /2026-12-23 还有 2 项重点未完成/);
  assert.equal(button(view(new Date(2026, 11, 31).getTime()), "加入今天，保留原到期日"), undefined);
  const early = view(midnight);
  assert.match(text(early), /昨天还有 2 项重点未完成/);
  button(early, "加入今天，保留原到期日").props.onClick();
  assert.deepEqual(calls, []);
  button(view(midnight), "为 2 项起草").props.onClick();
  assert.deepEqual(calls, [["due", "hidden"]]);
  assert.equal(JSON.parse([...storage.values.values()][0]).day, "2026-12-24");
  assert.deepEqual(tasks, snapshot);
  button(view(new Date(2026, 11, 25).getTime()), "跳过").props.onClick();
  assert.equal(storage.values.size, 0);
});

test("skipping yesterday's visible focus preserves other projects in order under the original day", () => {
  const storage = localStore(), tasks = ["B1", "A", "B2"].map(id => card(id, { projectId: id[0], createdAt: "original" }));
  let render = fixture(undefined, storage);
  const view = (project, now = midnight) => render(tasks, { scopeContext: { project }, onPlan() {} }, now).tree;
  for (const task of tasks) pick(view("", midnight - 1), task.title).props.onClick();
  const a = view("A");
  assert.match(text(a), /昨天还有 1 项重点未完成/);
  assert.doesNotMatch(text(a), /B1|B2/);
  button(a, "跳过").props.onClick();
  const saved = JSON.parse([...storage.values.values()][0]);
  assert.equal(saved.day, "2026-12-23");
  assert.deepEqual(saved.picks.map(pick => pick.id), ["B1", "B2"]);
  render.unmount();
  render = fixture(undefined, storage);
  assert.equal(button(view("A"), "加入今天，保留原到期日"), undefined);
  assert.match(text(view("B")), /昨天还有 2 项重点未完成/);
  const monday = view("B", new Date(2026, 11, 28).getTime());
  assert.match(text(monday), /2026-12-23 还有 2 项重点未完成/);
  button(monday, "跳过").props.onClick();
  assert.equal(storage.values.size, 0);
});

test("carrying just one project's focus explains the scope before replacing yesterday's picks", () => {
  const tasks = ["A", "B"].map(id => card(id, { projectId: id, title: "Project " + id }));
  const render = fixture(), plans = [];
  const view = (project, now = midnight) => render(tasks, {
    onPlan: snapshot => plans.push(rowIds(snapshot)), scopeContext: { project },
  }, now).tree;
  for (const task of tasks) pick(view("", midnight - 1), task.title).props.onClick();
  assert.doesNotMatch(text(view("")), /需重新选择/);
  const a = view("A");
  assert.match(text(a), /只加入当前列表的重点.*列表外的 1 项需重新选择/);
  assert.doesNotMatch(text(a), /Project B/);
  button(a, "加入今天，保留原到期日").props.onClick();
  button(view(""), "为 1 项起草").props.onClick();
  assert.deepEqual(plans, [["A"]]);
});

test("failed saves and clears keep the latest choices on this surface and explain the risk on refresh", () => {
  const storage = localStore(), focusCache = { current: null };
  const tasks = [card("A"), card("B")];
  let render = fixture(undefined, storage);
  const view = () => render(tasks, { focusCache, onPlan() {} }).tree;
  pick(view(), "A").props.onClick();
  const original = [...storage.values.values()][0];
  const { setItem, removeItem } = storage;
  storage.setItem = storage.removeItem = () => { throw new Error("quota"); };
  pick(view(), "B").props.onClick();
  assert.match(text(view()), /未能保存到本机.*今日重点 2\/3/);
  render.unmount();
  render = fixture(undefined, storage);
  assert.ok(button(view(), "为 2 项起草"));
  button(view(), "清空重点").props.onClick();
  assert.match(text(view()), /未能保存到本机/);
  assert.ok(button(view(), "起草今日计划"));
  assert.equal([...storage.values.values()][0], original);
  Object.assign(storage, { setItem, removeItem });
  pick(view(), "B").props.onClick();
  assert.doesNotMatch(text(view()), /未能保存到本机/);
  button(view(), "清空重点").props.onClick();
  assert.equal(storage.values.size, 0);
});

test("corrupt focus and storage access errors cannot silently expand a draft", () => {
  const storage = localStore(), tasks = [card("A"), card("B")], calls = [];
  const view = () => fixture(undefined, storage)(tasks, { onPlan: row => calls.push(row) }).tree;
  pick(view(), "A").props.onClick();
  const [key] = storage.values.keys();
  for (const raw of ["{", "null", JSON.stringify({ day: "2026-12-23", picks: [
    { id: "A", createdAt: null }, { id: "A", createdAt: null },
  ] }), "blocked"]) {
    if (raw === "blocked") storage.getItem = () => { throw new Error("private"); };
    else storage.setItem(key, raw);
    const tree = view();
    assert.match(text(tree), /无法读取已保存的重点/);
    const plan = button(tree, "起草重点计划");
    assert.equal(plan.props.disabled, true);
    plan.props.onClick();
    assert.deepEqual(calls, []);
    button(tree, "改用当前列表").props.onClick();
    assert.equal(storage.values.has(key), false);
  }
});

test("a different window's edit invalidates a pending draft and a queued clear before rerender", () => {
  const storage = localStore(), tasks = [card("A"), card("B")];
  const a = fixture(undefined, storage), b = fixture(undefined, storage);
  let guard;
  const view = render => render(tasks, { onPlan: value => { guard = value.guard; } }).tree;
  pick(view(a), "A").props.onClick();
  const first = view(a);
  button(first, "为 1 项起草").props.onClick();
  pick(view(b), "B").props.onClick();
  assert.equal(guard.current(), false);
  button(first, "清空重点").props.onClick();
  assert.ok(button(view(a), "为 2 项起草"));
});

test("a lagging window cannot prune a newly created choice before its next board read", () => {
  const storage = localStore(), a = fixture(undefined, storage), b = fixture(undefined, storage);
  const tasks = [card("original"), card("new", { createdAt: "created" })];
  const view = (render, list, seconds) => render(list, { onPlan() {}, savedAt: new Date(midnight + 1000 * seconds).toISOString() }).tree;
  pick(view(a, tasks, 2), "new").props.onClick();
  const saved = [...storage.values.values()][0];
  view(b, tasks.slice(0, 1), 1);
  assert.equal([...storage.values.values()][0], saved);
  assert.ok(button(view(b, tasks, 2), "为 1 项起草"));
  view(b, tasks.slice(0, 1), 3);
  assert.deepEqual(JSON.parse([...storage.values.values()][0]).picks, []);
  assert.equal(button(view(a, tasks, 4), "起草重点计划").props.disabled, true);
});

test("adding a pick before the next board read preserves another window's new card and its slot", () => {
  const storage = localStore(), a = fixture(undefined, storage), b = fixture(undefined, storage);
  const tasks = [card("original"), card("new", { title: "New in A", createdAt: "new" })];
  const drafts = [];
  const view = (render, list, revision) => render(list, {
    onPlan: snapshot => drafts.push(rowIds(snapshot)), savedAt: new Date(midnight + revision).toISOString(),
  }).tree;
  pick(view(a, tasks, 2), "New in A").props.onClick();
  const behind = () => view(b, tasks.slice(0, 1), 1);
  pick(behind(), "original").props.onClick();
  const local = behind();
  assert.match(text(local), /今日重点 2\/3.*当前列表外有 1 项重点/);
  assert.doesNotMatch(text(local), /New in A|已移除/);
  button(local, "为 1 项起草").props.onClick();
  button(view(b, tasks, 2), "为 2 项起草").props.onClick();
  assert.deepEqual(drafts, [["original"], ["new", "original"]]);
});

test("a chosen task appears once and survives folding or paging the remaining queue", () => {
  const tasks = Array.from({ length: 8 }, (_, i) => card("task" + i));
  const render = fixture(), calls = [];
  const view = () => render(tasks, { onPlan: value => calls.push(rowIds(value)) }).tree;
  button(view(), "显示更多（还有 5 项）").props.onClick();
  button(view(), "未设到期日下一页").props.onClick();
  pick(view(), "task5").props.onClick();
  button(view(), "未设到期日上一页").props.onClick();
  const firstPage = view();
  assert.equal(pick(firstPage, "task5"), undefined);
  assert.match(text(firstPage), /task5/);
  button(firstPage, "为 1 项起草").props.onClick();
  button(firstPage, "收起").props.onClick();
  const collapsed = view();
  assert.deepEqual(rows(collapsed).map(row => row.props["data-task-id"]), ["task5", "task0", "task1", "task2"]);
  button(collapsed, "为 1 项起草").props.onClick();
  button(collapsed, "显示更多（还有 4 项）").props.onClick();
  assert.match(text(view()), /今日重点 1\/3/);
  assert.deepEqual(calls, [["task5"], ["task5"]]);
});

test("keyboard picks focus the relocated card, then fall back to the plan if the queue hides it", () => {
  const tasks = Array.from({ length: 4 }, (_, i) => card("key" + i));
  const render = fixture(), focused = [];
  const view = () => render(tasks, { onPlan() {} }).tree;
  const ownerDocument = { body: {} };
  ownerDocument.activeElement = ownerDocument.body;
  const title = { getAttribute: () => "key3", getClientRects: () => [{}], focus: () => focused.push("title") };
  const root = { ownerDocument, querySelectorAll: () => [title] };
  const first = view();
  button(first, "起草今日计划").props.ref.current = { closest: () => root, focus: () => focused.push("plan") };
  button(first, "显示更多（还有 1 项）").props.onClick();
  pick(view(), "key3").props.onClick({ detail: 0 });
  const chosen = view();
  assert.deepEqual(focused, ["title"]);
  root.querySelectorAll = () => [];
  button(chosen, "取消今日重点 key3").props.onClick({ detail: 0 });
  view();
  assert.deepEqual(focused, ["title", "plan"]);
});

test("draft guards reject revisions, replacements, completion, hidden tasks, scope changes and midnight", () => {
  const selected = card("selected", { createdAt: "first", updatedAt: "seen", projectId: "p" });
  for (const [patch, scope, date] of [
    [{ updatedAt: "edited" }], [{ createdAt: "restored" }], [{ status: "done", needsAcceptanceReview: true }],
    [{ archived: true }], [{ title: "new name" }], [{ projectId: "q" }], [{ dueDate: "2026-12-30" }],
    [{ tags: ["hide"] }, { hiddenTags: ["hide"] }], [{}, { project: "q" }], [{}, { query: "other" }], [{}, {}, midnight],
  ]) {
    const render = fixture();
    const other = card("other", { projectId: "q" });
    let plan;
    const view = (task, scopeContext = {}, now, sibling = other) => render([task, sibling], {
      scopeContext, onPlan: snapshot => { plan = snapshot; },
    }, now).tree;
    pick(view(selected), "selected").props.onClick();
    const stale = button(view(selected), "为 1 项起草").props.onClick;
    stale();
    const { guard } = plan;
    let notices = 0;
    guard.watch(() => { notices++; });
    view(selected, {}, undefined, { ...other, title: "unrelated edit" });
    assert.equal(guard.current(), true);
    assert.equal(notices, 0);
    plan = null;
    const changed = view({ ...selected, ...patch }, scope, date);
    assert.equal(guard.current(), false);
    assert.equal(notices, 1);
    stale();
    assert.equal(plan, null);
    if (patch.archived || patch.status === "done" || patch.createdAt) {
      assert.equal(button(changed, "起草重点计划").props.disabled, true);
      assert.match(text(view(selected)), /今日重点 0\/3/, "a retired choice never silently returns");
    } else if (date) {
      assert.equal(button(changed, "为 1 项起草"), undefined);
      assert.ok(button(changed, "加入今天，保留原到期日"));
    } else {
      assert.match(text(changed), /今日重点 1\/3/);
      if (scope || patch.dueDate) assert.equal(button(changed, "起草重点计划").props.disabled, true);
      assert.ok(button(view(selected), "为 1 项起草"), "a filter or edit keeps the same task selected");
    }
  }
  const render = fixture();
  let guard;
  const tree = render([selected], { onPlan: value => { guard = value.guard; } }).tree;
  button(tree, "起草今日计划").props.onClick();
  assert.equal(guard.current(), true);
  render.tick(midnight);
  assert.equal(guard.current(), false, "check the actual clock even before the next refresh");
  render.tick(midnight - 1);
  render.unmount();
  assert.equal(guard.current(), false);
});

test("today suggests up to three visible non-running tasks, explains the choice and never sends a plan", () => {
  const render = fixture(), calls = [];
  const tasks = [card("future", { dueDate: "2026-12-30" }), card("urgent", { priority: "P0" }),
    card("closed", { status: "done" }), card("archived", { archived: true, priority: "P0" }),
    card("running", { runningSessions: 1, priority: "P0" }), card("overdue", { dueDate: "2026-12-16" }),
    card("waiting", { pendingSessions: [{ label: "请回复", title: "确认样稿" }] }),
    card("active", { status: "in_progress" })];
  const view = () => render(tasks, { onPlan: plan => calls.push(rowIds(plan)), onOpen: id => calls.push(id) }).tree;
  const start = view(), panel = nodes(start).find(n => n.props.className === "sk-today-suggestions");
  assert.ok(panel);
  assert.match(text(panel), /等你回应.*waiting.*已逾期.*overdue.*P0.*urgent/);
  assert.doesNotMatch(text(panel), /future|closed|archived|running|active/);
  assert.equal(nodes(panel).filter(n => n.type === "li").length, 3);
  button(panel, "设为今日重点").props.onClick();
  const next = view();
  assert.equal(button(next, "设为今日重点"), undefined);
  assert.deepEqual(calls, []);
  button(next, "为 3 项起草").props.onClick();
  assert.deepEqual(calls, [["waiting","overdue","urgent"]]);
  assert.ok(tasks.every(t => !t.pinned));
});

test("suggestion handlers expire on filter, revision and day changes and never replace manual focus", () => {
  const render = fixture(), tasks = [card("One", { pinned: true }), card("Two", { status: "blocked" })];
  const view = (query = "") => render(tasks, { onPlan: () => {}, scopeContext: { query } }).tree;
  const old = button(view(), "设为今日重点");
  assert.equal(button(view("One"), "设为今日重点"), undefined);
  old.props.onClick();
  assert.doesNotMatch(text(view()), /今日重点 1\/3/);
  const stale = button(view(), "设为今日重点");
  tasks[0].updatedAt = "changed";
  view();
  stale.props.onClick();
  const fresh = view();
  assert.ok(button(fresh, "设为今日重点"));
  pick(fresh, "Two").props.onClick();
  button(fresh, "设为今日重点").props.onClick();
  assert.match(text(view()), /今日重点 1\/3/);
  button(view(), "清空重点").props.onClick();
  const beforeMidnight = button(view(), "设为今日重点");
  render.tick(midnight);
  beforeMidnight.props.onClick();
  assert.ok(button(view(), "设为今日重点"));
  assert.equal(button(render([card("A"), card("B")], { onPlan: () => {} }).tree, "设为今日重点"), undefined);
});

test("deadlines in busy review queues survive folding, expansion and a fresh collapse", () => {
  const render = fixture();
  const tasks = ["a", "b", "c", "ordinary", "today", "late"].map((id, i) => card(id, {
    status: "in_progress", sessionContext: { verificationPending: true },
    priority: i < 3 ? "P0" : "P2", dueDate: { today: "2026-12-23", late: "2026-12-21" }[id],
  }));
  const view = () => render(tasks, { onPlan() {} }).tree;
  const check = tree => {
    assert.deepEqual(rows(tree).map(n => n.props["data-task-id"]), ["late", "today", "a", "b", "c"]);
    const suggestions = nodes(tree).find(n => n.props.className === "sk-today-suggestions");
    assert.match(text(nodes(suggestions).find(n => n.type === "li")), /已逾期late/);
    assert.doesNotMatch(text(nodes(suggestions).find(n => n.type === "summary")), /late/);
  };
  check(view());
  button(view(), "显示更多（还有 1 项）").props.onClick();
  check(view());
  button(view(), "收起").props.onClick();
  check(view());
});

test("review stays reachable without recommendations in single-task and searched scopes", () => {
  for (const [prop, label] of [["onProjectReview", "项目复盘"], ["onPortfolio", "跨项目复盘"]]) {
    let count = 0;
    const render = fixture();
    for (const query of ["", "only"]) {
      const { tree } = render([card("only")], { [prop]: () => count++, scopeContext: { query }, onPlan() {} });
      assert.equal(button(tree, "设为今日重点"), undefined);
      button(tree, label).props.onClick();
    }
    assert.equal(count, 2);
  }
});

const rankTasks = () => [card("reply", { attention: "waiting_user" }), card("urgent", { priority: "P0" })];
const revisedFile = {
  reportedFiles: ["private-path.pdf"],
  deliverySeries: [{ key: JSON.stringify(["reported", "private-path.pdf"]), versions: [
    { id: "private-version", observed: "", decision: "revise", reviewNote: "private-note" },
  ] }],
};

function openRank(tasks = rankTasks(), scopeContext = {}) {
  const render = fixture(), plans = [];
  let snapshot;
  const view = (scope = scopeContext) => render(tasks, { scopeContext: scope,
    onRank: value => { snapshot = value; }, onPlan: plan => plans.push(rowIds(plan)) }).tree;
  button(view(), "AI 帮我排序").props.onClick();
  return { snapshot, view, plans, render };
}

test("AI ranking keeps the reply signal even without a live approval request", () => {
  const { snapshot } = openRank();
  assert.equal(snapshot.priorities[0].id, "reply");
  assert.match(snapshot.input, /^T1 .*等你回应/m);
});

test("a requested reply cannot be deferred behind a routine issue or a later check-in", () => {
  const task = card("reply", { status: "blocked", attention: "waiting_user", issues: [{ text: "private" }] });
  for (const followUpDate of ["", "2026-12-24"]) {
    const result = fixture()([{ ...task, followUpDate }, card("urgent", { priority: "P0" })], { onPlan() {} });
    assert.equal(result.collection.groups[0].key, "reply");
    assert.match(text(suggestions(result.tree)[0]), /等你回应.*核对会话请求/);
    assert.equal(button(result.tree, "明天再看 · reply"), undefined);
  }
  assert.equal(fixture()([{ ...task, runningSessions: 1 }]).collection.groups[0].key, "unblock");
});

test("AI ranking omits hidden version decisions but keeps the same visible task eligible", () => {
  const tasks = [card("report", { ...revisedFile, priority: "P1" }), card("urgent", { priority: "P0" })];
  const hidden = openRank(tasks, { tools: ["dsh"] });
  assert.match(text(hidden.view()), /1 个版本被工具筛选隐藏/);
  assert.ok(hidden.snapshot.priorities.some(task => task.id === "report"));
  assert.doesNotMatch(hidden.snapshot.input, /交付物需修改|private/);
  const all = openRank(tasks);
  assert.match(all.snapshot.input, /交付物需修改/);
  assert.doesNotMatch(all.snapshot.input, /private/);
});

test("rank preview sends only bounded facts, with no free text, hidden tasks or host identifiers", () => {
  const tasks = [
    card("private-approval", { priority: "private-priority", dueDate: "2026-12-23\nprivate-injection",
      title: "private-title", projectName: "private-project", notes: "private-notes", primarySessionId: "private-session",
      pendingSessions: [{ label: "private-label", title: "private-question" }] }),
    card("private-issue", { issues: [{ text: "private-problem" }], dueDate: "2026-12-22" }),
    card("hidden", { tags: ["quiet"], attention: "waiting_user" }),
    card("archived", { archived: true, priority: "P0" }), card("closed", { status: "done", pinned: true }),
    card("busy", { runningSessions: 1, priority: "P0" }),
    ...Array.from({ length: 15 }, (_, i) => card("private-" + i, { priority: "P1" })),
  ];
  const { snapshot: { input, priorities } } = openRank(tasks, { hiddenTags: ["quiet"] });
  assert.equal(priorities.length, 12);
  assert.ok(priorities.every(item => item.id.startsWith("private-")));
  assert.equal(priorities[0].title, "private-title");
  assert.equal(priorities[0].project, "private-project");
  assert.deepEqual(input.match(/^T\d+/gm), Array.from({ length: 12 }, (_, i) => "T" + (i + 1)));
  assert.match(input, /2026-12-22/);
  assert.doesNotMatch(input, /private|hidden|archived|closed|busy/);
});

test("ranking parses ordered known labels only and rejects the entire ambiguous answer", () => {
  const { dailyRankChoices } = board.runInNewContext({ React: { Component: class {}, createElement() {} } });
  const keys = ["T1", "T2", "T3", "T12"].map(label => ({ label, id: "local-" + label }));
  const read = reply => Array.from(dailyRankChoices(reply, keys), item => [item.id, item.reason]);
  assert.deepEqual(read("1. **T12**：今天到期\r\n- T2 等你回应\nT1 — Ready"),
    [["local-T12", "今天到期"], ["local-T2", "等你回应"], ["local-T1", "Ready"]]);
  for (const invalid of [
    null, "", "T1", "T0 invalid", "T01 leading", "T1 ok\nT4 unknown", "T1 first\nT1 repeated",
    "T1 or T2", "T1 first\nExtra commentary", "T1 a\nT2 b\nT3 c\nT12 d",
    "T2 unsafe\u202evalue", "T1 " + "a".repeat(241), " ".repeat(2000) + "T1 title",
  ]) assert.deepEqual(read(invalid), []);
});

test("a queued rank click expires when the model disappears, including with just two candidates", () => {
  const render = fixture(), tasks = rankTasks(), opened = [];
  const view = onRank => render(tasks, { onRank, onPlan() {} }).tree;
  const old = button(view(snapshot => opened.push(snapshot)), "AI 帮我排序");
  assert.equal(button(view(null), "AI 帮我排序"), undefined);
  old.props.onClick();
  assert.equal(opened.length, 0);
});

test("a lost model route before first dialog render shows a safe close action", () => {
  const { snapshot } = openRank();
  const { rank } = fixture();
  const dialog = rank({ snapshot, route: { ok: false }, host: { standalone: false } });
  assert.ok(button(dialog, "关闭"));
  assert.equal(button(dialog, "确认发送并排序"), undefined);
});

test("DSH sends no chat history or attachments and retires a late result when its model changes", async () => {
  const { snapshot } = openRank();
  const calls = [], response = Promise.withResolvers();
  const { rank } = fixture((_url, request) => { calls.push(request); return response.promise; });
  const route = { ok: true, model: "original", provider: "custom" };
  const dialog = receiver => rank({ snapshot, host: { standalone: false }, route: receiver });
  const send = button(dialog(route), "确认发送并排序").props.onClick;
  assert.equal(calls.length, 0);
  const pending = send();
  dialog({ ...route, model: "changed" });
  response.resolve(new Response([
    JSON.stringify({ type: "start", model: "original" }),
    JSON.stringify({ type: "delta", text: "T1 late choice" }),
    JSON.stringify({ type: "done" }), "",
  ].join("\n"), { headers: { "content-type": "application/x-ndjson" } }));
  await pending;
  const restored = dialog(route);
  await send();
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].body), {
    mode: "ask", input: snapshot.input, expectedRoute: { provider: route.provider, model: route.model },
  });
  assert.equal(calls[0].signal.aborted, true);
  assert.doesNotMatch(text(restored), /late choice|设为今日重点|确认发送并排序/);
  assert.ok(button(restored, "关闭"));
});

test("a queued manual pick cannot reopen a collapsed group beyond the plan preview limit", () => {
  const render = fixture();
  const tasks = [...Array.from({ length: 12 }, (_, i) => card("urgent" + i, { priority: "P0" })),
    ...Array.from({ length: 4 }, (_, i) => card("plain" + i))];
  const view = () => render(tasks, { onPlan() {}, onRank() {} }).tree;
  button(view(), "显示更多（还有 1 项）").props.onClick();
  const expanded = view();
  const oldPick = pick(expanded, "plain3");
  button(expanded, "收起").props.onClick();
  assert.equal(pick(view(), "plain3"), undefined);
  oldPick.props.onClick();
  const after = view();
  assert.equal(pick(after, "plain3"), undefined);
  assert.equal(button(after, "清空重点"), undefined);
});

test("DSH ranking reports typed account errors without trusting diagnostics, adopting partial results or resending", async () => {
  for (const [kind, recovery] of [["credential", /检查凭证/], ["sign-in", /登录 DeepSeek/],
    ["rate-limit", /请求过多/], ["quota", /额度或余额不足/], ["PERMISSION_DENIED", /未收到完整排序/]]) {
    let calls = 0;
    const { snapshot } = openRank();
    const { rank } = fixture(async () => {
      calls++;
      const events = [{ type: "start", model: "example" }, { type: "delta", text: "T1 unfinished" },
        { type: "error", failureKind: kind, message: "private diagnostic" }];
      return new Response(events.map(JSON.stringify).join("\n") + "\n", { headers: { "content-type": "application/x-ndjson" } });
    });
    const dialog = () => rank({ snapshot, host: { standalone: false }, route: { ok: true, provider: "offline", model: "example" } });
    const submit = button(dialog(), "确认发送并排序").props.onClick;
    await submit();
    await submit();
    const result = text(dialog());
    assert.match(result, recovery);
    assert.match(result, /可能已计费.*本机/);
    assert.doesNotMatch(result, /private|unfinished|设为今日重点|未发送给模型/);
    assert.equal(calls, 1);
  }
});

// A desktop host can resolve even after cancellation. Leave the response
// under the test's control, but use the production request and abort logic.
function rankDialog(snapshot) {
  const { rank } = fixture(), calls = [], answer = Promise.withResolvers();
  const host = { standalone: true, reviewProject(input, signal) {
    calls.push({ input, signal });
    return answer.promise;
  } };
  const dialog = (active = true) => rank({ snapshot, host, active });
  const preview = dialog();
  assert.equal(calls.length, 0);
  const submit = button(preview, "确认发送并排序").props.onClick;
  return { calls, dialog, submit, answer };
}

test("one confirmed request ranks only the preview, then requires explicit adoption and a separate draft click", async () => {
  const { snapshot, view, plans } = openRank();
  const { calls, submit, answer, dialog } = rankDialog(snapshot);
  assert.equal(snapshot.adopt(["missing"]), false);
  assert.equal(snapshot.adopt(["urgent", "urgent"]), false);
  const pending = submit(), duplicate = submit();
  answer.resolve("T2 Most urgent\nT1 Needs a reply");
  await Promise.all([pending, duplicate]);
  await submit(); // Even a queued callback from the consent screen cannot spend twice.
  assert.deepEqual(calls.map(call => call.input), [snapshot.input]);
  assert.equal(button(view(), "清空重点"), undefined);
  const result = dialog();
  assert.match(text(result), /urgent.*Most urgent.*reply.*Needs a reply/);
  button(result, "设为今日重点").props.onClick();
  assert.deepEqual(plans, []);
  button(view(), "为 2 项起草").props.onClick();
  assert.deepEqual(plans, [["urgent", "reply"]]);
});

test("stopped, hidden and obsolete requests discard late answers and retire queued submit handlers", async () => {
  for (const reason of ["stop", "inactive", "filter", "midnight"]) {
    const { snapshot, view, render } = openRank();
    const { calls, submit, answer, dialog } = rankDialog(snapshot);
    const pending = submit();
    if (reason === "stop") button(dialog(), "停止").props.onClick();
    if (reason === "inactive") dialog(false);
    if (reason === "filter") view({ query: "urgent" });
    if (reason === "midnight") render.tick(midnight);
    answer.resolve("T1 late reply");
    await pending;
    await submit();
    assert.equal(calls.length, 1, reason);
    if (reason !== "midnight") assert.equal(calls[0].signal.aborted, true, reason);
    const settled = dialog();
    assert.equal(button(settled, "设为今日重点"), undefined, reason);
    assert.doesNotMatch(text(settled), /late reply/);
    assert.ok(button(settled, "关闭"));
    assert.equal(button(view(), "清空重点"), undefined, reason);
  }
});

test("stale rank approval cannot replace a manual choice or revive a changed card after a refresh", async () => {
  for (const reason of ["manual", "revision", "running", "replacement", "scope", "midnight"]) {
    const tasks = rankTasks();
    const { snapshot, view, render } = openRank(tasks);
    const { submit, answer, dialog } = rankDialog(snapshot);
    answer.resolve("T1 Needs input");
    await submit();
    const adopt = button(dialog(), "设为今日重点").props.onClick;
    if (reason === "manual") pick(view(), "urgent").props.onClick();
    if (reason === "revision") tasks[0].updatedAt = "newer";
    if (reason === "running") tasks[1].runningSessions = 1;
    if (reason === "replacement") tasks[0].createdAt = "replacement";
    if (reason === "scope") view({ query: "urgent" });
    view(); // Also exercise a filter that is restored before the click.
    if (reason === "midnight") render.tick(midnight);
    adopt();
    const selected = nodes(view()).filter(n => n.props.className === "sk-today-chip").map(n => n.props.title);
    assert.deepEqual(selected, reason === "manual" ? ["urgent"] : [], reason);
  }
});

test("focus shortcuts lead to a draft or the specific review section, never an automatic action", () => {
  const externalRefs = [{ tool: "codex" }];
  const cases = [
    [{ primarySessionId: "s" }, ["draft", "continue", "session"]],
    [{ externalRefs, goal: { text: "Review" } }, ["draft", "continue", "newSession"]],
    [{ status: "blocked" }, ["draft", "unblock", "session"]],
    [{ sessionContext: { lastTurnEnd: "error" } }, ["draft", "unblock", "session"]],
    [{ issues: [{ text: "Issue" }] }, ["open", "issues"]],
    [{ attention: "acceptance" }, ["open", undefined]],
    [{ attention: "review", subtasks: [{ text: "Check", done: false }] }, ["open", "remaining"]],
    [{ attention: "acceptance", reportedFiles: ["proof.pdf"] }, ["open", "delivery"]],
    [revisedFile, ["open", "versions"]],
    [revisedFile, null, ["dsh"]],
    [{ externalRefs }], [{ runningSessions: 1 }], [{ attention: "waiting_user" }],
    [{ pendingSessions: [{ label: "reply" }] }], [{ writeOverlap: { path: "same" } }],
    [{ relations: [{ type: "depends_on", taskId: "gone" }] }],
  ];
  for (const [props, action, tools = []] of cases) {
    const render = fixture(), task = card("focused", props), calls = [];
    const view = () => render([task], { scopeContext: { tools }, onPlan() {},
      onOpen(id, section) { calls.push(["open", id, section]); },
      onContinue(row, purpose, target) { calls.push(["draft", row.id, purpose, target]); } }).tree;
    pick(view(), task.title).props.onClick();
    const focused = view();
    assert.deepEqual(calls, []);
    const chip = nodes(focused).find(n => n.props.className === "sk-today-chip");
    const go = nodes(focused).find(n => n.props.className === "sk-focus-go");
    assert.equal(Boolean(go), Boolean(action), JSON.stringify(props));
    chip.props.onClick();
    assert.deepEqual(calls.pop(), ["open", task.id, undefined]);
    if (!action) continue;
    go.props.onClick();
    assert.deepEqual(calls.pop(), [action[0], task.id, ...action.slice(1)]);
    task.updatedAt = "newer";
    view();
    chip.props.onClick();
    go.props.onClick();
    assert.deepEqual(calls, []);
  }
});

test("moving a third focus up keeps task fields intact and retires earlier plan and sort callbacks", () => {
  const render = fixture(), drafts = [];
  const tasks = ["A","B","C"].map(id => card(id, { priority: "P0" }));
  const before = structuredClone(tasks);
  const view = () => render(tasks, { onPlan: draft => drafts.push(rowIds(draft)) }).tree;
  for (const task of tasks) pick(view(), task.title).props.onClick();
  const start = view();
  const up = tree => nodes(tree).filter(n => n.type === "button" && n.props.className === "sk-focus-index");
  assert.equal(up(start).length, 2);
  const move = entry => entry.props.onClick({ currentTarget: {} });
  move(up(start)[1]);
  const changed = view();
  move(up(start)[0]);
  button(start, "为 3 项起草").props.onClick();
  button(view(), "为 3 项起草").props.onClick();
  move(up(changed)[0]);
  button(view(), "为 3 项起草").props.onClick();
  assert.deepEqual(drafts, [["A","C","B"], ["C","A","B"]]);
  assert.deepEqual(tasks, before);
});
test("ranking rejects a repeated priority or input row instead of calling it a reason", () => {
  const { dailyRankChoices } = board.runInNewContext({ React: { Component: class {}, createElement() {} } });
  const priorities = [{ label: "T1", id: "due", factors: ["P2", "2026-12-25", "进行中"] },
    { label: "T2", id: "waiting", factors: ["P2", "进行中", "待核对的结果"] }];
  for (const echo of ["T1 · P2 · 2026-12-25 · 进行中", "T2 需要核对\nT1 P2", "T1 2026-12-25", "T2 P2 | 进行中"]) {
    assert.equal(dailyRankChoices(echo, priorities).length, 0);
  }
  assert.equal(dailyRankChoices("T1 P2，但今天到期，先确认是否已交付。", priorities).length, 1);
});

test("ranking needs an unambiguous explanation beyond status labels and dates", () => {
  const { dailyRankChoices } = board.runInNewContext({ React: { Component: class {}, createElement() {} } });
  const priorities = [{ label: "T1", id: "a", factors: ["P2", "进行中", "2026-12-25"] },
    { label: "T2", id: "b", factors: ["Blocked", "In progress"] }];
  for (const echo of ["T1 进行中", "T1 Ｐ２ 进行中", "T1 P2/进行中。", "T1 ---", "T1 · ·", "T1 无", "T1 t2 also",
      "T2 In Progress.", "T1 先确认Ｔ２", "T1 2026/12/25", "T2 https://invalid.test", "T2 first\nT1 Ｐ２"]) {
    assert.equal(dailyRankChoices(echo, priorities).length, 0, echo);
  }
  assert.equal(dailyRankChoices("T1 今天到期\nT2 Needs a reply", priorities).length, 2);
});

test("ranking distinguishes a confirmed non-dispatch from local cancellation or an unknown outcome", async () => {
  for (const [error, expected] of [
    [{ code: "AGENT_NOT_STARTED", reason: "PERMISSION_DENIED" }, /未允许使用智能体/],
    [{ code: "AGENT_NOT_STARTED", reason: "APPROVAL_REQUIRED" }, /无法确认授权/],
    [{ code: "AGENT_NOT_STARTED", reason: "CANCELLED" }, /已取消，未发送/],
    [{ code: "AGENT_NOT_STARTED", reason: "BUSY" }, /智能体正忙/],
    [{ code: "AGENT_NOT_STARTED", reason: "NOT_PERMITTED" }, /检查轻应用和客户端版本/],
    [{ code: "TIMEOUT" }, /可能已计费/], [{ code: "CANCELLED" }, /可能已计费/],
    [{ code: "NO_RESULT" }, /可能已计费/],
    [{ code: "NO_RESULT", outcomeUnknown: true }, /可能已计费.*MCP.*重启轻应用/],
  ]) {
    const { calls, submit, answer, dialog } = rankDialog(openRank().snapshot);
    const pending = submit();
    answer.reject(error);
    await pending;
    await submit();
    const result = text(dialog());
    assert.match(result, expected);
    if (error.code === "AGENT_NOT_STARTED") assert.doesNotMatch(result, /计费/);
    assert.equal(calls.length, 1);
  }
});

test("upcoming tasks are ordered, scoped and never included in a daily plan", () => {
  const render = fixture();
  const tasks = [card("check", { subtasks: [{ text: "Call", done: true }], nextSteps: ["CALL!", "Buy paper"] }),
    ...[31, 26, 29, 25, 27].map(day => card("later" + day, { dueDate: "2026-12-" + day })),
    card("hidden", { tags: ["quiet"], dueDate: "2026-12-25" })];
  const { tree, collection, draft } = render(tasks, { scopeContext: { hiddenTags: ["quiet"] } });
  assert.deepEqual(Array.from(collection.upcoming, task => task.id), ["later25", "later26", "later27"]);
  assert.equal(collection.deferred, 5);
  assert.match(text(rows(tree)), /Buy paper/);
  assert.doesNotMatch(text(rows(tree)), /CALL!/);
  assert.doesNotMatch(draft().input, /later|hidden/);
});

test("a follow-up is never folded behind ordinary blockers, approvals or review work", () => {
  const now = new Date(2027, 0, 4, 9).getTime();
  const due = { followUpDate: "2027-01-04", priority: "P3" };
  const tasks = [card("pending", { ...due, pendingSessions: [{ label: "确认", title: "继续？" }], runningSessions: 1 }),
    ...Array.from({ length: 5 }, (_, n) => card("block-" + n, { status: "blocked" })),
    ...Array.from({ length: 5 }, (_, n) => card("check-" + n, { attention: "review" })),
    card("waiting", { ...due, status: "blocked" }), card("accept", { ...due, attention: "acceptance" }),
    card("today", { ...due, dueDate: "2027-01-04" }), card("future", { ...due, dueDate: "2027-01-06" }),
    card("closed", { ...due, status: "done" }), card("hidden", { ...due, archived: true })];
  const render = fixture();
  const result = render(tasks, {}, now);
  const visible = rows(result.tree).map(row => row.props["data-task-id"]);
  for (const id of ["waiting", "pending", "accept", "today", "future"]) {
    assert.equal(visible.filter(value => value === id).length, 1, id);
  }
  assert.equal(result.collection.counts.today, 1);
  assert.equal(result.collection.counts.overdue, 0);
  assert.equal(result.collection.groups[0].key, "reply");
  assert.ok(!visible.includes("closed") && !visible.includes("hidden"));
  const tomorrow = render(tasks, {}, new Date(2027, 0, 5).getTime());
  assert.equal(tomorrow.collection.counts.overdue, 1);
  assert.match(text(tomorrow.tree), /原定 2027-01-04 跟进/);
});

test("returning after a weekend cannot carry a finished, replaced or filtered project pick into a new draft", () => {
  const storage = localStore(), calls = [];
  const start = new Date(2026, 11, 31, 13).getTime(), next = new Date(2027, 0, 4, 9).getTime();
  const tasks = ["club", "work", "old"].map(id => card(id, { createdAt: start, projectId: id, projectName: id }));
  const before = fixture(undefined, storage);
  for (const item of tasks) pick(before(tasks, { onPlan() {} }, start).tree, item.title).props.onClick();
  const render = fixture(undefined, storage);
  const current = [tasks[0], { ...tasks[1], status: "done" }, { ...tasks[2], createdAt: start + 1 }];
  const day = (scopeContext = {}) => render(current, { onPlan: s => calls.push(rowIds(s)), scopeContext }, next).tree;
  assert.equal(button(day({ project: "work" }), "加入今天，保留原到期日"), undefined);
  const back = day();
  assert.match(text(back), /2026-12-31 还有 1 项重点未完成/);
  assert.deepEqual(calls, []);
  button(back, "加入今天，保留原到期日").props.onClick();
  button(day(), "为 1 项起草").props.onClick();
  assert.deepEqual(calls, [["club"]]);
  assert.equal(current[1].status, "done");
});

test("routine ties span projects, keep duplicate names distinct, and lead to the relevant check without running it", () => {
  const tasks = ["a", "b", "c", "d"].map((id, i) => card(id, {
    title: "Invitation " + id, projectId: i < 3 ? "club" : "work", projectName: "Event",
    projectDisplayName: i < 3 ? "Event · #1" : "Event · #2", status: "in_progress",
    subtasks: [{ text: "Review contacts", done: false }], lastActivityAt: midnight - 1000 - i,
  }));
  const render = fixture(), opened = [];
  let rank;
  const view = () => render(tasks, { onPlan() {}, onRank: snapshot => { rank = snapshot; },
    onOpen: (...args) => opened.push(args), onContinue: () => assert.fail("no automatic continuation") }).tree;
  const tree = view(), entries = suggestions(tree);
  assert.match(text(entries), /Invitation a.*#1.*Invitation d.*#2.*Invitation b/);
  assert.doesNotMatch(text(entries), /Invitation c/);
  assert.match(text(nodes(tree).find(n => n.type === "summary")), /建议先做.*进行中.*查看剩余 1 项子任务/);
  entries[1].props.onClick();
  assert.deepEqual(opened, [["d", "remaining"]]);
  button(tree, "AI 帮我排序").props.onClick();
  assert.equal(rank.priorities[1].project, "Event · #2");
  assert.doesNotMatch(rank.input, /Event|Invitation|Review contacts|club|work/);
  tasks[0].issues = [{ text: "private" }];
  suggestions(view())[0].props.onClick();
  assert.deepEqual(opened.at(-1), ["a", "issues"]);
});

test("defer only local and AI suggestions, across reloads and midnight, with no effect on dates, plans or picks", () => {
  const storage = localStore(), tasks = [
    card("a", { createdAt: "created", title: "Private task", projectName: "Private name", status: "in_progress",
      followUpDate: "2026-12-22", dueDate: "2026-12-27", notes: "Secret note" }),
    card("b", { status: "in_progress" }), card("c", { priority: "P1" }),
  ];
  const before = structuredClone(tasks);
  let render = fixture(undefined, storage), rank, plan;
  const view = (extra = {}, now = midnight - 1) => render(tasks, {
    onPlan: snapshot => { plan = rowIds(snapshot); }, onRank: snapshot => { rank = snapshot; }, ...extra,
  }, now).tree;
  const initial = view();
  button(initial, "AI 帮我排序").props.onClick();
  const queuedAdopt = button(initial, "设为今日重点");
  button(initial, "明天再看 · Private task").props.onClick();
  assert.equal(rank.guard.current(), false);
  assert.equal(rank.adopt(["a"]), false);
  queuedAdopt.props.onClick();
  assert.equal(storage.values.size, 1);
  const [[key, stored]] = storage.values;
  assert.doesNotMatch(key + stored, /Private|Secret|2026-12-22|2026-12-27/);
  render.unmount();
  render = fixture(undefined, storage);
  const deferred = view();
  assert.match(text(rows(deferred)), /Private task/);
  assert.doesNotMatch(text(suggestions(deferred)), /Private/);
  button(deferred, "AI 帮我排序").props.onClick();
  assert.deepEqual(Array.from(rank.priorities, p => p.id), ["c", "b"]);
  button(deferred, "起草今日计划").props.onClick();
  assert.deepEqual(plan, ["a", "b", "c"]);
  for (const extra of [{ boardId: "other" }, { standalone: true }])
    assert.match(text(suggestions(view(extra))), /Private task/);
  assert.match(text(suggestions(view({}, midnight))), /Private task/);
  pick(view(), "Private task").props.onClick();
  button(view(), "为 1 项起草").props.onClick();
  assert.deepEqual(plan, ["a"]);
  button(view(), "清空重点").props.onClick();
  button(view(), "恢复建议").props.onClick();
  assert.match(text(suggestions(view())), /Private task/);
  assert.equal(storage.values.size, 0);
  assert.deepEqual(tasks, before);
});

test("a rescan cannot re-arm a deferral, but a new event, replacement or escalation re-evaluates it immediately", () => {
  const task = card("a", { status: "in_progress", title: "Reminder", createdAt: "initial", lastActivityAt: midnight - 10000 });
  const render = fixture();
  const view = patch => render([{ ...task, ...patch }, card("other")], { onPlan() {} }).tree;
  button(view(), "明天再看 · Reminder").props.onClick();
  assert.equal(suggestions(view({ updatedAt: "rescanned" })).length, 0);
  assert.equal(suggestions(view({ sessions: [{ inboxStamp: midnight + 5000 }] })).length, 0);
  for (const change of [{ captureStamp: midnight - 10 }, { sessions: [{ inboxStamp: midnight - 5 }] },
    { createdAt: "replaced" }, { attention: "review" }, { status: "blocked" }]) {
    assert.match(text(suggestions(view(change))), /Reminder/);
  }
  for (const urgent of [{ dueDate: "2026-12-22" }, { dueDate: "2026-12-23" }, { pinned: true }, { priority: "P0" },
    { attention: "waiting_user" }, { pendingSessions: [{ label: "Confirm" }], runningSessions: 1 },
    { sessionContext: { lastTurnEnd: "error" } }, { writeOverlap: { path: "private" } },
    { issues: [{ text: "private", severity: "high" }] }, revisedFile]) {
    const tree = view(urgent);
    assert.match(text(suggestions(tree)), /Reminder/);
    assert.equal(button(tree, "明天再看 · Reminder"), undefined);
  }
  for (const patch of [{ status: "done" }, { archived: true }]) assert.equal(button(view(patch), "恢复建议"), undefined);
});

test("raising priority reconsiders a deferred review even when the last activity did not change", () => {
  const render = fixture(), task = card("proof", { attention: "review", lastActivityAt: midnight - 1000 });
  const view = (priority = "P2") => render([{ ...task, priority }, card("other")], { onPlan() {} }).tree;
  button(view(), "明天再看 · proof").props.onClick();
  assert.equal(suggestions(view()).length, 0);
  assert.match(text(suggestions(view("P1"))), /proof/);
});

test("restoring a project's suggestions preserves filtered projects and rejects stale cross-window events", () => {
  const storage = localStore(), a = fixture(undefined, storage), b = fixture(undefined, storage);
  const tasks = ["club", "office"].flatMap(projectId => [card(projectId, { projectId, status: "in_progress" }),
    card("plain-" + projectId, { projectId })]);
  const view = (render, project) => render(tasks, { scopeContext: { project }, onPlan() {} }).tree;
  button(view(a, "club"), "明天再看 · club").props.onClick();
  const restore = button(view(a, "club"), "恢复建议");
  assert.equal(button(view(b, "office"), "恢复建议"), undefined);
  button(view(b, "office"), "明天再看 · office").props.onClick();
  restore.props.onClick();
  assert.equal(suggestions(view(a)).length, 0);
  const club = view(a, "club");
  assert.match(text(club), /已暂缓 1 项本机建议/);
  assert.doesNotMatch(text(club), /office/);
  button(club, "恢复建议").props.onClick();
  assert.match(text(suggestions(view(b))), /club/);
  assert.doesNotMatch(text(suggestions(view(b))), /office/);
});

test("the last visible task can still be restored after a filter or completion without prompting for one task", () => {
  const storage = localStore(), tasks = ["A", "B"].map(id => card(id, { projectId: id, status: "in_progress" }));
  const view = (project = "") => fixture(undefined, storage)(tasks, { scopeContext: { project }, onPlan() {}, onRank() {} }).tree;
  button(view(), "明天再看 · A").props.onClick();
  assert.ok(button(view("A"), "恢复建议"));
  assert.equal(button(view("B"), "恢复建议"), undefined);
  tasks[1].status = "done";
  const single = view();
  assert.match(text(single), /已暂缓 1 项本机建议/);
  assert.equal(suggestions(single).length, 0);
  button(single, "恢复建议").props.onClick();
  assert.equal(storage.values.size, 0);
  const restored = view();
  assert.equal(button(restored, "恢复建议"), undefined);
  assert.equal(button(restored, "设为今日重点"), undefined);
  assert.equal(suggestions(restored).length, 0);
  assert.ok(pick(restored, "A"));
  tasks[1].status = "in_progress";
  assert.equal(suggestions(view()).length, 2);
});

test("a future check-in and a pending turn do not generate assignments, quiet work has a dated reason", () => {
  const render = fixture(), tasks = [
    card("planned", { status: "in_progress", followUpDate: "2026-12-26" }),
    card("pending", { status: "in_progress", priority: "P0", sessionContext: { pendingUserSeq: 4, lastTurnEnd: "error" } }),
    card("quiet", { status: "in_progress", lastActivityAt: new Date(2026, 11, 8).getTime() }),
    card("other", { status: "in_progress" }),
  ];
  let rank;
  const view = () => render(tasks, { onPlan() {}, onRank: value => { rank = value; }, onContinue() {} }).tree;
  const initial = view();
  assert.match(text(rows(initial)), /久未更新 · 上次活动 2026-12-08/);
  assert.doesNotMatch(text(rows(initial)), /执行失败/);
  assert.match(text(suggestions(initial)), /久未更新quiet.*进行中other/);
  button(initial, "AI 帮我排序").props.onClick();
  assert.deepEqual(Array.from(rank.priorities, p => p.id), ["quiet", "other"]);
  assert.match(rank.input, /久未更新/);
  assert.doesNotMatch(rank.input, /2026-12-08|2026-12-26/);
  pick(initial, "pending").props.onClick();
  assert.equal(nodes(view()).some(n => n.props.className === "sk-focus-go"), false);
});

test("a carry-over appears once in a single disclosure, and pausing under storage pressure stays reversible", () => {
  const storage = localStore(), render = fixture(undefined, storage);
  const tasks = [card("previous", { priority: "P0" }), card("today", { status: "in_progress" })];
  const view = (now = midnight) => render(tasks, { onPlan() {} }, now).tree;
  pick(view(midnight - 1), "previous").props.onClick();
  const current = view();
  const disclosure = nodes(current).filter(n => n.type === "details");
  assert.equal(disclosure.length, 1);
  assert.equal(text(disclosure).match(/previous/g).length, 1);
  assert.match(text(suggestions(current)), /today/);
  storage.setItem = () => { throw new Error("quota"); };
  button(current, "明天再看 · today").props.onClick();
  assert.match(text(view()), /暂缓设置未能保存/);
  assert.equal(suggestions(view()).length, 0);
  button(view(), "恢复建议").props.onClick();
  assert.match(text(suggestions(view())), /today/);
});
