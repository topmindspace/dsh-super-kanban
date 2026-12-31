import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { request } from "./helpers/card-write-fixture.mjs";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kanban-standalone-"));
  const oldHome = process.env.DSH_HOME, dshHome = path.join(root, "dsh");
  process.env.DSH_HOME = dshHome; // trap accidental fallback, never touch a user's board
  const services = [];
  t.after(() => {
    try { for (const service of services) service.stop(); }
    finally {
      if (oldHome === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = oldHome;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  function open(name = "private", options = {}) {
    const dataDir = path.join(root, name);
    const service = createKanbanService({ ...options, runtime: { kind: "standalone", dataDir } });
    services.push(service);
    service.start();
    const command = (op, payload) => request(service, "/command", { op, payload });
    return {
      service, dataDir, command, stop: service.stop,
      state: async () => (await request(service, "/state")).data,
      async run(op, payload) {
        const { status, data } = await command(op, payload);
        assert.equal(status, 200, op + " " + (data.error || "") + " " + (data.message || ""));
        return data.data;
      },
    };
  }
  return { root, dshHome, open };
}

test("chat searches page through one project, and restart fences both grants and undo receipts", async t => {
  const { open } = fixture(t);
  const board = open();
  const project = await board.run("project.create", { name: "Survey" });
  const other = await board.run("project.create", { name: "Survey" });
  for (let i = 0; i < 23; i++) {
    await board.run("task.create", { title: "Review item " + i, projectId: i === 0 ? other.id : project.id,
      status: i === 1 ? "done" : "backlog", notes: "Not for the model" });
  }
  const initial = await board.state();
  assert.equal(initial.agentAccess.mode, "off");
  const patch = { mode: "write", projectId: project.id, revision: initial.agentAccess.revision };
  await board.run("agent.access", patch);
  const call = board.service.boardTool;
  assert.equal((await call("kanban_create", { project: "Survey", title: "Ambiguous" })).error, "project-mismatch");
  const args = { status: "open", query: "REVIEW   item" };
  const page = await call("kanban_search", args);
  assert.equal(page.total, 21);
  assert.equal(page.nextOffset, 20);
  const last = await call("kanban_search", { ...args, offset: page.nextOffset });
  assert.equal(last.tasks.length, 1);
  assert.equal(last.more, false);
  assert.equal(new Set([...page.tasks, ...last.tasks].map(row => row.id)).size, 21);
  assert.doesNotMatch(JSON.stringify([page, last]), /Not for the model/);
  const exported = (await request(board.service, "/export")).data;
  assert.doesNotMatch(JSON.stringify(exported), /agentAccess/);
  board.stop();
  const reopened = open();
  assert.notEqual((await reopened.state()).storage.instanceId, initial.storage.instanceId);
  assert.equal((await reopened.command("agent.access", patch)).status, 409);
  assert.equal((await reopened.service.boardTool("kanban_search", {})).ok, false);
});

test("standalone requires an explicit private directory and a SQLite write lock", t => {
  const { root, open } = fixture(t);
  for (const runtime of [null, {}, { kind: "other", dataDir: root }]) {
    assert.throws(() => createKanbanService({ runtime }), /unknown-board-runtime/);
  }
  for (const dataDir of [undefined, "", false, "./relative", path.parse(root).root, root + "\0"]) {
    assert.throws(() => createKanbanService({ runtime: { kind: "standalone", dataDir } }), /standalone-data-directory-required/);
  }
  const builtin = process.getBuiltinModule;
  t.mock.method(process, "getBuiltinModule", id => id === "node:sqlite" ? undefined : builtin(id));
  assert.throws(() => open(), /board-write-lock-unavailable/);
  assert.deepEqual(fs.readdirSync(root), []);
});

test("standalone never opens DSH, providers, timers, session lanes or local sources", async t => {
  const { dshHome, open } = fixture(t);
  const sentinel = createEmptyState();
  sentinel.tasks = [{ id: "secret", title: "not-shared" }];
  createStore({ dshHome }).saveState(sentinel);
  const calls = [];
  for (const method of ["readFileSync", "readdirSync", "statSync", "lstatSync", "existsSync", "openSync"]) {
    const original = fs[method];
    t.mock.method(fs, method, (file, ...args) => {
      if (String(file).startsWith(dshHome)) calls.push(method);
      return original(file, ...args);
    });
  }
  const forbidden = () => { calls.push("host"); throw Error("unexpected host call"); };
  t.mock.method(globalThis, "setInterval", forbidden);
  const startup = t.mock.method(globalThis, "setTimeout", forbidden);
  const f = open("portable", {
    ctx: new Proxy({}, { get: forbidden }),
    makeSessionReadLane: forbidden, makeScanReadLane: forbidden, localPreview: forbidden,
  });
  startup.mock.restore(); // normal POST requests have a body-read timeout
  const state = await f.state();
  assert.equal(state.capabilities.standalone, true);
  assert.equal(state.capabilities.sourceAutoImport, false);
  assert.equal(state.settings.aiEnabled, false);
  assert.equal(state.settings.model, "");
  assert.equal(state.settings.autoScan, false);
  assert.equal(state.aiRoute.ok, false);
  assert.deepEqual([state.tasks, state.workspaces, state.localSources], [[], [], []]);
  for (const route of ["/ping", "/sessions", "/session/id", "/session/id/tool-call", "/ai/models",
    "/native-schedules", "/job-receipts", "/maintenance/ignored-sessions", "/future-endpoint"]) {
    assert.equal((await request(f.service, route)).status, 403, route);
  }
  for (const route of ["/backup", "/chat", "/export", "/state"]) {
    assert.equal((await request(f.service, route, {})).status, 403, route);
  }
  for (const op of ["settings.model", "settings.update", "session.ignore", "scan.start", "scan.history",
    "task.analyze", "task.polishPrompt", "task.cancelPolish", "task.linkSession", "task.relink", "task.importTodos",
    "task.nativeArchivePreview", "source.list", "source.suggest", "source.preview", "source.apply",
    "source.attachFile", "backup.restore", "backup.points", "board.reset", "future.operation"]) {
    const result = await f.command(op, {});
    assert.equal(result.status, 403, op);
    assert.equal(result.data.error, "capability-unavailable");
  }
  for (const op of ["task.create", "idea.promote", "project.create", "project.update"]) {
    for (const payload of [{ sessionId: "id" }, { sessionId: 0 }, { workspaceId: "ws" }, { patch: { workspaceId: "ws" } }, { patch: { sessionId: "id" } }]) {
      assert.equal((await f.command(op, payload)).status, 403, op);
    }
  }
  await f.run("task.create", { title: "local", sessionId: "", workspaceId: null });
  const backup = (await request(f.service, "/export")).data;
  assert.deepEqual(backup.sessions, []);
  assert.deepEqual(backup.state.tasks.map(task => task.title), ["local"]);
  f.stop();
  assert.deepEqual(calls, []);
  assert.equal(process.env.DSH_HOME, dshHome);
  assert.deepEqual(fs.readdirSync(f.dataDir), ["super-kanban"]);
  assert.deepEqual(fs.readdirSync(path.join(f.dataDir, "super-kanban")).sort(), ["backups", "state.json", "write-lock.sqlite"]);
});

test("DSH and standalone coexist without sharing state or consuming standalone session and AI files", async t => {
  const { root, dshHome, open } = fixture(t);
  const board = path.join(root, "private", "super-kanban");
  fs.mkdirSync(board, { recursive: true });
  const ignored = ["sessions-cache.json", "ai-budget.json", "translations.en.json", "job-receipts.json"].map(name => path.join(board, name));
  for (const file of ignored) fs.writeFileSync(file, "untouched");
  const initial = createEmptyState();
  initial.settings.autoScan = false;
  initial.settings.jobReceipts = true;
  createStore({ dataDir: path.join(root, "private") }).saveState(initial);
  createStore({ dshHome }).saveState(initial);
  const dsh = createKanbanService({ ctx: { logger: { info() {}, warn() {} } } });
  try {
    const reads = ["openSync", "readFileSync", "lstatSync", "statSync"].map(method => t.mock.method(fs, method));
    const local = open();
    assert.equal((await local.state()).settings.jobReceipts, undefined);
    assert.equal((await request(local.service, "/job-receipts")).status, 403);
    assert.equal((await request(dsh, "/state")).data.settings.jobReceipts, true);
    const native = await request(dsh, "/command", { op: "task.create", payload: { title: "DSH task" } });
    assert.equal(native.status, 200);
    await local.run("task.create", { title: "Standalone task" });
    assert.deepEqual((await request(dsh, "/state")).data.tasks.map(task => task.title), ["DSH task"]);
    assert.deepEqual((await local.state()).tasks.map(task => task.title), ["Standalone task"]);
    local.stop();
    for (const method of reads) {
      assert.equal(method.mock.calls.some(call => ignored.includes(call.arguments[0])), false);
      method.mock.restore();
    }
    for (const file of ignored) assert.equal(fs.readFileSync(file, "utf8"), "untouched");
    assert.equal(process.env.DSH_HOME, dshHome);
  } finally {
    dsh.stop();
  }
});

test("standalone clears only explicitly reviewed completed ideas, never the legacy all-done scope", async t => {
  const board = fixture(t).open();
  async function completed(text) {
    const { id } = await board.run("idea.add", { text });
    const { createdAt, updatedAt } = await board.run("idea.update", { id, done: true });
    return { id, expectedCreatedAt: createdAt, expectedUpdatedAt: updatedAt };
  }
  const first = await completed("first");
  const second = await completed("completed after review");
  for (const items of [undefined, [], [null], [{ ...first, expectedCreatedAt: undefined }],
    [first, { ...second, expectedUpdatedAt: "" }]]) {
    assert.equal((await board.command("idea.clearDone", { items })).status, 403);
  }
  const stale = { ...second, expectedUpdatedAt: "stale" };
  assert.equal((await board.command("idea.clearDone", { items: [first, stale] })).status, 409);
  assert.equal((await board.state()).ideas.length, 2);
  assert.equal((await board.run("idea.clearDone", { items: [first] })).removed, 1);
  assert.deepEqual((await board.state()).ideas.map(idea => idea.id), [second.id]);
});

test("local projects, ideas, receipts, acceptance, prompt and recycle bin survive restart in one private directory", async t => {
  const { open } = fixture(t);
  const first = open(), other = open("other");
  const project = await first.run("project.create", { requestId: randomUUID(), name: "Launch" });
  await first.run("project.update", { id: project.id, patch: { name: "Launch v2" } });
  const draft = { requestId: randomUUID(), title: "Verify the release", projectId: project.id };
  const task = await first.run("task.create", draft);
  const { id } = task;
  const idea = await first.run("idea.add", { requestId: randomUUID(), text: "Write notes" });
  const promoted = await first.run("idea.promote", { id: idea.id, expectedUpdatedAt: idea.updatedAt });
  await first.run("task.batch", { ids: [id, promoted.id], projectId: project.id, priority: "P1" });
  await first.run("task.pin", { id, pinned: true });
  const checklist = await first.run("task.addSubtask", { id, text: "Verify package" });
  assert.notEqual((await first.command("task.accept", { id })).status, 200);
  await first.run("task.toggleSubtask", { id, subtaskId: checklist.subtasks[0].id, done: true });
  await first.run("task.confirmCompleted", { id });
  assert.match((await first.run("task.continuePrompt", { id, purpose: "handoff" })).prompt, /Verify the release/);
  await first.run("task.delete", { id: promoted.id });
  const stale = (await first.state()).maintenance.recovery[0];
  assert.equal((await first.command("task.restore", { id: promoted.id })).status, 403,
    "the standalone UI may only restore the reviewed recovery entry");
  first.stop();
  assert.equal((await request(first.service, "/state")).status, 503);
  const restarted = open();
  assert.equal((await restarted.run("task.create", draft)).id, id);
  const after = await restarted.state();
  assert.equal(after.projects[0].name, "Launch v2");
  assert.equal(after.ideas[0].done, true);
  assert.equal(after.tasks.length, 1);
  assert.equal(after.tasks[0].pinned, true);
  assert.equal(after.tasks[0].status, "done");
  assert.equal(after.tasks[0].projectId, project.id);
  assert.equal((await restarted.command("task.restoreReviewed", stale)).status, 409);
  await restarted.run("task.restoreReviewed", after.maintenance.recovery[0]);
  assert.equal((await restarted.state()).tasks.length, 2);
  assert.deepEqual((await other.state()).tasks, []);
  assert.equal(fs.existsSync(other.dataDir), false);
});

test("standalone stale writers cannot overwrite a sibling instance", async t => {
  const { open } = fixture(t);
  const a = open(), b = open();
  await a.run("task.create", { title: "Original" });
  const result = await b.command("task.create", { title: "Stale" });
  assert.equal(result.data.error, "storage-conflict");
  assert.doesNotMatch(result.data.message, /DSH/);
  assert.equal((await b.state()).storage.writable, false);
  a.stop(); b.stop();
  assert.deepEqual((await open().state()).tasks.map(task => task.title), ["Original"]);
});

test("standalone merge suggestions stay in the project and merging does not inspect artifact paths", async t => {
  const { open, dshHome } = fixture(t);
  const f = open();
  const project = await f.run("project.create", { name: "Project" });
  const draft = { title: "Check technical report", projectId: project.id };
  const a = await f.run("task.create", draft);
  const b = await f.run("task.create", draft);
  await f.run("task.create", { title: draft.title });
  f.stop();
  const store = createStore({ dataDir: f.dataDir }), { state } = store.load();
  const file = path.join(dshHome, "external.txt");
  state.tasks.find(task => task.id === b.id).artifacts = [{ absPath: file, name: "external.txt" }];
  store.saveState(state);
  const exists = t.mock.method(fs, "existsSync");
  const next = open();
  const { data } = await request({
    handle: (req, res, opts) => next.service.handle(req, res, { ...opts, route: "/merge-candidates" }),
  }, "/merge-candidates?id=" + a.id);
  assert.deepEqual(data.candidates.map(row => row.id), [b.id]);
  await next.run("task.merge", { id: a.id, sourceId: b.id });
  assert.equal((await next.state()).tasks.find(task => task.id === a.id).artifacts[0].absPath, file);
  assert.equal(exists.mock.calls.some(call => call.arguments[0] === file), false);
});

test("transfer staging rechecks a replaced Mini App directory after startup", t => {
  const { root } = fixture(t);
  const dataDir = path.join(root, "grant"), other = path.join(root, "other");
  fs.mkdirSync(dataDir);
  fs.mkdirSync(other);
  const store = createStore({ dataDir });
  fs.renameSync(dataDir, path.join(root, "previous"));
  fs.symlinkSync(other, dataDir, "junction");
  assert.throws(() => store.createTransferDir(), /invalid-standalone-storage/);
  assert.deepEqual(fs.readdirSync(other), []);
});

test("standalone rejects linked storage locations and never reads or overwrites linked state", async t => {
  const { root, open } = fixture(t);
  const external = path.join(root, "external"), board = path.join(root, "private", "super-kanban");
  fs.mkdirSync(external);
  fs.mkdirSync(path.dirname(board));
  fs.symlinkSync(external, board, "junction");
  assert.throws(() => open(), /invalid-standalone-storage/);
  fs.unlinkSync(board);
  fs.mkdirSync(board);
  const source = path.join(external, "state.json");
  const text = JSON.stringify({ ...createEmptyState(), projects: [{ id: "hidden", name: "Hidden" }] });
  fs.writeFileSync(source, text);
  fs.linkSync(source, path.join(board, "state.json"));
  const f = open();
  const state = await f.state();
  assert.deepEqual(state.projects, []);
  assert.equal(state.storage.writable, false);
  assert.equal((await f.command("task.create", { title: "Blocked" })).data.error, "storage-unavailable");
  f.stop();
  assert.equal(fs.readFileSync(source, "utf8"), text);
  fs.unlinkSync(path.join(board, "state.json"));
  fs.linkSync(source, path.join(board, "write-lock.sqlite-journal"));
  const second = open();
  assert.equal((await second.command("task.create", { title: "Blocked" })).data.error, "storage-unavailable");
  second.stop();
  assert.equal(fs.readFileSync(source, "utf8"), text);
  assert.equal(fs.existsSync(path.join(board, "state.json")), false);
});

test("reviewed captures are idempotent and revision-bound; references survive a restart as inert text", async t => {
  const { open } = fixture(t);
  const f = open();
  const captureKey = "2".repeat(64);
  const draft = { requestId: randomUUID(), title: "Review changes", captureKey, captureStamp: 50,
    reportedFiles: ["docs/review.md", "docs/review.md"] };
  const card = await f.run("task.create", draft);
  assert.equal((await f.run("task.create", draft)).id, card.id);
  assert.equal((await f.command("task.create", { ...draft, requestId: randomUUID() })).status, 409);
  assert.equal((await f.command("task.create", { ...draft, captureKey: "private-id" })).status, 400);
  assert.equal((await f.command("task.create", { ...draft, reportedFiles: ["a\nb"] })).status, 400);
  const patch = { captureKey, captureStamp: 70, reportedFiles: ["docs/review.md", "output.zip"] };
  const update = (change, expectedUpdatedAt) => f.command("task.update", { id: card.id, patch: change, expectedUpdatedAt });
  assert.equal((await update(patch)).status, 400);
  assert.equal((await update({ ...patch, captureStamp: 4 }, card.updatedAt)).status, 409);
  assert.equal((await update(patch, card.updatedAt)).status, 200);
  assert.equal((await update(patch, card.updatedAt)).status, 409);
  f.stop();
  const [saved] = (await open().state()).tasks;
  assert.equal(saved.captureStamp, 70);
  assert.deepEqual(saved.reportedFiles, patch.reportedFiles);
  assert.deepEqual(saved.sessions, []);
  assert.deepEqual(saved.artifacts, []);
});

for (const kind of ["delete", "merge"]) {
  test(`undo ${kind} refuses a reclaimed conversation without changing either task or consuming the receipt`, async t => {
    const { open } = fixture(t);
    const f = open(), captureKey = "3".repeat(64);
    const old = await f.run("task.create", { title: "Original", reportedFiles: ["old.md"],
      ...(kind === "delete" ? { captureKey, captureStamp: 10 } : {}) });
    const target = kind === "merge" && await f.run("task.create", {
      title: "Survivor", captureKey: "4".repeat(64), captureStamp: 15, reportedFiles: ["target.md"],
    });
    if (target) await f.run("task.merge", { id: target.id, sourceId: old.id });
    else await f.run("task.delete", { id: old.id });
    const owner = await f.run("task.create", { title: "New owner", captureKey, captureStamp: 20 });
    f.stop();
    if (kind === "merge") {
      // Legacy merges could leave a different conversation only in recovery.
      // Preserve the reclaim/undo regression without allowing new lossy merges.
      const store = createStore({ dataDir: f.dataDir }), { state } = store.load();
      Object.assign(state.recovery.find(entry => entry.task.id === old.id).task, { captureKey, captureStamp: 10 });
      store.saveState(state);
    }

    const board = open();
    const before = await board.state();
    const entry = before.maintenance.recovery.find(row => row.id === old.id);
    assert.equal(entry.kind, kind);
    assert.equal((await board.command("task.restoreReviewed", entry)).status, 409);
    const after = await board.state();
    assert.deepEqual(after.tasks, before.tasks);
    assert.deepEqual(after.maintenance.recovery, before.maintenance.recovery);
    assert.deepEqual(after.tasks.filter(row => row.captureKey === captureKey).map(row => row.id), [owner.id]);

    await board.run("task.delete", { id: owner.id });
    await board.run("task.restoreReviewed", entry);
    const restored = (await board.state()).tasks;
    assert.deepEqual(restored.filter(row => row.captureKey === captureKey).map(row => row.id), [old.id]);
    if (target) {
      const survivor = restored.find(row => row.id === target.id);
      assert.equal(survivor.captureKey, target.captureKey);
      assert.deepEqual(survivor.reportedFiles, ["target.md"]);
    }
  });
}

test("merge snapshots cannot reclaim another owner's capture or erase the current target's capture", async t => {
  const { open } = fixture(t);
  const f = open(), key = "5".repeat(64);
  const target = await f.run("task.create", { title: "Target" });
  const source = await f.run("task.create", { title: "Source", captureKey: key, captureStamp: 10 });
  await f.run("task.merge", { id: target.id, sourceId: source.id });
  const owner = await f.run("task.create", { title: "Other", captureKey: "6".repeat(64), captureStamp: 12 });
  f.stop();

  // A restored snapshot can have unique live keys and an unchanged revision
  // yet contain a conflicting beforeTarget. Exercise each alias independently.
  const store = createStore({ dataDir: f.dataDir }), { state } = store.load();
  for (const variant of ["source", "other", "new-target"]) {
    const draft = structuredClone(state);
    const snapshot = variant === "new-target" ? draft.tasks.find(row => row.id === target.id) : draft.recovery[0].beforeTarget;
    snapshot.captureKey = variant === "source" ? key : variant === "other" ? owner.captureKey : "7".repeat(64);
    snapshot.captureStamp = 42;
    store.saveState(draft);
    const board = open();
    const before = await board.state();
    const result = await board.command("task.restoreReviewed", before.maintenance.recovery[0]);
    assert.equal(result.status, 409, variant);
    const after = await board.state();
    assert.deepEqual(after.tasks, before.tasks);
    assert.deepEqual(after.maintenance.recovery, before.maintenance.recovery);
    board.stop();
  }
});

test("a captured delivery stays pending across restart, old patches and explicit manual acceptance", async t => {
  const { open } = fixture(t);
  const client = vm.runInNewContext(assembleClient({ web: true }) + "\n;({ taskSignal, canAcceptTask })", {
    React: { Component: class {} }, document: { documentElement: { lang: "zh" } },
  });
  const signal = task => client.taskSignal(task, new Map(), Date.now());
  const first = open(), capture = { captureKey: "8".repeat(64), captureStamp: 10 };
  const draft = { ...capture, title: "Verify weekly report", status: "in_progress",
    requestId: randomUUID(), captureReview: true, acceptanceCriteria: "Compare totals" };
  const card = await first.run("task.create", draft);
  assert.equal(card.attention, "acceptance");
  assert.equal(Object.hasOwn(card, "captureReview"), false, "persist one source of truth");
  assert.equal((await first.run("task.create", draft)).id, card.id);
  assert.equal((await first.command("task.create", { ...draft, captureReview: false })).status, 409);
  first.stop();

  const board = open(), id = card.id;
  const [saved] = (await board.state()).tasks;
  assert.equal(signal(saved).kind, "acceptance");
  assert.equal(saved.status, "in_progress");
  const update = (task, patch) => board.run("task.update", { id, patch, expectedUpdatedAt: task.updatedAt });
  const legacy = await update(saved, { ...capture, captureStamp: 11 });
  assert.equal(legacy.attention, "acceptance", "older requests omit the review instruction");
  const clearedCriteria = await update(legacy, { acceptanceCriteria: "" });
  assert.equal(signal(clearedCriteria).kind, "acceptance");
  assert.equal(client.canAcceptTask(clearedCriteria), true);

  const receipt = { ...capture, captureStamp: 11 };
  const cleared = await update(clearedCriteria, { ...receipt, captureReview: false });
  assert.notEqual(cleared.updatedAt, clearedCriteria.updatedAt);
  assert.equal(signal(cleared), null);
  const moved = await board.run("task.move", { id, status: "backlog" });
  const pending = await update(moved, { ...receipt, captureReview: true });
  assert.equal(signal(pending).kind, "acceptance");
  assert.equal(pending.status, "backlog");
  assert.deepEqual(pending.lockedFields, moved.lockedFields);
  assert.equal((await board.command("task.update", { id, patch: { ...receipt, captureReview: false },
    expectedUpdatedAt: moved.updatedAt })).status, 409);
  const accepted = await board.run("task.accept", { id, expectedUpdatedAt: pending.updatedAt });
  assert.equal(accepted.status, "done");
  assert.equal(signal(accepted), null);
  assert.equal(accepted.attention, null);
  assert.equal((await board.command("task.update", { id, patch: { ...receipt, captureReview: true },
    expectedUpdatedAt: accepted.updatedAt })).status, 409);
  assert.equal((await board.run("task.create", draft)).attention, null, "an idempotent retry cannot recreate the prompt");
});

test("capture review requires a typed standalone receipt and cannot complete a task", async t => {
  const f = fixture(t).open();
  const capture = { captureKey: "9".repeat(64), captureStamp: 7 };
  const card = await f.run("task.create", { title: "Preserve this task" });
  for (const patch of [{ captureReview: true }, { captureReview: false }, { ...capture, captureReview: 1 },
    { ...capture, captureReview: "true" }, { ...capture, captureReview: true, status: "done" }]) {
    assert.equal((await f.command("task.create", { title: "Invalid", ...patch })).status, 400);
    assert.equal((await f.command("task.update", { id: card.id, expectedUpdatedAt: card.updatedAt, patch })).status, 400);
  }
  const [same] = (await f.state()).tasks;
  assert.equal(same.updatedAt, card.updatedAt);
  assert.equal(same.status, "backlog");
  assert.equal(same.attention, undefined);
});

test("portable backups round-trip captured acceptance and reject unrelated or completed reminders", async t => {
  const f = fixture(t).open();
  const card = await f.run("task.create", { title: "Inspect export", captureKey: "a".repeat(64),
    captureStamp: 14, captureReview: true });
  const download = await request(f.service, "/export");
  assert.equal(download.status, 200);
  assert.equal(download.data.state.tasks[0].attention, "acceptance");
  for (const change of [row => { delete row.captureKey; delete row.captureStamp; }, row => { row.status = "done"; },
    row => { row.attention = "review"; }, row => { row.captureReview = true; }]) {
    const bad = structuredClone(download.data);
    change(bad.state.tasks[0]);
    assert.equal((await request(f.service, "/backup/preview", bad)).status, 400);
  }
  await f.run("task.accept", { id: card.id });
  const preview = await request(f.service, "/backup/preview", download.data);
  assert.equal(preview.status, 200);
  const { expectedSavedAt, backupHash } = preview.data.data;
  const restore = await request({
    handle(req, res, opts) {
      req.headers["x-super-kanban-expected-saved-at"] = expectedSavedAt;
      req.headers["x-super-kanban-backup-hash"] = backupHash;
      return f.service.handle(req, res, opts);
    },
  }, "/backup/restore", download.data);
  assert.equal(restore.status, 200);
  const [restored] = (await f.state()).tasks;
  assert.equal(restored.status, "backlog");
  assert.equal(restored.attention, "acceptance");
});

test("unlinking a MiniMax capture only releases the exact reviewed link and makes it available to a manual task", async t => {
  const { open } = fixture(t);
  const f = open(), captureKey = "a".repeat(64), unlink = { unlinkCapture: captureKey };
  const draft = { title: "Old owner", notes: "Keep this progress", reportedFiles: ["report.pdf"],
    requestId: randomUUID(), captureKey, captureStamp: 25, captureReview: true };
  const card = await f.run("task.create", draft);
  const manual = await f.run("task.create", { title: "New owner" });
  const update = (patch, expectedUpdatedAt, extra) => f.command("task.update", { id: card.id, patch, expectedUpdatedAt, ...extra });
  assert.equal((await f.command("task.create", { title: "Unrelated", ...unlink })).status, 400);
  for (const revision of [undefined, true, 33, null]) assert.equal((await update(unlink, revision)).status, 400);
  for (const patch of [{ ...unlink, notes: "" }, { ...unlink, captureKey }, { unlinkCapture: true }]) {
    assert.equal((await update(patch, card.updatedAt)).status, 400);
  }
  assert.equal((await update(unlink, card.updatedAt, { lockFields: ["status"] })).status, 400);
  assert.equal((await update({ unlinkCapture: "b".repeat(64) }, card.updatedAt)).status, 409);
  const changed = await f.run("task.pin", { id: card.id, pinned: true });
  assert.equal((await update(unlink, card.updatedAt)).status, 409);
  assert.equal((await f.state()).tasks.find(row => row.id === card.id).captureKey, captureKey);

  const released = await f.run("task.update", { id: card.id, patch: unlink, expectedUpdatedAt: changed.updatedAt });
  assert.notEqual(released.updatedAt, changed.updatedAt);
  for (const key of ["captureKey", "captureStamp", "unlinkCapture"]) assert.equal(Object.hasOwn(released, key), false);
  assert.equal(released.attention, null);
  assert.equal(released.notes, draft.notes);
  assert.deepEqual(released.reportedFiles, draft.reportedFiles);
  await f.run("task.update", { id: manual.id, expectedUpdatedAt: manual.updatedAt, patch: { captureKey, captureStamp: 25 } });
  assert.equal((await update(unlink, released.updatedAt)).status, 409);
  assert.equal((await f.run("task.create", draft)).captureKey, undefined, "replay does not steal the new assignment");
  f.stop();
  const next = open();
  assert.deepEqual((await next.state()).tasks.filter(task => task.captureKey === captureKey).map(task => task.id), [manual.id]);
  assert.equal((await request(next.service, "/export")).status, 200);
});

test("both hosts can remove a reported reference on an accepted card without touching a file or approval", async t => {
  const { open, root, dshHome } = fixture(t);
  const sample = path.join(root, "intact.md");
  fs.writeFileSync(sample, "original");
  const captureKey = "c".repeat(64);
  const initial = createEmptyState();
  initial.settings.autoScan = false;
  createStore({ dshHome }).saveState(initial);
  const dsh = createKanbanService({ ctx: { logger: { info() {}, warn() {} } } });
  t.after(() => dsh.stop());
  for (const service of [dsh, open().service]) {
    const command = (op, payload) => request(service, "/command", { op, payload });
    const run = async (op, payload) => {
      const result = await command(op, payload);
      assert.equal(result.status, 200, op);
      return result.data.data;
    };
    const { id } = await run("task.create", { title: "Accepted", notes: "Original text", reportedFiles: [sample, "keep.pdf"],
      ...(service === dsh ? {} : { captureKey, captureStamp: 60 }) });
    const accepted = await run("task.accept", { id });
    const patch = { reportedFiles: ["keep.pdf"] };
    assert.equal((await command("task.update", { id, patch, expectedUpdatedAt: true })).status, 400);
    const edited = await run("task.update", { id, patch, expectedUpdatedAt: accepted.updatedAt });
    assert.deepEqual(edited.reportedFiles, ["keep.pdf"]);
    assert.equal((await command("task.update", { id, patch: { reportedFiles: [] }, expectedUpdatedAt: accepted.updatedAt })).status, 409);
    const unlink = { id, patch: { unlinkCapture: captureKey }, expectedUpdatedAt: edited.updatedAt };
    if (service === dsh) assert.equal((await command("task.update", unlink)).status, 400);
    else await run("task.update", unlink);
    const [saved] = (await request(service, "/state")).data.tasks;
    assert.equal(saved.status, "done");
    assert.ok(saved.acceptedAt);
    assert.equal(saved.acceptedAt, accepted.acceptedAt);
    assert.equal(saved.notes, "Original text");
    assert.deepEqual(saved.reportedFiles, ["keep.pdf"]);
    assert.equal(fs.readFileSync(sample, "utf8"), "original");
  }
});

test("drawer removal requires confirmation, rejects a changed card and verifies older host responses", async () => {
  const calls = [], notices = [];
  const original = { id: "one", title: "Task", createdAt: "start", updatedAt: "seen",
    reportedFiles: ["remove.md", "keep.md"], captureKey: "d".repeat(64), captureStamp: 42 };
  let response = original, escape;
  const review = vm.runInNewContext(assembleClient({ web: true }) +
    "\n;useDialogFocus = focus; useBodyScrollLock = () => {}; command = send; CaptureRemovalDialog", {
    React: { Component: class {}, useRef: current => ({ current }), useLayoutEffect: run => run(),
      useState: value => [value, () => {}], useId: () => "field",
      createElement: (type, props, ...children) => ({ type, props, children }) },
    document: { documentElement: { lang: "zh" } },
    focus: (_, cancel) => { escape = cancel; },
    send: async (op, payload) => { calls.push([op, JSON.parse(JSON.stringify(payload))]); return { data: response }; },
  });
  const open = (refText, task = original) => {
    const dialog = review({ receipt: { original, refText }, task,
      onClose() {}, onChanged() {}, pushToast: (...args) => notices.push(args) });
    const [cancel, confirm] = dialog.children[0].children.at(-1).children;
    assert.equal(cancel.props["data-sk-initial-focus"], true);
    return confirm.props;
  };
  const cancelled = open();
  escape();
  await cancelled.onClick();
  const stale = open("remove.md", { ...original, updatedAt: "changed" });
  assert.equal(stale.disabled, true);
  await stale.onClick();
  assert.equal(calls.length, 0);
  const unlink = open();
  await Promise.all([unlink.onClick(), unlink.onClick()]);
  assert.deepEqual(calls, [["task.update", { id: "one", expectedUpdatedAt: "seen", patch: { unlinkCapture: original.captureKey } }]]);
  assert.equal(notices[0][1], "error", "unchanged response from an older host is not a success");
  response = { ...original, updatedAt: "saved", reportedFiles: ["keep.md"] };
  await open("remove.md").onClick();
  assert.deepEqual(calls[1], ["task.update", { id: "one", expectedUpdatedAt: "seen", patch: { reportedFiles: ["keep.md"] } }]);
  assert.equal(notices[1][1], "info");
});

test("inbox actions create an open checklist atomically and protect reviews on replay", async t => {
  const { open } = fixture(t);
  const f = open();
  const entry = { title: "Review", requestId: randomUUID(), captureKey: "b".repeat(64), captureStamp: 10,
    status: "in_progress", notes: "First turn", reviewedSteps: ["Check mobile", "Verify exports"] };
  const first = await f.run("task.create", entry);
  assert.equal(first.status, "in_progress");
  assert.equal(first.progress, 0);
  assert.equal(first.reviewedSteps, undefined);
  assert.deepEqual(first.subtasks.map(row => [row.text, row.done, row.source]), entry.reviewedSteps.map(text => [text, false, "manual"]));
  assert.equal((await f.run("task.create", entry)).id, first.id);
  assert.equal((await f.command("task.create", { ...entry, reviewedSteps: ["Replaced"] })).status, 409);
  const id = first.id;
  const checked = await f.run("task.toggleSubtask", { id, subtaskId: first.subtasks[0].id, done: true });
  assert.equal(checked.progress, 50);
  const patch = { captureKey: entry.captureKey, captureStamp: 20, notes: "Second turn", reviewedSteps: ["Test print"] };
  const update = (fields, expectedUpdatedAt = checked.updatedAt) => f.command("task.update", { id, expectedUpdatedAt, patch: { ...patch, ...fields } });
  for (const reviewedSteps of [["Check mobile."], ["One", "One。"], [null], [{ text: "Injected", done: true }],
    ["one\nstep"], ["x".repeat(61)], ["a","b","c","d","e","f"]]) {
    assert.ok([400, 409].includes((await update({ reviewedSteps })).status));
  }
  assert.equal((await update({}, first.updatedAt)).status, 409);
  assert.equal((await update({ status: "done" })).status, 400);
  assert.deepEqual((await f.state()).tasks[0].subtasks, checked.subtasks);
  assert.equal((await f.state()).tasks[0].notes, entry.notes);
  const saved = (await update({})).data.data;
  assert.equal(saved.progress, 33);
  assert.ok(saved.subtasks[0].done);
  assert.deepEqual(saved.subtasks.map(step => step.text), [...entry.reviewedSteps,"Test print"]);
  assert.equal(saved.captureStamp, 20);
  assert.equal(saved.reviewedSteps, undefined);
  f.stop();
  const restarted = open();
  assert.deepEqual((await restarted.state()).tasks[0].subtasks, saved.subtasks);
  assert.equal((await request(restarted.service, "/export")).status, 200);
});

test("Mini App personal plans need no workspace or session and have board-local focus keys", async t => {
  const { open } = fixture(t);
  const f = open(), other = open("another");
  assert.notEqual((await f.state()).storage.boardId, (await other.state()).storage.boardId);
  const plan = await f.run("task.create", { requestId: randomUUID(), title: "Meeting", plannedSteps: ["Reserve", "Confirm"] });
  assert.deepEqual(plan.subtasks.map(row => row.text), ["Reserve", "Confirm"]);
  assert.deepEqual(plan.sessions, []);
  const task = await f.run("task.create", { title: "Call" });
  const result = await f.run("task.update", { id: task.id, expectedUpdatedAt: task.updatedAt, expectedCreatedAt: task.createdAt,
    personalToggle: true, patch: { status: "done" } });
  assert.equal(result.status, "done");
  assert.equal(result.acceptedAt, undefined);
  assert.equal((await other.state()).tasks.length, 0);
});

const followKey = id => createHash("sha256").update("mm-session/v1:" + id).digest("hex");
async function followDraft(board, sessionId) {
  const { id, createdAt, updatedAt } = await board.run("task.create", {
    title: "Private review", captureKey: followKey(sessionId), captureStamp: 17,
  });
  return { action: "add", id, createdAt, updatedAt, sessionId };
}

test("session follow is explicit, private, restart-safe and scoped to the current owner and board", async t => {
  const { open } = fixture(t);
  let board = open();
  const { boardId } = (await board.state()).storage;
  const post = input => request(board.service, "/session-follow", { boardId, ...input });
  const sessionId = "private-" + randomUUID(), draft = await followDraft(board, sessionId);
  assert.deepEqual((await post({ action: "list" })).data, { ok: true, rows: [] });
  assert.equal((await request(board.service, "/session-follow")).status, 403);
  assert.equal((await post({ ...draft, sessionId: "../unsafe" })).status, 400);
  assert.equal((await post({ ...draft, text: "no transcript" })).status, 400);
  assert.equal((await post({ action: "add", sessionId })).status, 400);
  for (const extra of [{ boardId: "wrong" }, { sessionId: "other" }, { id: "other" },
    { createdAt: "wrong" }, { updatedAt: "wrong" }]) {
    assert.equal((await post({ ...draft, ...extra })).status, 409);
  }
  const start = Date.now(), added = await post(draft), ttl = 30 * 86400000;
  assert.equal(added.status, 200);
  const { expiresAt } = added.data.rows[0];
  assert.ok(expiresAt >= start + ttl && expiresAt <= Date.now() + ttl);
  assert.deepEqual(added.data.rows, [{ id: draft.id, createdAt: draft.createdAt, sessionId, key: followKey(sessionId), expiresAt }]);
  const dir = path.join(board.dataDir, "super-kanban");
  const sidecar = path.join(dir, "session-follow.json");
  if (process.platform !== "win32") assert.equal(fs.statSync(sidecar).mode & 0o077, 0);
  assert.equal(fs.readFileSync(sidecar, "utf8").includes("Private review"), false);
  for (const result of [await board.state(), (await request(board.service, "/export")).data,
    fs.readFileSync(path.join(dir, "state.json"), "utf8")]) {
    assert.equal(JSON.stringify(result).includes(sessionId), false);
  }
  board.stop();
  board = open();
  assert.deepEqual((await post({ action: "list" })).data, added.data);
  assert.deepEqual((await post({ action: "remove", sessionId })).data.rows, []);
  assert.equal(fs.readFileSync(sidecar, "utf8").includes(sessionId), false);
  assert.equal((await post(draft)).data.rows.length, 1);
  assert.deepEqual((await post({ action: "clear" })).data.rows, []);
  assert.equal(fs.readFileSync(sidecar, "utf8").includes(sessionId), false);
  const dsh = createKanbanService({ ctx: { logger: { info() {}, warn() {} } } });
  try { assert.equal((await request(dsh, "/session-follow", { boardId, action: "list" })).status, 404); }
  finally { dsh.stop(); }
});

test("session follow never revives on unlink/relink, reopen, unarchive, deletion or replacement", async t => {
  const board = fixture(t).open();
  const { boardId } = (await board.state()).storage;
  const post = input => request(board.service, "/session-follow", { boardId, ...input });
  for (const reason of ["unlink", "done", "archive", "delete", "restore"]) {
    const sessionId = randomUUID(), draft = await followDraft(board, sessionId), { id } = draft;
    assert.equal((await post(draft)).data.rows.length, 1);
    if (reason === "unlink") {
      const captureKey = followKey(sessionId);
      const released = await board.run("task.update", { id, expectedUpdatedAt: draft.updatedAt, patch: { unlinkCapture: captureKey } });
      await board.run("task.update", { id, expectedUpdatedAt: released.updatedAt, patch: { captureKey, captureStamp: 17 } });
    } else if (reason === "done") {
      await board.run("task.accept", { id });
      await board.run("task.move", { id, status: "backlog" });
    } else if (reason === "archive") {
      await board.run("task.archive", { id, archived: true });
      await board.run("task.archive", { id, archived: false });
    } else if (reason === "delete") {
      await board.run("task.delete", { id });
      await followDraft(board, sessionId);
    } else {
      const backup = (await request(board.service, "/export")).data;
      const { expectedSavedAt, backupHash } = (await request(board.service, "/backup/preview", backup)).data.data;
      const restored = await request(board.service, "/backup/restore", backup, {
        "x-super-kanban-expected-saved-at": expectedSavedAt, "x-super-kanban-backup-hash": backupHash,
      });
      assert.equal(restored.status, 200);
    }
    assert.deepEqual((await post({ action: "list" })).data.rows, [], reason);
  }
});

test("session follow caps active grants, never renews on read and expires on the deadline", async t => {
  const board = fixture(t).open();
  const { boardId } = (await board.state()).storage;
  const post = input => request(board.service, "/session-follow", { boardId, ...input });
  const first = await followDraft(board, randomUUID());
  assert.equal((await post(first)).data.rows.length, 1);
  for (let i = 1; i < 20; i++) assert.equal((await post(await followDraft(board, randomUUID()))).data.rows.length, i + 1);
  const blocked = await post(await followDraft(board, randomUUID()));
  assert.equal(blocked.status, 409);
  assert.equal(blocked.data.message, "session-follow-limit");
  const renewed = (await post(first)).data.rows;
  assert.equal(renewed.length, 20);
  const end = Math.max(...renewed.map(row => row.expiresAt));
  t.mock.method(Date, "now", () => end);
  assert.deepEqual((await post({ action: "list" })).data.rows, []);
  t.mock.restoreAll();
  assert.deepEqual((await post({ action: "list" })).data.rows, []);
});

test("session follow checks secondary links under the board lease and fails closed on a damaged private file", async t => {
  const { open } = fixture(t), board = open(), sessionId = randomUUID();
  const { boardId } = (await board.state()).storage;
  const first = await followDraft(board, randomUUID());
  const next = await board.run("task.update", { id: first.id, expectedUpdatedAt: first.updatedAt,
    patch: { captureKey: followKey(sessionId), captureStamp: 14, appendCapture: true } });
  const other = open();
  const post = (target, input) => request(target.service, "/session-follow", { boardId, ...input });
  const added = await post(board, { ...first, sessionId, updatedAt: next.updatedAt });
  assert.equal(added.status, 200);
  assert.deepEqual((await post(other, { action: "list" })).data, added.data);
  await board.run("task.update", { id: first.id, expectedUpdatedAt: next.updatedAt, patch: { unlinkCapture: followKey(first.sessionId) } });
  assert.equal((await post(other, { action: "list" })).status, 409);
  assert.deepEqual((await post(board, { action: "list" })).data, added.data);
  const sidecar = path.join(board.dataDir, "super-kanban", "session-follow.json");
  fs.writeFileSync(sidecar, "{broken");
  assert.equal((await post(board, { action: "list" })).status, 503);
  await board.run("task.create", { title: "Unrelated work" });
  assert.equal(fs.readFileSync(sidecar, "utf8"), "{broken");
  assert.deepEqual((await post(board, { action: "clear" })).data.rows, []);
});
