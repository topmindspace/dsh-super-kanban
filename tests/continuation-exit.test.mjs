import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../client/continuation.js", import.meta.url), "utf8");
const tick = () => new Promise(setImmediate);
const noop = () => {};
function* walk(value) {
  if (Array.isArray(value)) for (const v of value) yield* walk(v);
  else if (value && typeof value === "object") { yield value; yield* walk(value.children); }
}

// Only the prompt template and an explicitly requested, synthetic host operation
// are provided. In particular, no DSH session is opened or sent a message.
async function mount({ target = "session", placeDraft, prepareSession, onCommand, clipboard = async () => false } = {}) {
  let index, effects, layout, root, escape;
  const cells = [], state = { closed: 0, done: 0, clipboard: [], calls: [], toasts: [], focus: null };
  const task = { id: "t", updatedAt: "r1", title: "Fixture", workspaceId: "ws", sessions: [{ id: "old", title: "Fixture session" }] };
  const effect = (list, fn, deps) => {
    const n = index++, old = cells[n];
    if (!old || !deps || deps.some((v, i) => old.deps[i] !== v)) {
      cells[n] = { deps };
      list.push(() => { old?.dispose?.(); cells[n].dispose = fn(); });
    }
  };
  const React = {
    useState(seed) {
      const n = index++;
      if (!(n in cells)) cells[n] = typeof seed === "function" ? seed() : seed;
      return [cells[n], next => { cells[n] = typeof next === "function" ? next(cells[n]) : next; }];
    },
    useRef(value) { return this.useState(() => ({ current: value }))[0]; }, useId() { return this.useState("title")[0]; },
    useEffect(fn, deps) { effect(effects, fn, deps); }, useLayoutEffect(fn, deps) { effect(layout, fn, deps); },
  };
  const env = vm.createContext({ React, h: (type, props, ...children) => ({ type, props: props || {}, children }),
    AbortController, AbortSignal, Icon: noop, OptionPills: noop, PROMPT_POLISH_LIMIT: 3000,
    t: text => text, cx: (...parts) => parts.filter(Boolean).join(" "), inertProp: x => x ? "" : undefined,
    isComposingKey: () => false, sessionContextOf: () => ({ sessionId: "old" }), useBodyScrollLock: noop,
    useDialogFocus: (_dialog, callback) => { escape = callback; }, pendingHandoff: null,
    copyToClipboard: async text => { state.clipboard.push(text); return clipboard(text); },
    command: async (op, payload, signal) => {
      state.calls.push({ op, payload: structuredClone(payload), signal });
      if (op === "task.continuePrompt") return { data: { prompt: "template" } };
      if (!onCommand) throw Error("Unexpected command: " + op);
      return onCommand(op, payload, signal);
    } });
  const renderComponent = vm.runInContext(source + "\nContinueTaskModal", env);
  const paint = () => {
    index = 0; effects = []; layout = [];
    root = renderComponent({ task, initialTarget: target, ctxProps: { host: { placeDraft, prepareSession } },
      workspaces: [{ id: "ws", title: "Test" }], pushToast: (...args) => state.toasts.push(args), onClose: () => { state.closed++; }, onDone: () => { state.done++; } });
    for (const n of walk(root)) if (n.props.ref) {
      n.props.ref.current = { focus() { state.focus = n.props["aria-label"] || n.children[0]; } };
    }
    for (const fn of [...layout, ...effects]) fn();
  };
  const find = fn => [...walk(root)].find(fn);
  const button = label => find(n => n.type === "button" && n.children[0] === label);
  const click = label => { const b = button(label); assert.ok(b && !b.props.disabled, label); return b.props.onClick(); };
  const draft = () => find(n => n.type === "textarea" && n.props["aria-label"] === "继续任务的提示词");
  const edit = text => { draft().props.onChange({ target: { value: text } }); paint(); };
  const pressEscape = () => { escape(); paint(); };
  paint(); await tick(); paint();
  return { paint, state, env, find, button, click, edit, draft, pressEscape };
}

test("template restore keeps the only undo copy safe until explicit discard; reverting to the exact original is clean", async () => {
  const f = await mount();
  f.edit("irreplaceable manual copy");
  f.click("恢复模板"); f.paint(); await tick(); f.paint();
  assert.equal(f.draft().props.value, "template");
  f.pressEscape(); assert.equal(f.state.closed, 0); assert.equal(f.state.focus, "继续编辑");
  f.pressEscape(); assert.equal(f.state.focus, "继续任务的提示词");
  f.click("撤销替换"); f.paint(); assert.equal(f.draft().props.value, "irreplaceable manual copy");
  f.edit("template");
  f.pressEscape(); assert.equal(f.state.closed, 1);
});

