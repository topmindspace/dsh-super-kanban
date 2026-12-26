import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = ["transcript-review.js", "projects.js"]
  .map(name => readFileSync(new URL("../client/" + name, import.meta.url), "utf8")).join("\n");
const tick = () => new Promise(setImmediate);
const noop = () => {};
const translate = (s, args) => s.replace(/\{(\d+)\}/g, (_, i) => args?.[i] ?? "");
const scope = "project:demo", tool = "opencode", directory = "/synthetic/project";
const row = (id) => ({ tool, directory, nativeId: id, title: id, at: Date.UTC(2026, 0, 1) });
function* walk(value) {
  if (Array.isArray(value)) { for (const node of value) yield* walk(node); }
  else if (value && typeof value === "object") { yield value; yield* walk(value.children); }
}

// Exercise the actual dialog with deterministic host reads, React hook state and
// keyboard focus. No real source/index, browser session or persisted board.
function mount(initial = {}, ignored = []) {
  const cells = [], jobs = [], doc = { activeElement: null };
  const props = { initial: { scope, tool, directory, ...initial }, connections: [{ scope, tool, directory, ignored }],
    projects: [{ id: "demo", name: "Demo" }], workspaces: [], tasks: [{ id: "task", title: "Task", projectId: "demo" }],
    onChanged: async () => {}, onBoard: noop, onOpen: noop, onClose: noop };
  let index = 0, effects, layout, root, liveRefs = new Set();
  const effect = (queue, fn, deps) => {
    const cell = index++;
    if (!(cell in cells) || deps.some((v, i) => v !== cells[cell][i])) { cells[cell] = deps; queue.push(fn); }
  };
  const React = {
    useState(seed) {
      const n = index++;
      if (!(n in cells)) cells[n] = typeof seed === "function" ? seed() : seed;
      return [cells[n], x => { cells[n] = typeof x === "function" ? x(cells[n]) : x; }];
    },
    useRef(current) { return this.useState(() => ({ current }))[0]; },
    useId() { return this.useState("title")[0]; },
    useEffect(fn, deps) { effect(effects, fn, deps); }, useLayoutEffect(fn, deps) { effect(layout, fn, deps); },
  };
  const ctx = vm.createContext({ React, h: (type, props, ...children) => ({ type, props: props || {}, children }),
    cx: (...x) => x.filter(Boolean).join(" "), t: translate, useTopLayerPopover: noop, useDialogFocus: noop, useBodyScrollLock: noop,
    sourceDirectoryKey: (x) => x, matchingSourceWorkspaces: () => [], taskPickerOptions: () => ({ options: [] }),
    displayLocale: () => "en", toolNameOf: x => x, TOOL_NAMES: { opencode: "OpenCode" }, Icon: noop, OptionPills: noop,
    TEXT_LIMITS: { projectName: 60 }, command(op, params) {
      const deferred = Promise.withResolvers();
      jobs.push({ op, params: structuredClone(params), fail: deferred.reject, ok: (data) => deferred.resolve({ data }) });
      return deferred.promise;
    } });
  const dialog = vm.runInContext(source + "\nLocalSourcesDialog", ctx);
  const paint = () => {
    index = 0; effects = []; layout = []; root = dialog(props);
    const refs = new Set();
    for (const node of walk(root)) {
      const ref = node.props.ref;
      if (!ref) continue;
      refs.add(ref);
      ref.current ||= { isConnected: true, closest: () => null, ownerDocument: doc, scrollIntoView() {},
        focus() { doc.activeElement = this; } };
      ref.current.label = node.props["aria-label"] || node.children[0];
    }
    for (const old of liveRefs) if (!refs.has(old)) {
      if (old.current) old.current.isConnected = false;
      old.current = null;
    }
    liveRefs = refs;
    for (const fn of [...layout, ...effects]) fn();
  };
  const find = (fn) => [...walk(root)].find(fn);
  const button = (name) => find(n => n.type === "button" && n.children[0] === name);
  const click = (name) => {
    const b = button(name); assert.ok(b && !b.props.disabled, "action available: " + name);
    if (b.props.ref?.current) b.props.ref.current.focus();
    return b.props.onClick();
  };
  const rows = () => [...walk(root)].filter(n => n.props.className === "sk-source-row").map(n => n.children[0].children[0]);
  const last = () => jobs.at(-1);
  const accept = async (data) => { last().ok(data); await tick(); paint(); };
  const fail = async (message = "fixture read unavailable") => {
    last().fail(Object.assign(new Error(message), { status: 409 })); await tick(); paint();
  };
  const search = (query) => {
    find(n => n.props["aria-label"] === "搜索会话").props.onChange({ target: { value: query } }); paint();
    find(n => n.type === "form").props.onSubmit({ preventDefault() {} }); paint();
  };
  paint();
  return { props, jobs, doc, paint, find, button, click, rows, last, accept, fail, search };
}

