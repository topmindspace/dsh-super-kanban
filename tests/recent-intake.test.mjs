import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRecentIntake } from "../server/recent-intake.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { request } from "./helpers/card-write-fixture.mjs";
import { directory, ids, privateText, stamp, syntheticIndexes } from "./helpers/source-indexes.mjs";

const other = path.resolve("/another", path.basename(directory));
const projectId = "p_" + crypto.randomUUID();
const key = { tool: "codex", directory, scope: "project:" + projectId };
const pick = (row, title = row.title) => ({ token: row.token, title, projectId: row.projectId });
const row = (nativeId, title, extra) => ({ tool: key.tool, directory, nativeId, title, at: Date.now(), ...extra });
const fake = rows => async input => input.discover
  ? { directories: [...new Set(rows.filter(r => r.tool === input.tool).map(r => r.directory))].map(directory => ({ directory, at: Date.now() })) }
  : { rows: rows.filter(r => r.tool === input.tool && r.directory === input.directory) };

async function board(t, standalone, localPreview, prepare) {
  const { createKanbanService } = await import("../server/service.mjs");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "recent-intake-"));
  const old = process.env.DSH_HOME;
  process.env.DSH_HOME = path.join(home, ".dsh");
  const state = createEmptyState();
  state.settings.autoScan = false;
  state.settings.aiEnabled = false;
  state.projects = [{ id: projectId, name: "Project A", archived: false, updatedAt: new Date().toISOString() }];
  prepare?.(state);
  createStore(standalone ? { dataDir: home } : { dshHome: process.env.DSH_HOME }).saveState(state);
  const open = () => createKanbanService({ localPreview, ctx: { logger: { warn() {}, info() {} } },
    ...(standalone && { runtime: { kind: "standalone", dataDir: home } }) });
  let service = open();
  t.after(() => {
    service.stop();
    if (old === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = old;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const run = async (op, payload, expected = 200) => {
    const { status, data } = await request(service, "/command", { op, payload });
    assert.equal(status, expected, op + " " + JSON.stringify(data));
    return data.data;
  };
  return { run, snapshot: async () => {
    const { status, data } = await request(service, "/export");
    assert.equal(status, 200, data.message);
    return data.state;
  },
    restart() { service.stop(); service = open(); } };
}

for (const standalone of [true, false]) test((standalone ? "MiniMax" : "DSH") +
  " imports synthetic indexes by title once, keeps native data private and preserves edits on undo", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: stamp + 1000 });
  const indexes = syntheticIndexes(t);
  const tools = indexes.tools.filter(tool => !standalone || tool !== "minimax");
  const { run, snapshot, restart } = await board(t, standalone, input => {
    assert.equal(input.page.titlesOnly, true);
    assert.equal(input.turnRequest, undefined);
    return indexes.read(input);
  });
  await run("intake.discover", { tools: [standalone ? "minimax" : "dsh"] }, 400);
  await run("intake.discover", { tools, directory }, 400);
  const { rows } = await run("intake.discover", { tools });
  assert.equal(rows.length, tools.length * 2);
  assert.ok(rows.every(row => row.folder === path.basename(directory) && row.projectId === ""));
  assert.ok(rows.some(row => row.reason === "untitled" && row.title === ""));
  const chosen = tools.map(tool => rows.find(row => row.tool === tool && !row.title));
  const items = chosen.map(row => ({ ...pick(row, "Plan " + row.tool), projectId }));
  await run("intake.create", { items: [{ ...items[0], nativeId: ids[0] }] }, 400);
  const batch = await run("intake.create", { items: [...items, items[0]] });
  assert.equal(batch.created, tools.length);
  assert.equal(batch.skipped, 1);
  assert.deepEqual(batch.createdTokens, items.map(item => item.token));
  assert.equal((await run("intake.create", { items })).created, 0);
  const state = await snapshot();
  assert.equal(state.tasks.length, tools.length);
  assert.ok(state.tasks.every(task => task.status === "backlog" && task.projectId === projectId && !task.externalRefs?.length));
  assert.deepEqual(state.localSources || [], []);
  for (const secret of [directory, privateText, ...ids, batch.undoToken]) {
    assert.ok(!JSON.stringify([state, rows]).includes(secret));
  }
  if (standalone) {
    const [folder] = (await run("external.folders", { tool: "codex" })).folders;
    const manual = await run("external.sessions", { token: folder.token });
    assert.equal(manual.rows.find(row => row.taskId)?.taskId, batch.ids[0]);
  }
  await run("task.update", { id: batch.ids[0], patch: { notes: "Keep this edit" } });
  const owner = await run("task.create", { title: "Another task" });
  await run("task.relate", { id: owner.id, type: "depends_on", taskId: batch.ids[1] });
  const undo = await run("intake.undo", { token: batch.undoToken });
  assert.deepEqual(undo, { undone: items.length - 2, skipped: 2, undoneTokens: batch.createdTokens.slice(2) });
  await run("intake.undo", { token: batch.undoToken }, 409);
  restart();
  const after = await snapshot();
  assert.equal(after.tasks.length, 3);
  assert.equal(after.tasks.find(task => task.id === batch.ids[0]).notes, "Keep this edit");
  assert.equal(after.tasks.find(task => task.id === owner.id).relations[0].taskId, batch.ids[1]);
  assert.equal(after.recovery.length, tools.length - 2);
  assert.equal((await run("intake.discover", { tools })).skipped, tools.length);
  await run("intake.create", { items }, 409);
});

