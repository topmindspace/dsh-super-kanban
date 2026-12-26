import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { readExternalTurn } from "../server/external-turn.mjs";
import { readLocalIndex } from "../server/local-sources.mjs";
import { readWorkBuddyHistory, readWorkBuddyTranscript } from "../server/workbuddy-transcript.mjs";

const hexId = () => randomUUID().replaceAll("-", "");
const rawUsage = finish_reason => ({ model_calls: [{ attempt_no: 1, result: "success", finish_reason }] });
const pair = n => ({ request: "测试支付 " + n, reply: "已完成检查 " + n + "。\n下一步：核对订单。" });

// Reduced from isolated 5.13.2 bundled CLI runs (two successes and a
// failed continuation). The desktop index is synthetic, not a user's DB.
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-wb-"));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  const directory = path.resolve(home, "project--中文");
  const key = directory.replace(/[/\\:]+/g, "-").replace(/-+/g, "-").replace(/^-/, "");
  const root = path.join(home, ".workbuddy");
  const dbFile = path.join(root, "workbuddy.db");
  const id = randomUUID(), log = path.join(root, "projects", key, id + ".jsonl");
  const row = { tool: "workbuddy", nativeId: id, title: "测试支付", at: Date.now() - 3000, directory };
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const sql = (statement, ...args) => {
    const db = new DatabaseSync(dbFile);
    try {
      if (args.length) db.prepare(statement).run(...args);
      else db.exec(statement);
    } finally { db.close(); }
  };
  sql(`CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT, cwd TEXT, title TEXT, custom_title TEXT, status TEXT,
    created_at INTEGER, updated_at INTEGER, last_activity_at INTEGER, deleted_at INTEGER, is_playground INTEGER,
    is_background_automation INTEGER, visibility TEXT, transport TEXT);
    CREATE TABLE session_turn_interruptions (session_id TEXT, request_id TEXT, reason_code TEXT, presentation TEXT,
      PRIMARY KEY(session_id, request_id));`);
  sql("INSERT INTO sessions VALUES(?,'owner',?,'old',?,'Completed',?,?,?,NULL,0,NULL,NULL,'local')",
    id, directory, row.title, row.at - 10000, row.at, row.at);
  function records(count = 2) {
    const entries = [];
    let parentId;
    for (let n = 1; n <= count; n++) {
      const { request, reply } = pair(n);
      const providerData = { agent: "cli", conversationRequestId: hexId() };
      const common = { type: "message", cwd: directory, sessionId: id, _meta: { baggage: "fixture-private" } };
      const timestamp = row.at - 5000 + n * 4;
      const user = { ...common, id: randomUUID(), parentId, timestamp, role: "user", providerData,
        __codebuddyLocal: { sensitiveUserInputReviewed: true }, content: [{ type: "input_text", text: request }] };
      const assistant = { ...common, id: randomUUID(), parentId: user.id, timestamp: timestamp + 3,
        role: "assistant", providerData: { ...providerData, messageId: hexId(), stepSeq: n, model: "test", rawUsage: rawUsage("stop") },
        status: "completed", content: [{ type: "output_text", text: reply, providerData: { annotations: [] } }] };
      entries.push(user, { type: "file-history-snapshot", messageId: user.id, cwd: directory, timestamp: timestamp + 1,
        snapshot: { messageId: user.id, trackedFileBackups: ["fixture-private"] } },
      { type: "session-meta", sessionId: id, timestamp: timestamp + 2, id: randomUUID(), contextWindow: { id: hexId() } },
      assistant);
      parentId = assistant.id;
    }
    return entries;
  }
  const save = entries => fs.writeFileSync(log, entries.map(entry => JSON.stringify(entry) + "\n").join(""));
  save(records());
  return { home, log, dbFile, row, sql, records, save,
    read: (change = {}) => readWorkBuddyTranscript({ ...row, ...change }, { home }),
    history: () => readWorkBuddyHistory(row, { home }) };
}

