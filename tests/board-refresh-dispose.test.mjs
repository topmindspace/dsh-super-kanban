import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// Run the shipped factory and the actual Cordis effect, not a reimplementation of unsubscribe.
// Timer/event callbacks are kept by the fixture so events already queued before disposal can be replayed.
const source = readFileSync(new URL("../client.js", import.meta.url), "utf8")
  .replace("return { apply, inject:", "return { apply, subscribeBoardRefresh, requestBoardState, fetchToolCallDetail, inject:");
function fixture({ honorAbort = false } = {}) {
  let plugin, serial = 0;
  const streams = [], timers = new Map(), listeners = new Set(), requests = [];
  const document = { hidden: false, body: { style: {} }, baseURI: "http://fixture.invalid/",
    addEventListener(name, fn) { if (name === "visibilitychange") listeners.add(fn); },
    removeEventListener(name, fn) { if (name === "visibilitychange") listeners.delete(fn); } };
  class Events {
    static CLOSED = 2;
    constructor() { this.readyState = 1; this.events = new Map(); this.closes = 0; streams.push(this); }
    addEventListener(name, fn) { this.events.set(name, fn); }
    close() { this.readyState = 2; this.closes++; }
  }
  const window = { __ModuleLoader__: { load({factory}) { plugin = factory(() => ({ Component: class {} })); } } };
  vm.runInNewContext(source, { window, document, URL, AbortController, AbortSignal, EventSource: Events,
    setTimeout(fn, delay) { const id = ++serial; timers.set(id, {fn, delay}); return id; }, clearTimeout(id) { timers.delete(id); },
    fetch(_url, options) { const {promise, resolve, reject} = Promise.withResolvers();
      if (honorAbort) options.signal.addEventListener("abort", () => reject(options.signal.reason), {once: true});
      requests.push({headers: options.headers, signal: options.signal, finish(tag, payload = { tasks: [{ id: tag }] }) { resolve({ ok: true, status: 200, headers: {get: () => tag},
        json: async () => payload }); } }); return promise; } });
  function apply() {
    let cleanup;
    plugin.apply({ get: name => name === "locale" ? {getSnapshot: () => ({active: "zh"})} : undefined,
      effect(setup, label) { if (label === "super-kanban: cleanup") cleanup = setup(); },
      slots: {inject() {}}, sidebarRightTabs: {register() {}} });
    assert.equal(typeof cleanup, "function");
    return cleanup;
  }
  return { plugin, streams, timers, listeners, requests, apply, notify() {
    streams.at(-1).events.get("scan")();
    const entry = [...timers].find(([, item]) => item.delay === 180); assert.ok(entry);
    timers.delete(entry[0]); entry[1].fn();
  } };
}

test("DSH teardown before React page/side unmount (also repeated cleanup) releases the controller exactly once", () => {
  const f = fixture(), stopHost = f.apply();
  const stopPage = f.plugin.subscribeBoardRefresh(() => {}), stopSide = f.plugin.subscribeBoardRefresh(() => {});
  assert.equal(f.streams.length, 1);
  stopHost();
  assert.doesNotThrow(() => { stopPage(); stopSide(); stopPage(); stopHost(); });
  assert.equal(f.streams[0].closes, 1);
  assert.equal(f.timers.size, 0); assert.equal(f.listeners.size, 0);
});

test("old host, same-callback cleanup and queued SSE/poll cannot retire the new host or poison its request cache", async () => {
  const f = fixture(), oldHost = f.apply();
  let registered = 0, other = 0;
  const page = () => { registered++; };
  const oldPage = f.plugin.subscribeBoardRefresh(page), oldSide = f.plugin.subscribeBoardRefresh(() => {});
  const stale = f.plugin.requestBoardState(), oldStream = f.streams[0], visible = [...f.listeners][0];
  oldStream.events.get("scan")();
  const queued = [...f.timers.values()].map(x => x.fn);
  // Same module factory reapplied before the old Cordis disposal callback, as can happen in reload.
  const currentHost = f.apply(), pageOff = f.plugin.subscribeBoardRefresh(page);
  const sideOff = f.plugin.subscribeBoardRefresh(() => { other++; });
  const current = f.plugin.requestBoardState();
  assert.notEqual(current, stale, "the previous host's in-flight request may not become the new host's state");
  assert.equal(f.requests[0].signal.aborted, true, "reapplying the host ends its old transport");
  assert.equal(f.requests[1].signal.aborted, false);
  assert.equal(f.streams.length, 2);
  oldHost(); oldPage(); oldSide(); oldPage();
  for (const fire of queued) fire();
  visible(); for (const name of ["changed", "scan", "open", "error"]) oldStream.events.get(name)();
  assert.equal(registered, 0); assert.equal(other, 0);
  assert.equal(f.plugin.requestBoardState(), current, "old teardown or queued callbacks invalidated the current in-flight read");
  f.requests[1].finish("new"); await current.promise; f.requests[0].finish("old"); await stale.promise;
  const again = f.plugin.requestBoardState(); assert.equal(f.requests[2].headers["If-None-Match"], "new");
  f.requests[2].finish("new"); await again.promise;
  f.notify(); assert.equal(registered, 1); assert.equal(other, 1);
  pageOff(); pageOff(); assert.equal(f.streams[1].closes, 0);
  f.notify(); assert.equal(other, 2); assert.equal(registered, 1);
  sideOff(); currentHost(); assert.deepEqual(f.streams.map(s => s.closes), [1, 1]);
  assert.equal(f.timers.size, 0); assert.equal(f.listeners.size, 0);
});

