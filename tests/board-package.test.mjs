import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { board, seed, raw, name, key, duringTransfer } from "./helpers/package-fixture.mjs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { taskId } from "../server/portable-state.mjs";

const ledger = f => join(dirname(f.disk), "sync-ledger.json");
const edit = (f, row, patch) => f.cmd("task.update", { id: row.id, expectedUpdatedAt: row.updatedAt, patch });
const transfer = async (dst, pack) => dst.restore(pack, await dst.preview(pack));
const currentTask = async f => (await f.call("/export")).state.tasks[0];

test("Mini App package staging stays in private storage and cleans up failed requests", async t => {
  const mini = board(t);
  const dir = dirname(mini.disk);
  const created = [];
  const make = fs.mkdtempSync;
  t.mock.method(fs, "mkdtempSync", (...args) => {
    const folder = make(...args);
    created.push(folder);
    return folder;
  });
  const controls = { password: randomUUID() };
  const pack = await mini.pack("full", 200, controls);
  await mini.preview(pack, 400, { password: randomUUID() });
  await mini.restore(pack, await mini.preview(pack, 200, controls), 200, controls);
  assert.ok(created.length > 0);
  for (const folder of created) {
    assert.equal(dirname(folder), dir);
    assert.equal(fs.existsSync(folder), false);
  }
});

async function largeAppend(t) {
  const src = board(t), dst = board(t, "dsh");
  let { version, copy } = await seed(src);
  await transfer(dst, await src.pack("sync"));
  const ref = () => ({ key, id: version.id, versionId: version.deliverySeries[0].versions.at(-1).id,
    expectedCreatedAt: version.createdAt, expectedUpdatedAt: version.updatedAt });
  for (const value of [13, 27]) {
    version = await src.cmd("task.delivery", { ...ref(), action: "register", note: "Revision " + value });
    await src.file({ ...ref(), action: "attach", name, base64: Buffer.alloc(3 * 1024 ** 2, value).toString("base64") });
  }
  const packet = await src.pack("sync"), ticket = await dst.preview(packet);
  assert.equal(ticket.newFiles, 2);
  const before = fs.readFileSync(ledger(dst));
  const db = join(dirname(dst.disk), "delivery-files.sqlite");
  const inode = fs.statSync(db).ino;
  const checkOriginal = async () => {
    assert.equal(fs.statSync(db).ino, inode);
    assert.deepEqual(fs.readFileSync(ledger(dst)), before);
    assert.deepEqual((await dst.file({ action: "inventory" })).files.map(row => row.archiveId), [copy.archiveId]);
    assert.equal((await dst.file({ action: "recover", archiveId: copy.archiveId })).base64, raw.toString("base64"));
  };
  return { dst, packet, ticket, db, copy, checkOriginal };
}

// Settle both sides before the fixture shuts down, including when an
// assertion fails in the observer or the transaction never starts.
async function observeDuring(event, apply, observe) {
  const observation = event.promise.then(observe);
  const run = apply().finally(() => event.reject(new Error("transaction boundary not reached")));
  const [probe, response] = await Promise.allSettled([observation, run]);
  if (probe.status === "rejected") throw probe.reason;
  if (response.status === "rejected") throw response.reason;
}

// Queue the observer at the actual insert boundary. No sleeps or guesses
// about when parsing finishes or when SQLite starts writing dirty pages.
async function duringInsert(t, apply, observe) {
  const first = Promise.withResolvers();
  const prepare = DatabaseSync.prototype.prepare;
  const hook = t.mock.method(DatabaseSync.prototype, "prepare", function (sql) {
    const statement = prepare.call(this, sql);
    if (/^INSERT INTO snapshots\b/i.test(sql)) {
      const run = statement.run;
      statement.run = function (...args) {
        const result = run.apply(this, args);
        first.resolve();
        return result;
      };
    }
    return statement;
  });
  try { await observeDuring(first, apply, observe); }
  finally { hook.mock.restore(); }
}

function assertWriterBusy(observer) {
  observer.exec("PRAGMA busy_timeout=0");
  assert.throws(() => observer.exec("BEGIN IMMEDIATE"), error => (error.errcode & 255) === 5);
}

test("large existing-archive append hides uncommitted WAL rows and preserves a concurrent board edit", async t => {
  const { dst, packet, ticket, db, copy, checkOriginal } = await largeAppend(t);
  const observer = new DatabaseSync(db);
  try {
    observer.exec("PRAGMA journal_mode=WAL");
    await duringInsert(t, () => dst.restore(packet, ticket, 409), async () => {
      assertWriterBusy(observer);
      assert.deepEqual(observer.prepare("SELECT archiveId FROM snapshots").all().map(row => row.archiveId), [copy.archiveId]);
      await dst.cmd("task.create", { title: "Concurrent edit" });
    });
  } finally { observer.close(); }
  await checkOriginal();
  assert.ok((await dst.call("/export")).state.tasks.some(row => row.title === "Concurrent edit"));
  assert.equal((await transfer(dst, packet)).newFiles, 2);
});