// A CLI step can begin with a completed-looking commentary entry, then
// parallel calls with one model finish marker and independently timed results.
function toolRecords(f) {
  const entries = f.records();
  const user = entries[4], final = entries.pop();
  const base = { sessionId: user.sessionId, cwd: user.cwd };
  const pd = { ...user.providerData, model: "test", stepSeq: 2, messageId: hexId() };
  let time = user.timestamp + 10, prev = user.id;
  function append(item) {
    const entry = { ...base, id: randomUUID(), parentId: prev, timestamp: time++, ...item };
    prev = entry.id;
    entries.push(entry);
    return entry;
  }
  const comment = append({ type: "message", role: "assistant", status: "completed", providerData: { ...pd },
    content: [{ type: "output_text", text: "fixture-private-progress" }] });
  const call = (name, id, last) => append({
    type: "function_call", callId: id, name,
    arguments: JSON.stringify(name === "Read" ? { file_path: "fixture-private-path" } : { pattern: "fixture-private" }),
    providerData: { ...pd, argumentsDisplayText: "fixture-private", ...(last && { rawUsage: rawUsage("tool_calls") }) },
  });
  const result = item => append({
    type: "function_call_result", callId: item.callId, name: item.name, status: "completed",
    output: { type: "text", text: "fixture-private-result\n<system-reminder>fixture-private</system-reminder>" },
    providerData: { ...pd, toolResult: { title: "Read", content: "fixture-private-output" } },
  });
  const first = call("Read", "read-a", false), second = call("Glob", "lookup-b", true);
  const answerA = result(first), answerB = result(second);
  [answerA.timestamp, answerB.timestamp] = [answerB.timestamp, answerA.timestamp];
  pd.stepSeq++;
  pd.messageId = hexId();
  const third = call("Grep", "lookup-c", true), answerC = result(third);
  final.parentId = prev;
  final.timestamp = time;
  final.providerData.stepSeq = 4;
  entries.push(final);
  return { entries, comment, first, second, third, answerA, answerB, answerC, final };
}

test("WorkBuddy verifies parallel and consecutive read-only steps and exposes only the final text", async t => {
  const f = fixture(t);
  const { entries } = toolRecords(f);
  f.save(entries);
  assert.deepEqual(f.history(), [pair(1), pair(2)]);
  assert.deepEqual(f.read(), pair(2));
  const input = { tool: "workbuddy", directory: f.row.directory, page: { allTime: true, filter: "all" } };
  const review = await readExternalTurn({ row: f.row, input, history: true, language: "en" }, readLocalIndex, { home: f.home });
  assert.deepEqual(review.insight.timeline.map(e => e.request), [pair(1).request, pair(2).request]);
  assert.doesNotMatch(JSON.stringify(review), /fixture-private|toolResult|system-reminder|argumentsDisplayText/);
});

test("WorkBuddy requires an unambiguous final model stop even when the index and assistant say completed", t => {
  const f = fixture(t);
  for (const alter of [
    ({ final }) => { delete final.providerData.rawUsage; },
    ({ final }) => { final.providerData.rawUsage = rawUsage("length"); },
    ({ final }) => { final.providerData.rawUsage = rawUsage("tool_calls"); },
    ({ final }) => { final.providerData.rawUsage.model_calls[0].result = "failed"; },
    ({ final }) => { final.providerData.rawUsage.model_calls[0].attempt_no = 2; },
    ({ final }) => { final.providerData.rawUsage.model_calls.push({ result: "error" }); },
    ({ entries }) => { delete entries[3].providerData.rawUsage; },
    ({ entries, comment }) => { entries.length = entries.indexOf(comment) + 1; },
    ({ entries, second }) => { entries.length = entries.indexOf(second) + 1; },
    ({ entries, answerC }) => { entries.length = entries.indexOf(answerC) + 1; },
    ({ entries, comment }) => { comment.providerData.rawUsage = rawUsage("length"); entries.length = entries.indexOf(comment) + 1; },
  ]) {
    const sample = toolRecords(f);
    alter(sample);
    f.save(sample.entries);
    assert.throws(() => f.read(), /incomplete/);
    assert.throws(() => f.history(), /incomplete/);
  }
});

