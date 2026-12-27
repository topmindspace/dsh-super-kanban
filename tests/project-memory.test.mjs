import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import vm from "node:vm";
import { changeProjectMemories, validProjectMemories, normalizeProjects, PROJECT_MEMORY_LIMIT } from "../server/projects.mjs";
import { createKanbanService } from "../server/service.mjs";
import { portableState } from "../server/portable-state.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { cardFixture, request } from "./helpers/card-write-fixture.mjs";

const time = "2026-03-12T12:00:00.000Z";
const project = { id: "p_" + randomUUID(), name: "Trial", updatedAt: time };
const task = { id: "t_" + randomUUID(), title: "Review", projectId: project.id, createdAt: time, updatedAt: time };
const source = { taskId: task.id, createdAt: time, updatedAt: time };
const add = { action: "add", kind: "decision", text: "Keep the first draft." };
const payload = (state, memory) => ({ id: state.id, expectedUpdatedAt: state.updatedAt, patch: { memory } });
const memory = changeProjectMemories(project, payload(project, { ...add, source }), [task])[0];

test("legacy duplicate memories remain editable without permitting new duplicates", () => {
  const second = { ...memory, id: randomUUID() };
  const existing = { ...project, memories: [memory, second] };
  const edit = { ...add, action: "edit", id: second.id, expiresOn: "2030-10-03" };
  const updated = changeProjectMemories(existing, payload(existing, edit), [task]);
  assert.equal(updated[0].expiresOn, edit.expiresOn);
  assert.equal(updated[1], memory);
  assert.throws(() => changeProjectMemories(existing, payload(existing, add), [task]), { code: "invalid-input" });
});

test("project memories are bounded, stable on ordinary reads and absent from legacy projects", () => {
  const prior = normalizeProjects([project])[0];
  assert.ok(!Object.hasOwn(prior, "memories"));
  assert.ok(validProjectMemories([memory]));
  const badRows = [{ ...memory, id: "fake" }, { ...memory, text: "" }, { ...memory, kind: "prompt" },
    { ...memory, text: "x".repeat(601) }, { ...memory, hidden: "hidden" }, { ...memory, updatedAt: "tomorrow" },
    { ...memory, source: { ...source, transcript: "hidden" } }, { ...memory, source: null }, null];
  for (const row of badRows) assert.equal(validProjectMemories([row]), false);
  assert.equal(validProjectMemories([memory, memory]), false);
  assert.deepEqual(normalizeProjects([{ ...project, memories: [memory, memory, ...badRows] }])[0].memories, [memory]);
  const memories = Array.from({ length: PROJECT_MEMORY_LIMIT }, (_, i) => ({ ...memory, id: randomUUID(), text: "Note " + i }));
  assert.equal(validProjectMemories([...memories, memory]), false);
  assert.throws(() => changeProjectMemories({ ...project, memories }, payload(project, add), []), { code: "invalid-input" });
  const future = { ...memory, updatedAt: "9999-12-31T23:59:59.999Z" };
  const next = changeProjectMemories({ ...project, memories: [future] },
    payload(project, { ...add, text: "Second note" }), []);
  assert.ok(validProjectMemories(next));
  assert.deepEqual(normalizeProjects([{ ...project, memories: next }])[0].memories, next);
});

test("sources are revision and project bound and cannot be rebound by edit", () => {
  for (const patch of [{ projectId: "elsewhere" }, { archived: true }, { createdAt: "changed" }, { updatedAt: "changed" }]) {
    assert.throws(() => changeProjectMemories(project, payload(project, { ...add, source }), [{ ...task, ...patch }]),
      { code: "revision-conflict" });
  }
  const existing = { ...project, memories: [memory] };
  for (const bad of [{ ...add, source: null }, { ...add, id: randomUUID() }, { ...add, text: " " },
    { ...add, kind: "wrong" }, { ...add, text: "x".repeat(601) }, { ...add, source, action: "edit", id: memory.id },
    { action: "add", kind: memory.kind, text: memory.text }]) {
    assert.throws(() => changeProjectMemories(existing, payload(existing, bad), [task]), { code: "invalid-input" });
  }
  assert.throws(() => changeProjectMemories({ ...project, archived: true }, payload(project, add), []), { code: "revision-conflict" });
  assert.throws(() => changeProjectMemories(project, { ...payload(project, add), expectedUpdatedAt: "" }, []), { code: "revision-conflict" });
});

