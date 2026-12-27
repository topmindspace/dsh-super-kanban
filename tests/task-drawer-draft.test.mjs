import test from "node:test";
import assert from "node:assert/strict";
import { assembleClient } from "../scripts/build-client.mjs";
import { projectTaskText } from "../server/text-projection.mjs";
import vm from "node:vm";

// Use the shipped components and draft/patch logic. Only the host, clipboard and wall-clock
// DOM effects are replaced; the tests never contact a real DSH instance or persisted board.
const source = assembleClient();
const script = new vm.Script(source.replace("return { apply, inject:", [
  "command = fixture.command; copyToClipboard = fixture.copy;",
  "useDialogFocus = (_, escape) => { fixture.escape = escape; }; useBodyScrollLock = () => {};",
  "return { useBoardTaskDrawer, TaskDrawer, TaskSchedule }; return { apply, inject:",
].join("\n")));
const initial = { id: "a", createdAt: "2026-01-01", updatedAt: "rev-1", title: "Old", goal: "Goal",
  acceptanceCriteria: "Criteria", projectId: "p", notes: "Original note", dueDate: "2026-12-20",
  status: "in_progress", priority: "P2", progress: 25 };
const other = { ...initial, id: "b" };
const first = (node, predicate) => {
  if (Array.isArray(node)) return node.map(n => first(n, predicate)).find(Boolean);
  if (!node || typeof node !== "object") return null;
  return predicate(node) ? node : first(node.children, predicate);
};
const button = (node, label) => first(node, n => n.type === "button" && n.children.includes(label));
const field = (node, label) => first(node, n => n.props?.["aria-label"] === label);
const click = node => { assert.ok(node && !node.props.disabled); return node.props.onClick({ currentTarget: node }); };

function mount({ command = async () => {}, copy = async () => true, pager = {}, clock = Date } = {}) {
  const board = [], commands = [], copies = [], messages = [];
  let cells, pos, effects, drawer = [], mountedId, controller, api;
  const keep = (make) => cells[pos++] ??= make();
  const depsChanged = (before, after) => !before || !after || after.some((v, i) => !Object.is(v, before[i]));
  const React = {
    Component: class {}, Fragment: Symbol("Fragment"),
    createElement(type, props, ...children) {
      if (typeof type === "string" && props?.ref) props.ref.current ??= {
        focus() { this.focused = true; }, select() { this.selected = true; },
      };
      return { type, props, children };
    },
    useState(initial) {
      const c = keep(() => ({ value: typeof initial === "function" ? initial() : initial }));
      return [c.value, next => { c.value = typeof next === "function" ? next(c.value) : next; }];
    },
    useRef(current) { return keep(() => ({ current })); },
    useId() { return keep(() => "draft-title-" + pos); },
    useMemo(make, deps) {
      const c = keep(() => ({}));
      if (depsChanged(c.deps, deps)) { c.value = make(); c.deps = deps; }
      return c.value;
    },
    useCallback(fn, deps) {
      const c = keep(() => ({}));
      if (depsChanged(c.deps, deps)) { c.value = fn; c.deps = deps; }
      return c.value;
    },
    useEffect(fn, deps) {
      const c = keep(() => ({}));
      if (depsChanged(c.deps, deps)) { c.deps = deps; effects.push(fn); }
    },
    useLayoutEffect(fn, deps) { this.useEffect(fn, deps); },
  };
  function render(slots, fn) {
    cells = slots; pos = 0; effects = [];
    const value = fn();
    for (const effect of effects) effect();
    return value;
  }
  const fixture = {
    command(op, payload) { commands.push({ op, payload }); return command(); },
    copy(text) { copies.push(text); return copy(); },
  };
  const window = { __ModuleLoader__: { load({ factory }) { api = factory(() => React); } } };
  script.runInNewContext({ window, document: { documentElement: { lang: "zh" } }, fixture, setTimeout, clearTimeout, URL, Date: clock });
  const pushToast = (s, tone) => messages.push({ s, tone });
  let index = new Map([[initial.id, initial], [other.id, other]]);
  const select = () => { controller = render(board, () => api.useBoardTaskDrawer(pushToast, index)); return controller; };
  select().open("a", true);
  const paint = () => {
    const { task, missing } = select().resolve(index);
    if (!task) { mountedId = null; drawer = []; return null; }
    if (mountedId !== task.id) { mountedId = task.id; drawer = []; }
    return render(drawer, () => api.TaskDrawer({ task, tasks: [...index.values()], workspaces: [], projects: [], ...pager,
      missingSource: missing, onDraftStatus: controller.rememberDraft, onDiscardDraft: controller.discard,
      initialEditing: controller.edit, onClose: controller.close, onChanged: async () => {}, pushToast }));
  };
  const changeTitle = title => { field(paint(), "标题").props.onChange({ target: { value: title } }); return paint(); };
  const schedule = save => render([], () => api.TaskSchedule({ task: initial, save }));
  return { paint, schedule, changeTitle, fixture, commands, copies, messages, select, setIndex(tasks) { index = new Map(tasks.map(t => [t.id, t])); } };
}

