import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createKanbanService } from "../server/service.mjs";
import { createLocalSourceController } from "../server/local-source-commands.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const project = "p_00000000-0000-4000-8000-000000000000";
const scope = "project:" + project;
const base = Date.UTC(2026, 0, 1);
const opts = { automatic: true };
const noWork = { updated: [], issues: [] };
const reference = (key, title = "before", at = base) => ({
  tool: key.tool, directory: key.directory, nativeId: key.tool + "-fixture", title, at,
});

function boardFixture(t, connections, read, autoScan = true) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: base + 10_000 });
  // The system under test uses a disposable DSH home and an injected in-memory
  // adapter. No real workspace, session index, model or external process is used.
  const f = cardFixture({
    createStore, createEmptyState, createKanbanService: (options) => createKanbanService({ ...options, localPreview: read }),
  }, 1, (state) => {
    const directory = path.join(process.env.DSH_HOME, "fixture-project");
    state.settings.autoScan = autoScan;
    state.settings.aiEnabled = false;
    state.projects = [{ id: project, name: "Test project" }];
    state.localSources = connections.map((connection) => ({ directory, scope, ignored: [], ...connection }));
    Object.assign(state.tasks[0], { projectId: project, externalRefs: state.localSources.map((key) => reference(key)) });
  });
  t.after(f.dispose);
  async function settled() {
    const until = performance.now() + 15000;
    for (;;) {
      const { data } = await f.board();
      if (data.scan.finishedAt && data.scan.state !== "running") return data;
      assert.ok(performance.now() < until, "synthetic board scan timed out");
      await new Promise(setImmediate);
    }
  }
  return { ...f, settled };
}

test("startup scan respects restored consent and pause; a manual board scan can refresh manual-only connections", async (t) => {
  const calls = [];
  const f = boardFixture(t, [{ tool: "claude", autoRefresh: true },
    { tool: "opencode" }, { tool: "workbuddy", autoRefresh: true, paused: true }], (key) => {
    calls.push(key.tool);
    return { rows: [reference(key, "refreshed-" + calls.length, Date.now() + calls.length)] };
  });

  // A backup with every source enabled must not grant new background access.
  const backup = { state: f.disk() };
  for (const c of backup.state.localSources) { c.autoRefresh = true; delete c.paused; }
  const preview = await f.command("backup.preview", { backup });
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  const restored = await f.command("backup.restore", { backup, ...preview.data.data });
  assert.equal(restored.status, 200, JSON.stringify(restored.data));
  t.mock.timers.tick(3000);
  const auto = await f.settled();
  assert.equal(auto.scan.manual, false);
  assert.equal(auto.scan.resultKind, "complete");
  assert.deepEqual(auto.scan.externalSourceIssues, []);
  assert.deepEqual(calls, ["claude"]);
  assert.deepEqual(auto.tasks[0].externalRefs.map((r) => r.title), ["refreshed-1", "before", "before"]);

  t.mock.timers.tick(1);
  assert.equal((await f.command("scan.start", { mode: "incremental" })).status, 200);
  const manual = await f.settled();
  assert.equal(manual.scan.manual, true);
  assert.deepEqual(calls, ["claude", "claude", "opencode"]);
  assert.deepEqual(manual.tasks[0].externalRefs.map((r) => r.title), ["refreshed-2", "refreshed-3", "before"]);
});

test("an interval board scan owns the read lane for its tick; standalone sync still works with board autoscan off", async (t) => {
  const calls = [];
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const f = boardFixture(t, [{ tool: "claude", autoRefresh: true }, { tool: "opencode" }], async (key) => {
    calls.push(key.tool); entered.resolve();
    await release.promise;
    return { rows: [reference(key, "maybe-" + calls.length, Date.now())] };
  }, false);
  t.mock.timers.tick(3000); // Startup scan disabled; allow only the interval path below.
  assert.equal((await f.command("settings.update", { patch: { autoScan: true } })).status, 200);
  try {
    t.mock.timers.tick(2000);
    // Board scan yields for background session discovery; the independent timer
    // must not reserve the source lane before that scan can reach its source phase.
    assert.deepEqual(calls, []);
    await entered.promise;
    assert.equal((await f.board()).data.scan.state, "running");
  } finally { release.resolve(); }
  const first = await f.settled();
  assert.equal(first.scan.resultKind, "complete");
  assert.equal(first.scan.updatedTasks, 1);
  assert.deepEqual(calls, ["claude"]);
  assert.equal((await f.command("settings.update", { patch: { autoScan: false } })).status, 200);
  t.mock.timers.tick(300_000); // Existing 5-minute success cooldown now elapsed.
  await new Promise(setImmediate);
  assert.deepEqual(calls, ["claude", "claude"]);
  assert.equal((await f.board()).data.scan.startedAt, first.scan.startedAt);
});

