import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { board, seed, raw, duringTransfer } from "./helpers/package-fixture.mjs";
import { createPairedSync, hasPairedSync } from "../server/paired-sync.mjs";
import { createStore } from "../server/store.mjs";

function fixture(t) {
  const home = fs.mkdtempSync(join(tmpdir(), "sk-relay-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const a = board(t, "minimax", home), b = board(t, "dsh", home);
  const parent = join(home, ".super-kanban-exchange");
  const dir = () => join(parent, fs.readdirSync(parent)[0]);
  return { a, b, home, parent, dir };
}
const pair = async (f, op = "read", input = {}) => (await f.call("/paired-sync", { op, ...input })).data;
const attempt = (f, op, input) => f.rawRequest("/paired-sync", { op, ...input });
const command = async (f, op = "run", args) => pair(f, op, { revision: (await pair(f)).revision, ...args });
const pause = async peer => assert.equal((await command(peer, "pause")).paused, true);
const invite = f => pair(f, "invite", { consent: true });
const setExchange = (f, enabled) => pair(f, "setExchange", { enabled });
const connect = async (a, b) => {
  await setExchange(a, true);
  return pair(b, "join", { code: (await invite(a)).code, consent: true });
};
const task = async f => (await f.call("/export")).state.tasks[0];

test("MiniMax denies exchange by default even with per-operation consent", async t => {
  const { a, b, parent } = fixture(t);
  assert.equal((await attempt(a, "invite", { consent: true })).status, 403);
  assert.equal((await attempt(a, "join", { consent: true, code: "A".repeat(43), enabled: true })).status, 403);
  for (const enabled of [undefined, "true", 1, null]) {
    assert.equal((await attempt(a, "setExchange", { enabled })).status, 400);
  }
  assert.deepEqual(await pair(a), { state: "off", revision: "initial", exchangeEnabled: false });
  assert.deepEqual(await pair(a, "receipts"), []);
  assert.equal((await attempt(b, "setExchange", { enabled: true })).status, 403);
  assert.deepEqual(await pair(b), { state: "off", revision: "initial" });
  assert.equal((await setExchange(a, true)).exchangeEnabled, true);
  a.restart();
  assert.equal((await pair(a)).exchangeEnabled, true);
  assert.equal((await attempt(a, "invite")).status, 400);
  assert.equal(fs.existsSync(parent), false);
});

test("disabling MiniMax exchange blocks a valid join and suspends an existing pair across restarts", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { a, b } = fixture(t);
  const { code } = await invite(b);
  const input = { code, consent: true };
  assert.equal((await attempt(a, "join", input)).status, 403);
  await setExchange(a, true);
  const joined = await pair(a, "join", input);
  assert.equal(joined.exchangeEnabled, true);
  await flush(a, b);
  assert.equal((await setExchange(a, false)).exchangeEnabled, false);
  await a.cmd("task.create", { title: "Held until explicitly enabled" });
  for (const op of ["invite", "join", "run", "unlink"]) {
    assert.equal((await attempt(a, op, { ...input, revision: joined.revision })).status, 403);
  }
  t.mock.timers.tick(60_000);
  assert.equal(await task(b), undefined);
  a.restart();
  assert.equal((await pair(a)).exchangeEnabled, false);
  t.mock.timers.tick(60_000);
  assert.equal(await task(b), undefined);
  assert.equal((await setExchange(a, true)).state, "active");
  t.mock.timers.tick(60_000);
  assert.equal((await task(b)).title, "Held until explicitly enabled");
});

test("an old pairing without an exchange preference cannot access the relay at startup", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { a, parent } = fixture(t);
  const dataDir = dirname(dirname(a.disk));
  const preference = join(dirname(a.disk), "paired-exchange.json");
  await setExchange(a, true);
  await invite(a);
  assert.equal(hasPairedSync(dataDir), true);
  fs.unlinkSync(preference);
  const stat = t.mock.method(fs, "lstatSync");
  for (const value of [null, '{"enabled":"true"}', '{"enabled":']) {
    if (value) fs.writeFileSync(preference, value);
    assert.equal(hasPairedSync(dataDir), false);
    a.restart();
    assert.equal((await pair(a)).exchangeEnabled, false);
    t.mock.timers.tick(60_000);
    assert.equal((await attempt(a, "invite", { consent: true })).status, 403);
  }
  assert.ok(!stat.mock.calls.some(({ arguments: [path] }) => path === parent));
  stat.mock.restore();
  assert.equal((await setExchange(a, true)).state, "invited");
});

