import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// The distributable modal, with deterministic host requests; no live sessions or local board.
const bundle = readFileSync(new URL("../client.js", import.meta.url), "utf8");
const script = new vm.Script(bundle.replace("return { apply, inject:", [
  "command = fixture.request; copyToClipboard = fixture.copy; useBodyScrollLock = () => {};",
  "useDialogFocus = (_, fn) => { fixture.escape = fn; }; return { NewTaskModal }; return { apply, inject:",
].join("\n")));
const idea = { id: "i", createdAt: "c", updatedAt: "r1", text: "Original\nLong note", done: false };
const find = (tree, fn) => {
  if (Array.isArray(tree)) return tree.map(x => find(x, fn)).find(Boolean);
  if (!tree || typeof tree !== "object") return undefined;
  return fn(tree) ? tree : find(tree.children, fn);
};
const btn = (view, text) => find(view, e => e.type === "button" && e.children.includes(text));
const title = view => find(view, n => n.type === "input" && n.props["data-sk-initial-focus"]);
const planning = view => find(view, n => n.type?.name === "TaskPlanningFields");
const click = node => { assert.ok(node && !node.props.disabled); return node.props.onClick(); };
const input = (node, value) => node.props.onChange({ target: { value } });
const error = (code, status, message = code) => Object.assign(new Error(message), { code, status });
function mount(opts = {}) {
  const slots = [], writes = [], copies = [], notifications = [];
  const openingIdea = Object.hasOwn(opts, "idea") ? opts.idea : idea;
  let i, layout, api, refreshes = 0, closes = 0, latest = openingIdea;
  const h = (type, props, ...children) => {
    if (props?.ref) props.ref.current ??= { focus() {}, select() { this.selected = true; } };
    return { type, props, children };
  };
  const React = { Component: class {}, createElement: h,
    useState(make) {
      const k = i++, s = slots[k] ??= { value: typeof make === "function" ? make() : make };
      return [s.value, set => { s.value = typeof set === "function" ? set(s.value) : set; }];
    },
    useId() { return "modal"; }, useRef(value) { return slots[i++] ??= { current: value }; },
    useMemo(make, deps) {
      const s = slots[i++] ??= {};
      if (!deps || !s.deps || deps.length !== s.deps.length || deps.some((v, k) => !Object.is(v, s.deps[k]))) {
        s.value = make(); s.deps = deps;
      }
      return s.value;
    },
    useLayoutEffect(fn, deps) {
      const s = slots[i++] ??= {};
      if (!s.deps || deps.some((v, k) => !Object.is(v, s.deps[k]))) { layout.push(fn); s.deps = deps; }
    },
  };
  const fixture = {
    request: async (op, payload) => { writes.push({ op, payload }); return opts.request ? opts.request() : { data: { id: "created" } }; },
    copy: async text => { copies.push(text); return opts.clipboard ?? true; },
  };
  script.runInNewContext({ fixture, window: { __ModuleLoader__: { load({ factory }) { api = factory(() => React); } } },
    document: { documentElement: { lang: "zh" } }, setTimeout, clearTimeout, URL });
  const view = () => {
    i = 0; layout = [];
    const node = api.NewTaskModal({ board: {}, idea: openingIdea, latestIdea: latest, ...opts.defaults, projects: ["p", "other", "custom-project"].map(id => ({ id, name: id })),
      workspaces: ["w", "other", "w3", "w4", "w5", "w6", "w7"].map(id => ({ id, title: id })), defaultWorkspaceId: "w",
      defaultProjectId: "p", sessionId: "s", onCreate: opts.onCreate || (() => {}),
      onIdeaRefresh: async () => { refreshes++; if (opts.refresh) latest = await opts.refresh(); },
      onClose: () => { closes++; }, pushToast: (msg, tone) => notifications.push({ msg, tone }) });
    for (const fn of layout) fn();
    return node;
  };
  return { view, writes, copies, notifications, fixture, latest: v => { latest = v; return view(); },
    get refreshes() { return refreshes; }, get closes() { return closes; } };
}

