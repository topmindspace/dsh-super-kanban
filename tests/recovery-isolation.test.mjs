import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { zstdCompressSync } from "node:zlib";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { createKanbanService } from "../server/service.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { runDueBackup } from "../server/backup-once.mjs";
import { createBackupSchedule } from "../server/backup-schedule.mjs";
import { cardFixture, request } from "./helpers/card-write-fixture.mjs";
import { board, duringTransfer, seed } from "./helpers/package-fixture.mjs";

function temporary(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), "sk-recovery-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function syntheticSession(home) {
  const id = "private-fixture", time = Date.now() - 60_000;
  fs.writeFileSync(join(home, "storages", "workspace.json"), JSON.stringify({
    global: { workspaceIds: ["ws"] }, tables: { workspaces: { ws: { path: home, title: "Demo", sessionIds: [id] } } },
  }));
  const file = join(home, "sessions", "ws", id, SESSION_FILE_NAME);
  fs.mkdirSync(dirname(file), { recursive: true });
  const events = [
    ["session", { id, createdAt: time, cwd: home }],
    ["session/title", { title: "Prepare release" }],
    ["user/message", { content: [{ type: "text", text: "Prepare the release plan" }] }],
    ["deliverables/presented", { files: [{ path: "plan.md", description: "Release plan" }] }],
    ["turn/end", { turn: 1, reason: { kind: "completed" } }],
  ];
  const rows = events.map(([type, data], i) => JSON.stringify({ type, data, time: time + i, seq: i + 1 }));
  fs.writeFileSync(file, zstdCompressSync(Buffer.from(rows.join("\n") + "\n")));
  return id;
}

test("only an empty installation inherits the default; interrupted repairs and failed backups stay fenced", t => {
  const dshHome = temporary(t);
  const open = () => createStore({ dshHome, logger: { warn() {} } });
  const store = open();
  assert.equal(store.load().state.settings.autoScan, true);
  store.ensureDirs();
  for (const [content, reason] of [["{", "corrupt"], ['{"version":"unreadable"}', "migration"]]) {
    fs.writeFileSync(store.stateFile, content);
    const repaired = open().load();
    assert.equal(repaired.state.recoveryRequired, reason);
    assert.equal(repaired.state.settings.autoScan, false);
    assert.equal(repaired.partialBackup, true);
    // Crash before the owner or a clean stop can save the replacement.
    assert.equal(fs.existsSync(store.stateFile), false);
    const next = open().load();
    assert.equal(next.state.settings.autoScan, false);
    assert.ok(next.state.recoveryRequired);
  }
  fs.writeFileSync(store.stateFile, "broken");
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (from === store.stateFile) throw new Error("fixture");
    return rename(from, to);
  });
  const blocked = store.load();
  assert.equal(blocked.stateWriteBlocked, true);
  assert.equal(blocked.state.recoveryRequired, "unavailable");
  assert.equal(blocked.state.settings.autoScan, false);
  assert.throws(() => store.saveState(blocked.state), { code: "storage-unavailable" });
  assert.equal(fs.readFileSync(store.stateFile, "utf8"), "broken");
});

test("lost authorization blocks boot, maintenance, cold turns, model and external intake even after a manual write", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const reads = [];
  let event;
  const f = cardFixture({ createStore, createEmptyState, createKanbanService: ({ ctx }) => createKanbanService({
    ctx: { ...ctx, on(name, handler) { if (name === "session/event") event = handler; } },
    localPreview: async () => { reads.push("external"); return { rows: [] }; },
    makeScanReadLane: () => ({ async read({ kind }) { reads.push(kind); }, stop() {} }),
  }) }, 1, state => {
    state.settings = { ...state.settings, aiEnabled: true };
    delete state.settings.autoScan;
    state.localSources = [{ tool: "opencode", directory: "/synthetic", scope: "ws:studio",
      autoRefresh: true, ignored: [], autoImport: true, autoImportSince: 1 }];
  });
  t.after(f.dispose);
  for (let cycle = 0; cycle < 2; cycle++) {
    event({ id: "session-0" }, { type: "turn/end", seq: 50 });
    t.mock.timers.tick(125_000);
    await delay(5);
    const view = (await f.board()).data;
    assert.equal(view.storage.recoveryRequired, "partial");
    assert.equal(view.settings.autoScan, false);
    assert.equal(view.settings.aiEnabled, false);
    assert.equal(view.localSources[0].paused, true);
    assert.equal(view.localSources[0].autoImport, undefined);
    for (const [op, payload] of [["settings.update", { patch: { autoScan: true } }],
      ["scan.start"], ["task.analyze", { id: "card-0" }], ["source.activity", { scope: "ws:studio" }]]) {
      assert.equal((await f.command(op, payload)).status, 409, op);
    }
    assert.deepEqual(reads, []);
    assert.equal((await f.command("task.create", { title: "Manual entry" })).status, 200);
    f.restart();
  }
});