test("memory lifecycle checks the current source, preserves identity and rejects forged dates and rebinding", () => {
  const expiresOn = "2032-02-29";
  const old = { ...memory, expiresOn };
  const updatedAt = "2026-04-12T12:00:00.000Z";
  const next = { ...task, updatedAt };
  const change = (row, action, tasks = [next]) => changeProjectMemories({ ...project, memories: [row] },
    payload(project, { id: row.id, ...action }), tasks)[0];
  const disabled = change(old, { action: "disable" });
  assert.equal(disabled.updatedAt, disabled.disabledAt);
  assert.ok(validProjectMemories([disabled]));
  const edit = { action: "edit", kind: "lesson", text: "Recheck in print." };
  const edited = change(disabled, edit);
  assert.equal(edited.disabledAt, disabled.disabledAt);
  assert.equal(edited.expiresOn, expiresOn);
  assert.deepEqual(edited.source, source);
  for (const patch of [{ expiresOn: "" }, { expiresOn: null }, { expiresOn: "2031-02-29" },
    { disabledAt: true }, { disabledAt: "9999-12-31T23:59:59.999Z" }, { disabledAt: null }]) {
    assert.equal(validProjectMemories([{ ...disabled, ...patch }]), false);
  }
  for (const patch of [{ expiresOn: "" }, { expiresOn: "2031-02-29" }, { disabledAt: null }, { action: "review" }]) {
    assert.throws(() => change(edited, { ...edit, ...patch }), { code: "invalid-input" });
  }
  const review = { ...edit, action: "review", source: { ...source, updatedAt }, expiresOn: null };
  for (const patch of [{ updatedAt: time }, { projectId: "other" }, { archived: true }]) {
    assert.throws(() => change(edited, review, [{ ...next, ...patch }]), { code: "revision-conflict" });
  }
  const replacement = { ...next, createdAt: updatedAt };
  assert.throws(() => change(edited, { ...review, source: { ...review.source, createdAt: updatedAt } }, [replacement]),
    { code: "revision-conflict" });
  const restored = change(edited, review);
  assert.equal(restored.id, memory.id);
  assert.equal(restored.createdAt, memory.createdAt);
  assert.equal(restored.disabledAt, undefined);
  assert.equal(restored.expiresOn, undefined);
  assert.deepEqual(restored.source, review.source);
  const detach = { ...edit, action: "detach" };
  assert.throws(() => change(edited, detach), { code: "revision-conflict" });
  for (const patch of [{ archived: true }, { projectId: "other" }]) {
    assert.throws(() => change(edited, detach, [{ ...next, ...patch }]), { code: "revision-conflict" });
  }
  assert.equal(change(edited, detach, []).source, undefined);
  const manual = change(edited, detach, [replacement]);
  assert.equal(manual.source, undefined);
  assert.equal(manual.disabledAt, undefined);
  assert.equal(manual.expiresOn, expiresOn);
  assert.ok(validProjectMemories([manual]));
});

test("DSH writes preserve reviewed source identity across restart, ordinary edits and explicit removal", async t => {
  const f = cardFixture({ createStore, createEmptyState, createKanbanService }, 0);
  t.after(f.dispose);
  const run = async (op, body, status = 200) => {
    const result = await f.command(op, body);
    assert.equal(result.status, status, result.data.message);
    return result.data.data;
  };
  const created = await run("project.create", { name: "Trial" });
  const card = await run("task.create", { title: "Review", projectId: created.id });
  const link = { taskId: card.id, createdAt: card.createdAt, updatedAt: card.updatedAt };
  const saved = await run("project.update", payload(created, { ...add, source: link }));
  assert.deepEqual(saved.memories[0].source, link);
  await run("project.update", payload(created, add), 409);
  await run("project.update", { id: created.id, patch: { memory: add } }, 400);
  await run("project.update", { id: created.id, patch: { name: "New name" } });
  f.restart();
  const reloaded = (await f.board()).data.projects[0];
  assert.equal(reloaded.name, "New name");
  assert.deepEqual(reloaded.memories, saved.memories);
  const id = saved.memories[0].id;
  const edited = await run("project.update", payload(reloaded, { action: "edit", kind: "lesson", id, text: "Check margins." }));
  assert.equal(edited.memories[0].kind, "lesson");
  assert.equal(edited.memories[0].createdAt, saved.memories[0].createdAt);
  assert.deepEqual(edited.memories[0].source, link);
  const removed = await run("project.update", payload(edited, { action: "remove", id }));
  assert.deepEqual(removed.memories, []);
  assert.equal(f.disk().tasks[0].id, card.id);
});

