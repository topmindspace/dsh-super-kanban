import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture, request } from "./helpers/card-write-fixture.mjs";
import { board } from "./helpers/package-fixture.mjs";

const privateWait = { who: "Fixture Studio", what: "Private proof", followUpDate: "2030-02-28" };
async function setup(t, mini) {
  const f = cardFixture({ createEmptyState, createStore, createKanbanService }, 0);
  t.after(f.dispose);
  const dataDir = path.join(f.home, "local");
  let service;
  if (mini) t.after(() => service.stop());
  const restart = () => {
    if (!mini) return f.restart();
    service?.stop();
    service = createKanbanService({ runtime: { kind: "standalone", dataDir } });
  };
  if (mini) restart();
  const command = (op, payload) => mini ? request(service, "/command", { op, payload }) : f.command(op, payload);
  const get = route => mini ? request(service, route) : f.get(route);
  const board = async () => (await get("/state")).data;
  const task = (await command("task.create", { title: "Fold leaflets" })).data.data;
  const reminder = await command("task.update", { id: task.id, expectedCreatedAt: task.createdAt, expectedUpdatedAt: task.updatedAt,
    patch: { followUpDate: privateWait.followUpDate, notes: "Original" } });
  assert.equal(reminder.status, 200);
  const before = await board();
  const [card] = before.tasks;
  const payload = { boardId: before.storage.boardId, id: card.id, expectedUpdatedAt: card.updatedAt,
    expectedCreatedAt: card.createdAt, expectedRevision: null, wait: privateWait };
  const dir = mini ? path.join(dataDir, "super-kanban") : path.dirname(f.stateFile);
  return { ...f, dir, command, board, get, restart, before, card, payload, write: patch => command("handoff.wait", { ...payload, ...patch }) };
}

for (const mini of [false, true]) {
  const host = mini ? "MiniMax" : "DSH";
  test(host + " keeps private handoffs out of the task, regular follow-up, export and old backup format", async t => {
    const f = await setup(t, mini);
    const disk = () => fs.readFileSync(path.join(f.dir, "state.json"), "utf8");
    const original = disk();
    const saved = await f.write();
    assert.equal(saved.status, 200);
    const first = saved.data.data;
    assert.equal(first.who, privateWait.who);
    assert.ok(first.revision);
    assert.equal(disk(), original);
    assert.deepEqual((await f.board()).tasks, f.before.tasks);
    const exported = await f.get("/export");
    assert.equal(exported.status, 200);
    assert.doesNotMatch(JSON.stringify(exported.data), /Fixture Studio|Private proof|handoffWaits/);
    f.restart();
    const fresh = await f.board();
    assert.equal(fresh.capabilities.handoffWait, true);
    assert.deepEqual(fresh.handoffWaits, [first]);
    assert.equal((await f.write()).status, 409, "a stale empty editor cannot replace an active handoff");
    const changed = await f.write({ expectedRevision: first.revision, wait: { ...privateWait, followUpDate: "2030-03-01" } });
    assert.equal(changed.status, 200);
    const second = changed.data.data;
    assert.notEqual(second.revision, first.revision);
    assert.equal((await f.write({ expectedRevision: first.revision, wait: null })).status, 409);
    await f.command("task.update", { id: f.card.id, patch: { notes: "Checked the reply" } });
    assert.deepEqual((await f.board()).handoffWaits, [second]);
    assert.equal((await f.write({ expectedRevision: second.revision, wait: null })).status, 409);
    const [latest] = (await f.board()).tasks;
    assert.equal((await f.write({ expectedRevision: second.revision, expectedUpdatedAt: latest.updatedAt, wait: null })).status, 200);
    const ended = await f.board();
    assert.deepEqual(ended.handoffWaits, []);
    assert.equal(ended.tasks[0].followUpDate, privateWait.followUpDate);
    assert.equal(ended.tasks[0].notes, "Checked the reply");
    const revision = ended.handoffWaitRevisions[f.card.id];
    assert.ok(revision);
    assert.equal((await f.write({ expectedUpdatedAt: latest.updatedAt })).status, 409, "an empty stale editor cannot resurrect a wait");
    assert.equal((await f.write({ expectedUpdatedAt: latest.updatedAt, expectedRevision: revision })).status, 200);
  });

  test(host + " rejects malformed, stale and foreign handoffs without replacing a damaged private file", async t => {
    const f = await setup(t, mini);
    for (const patch of [{ expectedCreatedAt: "" }, { expectedUpdatedAt: undefined }, { boardId: "foreign" },
      { expectedRevision: undefined }, { expectedCreatedAt: "changed" }, { wait: { ...privateWait, followUpDate: "2027-02-29" } },
      { wait: { ...privateWait, who: "a".repeat(81) } }, { wait: { ...privateWait, what: "a".repeat(281) } },
      { wait: { ...privateWait, notes: "not an allowed target" } }, { wait: { who: " ", what: "", followUpDate: "" } }]) {
      assert.ok([400,409].includes((await f.write(patch)).status));
    }
    assert.deepEqual((await f.board()).handoffWaits, []);
    const file = path.join(f.dir, "handoff-waits.json");
    fs.writeFileSync(file, "{broken");
    const board = await f.board();
    assert.equal(board.handoffWaitUnavailable, true);
    assert.equal(board.storage.writable, true);
    assert.equal((await f.write()).status, 503);
    assert.equal(fs.readFileSync(file, "utf8"), "{broken");
  });
}