test("stopping a service fences off late pair requests and previously queued ticks", async t => {
  const { a, b } = fixture(t);
  await connect(a, b);
  const scheduled = t.mock.method(globalThis, "setInterval");
  const pair = createPairedSync({ store: { dir: dirname(a.disk) }, standalone: true });
  pair.start();
  pair.start();
  assert.equal(scheduled.mock.callCount(), 1);
  pair.stop();
  pair.start();
  await Promise.resolve();
  assert.equal(scheduled.mock.callCount(), 1);
  assert.throws(() => pair.command({ op: "read" }), { code: "stopped" });
});

test("large paired packets recheck the relay after a concurrent pause and retry cleanly", async t => {
  const { a, b, dir } = fixture(t);
  const { upload, copy } = await seed(a);
  const { name, base64, ...identity } = upload;
  await a.file({ ...identity, action: "remove", archiveId: copy.archiveId });
  const data = Buffer.alloc(3 * 1024 ** 2, 42);
  await a.file({ ...upload, base64: data.toString("base64") });
  await connect(a, b);
  const interrupted = await duringTransfer(t, () => command(a), () => pause(b));
  assert.equal(interrupted.sent, undefined);
  assert.equal(interrupted.pending, undefined);
  assert.equal(fs.readdirSync(dir()).some(file => file.endsWith(".tmp")), false);
  await command(b, "resume");
  const success = await command(a);
  assert.equal(success.pending?.sequence, 1);
  assert.equal(fs.readFileSync(join(dir(), "pending.enc")).includes(data), false);
  const cancelled = await duringTransfer(t, () => command(b), () => pause(a));
  assert.equal(cancelled.received, undefined);
  assert.equal(cancelled.pending?.packet, success.pending.packet);
  assert.equal(await task(b), undefined);
  assert.equal(fs.existsSync(join(dirname(b.disk), "delivery-files.sqlite")), false);
  assert.equal(fs.readdirSync(dirname(b.disk)).some(file => file.startsWith(".sk-import-")), false);
  await command(a, "resume");
  await flush(b, a);
  assert.ok((await b.pack("full")).includes(data));
});
const edit = async (f, patch) => {
  const row = await task(f);
  return f.cmd("task.update", { id: row.id, expectedUpdatedAt: row.updatedAt, patch });
};
async function flush(a, b) {
  let state;
  for (let i = 0; i < 4; i++) {
    for (const f of [a, b]) {
      state = await command(f);
      assert.ok(!state.issue && !state.pending?.count, JSON.stringify(state));
    }
  }
  assert.equal(state.pending, undefined);
  const after = await command(a);
  assert.equal(after.pending, undefined);
}

test("an automatic tick sends a file-only WAL commit before checkpoint and stays idle after acknowledgement", async t => {
  const { a, b, home } = fixture(t);
  const { upload, copy } = await seed(a);
  await a.file({ action: "discard", archiveId: copy.archiveId });
  await connect(a, b);
  await flush(a, b);
  const store = createStore({ dataDir: dirname(dirname(a.disk)) });
  const { state } = store.load();
  // Drive the timer's command directly. A manual run always scans for
  // differences, even when the automatic change detector missed a write.
  const sender = createPairedSync({ store, current: () => state, standalone: true, syncHome: home });
  const file = join(store.dir, "delivery-files.sqlite");
  const reader = new DatabaseSync(file);
  try {
    reader.exec("PRAGMA journal_mode=WAL; BEGIN; SELECT archiveId FROM snapshots");
    assert.equal((await sender.command({ op: "tick" })).pending, undefined);
    const before = fs.statSync(file, { bigint: true }).mtimeNs;
    const { files: [added] } = await a.file(upload);
    assert.equal(fs.statSync(file, { bigint: true }).mtimeNs, before);
    assert.ok(fs.statSync(file + "-wal").size > 0);
    const sent = await sender.command({ op: "tick" });
    assert.equal(sent.pending?.host, "minimax");
    assert.equal(sent.pending.full, false);
    await command(b);
    assert.equal((await b.file({ action: "recover", archiveId: added.archiveId })).base64, upload.base64);
    const idle = await sender.command({ op: "tick" });
    assert.equal(idle.pending, undefined);
    assert.equal(idle.peerReceived.sequence, sent.pending.sequence);
  } finally { sender.stop(); reader.close(); }
});