test("MiniMax memories survive backup restore, and malformed entries cannot silently vanish", async t => {
  const dataDir = mkdtempSync(join(tmpdir(), "sk-memory-"));
  const service = createKanbanService({ runtime: { kind: "standalone", dataDir } });
  t.after(() => { service.stop(); rmSync(dataDir, { recursive: true, force: true }); });
  const run = async (op, body) => {
    const result = await request(service, "/command", { op, payload: body });
    assert.equal(result.status, 200, result.data.message);
    return result.data.data;
  };
  const created = await run("project.create", { name: "Trial" });
  const added = await run("project.update", payload(created, { ...add, expiresOn: "2031-04-12" }));
  const saved = await run("project.update", payload(added, { action: "disable", id: added.memories[0].id }));
  const exported = await request(service, "/export");
  assert.equal(exported.status, 200);
  const portable = portableState(exported.data.state).backup.state;
  assert.deepEqual(portable.projects[0].memories, saved.memories);
  const read = async (route, value, headers = {}) => {
    const req = Readable.from([Buffer.from(JSON.stringify(value))]);
    req.headers = { "content-type": "application/json", ...headers };
    const res = { writeHead(status) { this.status = status; this.headersSent = true; }, end(body) { this.body = JSON.parse(body); } };
    await service.handle(req, res, { method: "POST", route, url: new URL(route, "http://local") });
    return res;
  };
  const corrupted = structuredClone(exported.data);
  corrupted.state.projects[0].memories[0].unexpected = "hidden";
  assert.equal((await read("/backup/preview", corrupted)).status, 400);
  await run("project.update", payload(saved, { action: "remove", id: saved.memories[0].id }));
  const preview = await read("/backup/preview", exported.data);
  assert.equal(preview.status, 200);
  const result = await read("/backup/restore", exported.data, {
    "x-super-kanban-expected-saved-at": preview.body.data.expectedSavedAt,
    "x-super-kanban-backup-hash": preview.body.data.backupHash,
  });
  assert.equal(result.status, 200);
  assert.deepEqual((await request(service, "/state")).data.projects[0].memories, saved.memories);
});

test("switching task source preserves manual edits, and moved or replaced tasks lose their visible link", () => {
  const code = readFileSync(new URL("../client/project-memory.js", import.meta.url), "utf8");
  const { memoryWithSource, memorySourceTask } = vm.runInNewContext(code + "\n;({ memoryWithSource, memorySourceTask })",
    { statusOf: () => "doing", STATUS_META: { doing: { label: "Doing" } }, taskProgressLabel: () => "20%" });
  const initial = memoryWithSource({ text: "" }, { ...task, notes: "a".repeat(900) + "Later notes" });
  assert.ok(initial.text.length <= 600);
  assert.match(initial.text, /Later notes$/);
  const later = memoryWithSource(initial, { ...task, title: "Next", notes: "Revised" });
  assert.match(later.text, /Revised/);
  assert.equal(memoryWithSource({ ...initial, text: "My changes" }, task).text, "My changes");
  assert.equal(memorySourceTask(source, [task], project.id), task);
  assert.equal(memorySourceTask(source, [{ ...task, createdAt: "changed" }], project.id), undefined);
  assert.equal(memorySourceTask(source, [task], "other"), undefined);
});

test("handoff copies only selected text and category in reviewed order, without source metadata", () => {
  const code = readFileSync(new URL("../client/project-memory.js", import.meta.url), "utf8");
  const handoff = vm.runInNewContext(code + "\n;projectMemoryHandoff", { t: label => label });
  const second = { ...memory, id: randomUUID(), kind: "lesson", text: "Check the sample." };
  const hidden = { ...memory, id: randomUUID(), text: "Keep private." };
  const state = { ...project, memories: [memory, second, hidden] };
  const picked = { id: state.id, revision: state.updatedAt, items: [second, memory] };
  assert.equal(handoff(state, null), null);
  assert.equal(handoff(state, { ...picked, items: [] }), null);
  assert.equal(handoff(state, picked), null);
  assert.equal(handoff(state, picked, [{ ...task, updatedAt: "later" }]), null);
  const output = handoff(state, picked, [task]);
  assert.equal(output, "[经验] Check the sample.\n\n[决定] Keep the first draft.");
  for (const privateField of [task.id, project.id, memory.id, project.name, source.updatedAt, hidden.text]) {
    assert.ok(!output.includes(privateField));
  }
});

test("a pending handoff fails closed on replacement, deleted or edited rows and cross-project refreshes", () => {
  const code = readFileSync(new URL("../client/project-memory.js", import.meta.url), "utf8");
  const handoff = vm.runInNewContext(code + "\n;projectMemoryHandoff", { t: label => label });
  const second = { ...memory, id: randomUUID(), kind: "lesson", text: "Check the sample." };
  const state = { ...project, memories: [memory, second] };
  const picked = { id: state.id, revision: state.updatedAt, items: [memory, second] };
  for (const incompatible of [
    null, { ...state, id: randomUUID() }, { ...state, updatedAt: "other" }, { ...state, memories: [memory] },
    ...[{ id: randomUUID() }, { text: "changed" }, { kind: "decision" }, { createdAt: "new" }, { updatedAt: "old" }]
      .map(patch => ({ ...state, memories: [memory, { ...second, ...patch }] })),
  ]) assert.equal(handoff(incompatible, picked, [task]), null);
  assert.equal(handoff(state, { ...picked, items: [memory, memory] }, [task]), null);
});