test("a merged or deleted card keeps its wait private until the same identity returns", async t => {
  const f = cardFixture({ createEmptyState, createStore, createKanbanService }, 2);
  t.after(f.dispose);
  const { tasks: [target, source], storage } = (await f.board()).data;
  const payload = { boardId: storage.boardId, id: source.id, expectedCreatedAt: source.createdAt,
    expectedUpdatedAt: source.updatedAt, expectedRevision: null, wait: privateWait };
  assert.equal((await f.command("handoff.wait", payload)).status, 200);
  assert.equal((await f.command("task.merge", { id: target.id, sourceId: source.id })).status, 200);
  assert.deepEqual((await f.board()).data.handoffWaits, []);
  assert.doesNotMatch(JSON.stringify(f.disk()), /Private proof/);
  assert.equal((await f.command("task.restore", { id: source.id })).status, 200);
  assert.equal((await f.board()).data.handoffWaits[0].id, source.id);
  const state = f.disk();
  state.tasks.find(row => row.id === source.id).createdAt = "2026-05-09T00:00:00.000Z";
  fs.writeFileSync(f.stateFile, JSON.stringify(state));
  f.restart();
  assert.deepEqual((await f.board()).data.handoffWaits, []);
});

for (const host of ["dsh", "minimax"]) test(host + " keeps the local wait separate from real full and incremental packages", async t => {
  const source = board(t, host), other = board(t, host === "dsh" ? "minimax" : "dsh");
  const task = await source.cmd("task.create", { title: "Prepare a sample" });
  const { storage } = await source.call("/state");
  const wait = await source.cmd("handoff.wait", { boardId: storage.boardId, id: task.id, expectedCreatedAt: task.createdAt,
    expectedUpdatedAt: task.updatedAt, expectedRevision: null, wait: privateWait });
  const full = await source.pack("full");
  const sync = await source.pack("sync");
  for (const packet of [full, sync]) {
    assert.ok(!packet.includes(privateWait.who) && !packet.includes(privateWait.what));
  }
  await other.restore(sync, await other.preview(sync));
  const received = await other.call("/state");
  assert.equal(received.tasks[0].title, task.title);
  assert.deepEqual(received.handoffWaits, []);
  await source.restore(full, await source.preview(full));
  assert.deepEqual((await source.call("/state")).handoffWaits, [wait]);
  const isolated = board(t, host);
  await isolated.restore(full, await isolated.preview(full));
  assert.deepEqual((await isolated.call("/state")).handoffWaits, []);
});
