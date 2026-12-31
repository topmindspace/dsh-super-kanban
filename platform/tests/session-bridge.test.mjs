import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../web/sessions.js", import.meta.url), "utf8");
const entry = readFileSync(new URL("../web/minimax.js", import.meta.url), "utf8");
const conversations = runInNewContext(source + "\nminiMaxConversations", {
  newCreationIntentId: () => "test-request", boardLifetime: { active: true },
  AbortSignal, apiRequest: async () => ({ ok: true }),
});
const noAccess = () => assert.fail("unexpected access to a reply or host capability");

function miniApp(miniapp, apiRequest = noAccess) {
  const boardLifetime = { active: true };
  let next = 0;
  const host = runInNewContext(source + "\n" + entry + "\nhost", {
    newCreationIntentId: () => "req-" + ++next, boardLifetime,
    AbortSignal, apiRequest,
    document: { documentElement: { dataset: {} }, getElementById() {} },
    navigator: { language: "en" }, matchMedia: () => ({}),
    window: { miniapp, ReactDOM: { createRoot: () => ({ render() {} }) }, addEventListener() {} },
    ensureStyle() {}, installActionHints() {}, h() {}, LocaleBoundary() {},
  });
  return { boardLifetime, host };
}

test("MiniMax: first approval, a missing target and draft uncertainty never trigger automatic reads or sends", async () => {
  const decisions = ["PERMISSION_DENIED", "SESSION_NOT_FOUND", undefined, { title: "  A\nB ", get lastAssistantText() { return noAccess(); } }];
  const drafts = [];
  const { host } = miniApp({
    session: { async get(...args) {
      assert.deepEqual(args, []);
      const result = decisions.shift();
      if (typeof result === "string") throw { code: result };
      return result;
    }, run: noAccess },
    host: { composer: { async append(text) {
      drafts.push(text);
      const code = ["USER_CANCELLED", "TARGET_UNAVAILABLE", "RESULT_UNKNOWN"][drafts.length - 1];
      if (code) throw { code };
    } } },
  });
  assert.equal(decisions.length, 4);
  assert.deepEqual(drafts, []);
  for (const status of ["denied", "unbound", "unbound"]) assert.equal((await host.captureCurrent()).status, status);
  assert.deepEqual({ ...await host.captureCurrent() }, { status: "ready", title: "A B" });
  for (const status of ["cancelled", "unbound", "unknown"]) {
    assert.equal(await host.appendDraft(" reviewed\n"), status);
  }
  assert.deepEqual(drafts, Array(3).fill(" reviewed\n"));
});

test("MiniMax: a replaced composer cannot receive a draft from the previous target", async () => {
  const app = { host: { composer: { append: noAccess } } };
  const { host } = miniApp(app);
  const place = host.appendDraft;
  app.host.composer = { append: noAccess };
  assert.equal(await place("reviewed"), "unavailable");
  assert.equal(host.appendDraft, null);
});

test("MiniMax: switching observers and expiring a page retire queued text readers as well as late events", async () => {
  const observers = [], closed = [], reads = [];
  const { boardLifetime, host } = miniApp({
    session: { get: noAccess, observe({ requestId }, { onEvent }) {
      const stream = Promise.withResolvers();
      observers.push({ ...stream, onEvent, requestId });
      return stream.promise;
    } },
    agent: { cancel(id) { closed.push(id); } },
  });
  const watch = id => host.conversations.watch(id, (_, getText) => reads.push(getText), noAccess);
  const emit = (i, sessionId) => observers[i].onEvent({
    sessionId, type: "turn.finished", status: "finished", get text() { return noAccess(); },
  });
  const pause = watch("a");
  emit(0, "a");
  pause();
  const stop = watch("b");
  observers[0].resolve();
  await observers[0].promise;
  emit(0, "a");
  emit(1, "b");
  boardLifetime.connectionExpired = true;
  emit(1, "b");
  assert.deepEqual(reads.map(read => read()), ["", ""]);
  stop();
  assert.deepEqual(closed, ["req-1", "req-2"]);
});