test("modern boards with missing exclusions or malformed reading limits cannot fall back to wider defaults", t => {
  const dshHome = temporary(t);
  const store = createStore({ dshHome });
  store.ensureDirs();
  for (const key of ["ignoredSessions", "suppressedSessions", "excludeWorkspaces", "initialDays",
    "scanIntervalSeconds", "dailyAiCallLimit", "maxTasksPerSession", "aiBudgetMode", "aiProvider"]) {
    const raw = createEmptyState();
    raw.settings.aiEnabled = true;
    if (key === "ignoredSessions" || key === "suppressedSessions") delete raw[key];
    else if (key === "excludeWorkspaces") delete raw.settings[key];
    else raw.settings[key] = "invalid value";
    fs.writeFileSync(store.stateFile, JSON.stringify(raw));
    const { state, partialBackup } = store.load();
    assert.equal(partialBackup, true, key);
    assert.equal(state.recoveryRequired, "partial", key);
    assert.equal(state.settings.autoScan, false);
    assert.equal(state.settings.aiEnabled, false);
  }
  const legacy = createStore({ dshHome: temporary(t) });
  legacy.ensureDirs();
  fs.writeFileSync(legacy.stateFile, JSON.stringify({ version: 2, tasks: [], settings: { autoScan: false } }));
  assert.equal(legacy.load().state.recoveryRequired, undefined, "legacy opt-outs were optional");
});

for (const key of ["ignoredSessions", "suppressedSessions", "excludeWorkspaces"]) {
  test("an intake grant proves native consent is missing without board markers: " + key, t => {
    const dshHome = temporary(t);
    const store = createStore({ dshHome });
    store.ensureDirs();
    const raw = createEmptyState();
    raw.settings.aiEnabled = true;
    raw.localSources = [{ tool: "opencode", scope: "ws:a", directory: dshHome, ignored: [],
      autoRefresh: true, autoImport: true, autoImportSince: 1 }];
    delete raw.externalImportExclusions;
    delete raw.pairEpoch;
    delete raw.syncEpoch;
    if (key === "excludeWorkspaces") delete raw.settings[key];
    else delete raw[key];
    const bytes = Buffer.from(JSON.stringify(raw));
    fs.writeFileSync(store.stateFile, bytes);
    for (const state of [store.load().state, createStore({ dshHome }).load().state, store.readBackup(structuredClone(raw))]) {
      assert.equal(state.settings.autoScan, false);
      assert.equal(state.settings.aiEnabled, false);
      assert.equal(state.recoveryRequired, "partial");
      assert.equal(state.localSources[0].paused, true);
      assert.equal(state.localSources[0].autoImport, undefined);
    }
    assert.deepEqual(fs.readFileSync(store.stateFile), bytes);
  });
}

test("a missing modern connection ignore list isolates the same source across scopes", t => {
  const dshHome = temporary(t);
  const store = createStore({ dshHome });
  const state = createEmptyState();
  const link = { directory: dshHome, tool: "opencode", autoRefresh: true, autoImport: true, autoImportSince: 1 };
  state.localSources = [
    { ...link, scope: "ws:a", ignored: ["private-fixture"] },
    { ...link, scope: "ws:b", ignored: [] },
    { ...link, scope: "ws:b", tool: "claude", ignored: [] },
  ];
  store.saveState(state);
  const raw = JSON.parse(fs.readFileSync(store.stateFile));
  delete raw.localSources[0].ignored;
  const bytes = Buffer.from(JSON.stringify(raw));
  fs.writeFileSync(store.stateFile, bytes);
  const loaded = store.load();
  assert.equal(loaded.state.recoveryRequired, "sources");
  assert.equal(loaded.state.settings.autoScan, false);
  assert.equal(loaded.partialBackup, true);
  assert.deepEqual(fs.readFileSync(store.stateFile), bytes);
  assert.ok(fs.readdirSync(store.backupsDir).some(name => fs.readFileSync(join(store.backupsDir, name)).equals(bytes)));
  assert.throws(() => store.readBackup(structuredClone(raw)));
  const stripped = structuredClone(raw);
  delete stripped.externalImportExclusions;
  delete stripped.pairEpoch;
  delete stripped.syncEpoch;
  const downgraded = store.readBackup(structuredClone(stripped));
  assert.equal(downgraded.recoveryRequired, undefined);
  assert.deepEqual(downgraded.localSources.map(c => [!!c.paused, !!c.autoImport]),
    [[true, false], [true, false], [false, false]]);
  // Before automatic intake existed, refreshing existing links was optional.
  const legacy = structuredClone(stripped);
  for (const c of legacy.localSources) { delete c.autoImport; delete c.autoImportSince; }
  const readable = store.readBackup(legacy);
  assert.equal(readable.recoveryRequired, undefined);
  assert.equal(readable.localSources[0].autoRefresh, true);
  assert.equal(readable.localSources[0].paused, undefined);
  store.saveState(loaded.state);
  const after = createStore({ dshHome }).load().state;
  assert.equal(after.recoveryRequired, "sources");
  for (const connection of after.localSources.slice(0, 2)) {
    assert.equal(connection.paused, true);
    assert.equal(connection.autoImport, undefined);
    assert.equal(connection.autoImportSince, undefined);
  }
  assert.equal(after.localSources[2].autoImport, true);
  assert.equal(after.localSources[2].paused, undefined);
});

