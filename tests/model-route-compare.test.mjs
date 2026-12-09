import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const follow = { provider: "", model: "" };
const a = { provider: "fixture-a", model: "same" };
const b = { provider: "fixture-b", model: "same" };
const c = { provider: "fixture-b", model: "different" };
const propsOf = pair => ({ aiProvider: pair.provider, aiModel: pair.model });
const routeOf = state => ({ provider: state.settings.aiProvider, model: state.settings.aiModel });

test("explicit model writes compare both fields atomically; unrelated settings and older clients remain independent", async t => {
  const f = cardFixture({ createKanbanService, createStore, createEmptyState }, 0);
  t.after(f.dispose);
  const set = (next, expectedRoute) => f.command("settings.model", { ...next, expectedRoute });
  const concurrent = await Promise.all([set(a, follow), set(b, follow)]);
  assert.deepEqual(concurrent.map(r => r.status).sort(), [200, 409]);
  const winner = concurrent[0].status === 200 ? a : b;
  assert.deepEqual(routeOf(f.disk()), winner);
  assert.equal(concurrent.find(r => r.status === 409).data.error, "revision-conflict");
  const snapshot = f.disk();
  const wrongProvider = { ...winner, provider: "fixture-other" }, wrongModel = { ...winner, model: "other" };
  for (const expected of [wrongProvider, wrongModel]) {
    assert.equal((await set(c, expected)).status, 409);
    assert.deepEqual(f.disk(), snapshot, "a rejected compare does not write or publish");
  }
  assert.equal((await f.command("settings.update", { patch: { dailyAiCallLimit: 250 } })).status, 200);
  assert.equal((await set(c, winner)).status, 200);
  assert.equal(f.disk().settings.dailyAiCallLimit, 250);
  assert.equal((await set(follow, c)).status, 200);
  assert.deepEqual(routeOf(f.disk()), follow);
  assert.equal((await f.command("settings.model", b)).status, 200, "older callers may omit the precondition");
  assert.deepEqual(routeOf(f.disk()), b);
});

test("an invalid expected pair never downgrades to an unguarded model write", async t => {
  const f = cardFixture({ createKanbanService, createStore, createEmptyState }, 0);
  t.after(f.dispose);
  const before = f.disk();
  for (const expectedRoute of [null, [], {}, { provider: "", model: "half" }, { provider: "invalid provider", model: "m" }]) {
    assert.equal((await f.command("settings.model", { ...b, expectedRoute })).status, 400);
  }
  assert.deepEqual(f.disk(), before);
});

// Exercise the real picker with deterministic React lifecycles and no catalog/provider calls.
const source = readFileSync(new URL("../client/settings-modal.js", import.meta.url), "utf8");
const helpers = readFileSync(new URL("../client/ai-catalog.js", import.meta.url), "utf8").split("function withAiCallOptions")[0];
const script = new vm.Script(helpers + "\n" + source + "\nModelModal");
function modal({ command, refresh = async () => null } = {}) {
  const cells = [], writes = [], renders = [];
  let index, layout, dirty, tree, live = a;
  const h = (type, props, ...children) => ({ type, props: props || {}, children });
  const React = {
    useState(initial) {
      const i = index++;
      if (!(i in cells)) cells[i] = initial;
      return [cells[i], v => { if (!Object.is(cells[i], v)) { cells[i] = v; dirty = true; } }];
    },
    useId: () => "model", useRef(v) { return cells[index++] ??= { current: v }; },
    useLayoutEffect(fn, deps) {
      const i = index++;
      if (!cells[i] || deps.some((v, k) => !Object.is(v, cells[i][k]))) layout.push(fn);
      cells[i] = deps;
    },
  };
  const render = script.runInNewContext({ React, h, t: s => s, Icon() {}, useAiCatalog: () => ({}),
    useDialogFocus() {}, useBodyScrollLock() {}, modelLabel: (p, m) => p + "/" + m,
    command: async (op, payload) => {
      assert.equal(op, "settings.model"); writes.push(structuredClone(payload));
      return command ? command() : { data: {} };
    } });
  const paint = () => {
    do {
      index = 0; layout = []; dirty = false;
      tree = render({ settings: propsOf(live), onRefresh: async () => {
        const next = await refresh();
        if (next) { live = next; paint(); return { settings: propsOf(next) }; }
        return null;
      }, onSave: result => renders.push(result), onClose() {} });
      for (const fn of layout) fn();
    } while (dirty);
    return tree;
  };
  const find = (node, pred) => Array.isArray(node) ? node.map(x => find(x, pred)).find(Boolean) :
    node && typeof node === "object" ? (pred(node) ? node : find(node.children, pred)) : null;
  const button = label => find(tree, n => n.type === "button" && n.children.includes(label));
  const block = () => find(tree, n => n.type?.name === "AiModelBlock");
  const submit = () => tree.children[0].props.onSubmit({ preventDefault() {} });
  paint();
  return { command, writes, renders, paint, button, block, submit, route: r => { live = r; return paint(); },
    choose: r => { block().props.set(propsOf(r)); paint(); }, click: text => button(text)?.props.onClick() };
}

test("a pristine picker follows polls; a reviewed fork preserves the draft until chosen, and convergence becomes pristine", async () => {
  const f = modal();
  assert.ok(f.button("应用模型").props.disabled);
  f.route(b);
  assert.deepEqual({...f.block().props.draft}, propsOf(b)); assert.ok(f.button("应用模型").props.disabled);
  await f.submit(); assert.deepEqual(f.writes, []);
  f.choose(c); f.route(a);
  assert.ok(f.button("应用模型").props.disabled); await f.submit(); assert.deepEqual(f.writes, []);
  f.click("保留我的选择"); f.paint(); await f.submit();
  assert.deepEqual(f.writes, [{ ...c, expectedRoute: a }]);
  f.route(c); f.route(b);
  assert.deepEqual({...f.block().props.draft}, propsOf(b)); assert.ok(f.button("应用模型").props.disabled);
});

test("a race with an unavailable refresh cannot repeat a stale write; a read retry shows both routes before resolution", async () => {
  let reads = 0;
  const f = modal({ command: () => { throw Object.assign(new Error("conflict"), { code: "revision-conflict" }); },
    refresh: async () => ++reads === 1 ? null : b });
  f.choose(follow); await f.submit(); f.paint();
  assert.ok(f.button("应用模型").props.disabled);
  await f.submit(); assert.equal(f.writes.length, 1);
  await f.click("刷新模型设置"); f.paint();
  assert.ok(f.button("采用当前模型")); assert.ok(f.button("保留我的选择"));
  f.click("采用当前模型"); f.paint();
  assert.deepEqual({...f.block().props.draft}, propsOf(b)); assert.ok(f.button("应用模型").props.disabled);
  assert.equal(f.writes.length, 1); assert.deepEqual(f.renders, []);
});

test("two quick submits send one pair, and a non-conflict error can be retried", async () => {
  const gate = Promise.withResolvers();
  let attempt = 0;
  const f = modal({ command: () => ++attempt === 1 ? gate.promise : { data: {} } });
  f.choose(c);
  const first = f.submit(); await f.submit();
  assert.deepEqual(f.writes, [{ ...c, expectedRoute: a }]);
  gate.reject(new Error("offline")); await first; f.paint();
  assert.equal(f.button("应用模型").props.disabled, false);
  await f.submit(); assert.equal(f.writes.length, 2); assert.equal(f.renders.length, 1);
});
