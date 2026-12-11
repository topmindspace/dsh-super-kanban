import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { boundedTodoProgress } from "../server/todo-progress.mjs";

const source = ["approvals-ui", "task-signal", "task-views"].map((name) =>
  fs.readFileSync(new URL("../client/" + name + ".js", import.meta.url), "utf8")).join("\n");
const script = new vm.Script(source);
const treat = (value) => typeof value === "function" ? value() : value;
const h = (type, props, ...children) => ({ type, props: props || {}, children });
const nodes = (tree) => Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === "object" ? [tree, ...nodes(tree.children)] : [];
const text = (tree) => Array.isArray(tree) ? tree.map(text).join("") : tree && typeof tree === "object" ? text(tree.children) : String(tree ?? "");
const label = (tree, name) => nodes(tree).find((node) => node.props["aria-label"] === name);
const taskRows = (tree) => nodes(tree).filter((node) => node.type === "li" && node.props.className?.startsWith("sk-task-row"));
const approvals = (tree) => nodes(tree).filter((node) => node.type?.name === "PendingInteractionCard");
const t = (key, values = []) => key.replace(/\{(\d+)\}/g, (_, i) => values[i]);

// Invoke the shipping components with plain React elements and persistent hooks;
// no board data, host sessions or approval callbacks are accessed on this machine.
function mount(component, globals = {}) {
  let cursor, effects;
  const cells = [];
  const React = {
    useState(initial) {
      const i = cursor++;
      if (!(i in cells)) cells[i] = treat(initial);
      return [cells[i], (next) => { cells[i] = typeof next === "function" ? next(cells[i]) : next; }];
    },
    useRef(value) { const i = cursor++; return cells[i] ||= { current: value }; },
    useMemo: (fn) => fn(),
    useEffect(fn) { effects.push(fn); },
    useLayoutEffect(fn) { effects.push(fn); },
  };
  const ctx = vm.createContext({
    boundedTodoProgress,
    h, React, t, activeLanguage: () => "zh", cx: (...items) => items.filter(Boolean).join(" "), Icon: "icon",
    VIEW_MODES: { attention: "待处理" }, STATUS_META: { backlog: { label: "待办" } },
    compareTasks: (a, b) => a.id.localeCompare(b.id), localDateKey: () => "2026-12-09",
    statusOf: (task) => task.status, goalInfoOf: () => null, artifactsOf: () => [],
    primaryArtifactOf: () => null, sessionContextOf: () => ({}), awaitsAcceptance: () => false,
    taskRunningLabel: () => "", taskScopeLabel: () => "", taskProgressLabel: () => "", dueLabel: () => "",
    subtasksOf: task => task.subtasks || [], pct: value => value == null ? null : Number(value),
    hasPendingSessionTurn: task => Boolean(task.sessionContext?.pendingUserSeq),
    unfinishedSubtasks: () => 0, ...globals,
  });
  script.runInContext(ctx);
  return (props) => {
    cursor = 0; effects = [];
    const tree = ctx[component](props);
    for (const run of effects) run();
    return tree;
  };
}

const tasks = Array.from({ length: 1000 }, (_, i) => ({ id: String(i).padStart(4, "0"), title: "Card " + i, status: "backlog" }));
const signals = new Map(tasks.map((task, i) => [task.id, { label: "Action", rank: (i + 1) % 3 }]));
const taskActions = { handlers: task => ({"data-task-id":task.id}), button: () => null };
const sortedIds = [...tasks].sort((a, b) => signals.get(a.id).rank - signals.get(b.id).rank || a.id.localeCompare(b.id)).map((task) => task.id);
const taskProps = { mode: "attention", tasks, signals, taskActions };

test("attention keeps full priority order through 1,000 actionable cards, mounts at most 50, and opens the last", () => {
  const render = mount("TaskCollection");
  let opened = "";
  const props = { ...taskProps, onOpen: (id) => { opened = id; } };
  const ids = [];
  for (let i = 0; i < 20; i++) {
    const tree = render(props), rows = taskRows(tree);
    assert.equal(rows.length, 50);
    ids.push(...rows.map((row) => row.props["data-task-id"]));
    assert.ok(text(label(tree, "待处理分页")).includes((i * 50 + 1) + "–" + (i * 50 + 50) + " / 1000"));
    const next = label(tree, "待处理下一页");
    assert.equal(next.props.disabled, i === 19);
    if (i < 19) next.props.onClick();
    else nodes(rows.at(-1)).find((n) => n.props.className === "sk-task-row-main").props.onClick();
  }
  assert.deepEqual(ids, sortedIds);
  assert.equal(opened, sortedIds.at(-1));
  assert.equal(taskRows(render({ ...props, tasks: tasks.slice(0, 53) })).length, 3, "shrink clamps the last page");
  assert.equal(taskRows(render({ ...props, pageKey: "other-project" }))[0].props["data-task-id"], sortedIds[0], "new scope resets the page");
});

