import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { board } from "./helpers/package-fixture.mjs";
import { currentAcceptanceReceipt, proposalKey } from "../server/acceptance.mjs";
import { changedSince, planSync } from "../server/sync-plan.mjs";

const task = async f => (await f.call("/state")).tasks[0];
const transfer = async (f, pack) => f.restore(pack, await f.preview(pack));
const choices = (preview, value) => Object.fromEntries(preview.conflicts.map(c => [c.id, value]));
async function accepted(f, goal = "Print a draft") {
  const { id } = await f.cmd("task.create", { title: "Proof", goal, acceptanceCriteria: "Draft approved" });
  await f.cmd("task.update", { id, patch: { nextSteps: ["Keep one copy"] } });
  return f.cmd("task.accept", { id });
}

for (const host of ["minimax", "dsh"]) {
  test(host + " requires a decision on each changed part of accepted work before reopening the task", async t => {
    const f = board(t, host), peer = board(t, host === "minimax" ? "dsh" : "minimax");
    const original = await accepted(f);
    await transfer(peer, await f.pack("sync"));
    assert.equal(currentAcceptanceReceipt(await task(peer))?.at, original.acceptedAt);
    const { id } = await task(peer);
    await peer.cmd("task.update", { id, patch: { goal: "Print a booklet", nextSteps: ["Bind it"],
      acceptanceCriteria: "Delivered" } });
    await peer.cmd("task.addSubtask", { id, text: "Check page count" });
    const incoming = await peer.pack("sync");
    const preview = await f.preview(incoming);
    assert.deepEqual(preview.conflicts.map(c => c.field).sort(), ["目标", "下一步", "子任务", "验收标准"].sort());
    const before = fs.readFileSync(f.disk);
    await f.restore(incoming, preview, 400, { choices: {} });
    assert.deepEqual(fs.readFileSync(f.disk), before);
    assert.equal(currentAcceptanceReceipt(await task(f))?.at, original.acceptedAt);
    await f.restore(incoming, preview, 200, { choices: choices(preview, "incoming") });
    f.restart();
    const changed = await task(f);
    assert.equal(changed.goal.text, "Print a booklet");
    assert.equal(changed.goal.status, "active");
    assert.deepEqual(changed.nextSteps, ["Bind it"]);
    assert.equal(changed.acceptanceCriteria, "Delivered");
    assert.equal(changed.subtasks[0].text, "Check page count");
    assert.equal(changed.status, "in_progress");
    assert.equal(changed.acceptedAt, undefined);
    assert.equal(changed.acceptedScope, undefined);
    assert.equal(currentAcceptanceReceipt(changed), null);
    assert.equal((await f.rawRequest("/command", { op: "task.accept", payload: { id: original.id } })).status, 409);
  });
}

test("portable packages keep proposals and their dismissal local through a reviewed scope change", async t => {
  const f = board(t, "dsh"), peer = board(t, "minimax");
  const original = await accepted(f);
  const saved = JSON.parse(fs.readFileSync(f.disk));
  const proposal = { sessionId: "synthetic", seq: 14, engine: "llm", title: "Fixture",
    goal: "Local goal only", nextSteps: ["Local step only"], subtasks: [] };
  proposal.id = proposalKey(proposal);
  const ignored = "a".repeat(64);
  const handledScopes = [{ sessionId: "previous-private-source", seq: 17 }];
  Object.assign(saved.tasks[0], { scopeProposal: proposal, ignoredScope: ignored, handledScopes });
  fs.writeFileSync(f.disk, JSON.stringify(saved));
  f.restart();
  const checkPrivate = bytes => {
    for (const secret of ["scopeProposal", "ignoredScope", "acceptedScope", "handledScopes", handledScopes[0].sessionId, ignored, proposal.id,
      proposal.goal, proposal.nextSteps[0]]) assert.equal(bytes.includes(secret), false, secret);
  };
  checkPrivate(await f.pack("migrate"));
  const outgoing = await f.pack("sync");
  checkPrivate(outgoing);
  await transfer(peer, outgoing);
  const imported = JSON.parse(fs.readFileSync(peer.disk)).tasks[0];
  assert.equal(imported.scopeProposal, undefined);
  assert.equal(imported.ignoredScope, undefined);
  assert.equal(imported.handledScopes, undefined);
  assert.equal(currentAcceptanceReceipt(imported)?.at, original.acceptedAt);
  await peer.cmd("task.update", { id: imported.id, patch: { goal: "Peer requests more work" } });
  const incoming = await peer.pack("sync");
  const preview = await f.preview(incoming);
  assert.deepEqual(preview.conflicts.map(c => c.field), ["目标"]);
  await f.restore(incoming, preview, 200, { choices: choices(preview, "incoming") });
  f.restart();
  const persisted = JSON.parse(fs.readFileSync(f.disk)).tasks[0];
  const { legacyGuard, ...storedProposal } = persisted.scopeProposal;
  assert.deepEqual(storedProposal, proposal);
  assert.equal(legacyGuard.at, persisted.updatedAt);
  assert.ok(persisted.lockedFields.includes("goal"));
  const result = await task(f);
  assert.equal(legacyGuard.base, result.lockedFields.length);
  assert.equal(result.goal.text, "Peer requests more work");
  assert.equal(result.needsAcceptanceReview, true);
  assert.equal(currentAcceptanceReceipt(result), null);
  assert.deepEqual(result.scopeProposal, proposal);
  assert.equal(result.ignoredScope, ignored);
  assert.deepEqual(result.handledScopes, handledScopes);
  checkPrivate(await f.pack("sync"));
});

