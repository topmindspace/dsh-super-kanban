import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { boundedTodoProgress } from "../server/todo-progress.mjs";
import { currentAcceptanceReceipt } from "../server/acceptance.mjs";

const source = (name) => fs.readFileSync(new URL("../client/" + name, import.meta.url), "utf8");
const t = (key, values = []) => key.replace(/\{(\d+)\}/g, (_, index) => values[index]);
const task = (i, extra) => ({ id: "t" + String(i).padStart(4, "0"), title: "Task " + i, status: "backlog", ...extra });
const fixtures = (n) => Array.from({ length: n }, (_, i) => task(i));
const h = (type, props, ...children) => ({ type, props: props || {}, children });
function nodes(tree) {
  return Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === "object" ? [tree, ...nodes(tree.children)] : [];
}
function text(tree) {
  return Array.isArray(tree) ? tree.map(text).join("") : tree && typeof tree === "object" ? text(tree.children) : String(tree ?? "");
}

// The unbundled UI uses the host's React. Exercise its actual view, event
// handlers, state and effects here without a browser or third-party dependencies.
function harness(globals = {}) {
  let cursor = 0;
  const cells = [];
  let pending = [];
  const effect = (fn, deps) => {
    const i = cursor++;
    if (cells[i] && deps.every((value, j) => Object.is(value, cells[i].deps[j]))) return;
    pending.push(() => {
      cells[i]?.dispose?.();
      cells[i] = { deps, dispose: fn() };
    });
  };
  const React = {
    useState(initial) {
      const i = cursor++;
      if (!(i in cells)) cells[i] = typeof initial === "function" ? initial() : initial;
      return [cells[i], (value) => { cells[i] = typeof value === "function" ? value(cells[i]) : value; }];
    },
    useRef(initial) { const i = cursor++; return cells[i] ||= { current: initial }; },
    useEffect: effect, useLayoutEffect: effect, useMemo: (fn) => fn(),
  };
  const ctx = vm.createContext({
    boundedTodoProgress,
    React, h, t, activeLanguage: () => "zh", VIEW_MODES: { list: "列表", schedule: "日程", hierarchy: "层级" },
    cx: (...classes) => classes.filter(Boolean).join(" "), Icon: () => null, OptionPills: () => null, SessionStateBadge: () => null,
    compareTasks: (a, b) => a.id.localeCompare(b.id), localDateKey: () => "2026-12-09",
    taskSchedule: (list) => ({ today: list.filter((item) => item.dueDate), undated: list.filter((item) => !item.dueDate) }),
    statusOf: (item) => item.status, progressOf: (item) => item.progress, isAccepted: task => Boolean(currentAcceptanceReceipt(task)),
    STATUS_ORDER: ["backlog"], PRIORITY_ORDER: ["P2"], priorityOption: value => value, STATUS_META: { backlog: { label: "待办" }, done:{label:"完成"} },
    goalInfoOf: () => null, artifactsOf: () => [], primaryArtifactOf: () => null, sessionContextOf: () => ({}),
    taskRunningLabel: () => "", taskScopeLabel: () => "", taskProgressLabel: () => "",
    subtasksOf: (task) => task.subtasks || [], pct: v => v == null ? null : Number(v),
    hasPendingSessionTurn: task => Boolean(task.sessionContext?.pendingUserSeq),
    canAcceptTask: task => !task.archived && Boolean(task.acceptanceCriteria),
    unfinishedSubtasks: () => 0, dueLabel: () => "", renderPendingInteractions: () => null,
    ...globals,
  });
  vm.runInContext([source("task-signal.js"), source("native-schedules.js"), source("task-views.js"), source("board-page.js")].join("\n"), ctx);
  return {
    ctx, render(fn) {
      cursor = 0;
      const out = fn();
      const effects = pending; pending = [];
      for (const run of effects) run();
      return out;
    },
    dispose() { for (const cell of cells) cell?.dispose?.(); },
  };
}
function view(props, globals) {
  const hooks = harness(globals);
  return (overrides) => hooks.render(() => hooks.ctx.TaskCollection({
    mode: "list", signals: new Map(), taskActions: { handlers: () => ({}), button: () => null }, ...props, ...overrides,
  }));
}
const rows = (tree) => nodes(tree).filter((node) => node.type === "li" && node.props.className === "sk-task-row");
const get = (tree, label) => {
  const found = nodes(tree).find((node) => node.props["aria-label"] === label);
  assert.ok(found, label); return found;
};

