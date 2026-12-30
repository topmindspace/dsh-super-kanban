import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { standaloneBackupState, standaloneExport } from "../server/backup-file.mjs";
import { deliveryBinding } from "../server/delivery-files.mjs";
import { taskId } from "../server/portable-state.mjs";
import { changeAuthors, changedSince, planSync } from "../server/sync-plan.mjs";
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

test("checklist choice determines progress without changing manual locks", () => {
  const state = board();
  const local = state.tasks[0];
  local.subtasks = [{ id: "first", text: "One", source: "manual", done: false }];
  local.progress = 0;
  const baseline = changedSince({ state }).nextBaseline;
  const incoming = structuredClone(state);
  const source = incoming.tasks[0];
  source.subtasks[0].done = true;
  source.progress = 100;
  local.subtasks.push({ id: "second", text: "Two", source: "manual", done: false });
  const args = { state, baseline, incoming };
  const preview = planSync(args);
  assert.equal(preview.merged.tasks[0].progress, 0);
  const selected = planSync({ ...args, choices: { [preview.conflicts[0].id]: "incoming" } });
  assert.equal(selected.merged.tasks[0].progress, 100);
  // Accepting the checklist moves the computed progress from kept to adopted.
  assert.deepEqual([preview, selected].map(plan =>
    [plan.automatic.length + plan.conflicts.length, plan.retained.length]), [[1, 1], [2, 0]]);
  local.progress = 37;
  local.lockedFields = ["progress"];
  const locked = planSync(args);
  assert.equal(locked.conflicts.length, 2);
  const choices = Object.fromEntries(locked.conflicts.map(row => [row.id, row.field === "进度" ? "local" : "incoming"]));
  assert.equal(planSync({ ...args, choices }).merged.tasks[0].progress, 37);
});

test("a later AI estimate matching an old user value cannot override the selected checklist", () => {
  const state = board(), local = state.tasks[0];
  local.subtasks = [{ id: "one", text: "First", source: "manual", done: false }];
  local.progress = 0;
  const baseline = changedSince({ state }).nextBaseline;
  const peer = structuredClone(state), source = peer.tasks[0];
  source.subtasks[0].done = true;
  source.progress = 72;
  source.history = [{ kind: "progress", by: "user", at, to: 72 }, { kind: "progress", by: "ai", at: later, to: 72 }];
  local.subtasks.push({ id: "two", text: "Second", source: "manual", done: false });
  const incoming = changedSince({ state: peer, baseline }).state;
  assert.deepEqual(incoming.tasks[0].history.map(entry => entry.by), ["user"]);
  const args = { state, baseline, incoming, authors: changeAuthors(peer, incoming) };
  const preview = planSync(args);
  assert.deepEqual(preview.conflicts.map(row => row.field), ["子任务"]);
  const kept = planSync({ ...args, choices: { [preview.conflicts[0].id]: "local" } }).merged.tasks[0];
  assert.equal(kept.progress, 0);
  assert.ok(!kept.history?.some(entry => entry.kind === "progress"));
});

test("local archive retains historical membership and protects against new assignments", () => {
  const state = board();
  state.tasks.push({ ...task(), projectId: null });
  const incoming = structuredClone(state);
  const baseline = changedSince({ state }).nextBaseline;
  state.projects[0].archived = true;
  incoming.tasks[1].projectId = projectId;
  incoming.tasks.push(task());
  const result = planSync({ state, incoming, baseline });
  assert.deepEqual(result.merged.tasks.map(row => row.projectId), [projectId, null, null]);
  assert.equal(result.conflicts.filter(row => row.field === "所属项目").length, 2);
  const choices = Object.fromEntries(result.conflicts.map(row => [row.id, "incoming"]));
  const accepted = planSync({ state, incoming, baseline, choices });
  assert.ok(accepted.merged.tasks.every(row => row.projectId === projectId));
  assert.ok(accepted.merged.projects[0].archived);
  incoming.projects[0].archived = true;
  const fresh = planSync({ state: createEmptyState(), incoming });
  assert.ok(fresh.merged.tasks.every(item => item.projectId === projectId));
});

