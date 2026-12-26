// Only synthetic sessions in private temporary homes. No CLI, cloud or model.
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { previewLocalIndex, readLocalIndex } from "../server/local-sources.mjs";
import { readExternalTurn } from "../server/external-turn.mjs";
import { readAgentLog } from "../server/agent-log-transcript.mjs";
import { createLocalSourceController } from "../server/local-source-commands.mjs";
import { createExternalImport } from "../server/external-import.mjs";
import { normalizeConnections, SUGGESTED_TOOLS } from "../server/source-records.mjs";

const directory = path.resolve("synthetic", "项目-test"), secret = "PRIVATE_SENTINEL";
const another = path.resolve("synthetic", "项目", "test"); // same pi slug
const request = "Check the payment integration", reply = "Progress: 70%\nDeliverable: docs/payment.md";
const pairs = [{ request: "Review the design", reply: "Ready to test" }, { request, reply }];
const iso = ms => new Date(ms).toISOString();
const log = rows => rows.map(r => JSON.stringify(r)).join("\n") + "\n";
const block = text => ({ type: "text", text });
const read = (f, tool, opts = {}) => readLocalIndex({ tool, directory, ...opts }, f);
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-log-"));
  const env = { PI_CODING_AGENT_DIR: path.join(home, ".pi", "agent"), GROK_HOME: path.join(home, ".grok") };
  const f = { home, env, now: Date.now() - 100 };
  t.after(() => {
    // Windows denies removal while the fixture's SQLite writer is open.
    if (f.db?.isOpen) f.db.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  return f;
}
function pi(f, { id = randomUUID(), cwd = directory, at = f.now, title = "Project title", header = {} } = {}) {
  const timestamp = iso(at - 100);
  const file = path.join(f.env.PI_CODING_AGENT_DIR, "sessions", "--" + cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-") + "--",
    timestamp.replace(/[:.]/g, "-") + "_" + id + ".jsonl");
  const user = (id, parentId, content) => ({ type: "message", id, parentId, timestamp: iso(at), message: { role: "user", content, timestamp: at } });
  const answer = (id, parentId, text) => ({ type: "message", id, parentId, timestamp: iso(at), message: {
    role: "assistant", stopReason: "stop", content: [{ type: "thinking", thinking: secret }, block(text)] } });
  const rows = [{ type: "session", version: 3, id, timestamp, cwd, ...header },
    user("u", null, pairs[0].request), answer("a", "u", pairs[0].reply),
    user("x", "a", secret), answer("y", "x", secret),
    { type: "branch_summary", parentId: "a", id: "b", fromId: "y", summary: secret },
    user("v", "b", [block(request)]), answer("z", "v", reply),
    { type: "session_info", id: "s", parentId: "z", name: title }];
  write(file, log(rows));
  return { file, rows, id, user };
}
function grok(f, { id = randomUUID(), cwd = directory, group = encodeURIComponent(cwd), at = f.now, extra = {} } = {}) {
  const folder = path.join(f.env.GROK_HOME, "sessions", group, id);
  const rows = [];
  for (const { request, reply } of pairs) {
    const promptId = randomUUID();
    const update = (sessionUpdate, values) => rows.push({
      timestamp: Math.floor(at / 1000), method: sessionUpdate === "turn_completed" ? "_x.ai/session/update" : "session/update",
      params: { sessionId: id, update: { sessionUpdate, ...values }, _meta: { promptId, eventId: id + "-" + rows.length } },
    });
    update("user_message_chunk", { content: block(request) });
    update("agent_thought_chunk", { content: block(secret) });
    update("agent_message_chunk", { content: block(secret) });
    update("tool_call", { toolCallId: "read", status: "pending" });
    update("tool_call_update", { toolCallId: "read", status: "completed", rawOutput: secret });
    update("agent_message_chunk", { content: block(reply) });
    update("turn_completed", { stop_reason: "end_turn", prompt_id: promptId });
  }
  const info = { info: { id, cwd }, created_at: iso(at - 100), updated_at: iso(at).replace("Z", "123456Z"),
    generated_title: "Project title", session_summary: secret, last_recap: secret, num_messages: rows.length, ...extra };
  const meta = write(path.join(folder, "summary.json"), JSON.stringify(info));
  const file = write(path.join(folder, "updates.jsonl"), log(rows));
  return { file, rows, id, info, meta };
}
function host(f, id = randomUUID(), patch = {}) {
  const folder = path.join(f.env.GROK_HOME, "agent-host", "sessions", id);
  const record = { sessionId: id, schemaVersion: 1, origin: "host-native", createdAtMs: f.now - 30,
    updatedAtMs: f.now, workspacePaths: [directory], title: "Modern", isArchived: false, ...patch };
  write(path.join(folder, "meta.json"), JSON.stringify(record));
  return { folder, id };
}
function antigravity(f) {
  const id = randomUUID(), base = path.join(f.home, ".gemini", "antigravity");
  const rows = pairs.flatMap(({ request, reply }) => [
    { source: "USER_EXPLICIT", type: "USER_INPUT", content: request },
    { source: "SYSTEM", type: "SYSTEM_MESSAGE", content: secret },
    { source: "MODEL", type: "PLANNER_RESPONSE", thinking: secret, content: reply },
  ]).map((data, step_index) => ({ step_index, ...data, status: "DONE" }));
  const file = write(path.join(base, "brain", id, ".system_generated", "logs", "transcript.jsonl"), log(rows));
  const db = new DatabaseSync(path.join(base, "conversation_summaries.db"));
  f.db = db;
  db.exec("CREATE TABLE conversation_summaries(conversation_id, title, workspace_uris, last_modified_time, nesting_depth, parent_conversation_id, status, not_fully_idle, killed, step_count, last_user_input_step_index)");
  db.prepare("INSERT INTO conversation_summaries VALUES(?, 'Project title', ?, ?, 0, '', 'CASCADE_RUN_STATUS_IDLE', 0, 0, 6, 3)")
    .run(id, JSON.stringify([pathToFileURL(directory).href]), iso(f.now));
  return { file, rows, id, db };
}
const make = { pi, grok };
for (const tool of ["pi", "grok", "antigravity"]) {
  test(tool + " selects an exact session and projects only visible final turns, then rejects a rewritten tail", async t => {
    const f = fixture(t), sample = tool === "antigravity" ? antigravity(f) : make[tool](f);
    const { rows: [row] } = await read(f, tool);
    assert.equal(row.at, f.now);
    assert.equal(row.title, "Project title");
    assert.deepEqual(Object.keys(row).sort(), ["at", "directory", "nativeId", "title", "tool"]);
    assert.deepEqual(readAgentLog(row, f), pairs[1]);
    assert.deepEqual(readAgentLog(row, f, true), pairs);
    const input = { directory, tool, ids: [row.nativeId] };
    const turn = (flags = {}) => readExternalTurn({ row, input, language: "en", ...flags }, readLocalIndex, f);
    const one = await turn(), all = await turn({ history: true });
    assert.equal(one.insight.progress, 70);
    assert.notEqual(one.revision, all.revision);
    assert.doesNotMatch(JSON.stringify([one, all, row]), /PRIVATE_SENTINEL|updates\.jsonl|\.pi\/|\.gemini\//);
    write(sample.file, log(sample.rows).replace("Ready to test", "Already tested"));
    assert.equal((await turn()).revision, one.revision);
    assert.notEqual((await turn({ history: true })).revision, all.revision);
    write(sample.file, log(sample.rows) + '{"partial":');
    await assert.rejects(turn(), /incomplete|changed/);
    await assert.rejects(turn({ history: true }), /incomplete|changed/);
    assert.deepEqual(await turn({ metadataOnly: true }), { revision: "manual" });
    assert.throws(() => readAgentLog({ ...row, directory: another }, f), /changed|unsupported/);
  });
}
for (const tool of ["pi", "grok"]) {
  test(tool + " worker discovers only metadata, prevents cross-directory claims, and uses the host override", async t => {
    const f = fixture(t), id = randomUUID(), name = tool === "pi" ? "PI_CODING_AGENT_DIR" : "GROK_HOME";
    const saved = process.env[name];
    process.env[name] = f.env[name];
    t.after(() => { if (saved === undefined) delete process.env[name]; else process.env[name] = saved; });
    if (tool === "pi" && process.env.PI_CODING_AGENT_SESSION_DIR !== undefined) {
      const flat = process.env.PI_CODING_AGENT_SESSION_DIR;
      delete process.env.PI_CODING_AGENT_SESSION_DIR;
      t.after(() => { process.env.PI_CODING_AGENT_SESSION_DIR = flat; });
    }
    make[tool](f, { id });
    make[tool](f, { id: tool === "pi" ? "distinct" : id, cwd: another, at: f.now - 1000 });
    const folders = await previewLocalIndex({ tool, discover: true });
    assert.deepEqual(folders.directories, [{ directory, at: f.now }, { directory: another, at: f.now - 1000 }]);
    assert.deepEqual((await read(f, tool, { matchDirectories: [directory, f.home] })).directories, [directory]);
    assert.deepEqual(await read(f, tool, { matchOnly: true }), { matched: true });
    assert.deepEqual(await read(f, tool, { matchOnly: true, directory: f.home }), { matched: false });
    const { rows } = await previewLocalIndex({ tool, directory });
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.equal(row.title, "Project title");
    assert.equal((await read(f, tool, { directory: another, ids: [row.nativeId] })).rows.length, 0);
    assert.deepEqual((await read(f, tool, { page: { filter: "all", query: id, titlesOnly: true } })).rows, []);
    const review = await previewLocalIndex({ turnRequest: { row, input: { tool, directory, ids: [row.nativeId] } } });
    assert.equal(review.insight.progress, 70);
    assert.doesNotMatch(JSON.stringify([review, rows]), /PRIVATE_SENTINEL/);
  });

  test(tool + " filters before pagination, handles old linked IDs and rejects stale activity at intake", async t => {
    const f = fixture(t), oldAt = f.now - 8 * 86400000;
    make[tool](f, { at: oldAt });
    for (let i = 0; i < 52; i++) make[tool](f, { at: f.now - i });
    make[tool](f, { at: f.now + 600000 });
    const first = await read(f, tool);
    assert.equal(first.rows.length, 50);
    assert.ok(first.more);
    const [one, two] = first.rows.map(r => r.nativeId);
    const end = await read(f, tool, { page: { offset: 50, filter: "all", allTime: true, ignored: [one] } });
    assert.deepEqual(end.rows.map(r => r.at), [f.now - 51, oldAt]);
    assert.equal(end.more, false);
    const ids = [end.rows[1].nativeId];
    assert.deepEqual((await read(f, tool, { ids })).rows, end.rows.slice(1));
    const intake = await read(f, tool, { page: { filter: "new", owned: [two] }, importSince: f.now - 1 });
    assert.deepEqual(intake.rows.map(r => r.nativeId), [one]);
  });

  test(tool + " skips file redirects and reports individual access failures only in permitted partial modes", async t => {
    const f = fixture(t);
    const a = make[tool](f), b = make[tool](f, { at: f.now - 5 });
    const ids = (await read(f, tool)).rows.map(r => r.nativeId);
    const original = fs.openSync;
    const mock = t.mock.method(fs, "openSync", function(file, ...args) {
      if (file === (a.meta || a.file)) throw Object.assign(new Error(secret), { code: "EACCES" });
      return original.call(this, file, ...args);
    });
    const partial = await read(f, tool, { partialLinked: true, ids });
    assert.equal(partial.warning, "permission");
    assert.deepEqual(partial.rows.map(r => r.nativeId), [ids[1]]);
    assert.equal((await read(f, tool, { discover: true })).warning, "permission");
    await assert.rejects(read(f, tool), { code: "EACCES" });
    assert.deepEqual((await read(f, tool, { ids: [ids[1]] })).rows, partial.rows);
    mock.mock.restore();
    const candidate = a.meta || a.file;
    const moved = path.join(f.home, "private");
    fs.renameSync(candidate, moved);
    fs.symlinkSync(moved, candidate);
    fs.linkSync(b.file, path.join(f.home, "hardlink"));
    assert.deepEqual((await read(f, tool)).rows, []);
    const root = tool === "pi" ? f.env.PI_CODING_AGENT_DIR : f.env.GROK_HOME;
    fs.renameSync(root, root + "-moved");
    fs.symlinkSync(root + "-moved", root, "dir");
    await assert.rejects(read(f, tool), /unsupported/);
  });
}

test("pi verifies header, filename, exact cwd and current leaf; no automatic intake from a copy or an unverified fork", async t => {
  const f = fixture(t);
  for (const header of [{ id: "different" }, { version: 4 }, { timestamp: iso(100) }, { cwd: f.home }, { parentSession: "/private" }]) pi(f, { header });
  const sample = pi(f, { id: "my.test-id_1", title: "" });
  const { rows } = await read(f, "pi");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].titleFallback, true);
  assert.match(rows[0].title, /^pi · /);
  assert.deepEqual((await read(f, "pi", { page: { filter: "all", query: "pi ·", titlesOnly: true } })).rows, []);
  const same = pi(f, { id: "my.test-id_1", at: f.now - 1000 });
  assert.notEqual((await read(f, "pi")).rows[1].nativeId, rows[0].nativeId);
  const contents = sample.rows;
  for (const tail of [sample.user("v2", "s", "pending"), { type: "custom", id: "s", parentId: "s" },
    { type: "message", parentId: "absent", id: "lost" }]) {
    write(sample.file, log([...contents, tail]));
    assert.throws(() => readAgentLog(rows[0], f), /incomplete/);
  }
  write(sample.file, log(contents).replace('"role":"assistant"', '"role":"user","role":"assistant"'));
  assert.throws(() => readAgentLog(rows[0], f), /incomplete/);
  write(sample.file, log(contents));
  fs.utimesSync(same.file, new Date(), new Date());
  assert.deepEqual((await read(f, "pi", { page: { filter: "new" }, importSince: f.now })).rows, rows);
  fs.truncateSync(sample.file, 17 * 1024 * 1024);
  const large = (await read(f, "pi")).rows[0];
  assert.throws(() => readAgentLog(large, f), /oversize/);
});