test("project priority list keeps the actionable item first and excludes done and archived cards", () => {
  const { ctx } = harness();
  vm.runInContext(source("today.js"), ctx);
  const tasks = [task(0), task(1, { pinned: true }), task(2, { priority: "P0", archived: true }),
    task(3, { pinned: true, status: "done" }), task(4, { priority: "P1" })];
  const signals = new Map([[tasks[4].id, { rank: 1 }]]);
  const result = ctx.taskCollectionRows(tasks, "flat", "priority", signals, Date.now());
  assert.deepEqual(result.rows.map(row => row.id), [tasks[4].id, tasks[1].id]);
});

test("1,000 list rows page without breaking cross-page selection, ranges, search scope or total counts", () => {
  const tasks = fixtures(1000), render = view({ tasks });
  let tree = render();
  assert.equal(rows(tree).length, 50);
  assert.match(text(get(tree, "列表分页")), /1–50 \/ 1000/);
  get(tree, "选择 Task 0").props.onChange({ target: { checked: true } });
  get(tree, "列表下一页").props.onClick();
  tree = render();
  assert.equal(rows(tree).length, 50);
  get(tree, "选择 Task 50").props.onChange({ target: { checked: true } });
  tree = render();
  assert.match(text(get(tree, "批量操作")), /取消选择 2 项/);
  get(tree, "列表上一页").props.onClick();
  tree = render();
  assert.equal(get(tree, "选择 Task 0").props.checked, true);
  get(tree, "选择 Task 1").props.onChange({ nativeEvent: { shiftKey: true }, target: { checked: true } });
  tree = render();
  assert.match(text(get(tree, "批量操作")), /取消选择 51 项/);
  get(tree, "列表下一页").props.onClick();
  const filtered = render({ tasks: tasks.slice(-3), pageKey: "search:tail" });
  assert.equal(rows(filtered).length, 3);
  assert.ok(get(filtered, "选择 Task 999"));
  assert.equal(nodes(filtered).filter((node) => node.type === "nav").length, 0);
});

test("hierarchy window spans workspaces, preserves depth and off-page parent, and skips collapsed rows", () => {
  const tasks = fixtures(1000).map((item, i) => ({ ...item, workspaceId: i < 51 ? "a" : "b",
    workspaceTitle: i < 51 ? "Alpha" : "Beta",
    relations: i && i < 51 ? [{ type: "parent", taskId: "t0000" }] : [] }));
  const render = view({ tasks, listGroup: "hierarchy" });
  let tree = render();
  assert.equal(rows(tree).length, 50);
  assert.match(text(nodes(tree).find((n) => n.type === "summary")), /Alpha51/);
  get(tree, "层级下一页").props.onClick();
  tree = render();
  assert.equal(rows(tree).length, 50);
  assert.match(text(rows(tree)[0]), /父任务: Task 0/);
  assert.equal(rows(tree)[0].props.style["--sk-depth"], 1);
  assert.match(text(nodes(tree).filter((n) => n.type === "summary")), /Alpha51Beta949/);
  get(tree, "层级上一页").props.onClick();
  tree = render();
  nodes(tree).find((n) => n.type === "details").props.onToggle({ currentTarget: { open: false } });
  tree = render();
  const sections = nodes(tree).filter((n) => n.type === "details");
  assert.equal(sections[0].props.open, false);
  assert.equal(rows(sections[0]).length, 0);
  assert.equal(rows(sections[1]).length, 49);
  assert.match(text(sections[1]), /Task 51/);
});

