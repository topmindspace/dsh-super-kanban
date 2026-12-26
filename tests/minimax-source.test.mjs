import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createMiniMaxIndex } from "./helpers/minimax-index.mjs";
import { readLocalIndex, SOURCE_LIMIT } from "../server/local-sources.mjs";

const now = Date.UTC(2026, 11, 23, 9, 0, 0, 123);
const ids = result => result.rows.map(row => row.nativeId);

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-minimax-source-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const directory = path.join(home, "工程 #1");
  const index = createMiniMaxIndex(home);
  const add = (opts, dir = directory) => index.add(dir, { at: now, ...opts });
  const read = (params = {}, env = {}) => readLocalIndex(
    { tool: "minimax", directory, ...params }, { home, env, now });
  const project = (row, dir = directory) => index.db.prepare(
    "UPDATE local_runtime_projects SET extra_data_json = ? WHERE workspace_dir = ?"
  ).run(JSON.stringify(row), dir);
  return { ...index, home, directory, add, read, project };
}

test("MiniMax desktop roots and CLI branches share the native ID and expose only bounded title metadata", async t => {
  const { directory, add, project, db, file, close, read } = fixture(t);
  const id = "mvs_" + "a".repeat(32);
  add({ id, title: "发布审查", session_type: "root", agent_name: "main", record_json: "unreadable",
    error_message: "not-a-title", history_relative_dir: "not-a-title" });
  add({ id: "cli", title: "x".repeat(800), at: now - 1, purpose: "context-mode:lightweight",
    extra: { appMode: "coding", runLocation: { mode: "current", resolvedDir: directory, createdAt: now - 1 } } });
  add({ id: "untitled", title: null, at: now - 2, extra: { errorDetail: "not-a-title" } });
  add({ id: "child-dir" }, path.join(directory, "sub"));
  add({ id: "elsewhere" }, directory + "-other");
  project({ workspaceRoots: [directory] });
  db.exec("CREATE TABLE local_runtime_messages(body TEXT); INSERT INTO local_runtime_messages VALUES('not-a-title')");
  close();
  const before = fs.readFileSync(file);
  const result = await read();
  assert.deepEqual(ids(result), [id, "cli", "untitled"]);
  assert.deepEqual(result.rows[0], { tool: "minimax", directory, nativeId: id, title: "发布审查", at: now });
  assert.equal(result.rows[1].title, "x".repeat(160));
  assert.equal(result.rows[2].titleFallback, true);
  assert.equal(result.rows[2].title, "untitled");
  assert.deepEqual(ids(await read({ ids: [id, id, "elsewhere"] })), [id]);
  assert.deepEqual(ids(await read({ page: { filter: "all", query: "not-a-title" } })), []);
  assert.deepEqual(await read({ matchDirectories: [directory, path.dirname(directory)] }), { directories: [directory] });
  assert.deepEqual(fs.readFileSync(file), before);
});

test("MiniMax excludes hidden, deleted, internal, assigned and special-purpose rows before matching and paging", async t => {
  const { add, read, close, directory } = fixture(t);
  const excluded = [
    { archived: 1 }, { visibility: "hidden" }, { visibility: null }, { status: "deleted" },
    { session_type: "task" }, { parent_session_id: "parent" }, { origin_cron_id: "job" },
    { session_kind: "peek" }, { session_kind: "channel" }, { session_kind: "cron" }, { session_kind: "task" },
    { session_kind: "unknown" }, { agent_name: "bunny" }, { agent_name: "assistant" },
    { purpose: "miniapp-authoring" }, { purpose: "cron:scheduled" }, { purpose_kind: "internal" },
    { purpose: "[mavis:trusted-legacy-im-root]" }, { purpose: "bunny:assignment" },
    { runtime: "opencode" }, { columnar_version: 2 }, { columnar_version: 4 },
    { is_default_workspace: 1 }, { project_id: null }, { project_id: 8888 }, { project_workspace_dir: null },
    { project_workspace_dir: path.dirname(directory) }, { workspace_dir: null },
    { extra: { origin: "root-repair" } }, { extra: { sessionOrigin: "legacy-opencode" } },
    { extra: { createdBySessionId: "other" } }, { extra: { sideChatOrigin: {} } },
    { extra: { staleEmptyHidden: true } }, { extra: { miniAppOrigin: {} } },
    { extra: { bunnyGreeting: {} } }, { extra: { bunnyModelPlan: {} } },
    { extra: { runLocation: { mode: "current", resolvedDir: path.join(directory, "sub") } } },
    { extra: { runLocation: { mode: "existing-worktree", resolvedDir: directory } } },
    { extra: { runLocation: { mode: "new-worktree", parentRepoDir: directory } } },
    { extra: { runLocation: { mode: "container", resolvedDir: directory } } },
    { extra_data_json: "{" }, { extra_data_json: "{}" }, { extra: { errorDetail: "x".repeat(65537) } },
    { id: "bad/id" }, { at: now + 300001 }, { at: now - 0.5 },
  ].map(options => add(options));
  add({}, path.join(directory, "sessions", "internal", "workspace"));
  add({ session_type: "root" }, path.join(directory, "agents", "mavis", "workspace"));
  add({}, "relative");
  close();
  assert.deepEqual(ids(await read()), []);
  assert.deepEqual(ids(await read({ ids: excluded })), []);
  assert.deepEqual(await read({ discover: true }), { directories: [], more: false });
  assert.deepEqual(await read({ matchOnly: true }), { matched: false });
  assert.deepEqual(await read({ matchDirectories: [directory] }), { directories: [] });
});