test("WorkBuddy refuses failed, hidden, duplicated, replayed, or mismatched calls without falling back", t => {
  const f = fixture(t);
  for (const alter of [
    ({ answerA }) => { answerA.status = "incomplete"; },
    ({ answerA }) => { answerA.providerData.toolResult.error = "failed"; },
    ({ answerA }) => { answerA.providerData.toolResult.rawResponse = { is_error: true }; },
    ({ answerC }) => { delete answerC.providerData.toolResult; },
    ({ answerC }) => { answerC.output.type = "image"; },
    ({ answerC }) => { answerC.output.is_error = true; },
    ({ answerA }) => { answerA.name = "Grep"; },
    ({ first, answerA }) => { first.name = answerA.name = "UnknownTool"; },
    ({ first }) => { first.arguments = "{invalid"; },
    ({ first }) => { first.arguments = "{}"; },
    ({ first }) => { first.providerData.rawUsage = rawUsage("tool_calls"); },
    ({ second }) => { second.providerData.rawUsage = rawUsage("stop"); },
    ({ second }) => { delete second.providerData.rawUsage; },
    ({ first, second }) => { second.callId = first.callId; },
    ({ answerA, answerB }) => { answerB.callId = answerA.callId; },
    ({ first, third, answerC }) => { third.callId = answerC.callId = first.callId; },
    ({ first, answerA }) => { answerA.timestamp = first.timestamp - 1; },
    ({ first }) => { first.providerData.conversationRequestId = hexId(); },
    ({ answerA }) => { answerA.providerData.messageId = hexId(); },
    ({ answerB }) => { answerB.providerData.stepSeq++; },
    ({ answerC }) => { answerC.providerData.agent = "subagent"; },
    ({ answerC }) => { answerC.providerData.skipRun = true; },
    ({ first }) => { first._meta = { hidden: true }; },
    ({ entries }) => { entries[0].__codebuddyLocal.sensitiveUserInputReviewed = false; },
    ({ second }) => { second.sessionId = randomUUID(); },
    ({ third }) => { third.cwd += "-other"; },
    ({ entries }) => { delete entries[0].sessionId; },
    ({ first }) => { first.parentId = randomUUID(); },
    ({ entries, answerB, third }) => { entries.splice(entries.indexOf(answerB), 1); third.parentId = answerB.parentId; },
    ({ final, first }) => { final.providerData.messageId = first.providerData.messageId; },
  ]) {
    const sample = toolRecords(f);
    alter(sample);
    f.save(sample.entries);
    assert.throws(() => f.read(), /incomplete|unsupported|changed/);
    assert.throws(() => f.history(), /incomplete|unsupported|changed/);
  }
});

test("WorkBuddy reads only the selected rows in parent order without changing source storage", async t => {
  const f = fixture(t);
  const before = [fs.readFileSync(f.log), fs.readFileSync(f.dbFile)];
  const input = { tool: "workbuddy", directory: f.row.directory, page: { allTime: true, filter: "all" } };
  const { rows } = await readLocalIndex(input, { home: f.home });
  assert.deepEqual(rows, [f.row]);
  assert.deepEqual(f.read(), pair(2));
  assert.deepEqual(f.history(), [pair(1), pair(2)]);
  assert.deepEqual([fs.readFileSync(f.log), fs.readFileSync(f.dbFile)], before);
  assert.deepEqual(fs.readdirSync(path.dirname(f.dbFile)).sort(), ["projects", "workbuddy.db"]);
  const second = Math.floor(f.row.at / 1000);
  f.sql("UPDATE sessions SET last_activity_at=?", second);
  assert.deepEqual(f.read({ at: second * 1000 }), pair(2));
});

