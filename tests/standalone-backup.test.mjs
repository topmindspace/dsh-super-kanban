import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { createKanbanService } from "../server/service.mjs";
import { BACKUP_FILE_LIMIT } from "../server/backup-file.mjs";
import { createEmptyState, HISTORY_LIMIT, rolloverUsage } from "../server/store.mjs";
import { currentAcceptanceReceipt } from "../server/acceptance.mjs";
import { board } from "./helpers/package-fixture.mjs";

function fixture(t) {
  const dataDir = fs.mkdtempSync(join(tmpdir(), "kanban-local-backup-"));
  const open = () => createKanbanService({ runtime: { kind: "standalone", dataDir } });
  let service = open();
  const dir = join(dataDir, "super-kanban");
  const state = join(dir, "state.json");
  t.after(() => {
    try { service.stop(); } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
  });
  async function send(route, body, headers = {}) {
    const data = typeof body === "string" ? body : JSON.stringify(body);
    const req = Readable.from(data === undefined ? [] : [Buffer.from(data)]);
    req.headers = { "content-type": "application/json", ...headers };
    const res = {
      writeHead(code) { this.status = code; this.headersSent = true; },
      end(text) { this.text = text; this.body = JSON.parse(text); },
    };
    await service.handle(req, res, { method: data === undefined ? "GET" : "POST", route, url: new URL(route, "http://local") });
    return res;
  }
  async function run(op, payload = {}) {
    const result = await send(op.startsWith("backup.") ? "/backup" : "/command", { op, payload });
    assert.equal(result.status, 200, op + " " + (result.body.message || ""));
    return result.body.data;
  }
  const download = async () => {
    const result = await send("/export");
    assert.equal(result.status, 200, result.body.message);
    return result;
  };
  const preview = async file => {
    const result = await send("/backup/preview", file);
    assert.equal(result.status, 200, result.body.message);
    return result.body.data;
  };
  const restart = () => { service.stop(); service = open(); };
  return { run, send, download, preview, restart, state, pointsDir: join(dir, "backups"), disk: () => fs.readFileSync(state, "utf8") };
}

const headers = preview => ({
  "x-super-kanban-expected-saved-at": preview.expectedSavedAt,
  "x-super-kanban-backup-hash": preview.backupHash,
});

async function replace(f, file) {
  const result = await f.send("/backup/restore", file, headers(await f.preview(file)));
  assert.equal(result.status, 200, result.body.message);
}

async function recover(f, id) {
  const entries = (await f.send("/state")).body.maintenance.recovery;
  const receipt = entries.find(entry => entry.id === id);
  assert.ok(receipt);
  return f.run("task.restoreReviewed", receipt);
}

async function populate(f, capture = {}) {
  const project = await f.run("project.create", { name: "Release", requestId: randomUUID() });
  const id = (await f.run("task.create", { title: "Plan", requestId: randomUUID(), projectId: project.id,
    goal: "Prepare", acceptanceCriteria: "Approved", tags: ["launch"], ...capture })).id;
  await f.run("task.issue", { id, text: "Review" });
  const next = await f.run("task.addSubtask", { id, text: "Verify" });
  await f.run("task.toggleSubtask", { id, subtaskId: next.subtasks[0].id, done: true });
  await f.run("task.confirmCompleted", { id });
  const source = await f.run("task.create", { title: "Merge", notes: "Shared notes" });
  await f.run("task.merge", { id, sourceId: source.id });
  const idea = await f.run("idea.add", { text: "Follow-up" });
  const card = await f.run("idea.promote", { id: idea.id, expectedUpdatedAt: idea.updatedAt });
  await f.run("task.relate", { id, type: "related", taskId: card.id });
  await f.run("task.delete", { id: card.id });
  return id;
}

// 0.2.1 and 0.2.2 only accept the original manual task shape, including
// recovery snapshots. Check the actual disk and file representations.
function checkCompatibleReceipt(row) {
  assert.ok(row.acceptedAt);
  for (const name of ["acceptedScope", "acceptedStatusReleased", "ignoredScope", "scopeProposal"])
    assert.equal(Object.hasOwn(row, name), false, name);
  assert.ok(row.lockedFields.length <= 20 && row.lockedFields.every(field => field.length <= 32));
  assert.equal(row.lockedFields.filter(field => field.startsWith("accept:")).length, 2);
}