test("same-host duplicate callback registration has a new lease; genuine last release still retires pending requests", async () => {
  const f = fixture(), stopHost = f.apply(); let calls = 0;
  const same = () => { calls++; };
  const obsolete = f.plugin.subscribeBoardRefresh(same);
  const latest = f.plugin.subscribeBoardRefresh(same);
  obsolete(); obsolete();
  f.notify(); assert.equal(calls, 1);
  const previous = f.plugin.requestBoardState();
  latest(); latest(); assert.equal(f.streams[0].closes, 1);
  const close = f.plugin.subscribeBoardRefresh(same), next = f.plugin.requestBoardState();
  assert.notEqual(previous, next); f.requests[1].finish("current"); await next.promise;
  f.requests[0].finish("abandoned"); await previous.promise;
  obsolete(); latest(); f.notify(); assert.equal(calls, 2);
  close(); stopHost(); assert.deepEqual(f.streams.map(s => s.closes), [1, 1]);
});

test("shared transport stops at the last live surface, not on stale or sibling cleanup; reopening starts a fresh read", async () => {
  const f = fixture({ honorAbort: true }), stopHost = f.apply();
  const pageOff = f.plugin.subscribeBoardRefresh(() => {}), sideOff = f.plugin.subscribeBoardRefresh(() => {});
  const old = f.plugin.requestBoardState();
  const aborted = assert.rejects(old.promise, { name: "AbortError" });
  pageOff(); pageOff();
  assert.equal(f.plugin.requestBoardState(), old); assert.equal(f.requests[0].signal.aborted, false);
  sideOff();
  assert.equal(f.requests[0].signal.aborted, true); await aborted;
  const nextOff = f.plugin.subscribeBoardRefresh(() => {}), next = f.plugin.requestBoardState();
  pageOff(); sideOff(); assert.equal(f.requests[1].signal.aborted, false);
  f.requests[1].finish("fresh"); assert.equal((await next.promise).tasks[0].id, "fresh");
  nextOff(); stopHost(); assert.equal(f.timers.size, 0);
});

test("a late command preview from a retired board never replaces the newer preview on reopen", async () => {
  const f = fixture(); f.apply();
  const read=f.plugin.fetchToolCallDetail, payload = description => ({found:true,toolCall:{callId:"a",name:"example",description}});
  const old=read("session","a"); const stop=f.apply();
  const fresh=read("session","a"); f.requests[1].finish(null,payload("New")); await fresh;
  f.requests[0].finish(null,payload("Old")); await old;
  assert.equal((await read("session","a")).toolCall.description,"New");
  stop();
});

test("approval detail reads coalesce and a retired host or superseded retry cannot repopulate their cache", async () => {
  const f = fixture(), old = f.apply(), read = f.plugin.fetchToolCallDetail;
  const current = {found:true,toolCall:{callId:"a",name:"example",description:"Current description"}};
  const stale = {found:true,toolCall:{callId:"a",name:"example",description:"Past description"}};
  const first = read("one","a"), joined = read("one","a");
  assert.equal(f.requests.length,1,"share simultaneous reads of one preview");
  const stop = f.apply(); old();
  assert.equal(f.requests[0].signal.aborted,true);
  const next = read("one","a"); f.requests[1].finish(null,current);
  assert.equal((await next).toolCall.description,"Current description");
  f.requests[0].finish(null,stale);
  assert.equal((await first).found,false); assert.equal((await joined).found,false);
  assert.equal((await read("one","a")).toolCall.description,"Current description");
  const delayed = read("one","a",{fresh:true}), retry = read("one","a",{fresh:true});
  f.requests[3].finish(null,{found:true,toolCall:{callId:"different",name:"example"}});
  assert.equal((await retry).found,false);
  f.requests[2].finish(null,stale); assert.equal((await delayed).found,false);
  const last = read("one","a"); assert.equal(f.requests.length,5);
  f.requests[4].finish(null,current); assert.equal((await last).toolCall.description,"Current description");
  stop(); assert.equal(f.timers.size,0);
});