test("schedule window is shared, even with the undated group expanded", () => {
  const tasks = fixtures(1000).map((item, i) => ({ ...item, dueDate: i < 7 ? "2026-12-09" : "" }));
  const render = view({ tasks, listGroup: "schedule" });
  let tree = render();
  assert.equal(rows(tree).length, 7);
  const undated = nodes(tree).find((n) => n.type === "details");
  assert.match(text(undated), /未设到期日993/);
  undated.props.onToggle({ currentTarget: { open: true } });
  tree = render();
  assert.equal(rows(tree).length, 50);
  assert.match(text(get(tree, "日程分页")), /1–50 \/ 1000/);
  get(tree, "日程下一页").props.onClick();
  tree = render();
  assert.equal(rows(tree).length, 50);
  assert.match(text(rows(tree)[0]), /Task 50/);
  assert.equal(nodes(tree).find((n) => n.type === "details").props.open, true);
});

test("one timer expires a 1,000-card batch, extends only refreshed cards and cleans up on leaving the board", () => {
  let now = 0, nextTimer = 0, scheduled = 0;
  const timers = new Map();
  const hooks = harness({ performance: { now: () => now }, setTimeout(fn, delay) {
    scheduled++;
    timers.set(++nextTimer, { at: now + delay, fn });
    return nextTimer;
  }, clearTimeout(id) { timers.delete(id); } });
  const advance = (value) => {
    now = value;
    for (const [id, timer] of timers) if (timer.at <= value) { timers.delete(id); timer.fn(); }
  };
  let tasks = fixtures(1000);
  const render = (ready = true) => hooks.render(() => hooks.ctx.useTaskChangeHighlights(tasks, ready));
  assert.equal(Object.keys(render()).length, 0);
  tasks = tasks.map((item) => ({ ...item, progress: 10 }));
  render();
  assert.equal(Object.keys(render()).length, 1000);
  assert.equal(scheduled, 1); assert.equal(timers.size, 1);
  advance(600);
  tasks = tasks.map((item, i) => i ? item : { ...item, progress: 20 });
  render();
  assert.equal(scheduled, 1);
  advance(1800);
  assert.deepEqual(Object.keys(render()), ["t0000"]); assert.equal(timers.size, 1);
  advance(2400);
  assert.equal(Object.keys(render()).length, 0); assert.equal(timers.size, 0);
  tasks = tasks.map((item) => ({ ...item, progress: 50 }));
  render();
  assert.equal(timers.size, 1);
  render(false); assert.equal(timers.size, 0);
  tasks = [...tasks, task(1000)];
  assert.equal(Object.keys(render(false)).length, 0);
  render(); assert.equal(Object.keys(render()).length, 0); assert.equal(timers.size, 0);
  hooks.dispose();
});

function batchView(items, fail, projects = []) {
  const calls = [], notices = [];
  let refreshes = 0;
  let tasks = items;
  const render = view({ projects, pushToast: (message) => notices.push(message), reload: async () => { refreshes++; } }, {
    command: async (op, payload) => {
      calls.push(JSON.parse(JSON.stringify({ op, payload })));
      if (fail) throw fail;
      return { data: { count: payload.ids.length } };
    },
  });
  const tree = () => render({ tasks });
  const button = (label) => nodes(tree()).find(n => n.type === "button" && text(n) === label);
  return { tree, button, calls, notices, refreshes: () => refreshes, setTasks: value => { tasks = value; },
    check: (i, checked = true) => get(tree(), "选择 Task " + i).props.onChange({ target: { checked } }),
    click: label => { const b = button(label); assert.ok(b, label); b.props.onClick(); },
    choose: (label, value) => {
      const control = nodes(tree()).find(n => n.props.label === label || n.props["aria-label"] === label);
      assert.ok(control, label);
      control.props.onChange(control.type === "select" ? { target: { value } } : value);
    },
  };
}