test("MiniMax JSON, disk and restore points preserve scope through rollback, merge and deletion", async t => {
  const f = fixture(t);
  const id = await populate(f);
  const source = await f.run("task.create", { title: "Second" });
  await f.run("task.accept", { id: source.id });
  await f.run("task.delete", { id: source.id });
  const check = state => {
    checkCompatibleReceipt(state.tasks.find(row => row.id === id));
    checkCompatibleReceipt(state.recovery.find(row => row.kind === "merge").beforeTarget);
    checkCompatibleReceipt(state.recovery.find(row => row.task.id === source.id).task);
  };
  check(JSON.parse(f.disk()));
  const file = (await f.download()).body;
  check(file.state);
  await replace(f, file);
  const [point] = await f.run("backup.points");
  check(JSON.parse(fs.readFileSync(join(f.pointsDir, point.id))).state);
  const input = { restorePointId: point.id };
  const { expectedSavedAt, backupHash } = await f.run("backup.preview", input);
  await f.run("backup.restore", { ...input, expectedSavedAt, backupHash });
  f.restart();
  const task = (await f.send("/state")).body.tasks.find(row => row.id === id);
  assert.ok(currentAcceptanceReceipt(task));
  assert.deepEqual(task.lockedFields.sort(), ["status", "tags"]);
  await recover(f, source.id);
  assert.ok(currentAcceptanceReceipt((await f.send("/state")).body.tasks.find(row => row.id === source.id)));
});

test("MiniMax full packages keep the local receipt while migration and sync rebuild it from portable work", async t => {
  const src = board(t), dst = board(t);
  const { id } = await src.cmd("task.create", { title: "Approved", goal: "Ship a print" });
  const original = await src.cmd("task.accept", { id });
  const pack = await src.pack("full");
  const start = 16 + pack.readUInt32BE(8);
  checkCompatibleReceipt(JSON.parse(pack.subarray(start, start + pack.readUInt32BE(12))).state.tasks[0]);
  await dst.restore(pack, await dst.preview(pack));
  dst.restart();
  assert.equal(currentAcceptanceReceipt((await dst.call("/state")).tasks[0])?.at, original.acceptedAt);
  for (const mode of ["migrate", "sync"]) {
    const transfer = await src.pack(mode);
    assert.equal(transfer.includes("accept:"), false);
    assert.equal(transfer.includes("acceptedScope"), false);
    const peer = board(t, "dsh");
    await peer.restore(transfer, await peer.preview(transfer));
    const task = JSON.parse(fs.readFileSync(peer.disk)).tasks[0];
    assert.equal(task.acceptedScope, original.acceptedScope);
    assert.equal(task.acceptedAt, original.acceptedAt);
  }
});

for (const field of ["goal", "title", "acceptanceCriteria", "nextSteps", "subtasks"]) {
  test("MiniMax rechecks a legacy rewrite after history rotation for " + field, async t => {
    const f = fixture(t);
    const { id } = await f.run("task.create", { title: "Original", goal: field === "title" ? "" : "Report" });
    const accepted = await f.run("task.accept", { id });
    for (let i = 0; i <= HISTORY_LIMIT; i++) await f.run("task.update", { id, patch: { notes: "Round " + i } });
    f.restart();
    assert.equal(currentAcceptanceReceipt((await f.send("/state")).body.tasks[0])?.at, accepted.acceptedAt);
    const state = JSON.parse(f.disk()), row = state.tasks[0];
    assert.equal(row.history.some(e => e.action === "accept"), false);
    // Simulate a previous release round-tripping only known fields, then
    // changing work without noticing the obsolete confirmation.
    delete row.acceptedScope;
    if (field === "goal") row.goal.text = "Edited";
    else if (field === "subtasks") row.subtasks.push({ id: "new", text: "Check", source: "manual", done: false });
    else row[field] = field === "nextSteps" ? ["More work"] : "Edited";
    fs.writeFileSync(f.state, JSON.stringify(state));
    f.restart();
    const changed = (await f.send("/state")).body.tasks[0];
    assert.equal(currentAcceptanceReceipt(changed), null);
    assert.equal(changed.needsAcceptanceReview, true);
    assert.equal(changed.acceptedAt, undefined);
    assert.deepEqual(changed.lockedFields, ["status"]);
  });
}