const page = (id, extra = {}) => ({ scope, directory, token: "token-" + id, rows: [row(id)], offset: 0, ...extra });

test("failed query removes A's actions immediately, retries exactly B and never writes via A's detached row", async () => {
  const f = mount();
  await f.accept(page("A"));
  const oldCreate = f.button("建为待办");
  f.search("B");
  const params = f.last().params;
  assert.equal(params.query, "B"); assert.deepEqual(f.rows(), []);
  await f.fail();
  assert.deepEqual(f.rows(), []);
  assert.equal(f.find(n => n.props["aria-label"] === "搜索会话").props.value, "B");
  await oldCreate.props.onClick(); f.paint();
  assert.equal(f.jobs.filter(j => j.op === "source.apply").length, 0);
  f.click("重试读取"); f.paint();
  assert.deepEqual(f.last().params, params);
  await f.accept(page("B"));
  assert.deepEqual(f.rows(), ["B"]);
  assert.equal(f.doc.activeElement.label, "搜索会话");
  f.click("建为待办");
  assert.equal(f.last().op, "source.apply");
  assert.equal(f.last().params.nativeId, "B");
  assert.equal(f.last().params.token, "token-B");
  await f.accept({});
});

test("failed page or explicit refresh preserves scope, filter, search, history and page; retry never changes the connection", async () => {
  const f = mount();
  await f.accept(page("A"));
  f.search("B"); await f.accept(page("B1", { more: true }));
  f.find(n => n.props.label === "本地会话时间范围").props.onChange("all");
  await f.accept(page("B1", { more: true }));
  f.click("可加入"); await f.accept(page("B1", { more: true }));
  f.click("下一页"); f.paint();
  const params = f.last().params;
  assert.deepEqual(params, { scope, directory, tool, filter: "new", allTime: true, query: "B", offset: 50 });
  await f.fail();
  assert.deepEqual(f.rows(), []); assert.ok(f.find(n => n.children.includes("第 2 页")));
  assert.equal(f.button("可加入").props["aria-pressed"], true);
  f.click("重试读取"); assert.deepEqual(f.last().params, params);
  await f.accept(page("B2", { offset: 50 }));
  f.click("刷新来源"); f.paint();
  const preview = f.last().params;
  assert.equal(preview.existingOnly, true);
  await f.fail(); assert.deepEqual(f.rows(), []);
  f.click("重试读取"); assert.equal(f.last().op, "source.preview"); assert.deepEqual(f.last().params, preview);
  await f.accept(page("irrelevant-first-page"));
  assert.equal(f.last().op, "source.list"); assert.deepEqual(f.last().params, params);
  assert.deepEqual(f.rows(), []);
  await f.accept(page("B2", { offset: 50 }));
  assert.deepEqual(f.rows(), ["B2"]);
});

test("a restored ignored row disappears on the next board update and a retained handler cannot submit a null-token action", async () => {
  const f = mount({}, ["old"]);
  await f.accept(page("elsewhere"));
  f.click("已忽略"); await f.accept(page("old", { token: null }));
  const restore = f.button("恢复");
  assert.ok(restore); assert.equal(f.button("建为待办"), undefined); assert.equal(f.button("忽略"), undefined);
  f.props.connections = [{ scope, tool, directory, ignored: [] }]; f.paint();
  assert.deepEqual(f.rows(), []); assert.equal(f.button("恢复"), undefined);
  await restore.props.onClick();
  assert.ok(!f.jobs.some(j => ["source.apply", "source.restoreIgnored"].includes(j.op)));
});

test("an expired token offers read-only retry and a vanished deep-linked row returns keyboard focus to search", async () => {
  const f = mount({ nativeId: "gone", link: true });
  await f.accept(page("A"));
  assert.equal(f.doc.activeElement.label, "搜索会话");
  f.click("建为待办"); assert.equal(f.last().op, "source.apply");
  await f.fail("preview expired");
  assert.deepEqual(f.rows(), []);
  f.click("重试读取"); assert.equal(f.last().op, "source.list");
  await f.accept(page("A", { token: "replacement" }));
  assert.deepEqual(f.rows(), ["A"]);
  assert.equal(f.jobs.filter(j => j.op === "source.apply").length, 1);
});
