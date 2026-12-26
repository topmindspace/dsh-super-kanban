import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createLocalSourceController } from "../server/local-source-commands.mjs";
import { SUGGESTED_TOOLS } from "../server/source-records.mjs";

const directory = path.resolve("synthetic-source-workspace");
const target = { scope: "ws:sample", directory };
const workspace = { id: "sample", path: directory };
const scope = "project:sample";
const connection = (i, project = scope) => ({ scope: project, tool: "opencode", directory: path.join(directory, String(i)), ignored: [] });
const busy = { code: "busy" };

// Every adapter read is manually settled. Some deliberately finish *after*
// cancellation, as already queued worker messages can do; no index is opened.
function fixture(localSources = [], currentWorkspace = workspace) {
  const calls = [];
  let stopped = false;
  const state = { localSources, projects: [{ id: "sample" }, { id: "other" }], settings: {}, tasks: [] };
  const c = createLocalSourceController({ getState: () => state, isStopped: () => stopped,
    workspaceFromPayload: ({ workspaceId }) => workspaceId === currentWorkspace.id && currentWorkspace,
    boardWorkspaces: () => [currentWorkspace], projectAssignment: (id) => assert.ok(state.projects.some(p => p.id === id)),
    localPreview(input, { signal } = {}) {
      const gate = Promise.withResolvers();
      calls.push({ input, signal, resolve: gate.resolve, reject: gate.reject });
      return gate.promise;
    },
  });
  return { c, calls, state, stop() { stopped = true; c.clearCaches(); }, match: () => c.commands["source.matches"]({ targets: [target] }),
    suggest: () => c.commands["source.suggest"](target), activity: (params = {}) => c.commands["source.activity"]({ scope, ...params }) };
}
const matches = (set, tool) => set.forEach(call => call.resolve({ directories: call.input.tool === tool ? [directory] : [] }));
const suggestions = (set, tool) => set.forEach(call => call.resolve({ matched: call.input.tool === tool }));
function activity(set, prefix) {
  for (const [i, { input, resolve }] of set.entries()) {
    const id = prefix + i;
    resolve({ rows: [{ tool: input.tool, directory: input.directory, nativeId: id, title: id, at: 1000 + i }], more: false });
  }
}

test("a workspace changing its main directory or exclusion mid-read cannot expose a stale external page", async () => {
  for (const filter of ["all", "ignored"]) {
    const current = { ...workspace };
    const binding = { ...target, tool: "opencode", ignored: filter === "ignored" ? ["old0"] : [] };
    const f = fixture([binding], current);
    const list = () => f.c.commands["source.list"]({ ...binding, filter });
    for (const change of [{ path: path.join(directory, "next") }, { included: false }]) {
      const pending = list();
      Object.assign(current, change);
      activity(f.calls.slice(-1), "old");
      await assert.rejects(pending, { code: "invalid-input" });
      Object.assign(current, { ...workspace, included: true });
    }
    const fresh = list();
    activity(f.calls.slice(-1), filter === "ignored" ? "old" : "current");
    const page = await fresh;
    assert.deepEqual(page.rows.map(row => row.nativeId), [filter === "ignored" ? "old0" : "current0"]);
    assert.equal(Boolean(page.token), filter !== "ignored");
    assert.equal(f.calls.length, 3);
    assert.deepEqual(f.state.tasks, []);
  }
});

test("MiniMax is only read when explicitly requested, never by project badges or suggestions", async () => {
  const f = fixture();
  const check = f.match();
  matches(f.calls, "minimax");
  assert.deepEqual((await check).matches, []);
  const start = f.calls.length;
  const suggest = f.suggest();
  suggestions(f.calls.slice(start), "minimax");
  assert.deepEqual((await suggest).tools, []);
  assert.ok(f.calls.length > 0 && f.calls.every(call => call.input.tool !== "minimax"));
  const explicit = f.c.commands["source.directories"]({ tools: ["minimax"] });
  assert.equal(f.calls.at(-1).input.tool, "minimax");
  f.calls.at(-1).resolve({ directories: [{directory,at:123}] });
  assert.equal((await explicit).directories[0].directory, directory);
});

