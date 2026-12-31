import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync, constants } from "node:sqlite";
import test from "node:test";
import { readDshLocalIndex } from "../server/dsh-local-index.mjs";
import { importIdentity } from "../server/source-records.mjs";
import { previewLocalIndex } from "../server/local-sources.mjs";
import { segmentRoute } from "../server/session-sqlite.mjs";

const now = 1_850_000_000_000;
const day = 86400000;
const first = path.resolve("fixture/first"), second = path.resolve("fixture/second");
function fixture(t, version = 2) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-dsh-index-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const store = path.join(home, "storages"), logs = path.join(home, "sessions");
  const file = path.join(store, "workspace.json"), cacheDir = path.join(store, "session_projcache", "sessions");
  const storage = { unit: { name: "workspace", version },
    global: { initialized: true, workspaceIds: ["main"], archivedSessionIds: [] },
    tables: { workspaces: { main: { sessionIds: [], ...(version === 2 ? { path: first } : { defaultEnvironmentId: "env" }) } },
      environments: { env: { resources: [first, second].map(value => ({ kind: "dir", path: value })) } } } };
  function write(dest, value) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, typeof value === "string" ? value : JSON.stringify(value));
  }
  const commit = () => write(file, storage);
  function add(id, { workspace = "main", cwd = first, at = now, title = "Task " + id, compressed = true, identity, rows } = {}) {
    if (workspace) storage.tables.workspaces[workspace].sessionIds.push(id);
    const log = path.join(logs, "group", id, "session.v4.jsonl" + (compressed ? ".zstd" : ""));
    const cache = path.join(cacheDir, id + ".json");
    write(log, "not a readable conversation");
    write(cache, { version: 7, record: {
      identity: { formatVersion: 4, createdAt: at - 200, cwd, isSeeded: false, inheritedEventCount: 0, ...identity },
      rows: { title: { ver: 1, seq: 2, val: title }, sessionListMetadata: { val: { blank: false, lastPromptAt: at - 100 } },
        timeContext: { val: { lastMessageTime: at } }, agentTeam: { val: { id } }, ...rows },
    } });
    return { log, cache };
  }
  const list = (page, directory = first) => readDshLocalIndex({ home, directory, page, now });
  const discover = page => readDshLocalIndex({ home, page, now, discover: true });
  return { home, logs, file, store, cacheDir, storage, write, commit, add, list, discover };
}

for (const version of [2, 3]) test("DSH workspace v" + version + " only opens registered projection metadata", t => {
  const f = fixture(t, version);
  const { cache } = f.add("active", { cwd: version === 3 ? second : first, title: "  核对主目录  ", compressed: version !== 3 });
  f.add("orphan", { workspace: null });
  f.write(path.join(f.store, "super-kanban", "state.json"), "do not read");
  f.commit();
  const open = fs.openSync, files = new Set();
  t.mock.method(fs, "openSync", (name, ...args) => {
    files.add(name);
    return open(name, ...args);
  });
  assert.deepEqual(f.discover(), { directories: [{ directory: first, at: now }], more: false });
  assert.deepEqual(f.list(), { rows: [{ tool: "dsh", nativeId: "active", directory: first,
    title: "核对主目录", at: now, incarnation: now - 200 }], more: false });
  assert.deepEqual(f.list(undefined, second), { rows: [], more: false });
  assert.deepEqual(files, new Set([f.file, cache]));
});

test("DSH extends only requested title discovery pages to thirty days", t => {
  const f = fixture(t);
  f.add("recent", { at: now - 25 * day });
  f.add("old", { at: now - 31 * day });
  f.commit();
  assert.equal(f.list({ days: 30 }).rows.length, 0);
  assert.equal(f.discover({ titlesOnly: true }).directories.length, 0);
  const page = { titlesOnly: true, days: 30 };
  assert.deepEqual(f.discover(page).directories, [{ directory: first, at: now - 25 * day }]);
  assert.deepEqual(f.list(page).rows.map(r => r.nativeId), ["recent"]);
});