test("select page adds and removes that page only, never replacing a later selection or exceeding 200", () => {
  const v = batchView(fixtures(260));
  const page = count => {
    for (let i = 0; i < Math.abs(count); i++)
      get(v.tree(), count > 0 ? "列表下一页" : "列表上一页").props.onClick();
  };
  page(4);
  v.check(202);
  assert.ok(!v.button("选择前 200 项"));
  page(-4);
  assert.ok(!v.button("选择前 200 项"));
  v.click("选择本页");
  assert.match(text(v.tree()), /其中 1 项在其他页/);
  v.click("取消本页选择");
  assert.ok(v.button("取消选择 1 项"));
  for (let n = 0; n < 3; n++) { v.click("选择本页"); page(1); }
  v.click("再选本页 49 项");
  assert.ok(v.button("取消选择 200 项"));
  assert.equal(get(v.tree(), "选择 Task 199").props.checked, false);
  page(1);
  assert.equal(get(v.tree(), "选择 Task 202").props.checked, true);
  assert.equal(v.calls.length, 0);
});

test("mixed archive selection only targets cards that change, never offering an unverified undo", async () => {
  const tasks = fixtures(2).map((row, n) => ({ ...row, createdAt: "c" + n, archived: n === 1, updatedAt: "v" + n }));
  for (const [action, index] of [["归档 1 项", 0], ["恢复 1 项", 1]]) {
    const v = batchView(tasks);
    v.check(0); v.check(1); v.click(action);
    await new Promise(setImmediate);
    assert.deepEqual(v.calls[0].payload.ids, [tasks[index].id]);
    assert.equal(typeof v.notices.at(-1), "string");
  }
  const { batchArchiveUndoPayload } = harness().ctx;
  const receipt = { id: tasks[0].id, createdAt: "c0", updatedAt: "after" };
  const resolve = row => batchArchiveUndoPayload([tasks[0]], { count: 1, archivedTasks: [row] });
  assert.equal(resolve({ ...receipt, id: tasks[1].id }), null);
  assert.equal(resolve({ ...receipt, createdAt: "other" }), null);
  assert.equal(resolve({ ...receipt, updatedAt: "v0" }), null);
  assert.deepEqual(JSON.parse(JSON.stringify(resolve(receipt))), { ids: ["t0000"], archived: false,
    revisions: { t0000: "after" }, expectedCreatedAts: { t0000: "c0" } });
});

test("a live edit or a changed selection cancels the reviewed delete, but unrelated edits do not", async () => {
  const tasks = fixtures(3).map((t, i) => ({ ...t, updatedAt: "original-" + i }));
  const v = batchView(tasks);
  v.check(0); v.check(1); v.click("删除");
  assert.ok(v.button("确认删除 2 项"));
  v.setTasks(tasks.map((task, i) => i === 2 ? { ...task, updatedAt: "other-edit" } : task));
  assert.ok(v.button("确认删除 2 项"));
  v.setTasks(tasks.map((task, i) => i === 1 ? { ...task, updatedAt: "accepted", title: "Changed" } : task));
  assert.ok(!v.button("确认删除 2 项"));
  assert.equal(v.calls.length, 0);
  assert.ok(v.notices.some(note => note.includes("未执行删除")));
  v.click("删除"); v.check(0, false);
  assert.ok(!v.button("确认删除 1 项"));
  v.check(0); v.click("删除");
  assert.equal(v.calls.length, 0);
  v.click("确认删除 2 项");
  await new Promise(setImmediate);
  assert.deepEqual(v.calls, [{ op: "task.batch", payload: {
    delete: true, includeDeleteReceipt: true, ids: ["t0000", "t0001"], expectedCreatedAts: { t0000: null, t0001: null }, revisions: { t0000: "original-0", t0001: "accepted" },
  } }]);
});