test("unknown aliases and the current DSH host cannot impersonate a local metadata adapter", async () => {
  const f = fixture();
  for (const tool of ["MiniMax Code", "minimax-code", "dsh"]) {
    const params = { ...target, tool };
    for (const op of ["source.directories", "source.preview", "source.list"]) {
      await assert.rejects(f.c.commands[op](params), { code: "invalid-input" });
    }
    await assert.rejects(f.c.commands["source.preview"]({ ...target, tools: ["codex", tool] }), { code: "invalid-input" });
  }
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.state.localSources, []);
});

test("both callers joining directory detection reject a replaced board, even if it still contains the same workspace", async () => {
  const f = fixture(), n = SUGGESTED_TOOLS.length;
  const first = f.match(), joined = f.match();
  const old = Promise.allSettled([first, joined]);
  assert.equal(f.calls.length, n);
  f.c.onCommandSettled("backup.restore", {});
  const fresh = f.match();
  const current = f.calls.slice(n);
  matches(f.calls.slice(0, n), "claude");
  const statuses = (await old).map(r => r.status === "rejected" ? r.reason.code : r.status);
  assert.deepEqual(statuses, ["busy", "busy"]);
  assert.ok(f.calls.slice(0, n).every(call => call.signal?.aborted));
  const alsoFresh = f.match();
  assert.equal(f.calls.length, n * 2);
  matches(current, "opencode");
  const results = await Promise.all([fresh, alsoFresh, f.match()]);
  for (const result of results) assert.deepEqual(result.matches, [{ ...target, tools: ["opencode"] }]);
  assert.deepEqual(f.state.localSources, []);
});

test("a cache-hit directory read cannot publish pre-reset matches after a same-turn restore", async () => {
  const f = fixture();
  const warm = f.match();
  matches(f.calls, "opencode");
  assert.equal((await warm).matches.length, 1);
  const old = f.match();
  f.c.onCommandSettled("board.reset", {});
  await assert.rejects(old, busy);
});

test("a cancelled suggestion finalizer cannot remove the replacement or duplicate its permission-neutral lookup", async () => {
  const f = fixture(), n = SUGGESTED_TOOLS.length;
  const old = f.suggest();
  f.c.clearCaches();
  const fresh = f.suggest();
  const before = f.calls.slice(0, n), current = f.calls.slice(n);
  suggestions(before, "claude");
  await assert.rejects(old, busy);
  const joined = f.suggest();
  assert.equal(f.calls.length, n * 2);
  assert.ok(before.every(call => call.signal?.aborted));
  suggestions(current, "opencode");
  const [a, b] = await Promise.all([fresh, joined]);
  assert.equal(a.token, b.token);
  assert.deepEqual(a.tools, ["opencode"]);
  assert.deepEqual(f.state.localSources, []);
  assert.throws(() => f.c.commands["source.connectSuggested"]({ token: b.token, tools: ["claude"] }), { code: "invalid-input" });
});

