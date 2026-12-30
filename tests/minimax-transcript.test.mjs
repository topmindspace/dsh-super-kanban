import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readMiniMaxHistory, readMiniMaxTranscript } from "../server/minimax-transcript.mjs";
import { readLocalIndex } from "../server/local-sources.mjs";
import { createMiniMaxIndex } from "./helpers/minimax-index.mjs";

const at = Date.now() - 2000;
const pair = { request: "核对移动端的发布说明", reply: "已整理清单，待审核。交付文件为 release.md。" };
const earlier = { request: "old query", reply: "old reply" };

async function fixture(t, { withMessages = true, session = {} } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-mini-text-"));
  const options = { home, env: {} };
  const store = createMiniMaxIndex(home);
  const { db } = store;
  t.after(() => { store.close(); fs.rmSync(home, { recursive: true, force: true }); });
  const directory = path.join(home, "项目");
  const id = store.add(directory, { title: "Release", at: at - 1000, ...session });
  let turn;
  if (withMessages) {
    store.addTurn(id, earlier);
    turn = store.addTurn(id, { ...pair, at });
  }
  const [row] = (await readLocalIndex({ tool: "minimax", directory }, options)).rows;
  assert.ok(row);
  const read = (item = row, context = options) => readMiniMaxTranscript(item, context);
  const history = () => readMiniMaxHistory(row, options);
  function alter(role, change, turnId = turn) {
    const { data_json } = db.prepare("SELECT data_json FROM local_runtime_message_rows WHERE role=? AND turn_id=?").get(role, turnId);
    const set = db.prepare("UPDATE local_runtime_message_rows SET data_json=? WHERE role=? AND turn_id=?");
    set.run(JSON.stringify({ ...JSON.parse(data_json), ...change }), role, turnId);
    return () => set.run(data_json, role, turnId);
  }
  return { ...store, id, row, turn, read, history, alter, options };
}

test("an unreadable transcript reports access failure without disclosing its path", async t => {
  const f = await fixture(t);
  const denied = () => { throw Object.assign(new Error("private file path"), { code: "EACCES" }); };
  const mock = t.mock.method(fs, "lstatSync", denied);
  try { assert.throws(() => f.read(), { message: "permission" }); }
  finally { mock.mock.restore(); }
});

test("MiniMax uses only the current visible display pair, never internal history, tools, paths or other sessions", async t => {
  const { db, alter, row, add, addTurn, read, options, file } = await fixture(t, { session: {
    record_json: "hidden", history_relative_dir: "../../../foreign",
  } });
  const another = add(row.directory, { title: row.title, at });
  addTurn(another, { request: "unrelated", reply: "different answer" });
  alter("user", { editContent: "internal plugin name", attachments: [{ path: "private" }] });
  alter("assistant", { thinking: "private", reasoning_content: "private", usage: { reasoning: 30 } });
  db.exec("CREATE TABLE local_runtime_messages(pi_history_json TEXT)");
  db.exec("INSERT INTO local_runtime_messages VALUES ('not even JSON')");
  const before = fs.readFileSync(file);
  assert.deepEqual(read(), pair);
  const root = path.join(options.home, ".minimax");
  assert.deepEqual(read(row, { home: path.dirname(options.home), env: { MINIMAX_DATA_DIR: root } }), pair);
  assert.deepEqual(fs.readFileSync(file), before);
});

test("MiniMax fails closed for an aborted, incomplete, background or ambiguous newest turn", async t => {
  const { db, read, history, addTurn, id, turn } = await fixture(t);
  const set = changes => db.prepare("UPDATE local_runtime_turn_ingress SET " + changes + " WHERE turn_id=?").run(turn);
  db.exec("CREATE TEMP TABLE saved AS SELECT * FROM local_runtime_turn_ingress");
  for (const change of ["status='accepted'", "status='aborted'", "status='failed'", "completed_at_ms=NULL",
    "accepted_sequence=NULL", "accepted_sequence=1", "source='cron'", "claim_source='team'",
    "input_metadata_json='{}'", "input_metadata_json='bad'", "input_metadata_json=json_set(input_metadata_json,'$.source','system')",
    "input_metadata_json=json_set(input_metadata_json,'$.foreground',0)"]) {
    set(change);
    assert.throws(read, /incomplete|unsupported/, change);
    assert.throws(history, /incomplete|unsupported/, change);
    db.exec("DELETE FROM local_runtime_turn_ingress; INSERT INTO local_runtime_turn_ingress SELECT * FROM saved");
  }
  addTurn(id, {}); // completed receipt with no corresponding visible result
  assert.throws(read, /incomplete/);
  assert.throws(history, /incomplete/);
  addTurn(id, { request: "latest" });
  assert.throws(read, /incomplete/);
  assert.throws(history, /incomplete/);
});

