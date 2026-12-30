import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { board } from "./helpers/package-fixture.mjs";

const ledger = f => join(dirname(f.disk), "sync-ledger.json");
const status = async f => (await f.call("/state")).storage;

test("an unchanged first receive persists its empty board before acknowledging the packet", async t => {
  const sender = board(t, "dsh"), receiver = board(t);
  const first = await sender.pack("sync");
  const ticket = await receiver.preview(first);
  assert.equal(fs.existsSync(receiver.disk), false);
  assert.equal(fs.existsSync(ledger(receiver)), false);
  assert.equal((await receiver.restore(first, ticket)).unchanged, true);
  assert.equal(fs.existsSync(ledger(receiver)), true);
  receiver.restart();
  const saved = await status(receiver);
  assert.equal(saved.recoveryRequired, undefined);
  assert.equal(saved.savedAt, ticket.expectedSavedAt);
  assert.deepEqual((await receiver.call("/backup", { op: "backup.points" })).data, []);
  await receiver.preview(first, 409);
  await receiver.pack("sync");
  await sender.cmd("task.create", { title: "Follow-up" });
  const next = await sender.pack("sync");
  const delta = await receiver.preview(next);
  assert.equal(delta.delta, true);
  await receiver.restore(next, delta);
  receiver.restart();
  assert.equal((await receiver.call("/state")).tasks[0].title, "Follow-up");
  fs.unlinkSync(receiver.disk);
  receiver.restart();
  assert.equal((await status(receiver)).recoveryRequired, "corrupt");
  await receiver.pack("sync", 409);
});

for (const mode of ["sync", "full", "migrate"]) {
  test("a failed first " + mode + " publication cannot strand a cursor or empty restore point", async t => {
    const sender = board(t), receiver = board(t);
    if (mode !== "sync") await sender.cmd("task.create", { title: "Incoming task" });
    const packet = await sender.pack(mode);
    const ticket = await receiver.preview(packet);
    const rename = fs.renameSync;
    const fail = t.mock.method(fs, "renameSync", (from, to) => {
      if (to === receiver.disk) throw Object.assign(new Error("publication failed"), { code: "storage-unavailable" });
      return rename(from, to);
    });
    await receiver.restore(packet, ticket, 503);
    fail.mock.restore();
    assert.equal(fs.existsSync(ledger(receiver)), false);
    receiver.restart();
    assert.equal((await status(receiver)).recoveryRequired, undefined);
    assert.deepEqual((await receiver.call("/backup", { op: "backup.points" })).data, []);
    await receiver.restore(packet, await receiver.preview(packet));
    receiver.restart();
    assert.equal((await status(receiver)).recoveryRequired, undefined);
    assert.equal((await receiver.call("/state")).tasks.length, mode === "sync" ? 0 : 1);
  });
}

test("a failed replacement after initialization leaves a usable empty board and preimage", async t => {
  const sender = board(t), receiver = board(t);
  await sender.cmd("task.create", { title: "Incoming task" });
  const packet = await sender.pack("full"), ticket = await receiver.preview(packet);
  const rename = fs.renameSync;
  let writes = 0;
  const fail = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === receiver.disk && ++writes === 2) throw new Error("interrupted after preimage");
    return rename(from, to);
  });
  await receiver.restore(packet, ticket, 503);
  fail.mock.restore();
  receiver.restart();
  assert.equal((await status(receiver)).savedAt, ticket.expectedSavedAt);
  assert.equal((await status(receiver)).recoveryRequired, undefined);
  assert.deepEqual((await receiver.call("/state")).tasks, []);
  assert.equal((await receiver.call("/backup", { op: "backup.points" })).data.length, 1);
  await receiver.restore(packet, await receiver.preview(packet));
  assert.equal((await receiver.call("/state")).tasks[0].title, "Incoming task");
});

test("an empty paired baseline survives both restarts and accepts the next automatic packet", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const home = fs.mkdtempSync(join(tmpdir(), "sk-empty-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const sender = board(t, "dsh", home), receiver = board(t, "minimax", home);
  const pair = async (f, op, input) => (await f.call("/paired-sync", { op, ...input })).data;
  await pair(receiver, "setExchange", { enabled: true });
  const { code } = await pair(sender, "invite", { consent: true });
  await pair(receiver, "join", { consent: true, code });
  t.mock.timers.tick(30_000);
  for (const f of [receiver, sender]) {
    f.restart();
    assert.equal((await status(f)).recoveryRequired, undefined);
    assert.equal((await pair(f, "read")).state, "active");
  }
  await sender.cmd("task.create", { title: "First after restart" });
  t.mock.timers.tick(60_000);
  assert.deepEqual((await receiver.call("/state")).tasks.map(row => row.title), ["First after restart"]);
});
