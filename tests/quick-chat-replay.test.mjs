import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { EventEmitter } from "node:events";
import { createQuickChat } from "../server/quick-chat.mjs";

const source = ["task-create", "markdown", "quick-chat"].map(name =>
  fs.readFileSync(new URL("../client/" + name + ".js", import.meta.url), "utf8")).join("\n");
const route = { ok: true, provider: "synthetic", model: "one" };
const cardA = { taskId: "a", title: "Same title", text: "Synthetic A details" };
const cardB = { taskId: "b", title: "Same title", text: "Synthetic B details" };
const wireA = { title: cardA.title, text: cardA.text };
const wireRoute = { provider: route.provider, model: route.model };
const noop = () => {};
const flatten = function*(n) {
  if (Array.isArray(n)) for (const item of n) yield* flatten(item);
  else if (n && typeof n === "object") { yield n; yield* flatten(n.children); }
};

// Real component, form, retry buttons and streaming decoder. All fetches are synthetic.
function harness() {
  const hooks = [], requests = [], cleanups = [], copied = [];
  const props = { route: { ...route }, pushToast: noop };
  let cursor, nextResponse;
  const React = {
    useState(initial) {
      const slot = cursor++;
      if (!(slot in hooks)) hooks[slot] = typeof initial === "function" ? initial() : initial;
      return [hooks[slot], value => { hooks[slot] = typeof value === "function" ? value(hooks[slot]) : value; }];
    },
    useRef(initial) { return this.useState(() => ({ current: initial }))[0]; },
    useId() { return this.useState("test-id")[0]; },
    useEffect(setup) {
      const slot = cursor++;
      if (!(slot in hooks)) {
        hooks[slot] = true;
        const cleanup = setup(); if (cleanup) cleanups.push(cleanup);
      }
    },
    useLayoutEffect: noop,
  };
  const ctx = vm.createContext({
    React, h: (type, props, ...children) => ({ type, props, children }),
    t: (k, a) => k.replace(/\{(\d+)\}/g, (_, n) => a?.[+n] ?? ""), Icon: noop,
    inertProp: noop, selectedModelLabel: noop, modelLabel: noop, modelNameOf: noop,
    useDialogFocus: noop, useBodyScrollLock: noop, isComposingKey: () => false,
    createStore(initial) { let value = initial; return { get: () => value, set: fn => { value = fn(value); } }; },
    useStore: store => store.get(), API: "/local", document: { baseURI: "https://synthetic.invalid/" },
    localeHeaders: x => x, AbortController, TextDecoder, URL,
    copyToClipboard: async text => { copied.push(text); return true; },
    fetch: async (_, options) => {
      requests.push(JSON.parse(options.body));
      const respond = nextResponse;
      nextResponse = null;
      if (respond) return respond(options.signal);
      const events = [
        { type: "start", provider: props.route.provider, model: props.route.model },
        { type: "delta", text: "Synthetic answer " + requests.length }, { type: "done" },
      ];
      return new Response(events.map(event => JSON.stringify(event)).join("\n") + "\n",
        { headers: { "content-type": "application/x-ndjson" } });
    },
  });
  const { Chat, store } = vm.runInContext(source + "\n;({ Chat: QuickChat, store: chatStore })", ctx);
  const nodes = () => { cursor = 0; return [...flatten(Chat(props))]; };
  const button = name => nodes().find(node => node.type === "button" && node.children.includes(name));
  return {
    visible: () => nodes().filter(n => n.props?.className === "sk-chat-turn").length,
    store, props, requests, copied, patch: patch => store.set(s => ({ ...s, ...patch })),
    fail() { nextResponse = async () => { throw Error("Synthetic offline"); }; },
    partialFailure(answer) {
      nextResponse = async () => new Response([
        { type: "start", ...wireRoute }, { type: "delta", text: answer }, { type: "error", message: "Synthetic interruption" },
      ].map(event => JSON.stringify(event)).join("\n") + "\n", { headers: { "content-type": "application/x-ndjson" } });
    },
    unmount() {
      for (const cleanup of cleanups.splice(0).reverse()) cleanup();
      hooks.length = 0;
    },
    events(frames) {
      nextResponse = async () => new Response(frames.map(e => JSON.stringify(e)).join("\n")+"\n",
        { headers: { "content-type": "application/x-ndjson" } });
    },
    startedOn(actual) {
      nextResponse = async () => new Response([
        { type: "start", ...actual }, { type: "delta", text: "Actual answer" }, { type: "done" },
      ].map(event => JSON.stringify(event)).join("\n") + "\n", { headers: { "content-type": "application/x-ndjson" } });
    },
    hang() { nextResponse = signal => new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(Error("stopped")), { once: true })); },
    send: () => nodes().find(node => node.type === "form").props.onSubmit({ preventDefault() {} }),
    click: name => { const node = button(name); assert.ok(node && !node.props.disabled, name); return node.props.onClick({ preventDefault() {} }); },
    alerts: () => nodes().filter(n => n.props?.role === "alert").flatMap(n => n.children).join("\n"),
  };
}