test("title inbox skips only imported DSH incarnations before filling its page", t => {
  const f = fixture(t);
  f.add("first");
  f.add("second");
  f.commit();
  const [first, second] = f.list().rows;
  const receipts = new Set([importIdentity(first), importIdentity({ ...second, incarnation: second.incarnation - 1 })]);
  assert.deepEqual(f.list({ titlesOnly: true, receipts }), { rows: [second], more: false, skipped: 1 });
  assert.equal(f.list().rows.length, 2);
});

test("DSH ungrouped is opt-in and requires a verified projection in one active primary directory", t => {
  const f = fixture(t, 3);
  const add = (opts = {}) => {
    const id = "session-" + randomUUID();
    f.add(id, { workspace: null, ...opts });
    return id;
  };
  const selected = add({ title: "Recently used CLI" });
  const archived = add(), child = add();
  f.storage.global.archivedSessionIds.push(archived);
  add({ cwd: second }); // secondary, never infer it as a project
  add({ cwd: path.resolve("removed") });
  add({ identity: { isSeeded: true } });
  add({ rows: { agentTeam: { val: {} } } });
  add({ rows: { sessionListMetadata: { val: { blank: false } } } });
  add({ rows: { sessionListMetadata: { val: { blank: true, lastPromptAt: now } },
    subagentCatalog: { val: { head: { values: [{ childId: child }] } } } } });
  const wrongOwner = add();
  f.storage.tables.workspaces.side = { path: path.resolve("side"), sessionIds: [wrongOwner] };
  f.storage.global.workspaceIds.push("side");
  f.commit();
  const list = (options = {}) => readDshLocalIndex({ home: f.home, directory: first, now, includeUngrouped: true, ...options });
  assert.deepEqual(f.discover().directories, []);
  assert.deepEqual(f.list().rows, []);
  assert.deepEqual(list({ discover: true }).directories, [{ directory: first, at: now }]);
  assert.deepEqual(list().rows.map(row => [row.nativeId, row.ungrouped]), [[selected, true]]);
  assert.deepEqual(list({ directory: second }).rows, []);
  assert.deepEqual(list({ page: { query: selected, titlesOnly: true } }).rows, []);
  assert.equal(list({ page: { query: selected } }).rows.length, 1);
  f.storage.tables.workspaces.side.path = first;
  f.commit();
  // Only the explicitly registered session is eligible in this shared folder.
  assert.deepEqual(list().rows.map(row => [row.nativeId, row.ungrouped]), [[wrongOwner, undefined]]);
  f.storage.tables.workspaces.side.path = path.resolve("side");
  f.storage.global.workspaceIds = ["side"];
  f.commit();
  assert.deepEqual(list().rows, []);
});

test("removed, ambiguous, archived and subordinate sessions never reappear via search or discovery", t => {
  const f = fixture(t);
  f.storage.global.archivedSessionIds.push("archived");
  f.add("archived", { rows: { subagentCatalog: { val: { head: { values: [{ childId: "child" }],
    previous: { values: [{ childId: "older" }] } } } }, agentTeam: { val: { members: [{ id: "member" }] } } } });
  for (const id of ["child", "older", "member"]) f.add(id);
  f.add("descriptor", { rows: { subagent: { val: { identity: { mode: "continuable" } } } } });
  f.add("timing", { rows: { subagentTiming: { val: { descriptorSeen: true } } } });
  f.add("seed", { identity: { isSeeded: true, inheritedEventCount: 2 } });
  f.add("blank", { rows: { sessionListMetadata: { val: { blank: true } } } });
  f.add("unbound", { identity: { createdAt: 0 } });
  f.add("wrong", { cwd: second });
  f.add("bad-id", { rows: { agentTeam: { val: { id: "unrelated" } } } });
  f.add("old-format", { identity: { formatVersion: 3 } });
  fs.utimesSync(f.add("recreated").cache, 1, 1);
  f.add("missing-title", { title: null });
  f.add("two-owners");
  f.storage.tables.workspaces.other = { path: second, sessionIds: ["two-owners"] };
  f.storage.global.workspaceIds.push("other");
  fs.unlinkSync(f.add("deleted").log);
  fs.unlinkSync(f.add("no-cache").cache);
  f.write(f.add("broken").cache, "{");
  f.write(f.add("dual").log.slice(0, -5), "plain");
  f.add("duplicate");
  f.write(path.join(f.logs, "peer", "duplicate", "session.v4.jsonl"), "other");
  f.add("transferred");
  f.write(path.join(f.logs, ".segments", segmentRoute("transferred")), "{}");
  f.commit();
  assert.deepEqual(f.discover({ allTime: true }).directories, []);
  assert.deepEqual(f.list({ allTime: true }).rows, []);
  assert.deepEqual(f.list({ query: "older" }).rows, []);
  f.write(path.join(f.logs, ".segments", "sessions.sqlite"), "malformed");
  assert.throws(() => f.list(), /incompatible/);
});