test("unlinked approvals keep their own five-card pages, order, actions, and full total even without any task", () => {
  const renderTasks = mount("TaskCollection"), renderSessions = mount("AttentionSessionPage");
  const sessions = Array.from({ length: 13 }, (_, i) => ({ id: "s" + (13 - i), key: "req-" + i,
    canAct: true, headline: "Request " + i, kind: "approval" }));
  let selected = "";
  const props = { ...taskProps, unlinkedPending: sessions, openSession: (id) => { selected = id; } };
  let taskTree = renderTasks(props);
  const component = (tree) => nodes(tree).find((n) => n.type?.name === "AttentionSessionPage");
  assert.match(text(taskTree), /活跃会话待处理（13）/);
  const firstTask = taskRows(taskTree)[0].props["data-task-id"];
  let page = renderSessions(component(taskTree).props);
  const shown = [...approvals(page).map((n) => n.props.item)];
  assert.equal(shown.length, 5);
  label(page, "待处理会话下一页").props.onClick();
  // Paging tasks does not remount or rewind the session queue within a project.
  label(taskTree, "待处理下一页").props.onClick();
  taskTree = renderTasks(props);
  assert.notEqual(taskRows(taskTree)[0].props["data-task-id"], firstTask);
  page = renderSessions(component(taskTree).props);
  shown.push(...approvals(page).map((n) => n.props.item));
  assert.equal(approvals(page).length, 5);
  assert.match(text(label(page, "待处理会话分页")), /6–10 \/ 13/);
  label(page, "待处理会话下一页").props.onClick();
  const emptyTasks = renderTasks({ ...props, tasks: [] });
  assert.match(text(emptyTasks), /活跃会话待处理（13）/);
  assert.equal(label(emptyTasks, "待处理分页"), undefined);
  page = renderSessions(component(emptyTasks).props);
  const last = approvals(page);
  assert.equal(last.length, 3);
  assert.ok(label(page, "待处理会话下一页").props.disabled);
  shown.push(...last.map((n) => n.props.item));
  // The original carrier objects and explicit open action survive, rather than snapshots or new handlers.
  for (let i = 0; i < sessions.length; i++) assert.equal(shown[i], sessions[i]);
  last.at(-1).props.openSession(last.at(-1).props.item.id);
  assert.equal(selected, sessions.at(-1).id);
  const shrunk = renderSessions({ sessions: sessions.slice(0, 6), openSession: props.openSession });
  assert.match(text(label(shrunk, "待处理会话分页")), /6–6 \/ 6/);
  assert.equal(approvals(shrunk)[0].props.item, sessions[5]);
  const newScope = renderTasks({ ...props, pageKey: "another" });
  assert.notEqual(component(newScope).props.key, component(taskTree).props.key, "scope changes remount only that scope's queue");
});

test("keyboard paging at an endpoint returns focus to the available direction without stealing it from elsewhere", () => {
  const frames = [];
  const doc = { body: {}, activeElement: null };
  const render = mount("AttentionSessionPage", { document: doc, requestAnimationFrame: (fn) => frames.push(fn) });
  const sessions = Array.from({ length: 6 }, (_, i) => ({ id: "s" + i, headline: "Request" }));
  let focused = false;
  const other = { focus() { focused = true; } };
  const clicked = { parentElement: { isConnected: true, querySelector: () => other } };
  const event = { detail: 0, currentTarget: clicked };
  doc.activeElement = clicked;
  label(render({ sessions }), "待处理会话下一页").props.onClick(event);
  assert.ok(label(render({ sessions }), "待处理会话下一页").props.disabled);
  frames.shift()();
  assert.equal(focused, true);
  focused = false;
  label(render({ sessions }), "待处理会话上一页").props.onClick(event);
  doc.activeElement = {};
  frames.shift()();
  assert.equal(focused, false);
});


test("section headers keep scope totals across the page break and each card has one home", () => {
  const records = Array.from({length:57}, (_, i) => ({id:String(i).padStart(2,"0"), title:"Case "+i, status:"backlog"}));
  const signals = new Map(records.map((task, i) => [task.id, i === 0 ? {rank:3, kind:"due"} :
    i === 1 ? {rank:2, kind:"review"} : i === 2 ? {rank:1, kind:"waiting_user"} : {rank:1, kind:"issue"}]));
  const render = mount("TaskCollection");
  const props = {mode:"attention",tasks:records,signals,taskActions};
  const sections = tree => nodes(tree).filter(node => node.type==="section" && node.props.className==="sk-attention-section");
  const note = section => [section.props["aria-label"], text(nodes(section).find(node=>node.type==="h2")),taskRows(section).length];
  const pageOne=render(props), first=sections(pageOne);
  assert.deepEqual(first.map(note),[["等你回应","等你回应1",1],["问题与阻碍","问题与阻碍54",49]]);
  label(pageOne,"待处理下一页").props.onClick();
  const last=sections(render(props));
  assert.deepEqual(last.map(note),[["问题与阻碍","问题与阻碍54",5],["待核对的结果","待核对的结果1",1],["其他跟进","其他跟进1",1]]);
  assert.equal(new Set([...first,...last].flatMap(group=>taskRows(group).map(row=>row.props["data-task-id"]))).size,57);
});