test("server revision conflict keeps the selection, reloads, and requires a fresh first click", async () => {
  const tasks = fixtures(2).map((task, i) => ({ ...task, updatedAt: "reviewed-" + i }));
  const v = batchView(tasks, Object.assign(new Error("stale"), { code: "revision-conflict", status: 409 }));
  v.check(0); v.check(1); v.click("删除"); v.click("确认删除 2 项");
  await new Promise(setImmediate);
  assert.deepEqual(v.calls[0].payload.revisions, { t0000: "reviewed-0", t0001: "reviewed-1" });
  assert.equal(v.refreshes(), 1); assert.match(v.notices.at(-1), /未执行删除/);
  assert.equal(get(v.tree(), "选择 Task 0").props.checked, true);
  assert.ok(!v.button("确认删除 2 项"));
  v.click("删除");
  assert.equal(v.calls.length, 1);
});

test("a popped-out task or a legacy card without a revision cannot silently downgrade to an IDs-only delete", () => {
  const tasks = fixtures(3).map((task, i) => ({ ...task, updatedAt: "v" + i }));
  const v = batchView(tasks);
  v.check(0); v.check(1); v.click("删除");
  v.setTasks(tasks.slice(1));
  assert.ok(!v.button("确认删除 1 项"));
  v.setTasks([{ ...tasks[1], updatedAt: undefined }]);
  v.click("删除");
  assert.ok(!v.button("确认删除 1 项"));
  assert.match(v.notices.at(-1), /缺少可核对的版本/);
  assert.deepEqual(v.calls, []);
});

test("every list batch action sends every displayed revision and refuses missing or blank revisions", async () => {
  const projects = Array.from({ length: 5 }, (_, n) => ({ id: "p" + n, name: "Project " + n }));
  for (const [trigger, patch, options = {}] of [
    [v => v.choose("批量状态", "backlog"), { status: "backlog" }],
    [v => v.choose("批量优先级", "P2"), { priority: "P2" }],
    [v => v.choose("批量归属项目", "p0"), { projectId: "p0" }, { projects: projects.slice(0, 1) }],
    [v => v.choose("批量归属项目", "__none"), { projectId: null }, { projects }],
    [v => v.click("归档"), { archived: true, includeArchiveReceipt: true }],
    [v => v.click("恢复"), { archived: false }, { archived: true }],
    [v => v.click("批量验收"), { accept: true }],
  ]) {
    const tasks = fixtures(3).map((task, i) => ({ ...task, updatedAt: "rendered-" + i, archived: options.archived === true,
      ...(patch.accept ? { acceptanceCriteria: "Review the deliverable" } : {}) }));
    const v = batchView(tasks, null, options.projects);
    v.check(0); v.check(1);
    // A change that is already visible before an ordinary one-click action
    // belongs in its guard. An unselected card must never join the request.
    const displayed = tasks.map((task, i) => i === 1 ? { ...task, updatedAt: "already-visible" } : task);
    v.setTasks(displayed);
    trigger(v);
    await new Promise(setImmediate);
    assert.deepEqual(v.calls, [{ op: "task.batch", payload: {
      ...patch, ids: ["t0000", "t0001"], expectedCreatedAts: { t0000: null, t0001: null }, revisions: { t0000: "rendered-0", t0001: "already-visible" },
    } }]);
    assert.equal(get(v.tree(), "选择 Task 0").props.checked, false);
    for (const invalid of [undefined, null, "", "  "]) {
      const unsafe = batchView(tasks.map((item, i) => i === 1 ? { ...item, updatedAt: invalid } : item), null, options.projects);
      unsafe.check(0); unsafe.check(1); trigger(unsafe);
      assert.deepEqual(unsafe.calls, []);
      assert.match(unsafe.notices.at(-1), /缺少可核对的版本/);
      assert.equal(get(unsafe.tree(), "选择 Task 0").props.checked, true);
    }
  }
});

test("batch acceptance sends the creation stamp of each selected task alongside its revision", async () => {
  const v = batchView(fixtures(3).map((row, index) => ({ ...row, acceptanceCriteria: "Check",
    updatedAt: "revision", createdAt: "created-" + index })));
  v.check(0); v.check(1); v.click("批量验收");
  await new Promise(setImmediate);
  assert.deepEqual(v.calls[0].payload.expectedCreatedAts, { t0000: "created-0", t0001: "created-1" });
});

