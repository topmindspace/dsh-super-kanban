import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createKanbanService } from "../server/service.mjs";
import { createLocalSourceController } from "../server/local-source-commands.mjs";
import { normalizeSourceScanIssues } from "../server/source-records.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const project = "p_00000000-0000-4000-8000-000000000000";
const scope = "project:" + project;
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const oldTime = Date.UTC(2026, 0, 1);

function seed(t, tools, adapter) {
  let directory;
  const f = cardFixture({
    createStore, createEmptyState, createKanbanService: (opts) => createKanbanService({ ...opts, localPreview: adapter }),
  }, 1, (state) => {
    directory = path.join(process.env.DSH_HOME, "private-fixture");
    state.projects = [{ id: project, name: "Fixture", archived: false }];
    state.localSources = tools.map((tool) => ({ scope, tool, directory, ignored: [] }));
    Object.assign(state.tasks[0], { projectId: project, externalRefs: tools.map((tool) => ({
      tool, nativeId: tool + "-native", directory, title: "old-" + tool, at: oldTime,
    })) });
  });
  t.after(f.dispose);
  async function scan() {
    const start = await f.command("scan.start", { mode: "incremental" });
    assert.equal(start.status, 200, JSON.stringify(start.data));
    const until = Date.now() + 12000;
    while (Date.now() < until) {
      const { data } = await f.board();
      if (data.scan.startedAt === start.data.data.startedAt && data.scan.state !== "running") return data;
      await tick();
    }
    assert.fail("scan did not settle in synthetic fixture");
  }
  async function detail(startedAt) {
    const res = await f.command("scan.details", { startedAt });
    assert.equal(res.status, 200);
    return res.data.data;
  }
  return { ...f, scan, detail, directory };
}

function freshRow({ tool, directory }) {
  return { rows: [{ tool, directory, nativeId: tool + "-native", title: "new-" + tool, at: oldTime + 1 }] };
}
const issue = (tool, status, reason, count = 1) => ({ tool, status, reason, count });

test("scan keeps a sibling refresh, persists safe failure details, and retries sources on a normal rescan only", async (t) => {
  let broken = true;
  const calls = [];
  const f = seed(t, ["opencode", "claude", "workbuddy"], (key) => {
    calls.push(key.tool);
    assert.deepEqual(key.ids, [key.tool + "-native"]);
    if (broken && key.tool === "opencode") throw new Error("locked");
    if (broken && key.tool === "workbuddy") throw new Error("EIO at /private/db/secret-name");
    return freshRow(key);
  });
  const first = await f.scan();
  assert.deepEqual(calls.sort(), ["claude", "opencode", "workbuddy"]);
  assert.equal(first.scan.resultKind, "partial");
  assert.equal(first.scan.updatedTasks, 1);
  assert.equal(first.scan.sessionReadFailures, 0);
  assert.match(first.scan.message, /扫描部分完成/);
  assert.match(first.scan.message, /2 个失败，0 个待重试/);
  assert.deepEqual(first.tasks[0].externalRefs.map((r) => r.title).sort(), ["new-claude", "old-opencode", "old-workbuddy"]);
  const expected = [issue("opencode", "failed", "locked"), issue("workbuddy", "failed", "unreadable")];
  assert.deepEqual(first.scan.externalSourceIssues, expected);
  const details = await f.detail(first.scan.startedAt);
  assert.deepEqual(details.updatedIds, ["card-0"]);
  assert.deepEqual(details.failures, []);
  assert.doesNotMatch(JSON.stringify(details), /private-fixture|secret-name|-native/);
  assert.doesNotMatch(JSON.stringify(first.localSources.map((src) => src.sync)), /secret-name/);
  assert.equal((await f.command("scan.retry", { startedAt: first.scan.startedAt })).status, 400);

  f.restart();
  assert.deepEqual((await f.detail(first.scan.startedAt)).scan.externalSourceIssues, expected);
  broken = false;
  const next = await f.scan();
  assert.equal(next.scan.resultKind, "complete");
  assert.deepEqual(next.scan.externalSourceIssues, []);
  assert.deepEqual(next.tasks[0].externalRefs.map((r) => r.title).sort(), ["new-claude", "new-opencode", "new-workbuddy"]);
  assert.deepEqual((await f.detail(first.scan.startedAt)).scan.externalSourceIssues, expected);
});

test("a concurrent local preview makes a zero-change board scan partial/deferred, not failed or successful", async (t) => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const f = seed(t, ["opencode"], async (key) => {
    if (!key.ids) {
      entered.resolve();
      await release.promise;
      return { rows: [] };
    }
    return freshRow(key);
  });
  const preview = f.command("source.preview", { scope, tool: "opencode", directory: f.directory, existingOnly: true });
  try {
    await entered.promise;
    const { scan } = await f.scan();
    assert.equal(scan.resultKind, "partial");
    assert.equal(scan.updatedTasks, 0);
    assert.match(scan.message, /0 个失败，1 个待重试/);
    assert.deepEqual(scan.externalSourceIssues, [issue("opencode", "deferred", "busy")]);
    assert.deepEqual((await f.detail(scan.startedAt)).failures, []);
  } finally { release.resolve(); await preview; }
  assert.equal((await f.scan()).scan.resultKind, "complete");
});

test("scoped refresh excludes paused and other workspaces, checks invalidation after I/O and preserves prior successes", async () => {
  const first = { tool: "claude", scope, directory: path.resolve("synthetic", "scope") };
  const second = { ...first, tool: "opencode" };
  const third = { ...first, tool: "workbuddy" };
  const state = {
    projects: [{ id: project, workspaceId: "mine" }],
    localSources: [first, second, third, { ...first, scope: "ws:unrelated" }, { ...first, tool: "antigravity", paused: true }],
    tasks: [first, second, third].map((x) => ({ id: x.tool, projectId: project, externalRefs: [{
      ...x, nativeId: x.tool + "-native", title: "old-" + x.tool, at: oldTime,
    }] })),
  };
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const calls = [];
  const controller = createLocalSourceController({
    getState: () => state, isStopped: () => false, isStateWriteBlocked: () => false, projectAssignment() {},
    commitState: (change) => change(), touchTask() {},
    localPreview: async (key) => {
      calls.push(key.tool);
      if (key.tool === second.tool) { entered.resolve(); await release.promise; }
      return freshRow(key);
    },
  });
  const pending = controller.refreshConnectedForScan("mine");
  await entered.promise;
  controller.clearCaches(); // Invalidates both the pending read and any remaining sources.
  release.resolve();
  const result = await pending;
  assert.deepEqual(calls, ["claude", "opencode"]);
  assert.deepEqual(result.updated, ["claude"]);
  assert.deepEqual(result.issues, [issue("opencode", "deferred", "changed"), issue("workbuddy", "deferred", "changed")]);
  assert.equal(state.tasks[1].externalRefs[0].title, "old-opencode");
});

test("portable issue summaries whitelist fields, aggregate matching groups, and cap counts at 100 connections", () => {
  assert.deepEqual(normalizeSourceScanIssues(null), []);
  const normal = normalizeSourceScanIssues([
    { ...issue("opencode", "failed", "locked"), error: "/private/session" },
    issue("opencode", "failed", "locked", 3),
    { ...issue("/private/dir", "deferred", "/private/path", 999999), directory: "/private/dir" },
    issue("claude", "deferred", "busy"), { reason: null }, { status: { toString: 7 } },
  ]);
  assert.deepEqual(normal, [issue("opencode", "failed", "locked", 4), issue(null, "deferred", "unavailable", 96)]);
  assert.deepEqual(normalizeSourceScanIssues(normal), normal);
});