test("pi's explicit flat store replaces the default tree without changing the identity of a moved session", async t => {
  const f = fixture(t), sample = pi(f);
  const { rows: [row] } = await read(f, "pi");
  const flat = path.join(f.home, "flat");
  f.env.PI_CODING_AGENT_SESSION_DIR = flat;
  await assert.rejects(read(f, "pi"), /missing/);
  fs.mkdirSync(flat);
  assert.deepEqual((await read(f, "pi")).rows, []);
  fs.renameSync(sample.file, path.join(flat, path.basename(sample.file)));
  const other = pi(f, { cwd: another, at: f.now - 5 });
  fs.renameSync(other.file, path.join(flat, path.basename(other.file)));
  pi(f); // stale entry in the default store must not be merged
  assert.deepEqual((await read(f, "pi", { discover: true })).directories,
    [{ directory, at: f.now }, { directory: another, at: f.now - 5 }]);
  assert.deepEqual((await read(f, "pi", { ids: [row.nativeId], partialLinked: true })).rows, [row]);
  assert.deepEqual((await read(f, "pi", { directory: another, ids: [row.nativeId] })).rows, []);
  assert.deepEqual(readAgentLog(row, f, true), pairs);
  for (const bad of [".", "../other", path.parse(flat).root]) {
    f.env.PI_CODING_AGENT_SESSION_DIR = bad;
    await assert.rejects(read(f, "pi"), /unsupported/);
  }
  fs.renameSync(flat, flat + ".old");
  fs.symlinkSync(flat + ".old", flat, "dir");
  f.env.PI_CODING_AGENT_SESSION_DIR = flat;
  await assert.rejects(read(f, "pi"), /unsupported/);
});