test("metadata-only updates use the live idea revision; pending submits freeze every input and deduplicate clicks", async () => {
  let finish;
  const f = mount({ request: () => new Promise(r => { finish = r; }) });
  input(title(f.view()), "Handwritten");
  planning(f.view()).props.update({ projectId: "other", dueDate: "2026-12-31", notes: "private\nnotes " });
  const old = btn(f.view(), "创建任务");
  const fresh = f.latest({ ...idea, pinned: true, updatedAt: "r2" });
  await click(old); assert.equal(f.writes.length, 0);
  const button = btn(fresh, "创建任务");
  const pending = click(button); await click(button);
  assert.ok(find(f.view(), n => n.type === "fieldset").props.disabled);
  assert.equal(f.writes.length, 1);
  const [{ op, payload }] = f.writes;
  assert.equal(op, "idea.promote"); assert.equal(payload.expectedUpdatedAt, "r2"); assert.equal(payload.title, "Handwritten");
  assert.equal(payload.notes, "private\nnotes "); assert.equal(payload.projectId, "other"); assert.equal(payload.dueDate, "2026-12-31");
  assert.equal(payload.workspaceId, "w"); assert.equal(payload.sessionId, "s");
  finish({ data: { id: "task" } }); await pending; await click(button); assert.equal(f.writes.length, 1);
});

test("initial and adopted idea titles stay within 80 UTF-16 units without splitting a pair", () => {
  const prefix = "测".repeat(79);
  const f = mount({ idea: { ...idea, text: prefix + "🎯\nMore" } });
  assert.equal(title(f.view()).props.value, prefix);
  const next = "a".repeat(78) + "🎯";
  click(btn(f.latest({ ...idea, updatedAt: "r2", text: next + "more" }), "采用新版便签"));
  assert.equal(title(f.view()).props.value, next);
  input(title(f.view()), "My title");
  click(btn(f.latest({ ...idea, updatedAt: "r3", text: prefix + "🌕" }), "采用新版便签"));
  assert.equal(title(f.view()).props.value, "My title");
});

test("only the exact reviewed version can promote; adopting text changes only untouched title/notes", async () => {
  for (const handTitle of [true, false]) {
    const f = mount();
    if (handTitle) input(title(f.view()), "Custom title");
    else planning(f.view()).props.update({ notes: "My note\n " });
    const goal = find(f.view(), n => n.props?.id?.endsWith("-goal-input")); input(goal, "Goal!");
    input(find(f.view(), n => n.props?.placeholder === "写下可检查的结果或验证步骤"), "Acceptance!");
    const r2 = f.latest({ ...idea, updatedAt: "r2", text: "New title\nNew note" });
    assert.ok(btn(r2, "创建任务").props.disabled);
    find(r2, n => n.props?.role === "dialog").props.onKeyDown({ ctrlKey: true, key: "Enter", preventDefault() {} });
    assert.equal(f.writes.length, 0);
    click(btn(r2, "采用新版便签"));
    const adopted = f.view();
    assert.equal(title(adopted).props.value, handTitle ? "Custom title" : "New title");
    assert.equal(planning(adopted).props.values.notes, handTitle ? "New title\nNew note" : "My note\n ");
    const oldSubmit = btn(adopted, "创建任务");
    const r3 = f.latest({ ...idea, updatedAt: "r3", text: "Third" });
    await click(oldSubmit); assert.equal(f.writes.length, 0);
    assert.ok(btn(r3, "创建任务").props.disabled);
    click(btn(r3, "保留当前任务草稿")); await click(btn(f.view(), "创建任务"));
    const p = f.writes[0].payload;
    assert.equal(p.expectedUpdatedAt, "r3"); assert.equal(p.goal, "Goal!"); assert.equal(p.acceptanceCriteria, "Acceptance!");
    assert.equal(p.notes, handTitle ? "New title\nNew note" : "My note\n "); assert.equal(p.title, handTitle ? "Custom title" : "New title");
  }
});