test("WorkBuddy review rechecks the selected session and detects a change to earlier text only", async t => {
  const f = fixture(t);
  const input = { tool: "workbuddy", directory: f.row.directory, page: { allTime: true, filter: "all" } };
  const review = history => readExternalTurn({ row: f.row, input, history, language: "en" }, readLocalIndex, { home: f.home });
  const latest = await review(false);
  const all = await review(true);
  assert.equal(latest.insight.request, pair(2).request);
  assert.deepEqual(all.insight.timeline.map(entry => entry.request), [pair(1).request, pair(2).request]);
  assert.doesNotMatch(JSON.stringify([latest, all]), /fixture-private|conversationRequestId|providerData/);
  const entries = f.records();
  entries[0].content[0].text = "Different original request";
  f.save(entries);
  assert.equal((await review(false)).revision, latest.revision);
  assert.notEqual((await review(true)).revision, all.revision);
  f.sql("UPDATE sessions SET deleted_at=1");
  await assert.rejects(review(true), /changed/);
});

test("WorkBuddy rejects partial responses, failed or interrupted turns, and stale context rather than returning a previous answer", t => {
  const f = fixture(t);
  for (const alter of [
    entries => entries.pop(),
    entries => { entries[7].status = "incomplete"; entries[7].providerData.error = "failed"; },
    entries => { entries[7].providerData.skipRun = true; },
    entries => { entries[7].status = "in_progress"; },
    entries => { entries[3].status = "failed"; },
    entries => { entries[4].parentId = entries[0].id; },
    entries => { entries[7].providerData.conversationRequestId = entries[3].providerData.conversationRequestId; },
    entries => { entries[7].providerData.stepSeq++; },
    entries => { entries[6].meta = { parentSessionId: "branch" }; },
    entries => { entries[7].id = entries[0].id; },
    entries => { entries[0].parentId = randomUUID(); },
    entries => { entries[7].timestamp = f.row.at + 1; },
    entries => { entries[7].timestamp = entries[0].timestamp; },
    entries => { entries[4].cwd += "-other"; },
    entries => { entries[0].sessionId = randomUUID(); },
    entries => entries.push({ type: "future-rollback" }),
  ]) {
    const entries = f.records();
    alter(entries);
    f.save(entries);
    assert.throws(() => f.read(), /incomplete|unsupported|changed/);
    assert.throws(() => f.history(), /incomplete|unsupported|changed/);
  }
  f.save(f.records());
  f.sql("INSERT INTO session_turn_interruptions VALUES(?,?,'cancelled',NULL)", f.row.nativeId, hexId());
  assert.throws(() => f.read(), /incomplete/);
  assert.throws(() => f.history(), /incomplete/);
});

test("WorkBuddy never imports internal, tool, context, or delegated text", t => {
  const f = fixture(t);
  for (const alter of [
    entries => { entries[0].providerData.teammateMessage = { from: "other" }; },
    entries => { entries[4].providerData.agent = "compact"; },
    entries => { entries[4].providerData.isCompactInternal = true; },
    entries => { entries[7].content[0].type = "reasoning"; },
    entries => { entries[7].content[0].hidden = true; },
    entries => { entries[4].content[0].text = "<system-reminder>private</system-reminder>question"; },
    entries => { entries[7].content[0].text = "<think>private</think>reply"; },
    entries => { entries[0].content[0].providerData = { content: "private" }; },
    entries => { entries[7].content.push({ type: "tool_call", text: "private" }); },
    entries => { entries.splice(4, 0, { type: "tool_result", content: "private" }); },
  ]) {
    const entries = f.records();
    alter(entries);
    f.save(entries);
    assert.throws(() => f.read(), /unsupported/);
    assert.throws(() => f.history(), /unsupported/);
  }
});