test("a partial, duplicated or malformed scope is never rebound as an unversioned acceptance", async t => {
  const f = fixture(t);
  const { id } = await f.run("task.create", { title: "Original", tags: ["kept"] });
  const original = await f.run("task.accept", { id });
  const file = (await f.download()).body, disk = JSON.parse(f.disk());
  const mutations = [
    row => row.lockedFields.pop(),
    row => row.lockedFields.push(row.lockedFields.at(-1)),
    row => { row.lockedFields[row.lockedFields.length - 1] = "accept:1b:!"; },
    row => { row.lockedFields[row.lockedFields.length - 1] = "accept:1b:" + "x".repeat(21); },
    row => { row.acceptedScope = original.acceptedScope; },
  ];
  for (const edit of mutations) {
    const malformed = structuredClone(file);
    edit(malformed.state.tasks[0]);
    assert.equal((await f.send("/backup/preview", malformed)).status, 400);
    const state = structuredClone(disk);
    edit(state.tasks[0]);
    fs.writeFileSync(f.state, JSON.stringify(state));
    f.restart();
    const row = (await f.send("/state")).body.tasks[0];
    assert.equal(currentAcceptanceReceipt(row), null);
    assert.equal(row.needsAcceptanceReview, true);
    assert.deepEqual(row.lockedFields, ["tags", "status"]);
  }
});

test("pre-release scope digests migrate on the next save without discarding legacy locks", async t => {
  const f = fixture(t);
  const { id } = await f.run("task.create", { title: "Original" });
  const accepted = await f.run("task.accept", { id });
  const file = (await f.download()).body, task = file.state.tasks[0];
  task.acceptedScope = accepted.acceptedScope;
  task.lockedFields = ["status", ...Array.from({ length: 19 }, (_, i) => "legacy-" + i)];
  await replace(f, file);
  f.restart();
  const row = (await f.download()).body.state.tasks[0];
  assert.deepEqual(row.lockedFields, task.lockedFields);
  assert.equal(row.acceptedScope, accepted.acceptedScope);
  assert.equal(row.acceptedAt, accepted.acceptedAt);
  task.lockedFields = ["status"];
  await replace(f, file);
  checkCompatibleReceipt(JSON.parse(f.disk()).tasks[0]);
  assert.equal((await f.send("/state")).body.tasks[0].acceptedScope, accepted.acceptedScope);
});

test("explicitly unlocking a MiniMax card leaves the scope bound without exposing native unlock state", async t => {
  const f = fixture(t);
  const { id } = await f.run("task.create", { title: "Draft" });
  const original = await f.run("task.accept", { id });
  f.restart();
  const unlocked = await f.run("task.unlock", { id });
  assert.deepEqual(unlocked.lockedFields, []);
  assert.equal(unlocked.acceptedAt, original.acceptedAt);
  const file = (await f.download()).body;
  checkCompatibleReceipt(file.state.tasks[0]);
  await replace(f, file);
  const edited = await f.run("task.update", { id, patch: { title: "Booklet" } });
  assert.equal(edited.needsAcceptanceReview, true);
  assert.deepEqual((await f.download()).body.state.tasks[0].lockedFields, []);
});

test("portable MiniMax files round-trip manual content and inert capture receipts with byte and revision checks", async t => {
  const f = fixture(t);
  const capture = { captureKey: "e".repeat(64), captureStamp: 7, reportedFiles: ["notes/验收.txt", "https://example.invalid/demo"] };
  const id = await populate(f, capture);
  const { text, body } = await f.download();
  assert.equal(body.format, "super-kanban/minimax-v1");
  assert.deepEqual(Object.keys(body.state).sort(), ["deletedLog", "ideas", "projects", "recovery", "tasks", "version"]);
  assert.deepEqual(body.sessions, []);
  const before = f.disk();
  const preview = await f.preview(text);
  assert.equal(preview.backupHash, createHash("sha256").update(text).digest("hex"));
  assert.equal(f.disk(), before);
  assert.equal((await f.send("/backup/restore", text + "\n", headers(preview))).status, 409);
  await f.run("task.create", { title: "After export" });
  assert.equal((await f.send("/backup/restore", text, headers(preview))).status, 409);
  assert.deepEqual(await f.run("backup.points"), []);
  const current = await f.preview(text);
  assert.deepEqual([current.current, current.incoming, current.incomingProjects, current.incomingIdeas], [2, 1, 1, 1]);
  assert.deepEqual([current.currentRecovery, current.incomingRecovery], [2, 2]);
  assert.equal((await f.send("/backup/restore", text, headers(current))).status, 200);
  const after = JSON.parse(f.disk());
  assert.equal(after.tasks.length, 1);
  assert.equal(after.tasks[0].id, id);
  assert.equal(after.tasks[0].createdAt, body.state.tasks[0].createdAt);
  assert.notEqual(after.tasks[0].updatedAt, body.state.tasks[0].updatedAt);
  assert.ok(after.tasks[0].acceptedAt);
  for (const [key, value] of Object.entries(capture)) assert.deepEqual(after.tasks[0][key], value);
  assert.equal(after.recovery.length, 2);
  assert.equal(after.settings.model, "");
  assert.equal(after.settings.autoScan, false);
  assert.equal(after.settings.jobReceipts, undefined);
  const [point] = await f.run("backup.points");
  const restorePointId = point.id;
  const review = await f.run("backup.preview", { restorePointId });
  assert.equal(review.incoming, 2);
  const { expectedSavedAt, backupHash } = review;
  await f.run("backup.restore", { restorePointId, expectedSavedAt, backupHash });
  assert.equal(JSON.parse(f.disk()).tasks[1].title, "After export");
  assert.equal((await f.run("backup.points")).length, 2);
});