test("a missing state with a prior ledger or saved cache cannot start a new board automatically", t => {
  for (const marker of ["paired-ledger.json", "sync-ledger.json", "sessions-cache.json"]) {
    const dshHome = temporary(t);
    const store = createStore({ dshHome });
    store.ensureDirs();
    fs.writeFileSync(join(store.dir, marker), JSON.stringify({ version: 2, updatedAt: new Date().toISOString() }));
    const { state } = store.load();
    assert.equal(state.settings.autoScan, false);
    assert.equal(state.recoveryRequired, "corrupt");
  }
});

test("losing a saved DSH state does not restore first-install scan permission", t => loseDshState(t, false));
test("a read-only upgrade protects an old DSH board without rewriting state.json", t => loseDshState(t, true));

async function loseDshState(t, upgrade) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const dshHome = temporary(t);
  const open = () => createStore({ dshHome });
  const store = open();
  store.ensureDirs();
  // Directory creation and a write lease alone are not a saved board.
  store.withCurrentBoard(() => {});
  const { state } = open().load();
  assert.equal(state.settings.autoScan, true);
  assert.equal(state.recoveryRequired, undefined);
  const id = syntheticSession(dshHome);
  state.settings.autoScan = false;
  state.settings.excludeWorkspaces = ["ws"];
  state.ignoredSessions = [id];
  const old = process.env.DSH_HOME;
  process.env.DSH_HOME = dshHome;
  t.after(() => { if (old === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = old; });
  if (upgrade) {
    // Pre-marker v2 installations persisted just the JSON and a write lock.
    const bytes = Buffer.from(JSON.stringify(state, null, 2) + "\n");
    fs.writeFileSync(store.stateFile, bytes);
    const original = fs.statSync(store.stateFile, { bigint: true });
    const service = createKanbanService({ ctx: {} });
    try {
      const view = (await request(service, "/state")).data;
      assert.equal(view.settings.autoScan, false);
      assert.equal(view.storage.recoveryRequired, undefined);
    } finally { service.stop(); }
    const after = fs.statSync(store.stateFile, { bigint: true });
    assert.equal(after.ino, original.ino);
    assert.equal(after.mtimeNs, original.mtimeNs);
    assert.deepEqual(fs.readFileSync(store.stateFile), bytes);
  } else store.saveState(state);
  fs.unlinkSync(store.stateFile);
  for (let cycle = 0; cycle < 2; cycle++) {
    const service = createKanbanService({ ctx: {} });
    try {
      t.mock.timers.tick(4_000);
      let view = (await request(service, "/state")).data;
      for (let i = 0; i < 1000 && view.scan.state === "running"; i++) {
        await delay(4);
        view = (await request(service, "/state")).data;
      }
      assert.deepEqual(view.tasks.map(task => task.primarySessionId), []);
      assert.equal(view.scan.startedAt, null);
      assert.equal(view.storage.recoveryRequired, "corrupt");
      assert.equal(view.settings.autoScan, false);
    } finally { service.stop(); }
  }
}

test("old DSH board marker creation respects the write lease and fails closed if unavailable", t => {
  const dshHome = temporary(t);
  const store = createStore({ dshHome });
  store.ensureDirs();
  const before = Buffer.from(JSON.stringify(createEmptyState()));
  fs.writeFileSync(store.stateFile, before);
  const marker = join(store.dir, ".board-initialized");
  createStore({ dshHome }).withCurrentBoard(() => {
    const loaded = createStore({ dshHome }).load();
    assert.equal(loaded.state.recoveryRequired, "unavailable");
    assert.equal(loaded.state.settings.autoScan, false);
    assert.equal(fs.existsSync(marker), false);
  });
  const loaded = createStore({ dshHome }).load();
  assert.equal(loaded.state.recoveryRequired, undefined);
  assert.equal(loaded.state.settings.autoScan, true);
  assert.equal(fs.statSync(marker).size, 0);
  assert.deepEqual(fs.readFileSync(store.stateFile), before);
});

test("old DSH board marker creation rechecks the read revision under the lease", t => {
  const store = createStore({ dshHome: temporary(t) });
  store.ensureDirs();
  const old = createEmptyState(), replacement = structuredClone(old);
  replacement.settings.autoScan = false;
  fs.writeFileSync(store.stateFile, JSON.stringify(old));
  const open = fs.openSync;
  let replaced = false;
  t.mock.method(fs, "openSync", (file, flags, ...args) => {
    if (!replaced && file === join(store.dir, "write-lock.sqlite") && flags === "wx") {
      replaced = true;
      fs.writeFileSync(store.stateFile + ".new", JSON.stringify(replacement));
      fs.renameSync(store.stateFile + ".new", store.stateFile);
    }
    return open(file, flags, ...args);
  });
  const loaded = store.load();
  assert.equal(loaded.sharedStateChanged, true);
  assert.equal(loaded.state.settings.autoScan, false);
  assert.equal(fs.existsSync(join(store.dir, ".board-initialized")), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(store.stateFile)), replacement);
});