test("pi reads an activity record spanning both 64 KiB windows once, without exposing its contents", async t => {
  const f = fixture(t), sample = pi(f, { at: f.now - 50 });
  const latest = sample.rows.at(-2);
  latest.message.timestamp = f.now;
  latest.message.content[0].thinking = secret + "私".repeat(30000);
  write(sample.file, log(sample.rows));
  const { rows: [row] } = await read(f, "pi", { page: { filter: "new" }, importSince: f.now });
  assert.equal(row.at, f.now);
  assert.deepEqual(readAgentLog(row, f), pairs.at(-1));
  assert.doesNotMatch(JSON.stringify(row), /PRIVATE_SENTINEL|私/);
  for (const patch of [{ content: undefined }, { hidden: true }, { _meta: { synthetic: true } }]) {
    write(sample.file, log(sample.rows.map(entry => entry === latest
      ? { ...entry, message: { ...entry.message, ...patch } } : entry)));
    assert.deepEqual((await read(f, "pi", { page: { filter: "new" }, importSince: f.now })).rows, []);
  }
});

test("Grok maps oversized directory names only when a bounded .cwd file and the session metadata agree", async t => {
  const f = fixture(t), cwd = path.join(directory, "空间".repeat(25)), group = "project-2efc1905";
  const sample = grok(f, { cwd, group });
  const marker = path.join(f.env.GROK_HOME, "sessions", group, ".cwd");
  const folders = async () => (await read(f, "grok", { discover: true })).directories;
  for (const bad of [cwd + "-elsewhere", directory, "../private", cwd + "\nmore", "X".repeat(17000)]) {
    write(marker, bad);
    assert.deepEqual(await folders(), []);
  }
  write(marker, cwd + "\n");
  assert.deepEqual(await folders(), [{ directory: cwd, at: f.now }]);
  assert.deepEqual((await read(f, "grok", { matchDirectories: [directory, cwd] })).directories, [cwd]);
  const { rows: [row] } = await read(f, "grok", { directory: cwd });
  assert.equal(row.directory, cwd);
  assert.deepEqual(readAgentLog(row, f, true), pairs);
  assert.deepEqual((await read(f, "grok", { directory: cwd, ids: [row.nativeId] })).rows, [row]);
  assert.deepEqual((await read(f, "grok", { ids: [row.nativeId] })).rows, []);
  write(sample.meta, JSON.stringify({ ...sample.info, info: { id: sample.id, cwd: directory } }));
  assert.deepEqual(await folders(), []);
  write(sample.meta, JSON.stringify(sample.info));
  fs.renameSync(marker, marker + ".other");
  fs.symlinkSync(marker + ".other", marker);
  assert.deepEqual(await folders(), []);
  assert.throws(() => readAgentLog(row, f), /changed/);
});

