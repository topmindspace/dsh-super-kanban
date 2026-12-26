import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { standaloneBackupState, standaloneExport } from "../server/backup-file.mjs";
import { deliveryBinding } from "../server/delivery-files.mjs";
import { taskId } from "../server/portable-state.mjs";
import { changedSince, planSync } from "../server/sync-plan.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";

const at = "2026-12-20T12:30:00.000Z";
const later = "2026-12-21T12:30:00.000Z";
const projectId = "p_" + randomUUID();
const task = () => ({ title: "Board title", id: "t_" + randomUUID(), createdAt: at, updatedAt: at, notes: "Local notes",
  status: "in_progress", progress: 30, priority: "P2", tags: [], origin: "manual", projectId });
const idea = () => ({ text: "Try sketching", id: randomUUID(), pinned: false, done: false, createdAt: at, updatedAt: at });
const memory = () => ({ text: "Keep sketches", kind: "decision", id: randomUUID(), createdAt: at, updatedAt: at });
const version = () => ({ id: randomUUID(), at, note: "Initial", observed: "" });
const series = () => ({ key: JSON.stringify(["reported", "proof.pdf"]), name: "proof.pdf", versions: [version()] });
function board() {
  const state = createEmptyState();
  state.ideas.push(idea());
  state.tasks.push(task());
  state.projects.push({ name: "Poster layout", id: projectId, updatedAt: at, memories: [memory()] });
  return state;
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "sk-sync-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createStore({ dataDir: dir });
  return state => store.readBackup(standaloneBackupState(standaloneExport(state)));
}

test("all idea preview fields use the original title even after choosing an incoming text", () => {
  const state = board(), incoming = structuredClone(state);
  const original = state.ideas[0].text;
  Object.assign(incoming.ideas[0], { text: "Peer text", pinned: true, done: true });
  const preview = planSync({ state, incoming });
  assert.equal(preview.conflicts.length, 3);
  const choices = Object.fromEntries(preview.conflicts.map(c => [c.id, "incoming"]));
  const applied = planSync({ state, incoming, choices });
  assert.deepEqual(applied.conflicts, preview.conflicts);
  assert.ok(applied.conflicts.every(c => c.title === original));
  assert.equal(applied.merged.ideas[0].text, "Peer text");
});

test("a real portable round-trip detaches private fields, restores native links and only returns changed records", t => {
  const load = fixture(t);
  const source = board();
  const a = source.tasks[0];
  const secret = "synthetic-host-only";
  Object.assign(a, { id: "t_01234567", workspaceId: secret, sessions: [{ id: secret }], primarySessionId: secret });
  source.projects[0].workspaceId = secret;
  source.settings.model = secret;
  const before = structuredClone(source);
  const first = changedSince({ state: source });
  assert.equal(first.full, true);
  assert.deepEqual(first.changed, { tasks: 1, projects: 1, ideas: 1 });
  assert.ok(!JSON.stringify(first).includes(secret));
  assert.ok(!JSON.stringify(first.nextBaseline).includes("Poster layout"));
  const mini = planSync({ state: createEmptyState(), incoming: load(first.state) });
  assert.equal(mini.summary.added, 4);
  assert.equal(mini.merged.tasks[0].id, taskId(a.id));
  assert.deepEqual(source, before);
  const echo = changedSince({ state: mini.merged, baseline: mini.nextBaseline });
  assert.deepEqual(echo.changed, { tasks: 0, projects: 0, ideas: 0 });
  const other = { ...task(), relations: [{ type: "related", taskId: taskId(a.id) }] };
  mini.merged.tasks.push(other);
  mini.merged.projects[0].memories.unshift({ ...memory(), text: "Check fonts", source: {
    taskId: taskId(a.id), createdAt: at, updatedAt: at,
  } });
  mini.merged.tasks[0].priority = "P0";
  const reply = changedSince({ state: mini.merged, baseline: mini.nextBaseline });
  assert.equal(reply.full, false);
  assert.deepEqual(reply.changed, { tasks: 2, projects: 1, ideas: 0 });
  a.title = "Changed here";
  const back = planSync({ state: source, incoming: load(reply.state), baseline: first.nextBaseline });
  assert.deepEqual(back.conflicts, []);
  assert.equal(back.merged.projects[0].memories[0].source.taskId, a.id);
  assert.equal(back.merged.tasks[1].relations[0].taskId, a.id);
  assert.equal(back.merged.tasks[0].priority, "P0");
  assert.equal(back.merged.tasks[0].title, "Changed here");
  assert.equal(back.merged.tasks[0].primarySessionId, secret);
  assert.equal(back.merged.projects[0].workspaceId, secret);
  assert.equal(back.merged.settings.model, secret);
  assert.equal(back.merged.ideas.length, 1);
  const again = planSync({ state: back.merged, incoming: load(reply.state), baseline: back.nextBaseline });
  assert.deepEqual(again.merged, back.merged);
  assert.deepEqual(again.conflicts, []);
  assert.equal(again.summary.updated, 0);
});

