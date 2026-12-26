import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKanbanService } from "../server/service.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { deliveryFiles, flushNewArchive, stageFirstArchive } from "../server/delivery-files.mjs";
import { request, cardFixture } from "./helpers/card-write-fixture.mjs";

const ref = "ignored/not-a-file.txt";
const key = JSON.stringify(["reported", ref]);
const raw = Buffer.from([0, 0, 240, 159, 255, 0, 10]);
const put = { action: "attach", name: "校样.bin", base64: raw.toString("base64") };
const identify = task => ({
  id: task.id, key, expectedCreatedAt: task.createdAt, expectedUpdatedAt: task.updatedAt,
  versionId: task.deliverySeries?.[0]?.versions.at(-1).id || null,
});
async function mini(t) {
  const home = fs.mkdtempSync(join(tmpdir(), "sk-files-"));
  const dir = join(home, "super-kanban");
  const open = () => createKanbanService({ runtime: { kind: "standalone", dataDir: home } });
  let s = open();
  t.after(() => { s.stop(); fs.rmSync(home, { recursive: true, force: true }); });
  const post = async (body, expected = 200, route = "/delivery-files") => {
    const result = await request(s, route, body);
    assert.equal(result.status, expected, JSON.stringify(result.data).slice(0, 250));
    return result.data;
  };
  const run = async (op, payload) => (await post({ op, payload }, 200, "/command")).data;
  const add = async title => run("task.create", { title, reportedFiles: [ref] });
  const register = (task, note) => run("task.delivery", { ...identify(task), action: "register", note });
  const card = await register(await add("Poster"), "First");
  const files = body => ({ ...identify(card), ...body });
  return { dir, open, card, files, post, add, register, run,
    restart() { s.stop(); s = open(); },
    get: async route => (await request(s, route)).data };
}

test("a full SQLite volume rejects new bytes without exposing driver details or losing the previous copy", async t => {
  const f = await mini(t);
  const first = (await f.post(f.files(put))).files[0];
  const next = await f.register(f.card, "Additional file");
  const payload = { ...identify(next), ...put, base64: Buffer.alloc(64 * 1024, 23).toString("base64") };
  // Make SQLite itself raise SQLITE_FULL on the attachment connection.
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const prepare = DatabaseSync.prototype.prepare;
  const hook = t.mock.method(DatabaseSync.prototype, "prepare", function (sql) {
    if (/^INSERT INTO snapshots\b/.test(sql)) {
      const count = prepare.call(this, "PRAGMA page_count").get().page_count;
      this.exec("PRAGMA max_page_count=" + count);
    }
    return prepare.call(this, sql);
  });
  const failure = await f.post(payload, 503);
  hook.mock.restore();
  assert.equal(failure.error, "storage-unavailable");
  assert.match(failure.message, /磁盘空间|disk space/i);
  assert.equal((await f.post({ action: "recover", archiveId: first.archiveId })).base64, put.base64);
  assert.equal((await f.post(payload)).files.length, 2);
});

test("a concurrent first attachment cannot be replaced by a staged archive", async t => {
  const f = await mini(t);
  let local;
  await assert.rejects(stageFirstArchive(f.dir, async scratch => {
    fs.writeFileSync(join(scratch, "delivery-files.sqlite"), "unpublished", { mode: 0o600 });
    const stamp = flushNewArchive(scratch);
    local = (await f.post(f.files(put))).files[0];
    return stamp;
  }, install => install(assert.fail)), { code: "busy" });
  assert.equal((await f.post({ action: "recover", archiveId: local.archiveId })).base64, put.base64);
  assert.equal(fs.readdirSync(f.dir).some(file => file.startsWith(".sk-import-")), false);
});

