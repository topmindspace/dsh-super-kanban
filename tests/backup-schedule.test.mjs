import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { join, dirname } from "node:path";
import { randomBytes } from "node:crypto";
import { board, seed } from "./helpers/package-fixture.mjs";
import { createStore } from "../server/store.mjs";
import { createBackupSchedule, hasBackupSchedule } from "../server/backup-schedule.mjs";

test("password protects the entire transfer and fails closed before a single write", async t => {
  const src = board(t), dst = board(t, "dsh");
  await seed(src);
  const password = "备份 " + randomBytes(18).toString("base64");
  await src.pack("full", 400, { password: "short" });
  const pack = await src.pack("sync", 200, { password });
  assert.equal(pack.subarray(0, 8).toString(), "SKLOCK1\n");
  for (const text of [password, "Check proof", "proof.bin", "SKPACK1"]) assert.ok(!pack.includes(text));
  const ticket = await dst.preview(pack, 200, { password });
  assert.equal(ticket.newFiles, 1);
  assert.equal(ticket.encrypted, true);
  assert.ok(!JSON.stringify(ticket).includes(password));
  const original = fs.readFileSync(dst.disk);
  await dst.preview(pack, 400);
  await dst.restore(pack, ticket, 400, { password: password + "!" });
  const damaged = Buffer.from(pack);
  damaged[damaged.length - 28] ^= 1;
  await dst.restore(damaged, ticket, 400, { password });
  assert.deepEqual(fs.readFileSync(dst.disk), original);
  assert.equal((await dst.file({ action: "inventory" })).files.length, 0);
  await dst.restore(pack, ticket, 200, { password });
  assert.equal((await dst.file({ action: "inventory" })).files.length, 1);
});

test("encrypted local clock deduplicates, retries failures, catches up once, rotates and restores on a fresh host", async t => {
  const src = board(t), dst = board(t);
  await seed(src);
  const dir = dirname(src.disk), dataDir = dirname(dir);
  const store = createStore({ dataDir });
  const { state } = store.load();
  let instant = new Date(2026, 0, 1, 18, 59), fail = false;
  const start = () => {
    const clock = createBackupSchedule({ store, standalone: true, current: () => {
      if (fail) throw new Error("busy");
      return state;
    } }, () => instant.getTime());
    t.after(() => clock.stop());
    return clock;
  };
  const clock = start();
  assert.equal(hasBackupSchedule(dataDir), false);
  assert.deepEqual(clock.read().history, []);
  const password = randomBytes(24).toString("base64");
  const command = { op: "set", enabled: true, time: "19:00", expectedRevision: "initial" };
  await assert.rejects(clock.command(command));
  const status = await clock.command({ ...command, password });
  assert.equal(status.history.length, 0);
  assert.deepEqual(status.clock, { zone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
    dueNow: false, nextAt: new Date(2026, 0, 1, 19).getTime() });
  assert.equal(hasBackupSchedule(dataDir), true);
  assert.equal(JSON.stringify(status).includes("writer"), false);
  assert.equal(fs.readFileSync(join(dir, "backup-schedule.json"), "utf8").includes(password), false);
  await assert.rejects(clock.command(command), { code: "revision-conflict" });
  const second = start();
  instant.setMinutes(60);
  await Promise.all([clock.start(), second.start()]);
  assert.equal(clock.read().history.length, 1);
  clock.stop();
  instant.setDate(9);
  await second.start();
  assert.deepEqual(second.read().history.map(r => r.day), ["2026-01-09", "2026-01-01"]);
  for (let i = 10; i <= 15; i++) { instant.setDate(i); await second.start(); }
  const recent = second.read().history;
  assert.equal(recent.length, 7);
  fail = true;
  instant.setDate(16);
  await second.start();
  assert.equal(second.read().delayed, true);
  assert.deepEqual(second.read().history, recent);
  fail = false;
  await second.start();
  const latest = second.read().history[0];
  assert.equal(latest.day, "2026-01-16");
  const bytes = fs.readFileSync(join(dir, "scheduled", latest.day + ".skpack"));
  assert.equal(bytes.length, latest.bytes);
  const ticket = await dst.preview(bytes, 200, { password });
  await dst.restore(bytes, ticket, 200, { password });
  assert.equal((await dst.file({ action: "inventory" })).files.length, 1);
  assert.equal(hasBackupSchedule(dirname(dirname(dst.disk))), false);
  await second.command({ ...command, expectedRevision: status.revision, enabled: false });
  assert.equal(hasBackupSchedule(dataDir), false);
  assert.equal(second.read().history.length, 7);
  await assert.rejects(second.download("../state", {}));
});

test("scheduled file store rejects linked directories", async t => {
  const src = board(t);
  await seed(src);
  const dir = dirname(src.disk), store = createStore({ dataDir: dirname(dir) });
  const clock = createBackupSchedule({ store });
  fs.symlinkSync(dir, join(dir, "scheduled"), "dir");
  assert.throws(() => clock.read(), { code: "storage-unavailable" });
  clock.stop();
});

for (const host of ["dsh", "minimax"]) test(host + " runs a due backup without starting the app or changing the board", async t => {
  const { runDueBackup } = await import("../server/backup-once.mjs");
  const src = board(t, host);
  await seed(src, host === "minimax");
  const dir = dirname(src.disk);
  const store = createStore({ dataDir: dirname(dir) });
  const { state } = store.load();
  const original = fs.readFileSync(src.disk);
  assert.equal(await runDueBackup(dir), "disabled");
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const clock = createBackupSchedule({ store, standalone: host === "minimax", current: () => state }, () => yesterday.getTime());
  const password = randomBytes(18).toString("base64");
  try {
    await clock.command({ op: "set", enabled: true, time: "00:00", expectedRevision: "initial", password });
  } finally { clock.stop(); }
  // A live host may publish after the scheduler pins its initial storage
  // stamp and before it gets its first board lease. Retry from the new file.
  let replaced = false;
  const stat = fs.lstatSync;
  const rename = t.mock.method(fs, "lstatSync", (path, options) => {
    const value = stat(path, options);
    if (!replaced && path === src.disk && options?.bigint) {
      replaced = true;
      fs.writeFileSync(src.disk + ".next", original);
      fs.renameSync(src.disk + ".next", src.disk);
    }
    return value;
  });
  assert.equal(await runDueBackup(dir), "generated");
  rename.mock.restore();
  assert.ok(replaced);
  src.restart();
  assert.equal(await runDueBackup(dir), "current");
  const files = fs.readdirSync(join(dir, "scheduled")).sort();
  assert.equal(files.length, 2);
  const bytes = fs.readFileSync(join(dir, "scheduled", files[1]));
  const ticket = await src.preview(bytes, 200, { password });
  assert.equal(ticket.files, 1);
  assert.equal(ticket.source, host);
  assert.deepEqual(fs.readFileSync(src.disk), original);
  await assert.rejects(runDueBackup("."));
});
