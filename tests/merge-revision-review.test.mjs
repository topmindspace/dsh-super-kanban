import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

// Exercise the shipped relation editor. Only the DSH host and React rendering are simulated.
const source = fs.readFileSync(new URL("../client.js", import.meta.url), "utf8");
const program = new vm.Script(source.replace("return { apply, inject:",
  "command = fixture.command; return { TaskLinksBody }; return { apply, inject:"));
const a = { id: "a", title: "Keep", updatedAt: "a1" }, b = { id: "b", title: "Merge", updatedAt: "b1" };
const other = { id: "other", title: "Unrelated", updatedAt: "o1" };
function first(node, predicate) {
  if (Array.isArray(node)) return node.map(n => first(n, predicate)).find(Boolean);
  if (!node || typeof node !== "object") return null;
  return predicate(node) ? node : first(node.children, predicate);
}
const button = (view, label) => first(view, n => n.type === "button" && n.children.includes(label));
const confirm = view => button(view, "确认合并到此任务"), recheck = view => button(view, "重新核对合并");
const select = view => first(view, n => n.type === "select" && n.props.ref);
function mount(command = async () => {}) {
  const cells = [], sends = [];
  let i, effects, app;
  const next = init => cells[i++] ??= init();
  const react = {
    Component: class {}, Fragment: Symbol(), useState(x) {
      const slot = next(() => ({ value: x })); return [slot.value, v => { slot.value = v; }];
    },
    useRef: x => next(() => ({ current: x })), useMemo: fn => (i++, fn()),
    useEffect(fn, deps) {
      const slot = next(() => ({}));
      if (!slot.deps || deps.some((v, j) => !Object.is(slot.deps[j], v))) { slot.deps = deps; effects.push(fn); }
    },
    useLayoutEffect(fn, deps) { this.useEffect(fn, deps); },
    createElement(type, props, ...children) { return { type, props, children }; },
  };
  const fixture = { async command(op, payload) { sends.push({ op, payload: { ...payload } }); return command(); } };
  const window = { __ModuleLoader__: { load({ factory }) { app = factory(() => react); } } };
  program.runInNewContext({ window, document: { documentElement: { lang: "zh" } }, fixture });
  function paint(target = a, sources = [b, other]) {
    i = 0; effects = [];
    const view = app.TaskLinksBody({ task: target, tasks: [target, ...sources], host: {},
      run: async (_, f) => { try { await f(); } catch { /* as in the drawer, host errors are reported separately */ } } });
    for (const effect of effects) effect();
    return view;
  }
  const choose = (view, id) => select(view).props.onChange({ target: { value: id } });
  return { paint, choose, sends };
}

test("either revision invalidates a merge; re-review and stale handlers never issue a write", async () => {
  const f = mount();
  f.choose(f.paint(), b.id);
  const previous = confirm(f.paint());
  assert.ok(previous);
  assert.ok(confirm(f.paint(a, [b, { ...other, updatedAt: "o2" }])));
  const anew = { ...a, updatedAt: "a2", notes: "Latest target notes" };
  let view = f.paint(anew);
  assert.equal(confirm(view), undefined, "a target edit left the old confirmation armed");
  assert.equal(select(view).props.value, b.id);
  await previous.props.onClick();
  recheck(view).props.onClick();
  const reviewed = confirm(f.paint(anew));
  const bnew = { ...b, updatedAt: "b2", acceptanceCriteria: "Latest source acceptance" };
  view = f.paint(anew, [bnew]);
  assert.equal(confirm(view), undefined, "a source edit left the old confirmation armed");
  await reviewed.props.onClick();
  recheck(view).props.onClick();
  view = f.paint(anew, [bnew]);
  await previous.props.onClick(); await reviewed.props.onClick();
  assert.deepEqual(f.sends, []);
  await confirm(view).props.onClick();
  assert.deepEqual(f.sends, [{ op: "task.merge", payload: { id: a.id, sourceId: b.id, expectedUpdatedAt: "a2", expectedSourceUpdatedAt: "b2" } }]);
});

test("without two version tokens or after disappearance, no old selection can be confirmed", async () => {
  const f = mount(); f.choose(f.paint(), b.id);
  const old = confirm(f.paint());
  for (const [target, sources] of [[a, []], [a, [{ ...b, updatedAt: "" }]], [{ ...a, updatedAt: undefined }, [b]]]) {
    const view = f.paint(target, sources);
    assert.equal(confirm(view), undefined);
    await old.props.onClick();
    assert.deepEqual(f.sends, []);
  }
  const returned = f.paint();
  assert.ok(recheck(returned));
  await old.props.onClick();
  assert.deepEqual(f.sends, []);
});

test("an in-flight merge is single-shot and requires renewed review on failure even before board refresh", async () => {
  const deferred = Promise.withResolvers(), f = mount(() => deferred.promise);
  f.choose(f.paint(), b.id); const submit = confirm(f.paint());
  const pending = submit.props.onClick(); await submit.props.onClick();
  assert.equal(f.sends.length, 1);
  deferred.reject(Object.assign(new Error("revision-conflict"), { status: 409 })); await pending;
  assert.ok(recheck(f.paint()));
  await submit.props.onClick();
  assert.equal(f.sends.length, 1);
});

test("merging duplicate delivery owners needs a fresh acknowledgement for this pair", async () => {
  const f = mount();
  const deliverySeries = [{ key: "same-file", versions: [{ id: "same-revision" }] }];
  const target = { ...a, deliverySeries }, source = { ...b, deliverySeries };
  const paint = () => f.paint(target, [source, other]);
  f.choose(paint(), source.id);
  const blocked = paint();
  assert.equal(confirm(blocked).props.disabled, true);
  await confirm(blocked).props.onClick();
  assert.equal(f.sends.length, 0);
  const ack = first(blocked, node => node.type === "input" && node.props.type === "checkbox");
  ack.props.onChange({ target: { checked: true } });
  await confirm(paint()).props.onClick();
  assert.equal(f.sends.length, 1);
  assert.equal(f.sends[0].payload.repairDeliveryOwners, true);
  assert.equal(f.sends[0].payload.expectedSourceUpdatedAt, source.updatedAt);
});