test("MiniMax re-added projects retain the removal boundary and restore only selected old sessions", async t => {
  const { add, read, project, close, db, directory } = fixture(t);
  const atMs = now - 100;
  for (const [id, created] of [["old", -1], ["restored", -1], ["removed", 0], ["concurrent", 0], ["new", 1]])
    add({ id, created_at_ms: atMs + created });
  project({ sidebarRemoval: { atMs, boundaryIds: ["removed"], restoredIds: ["restored"] } });
  assert.deepEqual(ids(await read()), ["concurrent", "new", "restored"]);
  assert.deepEqual(ids(await read({ ids: ["removed", "old"] })), []);
  project({ sidebarRemoval: { atMs, boundaryIds: ["removed"] } });
  assert.deepEqual(ids(await read()), ["concurrent", "new"]);
  for (const metadata of [{ sidebarRemoval: {} }, { sidebarRemoval: { atMs, boundaryIds: "bad" } },
    { workspaceRoots: [directory, directory + "-next"] }, { workspaceRoots: ["relative"] }, { workspaceRoots: [] }]) {
    project(metadata);
    assert.deepEqual(ids(await read()), []);
  }
  db.exec("UPDATE local_runtime_projects SET extra_data_json='{'");
  assert.deepEqual(ids(await read()), []);
  db.exec("UPDATE local_runtime_projects SET extra_data_json='{}', hidden=1");
  assert.deepEqual(await read({ discover: true }), { directories: [], more: false });
  db.exec("UPDATE local_runtime_projects SET hidden=0, project_kind='default'");
  assert.deepEqual(await read({ matchOnly: true }), { matched: false });
  db.exec("UPDATE local_runtime_projects SET project_kind='workspace', workspace_dir=NULL");
  close();
  assert.deepEqual(ids(await read()), []);
});

test("MiniMax bad directory metadata cannot break discovery or relabel valid matches", async t => {
  const { add, directory, db, close, read } = fixture(t);
  const other = directory + "-other";
  add({ id: "good", extra: { appMode: "work", projectWorkspaceDir: directory } });
  add({ id: "bad-mode", extra: { appMode: "internal" } });
  add({ id: "bad-project", extra: { projectWorkspaceDir: other } });
  add({ id: "bad-time", created_at_ms: now + 100 });
  add({ id: "traversal" }, directory + path.sep + ".." + path.sep + path.basename(directory));
  add({ id: "bad-location", extra_data_json:
    '{"origin":"user","sessionOrigin":"local-runtime","runLocation":{"mode":"current","resolvedDir":9223372036854775806}}' });
  add({ id: "bad-roots" }, other);
  db.prepare("UPDATE local_runtime_projects SET extra_data_json=? WHERE workspace_dir=?")
    .run('{"workspaceRoots":[9223372036854775806]}', other);
  close();
  assert.deepEqual(ids(await read()), ["good"]);
  assert.deepEqual(await read({ discover: true }), { more: false, directories: [{ directory, at: now }] });
});

test("MiniMax filters before pagination, applies consent to the millisecond and never widens a grant", async t => {
  const { add, read, close, directory, db } = fixture(t);
  db.exec("BEGIN");
  for (let i = 0; i < 1000; i++) add({ visibility: "hidden" });
  for (let i = 0; i <= SOURCE_LIMIT; i++) add({ id: "visible-" + i, at: now - i });
  add({ id: "old", at: now - 8 * 86400000 });
  add({ id: "sibling" }, directory + "-next");
  db.exec("COMMIT");
  close();
  const first = await read({ page: { filter: "all" } });
  assert.equal(first.more, true);
  assert.equal(first.rows.length, SOURCE_LIMIT);
  assert.deepEqual(ids(await read({ page: { filter: "all", offset: SOURCE_LIMIT } })), ["visible-" + SOURCE_LIMIT]);
  assert.deepEqual(ids(await read({ page: { filter: "new", ignored: ["visible-0"] }, importSince: now - 1 })), ["visible-1"]);
  assert.deepEqual(ids(await read({ ids: ["old", "sibling"] })), ["old"]);
  assert.deepEqual(ids(await read({ page: { query: "OLD", allTime: true, filter: "all" } })), ["old"]);
});

