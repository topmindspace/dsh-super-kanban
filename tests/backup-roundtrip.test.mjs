import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { createHash } from "node:crypto";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { BACKUP_FILE_LIMIT, encodeBackupFile, FILE_DIGEST, readBackupFile } from "../server/backup-file.mjs";

const MiB = 1024 ** 2;
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const asRequest = (parts, headers = {}) => Object.assign(Readable.from(parts), { headers });

function fixture(t, state = createEmptyState()) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-backup-roundtrip-"));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const store = createStore({ dshHome: home });
  store.saveState(state);
  const service = createKanbanService({ ctx: { logger: { warn() {}, info() {} } } });
  t.after(() => {
    try { service.stop(); } finally {
      if (previous === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = previous;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
  async function send(route, body, headers = {}, reqOverride) {
    const request = reqOverride || asRequest(body === undefined ? [] : [body], { "content-type": "application/json", ...headers });
    const result = { status: 0, headers: {}, text: "" };
    const response = {
      writeHead(code, head) { this.headersSent = true; result.status = code; result.headers = head; },
      end(chunk) { result.text = String(chunk || ""); },
    };
    await service.handle(request, response, { route, url: new URL(route, "http://test.local"), method: body === undefined && !reqOverride ? "GET" : "POST" });
    return result;
  }
  const command = (op, payload) => send("/command", JSON.stringify({ op, payload }));
  const disk = () => JSON.parse(fs.readFileSync(store.stateFile, "utf8"));
  return { store, disk, send, command };
}

const confirm = (preview) => ({
  "x-super-kanban-expected-saved-at": preview.expectedSavedAt,
  "x-super-kanban-backup-hash": preview.backupHash,
  ...(preview.consentHash && { "x-super-kanban-consent-hash": preview.consentHash }),
});

test("raw JSON keeps the byte digest and binds workspace grants even when counts do not change", async t => {
  const state = createEmptyState();
  state.settings.autoScan = false;
  const directory = path.resolve("synthetic");
  state.localSources = ["a", "b"].map(id => ({ scope: "ws:" + id, directory,
    tool: "opencode", autoImport: true, autoImportSince: 1, ignored: [] }));
  const { send, store } = fixture(t, state);
  const write = id => fs.writeFileSync(path.join(store.dir, "..", "workspace.json"), JSON.stringify({
    global: { workspaceIds: [id] }, tables: { workspaces: { [id]: { path: directory, sessionIds: [] } } },
  }));
  const file = (await send("/export")).text + "\n ";
  const preview = async () => JSON.parse((await send("/backup/preview", file)).text).data;
  write("a");
  const first = await preview();
  assert.equal(first.backupHash, sha256(file));
  assert.equal(first.consent.autoImports, 1);
  write("b");
  const next = await preview();
  assert.deepEqual(next.consent, first.consent);
  assert.notEqual(first.consentHash, next.consentHash);
  assert.equal((await send("/backup/restore", file, confirm(first))).status, 409);
  assert.equal((await send("/backup/restore", file, confirm({ ...next, consentHash: undefined }))).status, 409);
  assert.equal((await send("/backup/restore", file, confirm(next))).status, 200);
});

test("a reviewed restore cannot silently discard a manual checklist, field locks or recovery entries", async t => {
  const f = fixture(t);
  await f.command("task.create", { title: "Keep" });
  const saved = f.disk();
  for (const key of ["subtasks", "lockedFields", "recovery"]) {
    const backup = JSON.parse((await f.send("/export")).text);
    if (key === "recovery") backup.state.recovery = [{ kind: "delete", task: null }];
    else backup.state.tasks[0][key] = { unexpected: true };
    const preview = await f.send("/backup/preview", JSON.stringify(backup));
    assert.equal(preview.status, 400, key);
    assert.deepEqual(f.disk(), saved);
  }
});

test("UTF-8 file boundary is inclusive for both download and upload, including a BOM from legacy editors", async () => {
  assert.equal(BACKUP_FILE_LIMIT, 64 * MiB);
  const envelope = { state: { tasks: [{ title: "猫😺", notes: "换行\n和引号\"" }], settings: {} }, sessions: [] };
  const expected = JSON.stringify(envelope);
  const boundary = Buffer.byteLength(expected);
  assert.ok(boundary > expected.length);
  assert.deepEqual(encodeBackupFile(envelope, boundary), { text: expected, bytes: boundary });
  assert.throws(() => encodeBackupFile(envelope, boundary - 1), { code: "backup-too-large" });
  const decoded = await readBackupFile(asRequest([Buffer.from(expected)]), boundary);
  assert.deepEqual(decoded.backup, envelope);
  assert.equal(decoded[FILE_DIGEST], sha256(expected));
  await assert.rejects(readBackupFile(asRequest([Buffer.from(expected)]), boundary - 1), { code: "backup-too-large" });
  const bom = "\ufeff" + expected;
  assert.deepEqual((await readBackupFile(asRequest([Buffer.from(bom)]))).backup, envelope);
});

test("large persisted board: exact exported bytes preview and restore, and pre-restore data survives in a recovery point", async (t) => {
  const state = createEmptyState();
  const notes = "新".repeat(3700);
  state.tasks = Array.from({ length: 1540 }, (_, i) => ({
    id: `t${i}`, title: `card ${i}`, notes, origin: "manual", status: "backlog",
  }));
  state.reviewSeen = { completedTurn: 17 };
  state.reviewDeferred = { dismissedTurn: Date.now() };
  state.scanHistory = [{ scan: { startedAt: new Date().toISOString(), state: "idle" }, createdIds: ["t0"], updatedIds: [], failures: [] }];
  const { send, command, disk, store } = fixture(t, state);
  const download = await send("/export");
  assert.equal(download.status, 200);
  assert.ok(Buffer.byteLength(download.text) > 16 * MiB);
  assert.equal(+download.headers["Content-Length"], Buffer.byteLength(download.text));
  assert.equal((await command("task.create", { title: "after export" })).status, 200);
  const preRestore = sha256(fs.readFileSync(store.stateFile));
  const read = await send("/backup/preview", download.text);
  assert.equal(read.status, 200, read.text);
  const preview = JSON.parse(read.text).data;
  assert.equal(preview.incoming, 1540);
  assert.equal(preview.current, 1541);
  assert.equal(preview.backupHash, sha256(download.text));
  assert.equal(sha256(fs.readFileSync(store.stateFile)), preRestore, "preview did not persist");
  const tampered = await send("/backup/restore", download.text + "\n", confirm(preview));
  assert.equal(tampered.status, 409, tampered.text);
  assert.equal(sha256(fs.readFileSync(store.stateFile)), preRestore);
  assert.equal(store.listRestorePoints().length, 0, "invalid confirmation does not create a restore point");
  const restored = await send("/backup/restore", download.text, confirm(preview));
  assert.equal(restored.status, 200, restored.text);
  const after = disk();
  assert.equal(after.tasks.length, 1540);
  assert.ok(after.tasks.every((task, i) => task.id === `t${i}` && task.notes === notes));
  const portableState = JSON.parse(download.text).state;
  for (const privateField of ["reviewSeen", "reviewDeferred", "scanHistory"]) assert.ok(!Object.hasOwn(portableState, privateField));
  const points = store.listRestorePoints();
  assert.equal(points.length, 1);
  assert.equal(store.readRestorePoint(points[0].id).tasks.at(-1).title, "after export");
});

test("rejected uploads never replace the board; parallel previews release the file slot", async (t) => {
  const { send, command, store } = fixture(t);
  const original = fs.readFileSync(store.stateFile);
  assert.equal((await send("/backup/preview", "{")).status, 400);
  assert.equal((await send("/backup/preview", "{}", { "content-type": "text/plain" })).status, 400);
  const oversized = await send("/backup/preview", "", { "content-length": String(BACKUP_FILE_LIMIT + 1) });
  assert.equal(oversized.status, 413);
  assert.equal(JSON.parse(oversized.text).error, "backup-too-large");
  assert.match(oversized.text, /64 MiB/);
  const aborted = asRequest((async function* () { yield '{"state":'; throw Error("fixture transfer interrupted"); })(), { "content-type": "application/json" });
  assert.equal((await send("/backup/restore", undefined, {}, aborted)).status, 400);
  const file = (await send("/export")).text;
  let resume;
  const paused = new Promise((resolve) => { resume = resolve; });
  const delayed = asRequest((async function* () { await paused; yield file; })(), { "content-type": "application/json" });
  const pending = send("/backup/preview", undefined, {}, delayed);
  const busy = await send("/backup/preview", file);
  assert.equal(busy.status, 409);
  assert.equal(JSON.parse(busy.text).error, "busy");
  resume();
  const previewResponse = await pending;
  assert.equal(previewResponse.status, 200);
  assert.deepEqual(fs.readFileSync(store.stateFile), original);
  const preview = JSON.parse(previewResponse.text).data;
  assert.equal((await command("task.create", { title: "keep me" })).status, 200);
  const latest = fs.readFileSync(store.stateFile);
  const stale = await send("/backup/restore", file, confirm(preview));
  assert.equal(stale.status, 409);
  assert.equal(JSON.parse(stale.text).error, "revision-conflict");
  assert.deepEqual(fs.readFileSync(store.stateFile), latest);
  assert.equal(store.listRestorePoints().length, 0);
});

test("failed atomic restore write rolls back in memory and on disk and keeps a usable recovery point", async (t) => {
  const { send, command, disk, store } = fixture(t);
  const backup = (await send("/export")).text;
  assert.equal((await command("task.create", { title: "survivor" })).status, 200);
  const { data: preview } = JSON.parse((await send("/backup/preview", backup)).text);
  const baseline = fs.readFileSync(store.stateFile);
  const rename = fs.renameSync;
  const failWrite = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === store.stateFile) throw Object.assign(new Error("test disk write failure"), { code: "EACCES" });
    return rename(from, to);
  });
  let failed;
  try { failed = await send("/backup/restore", backup, confirm(preview)); }
  finally { failWrite.mock.restore(); }
  assert.equal(failed.status, 503);
  assert.equal(JSON.parse(failed.text).error, "storage-unavailable");
  assert.deepEqual(fs.readFileSync(store.stateFile), baseline);
  assert.equal(disk().tasks[0].title, "survivor");
  assert.equal(JSON.parse((await send("/export")).text).state.tasks[0].title, "survivor");
  assert.equal(store.readRestorePoint(store.listRestorePoints()[0].id).tasks[0].title, "survivor");
});

test("uploads distinguish corrupt bytes from a literal replacement character across chunk boundaries", async () => {
  const valid = Buffer.from('\ufeff{"title":"林�"}');
  const at = valid.indexOf("林");
  const upload = bytes => readBackupFile(asRequest([bytes.subarray(0, at + 1), bytes.subarray(at + 1)]));
  assert.deepEqual((await upload(valid)).backup, { title: "林�" });
  const bad = Buffer.from(valid);
  bad[at + 1] = 0xff;
  await assert.rejects(upload(bad), { code: "invalid-input" });
});