test("opt in on both hosts, reject expired and reused codes, never export credentials", async t => {
  const { a, b, home, parent } = fixture(t);
  await setExchange(a, true);
  assert.equal((await pair(a)).state, "off");
  assert.equal(fs.existsSync(parent), false);
  assert.equal((await attempt(a, "invite")).status, 400);
  const first = await invite(a);
  assert.equal(first.state, "invited");
  assert.ok(!(await pair(a)).code);
  const replay = { code: first.code, consent: true };
  const sameHost = board(t, "minimax", home);
  await setExchange(sameHost, true);
  assert.equal((await attempt(sameHost, "join", replay)).status, 400);
  const now = t.mock.method(Date, "now", () => first.expires + 1);
  assert.equal((await attempt(b, "join", replay)).status, 400);
  now.mock.restore();
  assert.equal((await pair(b, "join", replay)).state, "active");
  assert.equal((await attempt(board(t, "dsh", home), "join", replay)).status, 400);
  for (const mode of ["sync", "migrate", "full"]) assert.equal((await a.pack(mode)).includes(first.code), false);
  const stale = (await pair(a)).revision;
  assert.equal((await command(a, "pause")).paused, true);
  assert.equal((await attempt(a, "resume", { revision: stale })).status, 409);
  assert.equal((await pair(b)).peerPaused, true);
  await command(a, "unlink");
  assert.equal((await pair(b)).state, "closed");
  await command(b, "unlink");
  assert.equal((await pair(b)).state, "off");
});

test("file bytes, memories, restart, manual and automatic ledgers stay independent and idle", async t => {
  const { a, b, dir } = fixture(t);
  await seed(a);
  await connect(a, b);
  const outgoing = await command(a);
  assert.equal(outgoing.pending?.full, true);
  assert.equal(outgoing.peerReceived, undefined);
  for (const file of ["pair.enc", "pending.enc"]) {
    const bytes = fs.readFileSync(join(dir(), file));
    for (const value of ["Check proof", "Check trim", "proof.bin", raw]) assert.equal(bytes.includes(value), false);
  }
  const manual = await a.pack("sync");
  assert.equal((await b.preview(manual)).sequence, 1);
  b.restart();
  await flush(b, a);
  assert.equal((await task(b)).title, "Check proof");
  assert.equal((await b.call("/export")).state.projects[0].memories[0].text, "Check trim");
  assert.ok((await b.pack("full")).includes(raw));
  const ack = (await pair(a)).sent.sequence;
  assert.equal((await pair(a)).peerReceived.sequence, ack);
  assert.deepEqual((await pair(a)).peerReceived, (await pair(b)).received);
  await flush(a, b);
  assert.equal((await pair(a)).sent.sequence, ack);
  await edit(a, { title: "Second print" });
  const increment = await command(a);
  assert.equal(increment.pending.full, false);
  assert.ok(increment.pending.sequence > increment.peerReceived.sequence);
  await flush(b, a);
  assert.equal((await pair(a)).peerReceived.sequence, increment.pending.sequence);
  assert.equal((await task(b)).title, "Second print");
});