test("Grok rejects foreign summaries, nested and hidden ACP events, missing completion, rollback and count drift", async t => {
  const f = fixture(t);
  const sample = grok(f);
  for (const extra of [{ info: { id: randomUUID(), cwd: directory } }, { session_kind: "subagent" },
    { session_kind: "headless" }, { parent_session_id: randomUUID() }, { updated_at: "2026-02-30T00:00:00Z" },
    { forked_at: iso(f.now) }, { fork_parent_prompt_id: "fork" }, { fork_context_source: "source" },
    { inherited_prefix_len: 1 }, { sessionKind: "subagent" }, { _meta: { syntheticPrompt: true } },
    { chat_format_version: 2 }, { deleted: true }, { _meta: { ignored: true } }, { isHidden: true }]) grok(f, { extra });
  const { rows } = await read(f, "grok");
  assert.equal(rows.length, 1);
  for (const change of [
    events => { events.at(-1).params.sessionId = randomUUID(); },
    events => { events.at(-1).params.update.stop_reason = "cancelled"; },
    events => { events.at(-1).params.update.sessionUpdate = "rewind"; },
    events => { events.at(-2).params._meta.hideFromScrollback = true; },
    events => { events.at(-2).params.update._meta = { hostTurn: true }; },
    events => { events.pop(); },
    events => { events.splice(0, events.length / 2); },
  ]) {
    const events = structuredClone(sample.rows);
    change(events);
    write(sample.file, log(events));
    for (const history of [false, true]) assert.throws(() => readAgentLog(rows[0], f, history), /incomplete/);
  }
});

