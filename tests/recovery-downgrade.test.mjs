import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { board } from "./helpers/package-fixture.mjs";
import { createEmptyState, createStore, STORE_VERSION } from "../server/store.mjs";

const raw = f => JSON.parse(fs.readFileSync(f.disk));
const storage = async f => (await f.call("/state")).storage;
const witness = f => join(dirname(f.disk), ".board-recovery");
const config = f => join(dirname(f.disk), "paired-sync.json");
const ledger = f => join(dirname(f.disk), "paired-ledger.json");
const paired = async (f, op = "read", payload) => (await f.call("/paired-sync", { op, ...payload })).data;
const accept = (f, view) => f.rawRequest("/command", { op: "backup.acceptRecovery", payload: {
  confirmed: true, expectedSavedAt: view.savedAt, recoveryToken: view.recoveryToken,
} });

async function seed(f) {
  const { id } = await f.cmd("task.create", { title: "Synthetic draft" });
  await f.cmd("task.addSubtask", { id, text: "Review proof" });
  return f.pack("full");
}

function damage(f) {
  const broken = raw(f);
  broken.tasks[0].subtasks = {};
  const bytes = Buffer.from(JSON.stringify(broken));
  fs.writeFileSync(f.disk, bytes);
  f.restart();
  return bytes;
}

function checkOriginal(f, bytes) {
  const dir = join(dirname(f.disk), "backups");
  assert.ok(fs.readdirSync(dir).some(name => fs.readFileSync(join(dir, name)).equals(bytes)));
}

function oldWrite(f) {
  // A down-level copyFields + unrelated edit drops newer root metadata.
  // Simulate this even if the supported old reader stops at the version gate.
  const saved = raw(f);
  const old = createEmptyState();
  for (const key of Object.keys(old)) if (key in saved) old[key] = saved[key];
  old.version = STORE_VERSION;
  if (!Array.isArray(old.tasks[0].subtasks)) old.tasks[0].subtasks = [];
  old.tasks[0].notes = "Changed elsewhere";
  fs.writeFileSync(f.disk, JSON.stringify(old));
  f.restart();
}

for (const host of ["dsh", "minimax"]) {
  test(host + " an interrupted rescue survives loss of the root fields", async t => {
    const f = board(t, host);
    await seed(f);
    const bytes = damage(f);
    oldWrite(f);
    assert.equal((await storage(f)).recoveryRequired, "partial");
    for (const mode of ["migrate", "sync"]) await f.pack(mode, 409);
    checkOriginal(f, bytes);
  });

  test(host + " keeps a salvage draft in recovery across a down-level rewrite and a failed release", async t => {
    const f = board(t, host);
    await seed(f);
    assert.equal(raw(f).version, STORE_VERSION);
    assert.equal(fs.existsSync(witness(f)), false);
    const original = damage(f);
    assert.deepEqual(fs.readFileSync(f.disk), original);
    checkOriginal(f, original);
    await f.cmd("task.create", { title: "Rescue note" });
    assert.equal((await storage(f)).recoveryRequired, "partial");
    assert.equal(raw(f).version, 3);
    assert.equal((await f.call("/export")).state.version, STORE_VERSION);
    assert.equal((await f.preview(await f.pack("full"))).recoveryRequired, "partial");
    f.restart();
    assert.equal((await storage(f)).writable, true);
    oldWrite(f);
    const view = await storage(f);
    assert.equal(view.recoveryRequired, "partial");
    assert.equal((await f.call("/state")).tasks[0].notes, "Changed elsewhere");
    for (const mode of ["sync", "migrate"]) await f.pack(mode, 409);
    const before = fs.readFileSync(f.disk), rename = fs.renameSync;
    const fail = t.mock.method(fs, "renameSync", (from, to) => {
      if (to === f.disk) throw new Error("failed publication");
      return rename(from, to);
    });
    assert.equal((await accept(f, view)).status, 503);
    fail.mock.restore();
    assert.deepEqual(fs.readFileSync(f.disk), before);
    f.restart();
    assert.equal((await storage(f)).recoveryRequired, "partial");
    assert.equal((await accept(f, view)).status, 409);
    assert.equal((await accept(f, await storage(f))).status, 200);
    f.restart();
    assert.equal((await storage(f)).recoveryRequired, undefined);
    assert.equal(raw(f).version, STORE_VERSION);
    assert.equal(fs.existsSync(witness(f)), false);
    await f.pack("sync");
    checkOriginal(f, original);
  });

  test(host + " a reviewed healthy restore releases the witness only with the new board", async t => {
    const f = board(t, host);
    const healthy = await seed(f);
    const original = damage(f);
    assert.equal(fs.existsSync(witness(f)), true);
    const ticket = await f.preview(healthy);
    const rename = fs.renameSync;
    const fail = t.mock.method(fs, "renameSync", (from, to) => {
      if (to === f.disk) throw new Error("interrupted restore");
      return rename(from, to);
    });
    await f.restore(healthy, ticket, 503);
    fail.mock.restore();
    assert.deepEqual(fs.readFileSync(f.disk), original);
    f.restart();
    assert.equal((await storage(f)).recoveryRequired, "partial");
    await f.restore(healthy, await f.preview(healthy));
    f.restart();
    assert.equal((await storage(f)).recoveryRequired, undefined);
    assert.equal(raw(f).tasks[0].subtasks[0].text, "Review proof");
    assert.equal(fs.existsSync(witness(f)), false);
    checkOriginal(f, original);
  });

  test(host + " parks a live pairing even before the first rescue edit and permits unlink", async t => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const home = fs.mkdtempSync(join(tmpdir(), "sk-downgrade-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const mini = board(t, "minimax", home), dsh = board(t, "dsh", home);
    const [f, peer] = host === "minimax" ? [mini, dsh] : [dsh, mini];
    await seed(f);
    await paired(mini, "setExchange", { enabled: true });
    const { code } = await paired(f, "invite", { consent: true });
    await paired(peer, "join", { consent: true, code });
    t.mock.timers.tick(60_000);
    const before = fs.readFileSync(ledger(f));
    if (f === mini) await paired(f, "setExchange", { enabled: false });
    const original = damage(f);
    assert.deepEqual(fs.readFileSync(f.disk), original);
    assert.equal(fs.existsSync(config(f)), false, "legacy paired tick cannot resolve a local secret");
    if (f === mini) await paired(f, "setExchange", { enabled: true });
    assert.equal((await paired(f)).issue, "recovery");
    t.mock.timers.tick(20_000);
    assert.deepEqual(fs.readFileSync(ledger(f)), before);
    assert.equal(raw(peer).tasks[0].subtasks[0].text, "Review proof");
    await f.cmd("task.create", { title: "Rescue note" });
    assert.equal((await accept(f, await storage(f))).status, 200);
    f.restart();
    t.mock.timers.tick(20_000);
    assert.deepEqual(fs.readFileSync(ledger(f)), before);
    assert.equal(fs.existsSync(config(f)), false);
    assert.equal((await paired(f)).issue, "reset");
    assert.equal((await paired(f, "unlink", { revision: (await paired(f)).revision })).state, "off");
    assert.equal((await paired(peer)).state, "closed");
  });
}

test("an interrupted rescue import leaves the preceding healthy board usable", async t => {
  const source = board(t, "minimax"), destination = board(t, "minimax");
  await seed(source);
  damage(source);
  await seed(destination);
  const healthy = fs.readFileSync(destination.disk);
  const rescue = await source.pack("full"), ticket = await destination.preview(rescue);
  const rename = fs.renameSync, unlink = fs.unlinkSync;
  const failed = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === destination.disk) throw new Error("interrupted");
    return rename(from, to);
  });
  const held = t.mock.method(fs, "unlinkSync", file => {
    if (file === witness(destination)) throw new Error("cleanup interrupted");
    return unlink(file);
  });
  await destination.restore(rescue, ticket, 503);
  failed.mock.restore();
  held.mock.restore();
  destination.restart();
  assert.deepEqual(fs.readFileSync(destination.disk), healthy);
  assert.equal((await storage(destination)).recoveryRequired, undefined);
  assert.equal(fs.existsSync(witness(destination)), false);
});