test("legacy milestones and sparse v2 rows can still be opened without quarantine", t => {
  for (const version of [undefined, 1, 2]) {
    const store = createStore({ dshHome: temporary(t) });
    store.ensureDirs();
    const task = { id: "legacy", title: "Before checklists", goal: "Legacy" };
    if (version !== 2) task.milestones = [{ text: "Carry forward", done: true }];
    const raw = { version, settings: { autoScan: false }, tasks: [task] };
    fs.writeFileSync(store.stateFile, JSON.stringify(raw));
    const { state } = store.load();
    assert.equal(state.recoveryRequired, undefined);
    assert.equal(state.tasks[0].goal.text, "Legacy");
    assert.deepEqual(state.tasks[0].subtasks.map(row => row.text), version === 2 ? [] : ["Carry forward"]);
    if (version === 2) assert.equal(store.readBackup(raw).recoveryRequired, undefined);
  }
});

test("failed first publication leaves an unused DSH installation usable", t => {
  const dshHome = temporary(t);
  const store = createStore({ dshHome });
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (to === store.stateFile) throw new Error("publication-failed");
    return rename(from, to);
  });
  assert.throws(() => store.saveState(createEmptyState()), /publication-failed/);
  const { state } = createStore({ dshHome }).load();
  assert.equal(state.recoveryRequired, undefined);
  assert.equal(state.settings.autoScan, true);
});

for (const host of ["dsh", "minimax"]) {
  test(host + " rejects a damaged modern task in a reviewed JSON replacement", async t => {
    const f = board(t, host);
    const task = await f.cmd("task.create", { title: "Print", goal: "Check", notes: "Important", acceptanceCriteria: "Reviewed" });
    await f.cmd("task.addSubtask", { id: task.id, text: "Booklet" });
    const backup = await f.call("/export");
    const preview = value => f.rawRequest("/backup/preview", value);
    assert.equal((await preview(backup)).status, 200);
    const before = fs.readFileSync(f.disk);
    for (const key of ["subtasks", "notes", "acceptanceCriteria", "goal", "nextSteps", "done", "text"]) {
      const copy = structuredClone(backup), [row] = copy.state.tasks;
      if (key === "done") row.subtasks[0].done = null;
      else if (key === "text") row.goal.text = {};
      else delete row[key];
      assert.equal((await preview(copy)).status, 400, key);
    }
    assert.deepEqual(fs.readFileSync(f.disk), before);
  });
}

for (const mode of ["sync", "scheduled"]) {
  test(mode + " as the first action on a new installation does not trigger recovery on restart", async t => {
    const f = board(t, "minimax");
    assert.equal(fs.existsSync(f.disk), false);
    if (mode === "sync") await f.pack("sync");
    else {
      const { data } = await f.call("/backup-schedule", { op: "set", enabled: true,
        expectedRevision: "initial", time: "00:00", password: randomBytes(20).toString("hex") });
      assert.equal(data.history.length, 1);
    }
    f.restart();
    const view = await f.call("/state");
    assert.equal(view.storage.recoveryRequired, undefined);
    assert.equal(view.tasks.length, 0);
  });
}

test("invalid UTF-8 in a title never authorizes a boot scan, including after a second restart", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const f = board(t, "dsh");
  const id = syntheticSession(dirname(dirname(dirname(f.disk))));
  await f.cmd("settings.update", { patch: { autoScan: false, excludeWorkspaces: ["ws"] } });
  await f.cmd("session.ignore", { sessionId: id });
  await f.cmd("task.create", { title: "Unreadable title" });
  const bytes = fs.readFileSync(f.disk);
  assert.notEqual(bytes.indexOf("Unreadable title"), -1);
  bytes[bytes.indexOf("Unreadable title")] = 0xff;
  fs.writeFileSync(f.disk, bytes);
  for (let cycle = 0; cycle < 2; cycle++) {
    f.restart();
    t.mock.timers.tick(cycle ? 125_000 : 4_000);
    let view = await f.call("/state");
    for (let i = 0; i < 1000 && view.scan.state === "running"; i++) {
      await delay(4);
      view = await f.call("/state");
    }
    assert.deepEqual(view.tasks.map(task => task.primarySessionId), []);
    assert.equal(view.scan.startedAt, null);
    assert.equal(view.settings.autoScan, false);
    assert.equal(view.settings.aiEnabled, false);
    assert.equal(view.storage.recoveryRequired, "corrupt");
    const dir = join(dirname(f.disk), "backups");
    assert.ok(fs.readdirSync(dir).some(name => fs.readFileSync(join(dir, name)).equals(bytes)));
  }
});

const pair = async (f, op = "read", input = {}) => (await f.call("/paired-sync", { op, ...input })).data;
const run = async f => pair(f, "run", { revision: (await pair(f)).revision });
async function paired(t, planning, rounds = 4) {
  const home = temporary(t), mini = board(t, "minimax", home), dsh = board(t, "dsh", home);
  const task = await mini.cmd("task.create", { title: "Print", notes: "Two copies", acceptanceCriteria: "Owner review" });
  if (planning) {
    const project = await mini.cmd("project.create", { name: "Exhibition", notes: "Check paper size", dueDate: planning.projectDate });
    await mini.cmd("task.update", { id: task.id, expectedCreatedAt: task.createdAt, expectedUpdatedAt: task.updatedAt,
      patch: { projectId: project.id, dueDate: planning.dueDate, followUpDate: planning.followUpDate } });
  }
  await mini.cmd("task.addSubtask", { id: task.id, text: "Check proof" });
  await pair(mini, "setExchange", { enabled: true });
  const { code } = await pair(mini, "invite", { consent: true });
  await pair(dsh, "join", { code, consent: true });
  for (let i = 0; i < rounds; i++) {
    await run(mini);
    await run(dsh);
  }
  assert.equal((await pair(mini)).pending, undefined);
  return { mini, dsh };
}

