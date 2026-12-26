import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../client/board-data.js", import.meta.url), "utf8");
const settle = () => new Promise((resolve) => setImmediate(resolve));

// The real state hook and shared scheduler run against a manually settled
// transport so hiding one surface cannot be mistaken for cancelling them all.
function fixture() {
  const timers = new Map(), listeners = new Set(), pending = [];
  let now = 0, id = 0, current, language = "zh", opens = 0, closes = 0;
  const doc = { hidden: false, baseURI: "http://test.local/",
    addEventListener: (_n, fn) => listeners.add(fn), removeEventListener: (_n, fn) => listeners.delete(fn) };
  const effect = (fn, deps) => {
    const cell = current.slot(), owner = current;
    if (!cell.deps || deps.some((item, i) => !Object.is(item, cell.deps[i]))) {
      owner.effects.push(() => { cell.cleanup?.(); cell.deps = deps; cell.cleanup = fn(); });
    }
  };
  const React = {
    useEffect: effect, useLayoutEffect: effect,
    useRef(value) { return current.slot().ref ||= { current: value }; },
    useState(value) { const cell = current.slot();
      if (!("value" in cell)) cell.value = typeof value === "function" ? value() : value;
      return [cell.value, (next) => { cell.value = typeof next === "function" ? next(cell.value) : next; }]; },
    useCallback(fn, deps) { const cell = current.slot();
      if (!cell.deps || deps.some((item, i) => !Object.is(item, cell.deps[i]))) { cell.deps = deps; cell.fn = fn; }
      return cell.fn; },
  };
  const ctx = vm.createContext({ React, document: doc, API: "/api", URL, POLL_MS: 4000, POLL_SCAN_MS: 1200,
    AbortController, t: (key) => key, activeLanguage: () => language, useActiveLanguage: () => language,
    setTimeout(fn, delay) { const key = ++id; timers.set(key, { at: now + delay, fn }); return key; },
    clearTimeout: (key) => timers.delete(key),
    EventSource: class { constructor() { opens++; } addEventListener() {} close() { closes++; } },
    apiRequest(_route, { signal }, cached) {
      let release;
      const promise = new Promise((resolve) => { release = resolve; });
      pending.push({ signal, unchanged() {
        cached.notModified = true;
        release(cached.payload);
      }, finish(title, scanning = false) {
        cached.etag = "tag:" + title; cached.notModified = false;
        release(cached.payload = { tasks: [{ id: title }], scan: { state: scanning ? "running" : "done" } });
      } });
      return promise;
    },
  });
  vm.runInContext(source, ctx);
  function surface() {
    const cells = [];
    const owner = { effects: [], index: 0, slot() { return cells[this.index++] ||= {}; } };
    return { render(active) {
      current = owner; owner.index = 0; const result = ctx.useBoardData(active);
      for (const apply of owner.effects.splice(0)) apply();
      return result;
    }, unmount() { for (const cell of cells) cell.cleanup?.(); } };
  }
  return { surface, pending, listeners, streams: () => [opens, closes],
    locale(value) { language = value; },
    tick(ms) { const end = now + ms;
      while (true) {
        const entry = [...timers.entries()].sort(([, a], [, b]) => a.at - b.at)[0];
        if (!entry || entry[1].at > end) break;
        now = entry[1].at; timers.delete(entry[0]); entry[1].fn();
      }
      now = end;
    } };
}

test("visible surfaces share local edits and an authoritative 304 reconciles every copy", async () => {
  const f = fixture(), main = f.surface(), side = f.surface();
  main.render(true); side.render(true);
  f.pending[0].finish("server"); await settle();
  main.render(true).setData(data => ({ ...data, tasks: [{ id: "optimistic" }] }));
  assert.equal(side.render(true).data.tasks[0].id, "optimistic");
  const read = side.render(true).reload(true);
  f.pending[1].unchanged(); await read;
  for (const view of [main, side]) assert.equal(view.render(true).data.tasks[0].id, "server");
  main.unmount(); side.unmount();
});

test("a poll during a pending write keeps its patch only until settlement", async () => {
  const f = fixture(), main = f.surface(), side = f.surface();
  main.render(true); side.render(true);
  f.pending[0].finish("server"); await settle();
  const release = main.render(true).setData(data => ({ ...data, tasks: [{ id: "pending" }] }), true);
  const read = side.render(true).reload(true);
  f.pending[1].unchanged(); await read;
  assert.equal(main.render(true).data.tasks[0].id, "pending");
  release();
  const synced = main.render(true).reload(true);
  f.pending[2].unchanged(); await synced;
  assert.equal(side.render(true).data.tasks[0].id, "server");
  main.unmount(); side.unmount();
});

test("collapsed side stops HTTP/SSE, ignores its abandoned reply, and catches up once on reopen", async () => {
  const f = fixture(), side = f.surface();
  const initial = side.render(false);
  assert.equal(initial.connectionExpired, false);
  assert.equal(initial.error, null);
  f.tick(20_000);
  assert.equal(f.pending.length, 0); assert.deepEqual(f.streams(), [0, 0]);
  side.render(true); f.pending[0].finish("previous", true); await settle();
  assert.equal(side.render(true).data.tasks[0].id, "previous");
  f.tick(1200); assert.equal(f.pending.length, 2, "visible scan polls faster");
  assert.equal(side.render(false).data.tasks[0].id, "previous");
  assert.equal(f.pending[1].signal.aborted, true, "last surface cancels its pending transport immediately");
  assert.deepEqual(f.streams(), [1, 1]); assert.equal(f.listeners.size, 0);
  f.locale("en"); await side.render(false).reload(true); f.tick(20_000);
  assert.equal(f.pending.length, 2, "no read from locale changes, callbacks, or timers while hidden");
  side.render(true); side.render(true);
  assert.equal(f.pending.length, 3, "reopen starts one fresh request");
  f.pending[1].finish("late-before-hide"); await settle();
  assert.equal(side.render(true).data.tasks[0].id, "previous");
  f.pending[2].finish("new"); await settle();
  assert.equal(side.render(true).data.tasks[0].id, "new");
  side.unmount(); assert.deepEqual(f.streams(), [2, 2]);
});

test("main and visible side share one catch-up; a hidden side does not interrupt main sync", async () => {
  const f = fixture(), main = f.surface(), side = f.surface();
  main.render(true); side.render(true); assert.equal(f.pending.length, 1);
  f.pending[0].finish("both"); await settle();
  assert.equal(main.render(true).data.tasks[0].id, "both"); assert.equal(side.render(true).data.tasks[0].id, "both");
  f.tick(4000); assert.equal(f.pending.length, 2);
  side.render(false); assert.equal(f.pending[1].signal.aborted, false, "the main board still uses this read");
  f.pending[1].finish("main-only"); await settle();
  assert.equal(main.render(true).data.tasks[0].id, "main-only");
  assert.equal(side.render(false).data.tasks[0].id, "both");
  assert.deepEqual(f.streams(), [1, 0]);
  f.tick(4000); side.render(true);
  assert.equal(f.pending.length, 3, "side joins the main surface's active poll");
  f.pending[2].finish("fresh"); await settle();
  assert.equal(main.render(true).data.tasks[0].id, "fresh"); assert.equal(side.render(true).data.tasks[0].id, "fresh");
  side.unmount(); main.unmount(); assert.deepEqual(f.streams(), [1, 1]);
});