test("paused edits, conflict review and stale confirmation never silently discard changes", async t => {
  const { a, b } = fixture(t);
  await a.cmd("task.create", { title: "base" });
  await connect(a, b);
  await flush(a, b);
  await command(b, "pause");
  await edit(a, { title: "from one" });
  await edit(b, { title: "from two" });
  assert.equal((await pair(a)).pending, undefined);
  await command(b, "resume");
  const { pending } = await command(a);
  assert.equal((await command(b)).pending.count, 1);
  assert.equal((await b.call("/state")).maintenance.syncAttention, 1);
  const request = { packet: pending.packet };
  const { preview } = await command(b, "review", request);
  assert.equal(preview.conflicts.length, 1);
  assert.equal((await task(b)).title, "from two");
  const ticket = p => ({ ...request, expectedSavedAt: p.expectedSavedAt, backupHash: p.backupHash,
    revision: undefined, choices: { [p.conflicts[0].id]: "incoming" } });
  const rev = (await pair(b)).revision;
  assert.equal((await attempt(b, "resolve", { ...ticket(preview), revision: rev, choices: {} })).status, 400);
  await edit(b, { notes: "kept" });
  assert.equal((await attempt(b, "resolve", { ...ticket(preview), revision: rev })).status, 409);
  const fresh = (await command(b, "review", request)).preview;
  await pair(b, "resolve", { ...ticket(fresh), revision: rev });
  assert.equal((await b.call("/state")).maintenance.syncAttention, undefined);
  await flush(b, a);
  assert.equal((await task(a)).notes, "kept");
  assert.equal((await task(b)).title, "from one");
});

test("large paired conflict review stays pending across a pause during confirmation", async t => {
  const { a, b } = fixture(t);
  await a.cmd("task.create", { title: "base" });
  await connect(a, b);
  await flush(a, b);
  await edit(a, { title: "sender" });
  await edit(b, { title: "receiver" });
  const { upload, copy } = await seed(a);
  const { name, base64, ...identity } = upload;
  await a.file({ ...identity, action: "remove", archiveId: copy.archiveId });
  const data = Buffer.alloc(3 * 1024 ** 2, 17);
  await a.file({ ...upload, base64: data.toString("base64") });
  const { pending } = await command(a);
  assert.equal((await command(b)).pending.count, 1);
  const packet = pending.packet;
  const { preview, revision } = await command(b, "review", { packet });
  assert.equal(preview.newFiles, 1);
  const ticket = { packet, revision, expectedSavedAt: preview.expectedSavedAt, backupHash: preview.backupHash,
    choices: { [preview.conflicts[0].id]: "incoming" } };
  const cancelled = await duringTransfer(t, () => attempt(b, "resolve", ticket), () => pause(a));
  assert.equal(cancelled.status, 409);
  assert.equal((await pair(a)).pending.packet, packet);
  assert.equal((await task(b)).title, "receiver");
  assert.equal((await b.file({ action: "inventory" })).files.length, 0);
  await command(a, "resume");
  await pair(b, "resolve", ticket);
  assert.equal((await pair(a)).pending, undefined);
  assert.equal((await b.call("/export")).state.tasks.some(row => row.title === "sender"), true);
  assert.ok((await b.pack("full")).includes(data));
});

test("corrupt or substituted encrypted payload cannot advance a receipt", async t => {
  const { a, b, dir } = fixture(t);
  await a.cmd("task.create", { title: "never before verify" });
  await connect(a, b);
  const id = (await command(a)).pending.packet;
  const file = join(dir(), "pending.enc"), bytes = fs.readFileSync(file);
  const bad = Buffer.from(bytes);
  bad[42] ^= 1;
  fs.writeFileSync(file, bad);
  assert.equal((await command(b)).issue, "failed");
  assert.equal(await task(b), undefined);
  fs.unlinkSync(file);
  fs.symlinkSync(a.disk, file);
  assert.equal((await command(b)).issue, "failed");
  assert.equal((await pair(a)).pending.packet, id);
  fs.unlinkSync(file);
  fs.writeFileSync(file, bytes);
  await flush(b, a);
  assert.equal((await task(b)).title, "never before verify");
  fs.unlinkSync(join(dirname(a.disk), "paired-ledger.json"));
  assert.equal((await command(a)).issue, "reset");
});