test("MiniMax: cancelled or expired reads discard late approvals before inspecting private results", async () => {
  for (const expired of [false, true]) {
    const request = new AbortController();
    const result = Promise.withResolvers();
    const { boardLifetime, host } = miniApp({ session: { get: () => result.promise, list: () => result.promise } });
    const pending = [host.conversations.read("a", request.signal), host.conversations.list(request.signal)];
    const title = expired && host.captureCurrent();
    if (expired) boardLifetime.connectionExpired = true;
    else request.abort();
    result.resolve({ get sessionId() { return noAccess(); }, get title() { return noAccess(); }, get sessions() { return noAccess(); } });
    await Promise.all(pending.map(call => assert.rejects(call, { code: "CANCELLED" })));
    if (title) assert.equal((await title).status, "failed");
  }
});

test("MiniMax: a host-ended observer or a denied title read retires pending reads without inspecting them", async () => {
  for (const reason of ["observer", "title"]) {
    const late = Promise.withResolvers(), stream = Promise.withResolvers();
    let calls = 0, stopped = 0;
    const { host } = miniApp({
      session: {
        async get(id) {
          if (!id) throw { code: "PERMISSION_DENIED" };
          if (++calls === 1) return late.promise;
          return { sessionId: id, title: "New grant", status: "idle" };
        },
        list: () => late.promise,
        observe: () => stream.promise,
      },
      agent: { cancel() { stopped++; } },
    });
    const source = host.conversations;
    const pending = [source.read("a"), source.list()];
    const stop = source.watch("a", noAccess, () => {});
    if (reason === "observer") {
      stream.resolve();
      await stream.promise;
    } else {
      assert.equal((await host.captureCurrent()).status, "denied");
    }
    late.resolve({ get sessionId() { return noAccess(); }, get sessions() { return noAccess(); } });
    await Promise.all(pending.map(call => assert.rejects(call, { code: "CANCELLED" })));
    stop();
    assert.equal(stopped, reason === "observer" ? 0 : 1);
    assert.equal(calls, 1);
    assert.equal((await source.read("a")).title, "New grant");
  }
});

test("MiniMax: obsolete page callbacks cannot start a fresh read, observer, AI turn or draft append", async () => {
  const calls = [];
  const record = name => () => { calls.push(name); };
  const { boardLifetime, host } = miniApp({
    session: { get: record("get"), list: record("list"), observe: record("observe") },
    agent: { run: record("run"), cancel: noAccess },
    host: { composer: { append: record("append") } },
  });
  const { captureCurrent, appendDraft, conversations: api } = host;
  assert.deepEqual(calls, []);
  const signal = new AbortController().signal;
  const queued = host.reviewProject("confirmed just before expiry", signal);
  boardLifetime.connectionExpired = true;
  await assert.rejects(queued, { code: "AGENT_NOT_STARTED", reason: "CANCELLED" });
  await assert.rejects(api.analyze("stale", signal), { code: "AGENT_NOT_STARTED", reason: "CANCELLED" });
  await assert.rejects(api.read("a"), { code: "CANCELLED" });
  await assert.rejects(api.list(), { code: "CANCELLED" });
  assert.throws(() => api.watch(null, noAccess, noAccess), { code: "CANCELLED" });
  assert.equal((await captureCurrent()).status, "failed");
  assert.equal(await appendDraft("stale"), "unavailable");
  assert.equal(host.captureCurrent, null);
  assert.equal(host.appendDraft, null);
  assert.deepEqual(calls, []);
});

test("MiniMax: list only recent metadata, keep names distinct, and check identity before touching a reply", async () => {
  const rows = [
    { sessionId: "design", workspaceDir: "/source/project-a/", updatedAtMs: 200 },
    { sessionId: "design", workspaceDir: "/source/obsolete", updatedAtMs: 100 },
    { sessionId: "review", workspaceDir: "D:\\source\\project-b\\" },
    { sessionId: "general", workspaceDir: "/source/default", isDefaultWorkspace: true },
    { sessionId: "  " },
  ].map(row => ({ title: "Report", isDefaultWorkspace: false, ...row, get lastAssistantText() { return noAccess(); } }));
  const requests = [];
  const api = conversations({ session: {
    async list() { return { sessions: rows }; },
    async get(...args) {
      requests.push(args);
      if (!args.length) return undefined;
      return { sessionId: "review", status: "idle", get lastAssistantText() { return noAccess(); } };
    },
  } });
  const list = await api.list();
  assert.deepEqual(Array.from(list, r => [r.id, r.title, r.workspaceTitle]), [
    ["design", "Report", "project-a"], ["review", "Report", "project-b"], ["general", "Report", undefined],
  ]);
  assert.equal(list[0].updatedAt, 200);
  assert.doesNotMatch(JSON.stringify(list), /source|obsolete/);
  for (const id of ["", "  ", null, "design", undefined]) {
    await assert.rejects(api.read(id), { code: "SESSION_NOT_FOUND" });
  }
  assert.deepEqual(requests, [["design"], []]);
});