function legacyFile(file) {
  const state = { ...createEmptyState(), ...file.state };
  for (const key of ["savedAt", "reviewSeen", "reviewDeferred", "scanHistory"]) delete state[key];
  Object.assign(state.settings, { autoScan: false, model: "" });
  state.usage = rolloverUsage(state.usage);
  state.stats = { activeSessions: 0, aiAnalyzed: 0, total: state.tasks.length };
  return { ok: true, generatedAt: file.generatedAt, state, sessions: [] };
}

test("manual updates cannot write issue, milestone or unlock history that blocks a later export", async t => {
  const f = fixture(t);
  const { id } = await f.run("task.create", { title: "Review", tags: ["important"] });
  for (const field of ["issues", "milestones"]) {
    const item = { id: "m".repeat(200), text: "review", sessionId: "" };
    const updated = await f.run("task.update", { id, patch: { [field]: [item] } });
    assert.equal(updated[field][0].sessionId, null);
    const original = f.disk();
    for (const [change, status] of [[{ id: item.id + "x" }, 400], [{ sessionId: "forbidden" }, 403]]) {
      const invalid = await f.send("/command", { op: "task.update",
        payload: { id, patch: { title: "should roll back", [field]: [{ ...item, ...change }] } } });
      assert.equal(invalid.status, status);
      assert.equal(f.disk(), original);
    }
  }
  await f.run("task.unlock", { id, fields: Array(300).fill("tags") });
  const file = (await f.download()).body;
  assert.equal(file.state.tasks[0].history.at(-1).note.match(/tags/g).length, 1);
  await replace(f, file);
  const old = legacyFile(file);
  for (const field of ["issues", "milestones"]) old.state.tasks[0][field][0].sessionId = "";
  await replace(f, old);
  f.restart();
  await f.preview((await f.download()).text);
  old.state.tasks[0].milestones[0].sessionId = "not-empty";
  assert.equal((await f.send("/backup/preview", old)).status, 400);
});

test("merging sparse manual cards is exportable immediately and after reload", async t => {
  const f = fixture(t);
  const target = await f.run("task.create", { title: "Target" });
  const source = await f.run("task.create", { title: "Legacy source" });
  const old = legacyFile((await f.download()).body);
  delete old.state.tasks[1].primarySessionId;
  delete old.state.tasks[0].archived;
  await replace(f, old);
  await f.run("task.archive", { id: target.id });
  await f.run("task.archive", { id: target.id, archived: false });
  await f.run("task.merge", { id: target.id, sourceId: source.id });
  const immediate = (await f.download()).body;
  await f.preview(immediate);
  f.restart();
  assert.deepEqual((await f.download()).body.state, immediate.state);
  await replace(f, immediate);
  await recover(f, source.id);
  assert.equal((await f.download()).body.state.tasks.length, 2);
});

