import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { randomUUID } from "node:crypto";
import { createSessionInsights } from "../server/session-insights.mjs";
import { continuationCaution, portableHandoff } from "../server/portable-handoff.mjs";

const source = ["session-feed", "task-views", "task-create", "handoff-wait", "handoff-memory", "continuation"].map(name =>
  fs.readFileSync(new URL(`../client/${name}.js`, import.meta.url), "utf8")).join("\n");
const tick = () => new Promise(setImmediate);
const noop = () => {};
function* walk(value) {
  if (Array.isArray(value)) for (const v of value) yield* walk(v);
  else if (value && typeof value === "object") { yield value; yield* walk(value.children); }
}

// Only the prompt template and an explicitly requested, synthetic host operation
// are provided. In particular, no DSH session is opened or sent a message.
async function mount({ target = "session", placeDraft, prepareSession, onCommand, onTemplate, issueFocus, clipboard = async () => false } = {}) {
  let index, effects, layout, root, escape;
  const cells = [], state = { closed: 0, done: 0, clipboard: [], calls: [], toasts: [], focus: null };
  let unavailable = false;
  const task = { id: "t", createdAt: "birth", updatedAt: "r1", ...(issueFocus ? { issues: [issueFocus.issue, { text: "unrelated note" }] } : {}), title: "Fixture", workspaceId: "ws", sessions: [{ id: "old", title: "Fixture session" }] };
  const effect = (list, fn, deps) => {
    const n = index++, old = cells[n];
    if (!old || !deps || deps.some((v, i) => old.deps[i] !== v)) {
      cells[n] = { deps };
      list.push(() => { old?.dispose?.(); cells[n].dispose = fn(); });
    }
  };
  const React = {
    useMemo: calculate => calculate(),
    useState(seed) {
      const n = index++;
      if (!(n in cells)) cells[n] = typeof seed === "function" ? seed() : seed;
      return [cells[n], next => { cells[n] = typeof next === "function" ? next(cells[n]) : next; }];
    },
    useRef(value) { return this.useState(() => ({ current: value }))[0]; }, useId() { return this.useState("title")[0]; },
    useEffect(fn, deps) { effect(effects, fn, deps); }, useLayoutEffect(fn, deps) { effect(layout, fn, deps); },
  };
  const env = vm.createContext({ continuationCaution, React, h: (type, props, ...children) => ({ type, props: props || {}, children }),
    AbortController, setTimeout, clearTimeout, Icon: noop, OptionPills: noop, PROMPT_POLISH_LIMIT: 3000,
    t: (text, values = []) => text.replace(/\{(\d+)\}/g, (_, i) => values[i] ?? _), cx: (...parts) => parts.filter(Boolean).join(" "), inertProp: x => x ? "" : undefined,
    displayLocale: () => "zh-CN", isComposingKey: () => false, sessionContextOf: () => ({ sessionId: "old" }), useBodyScrollLock: noop,
    useDialogFocus: (_dialog, callback) => { escape = callback; }, pendingHandoff: null,
    newCreationIntentId: randomUUID,
    apiRequest: async (path, options) => { state.cancellation = { path, ...JSON.parse(options.body), keepalive: options.keepalive }; },
    copyToClipboard: async text => { state.clipboard.push(text); return clipboard(text); },
    command: async (op, payload, signal) => {
      state.calls.push({ op, payload: structuredClone(payload), signal });
      if (op === "task.continuePrompt") return onTemplate ? onTemplate(payload) : { data: { prompt: "template" } };
      if (!onCommand) throw Error("Unexpected command: " + op);
      return onCommand(op, payload, signal);
    } });
  const renderComponent = vm.runInContext(source + "\nContinueTaskModal", env);
  const paint = () => {
    index = 0; effects = []; layout = [];
    root = renderComponent({ task, unavailable, itemFocus: issueFocus, initialTarget: target, ctxProps: { host: { placeDraft, prepareSession } },
      workspaces: [{ id: "ws", title: "Test" }], pushToast: (...args) => state.toasts.push(args), onClose: () => { state.closed++; }, onDone: () => { state.done++; } });
    for (const n of walk(root)) if (n.props.ref) {
      n.props.ref.current = { value: n.props.value, select() { state.selected = n.props.value; },
        focus() { state.focus = n.props["aria-label"] || n.children[0]; } };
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
  return { paint, state, env, find, button, click, edit, draft, pressEscape,
    archive: () => { unavailable = true; paint(); }, unlink: () => { task.sessions = [{ id: "replacement" }]; paint(); } };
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

test("a portable handoff has independent edits and never places, polishes, or copies without a click", async () => {
  const f = await mount({ placeDraft: () => assert.fail("must not place a handoff"), clipboard: async () => true });
  const { insightSource, stepKey } = createSessionInsights(f.env.t);
  Object.assign(f.env, { portableHandoff, insightSource, stepKey });
  f.edit("Private host draft");
  const oldPlace = f.button("放入会话").props.onClick;
  const oldPolish = f.button("AI 润色").props.onClick;
  const handoff = () => f.find(n => n.type === "textarea" && n.props["aria-label"] === "交接草稿");
  f.click("换工具续做");
  await oldPlace(); await oldPolish();
  f.paint();
  assert.equal(f.button("放入会话"), undefined);
  assert.equal(f.button("AI 润色"), undefined);
  assert.match(handoff().props.value, /任务：Fixture/);
  assert.doesNotMatch(handoff().props.value, /Private host draft|Fixture session/);
  assert.equal(handoff().props.onKeyDown, undefined);
  handoff().props.onChange({ target: { value: "Reviewed transfer" } }); f.paint();
  f.click("返回原草稿"); f.paint();
  assert.equal(f.draft().props.value, "Private host draft");
  f.edit("template");
  f.click("换工具续做"); f.paint();
  assert.equal(handoff().props.value, "Reviewed transfer");
  assert.deepEqual(f.state.clipboard, []);
  await f.click("复制交接稿");
  assert.deepEqual(f.state.clipboard, ["Reviewed transfer"]);
  assert.deepEqual(f.state.calls.map(c => c.op), ["task.continuePrompt"]);
  f.pressEscape(); assert.equal(f.state.closed, 0);
  f.click("继续编辑"); f.paint();
  assert.equal(handoff().props.value, "Reviewed transfer");
  f.archive(); f.paint();
  assert.match(f.find(node => node.props.role === "status").children[0], /任务已变化/);
  assert.equal(handoff().props.value, "Reviewed transfer");
});

test("a late clipboard rejection cannot select the private host draft", async () => {
  const pending = Promise.withResolvers(), f = await mount({ clipboard: () => pending.promise });
  Object.assign(f.env, { portableHandoff, ...createSessionInsights(f.env.t) });
  f.edit("Private host draft");
  f.click("换工具续做"); f.paint();
  const queued = f.button("返回原草稿").props.onClick;
  const copying = f.click("复制交接稿");
  queued(); f.paint();
  assert.equal(f.draft(), undefined);
  pending.resolve(false);
  await copying; f.paint();
  assert.notEqual(f.state.selected, "Private host draft");
  f.click("返回原草稿"); f.paint();
  assert.equal(f.draft().props.value, "Private host draft");
});

test("returning to the host draft cannot lose a handoff edit on placement, even through a queued action", async () => {
  const placed = [], pending = Promise.withResolvers();
  const f = await mount({ placeDraft: (_id, draft) => { placed.push(draft); return pending.promise; } });
  const { insightSource, stepKey } = createSessionInsights(f.env.t);
  Object.assign(f.env, { portableHandoff, insightSource, stepKey });
  f.edit("Keep this original");
  const queued = f.button("放入会话").props.onClick;
  f.click("换工具续做"); f.paint();
  const handoff = () => f.find(n => n.type === "textarea" && n.props["aria-label"] === "交接草稿");
  handoff().props.onChange({ target: { value: "Keep this transfer" } }); f.paint();
  f.click("返回原草稿"); f.paint();
  assert.ok(f.button("放入会话").props.disabled);
  await queued();
  f.draft().props.onKeyDown({ ctrlKey: true, key: "Enter" });
  assert.deepEqual(placed, []);
  assert.equal(f.state.closed, 0);
  f.click("换工具续做"); f.paint();
  assert.equal(handoff().props.value, "Keep this transfer");
  f.click("返回原草稿"); f.paint();
  f.click("确认放弃交接稿"); f.paint();
  assert.equal(f.button("确认放弃交接稿"), undefined);
  assert.deepEqual(placed, []);
  const place = f.button("放入会话").props.onClick;
  const write = place(); await place();
  pending.resolve({ ok: true, result: "applied" });
  await write;
  assert.deepEqual(placed, ["Keep this original"]);
  assert.equal(f.state.closed, 1);
  assert.equal(f.state.done, 1);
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

test("a reused blank conversation keeps both drafts without changing links or the clipboard", async () => {
  const f = await mount({ target: "newSession", prepareSession: async () => ({ result: "preserved", sessionId: "occupied" }) });
  f.edit("second handoff");
  await f.click("新建并放入"); f.paint();
  assert.equal(f.state.closed, 0);
  assert.equal(f.state.done, 0);
  assert.deepEqual(f.state.clipboard, []);
  assert.ok(!f.state.calls.some(call => call.op === "task.linkSession"));
  assert.equal(f.draft().props.value, "second handoff");
  assert.ok(f.find(node => node.props.role === "status" && String(node.children[0]).includes("已有未发送的草稿")));
  await f.click("复制草稿");
  assert.deepEqual(f.state.clipboard, ["second handoff"]);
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
  const f = await mount({ target: "newSession", prepareSession: async (workspace, text, mayPlace) => { assert.ok(mayPlace()); placed.push([workspace, text]); return { result: "applied", sessionId: "new" }; },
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
  assert.deepEqual(f.state.cancellation, { path: "/command", op: "task.cancelPolish",
    payload: { cancelToken: f.state.calls.at(-1).payload.cancelToken }, keepalive: true });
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

const focused = { issue: { text: "Review the sidebar layout", source: "manual" }, title: "Fixture", createdAt: "birth", updatedAt: "r1" };
function issueReceipt(payload) {
  return { data: { verifiedIssue: focused.issue.text, taskId: payload.id, createdAt: "birth", updatedAt: "r1",
    target: payload.target, sessionId: payload.sessionId } };
}
test("issue drafts exclude siblings and model tools; stale second read preserves edits without touching either host destination", async () => {
  for (const target of ["session", "newSession"]) {
    let reads = 0, placements = 0;
    const host = () => { placements++; return Promise.resolve({ ok: true, result: "applied", sessionId: "new" }); };
    const f = await mount({ issueFocus: focused, target, placeDraft: host, prepareSession: host,
      onTemplate: payload => { if (++reads === 2) throw Error("changed before the board refresh"); return issueReceipt(payload); } });
    assert.match(f.draft().props.value, /Review the sidebar layout/);
    assert.doesNotMatch(f.draft().props.value, /unrelated note/);
    assert.equal(f.button("AI 润色"), undefined);
    assert.equal(placements, 0);
    f.edit("my edited plan");
    const action = target === "session" ? "放入会话" : "新建并放入";
    await f.click(action); f.paint();
    assert.equal(reads, 2); assert.equal(placements, 0); assert.equal(f.state.closed, 0);
    assert.ok(f.button(action).props.disabled); assert.ok(!f.button("复制草稿").props.disabled);
    assert.equal(f.draft().props.value, "my edited plan");
    assert.deepEqual(f.state.calls.map(call => call.op), ["task.continuePrompt", "task.continuePrompt"]);
    assert.deepEqual(f.state.clipboard, []);
  }
});
test("an old host returning a whole-card prompt is copy-only and never leaks the wrong prompt", async () => {
  const f = await mount({ issueFocus: focused, onTemplate: () => ({ data: { prompt: "another issue and private unrelated notes" } }) });
  assert.match(f.draft().props.value, /Review the sidebar layout/);
  assert.doesNotMatch(f.draft().props.value, /private unrelated/);
  assert.ok(f.button("放入会话").props.disabled); assert.ok(!f.button("复制草稿").props.disabled);
  await f.click("复制草稿");
  assert.deepEqual(f.state.clipboard, [f.draft().props.value]);
  assert.deepEqual(f.state.calls.map(call => call.op), ["task.continuePrompt"]);
});
test("the explicitly edited issue draft is placed in the selected input, leaving resolution to its own action", async () => {
  const placements = [];
  const f = await mount({ issueFocus: focused, onTemplate: issueReceipt,
    placeDraft: async (id, prompt, canPlace) => { if (canPlace()) placements.push([id, prompt]); return { ok: true, result: "applied" }; } });
  f.edit("Check this before changing anything.");
  await f.click("放入会话");
  assert.deepEqual(placements, [["old", "Check this before changing anything."]]);
  assert.deepEqual(f.state.calls.map(call => call.op), ["task.continuePrompt", "task.continuePrompt"]);
  assert.deepEqual(f.state.clipboard, []); assert.equal(f.state.done, 1);
});

test("creating a new session for an issue draft does not link the task or write a handoff record", async () => {
  const placed = [];
  const f = await mount({ target: "newSession", issueFocus: focused, onTemplate: issueReceipt,
    prepareSession: async (workspace, prompt, canPlace) => {
      assert.ok(canPlace()); placed.push([workspace, prompt]); return { sessionId: "new", result: "applied" };
    } });
  f.edit("for the new session"); await f.click("新建并放入");
  assert.deepEqual(placed, [["ws", "for the new session"]]);
  assert.deepEqual(f.state.calls.map(call => call.op), ["task.continuePrompt", "task.continuePrompt"]);
  assert.equal(f.env.pendingHandoff, null); assert.equal(f.state.done, 1);
});

test("ordinary continuation never places a reviewed draft after its card is archived or the selected session is unlinked during navigation", async () => {
  for (const [target, invalidate] of [["session","archive"], ["session","unlink"], ["newSession","archive"]]) {
    const release = Promise.withResolvers(), placements = [];
    const host = async (id, text, mayPlace) => {
      await release.promise;
      if (mayPlace && !mayPlace()) return { reason:"superseded" };
      placements.push([id, text]);
      return { ok:true, sessionId:"fresh", result:"applied" };
    };
    const f = await mount({ target, placeDraft:host, prepareSession:host });
    f.edit("private handoff to the reviewed destination");
    const pending = f.click(target === "session" ? "放入会话" : "新建并放入");
    f[invalidate]();
    release.resolve(); await pending; f.paint();
    assert.deepEqual(placements, [], target + " / " + invalidate);
    assert.equal(f.state.done, 0); assert.equal(f.state.closed, 0);
    assert.deepEqual(f.state.toasts, []); assert.deepEqual(f.state.clipboard, []);
    assert.ok(!f.state.calls.some(row => row.op === "task.linkSession"));
    assert.equal(f.draft().props.value, "private handoff to the reviewed destination");
  }
});