test("independent memory edits cannot combine into a duplicate or block unrelated tasks", () => {
  const state = board();
  const incoming = structuredClone(state);
  const baseline = changedSince({ state }).nextBaseline;
  state.projects[0].memories[0].text = "Keep margins";
  state.projects[0].memories.push({ ...memory(), kind: "constraint", text: "Keep margins" });
  incoming.projects[0].memories[0].kind = "constraint";
  incoming.tasks[0].notes = "Unrelated edit";
  const result = planSync({ state, incoming, baseline });
  assert.equal(result.merged.tasks[0].notes, "Unrelated edit");
  assert.deepEqual(result.merged.projects[0].memories, state.projects[0].memories);
  assert.ok(result.retained.some(item => item.kind === "memory"));
});

test("a duplicate memory never reopens a deletion or stores review text in the baseline", () => {
  const state = board();
  const incoming = structuredClone(state);
  const baseline = changedSince({ state }).nextBaseline;
  const remote = incoming.projects[0].memories[0];
  // The original ID was previously received, deleted and replaced locally.
  state.projects[0].memories = [memory()];
  const held = planSync({ state, incoming, baseline });
  assert.doesNotMatch(JSON.stringify(held.nextBaseline), /Keep sketches/);
  remote.text = "Now distinct";
  const next = planSync({ state, incoming, baseline: held.nextBaseline });
  assert.deepEqual(next.merged.projects[0].memories, state.projects[0].memories);
  assert.equal(next.summary.skipped, 1);
});

test("a held delivery belongs to the precise local owner, peer version and both review decisions", () => {
  const state = board();
  const destination = state.tasks[0];
  const group = series();
  state.tasks.push({ ...task(), title: "Local owner", deliverySeries: [group] });
  const initial = changedSince({ state }).nextBaseline;
  const incoming = structuredClone(state);
  incoming.tasks[0].deliverySeries = incoming.tasks.pop().deliverySeries;
  const held = planSync({ state, incoming, baseline: initial });
  assert.equal(held.summary.skipped, 1);
  const baseline = held.nextBaseline;
  assert.doesNotMatch(JSON.stringify(baseline), /Local owner|proof.pdf|Initial/);
  incoming.tasks[0].notes = "New note";
  const unchanged = planSync({ state, incoming, baseline });
  assert.equal(unchanged.summary.skipped, 0);
  assert.equal(unchanged.summary.partial, undefined);
  assert.equal(unchanged.merged.tasks[0].notes, "New note");
  assert.equal(unchanged.merged.tasks[0].deliverySeries, undefined);
  assert.equal(unchanged.bindings.size, 0);
  const decision = { decision: "accepted", reviewedAt: later, reviewNote: "Approved" };
  for (const change of [
    args => { args.uncertain = true; },
    args => { args.reset = true; },
    args => { args.state.tasks[1].id = task().id; },
    args => { args.state.tasks[1].createdAt = later; },
    args => { Object.assign(args.state.tasks[1].deliverySeries[0].versions[0], decision); },
    args => { Object.assign(args.incoming.tasks[0].deliverySeries[0].versions[0], decision); },
    args => { args.incoming.tasks[0].deliverySeries[0].versions.push({ ...version(), at: later }); },
  ]) {
    const args = structuredClone({ state, incoming, baseline });
    change(args);
    const plan = planSync(args);
    assert.ok(plan.retained.some(row => row.taskId === destination.id && row.field === "交付版本"));
  }
});

test("memory identity checks cover independent additions, changes, and different kinds", () => {
  const state = board();
  const incoming = structuredClone(state);
  const baseline = changedSince({ state }).nextBaseline;
  const existing = { ...memory(), text: "Keep decision" };
  state.projects[0].memories.push(existing);
  const remote = incoming.projects[0].memories;
  remote[0].text = existing.text;
  remote.push(memory(), { ...memory(), kind: "constraint" });
  const result = planSync({ state, incoming, baseline });
  assert.equal(result.retained.filter(row => row.kind === "memory").length, 2);
  assert.deepEqual(result.merged.projects[0].memories.map(row => [row.text, row.kind]),
    [["Keep sketches", "constraint"], ["Keep sketches", "decision"], ["Keep decision", "decision"]]);
});