test("an explicit incoming scope choice revokes only the local receipt and never removes host-only proposals", async t => {
  const f = board(t, "dsh");
  const original = await accepted(f);
  const state = JSON.parse(fs.readFileSync(f.disk));
  const { nextBaseline: baseline } = changedSince({ state });
  const local = state.tasks[0], secret = "local proposal only";
  local.scopeProposal = { goal: secret };
  local.ignoredScope = { signature: secret };
  assert.equal(changedSince({ state, baseline }).changed.tasks, 0);
  assert.ok(!JSON.stringify(changedSince({ state })).includes(secret));
  const remote = structuredClone(state);
  remote.tasks[0].goal.text = "New scope";
  const preview = planSync({ state, incoming: remote, baseline });
  assert.equal(preview.conflicts.length, 1);
  assert.ok(!JSON.stringify(preview.conflicts).includes(secret));
  const keep = planSync({ state, incoming: remote, baseline, choices: choices(preview, "local") });
  assert.deepEqual(keep.merged.tasks[0], local);
  assert.equal(currentAcceptanceReceipt(local)?.at, original.acceptedAt);
  const adopt = planSync({ state, incoming: remote, baseline, choices: choices(preview, "incoming") }).merged.tasks[0];
  assert.equal(adopt.status, "done");
  assert.equal(adopt.goal.text, "New scope");
  assert.equal(adopt.needsAcceptanceReview, true);
  assert.equal(adopt.acceptedAt, undefined);
  assert.equal(adopt.acceptedScope, undefined);
  assert.equal(currentAcceptanceReceipt(adopt), null);
  assert.deepEqual(adopt.scopeProposal, local.scopeProposal);
  assert.deepEqual(adopt.ignoredScope, local.ignoredScope);
});

test("a paired title-only acceptance needs review and choosing the original never sends an override back", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const home = fs.mkdtempSync(join(tmpdir(), "sk-accepted-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const f = board(t, "dsh", home), peer = board(t, "minimax", home);
  const pair = async (b, op, payload = {}) => (await b.call("/paired-sync", { op, ...payload })).data;
  const original = await accepted(f, "");
  await pair(peer, "setExchange", { enabled: true });
  const { code } = await pair(f, "invite", { consent: true });
  await pair(peer, "join", { code, consent: true });
  t.mock.timers.tick(60_000);
  const prior = await pair(f, "read");
  assert.equal(prior.pending, undefined);
  const row = await task(peer);
  assert.equal(row.goal.text, "");
  await peer.cmd("task.update", { id: row.id, patch: { title: "A different request" } });
  t.mock.timers.tick(20_000);
  const { pending, revision } = await pair(f, "read");
  assert.ok(pending?.count);
  const { packet } = pending;
  const { preview } = await pair(f, "review", { revision, packet });
  assert.deepEqual(preview.conflicts.map(row => row.field), ["任务标题"]);
  await pair(f, "resolve", { packet, revision, choices: choices(preview, "local"),
    expectedSavedAt: preview.expectedSavedAt, backupHash: preview.backupHash });
  t.mock.timers.tick(60_000);
  const after = await pair(f, "read");
  assert.equal(after.pending, undefined);
  assert.deepEqual(after.sent, prior.sent);
  assert.equal((await task(f)).acceptedAt, original.acceptedAt);
  assert.equal((await task(peer)).title, "A different request");
});