test("full restore fences off a pending sync without removing local records", async t => {
  const { a, b } = fixture(t);
  await a.cmd("task.create", { title: "original" });
  await connect(a, b);
  await flush(a, b);
  const snapshot = await b.pack("full");
  await edit(a, { title: "new" });
  await command(a);
  await b.restore(snapshot, await b.preview(snapshot));
  assert.equal((await command(b)).issue, "reset");
  assert.equal((await task(b)).title, "original");
});

test("a relay crash after committing a board cannot create duplicate tasks or replay edits", async t => {
  const { a, b, dir } = fixture(t);
  await a.cmd("task.create", { title: "staged" });
  await connect(a, b);
  await command(a);
  const control = join(dir(), "pair.enc"), payload = join(dir(), "pending.enc");
  const before = [fs.readFileSync(control), fs.readFileSync(payload)];
  await command(b);
  await edit(b, { title: "newer local edit" });
  // Simulate an unacknowledged delivery by restoring the still-pending slot.
  fs.writeFileSync(control, before[0]);
  fs.writeFileSync(payload, before[1]);
  b.restart();
  await flush(b, a);
  const rows = (await b.call("/export")).state.tasks;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, "newer local edit");
  assert.equal((await task(a)).title, rows[0].title);
});

test("paired review action creation and progress round trip without manual runs", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { a, b } = fixture(t);
  const advance = () => t.mock.timers.tick(60000);
  const project = await a.cmd("project.create", { name: "Print" });
  const parent = await a.cmd("task.create", { title: "Blocked", projectId: project.id, status: "blocked" });
  await connect(a, b);
  advance();
  assert.equal((await task(b)).title, "Blocked");
  const child = await a.cmd("task.create", { title: "Test the sample", projectId: project.id,
    acceptanceCriteria: "Both samples reviewed", requestId: crypto.randomUUID(),
    reviewAction: { sourceId: parent.id, createdAt: parent.createdAt, updatedAt: parent.updatedAt, kind: "ai" } });
  advance();
  const row = (await b.call("/export")).state.tasks.find(t => t.id === child.id);
  assert.deepEqual(row.tags, ["review:ai"]);
  assert.ok(row.relations.some(r => r.taskId === parent.id && r.type === "parent"));
  await b.cmd("task.update", { id: child.id, expectedUpdatedAt: row.updatedAt,
    patch: { status: "in_progress", progress: 40 } });
  advance();
  for (const f of [a, b]) {
    const rows = (await f.call("/export")).state.tasks;
    assert.equal(rows.find(t => t.id === parent.id).status, "blocked");
    assert.equal(rows.find(t => t.id === child.id).progress, 40);
    assert.equal(rows.find(t => t.id === child.id).status, "in_progress");
  }
});

test("a damaged pairing record fails closed and can be forgotten without deleting foreign data", async t => {
  const { a, b, dir } = fixture(t);
  await connect(a, b);
  const path = join(dir(), "pair.enc");
  fs.writeFileSync(path, Buffer.alloc(32));
  const status = await pair(a);
  assert.equal(status.state, "error");
  assert.equal((await attempt(a, "forget", { revision: "bad" })).status, 409);
  assert.equal((await command(a, "forget")).state, "off");
  assert.equal(fs.statSync(path).size, 32);
  assert.equal((await pair(b)).state, "error");
});

