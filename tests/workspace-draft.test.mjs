import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../client/personal-workspace.js", import.meta.url), "utf8");
const workspace = new vm.Script(source + "\n;({ DailyPlanModal, appendReviewedDraft })");

test("idea and current-chat title prefill use the same UTF-16 limit without half an emoji", async () => {
  let click, filled;
  const { CaptureTitle, prefillTaskTitle } = vm.runInNewContext(source + "\n;({ CaptureTitle, prefillTaskTitle })", {
    React: { useRef: () => ({}), useState: value => [value, () => {}], useEffect() {} },
    TEXT_LIMITS: { title: 80 }, t: text => text,
    h(type, props) { if (type === "button") click = props.onClick; },
  });
  const prefix = "测".repeat(79);
  assert.equal(prefillTaskTitle(prefix + "🎯\r\nNotes"), prefix);
  assert.equal(prefillTaskTitle("a".repeat(78) + "🎯more"), "a".repeat(78) + "🎯");
  assert.equal(prefillTaskTitle("First line\r\nMore"), "First line");
  CaptureTitle({ capture: async () => ({ status: "ready", title: prefix + "🎯" }), onFill: title => { filled = title; } });
  await click();
  assert.equal(filled, prefix);
});

// Keep callbacks across repaints to exercise the synchronous guards. A stale
// click can arrive before React disables or removes its original button.
function fixture({ appendDraft, openChat, chat = {}, guard } = {}) {
  const cells = [], timers = new Map(), toasts = [], copies = [];
  let next, escape, closed = 0, focus, selected, nodes, effects;
  const React = {
    useState(seed) {
      const i = next++;
      if (!(i in cells)) cells[i] = seed;
      return [cells[i], value => { cells[i] = value; }];
    },
    useRef(value) { return this.useState({ current: value })[0]; },
    useId() { return "plan"; },
    useLayoutEffect(fn) { effects.push(fn); },
  };
  const { DailyPlanModal } = workspace.runInNewContext({
    React, CHAT_INPUT_LIMIT: 4000, inertProp: value => value ? "" : undefined,
    setTimeout(fn, delay) { timers.set(fn, delay); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    chatStore: { get: () => chat },
    useDialogFocus: (_, fn) => { escape = fn; }, useBodyScrollLock() {},
    copyToClipboard: async text => { copies.push(text); return false; },
    t: (label, args) => label.replace(/\{(\d+)\}/g, (_, n) => args[n]),
    h(type, props, ...children) {
      const node = { type, props, children };
      if (props?.ref) props.ref.current = {
        focus() { focus = type === "textarea" ? type : children[0]; },
        select() { selected = props.value; },
      };
      nodes.push(node);
      return node;
    },
  });
  function render() {
    next = 0; nodes = []; effects = [];
    DailyPlanModal({
      plan: { input: "original", count: 1, total: 1, focused: Boolean(guard), guard }, openChat,
      host: { standalone: !openChat, appendDraft },
      onClose() { closed++; }, pushToast(label) { toasts.push(label); },
    });
    effects.forEach(fn => fn());
  }
  const button = name => nodes.find(n => n.type === "button" && n.children[0] === name)?.props;
  const draft = () => nodes.find(n => n.type === "textarea").props;
  render();
  return {
    button, draft, timers, toasts, copies, render, state: () => ({ focus, selected, closed }),
    message: () => nodes.find(n => n.props?.role === "status").children[0],
    edit(value) { draft().onChange({ target: { value } }); render(); },
    escape() { escape(); render(); },
  };
}

test("edited plans retain focus and reject old callbacks during discard confirmation", async () => {
  let calls = 0;
  const f = fixture({ openChat() { calls++; } });
  const stale = f.button("放入快聊").onClick;
  f.edit("edited");
  await stale();
  const place = f.button("放入快聊").onClick;
  f.escape();
  await place();
  assert.equal(calls, 0);
  assert.equal(f.state().focus, "继续编辑");
  const discard = f.button("确认放弃草稿").onClick;
  f.escape();
  discard();
  assert.equal(f.state().closed, 0);
  assert.equal(f.state().focus, "textarea");
  assert.equal(f.draft().value, "edited");
  f.edit("original");
  f.escape();
  assert.equal(f.state().closed, 1);
});

test("late or failed host replies leave a reviewable plan and never authorize a second append", async () => {
  for (const reason of ["timeout", "throw", "reject", "unsupported"]) {
    let attempts = 0;
    const late = Promise.withResolvers();
    const f = fixture({ appendDraft(text) {
      attempts++;
      assert.equal(text, "edited");
      if (reason === "timeout") return late.promise;
      if (reason === "throw") throw Error("private-host-data");
      if (reason === "reject") return Promise.reject(Error("private-host-data"));
      return "validation-missing";
    } });
    f.edit("edited");
    const place = f.button("追加到对话").onClick;
    const pending = place();
    f.escape();
    assert.ok(f.draft().readOnly);
    assert.equal(f.button("确认放弃草稿"), undefined);
    if (reason === "timeout") {
      assert.equal(f.timers.size, 1);
      for (const expire of f.timers.keys()) expire();
    }
    await pending;
    late.resolve("applied");
    await place();
    f.render();
    assert.equal(attempts, 1);
    assert.equal(f.timers.size, 0);
    assert.equal(f.state().closed, 0);
    assert.ok(f.button("追加到对话").disabled);
    assert.match(f.message(), /追加结果未知/);
    assert.equal(f.draft().value, "edited");
    assert.deepEqual(f.copies, []);
    assert.deepEqual(f.toasts, []);
    await f.button("复制草稿").onClick();
    assert.deepEqual(f.copies, ["edited"]);
    assert.equal(f.state().selected, "edited");
  }
});

test("an explicit cancellation permits a fresh gesture, and success closes exactly once", async () => {
  const calls = [];
  const f = fixture({ appendDraft(text) {
    calls.push(text);
    return calls.length === 1 ? "cancelled" : "applied";
  } });
  const place = f.button("追加到对话").onClick;
  await Promise.all([place(), place()]);
  f.render();
  assert.match(f.message(), /已取消追加/);
  f.edit("revised");
  const retry = f.button("追加到对话").onClick;
  await retry(); await retry();
  assert.deepEqual(calls, ["original", "revised"]);
  assert.equal(f.state().closed, 1);
  assert.equal(f.timers.size, 0);
});

test("a missing bridge or rejected quick chat offers explicit copy without leaking host details", async () => {
  const none = fixture();
  assert.equal(none.button("追加到对话"), undefined);
  assert.equal(none.button("复制草稿").className, "sk-btn primary");
  assert.match(none.message(), /复制草稿/);
  for (const openChat of [() => false, () => { throw Error("private"); }, async () => { throw Error("private"); }]) {
    const f = fixture({ openChat });
    f.edit("private");
    await f.button("放入快聊").onClick();
    f.render();
    assert.equal(f.state().closed, 0);
    assert.equal(f.draft().value, "private");
    assert.match(f.message(), /快聊暂时无法打开/);
    assert.doesNotMatch(f.message(), /private/);
    assert.deepEqual(f.copies, []);
  }
});

test("changed focus keeps the draft editable but blocks both bridges and stale clipboard callbacks", async () => {
  for (const standalone of [true, false]) {
    let fresh = true, notify, calls = 0;
    const guard = { current: () => fresh, watch(fn) { notify = fn; } };
    const bridge = () => { calls++; return "applied"; };
    const f = fixture(standalone ? { appendDraft: bridge, guard } : { openChat: bridge, guard });
    f.edit("edited focus");
    const action = standalone ? "追加到对话" : "放入快聊";
    const place = f.button(action).onClick, copy = f.button("复制草稿").onClick;
    fresh = false;
    if (standalone) notify(); // The date can also change between a render and the handoff.
    await place();
    await copy();
    fresh = true;
    f.render();
    assert.equal(f.button(action).disabled, true);
    assert.equal(f.button("复制草稿").disabled, true);
    assert.equal(f.draft().value, "edited focus");
    await place();
    await copy();
    assert.equal(calls, 0);
    assert.deepEqual(f.copies, []);
    f.escape();
    assert.ok(f.button("确认放弃草稿"));
    assert.equal(f.state().closed, 0);
  }
});
