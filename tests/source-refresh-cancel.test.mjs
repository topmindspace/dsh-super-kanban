import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { previewLocalIndex } from "../server/local-sources.mjs";
import { createLocalSourceController } from "../server/local-source-commands.mjs";

test("cancelled adapter calls stop before cloning input or waiting for a running worker", async () => {
  const skipped = AbortSignal.abort(new Error("scan already stopped"));
  await assert.rejects(previewLocalIndex({ invalidToClone() {} }, { signal: skipped }), error => error === skipped.reason);
  const running = new AbortController();
  // Unsupported adapter name ensures no local source is accessed.
  const read = previewLocalIndex({ tool: "fixture-not-a-tool", discover: true }, { signal: running.signal });
  running.abort(new Error("owner cancelled scan"));
  await assert.rejects(read, error => error === running.signal.reason);
});

test("cancelled external intake releases the refresh lane and a new scan applies only new metadata", async () => {
  const source = { scope: "project:demo", tool: "opencode", directory: path.resolve("/fixture"), autoImport:true, autoImportSince: Date.now() - 1000, ignored:[] };
  const state = { projects: [{ id:"demo" }], localSources: [source], tasks: [] };
  const entered = Promise.withResolvers();
  let count = 0;
  const c = createLocalSourceController({
    getState: () => state, projectAssignment: () => "demo",
    isStopped: () => false, isStateWriteBlocked: () => false, commitState: fn => fn(),
    createTask: fields => { const task = { ...fields, id:"fresh-task" }; state.tasks.push(task); return task; },
    localPreview: async (_input, { signal } = {}) => {
      if (++count === 1) return new Promise((_resolve, reject) => {
        entered.resolve(signal);
        signal?.addEventListener("abort", () => reject(signal.reason), { once:true });
      });
      return { rows: [{ tool: source.tool, directory: source.directory, nativeId: "fresh", title:"Fresh result", at:Date.now() }] };
    },
  });
  const abort = new AbortController();
  const pending = c.refreshConnectedForScan(null, abort.signal);
  const readSignal = await entered.promise;
  abort.abort();
  assert.equal(readSignal?.aborted, true);
  assert.equal(readSignal.reason, abort.signal.reason);
  const cancelled = await pending;
  assert.deepEqual(cancelled, { updated: [], issues: [{ status:"deferred", reason:"unavailable", tool:"opencode", count:1 }] });
  assert.deepEqual(state.tasks, []);
  assert.deepEqual((await c.refreshConnectedForScan()).created, ["fresh-task"]);
  assert.equal(state.tasks[0].externalRefs[0].title, "Fresh result");
});


test("clearing an old source binding cancels an in-flight explicit preview", async () => {
  const source = { scope:"project:demo", tool:"opencode", directory:path.resolve("/fixture"), ignored:[] };
  const state = { projects:[{id:"demo"}], localSources:[source], tasks:[] };
  const entered = Promise.withResolvers();
  let count = 0;
  const c = createLocalSourceController({
    getState: () => state, projectAssignment: () => "demo", isStopped: () => false,
    localPreview: async (_input, { signal } = {}) => {
      if (++count === 1) return new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once:true });
        entered.resolve(signal);
      });
      return { rows: [] };
    },
  });
  const pending = c.commands["source.list"](source);
  const signal = await entered.promise;
  c.clearCaches();
  assert.equal(signal?.aborted, true);
  await assert.rejects(pending, { code:"busy" });
  assert.deepEqual((await c.commands["source.list"](source)).rows, []);
});

test("a burst of index previews reuses at most three workers and queued cancellation is isolated", async () => {
  const { createHook } = await import("node:async_hooks");
  let created = 0;
  const hook = createHook({init(_id, type) { if (type === "WORKER") created++; }}).enable();
  try {
    const row = {tool:"codex", directory:path.resolve("/example"), ids:[]};
    const jobs = Array.from({length:24}, () => previewLocalIndex(row));
    const controller = new AbortController();
    const queued = previewLocalIndex(row, {signal:controller.signal});
    controller.abort(new Error("queued cancellation"));
    await assert.rejects(queued, /queued cancellation/);
    assert.deepEqual(await Promise.all(jobs), Array(24).fill({rows:[], more:false}));
    assert.ok(created <= 3, String(created));
    await assert.rejects(previewLocalIndex({...row, invalid() {}}), /clone/i);
    assert.deepEqual(await previewLocalIndex(row), {rows:[],more:false});
  } finally { hook.disable(); }
});