test("three-way field choices are stable, scoped to the current values and remembered after choosing local", () => {
  const state = board();
  const incoming = structuredClone(state);
  const baseline = changedSince({ state }).nextBaseline;
  const oldBase = structuredClone(baseline);
  state.tasks[0].title = "Here";
  incoming.tasks[0].title = "There";
  incoming.tasks[0].notes = "Only remote";
  state.projects[0].name = "Here";
  incoming.projects[0].name = "There";
  state.projects[0].memories[0].text = "Here";
  incoming.projects[0].memories[0].text = "There";
  state.ideas[0].text = "Here";
  incoming.ideas[0].text = "There";
  const preview = planSync({ state, incoming, baseline });
  assert.deepEqual(preview.conflicts.map(row => row.kind).sort(), ["idea", "memory", "project", "task"]);
  assert.ok(preview.conflicts.every(row => row.local === "Here" && row.incoming === "There" && row.field));
  assert.equal(preview.merged.tasks[0].title, "Here");
  assert.equal(preview.merged.tasks[0].notes, "Only remote");
  const choices = Object.fromEntries(preview.conflicts.map(row => [row.id, row.kind === "idea" ? "local" : "incoming"]));
  const accepted = planSync({ state, incoming, baseline, choices });
  assert.deepEqual(accepted.conflicts, preview.conflicts);
  assert.equal(accepted.merged.tasks[0].title, "There");
  assert.equal(accepted.merged.projects[0].name, "There");
  assert.equal(accepted.merged.projects[0].memories[0].text, "There");
  assert.equal(accepted.merged.ideas[0].text, "Here");
  assert.deepEqual(baseline, oldBase);
  const repeat = planSync({ state: accepted.merged, incoming, baseline: accepted.nextBaseline });
  assert.deepEqual(repeat.merged, accepted.merged);
  assert.equal(repeat.conflicts.length, 0);
  state.tasks[0].title = "Third edit";
  assert.equal(planSync({ state, incoming, baseline, choices }).merged.tasks[0].title, "Third edit");
  assert.throws(() => planSync({ state, incoming, baseline: {} }));
});

test("missing remote records never delete local ones, local deletions do not resurrect across sparse deltas", () => {
  const state = board();
  const incoming = structuredClone(state);
  const baseline = changedSince({ state }).nextBaseline;
  const absent = planSync({ state, incoming: createEmptyState(), baseline });
  assert.deepEqual(absent.merged, state);
  assert.deepEqual(absent.nextBaseline, baseline);
  state.tasks = [];
  state.ideas = [];
  state.projects[0].memories = [];
  const skipped = planSync({ state, incoming, baseline });
  assert.deepEqual(skipped.merged, state);
  assert.equal(skipped.summary.skipped, 3);
  state.projects = [];
  assert.deepEqual(planSync({ state, incoming, baseline }).merged, state);
  const native = "t_89abcdef";
  state.deletedLog.push({ id: native });
  incoming.tasks[0].id = taskId(native);
  const other = { ...task(), relations: [{ type: "related", taskId: taskId(native) }] };
  incoming.tasks.push(other);
  const result = planSync({ state, incoming });
  assert.equal(result.merged.tasks.length, 1);
  assert.deepEqual(result.merged.tasks[0].relations, []);
});

test("the outgoing dependency closure includes an unchanged cycle and its project but excludes unrelated tasks", t => {
  const load = fixture(t);
  const state = board();
  state.tasks.push(task(), task());
  const [a, b] = state.tasks;
  a.relations = [{ type: "related", taskId: b.id }];
  b.relations = [{ type: "related", taskId: a.id }];
  const baseline = changedSince({ state }).nextBaseline;
  a.title = "Export this";
  const delta = changedSince({ state, baseline });
  assert.deepEqual(delta.changed, { tasks: 1, projects: 0, ideas: 0 });
  assert.deepEqual(load(delta.state).tasks.map(row => row.id), [a.id, b.id]);
  assert.equal(delta.state.projects.length, 1);
  assert.equal(delta.state.ideas.length, 0);
  state.tasks[0].updatedAt = later;
  assert.equal(changedSince({ state, baseline: delta.nextBaseline }).state.tasks.length, 0);
});