test("large existing-archive append rolls back its DELETE-journal transaction on shutdown", async t => {
  const { dst, packet, ticket, db, checkOriginal } = await largeAppend(t);
  const before = fs.readFileSync(dst.disk);
  const observer = new DatabaseSync(db);
  try {
    observer.exec("PRAGMA journal_mode=DELETE");
    await duringInsert(t, () => dst.restore(packet, ticket, 503), () => {
      assertWriterBusy(observer);
      dst.restart();
    });
  } finally { observer.close(); }
  assert.deepEqual(fs.readFileSync(dst.disk), before);
  await checkOriginal();
  assert.equal((await dst.restore(packet, ticket)).newFiles, 2);
  await dst.preview(packet, 409);
});

test("large existing-archive append holds the board lease through compensation and releases it for retry", async t => {
  const { dst, packet, ticket, checkOriginal } = await largeAppend(t);
  const before = fs.readFileSync(dst.disk);
  const observer = new DatabaseSync(join(dirname(dst.disk), "write-lock.sqlite"));
  const failed = Promise.withResolvers();
  const rename = fs.renameSync;
  const hook = t.mock.method(fs, "renameSync", (from, to) => {
    if (to !== dst.disk) return rename(from, to);
    failed.resolve();
    throw Object.assign(new Error("synthetic state publication failure"), { code: "ENOSPC" });
  });
  try {
    await observeDuring(failed, () => dst.restore(packet, ticket, 503), () => assertWriterBusy(observer));
    observer.exec("BEGIN IMMEDIATE; ROLLBACK");
  } finally { hook.mock.restore(); observer.close(); }
  assert.deepEqual(fs.readFileSync(dst.disk), before);
  dst.restart();
  await checkOriginal();
  // Shutdown can flush a pending state retry and advance savedAt.
  assert.equal((await transfer(dst, packet)).newFiles, 2);
  assert.equal((await dst.file({ action: "inventory" })).files.length, 3);
});

test("large existing-archive compensation survives a 350 ms independent DELETE reader without orphan files", async t => {
  const { dst, packet, ticket, db, checkOriginal } = await largeAppend(t);
  const before = fs.readFileSync(dst.disk);
  const reader = new DatabaseSync(db);
  const rename = fs.renameSync;
  let released;
  const hook = t.mock.method(fs, "renameSync", (from, to) => {
    if (to !== dst.disk) return rename(from, to);
    // The archive has committed but the board has not. Hold a real read
    // transaction past the short timeout used for interactive requests.
    reader.exec("BEGIN; SELECT archiveId FROM snapshots");
    released = wait(350).then(() => reader.exec("ROLLBACK"));
    throw Object.assign(new Error("synthetic state publication failure"), { code: "ENOSPC" });
  });
  try {
    reader.exec("PRAGMA journal_mode=DELETE");
    await dst.restore(packet, ticket, 503);
    assert.ok(released, "state publication was reached");
  } finally {
    hook.mock.restore();
    try { await released; } finally { reader.close(); }
  }
  assert.deepEqual(fs.readFileSync(dst.disk), before);
  dst.restart();
  await checkOriginal();
  assert.equal((await transfer(dst, packet)).newFiles, 2);
  assert.equal((await dst.file({ action: "inventory" })).files.length, 3);
});

test("large restore detects concurrent edits and shutdown without publishing temporary copies", async t => {
  const a = board(t), b = board(t, "dsh");
  const { upload, copy } = await seed(a);
  const { name, base64, ...identity } = upload;
  await a.file({ ...identity, action: "remove", archiveId: copy.archiveId });
  const data = Buffer.alloc(3 * 1024 ** 2, 42);
  await a.file({ ...upload, base64: data.toString("base64") });
  const packet = await a.pack("sync");
  const original = await b.preview(packet);
  await duringTransfer(t, () => b.restore(packet, original, 409),
    () => b.cmd("task.create", { title: "Concurrent edit" }));
  const ticket = await b.preview(packet);
  await duringTransfer(t, () => b.restore(packet, ticket, 503), () => b.restart());
  assert.equal((await currentTask(b)).title, "Concurrent edit");
  assert.equal(fs.existsSync(ledger(b)), false);
  assert.equal(fs.existsSync(join(dirname(b.disk), "delivery-files.sqlite")), false);
  assert.equal(fs.readdirSync(dirname(b.disk)).some(file => file.startsWith(".sk-import-")), false);
  assert.equal((await b.restore(packet, ticket)).newFiles, 1);
  assert.ok((await b.pack("full")).includes(data));
});