function controllerFixture(connections, read) {
  const state = {
    projects: [{ id: project, workspaceId: "fixture" }],
    localSources: connections.map((c) => ({ ...c, directory: path.resolve("synthetic"), scope, ignored: [] })),
  };
  state.tasks = state.localSources.map((key) => ({ id: key.tool, projectId: project, externalRefs: [reference(key)] }));
  const c = createLocalSourceController({
    getState: () => state, isStopped: () => false, isStateWriteBlocked: () => false, projectAssignment() {},
    touchTask() {}, commitState(update) { update(); }, localPreview: read,
  });
  function setting(op, key, patch) {
    const payload = { ...key, ...patch };
    const ret = c.commands[op](payload);
    c.onCommandSettled(op, payload, ret._key);
  }
  return { state, c, setting, auto: () => c.refreshConnectedForScan("fixture", undefined, opts),
    manual: () => c.refreshConnectedForScan("fixture") };
}

test("automatic board scans and the timer share both success and failure cooldowns; manual scan can retry immediately", async (t) => {
  let now = base + 100, broken = true, reads = 0;
  t.mock.method(Date, "now", () => now);
  const { c, auto, manual } = controllerFixture([{ tool: "opencode", autoRefresh: true }], (key) => {
    reads++;
    if (broken) throw new Error("locked");
    return { rows: [reference(key, "fresh", now)] };
  });
  assert.deepEqual((await auto()).issues, [{ tool: "opencode", status: "failed", reason: "locked", count: 1 }]);
  now += 899_999;
  assert.deepEqual(await auto(), noWork);
  await c.refreshNextSource();
  assert.equal(reads, 1);
  now++;
  await c.refreshNextSource();
  assert.equal(reads, 2);
  assert.deepEqual(await auto(), noWork);
  broken = false;
  assert.deepEqual(await manual(), { updated: ["opencode"], issues: [] });
  now += 299_999;
  assert.deepEqual(await auto(), noWork);
  await c.refreshNextSource();
  assert.equal(reads, 3);
  now++;
  assert.deepEqual(await auto(), { updated: ["opencode"], issues: [] });
  await c.refreshNextSource();
  assert.equal(reads, 4);
});

test("automatic consent revoked during I/O drops in-flight and queued results, without a partial warning or extra reads", async () => {
  const reads = [];
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const { state, c, setting, auto } = controllerFixture([{ tool: "claude", autoRefresh: true },
    { tool: "opencode", autoRefresh: true }], async (key) => {
    reads.push(key.tool); entered.resolve(); await release.promise;
    return { rows: [reference(key, "stale", base + 1)] };
  });
  const job = auto();
  await entered.promise;
  setting("source.autoRefresh", state.localSources[0], { enabled: false });
  setting("source.pause", state.localSources[1], { paused: true });
  // Even while the lane is busy, intentionally ineligible targets do not generate "deferred" issues.
  assert.deepEqual(await auto(), noWork);
  release.resolve();
  assert.deepEqual(await job, noWork);
  assert.deepEqual(reads, ["claude"]);
  assert.deepEqual(state.tasks.map((task) => task.externalRefs[0].title), ["before", "before"]);
  assert.ok(c.metadataSources().every((src) => src.sync === null));
});

test("turning off background sync does not cancel an explicit manual read in progress", async () => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const { state, setting, manual } = controllerFixture([{ tool: "claude", autoRefresh: true }], async (key) => {
    entered.resolve(); await release.promise;
    return { rows: [reference(key, "explicit", base + 1)] };
  });
  const job = manual();
  await entered.promise;
  setting("source.autoRefresh", state.localSources[0], { enabled: false });
  release.resolve();
  assert.deepEqual(await job, { updated: ["claude"], issues: [] });
  assert.equal(state.tasks[0].externalRefs[0].title, "explicit");
});