test("Grok 2.x validates host-native metadata and never falls back to stale ACP after migration", async t => {
  const f = fixture(t), old = grok(f);
  host(f, old.id, { isArchived: true });
  host(f, randomUUID(), { workspacePaths: [directory, another] });
  host(f, randomUUID(), { origin: "migrated-from-renderer-cas" });
  host(f, randomUUID(), { _meta: { parentSessionId: randomUUID() } });
  host(f, randomUUID(), { schemaVersion: 2 });
  host(f, randomUUID(), { sessionId: "unrelated" });
  for (const marker of ["grok-fork", "grok-headless", "grok-side-question"]) write(path.join(host(f).folder, marker), "");
  const child = host(f);
  write(path.join(f.env.GROK_HOME, "agent-host", "grok-task-depths", child.id), "1");
  const native = host(f);
  const { rows: [row, ...rest] } = await read(f, "grok");
  assert.equal(rest.length, 0);
  assert.equal(row.title, "Modern");
  assert.deepEqual((await read(f, "grok")).pasteOnly, [row.nativeId]);
  assert.ok(row.nativeId.startsWith(native.id));
  assert.throws(() => readAgentLog(row, f), /unsupported/);
  assert.deepEqual((await read(f, "grok", { page: { filter: "new" }, importSince: f.now })).rows, [row]);
});

test("linked Grok refresh checks only known UUIDs in both stores and preserves migration shadowing", async t => {
  const f = fixture(t), old = grok(f), modern = host(f);
  const { rows } = await read(f, "grok");
  const ids = rows.map(row => row.nativeId);
  const original = fs.opendirSync;
  const forbidden = [path.dirname(modern.folder), path.dirname(path.dirname(old.file))];
  t.mock.method(fs, "opendirSync", function(folder, ...args) {
    assert.ok(!forbidden.includes(folder), "must not enumerate neighboring sessions");
    return original.call(this, folder, ...args);
  });
  const linked = () => read(f, "grok", { ids, partialLinked: true });
  assert.deepEqual((await linked()).rows, rows);
  host(f, old.id, { isArchived: true });
  assert.deepEqual((await linked()).rows, rows.filter(row => row.title === "Modern"));
});