const dates = { dueDate: "2030-03-10", followUpDate: "2030-03-01", projectDate: "2030-03-20" };
const planningDamage = {
  "an impossible dueDate": raw => { raw.tasks[0].dueDate = "2030-02-30"; },
  "an impossible followUpDate": raw => { raw.tasks[0].followUpDate = "2030-02-30"; },
  "an impossible projectDate": raw => { raw.projects[0].dueDate = "2030-02-30"; },
  "missing project notes": raw => { delete raw.projects[0].notes; },
  "invalid project notes": raw => { raw.projects[0].notes = { damaged: true }; },
};
for (const side of ["mini", "dsh"]) for (const [label, damage] of Object.entries(planningDamage)) {
  test(side + " quarantines " + label + " before paired sync", async t => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const peers = await paired(t, dates);
    const local = peers[side], peer = local === peers.mini ? peers.dsh : peers.mini;
    const checkPlanning = async f => {
      const { tasks: [{ dueDate, followUpDate }], projects: [project] } = await f.call("/state");
      assert.deepEqual({ dueDate, followUpDate, projectDate: project.dueDate }, dates);
      assert.equal(project.notes, "Check paper size");
    };
    await checkPlanning(local);
    await checkPlanning(peer);
    const ledgers = () => [local, peer].map(f => fs.readFileSync(join(dirname(f.disk), "paired-ledger.json"), "utf8"));
    const before = ledgers();
    const raw = JSON.parse(fs.readFileSync(local.disk));
    damage(raw);
    const bytes = Buffer.from(JSON.stringify(raw));
    fs.writeFileSync(local.disk, bytes);
    local.restart();
    t.mock.timers.tick(20_000);
    await checkPlanning(peer);
    assert.deepEqual(ledgers(), before);
    const storage = (await local.call("/state")).storage;
    assert.equal(storage.recoveryRequired, "partial");
    assert.equal(storage.partialBackup, true);
    const dir = join(dirname(local.disk), "backups");
    assert.ok(fs.readdirSync(dir).some(name => fs.readFileSync(join(dir, name)).equals(bytes)));
    assert.throws(() => createStore({ dataDir: dirname(dirname(local.disk)) }).readBackup(raw, { native: side === "dsh" }));
    local.restart();
    assert.equal((await local.call("/state")).storage.recoveryRequired, "partial");
  });
}

test("valid dates and project notes can still be explicitly cleared, and sparse legacy records remain readable", async t => {
  const { mini, dsh } = await paired(t, dates);
  const { tasks: [task], projects: [project] } = await dsh.call("/state");
  await dsh.cmd("project.update", { id: project.id, expectedUpdatedAt: project.updatedAt, patch: { notes: "" } });
  await dsh.cmd("task.update", { id: task.id, expectedCreatedAt: task.createdAt, expectedUpdatedAt: task.updatedAt,
    patch: { dueDate: null, followUpDate: null } });
  dsh.restart();
  await run(dsh);
  await run(mini);
  const { tasks: [updated], projects: [synced] } = await mini.call("/state");
  assert.equal(synced.notes, "");
  assert.equal(updated.dueDate, null);
  assert.equal(updated.followUpDate ?? null, null);
  const raw = JSON.parse(fs.readFileSync(dsh.disk));
  delete raw.tasks[0].dueDate;
  delete raw.tasks[0].followUpDate;
  raw.projects = [{ id: project.id, name: project.name }];
  fs.writeFileSync(dsh.disk, JSON.stringify(raw));
  dsh.restart();
  assert.ok(!(await dsh.call("/state")).storage.recoveryRequired);
});