test("drawer shortcuts resolve the local day on activation even without a midnight repaint", () => {
  let now = new Date(2030, 11, 31, 23, 59, 59).getTime();
  const f = mount({ clock: class extends Date { static now() { return now; } } });
  const submitted = [];
  const schedule = f.schedule(value => submitted.push(value));
  now += 2000;
  click(button(schedule, "今天"));
  click(button(schedule, "明天"));
  assert.deepEqual(submitted, ["2031-01-01", "2031-01-02"]);
});

test("edits compare the source values when two revisions have identical display text", () => {
  const f = mount();
  const before = { ...initial, goal: { text: "Original goal" } };
  const words = { Old: "Same", New: "Same", "Original goal": "Translated", Criteria: "Translated", "Original note": "Translated" };
  f.setIndex([projectTaskText(before, words)]);
  assert.equal(field(f.paint(), "标题").props.value, "Old");
  const fields = first(f.paint(), node => node.type?.name === "TaskPlanningFields");
  assert.equal(fields.props.values.notes, "Original note");
  assert.equal(fields.props.values.acceptanceCriteria, "Criteria");
  assert.equal(fields.props.values.goal, "Original goal");
  f.changeTitle("mine");
  f.setIndex([projectTaskText({ ...before, title: "New", updatedAt: "rev-2" }, words)]);
  f.paint();
  assert.equal(button(f.paint(), "保存").props.disabled, true);
});

test("dirty Escape/backdrop and incoming deep links keep the editor; explicit Save still uses the original revision", async () => {
  const f = mount(), title = "mine";
  f.changeTitle(title);
  f.fixture.escape();
  first(f.paint(), n => n.props?.className === "sk-mask").props.onClick();
  f.select().open("b"); f.select().open("a", false);
  assert.equal(f.select().id, "a"); assert.equal(f.select().edit, true);
  assert.equal(field(f.paint(), "标题").props.value, title);
  assert.deepEqual(f.commands, []);
  await click(button(f.paint(), "保存"));
  assert.equal(f.commands[0].op, "task.update");
  assert.equal(f.commands[0].payload.expectedUpdatedAt, "rev-1");
  assert.deepEqual(Object.keys(f.commands[0].payload.patch), ["title"]);
  assert.equal(f.commands[0].payload.patch.title, title);
  f.paint(); f.select().open("b");
  assert.equal(f.select().id, "b");
});

test("each conflict requires its own choice, fresh remote changes invalidate prior choices and old saves cannot write", async () => {
  const f = mount();
  const editor = tree => first(tree, n => n.type?.name === "TaskPlanningFields").props;
  const review = (tree, key) => first(tree, node => node.props?.["data-field"] === key);
  editor(f.changeTitle("My title")).update({notes:"My notes"});
  const oldSave = button(f.paint(), "保存");
  const remote = { ...initial, title:"Other title", notes:"Other notes", dueDate:"2027-02-02", updatedAt:"rev-2" };
  f.setIndex([remote]);
  f.paint();
  const conflict = f.paint();
  assert.equal(editor(conflict).values.dueDate, remote.dueDate);
  assert.ok(button(conflict, "保存").props.disabled);
  await click(oldSave);
  assert.equal(f.commands.length, 0);
  await click(button(review(conflict, "title"), "保留我的修改"));
  const single = f.paint();
  assert.ok(!review(single, "title"));
  assert.ok(review(single, "notes"));
  const staleChoice = button(review(single, "notes"), "采用最新值");
  f.setIndex([{ ...remote, updatedAt:"rev-3", title:"Third title", notes:"Third notes" }]);
  f.paint();
  await click(staleChoice);
  assert.ok(review(f.paint(), "title"));
  assert.equal(editor(f.paint()).values.notes, "My notes");
  await click(button(review(f.paint(), "title"), "保留我的修改"));
  await click(button(review(f.paint(), "notes"), "采用最新值"));
  assert.equal(editor(f.paint()).values.notes, "Third notes");
  await click(button(f.paint(), "保存"));
  assert.equal(f.commands.length, 1);
  assert.equal(f.commands[0].payload.expectedUpdatedAt, "rev-3");
  assert.deepEqual({ ...f.commands[0].payload.patch }, { title:"My title" });
});