test("placement is single-flight even before repaint and closes directly only after the exact edited draft is placed", async () => {
  const result = Promise.withResolvers(), placed = [];
  const f = await mount({ placeDraft: (session, text) => { placed.push([session, text]); return result.promise; } });
  f.edit("latest edited draft");
  const send = f.button("放入会话").props.onClick;
  const pending = send(); await send(); f.pressEscape();
  assert.deepEqual(placed, [["old", "latest edited draft"]]);
  assert.equal(f.state.closed, 0);
  assert.equal(f.button("确认放弃草稿"), undefined);
  result.resolve({ ok: true, result: "applied" }); await pending;
  assert.equal(f.state.closed, 1); assert.equal(f.state.done, 1); assert.deepEqual(f.state.clipboard, []);
});

test("a preserved destination is never treated as successful placement, even if a clipboard fallback is attempted", async () => {
  const f = await mount({ placeDraft: async () => ({ ok: true, result: "preserved" }) });
  f.edit("pending handoff");
  await f.click("放入会话"); f.paint();
  assert.deepEqual(f.state.clipboard, ["pending handoff"]);
  assert.equal(f.state.done, 0);
  f.pressEscape(); assert.equal(f.state.closed, 0);
  f.click("继续编辑"); f.paint();
  assert.equal(f.draft().props.value, "pending handoff");
});

test("superseding native navigation leaves the editable continuation alone and never writes the clipboard", async () => {
  const f = await mount({ placeDraft: async () => ({ ok: false, reason: "superseded" }) });
  f.edit("private draft");
  await f.click("放入会话"); f.paint();
  assert.deepEqual(f.state.clipboard, []); assert.equal(f.state.closed, 0); assert.equal(f.state.done, 0);
  assert.equal(f.draft().props.value, "private draft");
});

test("confirmed, new-session placement still closes and leaves a retryable handoff if linking fails", async () => {
  const placed = [];
  const f = await mount({ target: "newSession", prepareSession: async (...args) => { placed.push(args); return { result: "applied", sessionId: "new" }; },
    onCommand: op => { assert.equal(op, "task.linkSession"); throw new Error("fixture link unavailable"); } });
  f.edit("new session prompt");
  await f.click("新建并放入");
  assert.deepEqual(placed, [["ws", "new session prompt"]]);
  assert.equal(f.env.pendingHandoff.targetId, "new"); assert.equal(f.env.pendingHandoff.id, "t");
  assert.equal(f.env.pendingHandoff.expectedUpdatedAt, "r1");
  assert.equal(f.state.closed, 1); assert.equal(f.state.done, 1);
});

test("a changed task cannot be linked or retried by ID after the host already placed the draft", async () => {
  for (const status of [404, 409]) {
    const f = await mount({ target: "newSession", prepareSession: async () => ({ result: "applied", sessionId: "new" }),
      onCommand: (op, payload) => {
        assert.equal(op, "task.linkSession"); assert.equal(payload.expectedUpdatedAt, "r1");
        throw Object.assign(new Error("fixture stale source"), { status });
      } });
    f.edit("retained after placement");
    await f.click("新建并放入"); f.paint();
    assert.equal(f.env.pendingHandoff, null);
    assert.equal(f.state.closed, 0); assert.equal(f.state.done, 0);
    assert.equal(f.draft().props.value, "retained after placement");
    assert.ok(f.button("新建并放入").props.disabled);
    assert.ok(!f.button("复制草稿").props.disabled);
  }
});

test("only confirmed discard aborts a polish for an edited prompt, and a late answer cannot revive the draft or write to a host", async () => {
  const result = Promise.withResolvers();
  const f = await mount({ onCommand: op => { assert.equal(op, "task.polishPrompt"); return result.promise; } });
  f.edit("manual");
  const waiting = f.click("AI 润色"); f.paint();
  const signal = f.state.calls.at(-1).signal;
  f.pressEscape(); assert.equal(signal.aborted, false); assert.equal(f.state.closed, 0);
  f.click("确认放弃草稿"); assert.equal(signal.aborted, true);
  result.resolve({ data: { polished: true, prompt: "late" } }); await waiting; f.paint();
  assert.equal(f.state.closed, 1); assert.equal(f.state.done, 0);
  assert.equal(f.draft().props.value, "manual");
  assert.equal(f.find(n => n.props["aria-label"] === "AI 润色稿"), undefined);
});

test("a superseded new-workspace handoff does not overwrite the clipboard or link a session; genuinely unavailable placement can still be copied", async () => {
  const cancelled = await mount({ target: "newSession", prepareSession: async () => ({ reason: "superseded" }) });
  cancelled.edit("keep my clipboard"); await cancelled.click("新建并放入"); cancelled.paint();
  assert.deepEqual(cancelled.state.clipboard, []); assert.deepEqual(cancelled.state.toasts, []);
  assert.equal(cancelled.state.closed, 0); assert.equal(cancelled.state.done, 0);
  assert.equal(cancelled.draft().props.value, "keep my clipboard");
  assert.equal(cancelled.state.calls.some(call => call.op === "task.linkSession"), false);
  const unavailable = await mount({ target: "newSession", prepareSession: async () => null, clipboard: async () => true });
  unavailable.edit("explicit fallback"); await unavailable.click("新建并放入");
  assert.deepEqual(unavailable.state.clipboard, ["explicit fallback"]); assert.equal(unavailable.state.closed, 0);
});