for (const side of ["mini", "dsh"]) {
  for (const collection of ["tasks", "projects"]) {
    test(side + " preserves a paired deadline after losing dueDate in " + collection, async t => {
      t.mock.timers.enable({ apis: ["setInterval"] });
      const peers = await paired(t, dates);
      const local = peers[side], peer = local === peers.mini ? peers.dsh : peers.mini;
      const expected = collection === "tasks" ? dates.dueDate : dates.projectDate;
      const ledger = f => fs.readFileSync(join(dirname(f.disk), "paired-ledger.json"), "utf8");
      const before = [ledger(local), ledger(peer)];
      const raw = JSON.parse(fs.readFileSync(local.disk));
      assert.equal(raw[collection][0].dueDate, expected);
      assert.equal((await peer.call("/state"))[collection][0].dueDate, expected);
      delete raw[collection][0].dueDate;
      const damaged = Buffer.from(JSON.stringify(raw));
      fs.writeFileSync(local.disk, damaged);
      const store = createStore({ dataDir: dirname(dirname(local.disk)) });
      // The scheduled reader alone is looking at this installation's live file.
      assert.ok(store.readBackup(structuredClone(raw), { native: side === "dsh" }));
      assert.throws(() => store.readBackup(structuredClone(raw), { native: side === "dsh", scheduled: true }));
      for (let cycle = 0; cycle < 2; cycle++) {
        local.restart();
        t.mock.timers.tick(20_000);
        assert.equal((await peer.call("/state"))[collection][0].dueDate, expected);
        assert.equal(JSON.parse(fs.readFileSync(peer.disk))[collection][0].dueDate, expected);
        assert.deepEqual([ledger(local), ledger(peer)], before);
        assert.equal((await local.call("/state")).storage.recoveryRequired, "partial");
        await local.pack("sync", 409);
      }
      const dir = join(dirname(local.disk), "backups");
      assert.ok(fs.readdirSync(dir).some(name => fs.readFileSync(join(dir, name)).equals(damaged)));
    });
  }

  test(side + " omits a legacy reminder without clearing it, but sends explicit deadline clears", async t => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const peers = await paired(t, dates);
    const local = peers[side], peer = local === peers.mini ? peers.dsh : peers.mini;
    const raw = JSON.parse(fs.readFileSync(local.disk));
    delete raw.tasks[0].followUpDate;
    fs.writeFileSync(local.disk, JSON.stringify(raw));
    local.restart();
    t.mock.timers.tick(20_000);
    const { tasks: [task], projects: [project], storage } = await local.call("/state");
    assert.equal(storage.recoveryRequired, undefined);
    assert.equal((await peer.call("/state")).tasks[0].followUpDate, dates.followUpDate);
    await local.cmd("project.update", { id: project.id, expectedUpdatedAt: project.updatedAt, patch: { dueDate: null } });
    await local.cmd("task.update", { id: task.id, expectedCreatedAt: task.createdAt, expectedUpdatedAt: task.updatedAt,
      patch: { dueDate: null } });
    local.restart();
    await run(local);
    await run(peer);
    const synced = await peer.call("/state");
    assert.equal(synced.tasks[0].dueDate, null);
    assert.equal(synced.projects[0].dueDate, null);
    assert.equal(synced.tasks[0].followUpDate, dates.followUpDate);
    const cleared = JSON.parse(fs.readFileSync(local.disk));
    delete cleared.tasks[0].dueDate;
    delete cleared.projects[0].dueDate;
    fs.writeFileSync(local.disk, JSON.stringify(cleared));
    local.restart();
    assert.equal((await local.call("/state")).storage.recoveryRequired, undefined);
  });
}

test("the first received deadline is protected before this peer has ever sent a packet", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { mini, dsh } = await paired(t, dates, 1);
  const raw = JSON.parse(fs.readFileSync(dsh.disk));
  assert.equal(raw.tasks[0].dueDate, dates.dueDate);
  assert.equal(JSON.parse(fs.readFileSync(join(dirname(dsh.disk), "paired-ledger.json"))).out, undefined);
  delete raw.tasks[0].dueDate;
  fs.writeFileSync(dsh.disk, JSON.stringify(raw));
  dsh.restart();
  t.mock.timers.tick(40_000);
  assert.equal((await mini.call("/state")).tasks[0].dueDate, dates.dueDate);
  assert.equal((await dsh.call("/state")).storage.recoveryRequired, "partial");
});

test("a prior pairing or a different task incarnation cannot establish a lost deadline", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { dsh } = await paired(t, dates);
  const saved = JSON.parse(fs.readFileSync(dsh.disk));
  const store = createStore({ dshHome: dirname(dirname(dirname(dsh.disk))) });
  for (const change of [
    row => { row.pairEpoch = randomUUID(); },
    row => { row.tasks[0].createdAt = "2020-01-01T00:00:00.000Z"; },
  ]) {
    const raw = structuredClone(saved);
    delete raw.tasks[0].dueDate;
    change(raw);
    fs.writeFileSync(dsh.disk, JSON.stringify(raw));
    assert.equal(store.load().state.recoveryRequired, undefined);
  }
});