test("pinning after review does not reopen it, but reverting to the opening body after adoption does", async () => {
  for (const revert of [true, false]) {
    const f = mount();
    const changed = { ...idea, text: "New version", updatedAt: "r2" };
    click(btn(f.latest(changed), "采用新版便签"));
    const refreshed = f.latest({ ...changed, pinned: true, updatedAt: "r3" });
    assert.equal(btn(refreshed, "创建任务").props.disabled, false);
    if (revert) {
      const back = f.latest({ ...idea, updatedAt: "r4" });
      assert.ok(btn(back, "创建任务").props.disabled);
      assert.equal(title(back).props.value, "New version");
      click(btn(back, "保留当前任务草稿"));
    }
    await click(btn(f.view(), "创建任务"));
    assert.equal(f.writes[0].payload.expectedUpdatedAt, revert ? "r4" : "r3");
    assert.equal(f.writes[0].payload.notes, "New version");
  }
});

test("conflicts refresh without writing twice; a stale read can be refreshed, and unrelated busy errors stay retryable", async () => {
  for (const contention of [true, false]) {
    let attempt = 0, reads = 0;
    const f = mount({ request: async () => { if (++attempt === 1) throw error(contention ? "revision-conflict" : "busy", 409); return { data: {} }; },
      refresh: () => ++reads === 1 ? idea : { ...idea, updatedAt: "r2", pinned: true } });
    await click(btn(f.view(), "创建任务"));
    assert.equal(f.refreshes, 1); assert.equal(f.writes.length, 1);
    assert.equal(find(f.view(), n => n.type === "fieldset").props.disabled, false);
    if (contention) {
      assert.ok(btn(f.view(), "创建任务").props.disabled); await click(btn(f.view(), "刷新便签"));
      assert.equal(f.writes.length, 1);
    }
    await click(btn(f.view(), "创建任务"));
    assert.equal(f.writes[1].payload.expectedUpdatedAt, contention ? "r2" : "r1");
  }
});

test("missing/completed/replaced ideas never become duplicate tasks; recovery copies all fields and requires explicit discard", async () => {
  for (const mode of ["missing", "done", "replaced", "404"]) {
    const f = mount({ request: async () => { throw error("not-found", 404, "找不到该灵感便签"); }, clipboard: false });
    input(title(f.view()), "Custom title");
    planning(f.view()).props.update({ dueDate: "2027-01-01", notes: "mine  \nline two", projectId: "custom-project" });
    input(find(f.view(), n => n.props?.id?.endsWith("-goal-input")), "Fresh goal");
    input(find(f.view(), n => n.props?.placeholder === "写下可检查的结果或验证步骤"), "Fresh acceptance");
    if (mode === "404") await click(btn(f.view(), "创建任务"));
    else f.latest(mode === "missing" ? null : { ...idea, done: mode === "done", createdAt: mode === "replaced" ? "new" : "c" });
    const n = f.view(), text = find(n, x => x.props?.["aria-label"] === "未保存的任务草稿");
    assert.ok(text.props.readOnly); assert.ok(btn(n, "创建任务").props.disabled);
    for (const val of ["Custom title", "Fresh goal", "Fresh acceptance", "backlog", "P2", "\nw\n", "\ns", "custom-project", "2027-01-01", "mine  \nline two"]) assert.ok(text.props.value.includes(val), val);
    await click(btn(n, "复制完整草稿")); assert.deepEqual(f.copies, [text.props.value]); assert.ok(text.props.ref.current.selected);
    f.fixture.escape(); assert.equal(f.closes, 0);
    click(btn(f.view(), "放弃草稿并关闭")); click(btn(f.view(), "确认放弃草稿")); assert.equal(f.closes, 1);
    assert.equal(f.writes.length, mode === "404" ? 1 : 0); assert.ok(f.writes.every(w => w.op === "idea.promote"));
  }
});