test("cancel protects an edited task, Escape resumes it and discard invalidates stale Save callbacks", async () => {
  const f = mount();
  const dirty = f.changeTitle("Do not lose me");
  const save = button(dirty, "保存");
  click(button(dirty, "取消"));
  const leaving = f.paint();
  assert.ok(button(leaving, "继续编辑"));
  await click(save);
  await click(button(leaving, "复制完整草稿"));
  assert.match(f.copies[0], /Do not lose me/);
  f.fixture.escape();
  assert.equal(field(f.paint(), "标题").props.value, "Do not lose me");
  click(button(f.paint(), "取消"));
  click(button(f.paint(), "放弃修改"));
  await click(save);
  assert.ok(!field(f.paint(), "标题"));
  assert.deepEqual(f.commands, []);
});

test("a clean editor can Escape; a missing clean card never becomes a recovery draft", () => {
  const f = mount();
  f.paint(); f.fixture.escape();
  assert.equal(field(f.paint(), "标题"), undefined);
  f.fixture.escape();
  assert.equal(f.select().id, undefined);
  f.select().open("a"); f.paint(); f.setIndex([]);
  assert.equal(f.paint(), null);
  assert.deepEqual(f.commands, []);
});

test("quick status changes send only one write while its reviewed revision is pending", async () => {
  let finish;
  const f = mount({ command: () => new Promise(resolve => { finish = resolve; }) });
  click(button(f.paint(), "取消"));
  const picker = field(f.paint(), "状态");
  picker.props.onChange({ target: { value: "blocked" } });
  picker.props.onChange({ target: { value: "done" } });
  assert.equal(f.commands.length, 1);
  assert.equal(f.commands[0].op, "task.update");
  assert.equal(f.commands[0].payload.expectedUpdatedAt, "rev-1");
  assert.equal(f.commands[0].payload.patch.status, "blocked");
  assert.equal(field(f.paint(), "状态").props.disabled, true);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(!field(f.paint(), "状态").props.disabled);
});

test("delete, merge-away or ID reuse retains every field; copy failure permits manual copy; discard is explicit", async () => {
  for (const [sameId, clipboard] of [[false, true], [true, false]]) {
    const f = mount({ copy: async () => clipboard });
    const mine = " line 1\n我的草稿 🐈\n ", note = "notes\nwith blank lines\n\nend ";
    const edit = f.changeTitle(mine);
    first(edit, n => n.type?.name === "TaskPlanningFields").props.update({ notes: note });
    const oldSave = button(f.paint(), "保存");
    f.setIndex(sameId ? [{ ...initial, createdAt: "other-generation", title: "replacement" }] : [other]);
    const view = f.paint();
    assert.ok(first(view, n => n.props?.role === "alert"));
    assert.equal(button(view, "保存"), undefined);
    const area = field(view, "未保存的任务草稿");
    assert.equal(area.props.readOnly, true);
    for (const value of [mine, note, "Goal", "Criteria", "\np\n", "2026-12-20", "in_progress", "P2", "25"]) {
      assert.ok(area.props.value.includes(value), value);
    }
    await click(oldSave); // A handler captured before removal cannot submit to a replacement.
    f.fixture.escape();
    first(f.paint(), n => n.props?.className === "sk-mask").props.onClick();
    await click(button(f.paint(), "复制完整草稿"));
    assert.deepEqual(f.copies, [area.props.value]);
    if (!clipboard) assert.ok(area.props.ref.current.selected);
    f.setIndex([initial, other]); // Restoring this ID must not silently reattach a detached draft.
    f.select().open("b");
    assert.equal(field(f.paint(), "未保存的任务草稿").props.value, area.props.value);
    click(button(f.paint(), "放弃草稿并关闭"));
    assert.ok(button(f.paint(), "确认放弃草稿"));
    f.fixture.escape();
    assert.equal(button(f.paint(), "确认放弃草稿"), undefined);
    click(button(f.paint(), "放弃草稿并关闭"));
    click(button(f.paint(), "确认放弃草稿"));
    assert.equal(f.select().id, undefined);
    assert.equal(f.paint(), null); assert.deepEqual(f.commands, []);
    f.select().open("a", true);
    assert.equal(field(f.paint(), "标题").props.value, "Old");
  }
});