test("WorkBuddy checks index schema, owner, exact title, visibility, timestamps and completion", t => {
  const f = fixture(t);
  for (const update of [{ tool: "dsh" }, { nativeId: "../escape" }, { title: "old" }, { at: f.row.at + 1 }]) {
    assert.throws(() => f.read(update), /unsupported|changed/);
  }
  const original = fs.readFileSync(f.dbFile);
  for (const edit of [
    "UPDATE sessions SET status='Running'", "UPDATE sessions SET created_at=updated_at",
    "UPDATE sessions SET deleted_at=1", "UPDATE sessions SET visibility='hidden'", "UPDATE sessions SET user_id=''",
    "UPDATE sessions SET is_playground=1", "UPDATE sessions SET is_background_automation=1",
    "UPDATE sessions SET transport='cloud'", "INSERT INTO sessions(id,user_id) VALUES('other','other')",
    "DROP TABLE session_turn_interruptions", "ALTER TABLE sessions RENAME TO old; CREATE VIEW sessions AS SELECT * FROM old",
  ]) {
    fs.writeFileSync(f.dbFile, original);
    f.sql(edit);
    assert.throws(() => f.history(), /unsupported|changed|incomplete/);
  }
});

test("WorkBuddy enforces turn, text, total, and file limits and rejects truncated or malformed records", t => {
  const f = fixture(t);
  f.save(f.records(100));
  assert.equal(f.history().length, 100);
  f.save(f.records(101));
  assert.throws(() => f.history(), /oversize/);
  assert.deepEqual(f.read(), pair(101));
  const entries = f.records(5);
  for (const entry of entries.filter(e => e.type === "message")) entry.content[0].text = "x".repeat(65536);
  f.save(entries.slice(0, 16));
  assert.equal(f.history().length, 4);
  f.save(entries);
  assert.throws(() => f.history(), /oversize/);
  entries.at(-1).content[0].text += "y";
  f.save(entries);
  assert.throws(() => f.read(), /oversize/);
  f.save(f.records());
  fs.truncateSync(f.log, fs.statSync(f.log).size - 1);
  assert.throws(() => f.history(), /incomplete/);
  fs.writeFileSync(f.log, Buffer.from([255, 10]));
  assert.throws(() => f.read(), /unsupported/);
  fs.truncateSync(f.log, 16 * 1024 * 1024 + 1);
  assert.throws(() => f.read(), /oversize/);
});

test("WorkBuddy refuses linked files, replacement, and parent directory aliases", t => {
  const f = fixture(t);
  const other = path.join(f.home, "outside.jsonl");
  fs.renameSync(f.log, other);
  assert.throws(() => f.read(), /unsupported/);
  fs.renameSync(other, f.log);
  fs.linkSync(f.log, other);
  assert.throws(() => f.read(), /unsupported/);
  fs.unlinkSync(f.log);
  fs.symlinkSync(other, f.log);
  assert.throws(() => f.history(), /unsupported/);
  fs.unlinkSync(f.log);
  fs.renameSync(other, f.log);
  const folder = path.dirname(f.log);
  fs.renameSync(folder, folder + "-other");
  fs.symlinkSync(folder + "-other", folder, "dir");
  assert.throws(() => f.read(), /unsupported/);
  fs.unlinkSync(folder);
  fs.renameSync(folder + "-other", folder);
  const read = fs.readSync;
  t.mock.method(fs, "readSync", (...args) => {
    const size = read(...args);
    fs.renameSync(f.log, other);
    f.save(f.records());
    return size;
  });
  assert.throws(() => f.read(), /changed/);
});

test("WorkBuddy releases its SQLite snapshot before reading JSONL and revalidates only the selected session and owner", t => {
  const f = fixture(t);
  f.sql("PRAGMA journal_mode=WAL; CREATE TABLE other (n INTEGER)");
  const read = fs.readSync;
  let write = "INSERT INTO other VALUES(1)";
  t.mock.method(fs,"readSync",(...args) => {
    const size = read(...args);
    f.sql(write);
    return size;
  });
  assert.ok(f.read());
  write = "UPDATE sessions SET user_id='other'";
  assert.throws(() => f.read(), /changed/);
});