test("nested merges, capture ownership, long manual history and partial batch recovery survive files and points", async t => {
  const f = fixture(t);
  const capture = { captureKey: "b".repeat(64), captureStamp: 12, captureReview: true, reportedFiles: ["out/checklist.md"] };
  const { id } = await f.run("task.create", { ...capture, title: "Delivery", status: "in_progress" });
  const b = (await f.run("task.create", { title: "Second" })).id;
  const c = (await f.run("task.create", { title: "Third" })).id;
  await f.run("task.merge", { id: b, sourceId: id });
  await f.run("task.merge", { id: c, sourceId: b });
  await replace(f, (await f.download()).text);
  f.restart();
  await recover(f, b);
  await recover(f, id);
  const cards = () => JSON.parse(f.disk()).tasks;
  const delivery = () => cards().find(row => row.id === id);
  assert.deepEqual(cards().filter(row => row.captureKey).map(row => row.id), [id]);
  assert.equal(delivery().attention, "acceptance");
  assert.deepEqual(delivery().reportedFiles, capture.reportedFiles);
  for (const status of ["backlog", "in_progress", "blocked", "done"]) {
    await f.run("task.move", { id, status });
    await f.run("task.archive", { id });
    await f.run("task.archive", { id, archived: false });
    await f.preview((await f.download()).text);
  }
  await f.run("task.confirmCompleted", { id });
  const acceptedAt = delivery().acceptedAt;
  assert.ok(acceptedAt);
  for (let progress = 1; progress <= 24; progress++) await f.run("task.update", { id, patch: { progress } });
  assert.ok(delivery().history.every(entry => entry.kind === "progress"));
  await f.run("task.relate", { id, type: "depends_on", taskId: b });
  await f.run("task.relate", { id: b, type: "parent", taskId: c });
  await f.run("task.batch", { ids: [id, b, c], delete: true });
  await recover(f, b);
  assert.equal(cards().length, 1);
  await replace(f, (await f.download()).text);
  f.restart();
  await recover(f, id);
  await recover(f, c);
  assert.equal(delivery().acceptedAt, acceptedAt);
  assert.deepEqual(delivery().relations, [{ type: "depends_on", taskId: b }]);
  assert.deepEqual(cards().find(row => row.id === b).relations, [{ type: "parent", taskId: c }]);
  for (const point of await f.run("backup.points")) await f.run("backup.preview", { restorePointId: point.id });
  await f.preview((await f.download()).text);
});

test("only the untagged manual MiniMax envelope is accepted as a legacy backup", async t => {
  const f = fixture(t);
  await populate(f);
  const old = legacyFile((await f.download()).body);
  const review = await f.preview(old);
  assert.equal((await f.send("/backup/restore", old, headers(review))).status, 200);
  const disk = f.disk();
  for (const change of [
    file => { file.sessions.push({ id: "not-imported" }); },
    file => { file.state.settings.autoScan = true; },
    file => { file.state.settings.aiEnabled = true; },
    file => { file.state.settings.jobReceipts = true; },
    file => { file.state.settings.model = "deepseek-flash"; },
    file => { file.state.settings.aiProvider = "provider"; },
    file => { file.state.localSources.push({ directory: "/private" }); },
    file => { file.state.tasks[0].reportedFiles = ["file"]; },
    file => { file.state.workspaces.push({ id: "private" }); },
    file => { file.state.scan.state = "running"; },
    file => { file.state.reviewSeen = {}; },
    file => { file.state.tasks[0].sessions.push({ id: "untrusted" }); },
  ]) {
    const file = structuredClone(old);
    change(file);
    assert.equal((await f.send("/backup/preview", file)).status, 400, String(change));
  }
  assert.equal(f.disk(), disk);
});

