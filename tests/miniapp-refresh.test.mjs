import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

// Run the assembled transport, shared state hook and scheduler together. Each
// request and event is manually settled so disconnect races are deterministic.
const source = new vm.Script(assembleClient({ web: true }) +
  "\n;({ boardLifetime, useBoardData, subscribeBoardRefresh, apiRequest, command })");
const settle = () => new Promise(resolve => setImmediate(resolve));
const expired = { code: "connection-expired", status: 401 };

function fixture(miniApp = true) {
  const timers = new Map(), events = [], listeners = new Set(), requests = [];
  const cells = [], cleanups = [];
  let index, mounted = false;
  const effect = run => { if (!mounted) cleanups.push(run()); };
  const React = {
    Component: class {}, useSyncExternalStore: (_, get) => get(),
    useCallback: fn => fn, useLayoutEffect: effect, useEffect: effect,
    useState(value) {
      const key = index++;
      if (!(key in cells)) cells[key] = typeof value === "function" ? value() : value;
      return [cells[key], next => { cells[key] = next; }];
    },
    useRef(value) { return cells[index++] ||= { current: value }; },
  };
  const document = { baseURI: "http://fixture.local/", documentElement: { lang: "zh" },
    addEventListener: (_, fn) => listeners.add(fn), removeEventListener: (_, fn) => listeners.delete(fn) };
  class EventSource {
    static CLOSED = 2;
    handlers = {};
    constructor() { events.push(this); }
    addEventListener(name, fn) { this.handlers[name] = fn; }
    close() { this.readyState = EventSource.CLOSED; }
  }
  const api = source.runInNewContext({ URL, React, document, EventSource, AbortController,
    setTimeout(fn, delay) { timers.set(fn, delay); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    fetch(url, options) {
      return new Promise(resolve => requests.push({ url, options,
        finish(status, body) { resolve({ ok: status === 200, status, json: async () => body }); } }));
    },
  });
  if (miniApp) api.boardLifetime.transport = { connectedPollMs: 45000, expiredMessage: () => "连接失效，请先复制草稿" };
  return { ...api, timers, requests, events, listeners,
    delays: () => [...timers.values()].sort((a, b) => a - b),
    fire(delay) {
      const fn = [...timers].find(([, ms]) => ms === delay)?.[0];
      assert.ok(fn, `missing timer at ${delay}ms`);
      timers.delete(fn);
      fn();
    },
    render() { index = 0; const board = api.useBoardData(); mounted = true; return board; },
    unmount() { cleanups.splice(0).forEach(cleanup => cleanup?.()); cells.length = 0; mounted = false; },
  };
}

test("MiniMax polls slowly only while SSE is live, with prompt updates and reconnect catch-up", () => {
  const f = fixture();
  let calls = 0;
  const release = f.subscribeBoardRefresh(() => { calls++; });
  const source = f.events[0];
  assert.deepEqual(f.delays(), [4000]);
  source.handlers.open();
  assert.deepEqual(f.delays(), [45000]);
  source.handlers.changed();
  source.handlers.scan();
  f.fire(180);
  assert.equal(calls, 1);
  release.setScanning(true);
  assert.deepEqual(f.delays(), [1200]);
  release.setScanning(false);
  source.readyState = 0; // Browser-managed reconnect.
  source.handlers.error();
  const [fallback] = f.timers.keys();
  source.handlers.error();
  assert.ok(f.timers.has(fallback), "repeated errors must not postpone polling");
  assert.deepEqual(f.delays(), [4000]);
  f.fire(4000);
  source.handlers.open();
  f.fire(180);
  assert.equal(calls, 3);
  assert.deepEqual(f.delays(), [45000]);
  source.close();
  source.handlers.error();
  assert.deepEqual(f.delays(), [3000, 4000]);
  f.fire(3000);
  source.handlers.open(); // Late callback from the obsolete stream.
  assert.deepEqual(f.delays(), [4000]);
  f.events[1].handlers.open();
  assert.deepEqual(f.delays(), [180, 45000]);
  release();
  assert.equal(f.timers.size + f.listeners.size, 0);
});

test("MiniMax 401 on the initial read stops refresh without exposing the response or waiting forever", async () => {
  const f = fixture();
  f.render();
  f.requests[0].finish(401, { error: "private-host-detail" });
  await settle();
  const board = f.render();
  assert.equal(board.loading, false);
  assert.equal(board.connectionExpired, true);
  assert.equal(board.error, "连接失效，请先复制草稿");
  assert.doesNotMatch(board.error, /private-host-detail/);
  assert.equal(f.timers.size + f.listeners.size, 0);
  assert.equal(f.events[0].readyState, 2);
  await board.reload(false);
  await assert.rejects(f.command("project.update", {}), expired);
  assert.equal(f.requests.length, 1);
  f.unmount();
  const remounted = f.render();
  assert.equal(remounted.connectionExpired, true);
  assert.equal(remounted.loading, false);
  assert.equal(f.requests.length, 1);
  assert.equal(f.events.length, 1);
  f.unmount();
});

test("read-only writes stay local and an expired session takes precedence over storage state", async () => {
  const f = fixture();
  f.render();
  f.requests[0].finish(200, { tasks: [], storage: { writable: false } });
  await settle();
  const board = f.render();
  await assert.rejects(f.command("idea.promote", {}), { code: "storage-unavailable", status: 503 });
  assert.equal(f.requests.length, 1);
  const read = board.reload(true);
  f.requests[1].finish(401);
  await read;
  await assert.rejects(f.command("idea.promote", {}), expired);
  assert.equal(f.requests.length, 2);
  f.unmount();
});

test("MiniMax 401 on a write preserves local changes and cancels pending events and state reads", async () => {
  const f = fixture();
  f.render();
  f.requests[0].finish(200, { tasks: [] });
  await settle();
  const board = f.render();
  const local = { tasks: [{ title: "local changes" }] };
  board.setData(local);
  const read = board.reload(true);
  const write = f.command("project.update", {});
  const source = f.events[0];
  source.handlers.changed();
  source.close();
  source.handlers.error();
  f.requests[2].finish(401);
  await assert.rejects(write, expired);
  assert.equal(f.requests[1].options.signal.aborted, true);
  f.requests[1].finish(200, { tasks: [] }); // Transport ignored the abort.
  assert.equal(await read, null);
  assert.equal(f.render().data, local);
  assert.equal(f.render().connectionExpired, true);
  assert.equal(f.boardLifetime.active, true);
  source.handlers.open();
  source.handlers.changed();
  f.subscribeBoardRefresh(() => assert.fail("expired page must never restart polling"));
  await assert.rejects(f.apiRequest("/export"), expired);
  assert.equal(f.requests.length, 3);
  assert.equal(f.events.length, 1);
  assert.equal(f.timers.size + f.listeners.size, 0);
  f.unmount();
});

for (const [host, status] of [["DSH", 401], ["MiniMax", 503]]) {
  test(`${host} HTTP ${status} remains retryable`, async () => {
    const f = fixture(host === "MiniMax");
    f.render();
    f.events[0].handlers.open();
    f.requests[0].finish(status, { message: "retry this request" });
    await settle();
    assert.equal(f.render().connectionExpired, false);
    assert.equal(f.render().error, "retry this request");
    f.fire(4000);
    f.requests[1].finish(200, { tasks: [] });
    await settle();
    assert.equal(f.render().error, null);
    assert.deepEqual(f.delays(), [host === "DSH" ? 4000 : 45000]);
    f.unmount();
  });
}