test("all nine new-task fields protect a single edit; restoring the opening values dismisses without friction", () => {
  const fields = [
    ["title", (n, changed) => input(title(n), changed ? "revised" : "inline seed")],
    ["goal", (n, changed) => input(find(n, x => x.props?.id?.endsWith("-goal-input")), changed ? " goal " : "")],
    ["acceptance", (n, changed) => input(find(n, x => x.props?.id?.endsWith("-criteria-input")), changed ? " verify " : "")],
    ["status", (n, changed) => click(btn(n, changed ? "待办" : "进行中"))],
    ["priority", (n, changed) => click(btn(n, changed ? "紧急 P0" : "普通 P2"))],
    ["workspace", (n, changed) => input(find(n, x => x.props?.id?.endsWith("-workspace")), changed ? "w2" : "w")],
    ["project", (n, changed) => planning(n).props.update({ projectId: changed ? "p2" : "p" })],
    ["due date", (n, changed) => planning(n).props.update({ dueDate: changed ? "2027-01-01" : "" })],
    ["notes", (n, changed) => planning(n).props.update({ notes: changed ? "x\n " : "" })],
  ];
  for (const [label, change] of fields) {
    const f = mount({ idea: null, defaults: { defaultTitle: "inline seed", defaultStatus: "in_progress" } });
    change(f.view(), true);
    click(btn(f.view(), "取消"));
    assert.equal(f.closes, 0, label);
    assert.ok(btn(f.view(), "确认放弃草稿"), label);
    click(btn(f.view(), "继续编辑"));
    change(f.view(), false);
    click(btn(f.view(), "取消"));
    assert.equal(f.closes, 1, label);
    assert.deepEqual(f.writes, []);
  }
});

test("an active exit review cannot post an old submit, backdrop never discards, and only explicit discard closes", async () => {
  const f = mount({ idea: null, defaults: { defaultTitle: "seed" } });
  input(title(f.view()), "local");
  const form = f.view(), submit = btn(form, "创建任务");
  f.fixture.escape();
  await click(submit); // even a handler obtained before confirmation is blocked
  const confirmed = f.view();
  assert.ok(find(confirmed, n => n.type === "fieldset").props.disabled);
  const backdrop = {};
  confirmed.props.onMouseDown({ target: backdrop, currentTarget: backdrop, preventDefault() {} });
  assert.ok(btn(f.view(), "继续编辑"));
  assert.equal(f.closes, 0); assert.deepEqual(f.writes, []);
  f.fixture.escape(); // back to the original unsubmitted field
  assert.equal(title(f.view()).props.value, "local");
  click(btn(f.view(), "取消"));
  const discard = btn(f.view(), "确认放弃草稿");
  await click(discard); await click(discard);
  assert.equal(f.closes, 1); assert.deepEqual(f.writes, []);
});

test("a pending normal create ignores exit; a failed create retains the draft and can be retried", async () => {
  let reject, success = 0;
  const f = mount({ idea: null, defaults: { defaultTitle: "initial" },
    request: () => f.writes.length === 1 ? new Promise((_, fail) => { reject = fail; }) : { data: { id: "saved" } },
    onCreate: () => { success++; } });
  input(title(f.view()), "New title"); planning(f.view()).props.update({ notes: "Specific draft" });
  const pending = click(btn(f.view(), "创建任务"));
  f.view(); f.fixture.escape();
  assert.ok(!btn(f.view(), "确认放弃草稿")); assert.equal(f.closes, 0);
  // Legacy hosts may retry a diagnosed write rollback, never an unknown lost reply.
  reject(error("storage-unavailable", 503, "test service rejected the write")); await pending;
  click(btn(f.view(), "取消")); click(btn(f.view(), "继续编辑"));
  assert.equal(title(f.view()).props.value, "New title");
  assert.equal(planning(f.view()).props.values.notes, "Specific draft");
  await click(btn(f.view(), "创建任务"));
  assert.equal(success, 1); assert.equal(f.writes.length, 2);
  assert.ok(f.writes.every(w => w.op === "task.create" && w.payload.notes === "Specific draft"));
});