test("host links, commands, unsafe nested snapshots and conflicting capture records never reach the store", async t => {
  const f = fixture(t);
  await populate(f);
  const { body } = await f.download();
  const before = f.disk();
  const preview = await f.preview(body);
  for (const change of [
    file => { file.format = "unknown"; },
    file => { file.op = "scan.start"; },
    file => { file.state.settings = { autoScan: true }; },
    file => { file.state.projects[0].workspaceId = "external"; },
    file => { file.state.ideas[0].command = "example"; },
    file => { file.state.tasks[0].origin = "auto"; },
    file => { file.state.tasks[0].captureKey = "a".repeat(64); },
    file => { file.state.tasks[0].captureStamp = 10; },
    file => { file.state.tasks[0].reportedFiles = ["a\nb"]; },
    file => { file.state.tasks[0].reportedFiles = ["x".repeat(513)]; },
    file => { file.state.tasks[0].reportedFiles = Array(25).fill("entry"); },
    file => {
      Object.assign(file.state.tasks[0], { captureKey: "a".repeat(64), captureStamp: 1 });
      file.state.tasks.push({ ...file.state.tasks[0], id: "t_" + randomUUID() });
    },
    file => { file.state.tasks[0].issues[0].sessionId = "hidden"; },
    file => { file.state.tasks[0].subtasks[0].otherTodoSources = [{ sessionId: "hidden" }]; },
    file => { file.state.tasks[0].history[0].command = "untrusted"; },
    file => { file.state.tasks[0].goal.text = { command: "untrusted" }; },
    file => { file.state.tasks[0].artifacts.push({ absPath: "/private" }); },
    file => { file.state.tasks[0].externalRefs = [{ sessionId: "irrelevant" }]; },
    file => { file.state.tasks[0].localFiles = [{ id: "hidden" }]; },
    file => { file.state.recovery[0].beforeTarget.primarySessionId = "hidden"; },
    file => { file.state.recovery[1].task.sessionContext = { sessionId: "hidden" }; },
    file => { file.state.recovery[1].removedRelations[0].links[0].command = "hidden"; },
    file => { file.state.deletedLog[0].sessionIds.push("hidden"); },
    file => { file.state.tasks[0].relations = [{ type: "parent", taskId: "t_" + randomUUID() }]; },
  ]) {
    const file = structuredClone(body);
    change(file);
    assert.equal((await f.send("/backup/preview", file)).status, 400, String(change));
    assert.equal((await f.send("/backup/restore", file, headers(preview))).status, 400, String(change));
  }
  assert.equal((await f.send("/backup/preview", "{")).status, 400);
  const tooLarge = await f.send("/backup/preview", "", { "content-length": String(BACKUP_FILE_LIMIT + 1) });
  assert.equal(tooLarge.status, 413);
  assert.doesNotMatch(tooLarge.body.message, /DSH/);
  for (const op of ["task.create", "backup.preview", "backup.restore"]) {
    assert.equal((await f.send("/backup", { op, payload: { backup: body } })).status, 403);
  }
  assert.equal((await f.send("/backup", { op: "backup.preview", payload: { restorePointId: "../state.json" } })).status, 400);
  assert.equal(f.disk(), before);
  assert.deepEqual(await f.run("backup.points"), []);
});

test("a failed local replacement rolls back and linked or tampered recovery points stay unusable", async t => {
  const f = fixture(t);
  const { text } = await f.download();
  await f.run("task.create", { title: "Survivor" });
  const before = f.disk();
  const preview = await f.preview(text);
  const rename = fs.renameSync;
  const fail = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === f.state) throw new Error("simulated disk failure");
    return rename(from, to);
  });
  try { assert.equal((await f.send("/backup/restore", text, headers(preview))).status, 503); }
  finally { fail.mock.restore(); }
  assert.equal(f.disk(), before);
  assert.equal((await f.download()).body.state.tasks[0].title, "Survivor");
  const [point] = await f.run("backup.points");
  const target = join(f.pointsDir, point.id);
  const external = join(f.pointsDir, "linked.json");
  fs.linkSync(target, external);
  assert.deepEqual(await f.run("backup.points"), []);
  fs.unlinkSync(external);
  const saved = JSON.parse(fs.readFileSync(target, "utf8"));
  saved.state.tasks[0].title = "Changed outside the board";
  fs.writeFileSync(target, JSON.stringify(saved));
  assert.equal((await f.send("/backup", { op: "backup.preview", payload: { restorePointId: point.id } })).status, 400);
  assert.equal(f.disk(), before);
});

test("portable MiniMax snapshots preserve all chat receipts and reject malformed or overlapping secondary owners", async t => {
  const f = fixture(t);
  const primary = { captureKey: "3".repeat(64), captureStamp: 40 };
  const extra = { captureKey: "5".repeat(64), captureStamp: 22 };
  const card = await f.run("task.create", { title: "Combined", ...primary });
  const saved = await f.run("task.update", { id: card.id, expectedUpdatedAt: card.updatedAt, patch: { ...extra, appendCapture: true } });
  await f.run("task.create", { title: "Unrelated" });
  const { body } = await f.download();
  for (const mutate of [
    (a, b) => Object.assign(b, extra),
    a => { a.captureLinks[0].key = primary.captureKey; },
    a => { a.captureLinks[0].key = "private-session"; },
    a => { a.captureLinks[0].stamp = -5; },
    a => { a.captureLinks[0].sessionId = "raw"; },
    a => { delete a.captureKey; delete a.captureStamp; },
    a => { a.captureLinks = []; },
    a => { a.captureLinks.push(a.captureLinks[0]); },
  ]) {
    const file = structuredClone(body);
    mutate(...file.state.tasks);
    assert.equal((await f.send("/backup/preview", file)).status, 400);
  }
  await f.run("task.delete", { id: card.id });
  await replace(f, body);
  f.restart();
  assert.deepEqual((await f.download()).body.state.tasks[0].captureLinks, saved.captureLinks);
  assert.deepEqual(saved.captureLinks, [{ key: extra.captureKey, stamp: extra.captureStamp }]);
});