test("independent review actions need explicit acknowledgement and preserve both histories", async t => {
  const { a, b } = fixture(t);
  const project = await a.cmd("project.create", { name: "Print" });
  await a.cmd("task.create", { title: "Parent", projectId: project.id, status: "blocked" });
  await connect(a, b);
  await flush(a, b);
  for (const f of [a, b]) {
    const parent = await task(f);
    await f.cmd("task.create", { title: f === a ? "Check paper" : "Check ink", projectId: project.id,
      requestId: crypto.randomUUID(), reviewAction: { sourceId: parent.id, createdAt: parent.createdAt,
        updatedAt: parent.updatedAt, kind: "local" } });
  }
  for (const [source, target] of [[a, b], [b, a]]) {
    const { pending } = await command(source);
    const { packet } = pending;
    assert.equal((await command(target)).pending.count, 1);
    assert.equal((await target.call("/export")).state.tasks.length, 2);
    const { preview } = await command(target, "review", { packet });
    assert.equal(preview.summary.parallelActions, 1);
    await command(target, "resolve", { packet, expectedSavedAt: preview.expectedSavedAt,
      backupHash: preview.backupHash, choices: {} });
    assert.equal((await target.call("/export")).state.tasks.length, 3);
  }
  await flush(a, b);
});

test("merged delivery ownership is reviewable in a live pair and the original packet can advance", async t => {
  const { a, b } = fixture(t);
  const { version } = await seed(a, false);
  const target = await a.cmd("task.create", { title: "Merged" });
  await connect(a, b);
  await flush(a, b);
  await a.cmd("task.merge", { id: target.id, sourceId: version.id });
  const extra = await a.cmd("task.create", { title: "Unrelated" });
  const { packet, sequence } = (await command(a)).pending;
  const pending = await command(b);
  assert.ok(pending.pending.count > 0 && !pending.issue);
  const { preview } = await command(b, "review", { packet });
  assert.ok(preview.retained.some(row => row.field === "交付版本"));
  await command(b, "resolve", { packet, expectedSavedAt: preview.expectedSavedAt, backupHash: preview.backupHash, choices: {} });
  assert.equal((await pair(b)).received.sequence, sequence);
  assert.equal((await pair(b)).pending, undefined);
  assert.ok((await b.call("/export")).state.tasks.some(row => row.id === extra.id));
  assert.equal((await b.file({ action: "inventory" })).files[0].owner.title, version.title);
  await flush(b, a);
  a.restart();
  b.restart();
  for (const [sender, receiver] of [[a, b], [b, a]]) {
    await sender.cmd("task.update", { id: target.id, patch: { notes: sender === a ? "Front" : "Back" } });
    await flush(sender, receiver);
    const rows = (await receiver.call("/export")).state.tasks;
    assert.equal(rows.find(item => item.id === target.id).notes, sender === a ? "Front" : "Back");
    assert.equal(rows.find(item => item.deliverySeries?.length).id, receiver === a ? target.id : version.id);
    assert.equal(rows.filter(item => item.deliverySeries?.length).length, 1);
  }
  assert.equal((await a.call("/export")).state.tasks.some(item => item.id === version.id), false);
});

test("independent archived project choices settle without repeated prompts in a live pair", async t => {
  const { a, b } = fixture(t);
  const { id: projectId } = await a.cmd("project.create", { name: "Historical" });
  await connect(a, b);
  await flush(a, b);
  const receiveKeepingLocal = async (sender, receiver) => {
    const { packet } = (await command(sender)).pending;
    assert.ok((await command(receiver)).pending.count);
    const { preview } = await command(receiver, "review", { packet });
    const choices = Object.fromEntries(preview.conflicts.map(item => [item.id, "local"]));
    await command(receiver, "resolve", { packet, expectedSavedAt: preview.expectedSavedAt, backupHash: preview.backupHash, choices });
    return preview.conflicts;
  };
  const project = (await b.call("/export")).state.projects[0];
  await b.cmd("project.update", { id: projectId, expectedUpdatedAt: project.updatedAt, patch: { archived: true } });
  await receiveKeepingLocal(b, a);
  const { id } = await a.cmd("task.create", { title: "New", projectId });
  assert.equal((await receiveKeepingLocal(a, b))[0].field, "所属项目");
  assert.equal((await receiveKeepingLocal(b, a))[0].field, "所属项目");
  await flush(a, b);
  await a.cmd("task.update", { id, patch: { notes: "Another change" } });
  await flush(a, b);
  assert.equal((await task(b)).notes, "Another change");
  assert.equal((await task(b)).projectId, null);
  assert.equal((await task(a)).projectId, projectId);
});