test("MiniMax observes WAL-only archives, restores and deletions without changing the database", async t => {
  const { add, read, close, db, file } = fixture(t);
  try {
    db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
    const id = add({ id: "active" });
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const before = fs.statSync(file, { bigint: true });
    assert.deepEqual(ids(await read()), [id]);
    db.exec("UPDATE local_runtime_sessions SET archived=1");
    assert.ok(fs.statSync(file + "-wal").size > 0);
    assert.deepEqual(ids(await read({ ids: [id] })), []);
    db.exec("UPDATE local_runtime_sessions SET archived=0");
    assert.deepEqual(ids(await read({ ids: [id] })), [id]);
    db.exec("DELETE FROM local_runtime_sessions");
    assert.deepEqual(ids(await read({ ids: [id] })), []);
    assert.equal(fs.statSync(file, { bigint: true }).mtimeNs, before.mtimeNs);
  } finally { close(); }
  const checkpointed = fs.readFileSync(file);
  assert.deepEqual(ids(await read()), []);
  assert.deepEqual(fs.readFileSync(file), checkpointed);
});

test("MiniMax refuses redirected SQLite companion files", async t => {
  const { home, add, read, close, file } = fixture(t);
  add({});
  close();
  const target = path.join(home, "other");
  fs.mkdirSync(target);
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    fs.symlinkSync(target, file + suffix, process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(read(), { message: "incompatible" });
    fs.unlinkSync(file + suffix);
  }
});

test("MiniMax respects explicit data directories and never falls back to a different profile", async t => {
  const { home, directory, add, read, close } = fixture(t);
  add({ id: "default" });
  close();
  const custom = createMiniMaxIndex(path.join(home, "custom"));
  custom.add(directory, { id: "custom", at: now });
  custom.close();
  const root = path.join(home, "custom", ".minimax");
  assert.deepEqual(ids(await read({}, { MINIMAX_DATA_DIR: root, MAVIS_DATA_DIR: path.join(home, ".minimax") })), ["custom"]);
  assert.deepEqual(ids(await read({}, { MINIMAX_DATA_DIR: "  ", MAVIS_DATA_DIR: root })), ["custom"]);
  await assert.rejects(read({}, { MINIMAX_DATA_DIR: path.join(home, "missing") }), { message: "missing" });
  await assert.rejects(read({}, { MAVIS_DATA_DIR: "relative" }), { message: "incompatible" });
  await assert.rejects(read({}, { __MAVIS_RUNTIME_PROFILE: "other" }), { message: "incompatible" });
  const alias = path.join(home, "alias");
  fs.symlinkSync(root, alias, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(read({}, { MINIMAX_DATA_DIR: alias }), { message: "incompatible" });
  fs.renameSync(path.join(root, "v2"), path.join(root, "old"));
  fs.symlinkSync(path.join(home, ".minimax", "v2"), path.join(root, "v2"), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(read({}, { MINIMAX_DATA_DIR: root }), { message: "incompatible" });
  fs.renameSync(path.join(home, ".minimax"), path.join(home, ".mavis"));
  await assert.rejects(read(), { message: "missing" });
});

test("MiniMax rejects account-bearing, changed or fabricated schema before exposing a title", async t => {
  const { add, read, close, db } = fixture(t);
  add({});
  db.exec("ALTER TABLE local_runtime_projects DROP COLUMN listed_at_ms");
  assert.equal((await read()).rows.length, 1);
  db.exec("ALTER TABLE local_runtime_sessions DROP COLUMN visibility");
  await assert.rejects(read(), { message: "incompatible" });
  db.exec("ALTER TABLE local_runtime_sessions ADD COLUMN visibility INTEGER");
  await assert.rejects(read(), { message: "incompatible" });
  db.exec("ALTER TABLE local_runtime_sessions DROP COLUMN visibility; ALTER TABLE local_runtime_sessions ADD COLUMN visibility TEXT");
  db.exec("ALTER TABLE local_runtime_sessions ADD COLUMN owner_account_id TEXT");
  await assert.rejects(read(), { message: "accounts" });
  db.exec("ALTER TABLE local_runtime_sessions DROP COLUMN owner_account_id; ALTER TABLE local_runtime_projects ADD COLUMN deleted_at_ms INTEGER");
  await assert.rejects(read(), { message: "incompatible" });
  db.exec("ALTER TABLE local_runtime_projects RENAME TO old_projects; CREATE VIEW local_runtime_projects AS SELECT * FROM old_projects");
  close();
  await assert.rejects(read(), { message: "incompatible" });
});