test("delivery bindings are task-scoped, include late files, preserve local reviews and never append a fork", () => {
  const state = board();
  const group = series();
  state.tasks[0].deliverySeries = [group];
  state.tasks[0].reportedFiles = [group.name];
  const first = changedSince({ state });
  const baseline = first.nextBaseline;
  const key = deliveryBinding(group.key, group.versions[0]);
  assert.equal(changedSince({ state, baseline }).bindings.size, 0);
  const late = changedSince({ state, baseline, includeBindings: [key] });
  assert.equal(late.bindings.get(key), key);
  const incoming = late.state;
  Object.assign(group.versions[0], { decision: "accepted", reviewedAt: at, reviewNote: "Signed" });
  const v2 = { ...version(), at: later };
  incoming.tasks[0].deliverySeries[0].versions.push(v2);
  const result = planSync({ state, incoming, baseline });
  assert.deepEqual(result.merged.tasks[0].deliverySeries[0].versions, [group.versions[0], v2]);
  assert.equal(result.bindings.size, 2);
  group.versions.push(version());
  const fork = planSync({ state, incoming, baseline });
  assert.deepEqual(fork.merged.tasks[0].deliverySeries, [group]);
  assert.equal(fork.bindings.size, 1);
  assert.equal(fork.bindings.get(key), key);
  incoming.tasks[0].createdAt = later;
  assert.equal(planSync({ state, incoming, baseline }).bindings.size, 0);
});

test("host versions retain local provenance and a newly selected archive maps to its original binding", () => {
  const state = board();
  const group = { key: JSON.stringify(["host", ["synthetic", "proof.pdf"]]), name: "proof.pdf",
    versions: [{ ...version(), observed: "synthetic" }] };
  state.tasks[0].deliverySeries = [group];
  const first = changedSince({ state });
  const original = deliveryBinding(group.key, group.versions[0]);
  const portable = first.bindings.get(original);
  assert.notEqual(original, portable);
  const delta = changedSince({ state, baseline: first.nextBaseline, includeBindings: [original] });
  const result = planSync({ state, incoming: delta.state, baseline: first.nextBaseline });
  assert.equal(result.bindings.get(portable), original);
  assert.deepEqual(result.merged, state);
});

test("expiry and disablement propagate but reactivation requires an explicit choice", () => {
  const state = board();
  const baseline = changedSince({ state }).nextBaseline;
  const remote = structuredClone(state);
  const memory = remote.projects[0].memories[0];
  Object.assign(memory, { expiresOn: "2026-12-31", disabledAt: later, updatedAt: later });
  const delta = changedSince({ state: remote, baseline });
  assert.deepEqual(delta.changed, { tasks: 0, projects: 1, ideas: 0 });
  const result = planSync({ state, incoming: delta.state, baseline });
  const disabled = result.merged.projects[0].memories[0];
  assert.equal(disabled.disabledAt, later);
  assert.equal(disabled.expiresOn, memory.expiresOn);
  delete memory.disabledAt;
  delete memory.expiresOn;
  const checked = { state: result.merged, incoming: remote, baseline: result.nextBaseline };
  const preview = planSync(checked);
  assert.equal(preview.conflicts.length, 2);
  assert.deepEqual(preview.merged, result.merged);
  const choices = Object.fromEntries(preview.conflicts.map(row => [row.id, "incoming"]));
  const renewed = planSync({ ...checked, choices }).merged.projects[0].memories[0];
  assert.equal(renewed.disabledAt, undefined);
  assert.equal(renewed.expiresOn, undefined);
});

test("accepted tasks, locked fields and native evidence are not silently replaced", () => {
  const state = board();
  const a = state.tasks[0];
  a.lockedFields = ["priority"];
  a.subtasks = [{ text: "From session", done: false, source: "todo", id: "native", sessionId: "local" }];
  const baseline = changedSince({ state }).nextBaseline;
  const incoming = structuredClone(state);
  incoming.tasks[0].priority = "P0";
  incoming.tasks[0].subtasks[0].done = true;
  const result = planSync({ state, incoming, baseline });
  assert.equal(result.conflicts.length, 1);
  assert.deepEqual(result.merged, state);
  Object.assign(a, { status: "done", acceptedAt: at, completionBasis: "user",
    history: [{ by: "user", kind: "status", to: "done", action: "accept", at }] });
  incoming.tasks[0].status = "blocked";
  incoming.tasks[0].title = "Different scope";
  const protectedTask = planSync({ state, incoming, baseline }).merged.tasks[0];
  assert.deepEqual(protectedTask, a);
});