test("a withdrawn native draft handoff neither copies nor closes Quick Chat", async () => {
  const h = harness();
  h.props.sessionId = "source";
  h.props.host = { placeDraft: async () => ({ ok: false, reason: "superseded" }) };
  h.props.onClose = () => assert.fail("unexpected close");
  h.props.pushToast = () => assert.fail("unexpected notification");
  h.patch({ input: "Synthetic question" }); await h.send();
  // The harness has no clipboard, so any fallback copy would also fail this test.
  await h.click("放入会话");
  assert.equal(h.store.get().turns.length, 1);
});

test("regenerate never borrows, silently restores or substitutes the current task (even if titles match)", async () => {
  const h = harness();
  h.patch({ input: "Question about A?", reference: { ...cardA } });
  await h.send();
  const first = h.store.get().turns[0];
  h.patch({ input: "unsent draft" });
  for (const different of [cardB, null, { ...cardA, taskId: "b" }, { ...cardA, text: "A has changed" }]) {
    h.patch({ reference: different });
    await h.click("重新生成");
    assert.equal(h.requests.length, 1, "no fetch to send any other task, stale snapshot or history");
    assert.strictEqual(h.store.get().turns[0], first);
    assert.equal(h.store.get().input, "unsent draft");
    assert.match(h.alerts(), /参考/);
  }
  h.patch({ reference: { ...cardA } });
  await h.click("重新生成");
  assert.deepEqual(h.requests[1], { mode: "ask", input: "Question about A?", reference: wireA, expectedRoute: wireRoute });
  assert.equal(h.store.get().turns.length, 1);
  assert.equal(h.store.get().input, "unsent draft");
  assert.equal(h.alerts(), "");
});

test("an unknown recipient cannot receive a fresh question or selected task; a confirmed selection still needs a deliberate send", async () => {
  const h = harness();
  h.patch({ input: "My unsent draft", reference: cardA });
  for (const unverified of [undefined, { ok: false }, { ok: true, provider: "only-a-provider" }]) {
    h.props.route = unverified;
    await h.send();
    assert.equal(h.requests.length, 0); assert.equal(h.store.get().input, "My unsent draft");
  }
  h.props.route = route; assert.equal(h.requests.length, 0);
  await h.send();
  assert.deepEqual(h.requests[0], { input: "My unsent draft", mode: "ask", expectedRoute: wireRoute, reference: wireA });
});

test("an originally detached question cannot acquire a new reference; fresh questions still use the chosen one", async () => {
  const h = harness();
  h.patch({ input: "No attachment?" });
  await h.send();
  h.patch({ reference: cardB });
  await h.click("重新生成");
  assert.equal(h.requests.length, 1);
  h.patch({ reference: null });
  await h.click("重新生成");
  assert.equal("reference" in h.requests[1], false);
  assert.deepEqual(h.requests[1].expectedRoute, wireRoute);
  h.patch({ input: "Intentional new question for B", reference: cardB });
  await h.send();
  assert.equal(h.requests[2].reference.text, cardB.text);
  assert.deepEqual(h.requests[2].expectedRoute, wireRoute, "a newly authorized question still pins its visible recipient");
});