test("DSH respects ignores, deletions and exact project bindings across tools, then deduplicates the connected picker", async t => {
  const input = [row("mine", "修复登录页面问题"), row("ignored", "更新忽略项"), row("deleted", "修复已删除项"),
    row("shared", "开发新的看板筛选", { tool: "minimax" }), row("same-leaf", "Prepare shipping notes", { directory: other }),
    row("old", "Old activity", { at: Date.now() - 8 * 86400000 })];
  const { run, snapshot } = await board(t, false, fake(input), state => {
    state.localSources = [{ ...key, ignored: ["ignored"] }];
    state.externalImportExclusions = ["codex:deleted"];
  });
  const manual = await run("source.list", key);
  const { rows, skipped } = await run("intake.discover", { tools: ["codex", "minimax"] });
  assert.equal(rows.length, 3);
  assert.equal(skipped, 2);
  assert.ok(rows.every(r => r.reason === "recommended"));
  assert.equal(rows.find(r => r.tool === "minimax").projectId, projectId);
  assert.equal(rows.find(r => r.title.startsWith("Prepare")).projectId, "");
  const chosen = rows.find(r => r.title.startsWith("修复"));
  const batch = await run("intake.create", { items: [pick(chosen)] });
  assert.equal(batch.created, 1);
  const original = await run("source.apply", { token: manual.token, nativeId: "mine", action: "create" });
  assert.equal(original.id, batch.ids[0]);
  assert.equal((await run("source.list", { ...key, filter: "new" })).rows.some(r => r.nativeId === "mine"), false);
  assert.equal((await snapshot()).tasks.length, 1);
  await run("task.batch", { ids: batch.ids, archived: true });
  assert.equal((await run("intake.discover", { tools: ["codex"] })).rows.length, 1);
});

test("rechecks changed titles, project revisions, exact and similar duplicates at write time", async t => {
  const data = [row("a", "Fix checkout bug"), row("b", "Fix checkout bugs"), row("c", "Update readme"),
    row("d", "Hello"), row("e", "Add New Feature")];
  const { run, snapshot } = await board(t, true, fake(data));
  await run("task.create", { title: "Fix checkout bug" });
  const { rows } = await run("intake.discover", { tools: ["codex"] });
  const find = title => rows.find(r => r.title === title);
  assert.equal(find("Fix checkout bugs").reason, "similar");
  assert.equal(find("Hello").reason, "other");
  data[2].title = "New source title";
  await run("project.update", { id: projectId, patch: { archived: true } });
  const items = [pick(find("Fix checkout bug"), "Fix checkout BUG!"), pick(find("Update readme")),
    { ...pick(find("Hello")), projectId }, pick(find("Add New Feature")), pick(find("Fix checkout bugs"), "Add new feature")];
  const batch = await run("intake.create", { items });
  assert.equal(batch.created, 1);
  assert.equal(batch.skipped, 4);
  assert.deepEqual(batch.createdTokens, [find("Add New Feature").token]);
  assert.equal((await snapshot()).tasks.length, 2);
});