test("Grok UUID reuse cannot rebind a card; only migration with the original creation instant keeps its key", async t => {
  const f = fixture(t), old = grok(f);
  const { rows: [first] } = await read(f, "grok");
  const ids = [first.nativeId];
  const readLinked = async () => (await read(f, "grok", { ids })).rows;
  // Keep activity, name, path and raw UUID identical. A newly created
  // session is still not the one chosen in the earlier preview.
  write(old.meta, JSON.stringify({ ...old.info, created_at: iso(f.now - 20) }));
  assert.deepEqual(await readLinked(), []);
  assert.notEqual((await read(f, "grok")).rows[0].nativeId, first.nativeId);
  assert.throws(() => readAgentLog(first, f), /changed/);
  write(old.meta, JSON.stringify({ ...old.info, created_at: old.info.created_at.replace("Z", "765432Z") }));
  assert.equal((await readLinked())[0].nativeId, first.nativeId);
  host(f, old.id, { createdAtMs: f.now - 100 });
  assert.equal((await readLinked())[0].title, "Modern");
  assert.equal((await read(f, "grok")).rows.length, 1);
  host(f, old.id, { createdAtMs: f.now - 90 });
  assert.deepEqual(await readLinked(), []);
  assert.notEqual((await read(f, "grok")).rows[0].nativeId, first.nativeId);
  assert.throws(() => readAgentLog(first, f), /changed/);
});

test("Antigravity won't trust an old tail, busy or killed session, multiple roots, or a symlinked parent", async t => {
  const f = fixture(t), { db, file } = antigravity(f);
  const { rows: [row] } = await read(f, "antigravity");
  for (const change of ["status='RUNNING'", "killed=1", "not_fully_idle=1", "last_user_input_step_index=0", "step_count=7",
    "workspace_uris='" + JSON.stringify([directory, another].map(x => pathToFileURL(x).href)) + "'"]) {
    db.exec("UPDATE conversation_summaries SET " + change);
    assert.throws(() => readAgentLog(row, f), /incomplete|unsupported/, change);
    db.prepare("UPDATE conversation_summaries SET status='IDLE', killed=0, not_fully_idle=0, " +
      "step_count=6, last_user_input_step_index=3, workspace_uris=?").run(JSON.stringify([pathToFileURL(directory).href]));
  }
  const folder = path.dirname(file);
  fs.renameSync(folder, folder + "-elsewhere");
  fs.symlinkSync(folder + "-elsewhere", folder, "dir");
  assert.throws(() => readAgentLog(row, f), /unsupported/);
});

test("Antigravity compact desktop logs may clip discarded fields only", async t => {
  const f = fixture(t), { db, file, rows } = antigravity(f);
  const final = { ...rows.pop(), step_index: 7, truncated_fields: ["thinking"] };
  const call = { step_index: 5, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE",
    tool_calls: [{ name: "view_file", args: { value: secret } }] };
  const result = { step_index: 6, source: "MODEL", type: "GENERIC", status: "DONE",
    content: secret, truncated_fields: ["content"] };
  db.exec("UPDATE conversation_summaries SET step_count=8");
  write(file, log([...rows, call, result, final]));
  const { rows: [row] } = await read(f, "antigravity");
  assert.deepEqual(readAgentLog(row, f), pairs[1]);
  assert.deepEqual(readAgentLog(row, f, true), pairs);
  for (const truncated_fields of [["content"], ["thinking", "content"], ["tool_calls"], "thinking", null, []]) {
    write(file, log([...rows, call, result, { ...final, truncated_fields }]));
    assert.throws(() => readAgentLog(row, f), /incomplete/);
  }
});

test("Antigravity 2.43 excludes fork, battle, archived and foreign-store records before display, refresh or intake", async t => {
  const f = fixture(t), { db } = antigravity(f);
  const store = path.join(f.home, ".gemini", "antigravity");
  const changes = { archived: 1, is_archived: 1, fork_parent_conversation_id: "parent",
    battle_id: "comparison", winning_conversation_id: "selected", app_data_dir: f.home };
  for (const field of Object.keys(changes)) db.exec("ALTER TABLE conversation_summaries ADD COLUMN " + field);
  db.prepare("UPDATE conversation_summaries SET app_data_dir=?").run(store);
  const { rows: [row] } = await read(f, "antigravity");
  assert.deepEqual(readAgentLog(row, f), pairs.at(-1));
  for (const [field, value] of Object.entries(changes)) {
    const update = db.prepare("UPDATE conversation_summaries SET " + field + "=?");
    update.run(value);
    assert.deepEqual((await read(f, "antigravity", { discover: true })).directories, [], field);
    assert.deepEqual((await read(f, "antigravity", { ids: [row.nativeId] })).rows, [], field);
    assert.deepEqual((await read(f, "antigravity", { page: { filter: "new" }, importSince: f.now })).rows, [], field);
    assert.throws(() => readAgentLog(row, f), /changed/, field);
    update.run(null);
  }
});