test("user-selected bytes survive restart and verdict changes outside state, exports and the source path", async t => {
  const f = await mini(t);
  const before = await f.get("/state");
  assert.deepEqual((await f.post(f.files({ action: "list" }))).files, []);
  assert.equal(fs.existsSync(join(f.dir, "delivery-files.sqlite")), false);
  const { files: [file], usedBytes } = await f.post(f.files(put));
  assert.equal(file.sha256, createHash("sha256").update(raw).digest("hex"));
  assert.equal(file.size, raw.length);
  assert.equal(file.name, put.name);
  assert.equal(usedBytes, raw.length);
  assert.equal(file.versionId, identify(f.card).versionId);
  assert.deepEqual((await f.get("/state")).tasks, before.tasks);
  assert.doesNotMatch(JSON.stringify(await f.get("/export")), /校样.bin|archiveId|base64/);
  const approved = await f.run("task.delivery", f.files({ action: "accepted", note: "Checked" }));
  f.restart();
  const read = { action: "read", archiveId: file.archiveId };
  await f.post(f.files(read), 409);
  assert.equal((await f.post({ ...identify(approved), ...read })).base64, put.base64);
  const newer = await f.register(approved, "Second");
  const revision = identify(newer);
  await f.post({ ...revision, ...read }, 409);
  const list = await f.post({ ...revision, ...put, base64: "" });
  assert.equal(list.files.length, 2);
  assert.equal(list.files[1].size, 0);
  assert.equal((await f.post({ ...revision, ...read, archiveId: list.files[1].archiveId })).base64, "");
  await f.post({ ...revision, ...put }, 409);
  await f.post({ ...revision, ...read, action: "remove" }, 409);
  const removed = await f.post({ ...revision, action: "remove", archiveId: list.files[1].archiveId });
  assert.deepEqual(removed.files, [file]);
  await f.post({ ...revision, ...put });
  await f.post({ ...revision, action: "remove", archiveId: list.files[1].archiveId }, 409);
});

test("archive names, strict input, task incarnation, payload size and cross-instance freshness", async t => {
  const f = await mini(t);
  for (const name of ["../report.txt", "C:\\fakepath\\report.txt", "dir/a", "a\0b", "b\u202eexe", "", ".", "a".repeat(256)]) {
    await f.post(f.files({ ...put, name }), 400);
  }
  for (const patch of [{ base64: "not bytes!" }, { base64: "YQ" }, { path: "/etc/no" }, { action: "attachPath" }]) {
    await f.post(f.files({ ...put, ...patch }), 400);
  }
  for (const patch of [{ expectedCreatedAt: "old" }, { key: "different" }, { versionId: "alien" }]) {
    await f.post(f.files({ ...put, ...patch }), 409);
  }
  await f.post({ action: "inventory", versionId: f.card.id }, 400);
  assert.throws(() => deliveryFiles(null, [f.card], f.files({ ...put, base64: "A".repeat(23 * 1024 ** 2) })),
    { code: "archive-too-large" });
  const other = f.open();
  try {
    const task = await f.run("task.archive", { id: f.card.id, archived: true });
    await f.post({ ...identify(task), ...put }, 409);
    assert.equal((await request(other, "/delivery-files", f.files(put))).status, 409);
  } finally { other.stop(); }
  assert.equal(fs.existsSync(join(f.dir, "delivery-files.sqlite")), false);
});

test("a merged revision keeps its snapshot, deletion leaves a recoverable orphan until explicitly discarded", async t => {
  const f = await mini(t);
  const { files: [file] } = await f.post(f.files(put));
  const second = await f.register(await f.add("Target"), "Second");
  await f.run("task.merge", { id: second.id, sourceId: f.card.id });
  const merged = (await f.get("/state")).tasks[0];
  const first = { ...identify(merged), versionId: file.versionId };
  assert.equal((await f.post({ ...first, archiveId: file.archiveId, action: "read" })).base64, put.base64);
  assert.equal((await f.post({ action: "inventory" })).files[0].owner.title, "Target");
  await f.run("task.delete", { id: merged.id, expectedUpdatedAt: merged.updatedAt, expectedCreatedAt: merged.createdAt });
  assert.equal((await f.post({ action: "inventory" })).files[0].owner, null);
  const archiveId = file.archiveId;
  await f.post({ ...first, archiveId, action: "read" }, 409);
  assert.equal((await f.post({ archiveId, action: "recover" })).base64, put.base64);
  const cleared = await f.post({ archiveId, action: "discard" });
  assert.equal(cleared.usedBytes, 0);
  assert.deepEqual(cleared.files, []);
  await f.post({ archiveId, action: "discard" }, 409);
});