test("a concurrent edit while a large package is being assembled cannot advance the outbound cursor", async t => {
  const a = board(t), b = board(t, "dsh");
  const { upload, copy, version } = await seed(a);
  const { name, base64, ...identity } = upload;
  await a.file({ ...identity, action: "remove", archiveId: copy.archiveId });
  const data = Buffer.alloc(3 * 1024 ** 2, 42);
  await a.file({ ...upload, base64: data.toString("base64") });
  await duringTransfer(t, () => a.pack("sync", 409),
    () => edit(a, version, { title: "Changed during export" }));
  assert.equal(fs.existsSync(ledger(a)), false);
  const packet = await a.pack("sync");
  assert.ok(packet.includes(data));
  const reply = await transfer(b, packet);
  assert.equal(reply.sequence, 1);
  assert.equal(reply.newFiles, 1);
  assert.equal((await currentTask(b)).title, "Changed during export");
});

test("keeping an unchanged locked value sends that decision once, even after restart", async t => {
  const a = board(t), b = board(t, "dsh");
  await a.cmd("task.create", { title: "Original" });
  await transfer(b, await a.pack("sync"));
  await transfer(a, await b.pack("sync"));
  const local = await currentTask(b);
  await b.cmd("task.update", { id: local.id, expectedUpdatedAt: local.updatedAt,
    patch: { title: local.title }, lockFields: ["title"] });
  await edit(a, await currentTask(a), { title: "Peer edit" });
  const pack = await a.pack("sync"), preview = await b.preview(pack);
  assert.equal(preview.conflicts.length, 1);
  await b.restore(pack, preview, 200, { choices: { [preview.conflicts[0].id]: "local" } });
  b.restart();
  const reply = await transfer(a, await b.pack("sync"));
  assert.equal(reply.summary.updated, 1);
  assert.equal((await currentTask(a)).title, "Original");
  assert.equal((await transfer(a, await b.pack("sync"))).summary.unchanged, 0);
});

// Both ends have sent "red" once. Only A has *sent* "blue", but B has
// acknowledged it, so it is now their last shared value in either direction.
async function sharedBlue(t) {
  const a = board(t), b = board(t, "dsh");
  await a.cmd("task.create", { title: "red" });
  await transfer(b, await a.pack("sync"));
  await transfer(a, await b.pack("sync"));
  await edit(a, await currentTask(a), { title: "blue" });
  await transfer(b, await a.pack("sync"));
  a.restart();
  b.restart();
  assert.equal((await currentTask(b)).title, "blue");
  return { a, b };
}

test("an intentional local revert after the shared revision conflicts with a concurrent peer edit", async t => {
  const { a, b } = await sharedBlue(t);
  await edit(a, await currentTask(a), { title: "red" });
  await edit(b, await currentTask(b), { title: "green" });
  const reply = await b.pack("sync");
  const preview = await a.preview(reply);
  assert.equal(preview.conflicts.length, 1);
  const [conflict] = preview.conflicts;
  assert.equal(conflict.local, "red");
  assert.equal(conflict.incoming, "green");
  await a.restore(reply, preview, 400);
  await a.restore(reply, preview, 200, { choices: { [conflict.id]: "local" } });
  assert.equal((await currentTask(a)).title, "red");
});

test("an acknowledged sender change becomes the common base for the next peer edit", async t => {
  const { a, b } = await sharedBlue(t);
  await edit(b, await currentTask(b), { title: "green" });
  const reply = await b.pack("sync");
  const preview = await a.preview(reply);
  assert.deepEqual(preview.conflicts, []);
  await a.restore(reply, preview);
  assert.equal((await currentTask(a)).title, "green");
});

test("crossed packages cannot silently overwrite a local revert when the peer acknowledges an earlier send", async t => {
  const { a, b } = await sharedBlue(t);
  await edit(a, await currentTask(a), { title: "red" });
  const delayed = await a.pack("sync");
  a.restart();
  // The peer has seen "blue". It has not seen the newer revert to "red".
  await edit(b, await currentTask(b), { title: "green" });
  const reply = await b.pack("sync");
  for (const [dst, packet, local, incoming] of [[a, reply, "red", "green"], [b, delayed, "green", "red"]]) {
    const preview = await dst.preview(packet);
    assert.equal(preview.conflicts.length, 1);
    assert.equal(preview.conflicts[0].local, local);
    assert.equal(preview.conflicts[0].incoming, incoming);
    await dst.restore(packet, preview, 400);
    assert.equal((await currentTask(dst)).title, local);
  }
});

