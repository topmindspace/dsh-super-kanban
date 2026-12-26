import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { applyDelivery, deliveryActions, mergedDeliveries, validDeliverySeries, DELIVERY_LIMIT } from "../server/delivery-versions.mjs";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { standaloneBackupState } from "../server/backup-file.mjs";
import { cardFixture, request } from "./helpers/card-write-fixture.mjs";

const ref = "output/poster.pdf";
const key = JSON.stringify(["reported", ref]);
const latest = card => card.deliverySeries[0].versions.at(-1);
const register = { key, action: "register", note: "First draft", versionId: null };
function edit(task, action, note = "", sourceKey = key) {
  const versionId = task.deliverySeries?.find(entry => entry.key === sourceKey)?.versions.at(-1)?.id || null;
  return { id: task.id, expectedCreatedAt: task.createdAt, expectedUpdatedAt: task.updatedAt,
    key: sourceKey, versionId, action, note };
}

function mini(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "kanban-versions-"));
  const open = () => createKanbanService({ runtime: { kind: "standalone", dataDir } });
  let service = open();
  t.after(() => { service.stop(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return {
    command: (op, payload) => request(service, "/command", { op, payload }),
    board: () => request(service, "/state"),
    backup: () => request(service, "/export"),
    restart() { service.stop(); service = open(); },
  };
}

async function run(f, op, payload, expected = 200) {
  const response = await f.command(op, payload);
  assert.equal(response.status, expected, response.data.message || op);
  return response.data.data;
}

test("reported revisions and verdicts survive restart and portable export independently of task acceptance", async t => {
  const f = mini(t);
  const card = await run(f, "task.create", { title: "Poster", reportedFiles: [ref] });
  const first = await run(f, "task.delivery", edit(card, "register", "First"));
  await run(f, "task.delivery", edit(first, "revise", ""), 400);
  const change = await run(f, "task.delivery", edit(first, "revise", "Increase contrast"));
  await run(f, "task.delivery", edit(first, "accepted"), 409);
  await run(f, "task.delivery", edit(change, "accepted"), 409);
  const second = await run(f, "task.delivery", edit(change, "register", "Second"));
  await run(f, "task.delivery", { ...edit(second, "accepted"), versionId: latest(first).id }, 409);
  const accepted = await run(f, "task.delivery", edit(second, "accepted", "Proof checked"));
  assert.deepEqual(accepted.deliverySeries[0].versions.map(v => [v.decision, v.reviewNote]),
    [["revise", "Increase contrast"], ["accepted", "Proof checked"]]);
  assert.equal(accepted.status, card.status);
  assert.equal(accepted.acceptedAt, undefined);
  const done = await run(f, "task.accept", { id: card.id });
  const third = await run(f, "task.delivery", edit(done, "register", "Third"));
  assert.equal(third.acceptedAt, done.acceptedAt);
  assert.equal(latest(third).decision, undefined);
  f.restart();
  assert.deepEqual((await f.board()).data.tasks[0].deliverySeries, third.deliverySeries);
  const file = (await f.backup()).data;
  assert.deepEqual(standaloneBackupState(file).tasks[0].deliverySeries, third.deliverySeries);
  file.state.tasks[0].deliverySeries[0].versions[0].absPath = ref;
  assert.throws(() => standaloneBackupState(file));
});

test("acceptance rejects a reused ID even with a matching update stamp and no pending files", async t => {
  const f = mini(t);
  const cards = [];
  for (const title of ["Release", "Proof"]) cards.push(await run(f, "task.create", { title }));
  const last = cards[1];
  const ids = cards.map(task => task.id);
  const revisions = Object.fromEntries(cards.map(task => [task.id, task.updatedAt]));
  const expectedCreatedAts = Object.fromEntries(cards.map(task => [task.id, task.createdAt]));
  const stale = { ...expectedCreatedAts, [last.id]: "different" };
  for (const op of ["task.accept", "task.confirmCompleted"])
    await run(f, op, { id: last.id, expectedCreatedAt: "different", expectedUpdatedAt: last.updatedAt }, 409);
  for (const op of ["task.batch", "task.confirmCompleted"]) {
    await run(f, op, { accept: true, ids, revisions, expectedCreatedAts: stale }, 409);
    await run(f, op, { accept: true, ids, revisions, expectedCreatedAts: {} }, 409);
  }
  assert.ok((await f.board()).data.tasks.every(task => task.status !== "done"));
  assert.equal((await run(f, "task.confirmCompleted", { ids, revisions, expectedCreatedAts })).count, 2);
});

test("only a separate task-level confirmation may retain outstanding versions and batches stay atomic", async t => {
  const f = mini(t);
  const ready = await run(f, "task.create", { title: "Ready", acceptanceCriteria: "Checked" });
  const card = await run(f, "task.create", { title: "Poster", reportedFiles: [ref], acceptanceCriteria: "Proof" });
  const first = await run(f, "task.delivery", edit(card, "register", "First"));
  await run(f, "task.accept", { id: first.id }, 409);
  const revised = await run(f, "task.delivery", edit(first, "revise", "Increase contrast"));
  const keep = { id: card.id, expectedCreatedAt: card.createdAt, expectedUpdatedAt: revised.updatedAt,
    keepDeliveryVersionIds: [latest(revised).id] };
  await run(f, "task.accept", { id: card.id }, 409);
  await run(f, "task.accept", { ...keep, expectedUpdatedAt: first.updatedAt }, 409);
  await run(f, "task.accept", { ...keep, expectedCreatedAt: "old" }, 409);
  await run(f, "task.accept", { ...keep, keepDeliveryVersionIds: ["different"] }, 409);
  const batch = { ids: [ready.id, card.id], accept: true, keepDeliveryVersionIds: keep.keepDeliveryVersionIds };
  await run(f, "task.batch", batch, 409);
  await run(f, "task.confirmCompleted", batch, 409);
  assert.ok((await f.board()).data.tasks.every(t => !t.acceptedAt && t.status !== "done"));
  const done = await run(f, "task.accept", keep);
  assert.ok(done.acceptedAt);
  assert.deepEqual(done.deliverySeries, revised.deliverySeries);
  assert.deepEqual(deliveryActions(done).map(v => [v.state, v.reviewNote]), [["revise", "Increase contrast"]]);
  const second = await run(f, "task.delivery", edit(done, "register", "Second"));
  assert.deepEqual(deliveryActions(second).map(v => [v.number, v.state]), [[2, "pending"]]);
  await run(f, "task.accept", { ...keep, expectedUpdatedAt: second.updatedAt }, 409);
  const passed = await run(f, "task.delivery", edit(second, "accepted"));
  assert.deepEqual(deliveryActions(passed), []);
  assert.equal(passed.deliverySeries[0].versions[0].reviewNote, "Increase contrast");
  assert.equal(passed.acceptedAt, done.acceptedAt);
});

test("DSH refuses stale evidence and separates equal relative references by source session", async t => {
  const file = { path: ref, name: "poster.pdf", seq: 5, time: 11, kind: "deliverable" };
  const f = cardFixture({ createStore, createEmptyState, createKanbanService }, 1, state => {
    state.tasks[0].artifacts = ["a", "b"].map(sessionId => ({ ...file, sessionId }));
  });
  t.after(f.dispose);
  const card = f.disk().tasks[0];
  const a = JSON.stringify(["host", ["a", ref]]), b = JSON.stringify(["host", ["b", ref]]);
  await run(f, "task.delivery", edit(card, "register", "Unknown"), 409);
  const first = await run(f, "task.delivery", edit(card, "register", "From a", a));
  const second = await run(f, "task.delivery", edit(first, "register", "From b", b));
  assert.deepEqual(second.deliverySeries.map(s => s.key), [a, b]);
  second.artifacts[0].seq++;
  assert.throws(() => applyDelivery(second, edit(second, "accepted", "", a)), { code: "busy" });
  applyDelivery(second, edit(second, "accepted", "", b));
  assert.equal(latest(second).decision, undefined);
  assert.equal(second.deliverySeries[1].versions[0].decision, "accepted");
  assert.deepEqual(deliveryActions(second).map(row => [row.key, row.state]), [[a, "changed"]]);
  second.artifacts[0].missing = true;
  assert.deepEqual(deliveryActions(second), []);
});

test("host version registration uses the same preferred and newest evidence as the output catalog", () => {
  const first = { path: ref, absPath: "/synthetic/poster.pdf", sessionId: "old", kind: "deliverable", seq: 1, time: 12 };
  const task = { artifacts: [first, { ...first, kind: "file", sessionId: "other", time: 22 },
    { ...first, sessionId: "current", seq: 2, time: 15 }] };
  applyDelivery(task, { ...register, key: JSON.stringify(["host", [null, first.absPath]]) });
  assert.equal(latest(task).observed, JSON.stringify(["current", 2, 15]));
  assert.equal(deliveryActions(task)[0].state, "pending");
  task.artifacts[2].time++;
  assert.equal(deliveryActions(task)[0].state, "changed");
});

test("invalid and foreign review writes fail closed", async t => {
  const f = mini(t);
  const card = await run(f, "task.create", { title: "Design", reportedFiles: [ref] });
  const draft = edit(card, "register", "Appearance");
  for (const payload of [{ note: "  " }, { note: "x".repeat(281) }, { action: "done" },
    { note: "\u0000" }, { expectedUpdatedAt: undefined }]) {
    await run(f, "task.delivery", { ...draft, ...payload }, 400);
  }
  for (const payload of [{ action: "accepted" }, { expectedCreatedAt: "old" }, { key: "unknown" }]) {
    await run(f, "task.delivery", { ...draft, ...payload }, 409);
  }
  const archived = await run(f, "task.archive", { id: card.id, archived: true });
  await run(f, "task.delivery", edit(archived, "register", "Archived"), 409);
  assert.equal((await f.board()).data.tasks[0].deliverySeries, undefined);
});

test("merging version histories preserves decisions and backup recovery without silently truncating", async t => {
  const f = mini(t);
  const make = async label => {
    const card = await run(f, "task.create", { title: label, reportedFiles: [ref] });
    return run(f, "task.delivery", edit(card, "register", label));
  };
  const target = await make("Target"), source = await make("Source");
  await run(f, "task.merge", { id: target.id, sourceId: source.id });
  const merged = (await f.board()).data.tasks[0];
  assert.equal(merged.deliverySeries.length, 1);
  assert.equal(merged.deliverySeries[0].versions.length, 2);
  const backup = standaloneBackupState((await f.backup()).data);
  assert.deepEqual(backup.recovery[0].beforeTarget.deliverySeries, target.deliverySeries);
  assert.deepEqual(backup.recovery[0].task.deliverySeries, source.deliverySeries);
  const task = { reportedFiles: [ref] };
  for (let n = 0; n < DELIVERY_LIMIT; n++) applyDelivery(task, edit(task, "register", "Pass " + n));
  assert.throws(() => applyDelivery(task, edit(task, "register", "Overflow")), { code: "busy" });
  assert.throws(() => mergedDeliveries(task.deliverySeries, source.deliverySeries), { code: "busy" });
  assert.equal(latest(task).note, "Pass " + (DELIVERY_LIMIT - 1));
});

test("backup validation rejects forged or cross-host version records", () => {
  const card = { reportedFiles: [ref] };
  applyDelivery(card, register, true);
  const check = mutate => {
    const copy = structuredClone(card.deliverySeries);
    mutate(copy[0], copy[0].versions[0]);
    assert.equal(validDeliverySeries(copy, true), false);
  };
  check((s, v) => { v.decision = "accepted"; });
  check((s, v) => { v.reviewedAt = v.at; });
  check((s, v) => { v.observed = "untrusted"; });
  check((s, v) => { s.versions.push(v); });
  check(s => { s.key = JSON.stringify(["host", [null, ref]]); });
  check(s => { s.name = "renamed"; });
});
