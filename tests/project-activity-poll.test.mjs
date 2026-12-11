import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../client/projects.js", import.meta.url), "utf8");
const viewHelpers = readFileSync(new URL("../client/task-views.js", import.meta.url), "utf8");
const sourceDirectoryKey = vm.runInNewContext(viewHelpers.slice(viewHelpers.indexOf("function sourceDirectoryKey("),
  viewHelpers.indexOf("function matchingSourceWorkspaces(")) + "\nsourceDirectoryKey");
const turn = () => new Promise((resolve) => setImmediate(resolve));

// Exercise the component's render, effect/cleanup and retry button with controllable
// host replies. Aborting a mock read deliberately doesn't prevent a late success.
function mount({ hidden = false } = {}) {
  const listeners = new Set(), timers = new Map(), requests = [], slots = [];
  const effects = new Map();
  let cursor = 0, nextId = 1;
  const doc = { hidden, addEventListener: (_, f) => listeners.add(f), removeEventListener: (_, f) => listeners.delete(f) };
  const React = {
    useState(initial) {
      const id = cursor++;
      const slot = slots[id] ??= { value: initial };
      return [slot.value, (next) => { slot.value = typeof next === "function" ? next(slot.value) : next; }];
    },
    useRef(current) { return slots[cursor++] ??= { current }; },
    useEffect(setup, deps) {
      const id = cursor++, slot = slots[id] ??= {};
      if (!slot.deps || !deps.every((value, i) => Object.is(slot.deps[i], value))) {
        effects.set(id, () => { slot.cleanup?.(); slot.deps = deps; slot.cleanup = setup(); });
      }
    },
  };
  const ProjectActivity = vm.runInNewContext(source + "\nProjectActivity;", {
    React, document: doc, AbortController, sourceDirectoryKey, t: (x) => x, toolNameOf: (x) => x, relTime: () => "",
    h: (type, props, ...children) => ({ type, props, children }),
    setTimeout(fn, delay) { const id = nextId++; timers.set(id, { fn, delay }); return id; },
    clearTimeout: (id) => timers.delete(id),
    command(op, payload, signal) {
      assert.equal(op, "source.activity");
      return new Promise((resolve, reject) => requests.push({ ...payload, signal, reject, succeed: (rows) => resolve({ data: { rows } }) }));
    },
  });
  let props = { scope: "project:a", connections: [{ directory: "/demo", tool: "opencode", ignored: [] }], tasks: [] };
  const flush = () => { for (const apply of effects.values()) apply(); effects.clear(); };
  return {
    timers, requests, listeners, flush,
    render(changes = {}, commit = true) {
      props = { ...props, ...changes };
      cursor = 0;
      const node = ProjectActivity(props);
      if (commit) flush();
      return node;
    },
    visible(shown) { doc.hidden = !shown; for (const listener of listeners) listener(); },
    tick(delay) {
      assert.deepEqual([...timers.values()].map((t) => t.delay), [delay], "exactly one timer with expected backoff");
      const [[id, { fn }]] = timers; timers.delete(id); fn();
    },
    unmount() { for (const slot of slots) slot.cleanup?.(); },
  };
}
const row = (title) => ({ title, nativeId: title, tool: "opencode", directory: "/demo" });
function text(node) {
  if (Array.isArray(node)) return node.map(text).join("");
  return node && typeof node === "object" ? text(node.children) : String(node ?? "");
}
function button(node, label) {
  if (Array.isArray(node)) return node.map((child) => button(child, label)).find(Boolean);
  if (!node || typeof node !== "object") return undefined;
  return node.type === "button" && text(node) === label ? node : button(node.children, label);
}

test("project activity: hidden mount and repeated foreground events share one read and one timer", async () => {
  const f = mount({ hidden: true });
  f.render();
  assert.equal(f.requests.length, 0);
  assert.equal(f.timers.size, 0);
  assert.equal(f.listeners.size, 1);
  for (let i = 0; i < 6; i++) { f.visible(false); f.visible(true); }
  assert.equal(f.requests.length, 1);
  assert.equal(f.timers.size, 0);
  f.requests[0].succeed([row("initial")]); await turn();
  assert.match(text(f.render()), /initial/);
  assert.equal(f.timers.size, 1);
  f.visible(false);
  assert.equal(f.timers.size, 0);
  f.visible(true);
  assert.equal(f.requests.length, 2);
  f.visible(false);
  f.requests[1].succeed([row("still same scope")]); await turn();
  assert.equal(f.timers.size, 0, "settling while hidden schedules nothing");
  f.visible(true);
  f.requests[2].succeed([]); await turn();
  f.tick(60_000);
  assert.equal(f.requests.length, 4);
  f.unmount();
  assert.equal(f.requests[3].signal.aborted, true);
  f.requests[3].succeed([row("late")]); await turn();
  assert.equal(f.listeners.size, 0);
  assert.equal(f.timers.size, 0);
});

test("project activity: switching scope or connection filters hides stale rows during render and ignores late replies", async () => {
  const f = mount();
  f.render();
  f.requests[0].succeed([row("first project row")]); await turn();
  assert.match(text(f.render()), /first project row/);
  f.tick(60_000); // Simulate a slow read for A as the user switches to project B with the same directory.
  assert.doesNotMatch(text(f.render({ scope: "project:b" }, false)), /first project row/);
  f.flush();
  assert.equal(f.requests[1].signal.aborted, true);
  assert.deepEqual(f.requests.map((r) => r.scope), ["project:a", "project:a", "project:b"]);
  f.requests[2].succeed([row("second project row")]); await turn();
  f.requests[1].succeed([row("stale first project")]); await turn();
  assert.match(text(f.render()), /second project row/);
  assert.doesNotMatch(text(f.render()), /stale first project/);
  assert.doesNotMatch(text(f.render({
    connections: [{ directory: "/demo", tool: "opencode", ignored: ["second project row"] }],
  }, false)), /second project row/);
  f.flush();
  assert.equal(f.timers.size, 0);
  assert.equal(f.requests.length, 4);
  f.unmount();
  f.requests[3].reject(new Error("stale error")); await turn();
  assert.equal(f.timers.size, 0);
});

test("project activity: repeated manual retries queue one forced refresh without exposing the superseded result", async () => {
  const f = mount();
  f.render();
  f.requests[0].reject(new Error("temporarily unavailable")); await turn();
  const retry = button(f.render(), "刷新来源").props.onClick;
  f.tick(120_000);
  retry(); retry();
  assert.equal(f.requests.length, 2, "do not overlap the in-progress normal read");
  f.requests[1].succeed([row("old cached result")]); await turn();
  assert.equal(f.requests.length, 3);
  assert.equal(f.requests[2].refresh, true);
  assert.doesNotMatch(text(f.render()), /old cached result/);
  retry(); f.visible(false); f.visible(true);
  f.requests[2].succeed([row("fresh result")]); await turn();
  assert.match(text(f.render()), /fresh result/);
  assert.doesNotMatch(text(f.render()), /temporarily unavailable/);
  f.tick(60_000);
  assert.deepEqual(f.requests.map((r) => r.refresh), [false, false, true, false]);
  f.unmount();
  f.requests[3].succeed([]); await turn();
  assert.equal(f.timers.size, 0);
});