test("a missing-task response preserves the local draft before polling; a generic 404 does not mislabel it", async () => {
  for (const gone of [true, false]) {
    const f = mount({ command: async () => { throw Object.assign(new Error(gone ? "task-not-found" : "endpoint missing"), { status: 404 }); } });
    await click(button(f.changeTitle("pending change"), "保存"));
    if (gone) {
      assert.ok(field(f.paint(), "未保存的任务草稿").props.value.includes("pending change"));
      assert.equal(button(f.paint(), "保存"), undefined);
    } else {
      assert.equal(field(f.paint(), "标题").props.value, "pending change");
      assert.ok(button(f.paint(), "保存"));
    }
    assert.equal(f.commands.length, 1);
  }
});

test("an in-flight successful save cannot erase the recovery view after a newer removal", async () => {
  let acknowledge;
  const f = mount({ command: () => new Promise(resolve => { acknowledge = resolve; }) });
  const saving = click(button(f.changeTitle("in flight"), "保存"));
  f.setIndex([]); const area = field(f.paint(), "未保存的任务草稿");
  assert.ok(area.props.value.includes("in flight"));
  acknowledge(); await saving;
  assert.equal(field(f.paint(), "未保存的任务草稿").props.value, area.props.value);
  assert.ok(!f.messages.some(row => row.s === "已保存"));
});

test("a pending drawer save freezes all editable fields immediately and cannot be submitted twice", async () => {
  let release;
  const f = mount({ command: () => new Promise(resolve => { release = resolve; }) });
  const before = f.changeTitle("Submitted title");
  const submit = button(before, "保存"), oldTitle = field(before, "标题");
  const planning = first(before, node => node.type?.name === "TaskPlanningFields");
  planning.props.update({ notes: "Submitted note" });
  const pending = click(button(f.paint(), "保存"));
  // Stored handlers exercise the same turn before the disabled DOM can commit.
  oldTitle.props.onChange({ target: { value: "Never entered" } });
  planning.props.update({ notes: "Never entered" });
  const duplicate = click(submit);
  assert.equal(f.commands.length, 1);
  const current = f.paint();
  const fields = first(current, node => node.type === "fieldset" && node.props?.className === "sk-edit-fields");
  assert.ok(fields?.props.disabled);
  assert.equal(fields.props["aria-busy"], true);
  assert.equal(field(current, "标题").props.value, "Submitted title");
  assert.equal(first(current, node => node.type?.name === "TaskPlanningFields").props.values.notes, "Submitted note");
  assert.equal(button(current, "取消").props.disabled, true);
  assert.deepEqual({ ...f.commands[0].payload.patch }, { title: "Submitted title", notes: "Submitted note" });
  release(); await Promise.all([pending, duplicate]);
  assert.equal(field(f.paint(), "标题"), undefined);
});

test("a failed or conflicting pending drawer save unlocks every field and retains the retryable draft", async () => {
  for (const status of [409, 500]) {
    let reject;
    let count = 0;
    const f = mount({ command: () => ++count === 1 ? new Promise((_, no) => { reject = no; }) : Promise.resolve() });
    const before = f.changeTitle("Draft survives");
    first(before, node => node.type?.name === "TaskPlanningFields").props.update({ notes: "Unsaved private test note" });
    const pending = click(button(f.paint(), "保存"));
    reject(Object.assign(new Error("Synthetic conflict"), { status }));
    await pending;
    const retry = f.paint();
    const fields = first(retry, node => node.type === "fieldset" && node.props?.className === "sk-edit-fields");
    assert.ok(fields && !fields.props.disabled);
    assert.equal(field(retry, "标题").props.value, "Draft survives");
    assert.equal(first(retry, node => node.type?.name === "TaskPlanningFields").props.values.notes, "Unsaved private test note");
    await click(button(retry, "保存"));
    assert.equal(f.commands.length, 2);
    assert.deepEqual(f.commands[1].payload.patch, f.commands[0].payload.patch);
  }
});

function deletionMenu(f) {
  const action = tree => first(tree, node => node.type?.name === "QuickMenu")?.props.items.find(item => item.id === "delete-task");
  return {
    open() {
      first(f.paint(), node => node.type?.name === "QuickMenuButton" && node.props.label === "更多任务操作").props.onOpen({ trigger: {} });
      return action(f.paint());
    },
    row: () => action(f.paint()),
  };
}