const checklist = async f => (await f.call("/state")).tasks[0].subtasks.map(row => row.text);
const damageCases = {
  "null text": row => { row.subtasks[0].text = null; },
  "missing checklist": row => { delete row.subtasks; },
  "empty row": row => { row.subtasks[0] = {}; },
  "invalid notes": row => { row.notes = {}; },
  "invalid criteria": row => { row.acceptanceCriteria = {}; },
  "missing version": (_, raw) => { delete raw.version; },
};
for (const host of ["dsh", "mini"]) {
  for (const [label, mutate] of Object.entries(damageCases)) {
    test(host + " quarantines lossy task normalization: " + label, async t => {
      t.mock.timers.enable({ apis: ["setInterval"] });
      const peers = await paired(t);
      const local = peers[host], peer = host === "mini" ? peers.dsh : peers.mini;
      const raw = JSON.parse(fs.readFileSync(local.disk));
      mutate(raw.tasks[0], raw);
      const bytes = Buffer.from(JSON.stringify(raw));
      const ledger = join(dirname(local.disk), "paired-ledger.json"), before = fs.readFileSync(ledger);
      fs.writeFileSync(local.disk, bytes);
      local.restart();
      t.mock.timers.tick(20_000);
      const current = (await peer.call("/state")).tasks[0];
      assert.deepEqual([current.notes, current.acceptanceCriteria, ...await checklist(peer)],
        ["Two copies", "Owner review", "Check proof"]);
      const storage = (await local.call("/state")).storage;
      assert.equal(storage.recoveryRequired, "partial");
      assert.equal(storage.partialBackup, true);
      if (label === "missing version") assert.deepEqual(await checklist(local), ["Check proof"]);
      const dir = join(dirname(local.disk), "backups");
      assert.ok(fs.readdirSync(dir).some(name => fs.readFileSync(join(dir, name)).equals(bytes)));
      assert.equal((await local.rawRequest("/paired-sync", { op: "run", revision: (await pair(local)).revision })).status, 409);
      await run(peer);
      assert.deepEqual(fs.readFileSync(ledger), before);
      const store = createStore({ dataDir: dirname(dirname(local.disk)) });
      assert.throws(() => store.readBackup(structuredClone(raw), { native: host === "dsh" }));
      assert.equal((await local.call("/export")).state.recoveryRequired, "partial");
      await local.cmd("task.create", { title: "Keep salvage" });
      local.restart();
      assert.equal((await local.call("/state")).storage.recoveryRequired, "partial");
    });
  }
}

function damage(f) {
  const raw = JSON.parse(fs.readFileSync(f.disk));
  raw.tasks[0].subtasks = { damaged: true };
  fs.writeFileSync(f.disk, JSON.stringify(raw));
  f.restart();
}

for (const host of ["mini", "dsh"]) {
  test(host + " cannot publish a damaged checklist or consume a peer revision", async t => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const peers = await paired(t);
    const local = peers[host], peer = host === "mini" ? peers.dsh : peers.mini;
    assert.deepEqual(await checklist(local), ["Check proof"]);
    assert.deepEqual(await checklist(peer), ["Check proof"]);
    const ledger = join(dirname(local.disk), "paired-ledger.json");
    const before = fs.readFileSync(ledger);
    damage(local);
    assert.equal((await local.call("/state")).storage.partialBackup, true);
    t.mock.timers.tick(20_000);
    assert.deepEqual(await checklist(peer), ["Check proof"]);
    assert.deepEqual(fs.readFileSync(ledger), before);
    await local.cmd("task.create", { title: "Rescue note" });
    local.restart();
    assert.equal((await local.call("/state")).storage.recoveryRequired, "partial");
    await peer.cmd("task.create", { title: "Peer only" });
    const pending = (await run(peer)).pending.packet;
    t.mock.timers.tick(20_000);
    const { revision, issue } = await pair(local);
    assert.equal(issue, "recovery");
    for (const op of ["run", "review", "resolve", "resume"]) {
      assert.equal((await local.rawRequest("/paired-sync", { op, revision, packet: pending })).status, 409);
    }
    assert.equal((await pair(local)).pending.packet, pending);
    assert.deepEqual(fs.readFileSync(ledger), before);
    assert.equal((await local.call("/state")).tasks.some(row => row.title === "Peer only"), false);
    assert.equal((await pair(local, "unlink", { revision })).state, "off");
    assert.equal((await pair(peer)).state, "closed");
    assert.equal((await local.call("/state")).storage.recoveryRequired, "partial");
  });
}

const accept = (f, storage, confirmed = true) => f.rawRequest("/command", {
  op: "backup.acceptRecovery", payload: { confirmed, expectedSavedAt: storage.savedAt, recoveryToken: storage.recoveryToken },
});

