import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { zstdCompressSync } from "node:zlib";
import { readDshLocalIndex } from "../server/dsh-local-index.mjs";
import { readDshHistory, readDshTranscript } from "../server/dsh-transcript.mjs";
import { segmentRoute } from "../server/session-sqlite.mjs";

const text = value => ({ type: "text", text: value });
const request = "请核对商店的下单流程";
const reply = "已检查库存。\n下一步：复测支付。";
const human = (content = [text(request)], kind = "user") =>
  ["user/message", { role: "user", source: { kind }, content }, "append"];
const answer = (content = [text(reply)], turn = 1, step = 1) =>
  ["assistant/message", { turn, step, message: { role: "assistant", source: { kind: "model" }, content } }, "append"];
const start = (turn = 1) => ["turn/start", { turn }];
const end = (turn = 1, kind = "completed") => ["turn/end", { turn, reason: { kind } }];
const basic = () => [start(), human(), answer(), end()];
const round = (turn, prompt = "question " + turn, response = "reply " + turn) =>
  [start(turn), human([text(prompt)]), answer([text(response)], turn), end(turn)];
const now = Date.now() - 3000;

function fixture(t, { plain = false, ungrouped = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-dsh-body-"));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  const id = "session-" + randomUUID(), directory = path.join(home, "project");
  const cwd = ungrouped ? directory : path.join(home, "other");
  const dir = path.join(home, "sessions", "project", id);
  const cache = path.join(home, "storages", "session_projcache", "sessions", id + ".json");
  const file = path.join(dir, "session.v4.jsonl" + (plain ? "" : ".zstd"));
  const workspace = path.join(home, "storages", "workspace.json");
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  const registration = {
    unit: { name: "workspace", version: 3 },
    global: { initialized: true, workspaceIds: ["main"], archivedSessionIds: [] },
    tables: { workspaces: { main: { defaultEnvironmentId: "env", sessionIds: ungrouped ? [] : [id] } },
      environments: { env: { resources: [directory, path.join(home, "other")].map(p => ({ kind: "dir", path: p })) } } },
  };
  const commit = () => fs.writeFileSync(workspace, JSON.stringify(registration));
  commit();
  const header = { version: 4, id, cwd, createdAt: now - 1000, isSeeded: false, delegationDepth: 0 };
  const projection = { identity: { cwd, createdAt: header.createdAt, formatVersion: 4, isSeeded: false, inheritedEventCount: 0 },
    rows: { title: { ver: 1, val: "Shipping" }, agentTeam: { val: { id } },
      sessionListMetadata: { val: { blank: false, lastPromptAt: now } } } };
  const eventRows = events => events.map(([type, data, surfaceOp], seq) => ({ type, seq, time: now, data, surfaceOp }));
  function save(events = basic(), extra = {}, mutate = () => {}) {
    const rows = [{ type: "session", ...header, ...extra }, ...eventRows(events)];
    mutate(rows);
    const lines = rows.map(e => JSON.stringify(e) + "\n");
    fs.writeFileSync(file, plain ? lines.join("") : Buffer.concat(lines.map(line => zstdCompressSync(line))));
    fs.writeFileSync(cache, JSON.stringify({ version: 7, record: projection }));
  }
  save();
  const input = { home, directory, includeUngrouped: ungrouped, page: { allTime: true } };
  const [row] = readDshLocalIndex(input).rows;
  assert.ok(row);
  const read = (change = {}) => readDshTranscript({ ...row, ...change }, { home });
  const history = () => readDshHistory({ ...row }, { home });
  return { home, id, cwd, directory, dir, header, file, cache, projection, registration, commit, save, read, history, row, eventRows, input };
}

test("an unreadable transcript reports access failure without disclosing its path", async t => {
  const f = fixture(t);
  const denied = () => { throw Object.assign(new Error("private file path"), { code: "EACCES" }); };
  const mock = t.mock.method(fs, "lstatSync", denied);
  try { assert.throws(() => f.read(), { message: "permission" }); }
  finally { mock.mock.restore(); }
});

for (const plain of [true, false]) test("DSH " + (plain ? "plain" : "zstd") + " explicit latest turn excludes all internal channels", t => {
  const f = fixture(t, { plain, ungrouped: !plain });
  const splice = (inserted, removedCount) => ["agent/inbox/spliced", { target: "next-turn", start: 0, inserted, removedCount }];
  const fields = { turn: 1, step: 1 };
  const events = [
    splice([{ id: "queued", content: "not the final prompt" }]), start(), splice([], 1),
    ["step/start", fields], ["system/message", { content: "hidden system data" }], human(),
    human([text("<system-reminder>private working directory</system-reminder>")], "runtime-context"),
    ["request/header", { private: "excluded" }],
    answer([text("Partial result"), { type: "tool-call", name: "write", arguments: "internal" }]),
    ["tool/call", { name: "write" }], ["tool/result", { content: "tool output" }], ["step/end", fields],
    ["step/start", { turn: 1, step: 2 }],
    answer([{ type: "reasoning", text: "not visible" }, text("已检查库存。"), text("下一步：复测支付。")], 1, 2),
    ["step/end", { turn: 1, step: 2 }], end(), ["session/title", { title: "Shipping" }],
  ];
  f.projection.rows.sessionListMetadata.seq = events.length - 1;
  f.save(events);
  const before = fs.readFileSync(f.file);
  assert.deepEqual(f.read(), { request, reply });
  assert.deepEqual(f.history(), [{ request, reply }]);
  assert.deepEqual(fs.readFileSync(f.file), before);
  assert.deepEqual(Object.keys(f.row).sort(), ["tool", "nativeId", "directory", "title", "at", "incarnation",
    ...(!plain ? ["ungrouped"] : [])].sort());
});

test("never reuse an old answer when the latest turn failed, stalled, was queued or is ambiguous", t => {
  const f = fixture(t);
  const next = [start(2), human([text("New question")]), answer([text("New reply")], 2)];
  f.save([...basic(), ...next, end(2)]);
  assert.deepEqual(f.read(), { request: "New question", reply: "New reply" });
  for (const tail of [
    ...["error", "aborted", "interrupted", "blocked", "forked", "future"].map(kind => [...next, end(2, kind)]),
    next, [start(2)], [human()], [answer()], [end(1)],
    [start(2), human(), end(2)], [start(2), answer(undefined, 2), end(2)],
    [start(2), human(), answer(undefined, 1), end(2)], [...next, end(3)],
    [...next, ["assistant/attempt", {}], end(2)], [...next, ["tool/result", {}], end(2)],
    [...next, answer([{ type: "reasoning", text: "secret" }], 2), end(2)],
    [...next, answer([text("Preliminary"), { type: "tool-call" }], 2), end(2)],
    [["agent/inbox/spliced", { target: "next-turn", start: 0, inserted: [{}] }]],
    [start(2), human([], "goal"), answer(undefined, 2), end(2)],
    [start(2), human([], "schedule"), answer(undefined, 2), end(2)],
    [start(2), human([text("<system-reminder>private</system-reminder>")]), answer(undefined, 2), end(2)],
  ]) {
    f.save([...basic(), ...tail]);
    assert.throws(() => f.read(), /incomplete/);
    assert.throws(() => f.history(), /incomplete|unsupported/);
  }
});

for (const plain of [false, true]) test("DSH " + (plain ? "JSONL" : "zstd") + " resumes the same root without mixing branches", t => {
  const f = fixture(t, { plain, ungrouped: !plain });
  // rc.5 headless --session-id appends an empty end-seed event on each resume.
  const resume = ["session/end-seed", {}];
  const events = [...basic(), ["session/title", { title: "Shipping" }], resume, ...round(2),
    resume, ...round(3, "付款页呢？", "仍要复查。")];
  f.projection.rows.sessionListMetadata.seq = events.length - 1;
  f.projection.rows.turnBoundary = { seq: events.length - 1, val: { lastTurn: 3, openTurnStartSeq: null } };
  f.save(events, {}, rows => {
    for (const event of rows.slice(1)) event.time = Math.min(now, now - events.length + event.seq + 3);
  });
  const expected = [{ request, reply }, { request: "question 2", reply: "reply 2" },
    { request: "付款页呢？", reply: "仍要复查。" }];
  const before = fs.readFileSync(f.file);
  assert.deepEqual(f.history(), expected);
  assert.deepEqual(f.read(), expected.at(-1));
  assert.deepEqual(fs.readFileSync(f.file), before);
  for (const change of [{ origin: "fork" }, { parentSession: f.id }, { isSeeded: true }, { delegationDepth: 1 }]) {
    f.save(events, change);
    assert.throws(() => f.history(), /unsupported/);
  }
  for (const data of [{ inherited: true }, { future: "unknown" }, null]) {
    f.save([...basic(), ["session/end-seed", data], ...round(2)]);
    assert.throws(() => f.history(), /unsupported/);
    assert.throws(() => f.read(), /unsupported/);
  }
});

test("DSH full history refuses partial, failed, replaced, non-user or ambiguous past turns without changing latest reads", t => {
  const f = fixture(t);
  for (const past of [
    ...["error", "interrupted", "aborted", "blocked", "forked"].map(kind => [...basic().slice(0, -1), end(1, kind)]),
    [start(), human(), end()], [start(), answer(), end()], [start(), human(), human(), answer(), end()],
    [start(), human(), answer(), answer(), end()], [start(), human(), answer(), ["assistant/attempt", {}], end()],
    [start(), human(), answer([text("pending"), { type: "tool-call" }]), end()],
    [start(), human(), answer([{ type: "reasoning", text: "private" }]), end()],
    [start(), human(), answer([text("<analysis>private</analysis>")]), end()],
    [start(), human(), answer([text("<tool_result>private</tool_result>")]), end()],
    [start(), human(), answer([{ ...text("private"), hidden: true }]), end()],
    [start(), human([text("hidden")], "schedule"), answer(), end()],
    [start(), human(), human([text("goal")], "goal"), answer(), end()],
    [...basic(), ["system/message", {}, { op: "replace", startSeq: 0 }]],
    [...basic(), ["session/unknown-rewind", {}]],
  ]) {
    f.save([...past, ...round(2)]);
    assert.throws(() => f.history(), /incomplete|unsupported/);
    assert.deepEqual(f.read(), { request: "question 2", reply: "reply 2" });
  }
  f.save(round(2));
  assert.throws(() => f.history(), /incomplete/);
  f.save([...basic(), ...round(3)]);
  assert.throws(() => f.history(), /incomplete/);
  f.save([...basic(), ...round(2)], {}, rows => { rows[4].time = now + 1; });
  assert.throws(() => f.history(), /incomplete/);
  f.save([...basic(), ...round(2)], {}, rows => { rows[2].surfaceOp = { op: "replace" }; });
  assert.throws(() => f.history(), /unsupported/);
});

test("DSH full history enforces count, per-message and combined limits without shortening output", t => {
  const f = fixture(t, { plain: true });
  const hundred = Array.from({ length: 100 }, (_, i) => round(i + 1)).flat();
  f.save(hundred);
  assert.equal(f.history().length, 100);
  f.save([...hundred, ...round(101)]);
  assert.throws(() => f.history(), /oversize/);
  assert.deepEqual(f.read(), { request: "question 101", reply: "reply 101" });
  const full = "文".repeat(65536);
  for (const past of [round(1, full + "a"), round(1, request, full + "a")]) {
    f.save([...past, ...round(2)]);
    assert.throws(() => f.history(), /oversize/);
    assert.deepEqual(f.read(), { request: "question 2", reply: "reply 2" });
  }
  const limit = Array.from({ length: 4 }, (_, i) => round(i + 1, full, full)).flat();
  f.save(limit);
  assert.equal(f.history().length, 4);
  f.save([...limit, ...round(5)]);
  assert.throws(() => f.history(), /oversize/);
});

test("DSH refuses replacements, non-human attribution, hidden tools, child metadata and identity drift", t => {
  const f = fixture(t);
  for (const change of [{ id: "another" }, { version: 3 }, { createdAt: now }, { cwd: f.directory },
    { isSeeded: true }, { parentSession: "child" }, { origin: "side" }, { delegationDepth: 1 }]) {
    f.save(basic(), change);
    assert.throws(() => f.read(), /unsupported|changed/);
  }
  for (const alter of [
    rows => { rows[2].surfaceOp = { op: "replace" }; },
    rows => { rows[3].data.message.source.kind = "internal"; },
    rows => { rows[3].data.message.role = "tool"; },
    rows => { rows[3].data.message.error = "internal"; },
    rows => { rows[2].data.content = [text("[dsh-tools:delegated agent]\nInstruction")]; },
    rows => { rows[3].data.message.content = [text("<think>private</think>reply")]; },
    rows => { rows[3].seq += 1; }, rows => { delete rows[2].time; },
    rows => { rows[2].time += 10; }, rows => { rows.push(rows[0]); },
  ]) {
    f.save(basic(), {}, alter);
    assert.throws(() => f.read(), /incomplete|changed/);
  }
  f.save([...basic(), ["subagent/descriptor", {}]]);
  assert.throws(() => f.read(), /unsupported/);
  f.save([...basic(), ["workspace-root/change", { cwd: f.cwd, host: { id: "other" } }]]);
  assert.throws(() => f.read(), /changed/);
  f.save();
  for (const change of [{ nativeId: "../secret" }, { directory: f.cwd }, { incarnation: 1 }, { title: "Other" },
    { ungrouped: true }, { at: now + 1 }]) assert.throws(() => f.read(change), /changed|unsupported/);
  f.projection.rows.turnBoundary = { val: { openTurnStartSeq: 3 } };
  f.save();
  assert.throws(() => f.read(), /incomplete/);
  f.registration.global.archivedSessionIds.push(f.id);
  f.commit();
  assert.throws(() => f.read(), /changed/);
});

test("invalid or truncated DSH logs, concurrent archive, duplicates, hard links and symlinks fail closed", t => {
  const f = fixture(t, { plain: true });
  const log = fs.readFileSync(f.file);
  for (const value of [log.subarray(0, -1), Buffer.concat([log, Buffer.from("{bad\n")]), Buffer.from([0xff, 10])]) {
    fs.writeFileSync(f.file, value);
    assert.throws(() => f.read(), /incomplete/);
  }
  fs.writeFileSync(f.file, log);
  const duplicate = f.file + ".zstd";
  fs.writeFileSync(duplicate, log);
  assert.throws(() => f.read(), /changed/);
  fs.unlinkSync(duplicate);
  const other = path.join(f.home, "other.txt");
  fs.linkSync(f.file, other);
  assert.throws(() => f.read(), /changed/);
  fs.unlinkSync(f.file);
  fs.symlinkSync(other, f.file);
  assert.throws(() => f.read(), /changed/);
  fs.unlinkSync(f.file);
  f.save();
  const open = fs.openSync;
  t.mock.method(fs, "openSync", (name, flags, ...args) => {
    const fd = open(name, flags, ...args);
    if (name === f.file) {
      f.registration.global.archivedSessionIds.push(f.id);
      f.commit();
    }
    return fd;
  });
  assert.throws(() => f.read(), /changed/);
});

test("compressed DSH frames must end cleanly, and the reader enforces bounded storage and output", t => {
  const f = fixture(t);
  fs.truncateSync(f.file, fs.statSync(f.file).size - 1);
  assert.throws(() => f.read(), /incomplete/);
  f.save([start(), human(), answer([text("x".repeat(65537))]), end()]);
  assert.throws(() => f.read(), /oversize/);
  fs.truncateSync(f.file, 16 * 1024 * 1024 + 1);
  assert.throws(() => f.read(), /oversize/);
});

test("DSH selected-page identity is single use, never serialized, and is rechecked across replacement", t => {
  const f = fixture(t);
  const list = fs.readdirSync;
  let listings = 0;
  t.mock.method(fs, "readdirSync", (...args) => { listings++; return list(...args); });
  assert.deepEqual(readDshTranscript(f.row, { home: f.home }), { request, reply });
  assert.equal(listings, 0);
  assert.deepEqual(readDshTranscript(f.row, { home: f.home }), { request, reply });
  assert.ok(listings > 0);
  const fresh = () => readDshLocalIndex(f.input).rows[0];
  const wrongHome = fresh();
  assert.throws(() => readDshTranscript(wrongHome, { home: path.join(f.home, "other") }), /changed/);
  const forged = fresh();
  forged.nativeId = randomUUID();
  assert.throws(() => readDshTranscript(forged, { home: f.home }), /changed/);
  const stale = fresh();
  f.save([start(), human(), answer([text("Replaced text")]), end()]);
  assert.throws(() => readDshTranscript(stale, { home: f.home }), /changed/);
  const pending = fresh();
  f.registration.global.archivedSessionIds.push(f.id);
  f.commit();
  assert.throws(() => readDshTranscript(pending, { home: f.home }), /changed/);
});

function segmentFixture(t, events = basic()) {
  const f = fixture(t);
  const folder = path.join(f.home, "sessions", ".segments");
  fs.mkdirSync(folder);
  fs.unlinkSync(f.file);
  const file = path.join(folder, "sessions.sqlite");
  const marker = path.join(folder, segmentRoute(f.id));
  fs.writeFileSync(marker, JSON.stringify({ id: f.id, database: file }));
  const db = new DatabaseSync(file);
  try {
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA application_id=0x44535043; PRAGMA user_version=3;
      CREATE TABLE sessions(session_id TEXT PRIMARY KEY, header TEXT, head_segment_id INTEGER, inherited_count INTEGER) STRICT;
      CREATE TABLE segments(segment_id INTEGER PRIMARY KEY, segment_uuid TEXT, parent_id INTEGER, base_seq INTEGER) STRICT;
      CREATE TABLE segment_paths(segment_id INTEGER, member_id INTEGER, end_seq INTEGER) STRICT;
      CREATE TABLE cold_segments(segment_id INTEGER PRIMARY KEY) STRICT;
      CREATE TABLE events(segment_id INTEGER, seq INTEGER, type TEXT, time INTEGER, surface_op TEXT, codec INTEGER, data ANY) STRICT;
      INSERT INTO segments VALUES(7,'active',NULL,0);
      INSERT INTO segment_paths VALUES(7,7,9007199254740991);
      INSERT INTO events VALUES(8,0,'user/message',1,'append',1,X'FF');
      CREATE VIEW session_events AS SELECT * FROM unavailable_view;`);
    db.prepare("INSERT INTO sessions VALUES(?,?,7,0)").run(f.id, JSON.stringify(f.header));
    const append = db.prepare("INSERT INTO events VALUES(7,?,?,?,?,?,?)");
    for (const { seq, type, time, data, surfaceOp } of f.eventRows(events)) {
      const json = JSON.stringify(data);
      append.run(seq, type, time, surfaceOp ?? null, seq % 2, seq % 2 ? zstdCompressSync(json) : json);
    }
  } finally { db.close(); }
  const change = sql => {
    const db = new DatabaseSync(file);
    try { db.exec(sql); } finally { db.close(); }
  };
  const snapshot = () => fs.readdirSync(folder).sort().map(name => [name, fs.readFileSync(path.join(folder, name))]);
  return { ...f, file, marker, change, snapshot };
}

test("DSH v3 reads the selected root segment only, no other session, view, or auxiliary file", t => {
  const f = segmentFixture(t, [...basic(), ["session/end-seed", {}], ...round(2)]);
  const before = f.snapshot();
  const last = { request: "question 2", reply: "reply 2" };
  assert.deepEqual(f.read(), last);
  assert.deepEqual(f.history(), [{ request, reply }, last]);
  assert.deepEqual(f.snapshot(), before);
  const [fresh] = readDshLocalIndex(f.input).rows;
  fs.writeFileSync(f.marker, "{}");
  assert.throws(() => readDshTranscript(fresh, { home: f.home }), /changed/);
  assert.throws(() => f.read(), /changed/);
});

test("DSH v3 never certifies live WAL, malformed payloads, incomplete cuts or cold segments", t => {
  const f = segmentFixture(t);
  fs.writeFileSync(f.file + "-wal", "active");
  assert.throws(() => f.read(), /changed/);
  fs.unlinkSync(f.file + "-wal");
  f.change("UPDATE events SET codec=1, data=X'FF' WHERE segment_id=7 AND seq=1");
  assert.throws(() => f.read(), /incomplete/);
  f.change("INSERT INTO segment_paths VALUES(7,6,3)");
  assert.throws(() => f.read(), /unsupported/);
  f.change("INSERT INTO cold_segments VALUES(7)");
  assert.throws(() => f.read(), /changed/);
});
