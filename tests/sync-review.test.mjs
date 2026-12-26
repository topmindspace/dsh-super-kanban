import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { board } from "./helpers/package-fixture.mjs";
import { briefEvents } from "../server/brief-events.mjs";
import { changeAuthors, changedSince, planSync } from "../server/sync-plan.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";

const task = async f => (await f.call("/export")).state.tasks[0];
const edit = async (f, patch) => {
  const row = await task(f);
  return f.cmd("task.update", { id: row.id, expectedUpdatedAt: row.updatedAt, patch });
};
const transfer = async (f, pack) => f.restore(pack, await f.preview(pack));
const backup = async (f, op, payload = {}) => (await f.call("/backup", { op: "backup." + op, payload })).data;
const pair = async (f, op, args) => (await f.call("/paired-sync", { op, ...args })).data;
const step = async (f, op = "run", args) => pair(f, op, { revision: (await pair(f, "read")).revision, ...args });
function hosts(t) {
  const home = fs.mkdtempSync(join(tmpdir(), "sk-sync-review-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const a = board(t, "minimax", home), b = board(t, "dsh", home);
  const connect = async () => {
    await pair(a, "setExchange", { enabled: true });
    const { code } = await pair(a, "invite", { consent: true });
    await pair(b, "join", { code, consent: true });
  };
  return { a, b, connect };
}

test("returning a manual move protects an automatic card and records activity exactly once", async t => {
  const { a, b } = hosts(t);
  await b.cmd("task.create", { title: "Generated card" });
  const state = JSON.parse(fs.readFileSync(b.disk));
  const row = state.tasks[0];
  row.origin = "auto";
  row.history = [{ kind: "create", by: "ai", at: row.createdAt }];
  fs.writeFileSync(b.disk, JSON.stringify(state));
  b.restart();
  assert.equal((await b.cmd("board.resetPreview", {})).count, 1);
  await transfer(a, await b.pack("sync"));
  const updated = await edit(a, { status: "blocked", progress: 46 });
  const packet = await a.pack("sync");
  await transfer(b, packet);
  await b.preview(packet, 409);
  await transfer(b, await a.pack("sync", 200, { reset: true }));
  b.restart();
  const returned = await task(b);
  assert.equal(returned.origin, "auto+edited");
  assert.equal(returned.status, "blocked");
  assert.equal(returned.progress, 46);
  assert.deepEqual(returned.lockedFields, ["status"]);
  assert.equal((await b.cmd("board.resetPreview", {})).count, 0);
  assert.deepEqual(briefEvents(returned, null, []).filter(e => e.kind === "moved"),
    briefEvents(updated, null, []).filter(e => e.kind === "moved"));
  assert.equal(returned.history.filter(e => e.kind === "progress").length, 1);
  assert.equal((await pair(b, "receipts"))[0].adopted, 0);
});

test("a machine edit never inherits an old user move, and ambiguous legacy updates require review", () => {
  const state = createEmptyState(), at = "2026-03-01T00:00:00.000Z";
  state.tasks.push({ id: "t_1234567890abcdef", title: "Auto", createdAt: at, updatedAt: at,
    status: "backlog", origin: "auto", lockedFields: [], history: [] });
  const baseline = changedSince({ state }).nextBaseline;
  const peer = structuredClone(state);
  Object.assign(peer.tasks[0], { status: "blocked", history: [
    { by: "user", kind: "status", at, to: "blocked" }, { by: "ai", kind: "status", at, to: "blocked" }] });
  const incoming = changedSince({ state: peer, baseline }).state;
  const args = { state, incoming, baseline };
  const machine = planSync({ ...args, authors: changeAuthors(peer, incoming) });
  assert.equal(machine.merged.tasks[0].status, "blocked");
  assert.equal(machine.merged.tasks[0].origin, "auto");
  assert.deepEqual(machine.merged.tasks[0].lockedFields, []);
  assert.deepEqual(machine.merged.tasks[0].history, []);
  const legacy = planSync(args);
  assert.equal(legacy.conflicts.length, 1);
  const id = legacy.conflicts[0].id;
  assert.deepEqual(planSync({ ...args, choices: { [id]: "local" } }).merged, state);
  const selected = planSync({ ...args, choices: { [id]: "incoming" } }).merged.tasks[0];
  assert.equal(selected.origin, "auto+edited");
  assert.deepEqual(selected.lockedFields, ["status"]);
  incoming.tasks[0].lockedFields = ["status"];
  assert.equal(planSync(args).merged.tasks[0].origin, "auto+edited");
});

test("legacy progress without a lock cannot prove an earlier user edit was the final change", () => {
  const state = createEmptyState(), at = "2026-03-01T00:00:00.000Z";
  state.tasks.push({ id: "t_1234567890abcdef", title: "Auto", createdAt: at, updatedAt: at,
    status: "in_progress", progress: 10, origin: "auto", lockedFields: [], history: [] });
  const baseline = changedSince({ state }).nextBaseline;
  const peer = structuredClone(state);
  Object.assign(peer.tasks[0], { progress: 46, history: [
    { by: "user", kind: "progress", at, to: 46 }, { by: "ai", kind: "progress", at, to: 46 }] });
  const incoming = changedSince({ state: peer, baseline }).state;
  const legacy = planSync({ state, incoming, baseline });
  assert.equal(legacy.conflicts.length, 1);
  assert.deepEqual(legacy.merged, state);
  const machine = planSync({ state, incoming, baseline, authors: changeAuthors(peer, incoming) });
  assert.equal(machine.merged.tasks[0].progress, 46);
  assert.equal(machine.merged.tasks[0].origin, "auto");
});

test("new file references for an archived task are visible in the protected group", () => {
  const state = createEmptyState(), at = "2026-03-01T00:00:00.000Z";
  state.tasks.push({ id: "t_1234567890abcdef", title: "Archived", createdAt: at, updatedAt: at,
    status: "in_progress", origin: "manual", archived: true, history: [] });
  const baseline = changedSince({ state }).nextBaseline;
  const peer = structuredClone(state);
  peer.tasks[0].reportedFiles = ["proof.pdf"];
  const incoming = changedSince({ state: peer, baseline }).state;
  const result = planSync({ state, incoming, baseline });
  assert.equal(result.retained[0]?.taskId, state.tasks[0].id);
  assert.equal(result.retained[0]?.field, "文件引用");
  assert.equal(result.summary.skipped, 1);
  assert.deepEqual(result.merged, state);
});

test("a pre-restore snapshot survives 100 paired edits and remains usable after restart", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { a, b, connect } = hosts(t);
  await b.cmd("task.create", { title: "Before" });
  const full = await b.pack("full");
  await edit(b, { title: "Undo target" });
  await transfer(b, full);
  const [manual] = await backup(b, "points");
  await a.cmd("task.create", { title: "Synced" });
  await connect();
  const tick = () => t.mock.timers.tick(60_000);
  tick();
  for (let i = 0; i < 100; i++) {
    await edit(a, { notes: "Revision " + i });
    tick();
    const peer = (await b.call("/export")).state.tasks.find(row => row.title === "Synced");
    assert.equal(peer.notes, "Revision " + i);
  }
  b.restart();
  const points = await backup(b, "points");
  assert.ok(points.some(p => p.id === manual.id && p.reason === "restore"));
  assert.ok([1, 2].includes(points.filter(p => p.reason === "sync").length));
  const payload = { restorePointId: manual.id };
  await backup(b, "restore", { ...payload, ...await backup(b, "preview", payload) });
  assert.equal((await task(b)).title, "Undo target");
});

test("sync rotation preserves legacy and manual recovery points across repeated write failures", t => {
  const dir = fs.mkdtempSync(join(tmpdir(), "sk-points-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createStore({ dshHome: dir });
  const state = createEmptyState();
  const save = reason => store.saveState(state, { restorePoint: { reason, state: structuredClone(state) } });
  const clock = Date.now();
  let hour = 0;
  t.mock.method(Date, "now", () => clock + hour * 3_600_000);
  save("reset");
  fs.writeFileSync(join(store.dir, "backups", "before-restore.json"), JSON.stringify({ state }));
  for (hour = 1; hour < 14; hour++) save("sync");
  const points = store.listRestorePoints();
  assert.equal(points.filter(p => p.reason === "sync").length, 10);
  assert.ok(points.some(p => p.reason === "reset"));
  assert.ok(points.some(p => p.at === null));
  const rename = fs.renameSync;
  const fail = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === store.stateFile) throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    return rename(from, to);
  });
  for (let i = 0; i < 2; i++) assert.throws(() => save("sync"), { code: "ENOSPC" });
  fail.mock.restore();
  for (const point of points) assert.ok(store.readRestorePoint(point.id));
  hour++;
  save("sync");
  assert.equal(store.listRestorePoints().length, 12);
  assert.equal(store.listRestorePoints()[0].at, Date.now(), "a retry belongs to the successful publication hour");
});