test("failed sends and stopped requests retry only the original attachment and provider, never an unrelated draft", async () => {
  const h = harness();
  h.patch({ input: "First synthetic question" });
  await h.send();
  h.patch({ input: "Recheck A?", reference: { ...cardA } });
  h.fail(); await h.send();
  const original = h.requests[1];
  h.patch({ reference: cardB, input: "editing a different draft" });
  await h.click("重试");
  assert.equal(h.requests.length, 2);
  h.patch({ reference: { ...cardA } });
  for (const staleRoute of [{ ...route, provider: "other" }, { ...route, model: "two" }, undefined]) {
    h.props.route = staleRoute;
    await h.click("重试");
    assert.match(h.alerts(), /原模型/);
    assert.equal(h.requests.length, 2);
  }
  h.props.route = { ...route };
  // Another mounted surface can record a newer answer; never borrow it for this retry.
  h.patch({ turns: [...h.store.get().turns, { mode: "ask", input: "Other task?", answer: "Other details",
    provider: route.provider, model: route.model }] });
  await h.click("重试");
  assert.deepEqual(h.requests[2], { ...original, expectedRoute: wireRoute });
  assert.deepEqual(h.requests[2].context.turns, [{ input: "First synthetic question", answer: "Synthetic answer 1" }]);
  assert.equal(h.store.get().input, "editing a different draft");
  h.patch({ input: "Stop question", reference: cardA });
  h.hang(); const pending = h.send();
  await h.click("停止"); await pending;
  h.patch({ reference: null });
  await h.click("重试");
  assert.equal(h.requests.length, 4);
  assert.match(h.alerts(), /参考/);
  h.patch({ reference: { ...cardA } });
  await h.click("重试");
  assert.deepEqual(h.requests[4].reference, wireA);
});

test("the stream's actual route is authoritative; one-shot modes never acquire references or history", async () => {
  const h = harness();
  const actual = { provider: "host", model: "actual" };
  h.patch({ input: "Explain this", mode: "explain", reference: cardA });
  h.startedOn(actual);
  await h.send();
  assert.deepEqual(h.requests[0], { input: "Explain this", mode: "explain", expectedRoute: wireRoute });
  await h.click("重新生成");
  assert.equal(h.requests.length, 1);
  assert.match(h.alerts(), /原模型/);
  h.props.route = { ok: true, ...actual };
  h.patch({ reference: cardB });
  await h.click("重新生成");
  assert.deepEqual(h.requests[1], { input: "Explain this", mode: "explain", expectedRoute: actual });
});

test("per-turn snapshots are bounded by the window history and never serialized as follow-up messages", async () => {
  const h = harness();
  for (let i = 0; i < 32; i++) {
    h.patch({ input: "Question " + i, reference: i % 2 === 0 ? cardA : null });
    await h.send();
  }
  assert.equal(h.store.get().turns.length, 30);
  assert.equal(h.store.get().turns[0].input, "Question 2");
  assert.equal(h.visible(), 6);
  await h.click("查看更早的 6 轮（还有 24 轮）");
  assert.equal(h.visible(), 12);
  const beforeRetry = h.requests.at(-1);
  await h.click("重新生成");
  assert.deepEqual(h.requests.at(-1), beforeRetry);
  assert.equal(h.store.get().turns.length, 30);
  assert.equal(h.store.get().turns.at(-1).answer, "Synthetic answer 33");
  assert.equal(h.store.get().turns[11].input, "Question 13");
  for (const body of h.requests) {
    assert.ok(!body.context || body.context.turns.length <= 4);
    assert.ok(!JSON.stringify(body.context || {}).includes(cardA.text));
    assert.ok(!JSON.stringify(body).includes("taskId"));
  }
  await h.click("新对话");
  assert.equal(h.store.get().turns.length, 0);
  assert.equal(h.store.get().reference, null);
});

test("an interrupted error turn is recoverable on close, never duplicated or sent as context, and New chat means discard", async () => {
  for (const reset of [false, true]) {
    const h = harness();
    h.patch({ input: "A longer first question" }); h.partialFailure("Visible partial");
    await h.send(); assert.match(h.alerts(), /Synthetic interruption/);
    h.patch({ input: "A new unsent draft" });
    if (reset) await h.click("新对话");
    h.unmount(); h.unmount();
    const { turns, input } = h.store.get();
    assert.equal(input, "A new unsent draft");
    assert.equal(turns.length, reset ? 0 : 1);
    if (!reset) {
      assert.equal(turns[0].answer, "Visible partial"); assert.equal(turns[0].stopped, true);
    }
    await h.send();
    assert.equal(h.requests[1].context, undefined);
  }
});

