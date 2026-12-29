import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { zstdCompressSync } from "node:zlib";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { createKanbanService } from "../server/service.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { runDueBackup } from "../server/backup-once.mjs";
import { createBackupSchedule } from "../server/backup-schedule.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";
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
  fs.writeFileSync(store.stateFile, JSON.stringify({ version: 2, tasks: [], settings: { autoScan: false } }));
  assert.equal(store.load().state.recoveryRequired, undefined, "legacy opt-outs were optional");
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
async function paired(t) {
  const home = temporary(t), mini = board(t, "minimax", home), dsh = board(t, "dsh", home);
  const task = await mini.cmd("task.create", { title: "Print" });
  await mini.cmd("task.addSubtask", { id: task.id, text: "Check proof" });
  await pair(mini, "setExchange", { enabled: true });
  const { code } = await pair(mini, "invite", { consent: true });
  await pair(dsh, "join", { code, consent: true });
  for (let i = 0; i < 4; i++) {
    await run(mini);
    await run(dsh);
  }
  assert.equal((await pair(mini)).pending, undefined);
  return { mini, dsh };
}

const checklist = async f => (await f.call("/state")).tasks[0].subtasks.map(row => row.text);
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