test("the conflict excerpt highlights the first difference even after a long shared prefix", () => {
  const state = board();
  const incoming = structuredClone(state);
  const prefix = "Shared paragraph ".repeat(150);
  state.tasks[0].notes = prefix + "Keep this";
  incoming.tasks[0].notes = prefix + "Switch to this";
  const { conflicts } = planSync({ state, incoming });
  assert.equal(conflicts.length, 1);
  assert.ok(conflicts[0].local.endsWith("Keep this"));
  assert.ok(conflicts[0].incoming.endsWith("Switch to this"));
});

test("a source review follows an exact fast-forward but never acknowledges a divergent local task", () => {
  const state = board();
  const id = state.tasks[0].id;
  state.projects[0].memories[0].source = { taskId: id, createdAt: at, updatedAt: at };
  const baseline = changedSince({ state }).nextBaseline;
  const incoming = structuredClone(state);
  Object.assign(incoming.tasks[0], { notes: "Peer edit", updatedAt: later });
  incoming.projects[0].memories[0].source.updatedAt = later;
  const fastForward = planSync({ state, incoming, baseline });
  assert.equal(fastForward.merged.tasks[0].updatedAt, later);
  assert.equal(fastForward.merged.projects[0].memories[0].source.updatedAt, later);
  state.tasks[0].title = "My edit";
  const split = planSync({ state, incoming, baseline });
  assert.equal(split.merged.projects[0].memories[0].source.updatedAt, at);
  assert.equal(split.merged.tasks[0].notes, "Peer edit");
});

test("no new links across task incarnations or conflicting parent chains", () => {
  const state = board();
  const incoming = structuredClone(state);
  incoming.tasks[0].createdAt = later;
  incoming.tasks.push({ ...task(), relations: [{ type: "related", taskId: state.tasks[0].id }] });
  const added = planSync({ state, incoming });
  assert.deepEqual(added.merged.tasks[1].relations, []);
  state.tasks.push(task());
  const peer = structuredClone(state);
  state.tasks[0].relations = [{ type: "parent", taskId: peer.tasks[1].id }];
  peer.tasks[1].relations = [{ type: "parent", taskId: state.tasks[0].id }];
  const result = planSync({ state, incoming: peer });
  assert.deepEqual(result.merged, state);
  assert.equal(result.summary.skipped, 1);
});

test("a safe note alongside a protected status is counted as a partial merge", () => {
  const state = board(), { nextBaseline: baseline } = changedSince({ state });
  const incoming = structuredClone(state);
  Object.assign(incoming.tasks[0], { notes: "Ready for review", status: "done", updatedAt: later });
  const plan = planSync({ state, incoming, baseline });
  assert.equal(plan.summary.updated, 1);
  assert.equal(plan.summary.partial, 1);
  assert.equal(plan.merged.tasks[0].status, "in_progress");
  assert.equal(plan.merged.tasks[0].notes, "Ready for review");
});

test("a follow-up travels separately from the deadline, distinguishing older exports from an explicit clear", t => {
  const load = fixture(t);
  const local = board();
  const item = local.tasks[0];
  item.dueDate = "2027-01-20";
  const baseline = changedSince({ state: local }).nextBaseline;
  const remote = structuredClone(local);
  remote.tasks[0].followUpDate = "2027-01-11";
  const incoming = load(changedSince({ state: remote }).state);
  const plan = planSync({ state: local, incoming, baseline });
  assert.equal(plan.conflicts.length, 0);
  assert.equal(plan.merged.tasks[0].followUpDate, "2027-01-11");
  assert.equal(plan.merged.tasks[0].dueDate, "2027-01-20");
  const old = planSync({ state: plan.merged, incoming: load(local), baseline: plan.nextBaseline });
  assert.equal(old.merged.tasks[0].followUpDate, "2027-01-11");
  const incomingClear = structuredClone(remote);
  incomingClear.tasks[0].followUpDate = null;
  const clear = planSync({ state: plan.merged, incoming: load(incomingClear), baseline: plan.nextBaseline });
  assert.equal(clear.merged.tasks[0].followUpDate, null);
  assert.equal(clear.merged.tasks[0].dueDate, "2027-01-20");
  plan.merged.tasks[0].followUpDate = "2027-01-15";
  const conflict = planSync({ state: plan.merged, incoming: load(incomingClear), baseline: plan.nextBaseline });
  assert.equal(conflict.conflicts.length, 1);
  assert.equal(conflict.merged.tasks[0].followUpDate, "2027-01-15");
});