test("ordinary list actions retain selection after a conflict or removal and never retry automatically", async () => {
  for (const [code, status] of [["revision-conflict", 409], ["not-found", 404]]) {
    const tasks = fixtures(3).map((task, i) => ({ ...task, updatedAt: "initial-" + i }));
    const v = batchView(tasks, Object.assign(new Error("stale"), { code, status }));
    v.check(0); v.check(1); v.choose("批量优先级", "P2");
    await new Promise(setImmediate);
    assert.equal(v.refreshes(), 1);
    assert.match(v.notices.at(-1), /未执行批量操作/);
    if (status === 404) v.setTasks(tasks.slice(0, 1));
    else v.setTasks(tasks.map((task, i) => i === 1 ? { ...task, updatedAt: "changed" } : task));
    assert.equal(get(v.tree(), "选择 Task 0").props.checked, true);
    assert.ok(v.button(status === 404 ? "取消选择 1 项" : "取消选择 2 项"));
    assert.equal(v.calls.length, 1);
  }
  const tasks = fixtures(2).map((task, i) => ({ ...task, updatedAt: "initial-" + i }));
  const validation = batchView(tasks, Object.assign(new Error("请先恢复归档任务"), { code: "busy", status: 409 }));
  validation.check(0); validation.check(1); validation.choose("批量优先级", "P2");
  await new Promise(setImmediate);
  assert.equal(validation.notices.at(-1), "请先恢复归档任务", "unrelated host errors keep their actionable explanation");
});

test("schedule buttons use the click time's local calendar across DST and an idle board crossing midnight", () => {
  const previous = process.env.TZ;
  process.env.TZ = "America/New_York";
  try {
    let clock = Date.parse("2026-03-07T23:30:00-05:00");
    class Clock extends Date { static now() { return clock; } }
    const writes = [];
    const render = view({ mode:"list", listGroup:"schedule", tasks:[task(1)], onSetDueDate:(id,date) => writes.push([id,date]) },
      { Date:Clock, localDateKey:at => new Intl.DateTimeFormat("en-CA", {year:"numeric",month:"2-digit",day:"2-digit"}).format(at) });
    const tree = render();
    const button = label => nodes(tree).find(n => n.type === "button" && text(n) === label).props.onClick();
    button("设明天"); // 23-hour spring-forward day.
    clock = Date.parse("2026-11-01T00:30:00-04:00");
    button("设明天"); // 25-hour fall-back day, still using the original rendered controls.
    clock = Date.parse("2026-11-02T00:01:00-05:00"); button("设今天");
    assert.deepEqual(writes, [["t0001","2026-03-08"],["t0001","2026-11-02"],["t0001","2026-11-02"]]);
  } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});


test("batch acceptance includes manually completed work but never re-accepts an existing receipt or falls back on old hosts", async () => {
  const tasks = fixtures(3).map((task,i) => ({ ...task, status:"done", completionBasis:"user", updatedAt:"r"+i,
    acceptanceCriteria:"Review report", ...(i === 1 ? { acceptedAt:"2026-09-10T08:00:00.000Z" } : {}) }));
  for (const stale of [false,true]) {
    const v = batchView(tasks, stale ? Object.assign(new Error("unknown op"), {code:"unknown-op",status:400}) : null);
    v.check(0); v.check(1); v.click("批量验收");
    await new Promise(setImmediate);
    assert.deepEqual(v.calls, [{op:"task.confirmCompleted",payload:{accept:true,ids:["t0000"],expectedCreatedAts:{t0000:null},revisions:{t0000:"r0"}}}]);
    assert.equal(get(v.tree(),"选择 Task 0").props.checked, stale);
    if (stale) assert.match(v.notices.at(-1), /不能记录这次验收/);
  }
});