test("tampering or redirecting the archive fails closed", async t => {
  const f = await mini(t);
  const file = join(f.dir, "delivery-files.sqlite");
  const outside = join(f.dir, "unrelated");
  fs.writeFileSync(outside, "unchanged");
  fs.symlinkSync(outside, file);
  await f.post(f.files(put), 503);
  assert.equal(fs.readFileSync(outside, "utf8"), "unchanged");
  fs.unlinkSync(file);
  const { files: [entry] } = await f.post(f.files(put));
  const Sqlite = process.getBuiltinModule("node:sqlite").DatabaseSync;
  const db = new Sqlite(file);
  try { db.exec("UPDATE snapshots SET content=zeroblob(size)"); } finally { db.close(); }
  const error = await f.post(f.files({ archiveId: entry.archiveId, action: "read" }), 409);
  assert.equal(error.base64, undefined);
});

test("independent archive writers produce a retryable 503 while WAL readers keep working", { timeout: 15000 }, async t => {
  const f = await mini(t);
  const { files: [entry] } = await f.post(f.files(put));
  const code = `
    import { DatabaseSync } from "node:sqlite";
    const db = new DatabaseSync(process.argv[1]);
    db.exec("PRAGMA journal_mode=" + process.argv[2] + "; BEGIN EXCLUSIVE");
    process.once("disconnect", () => db.close());
    process.send("ready");
  `;
  for (const mode of ["DELETE", "WAL"]) {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code, join(f.dir, "delivery-files.sqlite"), mode],
      { stdio: ["ignore", "ignore", "inherit", "ipc"] });
    const exit = once(child, "exit");
    try {
      assert.equal((await Promise.race([once(child, "message"), exit]))[0], "ready");
      const listing = await f.post(f.files({ action: "list" }), mode === "WAL" ? 200 : 503);
      if (mode === "WAL") assert.deepEqual(listing.files, [entry]);
      else assert.equal(listing.error, "storage-busy");
      const failure = await f.post(f.files({ action: "remove", archiveId: entry.archiveId }), 503);
      assert.equal(failure.error, "storage-busy");
    } finally {
      if (child.connected) child.disconnect();
      assert.equal((await exit)[0], 0);
    }
  }
  assert.deepEqual((await f.post(f.files({ action: "list" }))).files, [entry]);
});

test("DSH archive capacity and inventory do not enter board state", async t => {
  const f = cardFixture({ createStore, createEmptyState, createKanbanService }, 1, state => {
    state.tasks[0].reportedFiles = [ref];
  });
  t.after(f.dispose);
  const result = await f.command("task.delivery", { ...identify(f.disk().tasks[0]), action: "register", note: "Test" });
  assert.equal(result.status, 200);
  const store = createStore({ dshHome: f.home });
  const tasks = f.disk().tasks;
  const { files, maxFileBytes, limitBytes } = deliveryFiles(store, tasks, { ...identify(tasks[0]), ...put });
  assert.equal(files.length, 1);
  assert.equal(maxFileBytes, 16 * 1024 ** 2);
  assert.equal(limitBytes, 512 * 1024 ** 2);
  assert.equal(deliveryFiles(store, tasks, { action: "inventory" }).files[0].owner.title, tasks[0].title);
  assert.doesNotMatch(JSON.stringify(f.disk()), /校样.bin|archiveId|base64/);
});
