import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as tick } from "node:timers/promises";
import test from "node:test";
import { constants, zstdCompressSync } from "node:zlib";
import { createSessionSource } from "../server/sessions.mjs";
import { readSqliteSession, segmentRoute } from "../server/session-sqlite.mjs";
import { createSessionReadLane } from "../server/session-reads.mjs";
import { readTaskProjection } from "../server/session-task-read.mjs";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

// Minimal projection of DSH v3. Store only the columns the board reads.
function fixture(t, llm) {
  const f = cardFixture({ createEmptyState, createStore, createKanbanService: ({ ctx }) =>
    createKanbanService({ ctx: { ...ctx, get: key => key === "llm" ? llm : undefined } }) }, 0,
    state => {
      if (llm) Object.assign(state.settings, { aiEnabled: true, aiProvider: "fixture", aiModel: "local" });
    });
  const source = createSessionSource({ dshHome: f.home });
  const dir = path.join(source.sessionsRoot, ".segments");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "sessions.sqlite");
  const db = new DatabaseSync(file);
  t.after(() => { db.close(); f.dispose(); });
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA application_id=0x44535043; PRAGMA user_version=3;
    CREATE TABLE sessions(session_id TEXT PRIMARY KEY, header TEXT, head_segment_id INTEGER, inherited_count INTEGER);
    CREATE TABLE cold_segments(segment_id INTEGER);
    CREATE TABLE session_events(session_id TEXT, seq INTEGER, type TEXT, time INTEGER, codec INTEGER, data,
      surface_op TEXT, source_seqs TEXT, PRIMARY KEY(session_id,seq));
    CREATE VIEW session_heads AS SELECT *, 'segment-'||head_segment_id AS head_segment_uuid,
      (SELECT coalesce(max(seq)+1,0) FROM session_events e WHERE e.session_id=s.session_id) AS event_count FROM sessions s;
    CREATE VIEW session_summary AS SELECT session_id, max(time) AS last_event_time FROM session_events GROUP BY session_id;`);
  const time = Date.now() - 5000;
  function create(id, header = {}, cut = 0) {
    db.prepare("INSERT INTO sessions VALUES (?, ?, (SELECT count(*)+1 FROM sessions), ?)").run(id,
      JSON.stringify({ id, cwd: f.home, createdAt: time, version: 4, isSeeded: false, delegationDepth: 0, ...header }), cut);
  }
  function append(id, seq, type, data, codec = 0) {
    const value = JSON.stringify(data);
    db.prepare("INSERT INTO session_events VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)").run(id, seq, type, time + seq,
      codec, codec ? zstdCompressSync(Buffer.from(value)) : value);
  }
  function example(id) {
    create(id);
    append(id, 0, "turn/start", { turn: 1 });
    append(id, 1, "user/message", { content: "Prepare a deployment checklist and include rollback steps" }, 1);
    append(id, 2, "todo/write", { todos: [{ content: "Verify release", status: "pending" }] });
    append(id, 3, "turn/end", { reason: { kind: "completed" } });
  }
  async function scan() {
    assert.equal((await f.command("scan.start", { mode: "incremental" })).status, 200);
    for (let n = 0; n < 50000; n++) {
      const { data } = await f.board();
      if (data.scan.state !== "running") return data;
      await tick();
    }
    assert.fail("scan did not settle");
  }
  function legacy(id) {
    const folder = path.join(source.sessionsRoot, "old", id);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "session.v4.jsonl"), JSON.stringify({ type: "session", id }) + "\n");
  }
  return { f, source, dir, file, db, create, append, scan, example, legacy };
}

test("SQLite discovery screens reserved and invalid ids without hiding a healthy session", t => {
  const { source, example } = fixture(t);
  for (const id of ["prototype", "constructor", "bad\nid", "x".repeat(201), "good-id"]) example(id);
  const result = source.discover();
  assert.deepEqual(result.sessions.map(row => row.id), ["good-id"]);
  assert.equal(result.complete, false);
});

test("SQLite scan uses the committed v4 head, never the old copy, and invalidates only the changed WAL session", async t => {
  const { source, file, dir, db, example, append, scan, legacy } = fixture(t);
  legacy("main");
  const old = source.discover().sessions[0];
  source.loadParsed(old);
  example("main");
  assert.throws(() => source.loadParsed(old), /session-migrated/);
  fs.writeFileSync(path.join(dir, segmentRoute("main")), JSON.stringify({ id: "main", database: file }));
  const found = source.discover();
  assert.equal(found.complete, true);
  assert.equal(found.sessions.length, 1);
  const meta = found.sessions[0];
  assert.equal(meta.file, file);
  assert.equal(source.loadParsed(meta).users[0].text, "Prepare a deployment checklist and include rollback steps");
  assert.equal(source.nativeArchiveReason("main"), "unverified");
  const board = await scan();
  assert.equal(board.scan.resultKind, "complete");
  assert.deepEqual(board.tasks.map(row => row.primarySessionId), ["main"]);
  assert.equal((await scan()).tasks.length, 1);
  const version = () => readTaskProjection(source, { kind: "taskVersion", meta, expectedSig: meta.sigKey });
  example("other");
  assert.deepEqual(version(), {});
  append("main", 4, "user/message", { content: "Also prepare the rollback document" });
  assert.deepEqual(version(), { changed: true });
  assert.equal(source.loadParsed(meta).users.length, 2);
  const updated = await scan();
  assert.equal(updated.tasks.find(row => row.primarySessionId === "main").sessionContext.lastEventSeq, 4);
  assert.equal(db.prepare("SELECT count(*) AS n FROM session_events").get().n, 9);
});

for (const change of ["source", "other"]) {
  test(`SQLite scan rechecks the source after a WAL write for ${change} during model preparation`, async t => {
    let streams = 0;
    const llm = {
      listProviders: () => [{ id: "fixture" }],
      async prepareCall(config) {
        if (change === "source") append("source", 5, "user/message", { content: "A new synthetic request" });
        else example("other");
        return { config, async *stream() {
          streams++;
          yield { type: "text-delta", index: 0, text: JSON.stringify({ tasks: [{ title: "Checked rollout" }] }) };
          yield { type: "finish", reason: { kind: "stop" } };
        } };
      },
    };
    const { example, append, scan } = fixture(t, llm);
    example("source");
    append("source", 4, "deliverables/presented", { files: [{ path: "guide.md", description: "Guide" }] });
    const board = await scan();
    assert.equal(board.scan.aiBudgetUsed, 1);
    assert.equal(streams, change === "source" ? 0 : 1);
    assert.equal(board.tasks.length, streams);
    assert.equal(board.scan.resultKind, change === "source" ? "partial" : "complete");
  });
}

test("an explicit review cannot commit across a SQLite parent change during inference", async t => {
  let streams = 0;
  const llm = {
    listProviders: () => [{ id: "fixture" }],
    async *stream() {
      streams++;
      append("parent", 4, "user/message", { content: "Reconsider the deployment scope" });
      yield { type: "text-delta", index: 0, text: JSON.stringify({ tasks: [{ title: "Stale result" }] }) };
      yield { type: "finish", reason: { kind: "stop" } };
    },
  };
  const { f, example, append, source } = fixture(t, llm);
  example("parent");
  example("child");
  const projections = path.join(f.home, "storages", "session_projcache", "sessions");
  fs.mkdirSync(projections, { recursive: true });
  fs.writeFileSync(path.join(projections, "parent.json"), JSON.stringify({ record: { identity: { cwd: f.home },
    rows: { subagentCatalog: { val: { head: { values: [{ childId: "child" }] } } } } } }));
  assert.equal(source.discover().sessions.find(row => row.id === "child").parentSession, "parent");
  const { id, updatedAt } = (await f.command("task.create", { title: "Keep", sessionId: "child" })).data.data;
  const result = await f.command("task.analyze", { id });
  assert.equal(streams, 1);
  assert.equal(result.status, 409);
  assert.equal((await f.board()).data.tasks[0].updatedAt, updatedAt);
});

test("SQLite fork cuts must match the last inherited marker, with no gaps, cold payloads or foreign headers", t => {
  const { source, create, append, example, db, legacy } = fixture(t);
  for (const id of ["branch", "bad-cut"]) {
    create(id, { origin: "side", isSeeded: true, parentSession: "base" }, id === "branch" ? 1 : 2);
    append(id, 0, "user/message", { content: "Inherited work" });
    append(id, 1, "session/end-seed", { inherited: true });
    append(id, 2, "user/message", { content: "New work" });
  }
  create("gap");
  append("gap", 1, "user/message", { content: "Missing start" });
  example("broken");
  append("broken", 4, "storage/unreadable", {}, 255);
  const find = id => source.discover().sessions.find(row => row.id === id);
  assert.deepEqual(source.loadParsed(find("branch")).users.map(row => row.text), ["New work"]);
  for (const id of ["bad-cut", "gap", "broken"]) {
    assert.throws(() => source.loadParsed(find(id)), /sqlite-session-unavailable/);
  }
  create("mismatch", { id: "another" });
  assert.equal(find("mismatch"), undefined);
  legacy("branch");
  db.exec("INSERT INTO cold_segments VALUES (1)");
  assert.equal(find("branch"), undefined);
  assert.equal(source.discover().complete, false);
});

test("SQLite defaults seeded branch depth, validates routes and suppresses escaped JSONL copies", t => {
  const { source, dir, file, create, append, legacy } = fixture(t);
  const id = "分支:1";
  legacy("~5206~652F~003A1");
  assert.equal(source.discover().sessions[0].id, id);
  create(id, { isSeeded: true, parentSession: "base", delegationDepth: undefined }, 1);
  append(id, 0, "user/message", { content: "Inherited" });
  append(id, 1, "session/end-seed", { inherited: true });
  append(id, 2, "user/message", { content: "New request" });
  const found = source.discover();
  assert.equal(found.complete, true);
  assert.equal(found.sessions.length, 1);
  const parsed = source.loadParsed(found.sessions[0]);
  assert.equal(parsed.parentSession, null);
  assert.equal(parsed.delegationDepth, 0);
  assert.deepEqual(parsed.users.map(row => row.text), ["New request"]);
  fs.writeFileSync(path.join(dir, segmentRoute(id)), JSON.stringify({ id, database: file, extra: true }));
  assert.equal(source.discover().complete, false);
  assert.deepEqual(source.discover().sessions, []);
});

test("SQLite preserves source coordinates and rejects oversized payloads before parsing", t => {
  const { db, file, source, create, append } = fixture(t);
  create("tool");
  append("tool", 0, "tool/call", { name: "read", callId: "old" });
  append("tool", 1, "tool/result", { toolCallId: "old", message: { content: "Read report" } });
  append("tool", 2, "tool/result", { toolCallId: "old", error: "Replacement" });
  const replace = { op: "replace", startSeq: 1, endSeq: 1 };
  db.prepare("UPDATE session_events SET surface_op=?,source_seqs='[1]' WHERE seq=2").run(JSON.stringify(replace));
  const row = readSqliteSession(file, "tool", 2048, 2048).events.at(-1);
  assert.deepEqual(row.surfaceOp, replace);
  assert.deepEqual(row.sourceEventSeqs, [1]);
  const parsed = source.loadParsed(source.discover().sessions[0]);
  assert.equal(parsed.toolResults.length, 1);
  assert.equal(parsed.errors.length, 0);
  assert.throws(() => readSqliteSession(file, "tool", 32, 2048), /session-log-too-large/);
  assert.throws(() => readSqliteSession(file, "tool", 2048, 32), /session-log-too-large/);
});

test("one SQLite event must decode as one complete frame with valid UTF-8, and inflation limits are not retryable", t => {
  const { db, file, create, append } = fixture(t);
  create("compressed");
  append("compressed", 0, "user/message", { content: "x".repeat(2000) }, 1);
  const read = (limit = 4096) => readSqliteSession(file, "compressed", 4096, limit);
  assert.throws(() => read(512), error => error.message === "session-log-too-large" && !error.retryableRead);
  const bytes = Buffer.from('{"content":"Verify"}');
  const frame = zstdCompressSync(bytes, { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
  const update = db.prepare("UPDATE session_events SET data=? WHERE session_id='compressed'");
  for (const invalid of [
    Buffer.concat([frame, frame]), Buffer.concat([frame, Buffer.of(0)]), frame.subarray(0, -1),
    // Two frames can form valid JSON when decoded together on newer Node.
    // The SQLite event contract still requires exactly one frame.
    Buffer.concat([zstdCompressSync(bytes.subarray(0, 7)), zstdCompressSync(bytes.subarray(7))]),
    zstdCompressSync(Buffer.concat([Buffer.from('{"content":"'), Buffer.of(0xff), Buffer.from('"}')])),
  ]) {
    update.run(invalid);
    assert.throws(() => read(), /sqlite-session-unavailable/);
  }
  update.run(frame);
  assert.equal(read().events.at(-1).data.content, "Verify");
});

test("a cold or misrouted SQLite session is isolated and never thawed, and unknown schemas fail closed", async t => {
  const { dir, db, source, create, example, scan, legacy, f } = fixture(t);
  example("cold");
  example("wrong");
  example("normal");
  create("available");
  legacy("cold");
  legacy("wrong");
  db.exec("INSERT INTO cold_segments VALUES (1)");
  fs.writeFileSync(path.join(dir, segmentRoute("wrong")), JSON.stringify({ id: "wrong", database: "elsewhere" }));
  const board = await scan();
  assert.equal(board.scan.resultKind, "partial");
  assert.match(board.scan.message, /SQLite/);
  assert.deepEqual(board.tasks.map(task => task.primarySessionId), ["normal"]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM cold_segments").get().n, 1);
  const bind = sessionId => f.command("task.create", { title: "Review selected session", sessionId });
  assert.equal((await bind("cold")).status, 503);
  assert.equal((await bind("available")).status, 200);
  const lane = createSessionReadLane(f.home);
  try {
    const review = sessionId => lane.read({ kind: "liveReview", sessionId }, new AbortController().signal);
    assert.equal(await review("cold"), null);
    assert.ok((await review("normal"))?.sigKey.startsWith("sqlite:"));
  } finally { lane.stop(); }
  db.exec("PRAGMA user_version=4");
  const result = source.discover();
  assert.equal(result.complete, false);
  assert.equal(result.inaccessible, true);
  assert.deepEqual(result.sessions, []);
});