for (const host of ["minimax", "dsh"]) {
  test(host + " fences manual transfers and distinguishes rescue copies from healthy replacements", async t => {
    const f = board(t, host), peer = board(t, host === "minimax" ? "dsh" : "minimax");
    const row = await f.cmd("task.create", { title: "Proof" });
    await f.cmd("task.addSubtask", { id: row.id, text: "Check proof" });
    const healthy = await f.pack("full");
    await f.pack("sync");
    const ledger = join(dirname(f.disk), "sync-ledger.json"), before = fs.readFileSync(ledger);
    await peer.cmd("task.create", { title: "Other" });
    const incoming = await peer.pack("sync");
    const oldPreview = await f.preview(incoming);
    damage(f);
    await f.pack("sync", 409, { reset: true });
    await f.pack("migrate", 409);
    await f.preview(incoming, 409);
    await f.restore(incoming, oldPreview, 409);
    assert.deepEqual(fs.readFileSync(ledger), before);
    assert.equal((await f.call("/export")).state.recoveryRequired, "partial");
    const rescue = await f.pack("full");
    const preview = await f.preview(rescue);
    assert.equal(preview.recoveryRequired, "partial");
    await f.restore(rescue, preview);
    assert.equal((await f.call("/state")).storage.recoveryRequired, "partial");
    const ticket = await f.preview(healthy);
    assert.equal(ticket.recoveryRequired, undefined);
    await f.restore(healthy, ticket);
    f.restart();
    assert.equal((await f.call("/state")).storage.recoveryRequired, undefined);
    assert.deepEqual(await checklist(f), ["Check proof"]);
    const points = (await f.call("/backup", { op: "backup.points" })).data;
    const local = { restorePointId: points[0].id };
    const point = (await f.call("/backup", { op: "backup.preview", payload: local })).data;
    assert.equal(point.recoveryRequired, "partial");
    await f.call("/backup", { op: "backup.restore", payload: {
      ...local, expectedSavedAt: point.expectedSavedAt, backupHash: point.backupHash,
    } });
    const recovered = (await f.call("/state")).storage;
    assert.equal(recovered.recoveryRequired, "partial");
    assert.equal((await accept(f, recovered, false)).status, 409);
    await f.cmd("task.create", { title: "Recovered" });
    assert.equal((await accept(f, recovered)).status, 409);
    const edited = (await f.call("/state")).storage;
    f.restart();
    assert.equal((await accept(f, edited)).status, 409);
    const fresh = (await f.call("/state")).storage;
    assert.equal((await accept(f, fresh)).status, 200);
    assert.equal((await accept(f, fresh)).status, 409);
    f.restart();
    const view = await f.call("/state");
    assert.equal(view.storage.recoveryRequired, undefined);
    assert.equal(view.settings.autoScan, false);
    assert.equal(view.settings.aiEnabled, false);
    assert.equal((await peer.preview(await f.pack("sync"))).delta, false);
  });
}

for (const incoming of [false, true]) {
  test("an in-flight paired " + (incoming ? "receive" : "send") + " loses publication rights on corrupt restart", async t => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const { mini, dsh } = await paired(t);
    const { upload, copy } = await seed(mini);
    await mini.file({ action: "discard", archiveId: copy.archiveId });
    await mini.file({ ...upload, base64: Buffer.alloc(3 * 1024 ** 2, 51).toString("base64") });
    const local = incoming ? dsh : mini;
    const ledger = join(dirname(local.disk), "paired-ledger.json"), before = fs.readFileSync(ledger);
    if (incoming) await run(mini);
    const prior = await pair(local);
    await duringTransfer(t, () => run(local), () => damage(local));
    t.mock.timers.tick(20_000);
    const after = await pair(local);
    assert.equal(after.issue, "recovery");
    for (const key of ["pending", "sent", "received"]) assert.deepEqual(after[key], prior[key]);
    assert.deepEqual(fs.readFileSync(ledger), before);
    assert.deepEqual(await checklist(dsh), incoming ? [] : ["Check proof"]);
  });
}

test("scheduled and one-shot backups keep all seven healthy files until a reviewed recovery", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const f = board(t, "dsh");
  await f.cmd("task.create", { title: "Original title" });
  const healthy = await f.pack("full"), dir = dirname(f.disk);
  const store = createStore({ dataDir: dirname(dir) });
  const { state } = store.load();
  const when = new Date();
  when.setDate(when.getDate() - 7);
  const clock = createBackupSchedule({ store, standalone: false, current: () => state }, () => when.getTime());
  t.after(() => clock.stop());
  await clock.command({ op: "set", enabled: true, expectedRevision: "initial", time: "00:00",
    password: randomBytes(20).toString("hex") });
  for (let i = 0; i < 6; i++) {
    when.setDate(when.getDate() + 1);
    await clock.start();
  }
  clock.stop();
  const history = clock.read().history;
  assert.equal(history.length, 7);
  const original = fs.readFileSync(f.disk), bytes = Buffer.from(original);
  bytes[bytes.indexOf("Original title")] = 0xff;
  fs.writeFileSync(f.disk, bytes);
  await assert.rejects(runDueBackup(dir));
  const rejected = JSON.parse(original);
  rejected.tasks[0].subtasks = [{ id: "proof", text: null, source: "manual", done: false }];
  fs.writeFileSync(f.disk, JSON.stringify(rejected));
  await assert.rejects(runDueBackup(dir));
  const stripped = JSON.parse(original);
  delete stripped.externalImportExclusions;
  delete stripped.pairEpoch;
  delete stripped.syncEpoch;
  stripped.localSources = [{ scope: "ws:a", directory: dir, tool: "opencode", autoImport: true, autoImportSince: 1 }];
  fs.writeFileSync(f.disk, JSON.stringify(stripped));
  await assert.rejects(runDueBackup(dir));
  assert.deepEqual(clock.read().history, history);
  fs.writeFileSync(f.disk, original);
  damage(f);
  await f.cmd("task.create", { title: "Rescue note" });
  f.restart();
  t.mock.timers.tick(30_000);
  await assert.rejects(runDueBackup(dir));
  const report = (await f.call("/backup-schedule", { op: "read" })).data;
  assert.equal(report.delayed, true);
  assert.deepEqual(report.history, history);
  await f.restore(healthy, await f.preview(healthy));
  assert.equal(await runDueBackup(dir), "generated");
  assert.equal(clock.read().history.length, 7);
  assert.deepEqual(clock.read().history.slice(1), history.slice(0, 6));
});