test("protected completion identifies the precise task, saves a private review receipt and never accepts locally", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { a, b, connect } = hosts(t);
  const first = await a.cmd("task.create", { title: "Private proof" });
  await a.cmd("task.create", { title: "Other proof" });
  await connect();
  t.mock.timers.tick(60_000);
  await a.cmd("task.accept", { id: first.id, expectedUpdatedAt: first.updatedAt });
  await step(a);
  const { pending: { packet } } = await step(b);
  const { preview } = await step(b, "review", { packet });
  const protectedStatus = preview.retained.find(row => row.review);
  assert.equal(protectedStatus.taskId, first.id);
  assert.equal(protectedStatus.title, first.title);
  assert.notEqual(protectedStatus.local, protectedStatus.incoming);
  assert.ok(protectedStatus.reason);
  assert.deepEqual(preview.conflicts, []);
  assert.deepEqual(preview.automatic, []);
  assert.deepEqual(await pair(b, "receipts"), []);
  await step(b, "resolve", { packet, choices: {}, expectedSavedAt: preview.expectedSavedAt, backupHash: preview.backupHash });
  assert.equal((await task(b)).status, "backlog");
  // A local-only acceptance is not a request to reopen the peer's card.
  t.mock.timers.tick(60_000);
  assert.equal((await pair(a, "read")).pending, undefined);
  assert.equal((await task(a)).status, "done");
  assert.ok(!fs.readFileSync(join(dirname(b.disk), "paired-ledger.json"), "utf8").includes(first.title));
  b.restart();
  const [receipt] = await pair(b, "receipts");
  assert.equal(receipt.adopted, 0);
  assert.equal(receipt.retained, preview.retained.length);
  assert.deepEqual(receipt.tasks.map(t => t.taskId), [first.id]);
  assert.ok(receipt.tasks[0].review);
  const current = await task(b);
  await b.cmd("task.delete", { id: current.id, expectedUpdatedAt: current.updatedAt });
  assert.deepEqual((await pair(b, "receipts"))[0].tasks, []);
});