test("an interrupted cleanup recognizes only the committed release revision", async t => {
  const f = board(t, "dsh");
  await seed(f);
  damage(f);
  await f.cmd("task.create", { title: "Kept locally" });
  const unlink = fs.unlinkSync;
  const hold = t.mock.method(fs, "unlinkSync", file => {
    if (file === witness(f)) throw new Error("simulated interruption");
    return unlink(file);
  });
  assert.equal((await accept(f, await storage(f))).status, 200);
  hold.mock.restore();
  assert.equal(fs.existsSync(witness(f)), true);
  f.restart();
  assert.equal((await storage(f)).recoveryRequired, undefined);
  assert.equal(fs.existsSync(witness(f)), false);
  await f.pack("sync");
});

test("a failed witness write cannot overwrite the original or authorize a transfer", async t => {
  const f = board(t, "minimax");
  await seed(f);
  const rename = fs.renameSync;
  const fail = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === witness(f)) throw new Error("marker publication failed");
    return rename(from, to);
  });
  const original = damage(f);
  assert.equal((await storage(f)).writable, false);
  assert.equal((await f.rawRequest("/command", { op: "task.create", payload: { title: "Blocked" } })).status, 503);
  assert.deepEqual(fs.readFileSync(f.disk), original);
  fail.mock.restore();
  f.restart();
  assert.equal((await storage(f)).recoveryRequired, "partial");
  await f.pack("sync", 409);
  checkOriginal(f, original);
});

test("a malformed local pairing can be forgotten after damage without opening an exchange", async t => {
  const f = board(t, "dsh");
  await seed(f);
  fs.writeFileSync(config(f), "{broken");
  const original = damage(f);
  assert.equal(fs.existsSync(config(f)), false);
  const broken = await paired(f);
  assert.equal(broken.state, "error");
  assert.equal((await f.rawRequest("/paired-sync", { op: "forget", revision: "stale" })).status, 409);
  assert.equal((await paired(f, "forget", { revision: broken.revision })).state, "off");
  assert.equal((await storage(f)).recoveryRequired, "partial");
  assert.deepEqual(fs.readFileSync(f.disk), original);
});

test("an unrelated future format remains read-only, even if it has a recovery reason", t => {
  const dshHome = fs.mkdtempSync(join(tmpdir(), "sk-future-"));
  t.after(() => fs.rmSync(dshHome, { recursive: true, force: true }));
  const store = createStore({ dshHome });
  store.ensureDirs();
  const bytes = Buffer.from(JSON.stringify({ ...createEmptyState(), version: 3, recoveryRequired: "partial" }));
  fs.writeFileSync(store.stateFile, bytes);
  assert.equal(store.load().stateWriteBlocked, true);
  assert.deepEqual(fs.readFileSync(store.stateFile), bytes);
});