test("MiniMax: only complete idle replies are usable and interrupted turns cannot reuse the prior reply", async () => {
  let session;
  const api = conversations({ session: { async get() { return session; } } });
  for (const status of ["running", "error", "aborted", "unknown", undefined]) {
    session = { sessionId: "a", status, get lastAssistantText() { return noAccess(); } };
    const result = await api.read("a");
    assert.equal(result.status, status === "running" ? "running" : "pending");
    assert.equal(Object.hasOwn(result, "text"), false);
  }
  session = { sessionId: "a", status: "idle", lastAssistantText: "\n  " };
  assert.equal((await api.read("a")).status, "pending");
  session.lastAssistantText = "Current verified reply";
  assert.equal((await api.read("a")).text, session.lastAssistantText);
});

test("MiniMax: single-chat intermediate replies and events from another session cannot become final", () => {
  let emit, cancelled;
  const api = conversations({
    session: { get: noAccess, observe(options, { onEvent }) { emit = onEvent; return new Promise(() => {}); } },
    agent: { cancel(id) { cancelled = id; } },
  });
  const replies = [];
  const collect = (row, getText) => replies.push([row.status, getText()]);
  const stop = api.watch("a", collect, noAccess);
  const ignored = (type, status, sessionId = "a") => emit({ type, status, sessionId, get text() { return noAccess(); } });
  ignored("turn.started");
  ignored("message.committed");
  ignored("turn.finished", "aborted");
  ignored("turn.finished", "finished", "b");
  emit({ sessionId: "a", type: "turn.finished", status: "finished", text: "latest" });
  stop();
  ignored("turn.finished", "finished");
  assert.equal(cancelled, "test-request");
  assert.deepEqual(replies, [["running", ""], ["committed", ""], ["aborted", ""], ["idle", "latest"]]);
  const stopAll = api.watch(null, collect, noAccess);
  emit({ sessionId: "a", type: "message.committed", text: "global final" });
  assert.deepEqual(replies.at(-1), ["committed", "global final"]);
  stopAll();
});

test("MiniMax: respect unavailable methods while supporting clients without a capability registry", () => {
  const app = { session: { get: noAccess, list: noAccess, observe: noAccess }, agent: { run: noAccess, cancel: noAccess } };
  const fallback = conversations(app);
  for (const key of ["watch", "list", "read", "analyze"]) assert.equal(typeof fallback[key], "function");
  const limited = conversations({ ...app, capabilities: { has: name => !["agent.cancel", "session.list"].includes(name) } });
  for (const key of ["watch", "list", "analyze"]) assert.equal(limited[key], null);
  assert.equal(conversations({ ...app, capabilities: { has: () => false } }), null);
});

test("MiniMax: isolate analysis and project reviews until the actual host run settles", async () => {
  const active = new Set(), finished = Promise.withResolvers(), launched = Promise.withResolvers();
  const released = Promise.withResolvers();
  const { host } = miniApp({ session: { get: noAccess }, agent: {
    async run({ requestId }) {
      assert.ok(active.has(requestId));
      if (requestId === "req-1") { launched.resolve(); return finished.promise; }
      return { status: "finished", text: "Reviewed" };
    }, cancel() {},
  } }, async (route, options) => {
    assert.equal(route, "/analysis");
    const { requestId, running } = JSON.parse(options.body);
    if (running) active.add(requestId);
    else { active.delete(requestId); if (!active.size) released.resolve(); }
    return { ok: true };
  });
  const controller = new AbortController();
  const pending = host.conversations.analyze("data", controller.signal);
  await launched.promise;
  controller.abort();
  await assert.rejects(pending, { code: "NO_RESULT" });
  assert.equal(await host.reviewProject("prompt", new AbortController().signal), "Reviewed");
  assert.deepEqual([...active], ["req-1"]);
  finished.resolve({ status: "aborted" });
  await released.promise;
  assert.equal(active.size, 0);
});