test("reverting to the previous outbound value after accepting an edit must produce a nonempty delta", async t => {
  const { a, b } = await sharedBlue(t);
  await edit(b, await currentTask(b), { title: "red" });
  const reply = await b.pack("sync");
  const preview = await a.preview(reply);
  assert.equal(preview.delta, true);
  assert.equal(preview.summary.updated, 1);
  assert.deepEqual(preview.conflicts, []);
  await a.restore(reply, preview);
  assert.equal((await currentTask(a)).title, "red");
});

test("a repeated receipt cannot rewind the base of later edits or suppress unrelated unsent work", async t => {
  const { a, b } = await sharedBlue(t);
  await edit(a, await currentTask(a), { notes: "local pending note" });
  for (const title of ["green", "purple", "gold"]) {
    await edit(b, await currentTask(b), { title });
    const reply = await b.pack("sync");
    const preview = await a.preview(reply);
    assert.deepEqual(preview.conflicts, []);
    await a.restore(reply, preview);
    a.restart();
    assert.equal((await currentTask(a)).title, title);
    assert.equal((await currentTask(a)).notes, "local pending note");
  }
  const result = await transfer(b, await a.pack("sync"));
  assert.deepEqual(result.conflicts, []);
  assert.equal((await currentTask(b)).title, "gold");
  assert.equal((await currentTask(b)).notes, "local pending note");
});

for (const reset of [false, true]) {
  test("the first delayed reply cannot recreate an idea removed before a " + (reset ? "full" : "delta") + " resend", async t => {
    const a = board(t), b = board(t, "dsh");
    const row = await a.cmd("idea.add", { text: "red" });
    await transfer(b, await a.pack("sync"));
    await a.cmd("idea.delete", { id: row.id, expectedUpdatedAt: row.updatedAt, expectedCreatedAt: row.createdAt });
    // A has no inbound history yet. Its second send is still in transit.
    await a.pack("sync", 200, { reset });
    a.restart();
    const reply = await b.pack("sync");
    const result = await transfer(a, reply);
    assert.equal(result.summary.added, 0);
    assert.equal(result.summary.skipped, 1);
    assert.deepEqual((await a.call("/export")).state.ideas, []);
    assert.equal((await b.call("/export")).state.ideas.length, 1);
  });

  test("a " + (reset ? "full" : "delta") + " receipt cannot resurrect a locally deleted idea", async t => {
    const a = board(t), b = board(t, "dsh");
    const ideas = async f => (await f.call("/export")).state.ideas;
    const ref = async f => {
      const [row] = await ideas(f);
      return { id: row.id, expectedCreatedAt: row.createdAt, expectedUpdatedAt: row.updatedAt };
    };
    await a.cmd("idea.add", { text: "red" });
    await transfer(b, await a.pack("sync"));
    await transfer(a, await b.pack("sync"));
    if (!reset) {
      await a.cmd("idea.update", { ...await ref(a), text: "blue" });
      await transfer(b, await a.pack("sync"));
    }
    await b.cmd("idea.delete", await ref(b));
    await transfer(a, await b.pack("sync", 200, { reset }));
    assert.equal((await ideas(a)).length, 1);
    await a.cmd("idea.update", { ...await ref(a), text: "green" });
    b.restart();
    const result = await transfer(b, await a.pack("sync"));
    assert.equal(result.summary.added, 0);
    assert.equal(result.summary.skipped, 1);
    assert.deepEqual(await ideas(b), []);
  });
}

test("restoring an older board invalidates both delta streams while retaining replay fences", async t => {
  const a = board(t), b = board(t, "dsh");
  await a.cmd("task.create", { title: "before" });
  await transfer(b, await a.pack("sync"));
  const original = await b.pack("sync");
  await transfer(a, original);
  const snapshot = await a.pack("full");
  await edit(b, await currentTask(b), { title: "after" });
  const newer = await b.pack("sync");
  await transfer(a, newer);
  assert.equal((await currentTask(a)).title, "after");
  await transfer(a, snapshot);
  a.restart();
  assert.equal((await currentTask(a)).title, "before");
  await a.preview(original, 409);
  await a.preview(newer, 409);
  await a.preview(await b.pack("sync"), 409);
  const next = await a.pack("sync");
  assert.equal((await b.preview(next)).delta, false);
  const restart = await b.pack("sync", 200, { reset: true });
  const preview = await a.preview(restart);
  assert.equal(preview.conflicts.length, 1);
  assert.equal(preview.conflicts[0].local, "before");
  assert.equal(preview.conflicts[0].incoming, "after");
});