test("malformed registration and links cannot redirect a metadata read", t => {
  const f = fixture(t);
  const { log } = f.add("linked-log");
  const { cache } = f.add("linked-cache");
  const hard = f.add("hard");
  fs.linkSync(hard.cache, path.join(f.home, "copy"));
  f.commit();
  for (const target of [log, cache]) {
    fs.renameSync(target, target + ".moved");
    fs.symlinkSync(target + ".moved", target);
  }
  assert.equal(f.list().rows.length, 0);
  f.storage.global.pendingMutation = { operation: "delete", workspaceId: "main" };
  f.commit();
  assert.throws(() => f.discover(), /incompatible/);
  delete f.storage.global.pendingMutation;
  f.commit();
  fs.renameSync(f.cacheDir, f.cacheDir + ".moved");
  fs.symlinkSync(f.cacheDir + ".moved", f.cacheDir, "dir");
  assert.throws(() => f.list(), /incompatible/);
  fs.renameSync(f.file, f.file + ".moved");
  fs.symlinkSync(f.file + ".moved", f.file);
  assert.throws(() => f.discover(), /incompatible/);
});

test("DSH search, exact time bounds and ordering precede paging", t => {
  const f = fixture(t);
  for (let n = 0; n < 51; n++) f.add("id-" + String(n).padStart(2, "0"), { at: now - n });
  f.add("history", { at: now - 7 * day - 1, title: "Earlier" });
  f.add("boundary", { at: now - 7 * day });
  f.add("ahead", { at: now + 300001 });
  f.commit();
  const result = f.list();
  assert.equal(result.rows.length, 50);
  assert.equal(result.more, true);
  assert.equal(result.rows[0].nativeId, "id-00");
  const next = f.list({ offset: 50 });
  assert.equal(next.more, false);
  assert.deepEqual(next.rows.map(item => item.nativeId), ["id-50", "boundary"]);
  assert.deepEqual(f.list({ query: "ID-50" }).rows.map(row => row.nativeId), ["id-50"]);
  assert.equal(f.list({ query: "earlier" }).rows.length, 0);
  assert.deepEqual(f.list({ query: "earlier", allTime: true }).rows.map(row => row.nativeId), ["history"]);
  assert.equal(f.list({ offset: 50, allTime: true }).rows.length, 3);
  assert.throws(() => f.list({ offset: -1 }), /invalid/);
});

test("worker rechecks registration and distinguishes an ID reused by another DSH session", async t => {
  const f = fixture(t);
  f.add("same");
  f.commit();
  const preview = input => previewLocalIndex({ tool: "dsh", dshHome: f.home, now, ...input });
  assert.deepEqual(await preview({ discover: true }), { directories: [{ directory: first, at: now }], more: false });
  const rows = async () => (await preview({ directory: first, page: { allTime: true, query: "same" } })).rows;
  assert.equal((await rows())[0].incarnation, now - 200);
  f.add("same", { workspace: null, identity: { createdAt: now - 150 } });
  assert.equal((await rows())[0].incarnation, now - 150);
  f.storage.global.archivedSessionIds.push("same");
  f.commit();
  assert.deepEqual(await rows(), []);
});