test("Antigravity keeps GORM fractional clocks on the correct side of a millisecond grant", async t => {
  const f = fixture(t), { db } = antigravity(f);
  const set = db.prepare("UPDATE conversation_summaries SET last_modified_time=?");
  const active = async () => (await read(f, "antigravity", { page: { filter: "new" }, importSince: f.now })).rows;
  set.run(iso(f.now - 1).replace("T", " ").replace("Z", "999999+00:00"));
  assert.deepEqual(await active(), []);
  const { rows: [row] } = await read(f, "antigravity");
  assert.equal(row.at, f.now - 1);
  assert.deepEqual(readAgentLog(row, f), pairs.at(-1));
  set.run(iso(f.now + 3600000).replace("Z", "000001+01:00"));
  assert.equal((await active())[0].at, f.now);
  set.run("2026-02-30 00:00:00.123456789+00:00");
  assert.deepEqual((await read(f, "antigravity", { page: { filter: "all", allTime: true } })).rows, []);
});

test("Antigravity refuses linked SQLite files, sidecars, redirected stores and views", async t => {
  const f = fixture(t), { db } = antigravity(f);
  const store = path.join(f.home, ".gemini", "antigravity"), file = path.join(store, "conversation_summaries.db");
  const list = () => read(f, "antigravity");
  fs.linkSync(file, file + ".copy");
  await assert.rejects(list(), /incompatible/);
  fs.unlinkSync(file + ".copy");
  fs.symlinkSync(path.join(f.home, "missing"), file + "-wal");
  await assert.rejects(list(), /incompatible/);
  fs.unlinkSync(file + "-wal");
  db.exec("ALTER TABLE conversation_summaries RENAME TO records; CREATE VIEW conversation_summaries AS SELECT * FROM records");
  await assert.rejects(list(), /unsupported/);
  db.close();
  fs.renameSync(store, store + "-other");
  fs.symlinkSync(store + "-other", store, "dir");
  await assert.rejects(list(), /unsupported/);
});

test("automatic intake and linked title upgrades use only the two selected indexes, never implicit suggestions or content", async t => {
  const f = fixture(t), name = "test-id";
  pi(f, { id: name, title: "" });
  const old = grok(f);
  const localSources = normalizeConnections(["pi", "grok"].map(tool => ({ directory, tool, scope: "project:demo",
    autoRefresh: true, autoImport: true, autoImportSince: f.now - 1 })));
  const state = { projects: [{ id: "demo" }], localSources, tasks: [], recovery: [] };
  const checked = [];
  const controller = createLocalSourceController({
    getState: () => state, isStopped: () => false, isStateWriteBlocked: () => false,
    localPreview: input => {
      checked.push(input.tool);
      assert.equal(input.turnRequest, undefined);
      if (input.matchOnly) return { matched: true };
      return readLocalIndex(input, f);
    },
    projectAssignment() {}, workspaceFromPayload() {}, commitState: fn => fn(), touchTask() {},
    createTask: props => {
      const task = { id: randomUUID(), ...props };
      state.tasks.push(task);
      return task;
    },
  });
  assert.equal(localSources.length, 2);
  for (const includeMiniMax of [true, false]) {
    checked.length = 0;
    await controller.commands["source.suggest"]({ directory, scope: "project:demo", includeMiniMax });
    assert.deepEqual(checked, includeMiniMax ? [...SUGGESTED_TOOLS, "minimax"] : SUGGESTED_TOOLS);
  }
  const result = await controller.refreshConnectedForScan(null, undefined, { automatic: true });
  assert.equal(result.created.length, 2);
  assert.match(state.tasks[0].title, /^pi ·/);
  pi(f, { id: name, title: "Renamed" });
  fs.unlinkSync(old.meta);
  const refreshed = await controller.refreshConnectedForScan();
  assert.deepEqual(refreshed.updated, [state.tasks[0].id]);
  assert.equal(state.tasks[0].title, "Renamed");
  assert.equal(state.tasks.length, 2);
  assert.doesNotMatch(JSON.stringify(state), /PRIVATE_SENTINEL|Progress:|Ready to test/);
});