test("drawer delete requires a fresh two-click review if the selected task changes; stale handles never send", async () => {
  const f = mount();
  click(button(f.paint(), "取消"));
  const menu = deletionMenu(f);
  await menu.open().run();
  const stale = menu.row();
  assert.equal(stale.label, "确认删除任务");
  f.setIndex([{ ...initial, title: "Updated elsewhere", updatedAt: "rev-2" }, other]);
  assert.equal(menu.row().label, "删除任务");
  await stale.run();
  assert.equal(f.commands.length, 0);
  assert.equal(menu.row().label, "删除任务");
  await menu.row().run();
  f.setIndex([{ ...initial, title: "Updated elsewhere", updatedAt: "rev-2" }, { ...other, updatedAt: "different" }]);
  const reviewed = menu.row();
  assert.equal(reviewed.label, "确认删除任务");
  await Promise.all([reviewed.run(), reviewed.run()]);
  assert.equal(f.commands.length, 1);
  assert.deepEqual({ ...f.commands[0].payload }, { id: "a", expectedCreatedAt: initial.createdAt, expectedUpdatedAt: "rev-2" });
});

test("drawer delete refuses missing revisions or an already closed review, and resets after a host conflict", async () => {
  const f = mount({ command: async () => { throw Object.assign(new Error("Synthetic remote edit"), { status: 409 }); } });
  click(button(f.paint(), "取消"));
  const menu = deletionMenu(f);
  f.setIndex([{ ...initial, updatedAt: null }, other]);
  await menu.open().run();
  await menu.row().run();
  assert.equal(f.commands.length, 0);
  f.setIndex([initial, other]);
  await menu.row().run();
  const stale = menu.row();
  first(f.paint(), node => node.type?.name === "QuickMenu").props.onClose();
  await stale.run();
  assert.equal(f.commands.length, 0);
  await menu.open().run(); await menu.row().run();
  assert.equal(f.commands.length, 1);
  assert.equal(menu.row().label, "删除任务");
});

test("drawer paging only handles unclaimed plain Alt+arrows within its own reading surface", () => {
  const opened = [], root = {}, nested = {};
  const f = mount({ pager: { prevTaskId: "before", nextTaskId: "after", onOpenTask: id => opened.push(id) } });
  f.select().open("a", false);
  const handler = first(f.paint(), n => n.props?.role === "dialog").props.onKeyDown;
  const element = (reader = root) => ({ closest: selector => selector.includes('[role="dialog"]') ? reader : null });
  const key = (overrides = {}) => {
    let prevented = false;
    handler({ target: element(), currentTarget: root, key: "ArrowDown", altKey: true,
      preventDefault() { prevented = true; }, ...overrides });
    return prevented;
  };
  for (const props of [{ altKey: false }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true },
    { defaultPrevented: true }, { nativeEvent: { isComposing: true } }, { key: "ArrowLeft" },
    { target: element(nested) }, { target: { ...element(), isContentEditable: true } }]) assert.equal(key(props), false);
  assert.deepEqual(opened, []);
  assert.equal(key(), true); assert.equal(key({ key: "ArrowUp" }), true);
  assert.deepEqual(opened, ["after", "before"]); assert.deepEqual(f.commands, []);
});

test("unsubmitted issue owns its card incarnation: guarded navigation, replacement recovery and no late-write erasure", async () => {
  const send = Promise.withResolvers();
  const f = mount({ command: () => send.promise });
  const editor = tree => first(tree, n => n.type?.name === "TaskIssues").props;
  editor(f.paint()).change("原卡的第一个问题");
  const old = editor(f.paint()), held = old.submit("原卡的第一个问题", false);
  old.submit("重复请求", false);
  const next = "输入中的另一个问题  ";
  editor(f.paint()).change(next); f.paint();
  f.select().open("b"); assert.equal(f.select().id, "a");
  f.setIndex([{ ...initial, createdAt:"different-incarnation" }, other]);
  const recovery = () => field(f.paint(), "未保存的任务草稿").props.value;
  assert.ok(recovery().endsWith("未添加的问题\n" + next));
  send.resolve(); await held;
  assert.ok(recovery().endsWith("未添加的问题\n" + next));
  await old.submit("旧处理器不能写到替身", false);
  assert.equal(f.commands.length, 1); assert.equal(f.commands[0].op, "task.issue");
});