test("folder discovery pages unique primary roots and keeps older folders opt-in", t => {
  const f = fixture(t);
  for (let i = 0; i < 51; i++) {
    const workspace = "w" + i;
    f.storage.global.workspaceIds.push(workspace);
    const cwd = path.join(first, workspace);
    f.storage.tables.workspaces[workspace] = { path: cwd, sessionIds: [] };
    f.add("session-" + i, { workspace, cwd, at: now - i * day });
  }
  f.commit();
  assert.equal(f.discover().directories.length, 8);
  assert.equal(f.discover({ allTime: true }).more, true);
  assert.deepEqual(f.discover({ allTime: true, offset: 50 }), {
    directories: [{ directory: path.join(first, "w50"), at: now - 50 * day }], more: false,
  });
});

// Minimal v3 metadata. No message columns or working event views are needed.
function segments(t) {
  const f = fixture(t, 3);
  const folder = path.join(f.logs, ".segments"), file = path.join(folder, "sessions.sqlite");
  fs.mkdirSync(folder, { recursive: true });
  const db = new DatabaseSync(file);
  t.after(() => { if (db.isOpen) db.close(); });
  db.exec("PRAGMA journal_mode=WAL; PRAGMA application_id=0x44535043; PRAGMA user_version=3;" +
    "CREATE TABLE sessions(session_id TEXT PRIMARY KEY, header TEXT, head_segment_id INTEGER, inherited_count INTEGER) STRICT;" +
    "CREATE TABLE segments(segment_id INTEGER PRIMARY KEY, segment_uuid TEXT, parent_id INTEGER, base_seq INTEGER) STRICT;" +
    "CREATE TABLE cold_segments(segment_id INTEGER PRIMARY KEY) STRICT;" +
    "CREATE TABLE segment_paths(segment_id INTEGER) STRICT; CREATE TABLE events(opaque BLOB) STRICT;");
  let last = 0;
  function addDb(id, { header, legacy = false, marker = true, cold = false, parent = null, cut = 0, identity } = {}) {
    const { log } = f.add(id, { cwd: second, identity });
    if (!legacy) fs.unlinkSync(log);
    const index = ++last;
    db.prepare("INSERT INTO segments VALUES(?,?,?,0)").run(index, "segment-" + id, parent);
    db.prepare("INSERT INTO sessions VALUES(?,?,?,?)").run(id, JSON.stringify({
      version: 4, id, cwd: second, createdAt: now - 200, isSeeded: false, ...header,
    }), index, cut);
    if (cold) db.prepare("INSERT INTO cold_segments VALUES(?)").run(index);
    const route = path.join(folder, segmentRoute(id));
    if (marker) f.write(route, { id, database: file });
    return route;
  }
  const snapshot = () => fs.readdirSync(folder).sort().map(name => [name, fs.readFileSync(path.join(folder, name))]);
  return { ...f, db, file, folder, addDb, snapshot };
}