test("the Mini App can select either log tool or merge both, but never sends storage keys to the picker", async t => {
  const f = fixture(t), tools = ["pi", "grok"], id = randomUUID();
  pi(f, { id, title: id });
  grok(f, { id, extra: { generated_title: directory } });
  const state = { tasks: [], recovery: [] };
  const api = createExternalImport({
    getState: () => state, preview: input => readLocalIndex(input, f),
    create(task, digest) {
      const record = { ...task, id: randomUUID(), createIntent: digest };
      state.tasks.push(record);
      return record;
    },
  });
  const run = (command, payload) => api.commands["external." + command](payload, new AbortController().signal);
  const folders = await run("folders", { tools });
  assert.deepEqual(folders.folders[0].tools, tools);
  const sessions = await run("sessions", { token: folders.folders[0].token });
  assert.deepEqual(sessions.rows.map(row => row.tool), tools);
  for (const row of sessions.rows) {
    const key = { token: row.token };
    const { input, row: source } = api.transcriptSelection(key);
    assert.equal((await readExternalTurn({ row: source, input }, readLocalIndex, f)).insight.progress, 70);
    const record = await run("create", { ...key, title: "Confirmed" });
    const folder = (await run("folders", { tool: row.tool })).folders[0];
    const standalone = (await run("sessions", { token: folder.token })).rows;
    assert.equal(standalone[0].taskId, record.id);
    assert.deepEqual((await run("sessions", { token: folder.token, query: id })).rows, []);
  }
  assert.deepEqual(state.tasks.map(task => task.tags), [["pi"], ["Grok Build"]]);
  const visible = JSON.stringify([folders, sessions, state]);
  for (const hidden of [directory, f.home, secret, id, "Ready to test"]) assert.ok(!visible.includes(hidden));
});

test("a DSH preview cannot create a card after a rename or migration and failures keep only coarse reasons", async t => {
  const f = fixture(t), p = pi(f), g = grok(f);
  const state = { projects: [{ id: "demo" }], localSources: [], tasks: [], recovery: [] };
  const controller = createLocalSourceController({
    getState: () => state, isStopped: () => false, isStateWriteBlocked: () => false,
    localPreview: input => readLocalIndex(input, f),
    projectAssignment() {}, workspaceFromPayload() {}, commitState: fn => fn(), touchTask() {},
    createTask: () => assert.fail("stale preview"),
  });
  const tools = ["pi", "grok"];
  const merged = await controller.commands["source.directories"]({ tools });
  assert.deepEqual(merged.directories, [{ directory, at: f.now, tools }]);
  for (const tool of tools) {
    const key = { scope: "project:demo", tool, directory, autoImport: true };
    const preview = await controller.commands["source.preview"](key);
    const payload = { token: preview.token, nativeId: preview.rows[0].nativeId, action: "create" };
    if (tool === "pi") write(p.file, log(p.rows).replace("Project title", "Renamed"));
    else host(f, g.id, { isArchived: true });
    await assert.rejects(controller.applyPreview(payload, new AbortController().signal), { code: "busy" });
  }
  for (const path of Object.values(f.env)) fs.renameSync(path, path + "-offline");
  const scan = await controller.refreshConnectedForScan();
  assert.deepEqual(scan.issues, tools.map(tool => ({ tool, status: "failed", reason: "missing", count: 1 })));
  assert.equal(state.tasks.length, 0);
});

test("only metadata-only Grok sessions suggest paste, without publishing log names in the Mini App", async t => {
  const f = fixture(t);
  const legacy = grok(f), modern = host(f);
  const state = { projects: [{ id: "demo" }], localSources: [], tasks: [], recovery: [] };
  const localPreview = input => readLocalIndex(input, f);
  const controller = createLocalSourceController({
    getState: () => state, isStopped: () => false, isStateWriteBlocked: () => false, localPreview,
    projectAssignment() {}, workspaceFromPayload() {}, commitState: fn => fn(), touchTask() {},
    createTask: () => assert.fail("no creation"),
  });
  const preview = await controller.commands["source.preview"]({ scope: "project:demo", tool: "grok", directory });
  assert.equal(preview.rows.length, 2);
  assert.deepEqual(preview.pasteOnly, [preview.rows.find(row => row.title === "Modern").nativeId]);
  assert.ok(preview.rows.every(row => !Object.hasOwn(row, "pasteOnly")));
  const api = createExternalImport({ getState: () => state, preview: localPreview });
  const run = (op, payload) => api.commands["external." + op](payload, new AbortController().signal);
  for (const source of [{ tool: "grok" }, { tools: ["grok"] }]) {
    const folders = await run("folders", source);
    const sessions = await run("sessions", { token: folders.folders[0].token });
    assert.equal(sessions.rows.length, 2);
    assert.deepEqual(sessions.rows.filter(row => row.pasteOnly).map(row => row.title), ["Modern"]);
    for (const secret of [legacy.id, modern.id, directory]) assert.ok(!JSON.stringify(sessions).includes(secret));
  }
});