test("two-reader limit, private errors, expiring receipts, cancellation and reset during recheck", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: stamp });
  let live = 0, peak = 0, writes = 0, pause, locked = false;
  const preview = async (input, { signal }) => {
    peak = Math.max(peak, ++live);
    await new Promise(resolve => setImmediate(resolve));
    live--;
    if (input.tool === "pi") throw new Error("missing");
    if (input.tool === "grok") throw new Error(privateText);
    if (pause) await pause(signal);
    return fake([row(input.tool, "Implement checkout flow", { tool: input.tool })])(input);
  };
  const service = createRecentIntake({ standalone: false, preview, getState: () => createEmptyState(),
    blocked: () => locked, workspaces: () => [], commit: () => { writes++; } });
  const discover = () => service.commands["intake.discover"]({ tools: ["codex", "claude", "pi", "grok"] }, new AbortController().signal);
  const first = await discover();
  assert.equal(peak, 2);
  assert.equal(first.rows.length, 2);
  assert.deepEqual(first.errors.map(r => r.tool), ["grok"]);
  assert.ok(!JSON.stringify(first).includes(privateText));
  const submit = (result, signal = new AbortController().signal) =>
    service.commands["intake.create"]({ items: [pick(result.rows[0])] }, signal);
  t.mock.timers.tick(300001);
  await assert.rejects(submit(first));
  const fresh = await discover();
  locked = true;
  await assert.rejects(submit(fresh));
  locked = false;
  for (const reset of [false, true]) {
    const controller = new AbortController();
    pause = signal => {
      if (reset) service.clear();
      else controller.abort();
      assert.equal(signal.aborted, true);
    };
    await assert.rejects(submit(fresh, controller.signal));
  }
  assert.equal(writes, 0);
});

test("workspace exclusions apply before title lookup and can revoke a previously returned choice", async () => {
  const state = createEmptyState();
  state.projects = [{ id: projectId, name: "Project", workspaceId: "active" }];
  state.settings.excludeWorkspaces = ["private"];
  const workspaces = () => [{ id: "private", path: directory }, { id: "active", path: other }];
  const read = fake([row("private", "Private title"), row("public", "Prepare release notes", { directory: other })]);
  const reads = [];
  const { commands } = createRecentIntake({ standalone: false, preview: input => {
    if (!input.discover) reads.push(input.directory);
    return read(input);
  }, getState: () => state, workspaces, blocked: () => false, commit: () => assert.fail("unexpected write") });
  const signal = new AbortController().signal;
  const { rows } = await commands["intake.discover"]({ tools: ["codex"] }, signal);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].projectId, projectId);
  state.settings.excludeWorkspaces.push("active");
  const batch = await commands["intake.create"]({ items: [pick(rows[0])] }, signal);
  assert.equal(batch.skipped, 1);
  assert.deepEqual(reads, [other]);
});

test("an existing automatic grant cannot admit an inbox session again, including after undo", async t => {
  const data = [row("trial", "Add a new check")];
  let scans = 0;
  const { run, snapshot } = await board(t, false, input => {
    if (input.importSince) scans++;
    return fake(data)(input);
  }, state => {
    state.localSources = [{ ...key, ignored: [], autoImport: true, autoImportSince: Date.now() - 5000 }];
  });
  const { rows } = await run("intake.discover", { tools: ["codex"] });
  const created = await run("intake.create", { items: [pick(rows[0], "A different title")] });
  assert.equal(created.created, 1);
  for (const undo of [false, true]) {
    if (undo) await run("intake.undo", { token: created.undoToken });
    const { startedAt } = await run("scan.start", { mode: "incremental" });
    let state;
    for (const deadline = performance.now() + 5000; performance.now() < deadline;) {
      await new Promise(resolve => setImmediate(resolve));
      state = await snapshot();
      if (state.scan.startedAt === startedAt && state.scan.state !== "running") break;
    }
    assert.equal(state.scan.state, "done");
    assert.equal(state.tasks.length, undo ? 0 : 1);
  }
  assert.equal(scans, 2);
});