test("mixed v3 store reads only stable root metadata and never falls back to a shadowed log", async t => {
  const f = segments(t);
  f.add("ordinary");
  f.addDb("migrated", { legacy: true });
  f.addDb("only", { marker: false });
  f.addDb("ambiguous", { marker: false, legacy: true });
  f.addDb("cold", { cold: true, legacy: true });
  f.addDb("archived");
  f.storage.global.archivedSessionIds.push("archived");
  f.addDb("branch", { parent: 1 });
  f.addDb("cut", { cut: 1 });
  f.addDb("sub", { header: { origin: "subagent", parentSession: "migrated" } });
  f.addDb("deep", { header: { delegationDepth: 1 } });
  f.addDb("replaced", { header: { createdAt: now - 201 } });
  f.addDb("foreign-root", { header: { cwd: first } });
  f.addDb("mismatch", { header: { id: "another" } });
  f.addDb("unknown", { header: { unknownField: true } });
  f.addDb("different-format", { identity: { formatVersion: 3 } });
  f.addDb("shared");
  f.db.exec("INSERT INTO sessions SELECT 'other',header,head_segment_id,0 FROM sessions WHERE session_id='shared'");
  const route = f.addDb("foreign-route", { legacy: true });
  f.write(route, { id: "foreign-route", database: path.join(f.home, "other.sqlite") });
  f.db.close();
  f.commit();
  const before = f.snapshot(), statements = [], reads = new Set();
  const prepare = DatabaseSync.prototype.prepare;
  t.mock.method(DatabaseSync.prototype, "prepare", function(sql) {
    statements.push(sql);
    // Node 24 also exposes the SQLite authorizer for checking actual reads.
    this.setAuthorizer?.((action, table) => {
      if (action === constants.SQLITE_READ) reads.add(table);
      return constants.SQLITE_OK;
    });
    return prepare.call(this, sql);
  });
  assert.deepEqual(f.discover().directories, [{ directory: first, at: now }]);
  const expected = ["migrated", "only", "ordinary"];
  assert.deepEqual(f.list().rows.map(row => row.nativeId), expected);
  assert.ok(statements.some(sql => sql.includes("FROM sessions")));
  assert.ok(statements.every(sql => !/\b(?:FROM|JOIN)\s+(?:events|session_\w+)\b/i.test(sql)));
  if (DatabaseSync.prototype.setAuthorizer) assert.ok(reads.has("sessions") && reads.has("cold_segments") && reads.has("segments"));
  for (const table of reads) assert.ok(["sessions", "segments", "cold_segments", "pragma_table_list", "sqlite_master"].includes(table), table);
  const result = await previewLocalIndex({ tool: "dsh", dshHome: f.home, directory: first, now });
  assert.deepEqual(result.rows.map(row => row.nativeId), expected);
  assert.deepEqual(f.snapshot(), before, "the read must not create WAL or SHM or update the database");
});

test("live WAL, leftover journals and linked databases never become immutable snapshots", t => {
  const f = segments(t);
  f.addDb("live");
  f.commit();
  const before = f.snapshot();
  assert.ok(before.some(([name]) => name.endsWith("-wal")));
  assert.throws(() => f.list(), /locked/);
  assert.deepEqual(f.snapshot(), before);
  f.db.close();
  for (const suffix of ["-journal", "-shm", "-wal"]) {
    f.write(f.file + suffix, "must be left intact");
    assert.throws(() => f.discover(), /locked/);
    assert.equal(fs.readFileSync(f.file + suffix, "utf8"), "must be left intact");
    fs.unlinkSync(f.file + suffix);
  }
  fs.renameSync(f.file, f.file + ".moved");
  fs.symlinkSync(f.file + ".moved", f.file);
  assert.throws(() => f.list(), /incompatible/);
});

test("a writer arriving between the snapshot and the projection invalidates the entire page", t => {
  const f = segments(t);
  f.addDb("changing");
  f.db.close();
  f.commit();
  const open = fs.openSync;
  t.mock.method(fs, "openSync", (name, ...args) => {
    if (name === path.join(f.cacheDir, "changing.json")) fs.writeFileSync(f.file + "-wal", "new activity");
    return open(name, ...args);
  });
  assert.throws(() => f.list(), /locked/);
});

test("refuse an unknown database or a view in place of a metadata table", t => {
  const f = segments(t);
  f.addDb("wrong", { legacy: true });
  f.commit();
  f.db.exec("PRAGMA user_version=4");
  f.db.close();
  assert.throws(() => f.list(), /incompatible/);
  const db = new DatabaseSync(f.file);
  db.exec("PRAGMA user_version=3; DROP TABLE cold_segments; CREATE VIEW cold_segments AS SELECT 1 AS segment_id;");
  db.close();
  assert.throws(() => f.list(), /incompatible/);
});