test("sync across hosts merges disjoint fields, prompts on the precise conflict, and rejects replays after restart", async t => {
  const a = board(t), b = board(t, "dsh");
  const { version } = await seed(a);
  const first = await a.pack("sync");
  assert.equal(first.includes("a".repeat(64)), false);
  assert.equal((await transfer(b, first)).delta, false);
  b.restart();
  await b.preview(first, 409);
  await a.preview(first, 409);
  const [remote] = (await b.call("/export")).state.tasks;
  await edit(b, remote, { title: "Changed in DSH", notes: "Only on DSH" });
  await edit(a, version, { title: "Changed in MiniMax", dueDate: "2027-05-01" });
  const back = await b.pack("sync");
  a.restart();
  const ticket = await a.preview(back);
  assert.equal(ticket.conflicts.length, 1);
  const [difference] = ticket.conflicts;
  assert.equal(difference.kind, "task");
  assert.equal(difference.local, "Changed in MiniMax");
  assert.equal(difference.incoming, "Changed in DSH");
  const before = fs.readFileSync(a.disk), baseline = fs.readFileSync(ledger(a));
  await a.restore(back, ticket, 400);
  await a.restore(back, ticket, 400, { choices: { [difference.id]: "unsupported" } });
  assert.deepEqual(fs.readFileSync(a.disk), before);
  assert.deepEqual(fs.readFileSync(ledger(a)), baseline);
  await a.restore(back, ticket, 200, { choices: { [difference.id]: "incoming" } });
  a.restart();
  await a.preview(back, 409);
  const [merged] = (await a.call("/export")).state.tasks;
  assert.equal(merged.title, "Changed in DSH");
  assert.equal(merged.notes, "Only on DSH");
  assert.equal(merged.dueDate, "2027-05-01");
  assert.equal(merged.captureKey, "a".repeat(64));
  const next = await a.pack("sync");
  assert.equal(next.includes(raw), false);
  assert.deepEqual((await transfer(b, next)).conflicts, []);
  assert.equal((await b.call("/export")).state.tasks[0].dueDate, "2027-05-01");
  assert.equal(fs.readFileSync(ledger(b), "utf8").includes("Only on DSH"), false);
});

test("sync includes only changed records, enforces predecessor order and can restart a stream with a complete package", async t => {
  const a = board(t), b = board(t, "dsh"), c = board(t);
  await seed(a);
  const row = await a.cmd("task.create", { title: "Standalone task" });
  const initial = await a.pack("sync");
  await transfer(b, initial);
  a.restart();
  const revised = await edit(a, row, { notes: "Send this change" });
  const delta = await a.pack("sync");
  assert.ok(delta.includes("Send this change"));
  for (const omitted of [raw, "Check proof", "Check trim", "Print"]) assert.equal(delta.includes(omitted), false);
  await c.preview(delta, 409);
  const empty = await a.pack("sync");
  assert.equal(empty.includes("Standalone task"), false);
  await b.preview(empty, 409);
  const ticket = await b.preview(delta);
  assert.equal(ticket.delta, true);
  assert.equal(ticket.sequence, 2);
  assert.equal(ticket.files, 0);
  assert.equal(ticket.summary.updated, 1);
  await b.restore(delta, ticket);
  await transfer(b, empty);
  await edit(a, revised, { title: "New in the missing packet" });
  const missing = await a.pack("sync");
  await b.preview(await a.pack("sync"), 409);
  const repair = await a.pack("sync", 200, { reset: true });
  assert.ok(repair.includes(raw));
  assert.equal((await transfer(b, repair)).delta, false);
  assert.equal((await transfer(c, repair)).newFiles, 1);
  b.restart();
  assert.ok((await b.call("/export")).state.tasks.some(task => task.title === "New in the missing packet"));
  await b.preview(missing, 409);
  await b.preview(initial, 409);
});

test("a new delivery and a later file-only delta cross hosts, with atomic rollback of ledger, archive and board", async t => {
  const a = board(t), b = board(t, "dsh");
  const { version, copy } = await seed(a);
  await transfer(b, await a.pack("sync"));
  const id = task => ({ key, id: task.id, versionId: task.deliverySeries[0].versions.at(-1).id,
    expectedCreatedAt: task.createdAt, expectedUpdatedAt: task.updatedAt });
  const second = await a.cmd("task.delivery", { ...id(version), action: "register", note: "Updated proof" });
  const delivery = await a.pack("sync");
  assert.equal((await transfer(b, delivery)).newFiles, 0);
  const files = async () => (await b.file({ action: "inventory" })).files;
  const uploaded = await a.file({ ...id(second), action: "attach", name, base64: "QUJD" });
  const archiveId = uploaded.files.find(item => item.archiveId !== copy.archiveId).archiveId;
  const delta = await a.pack("sync"), ticket = await b.preview(delta);
  assert.equal(ticket.files, 1);
  assert.equal(ticket.newFiles, 1);
  assert.equal(ticket.summary.updated, 0);
  const old = fs.readFileSync(ledger(b)), before = fs.readFileSync(b.disk);
  const rename = fs.renameSync;
  try {
    fs.renameSync = (from, to) => {
      if (to === b.disk) throw new Error("synthetic failure after publishing sync ledger");
      return rename(from, to);
    };
    await b.restore(delta, ticket, 503);
  } finally { fs.renameSync = rename; }
  assert.deepEqual(fs.readFileSync(ledger(b)), old);
  assert.deepEqual(fs.readFileSync(b.disk), before);
  b.restart();
  assert.deepEqual((await files()).map(row => row.archiveId), [copy.archiveId]);
  await transfer(b, delta);
  b.restart();
  assert.equal((await files()).length, 2);
  assert.equal((await b.file({ action: "recover", archiveId })).base64, "QUJD");
  assert.equal((await b.call("/export")).state.tasks[0].deliverySeries[0].versions.length, 2);
  await b.preview(delta, 409);
});