test("MiniMax: never dispatch an internal agent if the board cannot confirm isolation", async () => {
  for (const error of [new Error("timeout"), { status: 401 }]) {
    let calls = 0;
    const signals = [];
    const { host } = miniApp({ agent: { run() { calls++; }, cancel: noAccess } }, async (_, options) => {
      signals.push(JSON.parse(options.body).running);
      throw error;
    });
    await assert.rejects(host.reviewProject("data", new AbortController().signal), { code: "AGENT_NOT_STARTED" });
    assert.equal(calls, 0);
    assert.deepEqual(signals, [true, false]);
  }
});

test("MiniMax: release the analysis block on denial but explain and keep it for an unknown host outcome", async () => {
  for (const code of ["PERMISSION_DENIED", "BUSY", "RESULT_UNKNOWN", "AGENT_OUTCOME_UNKNOWN", "NO_TERMINAL_STATUS"]) {
    const signals = [];
    const { host } = miniApp({ agent: { async run() {
      if (code === "NO_TERMINAL_STATUS") return { text: "not a final reply" };
      throw { code };
    }, cancel: noAccess } }, async (_, options) => {
      signals.push(JSON.parse(options.body).running);
      return { ok: true };
    });
    const unknown = code.endsWith("_UNKNOWN") || code === "NO_TERMINAL_STATUS";
    await assert.rejects(host.reviewProject("data", new AbortController().signal),
      unknown ? { code: "NO_RESULT", outcomeUnknown: true } : { code: "AGENT_NOT_STARTED" });
    assert.deepEqual(signals, unknown ? [true] : [true, false]);
  }
});

test("MiniMax: stop promptly on a tool, a question or a failed denial even when the host hangs", async () => {
  for (const type of ["tool.started", "question.requested", "permission.requested", "abort"]) {
    const run = new AbortController(), cancelled = [], replies = [];
    let late;
    const api = conversations({ session: { get: noAccess }, agent: {
      run(_, { onEvent }) {
        late = onEvent;
        if (type === "abort") run.abort();
        else onEvent({ type });
        return new Promise(() => {});
      },
      cancel(id) { cancelled.push(id); return new Promise(() => {}); },
      async reply({ decision }) { replies.push(decision); throw new Error(); },
    } });
    await assert.rejects(api.analyze("only the synthetic text", run.signal), err => err.code === "NO_RESULT");
    late({ type: "permission.requested" });
    run.abort();
    assert.deepEqual(cancelled, ["test-request"]);
    assert.deepEqual(replies, type === "permission.requested" ? ["deny"] : []);
  }
});

test("MiniMax: only a direct, pre-turn run rejection proves non-dispatch", async () => {
  for (const reason of ["PERMISSION_DENIED", "APPROVAL_REQUIRED", "NOT_PERMITTED", "BUSY", "INVALID_ARGUMENTS", "CANCELLED"]) {
    for (const type of ["run.queued", "turn.started"]) {
      let calls = 0;
      const api = conversations({ session: { get: noAccess }, agent: {
        async run(_, { onEvent }) {
          calls++;
          onEvent({ type });
          throw { code: reason, message: "private host details" };
        },
        cancel: noAccess,
      } });
      await assert.rejects(api.analyze("synthetic", new AbortController().signal), err => {
        assert.deepEqual({ ...err }, type === "run.queued" ? { code: "AGENT_NOT_STARTED", reason } : { code: "NO_RESULT" });
        return true;
      });
      assert.equal(calls, 1);
    }
  }
});

test("MiniMax: uncertain or aborted turns preserve billing uncertainty and cannot spoof a safe rejection", async () => {
  for (const response of [{ status: "error" }, { status: "aborted" }, { code: "RESULT_UNKNOWN" },
    { code: "AGENT_NOT_STARTED", reason: "PERMISSION_DENIED" }, { code: "USER_CANCELLED" }]) {
    const api = conversations({ session: { get: noAccess }, agent: {
      async run() { if (response.code) throw response; return response; }, cancel: noAccess,
    } });
    await assert.rejects(api.analyze("synthetic", new AbortController().signal), err => err.code === "NO_RESULT");
  }
});