test("keeping all local choices records a receipt without consuming recovery slots or losing the next delta", async t => {
  const { a, b } = hosts(t);
  await a.cmd("task.create", { title: "Original" });
  await transfer(b, await a.pack("sync"));
  await edit(a, { title: "Remote" });
  await edit(b, { title: "Local" });
  const before = fs.readFileSync(b.disk, "utf8");
  const points = await backup(b, "points");
  const packet = await a.pack("sync");
  const preview = await b.preview(packet);
  assert.equal(preview.conflicts.length, 1);
  await b.restore(packet, preview, 200, { choices: { [preview.conflicts[0].id]: "local" } });
  assert.deepEqual(await backup(b, "points"), points);
  assert.equal(fs.readFileSync(b.disk, "utf8"), before);
  b.restart();
  const [receipt] = await pair(b, "receipts");
  assert.equal(receipt.retained, 1);
  assert.equal(receipt.adopted, 0);
  await b.preview(packet, 409);
  await edit(a, { notes: "Next change" });
  await transfer(b, await a.pack("sync"));
  assert.equal((await task(b)).title, "Local");
  assert.equal((await task(b)).notes, "Next change");
});

test("a full restore permanently invalidates old review receipts, including after exporting a new sync file", async t => {
  const { a, b } = hosts(t);
  await a.cmd("task.create", { title: "Old" });
  await transfer(b, await a.pack("sync"));
  const full = await b.pack("full");
  assert.equal((await pair(b, "receipts")).length, 1);
  await transfer(b, full);
  assert.deepEqual(await pair(b, "receipts"), []);
  await b.pack("sync");
  b.restart();
  assert.deepEqual(await pair(b, "receipts"), []);
});

test("long note alternatives are complete and tied to the reviewed revision", async t => {
  const { a, b } = hosts(t);
  await a.cmd("task.create", { title: "Proof" });
  await transfer(b, await a.pack("sync"));
  const middle = "Same paragraph. ".repeat(80);
  const local = "First " + middle + "retain", incoming = "Second " + middle + "remove";
  await edit(a, { notes: incoming });
  await edit(b, { notes: local });
  const pack = await a.pack("sync");
  const preview = await b.preview(pack);
  const [conflict] = preview.conflicts;
  assert.equal(conflict.local, local);
  assert.equal(conflict.incoming, incoming);
  await edit(b, { notes: local + "!" });
  await b.restore(pack, preview, 409, { choices: { [conflict.id]: "incoming" } });
  assert.equal((await task(b)).notes, local + "!");
  const fresh = await b.preview(pack);
  assert.notEqual(fresh.conflicts[0].id, conflict.id);
  await b.restore(pack, fresh, 200, { choices: { [fresh.conflicts[0].id]: "incoming" } });
  assert.equal((await task(b)).notes, incoming);
});