test("full package restores archived bytes and refreshes only an exact memory source", async t => {
  const src = board(t), dst = board(t);
  const { copy } = await seed(src);
  await dst.cmd("task.create", { title: "Keep in rollback" });
  const pack = await src.pack("full");
  const ticket = await dst.preview(pack);
  assert.equal(ticket.newFiles, 1);
  assert.equal((await dst.file({ action: "inventory" })).files.length, 0);
  await dst.restore(pack, ticket);
  dst.restart();
  const state = (await dst.call("/export")).state;
  assert.equal(state.projects[0].memories[0].source.updatedAt, state.tasks[0].updatedAt);
  assert.equal(state.tasks[0].captureKey, "a".repeat(64));
  assert.equal((await dst.file({ action: "recover", archiveId: copy.archiveId })).base64, raw.toString("base64"));
  assert.equal((await dst.preview(pack)).newFiles, 0);
  assert.equal((await dst.call("/backup", { op: "backup.points" })).data.length, 1);
  await dst.restore(pack, ticket, 409);
});

test("cross-host import adds to the board, detaches sessions, retains bytes and skips replays", async t => {
  const src = board(t), dst = board(t, "dsh"), end = board(t);
  const { copy } = await seed(src);
  const existing = await dst.cmd("task.create", { title: "Local only" });
  await dst.preview(await src.pack("full"), 400);
  const pack = await src.pack("migrate");
  assert.equal(pack.includes("a".repeat(64)), false);
  const ticket = await dst.preview(pack);
  assert.equal(ticket.detached, 1);
  assert.equal(ticket.incoming, 2);
  await dst.restore(pack, ticket);
  dst.restart();
  const current = (await dst.call("/export")).state;
  assert.equal(current.tasks[0].id, existing.id);
  assert.equal(current.settings.autoScan, false);
  assert.equal(current.tasks[1].captureKey, undefined);
  const again = await dst.preview(pack);
  assert.equal(again.newFiles, 0);
  assert.equal((await dst.restore(pack, again)).unchanged, true);
  const back = await dst.pack("migrate");
  await end.restore(back, await end.preview(back));
  end.restart();
  const final = (await end.call("/export")).state;
  assert.equal(final.tasks.length, 2);
  assert.equal(final.projects[0].memories[0].source.taskId, final.tasks[1].id);
  assert.equal((await end.file({ action: "recover", archiveId: copy.archiveId })).base64, raw.toString("base64"));
});

// Before 0.12, manual DSH tasks also used the short IDs still used by
// automatically generated tasks. Neither those IDs nor native bindings travel.
async function legacyTransfer(t) {
  const host = board(t, "dsh"), peer = board(t);
  await host.cmd("task.create", { title: "Earlier task" });
  const backup = await host.call("/export");
  const id = "t_01ab23cd";
  Object.assign(backup.state.tasks[0], { id, primarySessionId: "synthetic-local",
    sessions: [{ id: "synthetic-local", title: "Private session" }] });
  await host.cmd("backup.restore", { backup, ...await host.cmd("backup.preview", { backup }) });
  const outbound = await host.pack("migrate");
  assert.equal(outbound.includes("synthetic-local"), false);
  await transfer(peer, outbound);
  assert.equal((await currentTask(peer)).id, taskId(id));
  return { host, peer, id };
}

test("migrating a legacy DSH task back preserves its identity, native link and incoming references", async t => {
  const { host, peer, id } = await legacyTransfer(t);
  const original = fs.readFileSync(host.disk);
  const same = await transfer(host, await peer.pack("migrate"));
  assert.equal(same.unchanged, true);
  assert.equal(same.duplicates, 1);
  assert.deepEqual(fs.readFileSync(host.disk), original);
  const next = await peer.cmd("task.create", { title: "Related" });
  await peer.cmd("task.relate", { id: next.id, type: "depends_on", taskId: taskId(id) });
  const returning = await peer.pack("migrate");
  assert.equal((await transfer(host, returning)).incoming, 2);
  host.restart();
  const [first, second] = (await host.call("/export")).state.tasks;
  assert.equal(first.id, id);
  assert.equal(first.primarySessionId, "synthetic-local");
  assert.equal(second.relations[0].taskId, id);
  assert.equal((await transfer(host, returning)).unchanged, true);
  await host.pack("sync");
});