test("closing after a failed regeneration keeps the original completed answer and its replay scope", async () => {
  const h = harness();
  h.patch({ input: "Original question", reference: cardA }); await h.send();
  const original = h.store.get().turns[0];
  h.partialFailure("Failed speculative replacement"); await h.click("重新生成");
  assert.match(h.alerts(), /Synthetic interruption/);
  h.unmount();
  assert.equal(h.store.get().turns.length, 1);
  assert.strictEqual(h.store.get().turns[0], original);
});

test("server rejects stale or invalid replay routes before the model receives messages; fresh requests still work", async t => {
  const calls = [];
  const llm = { async *stream(options) { calls.push(options); yield { type: "text-delta", text: "OK" }; yield { type: "finish", reason: { kind: "stop" } }; } };
  const chat = createQuickChat({ llmService: () => llm, resolveAiRoute: () => ({ ...route }) });
  t.after(() => chat.stop());
  const call = body => {
    const req = Object.assign(new EventEmitter(), { headers: { "content-type": "application/json" } });
    const res = Object.assign(new EventEmitter(), { writeHead: noop, write: noop, end: noop });
    const result = chat.handle(req, res);
    req.emit("data", Buffer.from(JSON.stringify({ mode: "ask", input: "question", reference: wireA,
      context: { ...wireRoute, turns: [{ input: "prior?", answer: "prior answer" }] }, ...body })));
    req.emit("end");
    return result;
  };
  for (const expectedRoute of [{ ...wireRoute, provider: "other" }, { ...wireRoute, model: "other" }, null, {}, { model: 1 }, "wrong"]) {
    await assert.rejects(call({ expectedRoute }), err => err.code === "route-changed" && /未发送/.test(err.message));
    assert.equal(calls.length, 0);
  }
  await call({ expectedRoute: wireRoute });
  await call({});
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].messages.map(m => m.role), ["user", "assistant", "user"]);
  assert.ok(calls[0].messages.at(-1).content[0].text.includes(wireA.text));
  // A prepared-only host does not need a second, legacy stream entry point.
  const stream = llm.stream;
  delete llm.stream;
  llm.prepareCall = async config => ({ config, stream });
  await call({ expectedRoute: wireRoute });
  assert.equal(calls.length, 3);
  assert.equal(calls[2].model, wireRoute.model);
});

test("late native handoff cannot place, copy, or close a newer chat after reset or dismissal", async () => {
  for (const how of ["unmount","reset"]) {
    for (const outcome of [{ok:true,result:"applied"}, {ok:false,reason:"unavailable"}]) {
      const h = harness(), toasts = [], closed = [];
      let reply, mayPlace, places = 0;
      h.props.sessionId = "source";
      h.props.host = { placeDraft: async (_sid, _text, allowed) => {
        places++; mayPlace = allowed; return new Promise(resolve => { reply = resolve; });
      } };
      h.props.onClose = () => closed.push(true);
      h.props.pushToast = msg => toasts.push(msg);
      h.patch({ input:"Previous answer" }); await h.send();
      const pending = h.click("放入会话");
      assert.equal(places,1);
      if (how === "unmount") h.unmount(); else await h.click("新对话");
      h.patch({ input:"Different draft" });
      // A legacy async host may return success or fail even after the caller was retired.
      reply(outcome); await pending;
      assert.deepEqual([h.copied,toasts,closed],[[],[],[]]);
      assert.equal(mayPlace?.(),false,"the actual input initializer also receives the lifetime guard");
      assert.equal(h.store.get().input,"Different draft");
    }
  }
});

test("malformed or empty quick chat streams never create completed turns or clear the draft", async () => {
  const start = {type:"start",...wireRoute}, delta = {type:"delta",text:"sample"}, done = {type:"done"};
  for (const events of [[done],[delta,done],[start,done],[start,{type:"delta",text:" "},done],[start,delta,start,done]]) {
    const h=harness();
    h.patch({ input:"Keep this question" }); h.events(events); await h.send();
    assert.equal(h.store.get().turns.length,0); assert.equal(h.store.get().input,"Keep this question");
    assert.match(h.alerts(),/无效/); assert.equal(h.requests.length,1);
  }
});