test("forcing a full ten-connection overview releases its old reads immediately without donating slots to another project", async () => {
  const f = fixture([...Array.from({ length: 10 }, (_, i) => connection(i)), connection(99, "project:other")]);
  const old = f.activity(), first = f.calls.slice();
  assert.equal(first.length, 10);
  const fresh = f.activity({ refresh: true, joinableOnly: true }), current = f.calls.slice(10);
  assert.equal(current.length, 10, "refresh must be able to launch a full new overview");
  assert.ok(first.every(call => call.signal?.aborted));
  first[0].reject(new Error("locked"));
  activity(first.slice(1), "stale");
  const previous = await old;
  assert.deepEqual(previous.rows, []);
  assert.deepEqual(previous.errors, [], "late errors are as stale as late rows");
  assert.equal((await f.activity({ scope: "project:other" })).errors.length, 1);
  assert.equal(f.calls.length, 20, "settling the superseded jobs cannot free the replacement's slots");
  const joined = f.activity(), forcedAgain = f.activity({ refresh: true });
  assert.equal(f.calls.length, 20, "two windows refreshing together do not cancel each other");
  activity(current, "fresh");
  for (const result of await Promise.all([fresh, joined, forcedAgain, f.activity()])) {
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.coverage, { read: 10, total: 10 });
    assert.equal(result.rows.length, 6);
    assert.ok(result.rows.every(r => r.nativeId.startsWith("fresh")));
  }
  const other = f.activity({ scope: "project:other" });
  assert.equal(f.calls.length, 21);
  activity(f.calls.slice(20), "other");
  assert.deepEqual((await other).coverage, { read: 1, total: 1 });
  assert.deepEqual(f.state.tasks, []);
});

test("a finished activity row cannot borrow a connection reopened while the overview waits for its peer", async () => {
  const one = connection(1), two = connection(2);
  const f = fixture([one, two]);
  const reading = f.activity();
  activity(f.calls.slice(0, 1), "stale");
  await new Promise(setImmediate); // One source is cached, the other still in flight.
  for (const paused of [true, false]) {
    const payload = { ...one, paused };
    const { _key } = f.c.commands["source.pause"](payload);
    f.c.onCommandSettled("source.pause", payload, _key);
  }
  activity(f.calls.slice(1), "current");
  const result = await reading;
  assert.deepEqual(result.rows.map(row => row.nativeId), ["current0"]);
  assert.deepEqual(result.coverage, { read: 1, total: 2 });
});

test("stopping the service aborts legacy single-tool directory discovery rather than delivering its late directory", async () => {
  const f = fixture(), discover = f.c.commands["source.directories"];
  const old = discover({ tool: "opencode" });
  assert.deepEqual(f.calls[0].input, { tool: "opencode", discover: true });
  f.stop();
  f.calls[0].resolve({ directories: [{ directory, at: 7 }], more: false });
  await assert.rejects(old, busy);
  assert.ok(f.calls[0].signal?.aborted);
});

test("restoring during multi-tool directory discovery permits immediate rediscovery but its old result cannot expose hints or release the new read", async () => {
  const binding = connection(4), f = fixture([binding]);
  const discover = f.c.commands["source.directories"];
  const payload = { tools: ["opencode", "claude"] };
  const old = discover(payload);
  const before = f.calls.slice();
  f.c.onCommandSettled("backup.restore", {});
  const fresh = discover(payload);
  const grouped = Promise.allSettled([old, fresh]);
  const current = f.calls.slice(before.length);
  before.forEach(job => job.resolve({ directories: [{ directory, at: 1 }], more: false }));
  await assert.rejects(old, busy);
  assert.equal(current.length, 2);
  assert.ok(before.every(job => job.signal?.aborted));
  // This chooser is explicitly global, independent of unrelated board connections.
  f.c.onCommandSettled("source.disconnect", binding, f.c.commands["source.disconnect"](binding)._key);
  assert.ok(current.every(job => !job.signal.aborted));
  await assert.rejects(discover({ tool: "opencode" }), busy);
  const folder = path.resolve("other-synthetic-directory-not-on-this-board");
  current[0].resolve({ directories: [{ directory: folder, at: 4 }], more: true });
  current[1].reject(new Error("locked"));
  const [{ status: oldStatus }, { status, value }] = await grouped;
  assert.equal(oldStatus, "rejected"); assert.equal(status, "fulfilled");
  assert.deepEqual(value.directories, [{ directory: folder, at: 4, tools: ["opencode"] }]);
  assert.equal(value.more, true);
  assert.deepEqual(value.errors.map(e => e.tool), ["claude"]);
  assert.deepEqual(f.state.localSources, []); assert.deepEqual(f.state.tasks, []);
});