test("portable aliases cannot duplicate changed or deleted DSH tasks", async t => {
  const { host, peer, id } = await legacyTransfer(t);
  const returning = await peer.pack("migrate");
  await edit(host, await currentTask(host), { notes: "Local change" });
  const before = fs.readFileSync(host.disk);
  await host.preview(returning, 409);
  assert.deepEqual(fs.readFileSync(host.disk), before);
  await host.cmd("task.delete", { id });
  const after = fs.readFileSync(host.disk);
  await host.preview(returning, 409);
  assert.deepEqual(fs.readFileSync(host.disk), after);
});

test("a legacy deletion log alone blocks a returning migration after restart", async t => {
  const { host, peer, id } = await legacyTransfer(t);
  await host.cmd("task.delete", { id });
  const backup = await host.call("/export");
  backup.state.recovery = [];
  await host.cmd("backup.restore", { backup, ...await host.cmd("backup.preview", { backup }) });
  host.restart();
  const { state } = await host.call("/export");
  assert.deepEqual(state.recovery, []);
  assert.equal(state.deletedLog[0].id, id);
  const before = fs.readFileSync(host.disk);
  await host.preview(await peer.pack("migrate"), 409);
  assert.deepEqual(fs.readFileSync(host.disk), before);
});

test("the deletion log does not block a matching live task after a user restore", async t => {
  const { host, id } = await legacyTransfer(t);
  await host.cmd("task.delete", { id });
  await host.cmd("task.restore", { id });
  host.restart();
  assert.equal((await host.call("/export")).state.deletedLog[0].id, id);
  const peer = board(t);
  await transfer(peer, await host.pack("migrate"));
  const before = fs.readFileSync(host.disk);
  const result = await transfer(host, await peer.pack("migrate"));
  assert.equal(result.unchanged, true);
  assert.equal(result.duplicates, 1);
  assert.deepEqual(fs.readFileSync(host.disk), before);
});

test("a file added on a returning migration binds to its original DSH version, not a detached name", async t => {
  const host = board(t, "dsh"), peer = board(t);
  await host.cmd("task.create", { title: "Proof" });
  const backup = await host.call("/export");
  const native = JSON.stringify(["host", ["private-owner", name]]);
  const version = { id: randomUUID(), at: new Date().toISOString(), note: "First", observed: "local-observation" };
  backup.state.tasks[0].deliverySeries = [{ key: native, name, versions: [version] }];
  await host.cmd("backup.restore", { backup, ...await host.cmd("backup.preview", { backup }) });
  const outbound = await host.pack("migrate");
  assert.ok(!outbound.includes("private-owner") && !outbound.includes("local-observation"));
  await transfer(peer, outbound);
  const ref = (task, key) => ({ id: task.id, key, versionId: version.id,
    expectedCreatedAt: task.createdAt, expectedUpdatedAt: task.updatedAt });
  const copy = (await peer.file({ ...ref(await currentTask(peer), key), action: "attach", name,
    base64: raw.toString("base64") })).files[0];
  const returning = await peer.pack("migrate");
  assert.equal((await transfer(host, returning)).newFiles, 1);
  host.restart();
  const file = await host.file({ ...ref(await currentTask(host), native), action: "read", archiveId: copy.archiveId });
  assert.equal(file.base64, raw.toString("base64"));
  assert.equal((await transfer(host, returning)).unchanged, true);
});

test("returning MiniMax content does not detach existing capture fingerprints or multiply stored copies", async t => {
  const original = board(t), peer = board(t, "dsh");
  await seed(original);
  await transfer(peer, await original.pack("migrate"));
  const preview = await transfer(original, await peer.pack("migrate"));
  assert.equal(preview.unchanged, true);
  assert.equal(preview.newFiles, 0);
  assert.equal((await currentTask(original)).captureKey, "a".repeat(64));
});

test("modified files, archive-only changes, conflicts and corrupt uploads cannot overwrite data", async t => {
  const f = board(t);
  const { copy, upload } = await seed(f);
  const pack = await f.pack("full"), ticket = await f.preview(pack);
  const corrupt = Buffer.from(pack);
  corrupt[corrupt.length - 33] ^= 2;
  await f.preview(corrupt, 400);
  createHash("sha256").update(corrupt.subarray(0, -32)).digest().copy(corrupt, corrupt.length - 32);
  await f.preview(corrupt, 400);
  await f.preview(pack.subarray(0, -20), 400);
  const before = fs.readFileSync(f.disk);
  await f.file({ action: "discard", archiveId: copy.archiveId });
  await f.restore(pack, ticket, 409);
  await f.file({ ...upload, base64: "QUJD" });
  await f.preview(pack, 409);
  assert.deepEqual(fs.readFileSync(f.disk), before);
});