test("MiniMax rechecks visibility, project, timestamp, title and runtime before reading any text", async t => {
  const { db, read, row } = await fixture(t);
  for (const change of [{ directory: path.dirname(row.directory) }, { at: row.at + 1 }, { title: "changed" },
    { tool: "codex" }, { nativeId: "wrong" }, { nativeId: "../bad" }]) assert.throws(() => read({ ...row, ...change }), /changed/);
  for (const status of ["error", "started", "interrupted", "aborted"]) {
    db.prepare("UPDATE local_runtime_sessions SET status=?").run(status);
    assert.throws(read, /incomplete/);
  }
  db.exec("UPDATE local_runtime_sessions SET status='idle'; PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
  for (const change of ["archived=1", "visibility='hidden'", "parent_session_id='parent'", "origin_cron_id='scheduler'",
    "updated_at_ms=updated_at_ms+1", "project_workspace_dir='different'"]) {
    db.exec("UPDATE local_runtime_sessions SET " + change);
    assert.throws(read, /changed/, change);
    db.prepare("UPDATE local_runtime_sessions SET archived=0, visibility='visible', parent_session_id=NULL, " +
      "origin_cron_id=NULL, updated_at_ms=?, project_workspace_dir=workspace_dir").run(at);
  }
  assert.deepEqual(read(), pair);
  db.exec("UPDATE local_runtime_projects SET hidden=1");
  assert.throws(read, /changed/);
});

test("MiniMax never promotes a tool response, partial text, hidden origin or mixed message pair", async t => {
  const { db, read, alter, turn } = await fixture(t);
  for (const bad of [{ role: "system" }, { source: "team" }, { turnId: "wrong" }, { turn_id: "wrong" }, { msg_id: "other" },
    { query_key: "wrong" }, { msg_type: 2 }, { timestamp: at + 10000 }, { finish_reason: "aborted" }, { finish_reason: "length" },
    { finish_reason: "error" }, { finish_reason: null }, { kind: "compaction" }, { displayKind: "greeting" },
    { tool_calls: [{ content: "private" }] }, { delivered_as: "note" }, { display: false }, { hidden: true },
    { sourceContext: { origin: "note" } }, { forkOrigin: { sourceSessionId: "other" } },
    { msg_content: " " }, { msg_content: { text: "unsafe" } }, { msg_content: "<think>private</think>" },
    { msg_content: "leading\0more" }, { msg_content: JSON.stringify({ eventType: "internal" }) }]) {
    const reset = alter("assistant", bad);
    assert.throws(read, /incomplete|unsupported/, JSON.stringify(bad));
    reset();
  }
  alter("user", { origin: "system" });
  assert.throws(read, /incomplete/);
  alter("user", { origin: undefined });
  assert.deepEqual(read(), pair);
  db.prepare("INSERT INTO local_runtime_message_rows SELECT NULL,session_id,msg_id,role,turn_id,created_at_ms," +
    "data_json,source,source_context_json FROM local_runtime_message_rows WHERE turn_id=? AND role='user'").run(turn);
  assert.throws(read, /incomplete/);
});

test("MiniMax rejects oversized records, corrupt JSON and unsupported schemas without leaking raw diagnostics", async t => {
  const { db, read, alter } = await fixture(t);
  for (const bad of [{ msg_content: "密".repeat(50000) }, { thinking: "x".repeat(530000) }]) {
    const reset = alter("assistant", bad);
    assert.throws(read, { message: "oversize" });
    reset();
  }
  db.exec("UPDATE local_runtime_message_rows SET data_json='{private'");
  assert.throws(read, { message: "incomplete" });
  db.exec("ALTER TABLE local_runtime_message_rows ADD COLUMN owner_id TEXT");
  assert.throws(read, { message: "unsupported" });
  db.exec("DROP TABLE local_runtime_message_rows; CREATE VIEW local_runtime_message_rows AS SELECT 'private' AS data_json");
  assert.throws(read, { message: "unsupported" });
});

test("MiniMax title-only schema is not sufficient evidence for reading a transcript", async t => {
  const { read } = await fixture(t, { withMessages: false });
  assert.throws(read, { message: "unsupported" });
});

test("MiniMax rejects database links and never searches for an alternate profile", async t => {
  const { file, read, options, row } = await fixture(t);
  assert.throws(() => read(row, { ...options, env: { MINIMAX_DATA_DIR: path.join(options.home, "missing") } }), /missing/);
  const scratch = path.join(options.home, "redirect");
  fs.linkSync(file, scratch);
  assert.throws(read, /unsupported/);
  fs.unlinkSync(scratch);
  if (process.platform !== "win32") {
    fs.renameSync(file, scratch);
    fs.symlinkSync(scratch, file);
    assert.throws(read, /unsupported/);
  }
});

test("MiniMax discards a snapshot when a concurrent WAL commit archives the selected session", async t => {
  const { db, read, history } = await fixture(t);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
  const prepare = DatabaseSync.prototype.prepare;
  let changed = false;
  t.mock.method(DatabaseSync.prototype, "prepare", function (sql) {
    if (!changed && sql.startsWith("WITH last AS")) {
      db.exec("UPDATE local_runtime_sessions SET archived=1");
      changed = true;
    }
    return prepare.call(this, sql);
  });
  assert.throws(read, /changed/);
  assert.ok(changed);
  db.exec("UPDATE local_runtime_sessions SET archived=0");
  changed = false;
  assert.throws(history, /changed/);
  assert.ok(changed);
});

test("MiniMax history follows admission order even with tied times, interleaved sessions and tool calls", async t => {
  const { db, history, read, row, add, addTurn, alter, id, file } = await fixture(t);
  const foreign = add(row.directory, { at });
  addTurn(foreign, { request: "foreign request", reply: "foreign reply" });
  const third = { request: "请确认发布", reply: "已提交审核。" };
  addTurn(id, third);
  alter("assistant", { thinking: "private", usage: { reasoning: 25 } });
  db.exec("UPDATE local_runtime_message_rows SET id=id+10 WHERE id>=2");
  const insert = db.prepare(`INSERT INTO local_runtime_message_rows
    SELECT ?,session_id,?,?,turn_id,created_at_ms,?,source,source_context_json
    FROM local_runtime_message_rows WHERE id=1`);
  insert.run(2, "call", "assistant", JSON.stringify({ role: "assistant", finish_reason: "tool_calls", tool_calls: ["internal"] }));
  insert.run(3, "result", "tool", JSON.stringify({ role: "tool", msg_content: "private" }));
  const before = fs.readFileSync(file);
  assert.deepEqual(history(), [earlier, pair, third]);
  assert.deepEqual(read(), third);
  assert.deepEqual(fs.readFileSync(file), before);
});

test("history never silently skips a failed or untrusted older turn, even when the current pair is safe", async t => {
  const { db, history, read, alter } = await fixture(t);
  const prior = db.prepare("SELECT turn_id FROM local_runtime_turn_ingress ORDER BY accepted_sequence LIMIT 1").get().turn_id;
  db.exec("CREATE TEMP TABLE saved AS SELECT * FROM local_runtime_turn_ingress");
  for (const patch of ["status='aborted'", "status='failed'", "status='accepted'", "source='cron'",
    "accepted_sequence=3", "completed_at_ms=completed_at_ms+2000", "input_metadata_json='{}'"]) {
    db.prepare("UPDATE local_runtime_turn_ingress SET " + patch + " WHERE turn_id=?").run(prior);
    assert.throws(history, /incomplete|unsupported/, patch);
    if (patch !== "accepted_sequence=3") assert.deepEqual(read(), pair);
    db.exec("DELETE FROM local_runtime_turn_ingress; INSERT INTO local_runtime_turn_ingress SELECT * FROM saved");
  }
  for (const change of [{ forkOrigin: { sourceSessionId: "foreign" } }, { hidden: true },
    { query_key: "wrong" }, { finish_reason: "error" }, { msg_content: "<think>private</think>" }]) {
    const reset = alter("assistant", change, prior);
    assert.throws(history, /incomplete|unsupported/);
    assert.deepEqual(read(), pair);
    reset();
  }
  assert.deepEqual(history(), [earlier, pair]);
});

test("orphan, crossed, duplicate and missing display rows cannot form a stitched history", async t => {
  const { db, history, read } = await fixture(t);
  db.exec("CREATE TEMP TABLE admissions AS SELECT * FROM local_runtime_turn_ingress; " +
    "CREATE TEMP TABLE messages AS SELECT * FROM local_runtime_message_rows");
  for (const patch of [
    "DELETE FROM local_runtime_turn_ingress WHERE accepted_sequence=1",
    "DELETE FROM local_runtime_message_rows WHERE id=2",
    "UPDATE local_runtime_message_rows SET turn_id='detached' WHERE id=1",
    "UPDATE local_runtime_message_rows SET turn_id=NULL WHERE id=2",
    "UPDATE local_runtime_message_rows SET id=9 WHERE id=2",
    "UPDATE local_runtime_message_rows SET msg_id='user-1' WHERE id=2",
    "UPDATE local_runtime_message_rows SET id=id+4 WHERE id>=3; " +
      "INSERT INTO local_runtime_message_rows SELECT 3,session_id,'second','assistant',turn_id,created_at_ms," +
      "json_set(data_json,'$.msg_id','second'),source,NULL FROM local_runtime_message_rows WHERE id=2",
  ]) {
    db.exec(patch);
    assert.throws(history, /incomplete|unsupported/, patch);
    db.exec("DELETE FROM local_runtime_turn_ingress; INSERT INTO local_runtime_turn_ingress SELECT * FROM admissions; " +
      "DELETE FROM local_runtime_message_rows; INSERT INTO local_runtime_message_rows SELECT * FROM messages");
  }
  assert.deepEqual(read(), pair);
  assert.deepEqual(history(), [earlier, pair]);
});

test("history enforces the 100 turn ceiling without limiting single-turn extraction", async t => {
  const { history, read, addTurn, id } = await fixture(t);
  for (let i = 2; i < 100; ++i) addTurn(id, pair);
  assert.equal(history().length, 100);
  addTurn(id, pair);
  assert.throws(history, { message: "oversize" });
  assert.deepEqual(read(), pair);
});

test("large tool traces have a bounded metadata scan and never yield a truncated conversation", async t => {
  const { history, read, db } = await fixture(t);
  db.exec(`UPDATE local_runtime_message_rows SET id=id+5000 WHERE id>=2;
    WITH RECURSIVE tool(n) AS (VALUES(2) UNION ALL SELECT n+1 FROM tool WHERE n<4093)
    INSERT INTO local_runtime_message_rows
      SELECT n, session_id, 'tool-'||n, 'tool', turn_id, created_at_ms,
        '{"role":"tool","msg_content":"not part of the conversation"}', source, NULL
      FROM local_runtime_message_rows, tool WHERE id=1`);
  assert.deepEqual(history(), [earlier, pair]);
  db.exec(`INSERT INTO local_runtime_message_rows SELECT 4094,session_id,'extra',role,turn_id,created_at_ms,
    data_json,source,NULL FROM local_runtime_message_rows WHERE id=2`);
  assert.throws(history, { message: "oversize" });
  assert.deepEqual(read(), pair);
});

test("history counts text per message and across all turns without truncation", async t => {
  const { db, history, read, addTurn, id } = await fixture(t, { withMessages: false });
  const full = { request: "a".repeat(65536), reply: "测".repeat(65536) };
  for (let i = 0; i < 4; i++) addTurn(id, full);
  assert.equal(history().length, 4);
  db.exec("UPDATE local_runtime_message_rows SET data_json=json_set(data_json,'$.msg_content','a') WHERE id=2");
  const oversize = db.prepare("UPDATE local_runtime_message_rows SET data_json=json_set(data_json,'$.msg_content',?) WHERE id=1");
  oversize.run("a".repeat(65537));
  assert.throws(history, { message: "oversize" });
  oversize.run(full.request);
  addTurn(id, { request: full.request, reply: "a" });
  assert.throws(history, { message: "oversize" });
  assert.equal(read().reply, "a");
});