test("failed state publication compensates only files added in this restore", async t => {
  const src = board(t), dst = board(t);
  await seed(src);
  const { copy } = await seed(dst);
  const pack = await src.pack("full");
  const ticket = await dst.preview(pack), before = fs.readFileSync(dst.disk);
  const rename = fs.renameSync;
  try {
    fs.renameSync = (from, to) => {
      if (to === dst.disk) throw new Error("synthetic write failure");
      return rename(from, to);
    };
    await dst.restore(pack, ticket, 503);
  } finally { fs.renameSync = rename; }
  assert.deepEqual(fs.readFileSync(dst.disk), before);
  // The service deliberately blocks the archive after a failed state save.
  dst.restart();
  assert.deepEqual((await dst.file({ action: "inventory" })).files.map(f => f.archiveId), [copy.archiveId]);
});

test("exhausting the temporary volume during an encrypted import is not a password error", async t => {
  const host = board(t);
  await seed(host);
  const controls = { password: randomUUID() };
  const pack = await host.pack("full", 200, controls);
  const write = t.mock.method(fs, "writeSync", () => {
    throw Object.assign(new Error("storage full"), { code: "ENOSPC" });
  });
  await host.preview(pack, 503, controls);
  assert.ok(write.mock.callCount() > 0);
  write.mock.restore();
  await host.preview(pack, 400, { password: randomUUID() });
  assert.equal((await host.preview(pack, 200, controls)).newFiles, 0);
});

test("encrypted large restore appends to an existing archive and preserves its old bytes on failure", async t => {
  const src = board(t), dst = board(t);
  const { upload, copy } = await seed(src);
  const { name, base64, ...identity } = upload;
  await src.file({ ...identity, action: "remove", archiveId: copy.archiveId });
  const data = Buffer.alloc(3 * 1024 ** 2, 18);
  const added = (await src.file({ ...upload, base64: data.toString("base64") })).files[0];
  const { copy: original } = await seed(dst);
  const db = join(dirname(dst.disk), "delivery-files.sqlite");
  const inode = fs.statSync(db).ino;
  const controls = { password: randomUUID() };
  const pack = await src.pack("full", 200, controls);
  await dst.preview(pack, 400, { password: randomUUID() });
  const ticket = await dst.preview(pack, 200, controls), before = fs.readFileSync(dst.disk);
  const rename = fs.renameSync;
  const failure = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === dst.disk) throw new Error("synthetic write failure");
    return rename(from, to);
  });
  await dst.restore(pack, ticket, 503, controls);
  failure.mock.restore();
  assert.deepEqual(fs.readFileSync(dst.disk), before);
  dst.restart();
  assert.deepEqual((await dst.file({ action: "inventory" })).files.map(f => f.archiveId), [original.archiveId]);
  await dst.restore(pack, await dst.preview(pack, 200, controls), 200, controls);
  assert.equal(fs.statSync(db).ino, inode);
  const recover = async row => Buffer.from((await dst.file({ action: "recover", archiveId: row.archiveId })).base64, "base64");
  assert.ok((await recover(original)).equals(raw));
  assert.ok((await recover(added)).equals(data));
});

test("orphan attachments travel only in a full package and remain recoverable", async t => {
  const f = board(t), dst = board(t);
  const { copy, version } = await seed(f);
  await f.cmd("task.delete", { id: version.id, expectedUpdatedAt: version.updatedAt });
  const portable = await dst.preview(await f.pack("migrate"));
  assert.equal(portable.skipped, 1);
  assert.equal(portable.files, 0);
  const full = await f.pack("full");
  await dst.restore(full, await dst.preview(full));
  const inventory = await dst.file({ action: "inventory" });
  assert.equal(inventory.files[0].owner, null);
  assert.equal(inventory.files[0].archiveId, copy.archiveId);
  assert.equal((await dst.call("/export")).state.recovery.length, 1);
});

test("backup preflight is pinned to the exact package and the consented board revision", async t => {
  const a = board(t), b = board(t);
  await seed(a);
  const pack = await a.pack("migrate"), ticket = await b.preview(pack);
  await b.restore(await a.pack("full"), ticket, 409);
  await b.cmd("task.create", { title: "Changed" });
  await b.restore(pack, ticket, 409);
  assert.equal((await b.file({ action: "inventory" })).files.length, 0);
  const saved = await b.preview(pack);
  await b.restore(pack, saved);
  const [project] = (await b.call("/export")).state.projects;
  await b.cmd("project.update", { id: project.id, patch: { name: "Renamed here" } });
  await b.preview(pack, 409);
  assert.equal((await b.call("/export")).state.projects[0].name, "Renamed here");
});
