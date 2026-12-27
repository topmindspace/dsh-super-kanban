/**
 * Hermetic unit tests for server/sessions.mjs.
 *
 * Everything runs against a throwaway $DSH_HOME under os.tmpdir(): synthetic
 * session.v4 JSONL logs are zstd-compressed per event (DSH appends one frame per
 * write), so the segment-walking decompressor is exercised for real. No network,
 * no real DSH home, no LLM calls.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

import { analyzeSessionRules } from "../server/analyzer-rules.mjs";
import {
  SESSION_FILE_NAME,
  buildDigest,
  createSessionSource,
  decompressSessionBuffer,
  extractArtifacts,
  extractSubtasks,
  extractToolCallDetail,
  isoDay,
  latestTodos,
  parseJsonlEvents,
  sessionFileSignature,
  toolBrief,
} from "../server/sessions.mjs";

const T0 = Date.UTC(2026, 0, 5, 8, 0, 0);
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

function tempDir(t, prefix = "sk-sessions-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function evt(type, seq, time, data = {}) {
  return { type, seq, time, data };
}

function lineOf(event) {
  return `${JSON.stringify(event)}\n`;
}

/** One zstd frame per line, like DSH's append-only session log. */
function framesOf(events) {
  return Buffer.concat(events.map((event) => zlib.zstdCompressSync(Buffer.from(lineOf(event)))));
}

function writeSessionAt(home, workspaceDir, sessionId, frames) {
  const dir = path.join(home, "sessions", workspaceDir, sessionId);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, SESSION_FILE_NAME);
  fs.writeFileSync(file, frames);
  return { dir, file };
}

function writeProjcache(home, sessionId, record) {
  const dir = path.join(home, "storages", "session_projcache", "sessions");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${sessionId}.json`), JSON.stringify(record));
}

function projcacheRecord({ title = "Fix login flow", cwd, createdAt = T0, turns = 2, children = [], blank = false }) {
  return {
    record: {
      identity: { createdAt, cwd },
      rows: {
        title: { val: title },
        sessionStats: { val: { turns } },
        sessionListMetadata: { val: { blank, lastPromptAt: T0 + 5000 } },
        timeContext: { val: { lastMessageTime: T0 + 9000 } },
        ...(children.length
          ? { subagentCatalog: { val: { head: { values: children.map((childId) => ({ childId })) } } } }
          : {}),
      },
    },
  };
}

function writeWorkspaceRegistry(home, { workspaces, order = null }) {
  const dir = path.join(home, "storages");
  fs.mkdirSync(dir, { recursive: true });
  const tables = {};
  for (const workspace of workspaces) tables[workspace.id] = workspace;
  fs.writeFileSync(
    path.join(dir, "workspace.json"),
    JSON.stringify({ global: { workspaceIds: order || workspaces.map((workspace) => workspace.id) }, tables: { workspaces: tables } }),
  );
}

test("native file discovery screens decoded ids before advertising a session", t => {
  const home = tempDir(t);
  const events = framesOf([evt("session", 1, T0)]);
  for (const encoded of ["prototype", "cons~0074ructor", "bad~000Aid", "x".repeat(201), "good~002Did"])
    writeSessionAt(home, "project", encoded, events);
  const result = createSessionSource({ dshHome: home }).discover();
  assert.deepEqual(result.sessions.map(row => row.id), ["good-id"]);
  assert.equal(result.complete, false);
});

test("discovery isolates malformed metadata and resolves duplicate logs deterministically", (t) => {
  const home = tempDir(t);
  const events = framesOf([evt("session", 1, T0)]);
  const older = writeSessionAt(home, "old-project", "sess-alpha", events);
  const newer = writeSessionAt(home, "new-project", "sess-alpha", events);
  const malformed = writeSessionAt(home, "new-project", "sess-malformed", events);
  fs.utimesSync(older.file, new Date(T0), new Date(T0));
  fs.utimesSync(newer.file, new Date(T0 + 1000), new Date(T0 + 1000));
  writeProjcache(home, "sess-malformed", { record: { rows: { workingDirectory: { val: { invalid: true } } } } });
  writeWorkspaceRegistry(home, { workspaces: [
    { id: "first", title: { unexpected: true }, path: "/projects/first", sessionIds: ["sess-alpha"] },
    { id: "second", title: "Second", path: "/projects/second", sessionIds: ["sess-malformed"] },
  ] });
  const invalid = writeSessionAt(home, "new-project", "sess-invalid", events);
  fs.unlinkSync(invalid.file);
  fs.mkdirSync(invalid.file);
  const discovery = createSessionSource({ dshHome: home }).discover();
  assert.equal(discovery.complete, true);
  assert.equal(discovery.sessions.length, 2);
  assert.equal(discovery.sessions.find((session) => session.id === "sess-alpha").file, newer.file);
  assert.equal(discovery.sessions.find((session) => session.id === "sess-malformed").file, malformed.file);
  assert.equal(discovery.sessions.find((session) => session.id === "sess-malformed").cwd, null);
  assert.equal(discovery.workspaces.find((workspace) => workspace.id === "first").title, "first");
  assert.equal(discovery.workspaces.find((workspace) => workspace.id === "first").sessionCount, 1);
});

test("v4 plaintext profiles read committed lines only and never choose between competing encodings", t => {
  const home = tempDir(t), id = "plain", source = createSessionSource({ dshHome: home });
  const dir = path.join(home, "sessions", "example", id);
  const plain = path.join(dir, "session.v4.jsonl"), compressed = path.join(dir, SESSION_FILE_NAME);
  fs.mkdirSync(dir, { recursive: true });
  const rows = [
    { type: "session", version: 4, id, createdAt: T0, isSeeded: false, delegationDepth: 0 },
    evt("user/message", 0, T0, { content: "Verify plaintext support" }),
    evt("turn/start", 1, T0 + 1, { turn: 1 }),
    evt("turn/end", 2, T0 + 2, { turn: 1, reason: { kind: "completed" } }),
  ];
  fs.writeFileSync(plain, rows.map(lineOf).join("").trimEnd());
  const [meta] = source.discover().sessions;
  assert.equal(meta.file, plain);
  assert.equal(source.loadParsed(meta).hasOpenTurn, true);
  assert.equal(source.nativeArchiveReason(id), "unverified");
  fs.appendFileSync(plain, "\n");
  assert.equal(source.loadParsed(meta).lastTurnEnd.kind, "completed");
  assert.equal(source.nativeArchiveReason(id), null);
  fs.writeFileSync(compressed, framesOf(rows));
  const ambiguous = source.discover({ verifyUniqueId: id });
  assert.equal(ambiguous.duplicateId, true);
  assert.equal(ambiguous.complete, false);
  assert.deepEqual(ambiguous.sessions, []);
  assert.equal(source.fileSigKey(plain), "");
  assert.throws(() => source.loadParsed(meta), /invalid-session-file/);
  assert.equal(source.nativeArchiveReason(id), "unverified");
  fs.unlinkSync(plain);
  assert.equal(source.discover().sessions[0].file, compressed);
});

test("an oversized session is rejected before loading while a neighboring log remains readable", (t) => {
  const home = tempDir(t);
  const events = framesOf([evt("session", 1, T0)]);
  const oversized = writeSessionAt(home, "demo", "sess-large", events);
  writeSessionAt(home, "demo", "sess-small", events);
  fs.truncateSync(oversized.file, 64 * 1024 * 1024 + 1);
  const source = createSessionSource({ dshHome: home });
  const { sessions } = source.discover();
  assert.throws(() => source.loadParsed(sessions.find((session) => session.id === "sess-large")), /session-log-too-large/);
  assert.equal(source.loadParsed(sessions.find((session) => session.id === "sess-small")).eventCount, 1);
});

/** A realistic synthetic main-session event log (10 events, one completed turn). */
function mainSessionEvents() {
  return [
    evt("session", 1, T0, { id: "sess-alpha", createdAt: T0, cwd: "/projects/alpha" }),
    evt("session/title", 2, T0 + 1000, { title: "Fix login flow", source: { kind: "provider" } }),
    evt("user/message", 3, T0 + 2000, { content: [{ type: "text", text: "修复登录流程" }] }),
    evt("turn/start", 4, T0 + 3000, { turn: 1 }),
    evt("assistant/message", 5, T0 + 4000, {
      turn: 1,
      message: {
        content: [
          { type: "text", text: "已定位问题，开始修复" },
          { type: "tool-call", id: "call-1", name: "write", arguments: JSON.stringify({ path: "src/login.mjs", content: "x" }) },
        ],
      },
    }),
    evt("todo/write", 6, T0 + 5000, {
      todos: [
        { content: "定位问题", status: "completed" },
        { content: "补充测试", status: "in_progress" },
      ],
    }),
    evt("tool/call", 7, T0 + 6000, {
      name: "write",
      callId: "call-2",
      arguments: JSON.stringify({ file_path: "docs/login.md", content: "# login" }),
    }),
    evt("tool/result", 8, T0 + 7000, { toolCallId: "call-2", message: { content: [{ type: "text", text: "written" }] } }),
    evt("deliverables/presented", 9, T0 + 8000, { files: [{ path: "docs/login.md", description: "登录说明" }] }),
    evt("turn/end", 10, T0 + 9000, { turn: 1, reason: { kind: "completed" } }),
  ];
}

/**
 * Build a complete synthetic DSH home: workspace registry, one main session with
 * its projcache, one subagent child, a registered workspace directory containing
 * the artifact files, plus one unregistered-cwd session.
 */
function standardHome(t) {
  const home = tempDir(t);
  const workspaceDir = path.join(home, "workspace-alpha");
  for (const relative of ["src/login.mjs", "docs/login.md"]) {
    const file = path.join(workspaceDir, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "// synthetic\n");
  }
  writeSessionAt(home, "escaped-alpha", "sess-alpha", framesOf(mainSessionEvents()));
  writeProjcache(
    home,
    "sess-alpha",
    projcacheRecord({ title: "Fix login flow", cwd: workspaceDir, children: ["sess-child"] }),
  );

  const childEvents = [
    evt("session", 1, T0, { id: "sess-child", parentSession: "sess-alpha", cwd: workspaceDir }),
    evt("user/message", 2, T0 + 1000, { content: [{ type: "text", text: "子任务：补测试" }] }),
    evt("turn/start", 3, T0 + 2000, { turn: 1 }),
    evt("assistant/message", 4, T0 + 3000, { message: { content: [{ type: "text", text: "完成子任务" }] } }),
    evt("turn/end", 5, T0 + 4000, { turn: 1, reason: { kind: "completed" } }),
  ];
  writeSessionAt(home, "escaped-alpha", "sess-child", framesOf(childEvents));
  writeProjcache(home, "sess-child", projcacheRecord({ title: "子代理：补测试", cwd: workspaceDir }));

  // Session whose cwd is not registered anywhere -> synthetic workspace.
  const looseEvents = [
    evt("session", 1, T0, { id: "sess-loose", createdAt: T0, cwd: "/projects/loose" }),
    evt("user/message", 2, T0 + 1000, { content: [{ type: "text", text: "整理会议纪要" }] }),
    evt("turn/start", 3, T0 + 2000, { turn: 1 }),
    evt("turn/end", 4, T0 + 3000, { turn: 1, reason: { kind: "completed" } }),
  ];
  writeSessionAt(home, "escaped-loose", "sess-loose", framesOf(looseEvents));
  writeProjcache(home, "sess-loose", projcacheRecord({ title: "整理会议纪要", cwd: "/projects/loose" }));

  writeWorkspaceRegistry(home, {
    workspaces: [
      {
        id: "ws-alpha",
        title: "Alpha Workspace",
        path: workspaceDir,
        sessionIds: ["sess-alpha"],
        createdAt: new Date(T0).toISOString(),
        updatedAt: new Date(T0 + 9000).toISOString(),
      },
    ],
  });
  return { home, workspaceDir };
}

/* ------------------------------------------------------------------ */
/* decompressSessionBuffer                                             */
/* ------------------------------------------------------------------ */

test("decompressSessionBuffer: empty and plain-JSONL inputs", () => {
  assert.equal(decompressSessionBuffer(Buffer.alloc(0)), "");
  assert.equal(decompressSessionBuffer(null), "");
  assert.equal(decompressSessionBuffer(undefined), "");
  assert.equal(decompressSessionBuffer(new Uint8Array(0)), "");
  assert.equal(decompressSessionBuffer(Buffer.from('{"type":"session"}\n')), '{"type":"session"}\n');
});

test("decompressSessionBuffer: single frame", () => {
  const text = '{"type":"session","seq":1,"time":0,"data":{}}\n';
  assert.equal(decompressSessionBuffer(zlib.zstdCompressSync(Buffer.from(text))), text);
});

test("decompressSessionBuffer: walks every concatenated frame (DSH appends per write)", () => {
  const events = mainSessionEvents();
  const frames = framesOf(events);
  // One zstd frame per event, exactly how DSH appends.
  const magicCount = frames.indexOf(ZSTD_MAGIC) === frames.lastIndexOf(ZSTD_MAGIC) ? 1 : 0;
  assert.equal(magicCount, 0, "fixture must contain multiple frames");
  const output = decompressSessionBuffer(frames);
  const expected = events.map(lineOf).join("");
  assert.equal(output, expected);
  const parsed = parseJsonlEvents(output);
  assert.equal(parsed.events.length, events.length);
  assert.equal(parsed.badLines, 0);
});

test("decompressSessionBuffer: truncated tail keeps the frames that are complete", () => {
  const events = mainSessionEvents();
  const frames = framesOf(events);
  const truncated = frames.subarray(0, frames.length - 6);
  const output = decompressSessionBuffer(truncated);
  assert.equal(output, events.slice(0, -1).map(lineOf).join(""));
  assert.throws(() => decompressSessionBuffer(truncated, { complete: true }));
});

test("decompressSessionBuffer: throws only when nothing can be decoded", () => {
  assert.throws(() => decompressSessionBuffer(Buffer.from("definitely not a session log")));
  assert.throws(() => decompressSessionBuffer(Buffer.concat([ZSTD_MAGIC, Buffer.from("garbage")])));
});

/* ------------------------------------------------------------------ */
/* parseJsonlEvents                                                    */
/* ------------------------------------------------------------------ */

test("parseJsonlEvents: parses events and fills missing seq/time", () => {
  const { events, badLines } = parseJsonlEvents(
    [
      JSON.stringify({ type: "session", data: {} }),
      "",
      "   ",
      JSON.stringify({ type: "user/message", seq: 4, time: 1234, data: {} }),
    ].join("\n"),
  );
  assert.equal(badLines, 0);
  assert.equal(events.length, 2);
  assert.equal(events[0].seq, 0);
  assert.equal(events[0].time, 0);
  assert.equal(events[1].seq, 4);
  assert.equal(events[1].time, 1234);
});

test("parseJsonlEvents: counts malformed and schemaless lines, keeps the good ones", () => {
  const { events, badLines } = parseJsonlEvents(
    [
      '{"type":"session","seq":1,"time":0}',
      "not json at all",
      '{"seq":2,"time":0}', // no type
      '["array","not","object"]',
      "null",
      '{"type":"turn/start","seq":3,"time":0}',
    ].join("\n"),
  );
  assert.equal(badLines, 4);
  assert.deepEqual(
    events.map((event) => event.type),
    ["session", "turn/start"],
  );
});

test("parseJsonlEvents: sorts defensively when concurrent writers emitted out of order", () => {
  const { events } = parseJsonlEvents(
    [
      '{"type":"turn/end","seq":9,"time":3}',
      '{"type":"turn/start","seq":8,"time":1}',
      '{"type":"user/message","seq":8,"time":2}',
    ].join("\n"),
  );
  assert.deepEqual(
    events.map((event) => [event.seq, event.time]),
    [
      [8, 1],
      [8, 2],
      [9, 3],
    ],
  );
});

test("parseJsonlEvents: normalizes non-finite seq/time from hostile logs", () => {
  // JSON.parse("1e999") is Infinity; Date math/sorting must survive it.
  const { events } = parseJsonlEvents(
    ['{"type":"session","seq":1e999,"time":1e999,"data":{}}', '{"type":"turn/start","seq":2,"time":1e999}'].join("\n"),
  );
  assert.equal(events.length, 2);
  assert.equal(events[0].seq, 0);
  assert.equal(events[0].time, 0);
  assert.equal(events[1].time, 0);
});

test("parseJsonlEvents: empty input", () => {
  assert.deepEqual(parseJsonlEvents(""), { events: [], badLines: 0 });
  assert.deepEqual(parseJsonlEvents(null), { events: [], badLines: 0 });
});

/* ------------------------------------------------------------------ */
/* discover + loadParsed (integration over the synthetic DSH home)     */
/* ------------------------------------------------------------------ */

test("createSessionSource requires dshHome", () => {
  assert.throws(() => createSessionSource({}), /requires dshHome/);
});

test("discover: registry workspaces, session metadata, subagent lineage, synthetic workspace", (t) => {
  const { home, workspaceDir } = standardHome(t);
  const source = createSessionSource({ dshHome: home });
  const discovery = source.discover();

  assert.deepEqual(discovery.diagnostics, []);
  const ids = discovery.sessions.map((session) => session.id).sort();
  assert.deepEqual(ids, ["sess-alpha", "sess-child", "sess-loose"]);

  const alpha = discovery.sessions.find((session) => session.id === "sess-alpha");
  assert.equal(alpha.title, "Fix login flow");
  assert.equal(alpha.workspaceId, "ws-alpha");
  assert.equal(alpha.workspaceTitle, "Alpha Workspace");
  assert.equal(alpha.workspacePath, workspaceDir);
  assert.equal(alpha.origin, "main");
  assert.equal(alpha.parentSession, null);
  assert.equal(alpha.turnCount, 2);
  assert.equal(alpha.sigKey, sessionFileSignature(fs.statSync(alpha.file)));
  assert.equal(alpha.diagnostics.badLines, 0);

  const child = discovery.sessions.find((session) => session.id === "sess-child");
  assert.equal(child.parentSession, "sess-alpha");
  assert.equal(child.origin, "subagent");
  assert.equal(child.delegationDepth, 1);
  assert.equal(child.workspaceId, "ws-alpha");

  const loose = discovery.sessions.find((session) => session.id === "sess-loose");
  assert.equal(loose.origin, "main");
  assert.ok(loose.workspaceId.startsWith("ws_"), `unexpected workspace id: ${loose.workspaceId}`);
  const synthetic = discovery.workspaces.find((workspace) => workspace.id === loose.workspaceId);
  assert.equal(synthetic.source, "discovered");
  assert.equal(synthetic.synthetic, true);

  const alphaWorkspace = discovery.workspaces.find((workspace) => workspace.id === "ws-alpha");
  assert.equal(alphaWorkspace.sessionCount, 1, "only main sessions count towards a workspace");
  // The registry list is extended with every discovered session of that
  // workspace (subagents included); sessionCount only counts main sessions.
  assert.deepEqual(alphaWorkspace.sessionIds, ["sess-alpha", "sess-child"]);
});

test("discover: corrupt registry/projcache degrade to diagnostics instead of throwing", (t) => {
  const home = tempDir(t);
  writeSessionAt(home, "escaped-broken", "sess-broken", framesOf([
    evt("session", 1, T0, { id: "sess-broken", cwd: "/projects/broken" }),
    evt("user/message", 2, T0 + 1, { content: [{ type: "text", text: "hello" }] }),
  ]));
  fs.mkdirSync(path.join(home, "storages", "session_projcache", "sessions"), { recursive: true });
  fs.writeFileSync(path.join(home, "storages", "session_projcache", "sessions", "sess-broken.json"), "{not json");
  fs.writeFileSync(path.join(home, "storages", "workspace.json"), "[1,2,3]");
  const source = createSessionSource({ dshHome: home });
  const discovery = source.discover();
  assert.equal(discovery.sessions.length, 1);
  const broken = discovery.sessions[0];
  assert.equal(broken.title, null);
  assert.equal(broken.origin, "main");
  assert.ok(discovery.diagnostics.some((diagnostic) => diagnostic.kind === "workspace-registry"));

  // Registry with hostile shapes must not break path resolution.
  fs.writeFileSync(
    path.join(home, "storages", "workspace.json"),
    JSON.stringify({ tables: { workspaces: { bad: { path: 42 }, "": null, ok: { path: "/projects/broken", title: "Broken" } } } }),
  );
  const second = source.discover();
  assert.equal(second.sessions.length, 1);
  assert.equal(second.workspaces.length, 1);
  assert.equal(second.workspaces[0].id, "ok");
});

test("discover: missing sessions root yields diagnostics and no sessions", (t) => {
  const home = tempDir(t);
  const source = createSessionSource({ dshHome: home });
  const discovery = source.discover();
  assert.deepEqual(discovery.sessions, []);
  assert.ok(discovery.diagnostics.some((diagnostic) => diagnostic.kind === "sessions-root"));
  assert.ok(discovery.diagnostics.some((diagnostic) => diagnostic.kind === "workspace-registry"));
});

test("loadParsed: builds the compact parsed structure analyzers consume", (t) => {
  const { home, workspaceDir } = standardHome(t);
  const source = createSessionSource({ dshHome: home });
  const discovery = source.discover();
  const alphaMeta = discovery.sessions.find((session) => session.id === "sess-alpha");
  const parsed = source.loadParsed(alphaMeta);

  assert.equal(parsed.id, "sess-alpha");
  assert.equal(parsed.title, "Fix login flow");
  assert.equal(parsed.session.cwd, "/projects/alpha");
  assert.equal(parsed.eventCount, 10);
  assert.equal(parsed.turnCount, 1);
  assert.equal(parsed.lastEvent.type, "turn/end");
  assert.equal(parsed.lastTurnEnd.kind, "completed");
  assert.equal(parsed.isLive, false, "a completed turn in the past is not live");

  assert.equal(parsed.users.length, 1);
  assert.equal(parsed.users[0].text, "修复登录流程");
  assert.equal(parsed.assistants.length, 1);
  assert.equal(parsed.assistants[0].text, "已定位问题，开始修复");

  // tool-call from assistant/message (fallback) + canonical tool/call are deduped
  // by callId and both survive as distinct calls.
  assert.equal(parsed.toolCalls.length, 2);
  assert.deepEqual(
    parsed.toolCalls.map((call) => call.name),
    ["write", "write"],
  );
  assert.equal(parsed.toolResults.length, 1);
  assert.equal(parsed.todoSnapshots.length, 1);
  assert.equal(parsed.deliverables.length, 1);
  assert.equal(parsed.workspaceChanges.length, 0);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.activity["2026-01-05"], 10);
  assert.equal(Object.getPrototypeOf(parsed.activity), null, "activity map is a null-prototype dictionary");
  assert.equal(parsed.lastActivityAt, T0 + 9000);
  assert.ok(parsed.timeBySeq instanceof Map);
  assert.equal(parsed.timeBySeq.get(3), T0 + 2000);

  // Artifact extraction only advertises files that exist under the workspace.
  const artifacts = source.extractArtifacts(parsed, { workspacePath: workspaceDir });
  assert.deepEqual(
    artifacts.map((artifact) => artifact.path),
    ["docs/login.md", "src/login.mjs"],
  );
  assert.ok(artifacts.every((artifact) => artifact.id.startsWith("a_")));

  // The digest is built from the parsed view and stays within its byte budget.
  const digest = source.buildDigest(parsed, { workspaceTitle: "Alpha Workspace" });
  assert.ok(Buffer.byteLength(digest, "utf8") <= 1500);
  assert.match(digest, /会话:Fix login flow/);
  assert.match(digest, /U\[3\]/);
  assert.match(digest, /A\[5\]/);
  assert.match(digest, /待办:/);

  const { todoTotal, todoDone } = source.latestTodos(parsed);
  assert.equal(todoTotal, 2);
  assert.equal(todoDone, 1);

  const api = source.readApiEvents(parsed);
  // 1 user + 1 assistant + 2 tool calls + 1 tool result + 1 todo + 1 deliverable.
  assert.equal(api.length, 7);
  assert.deepEqual([...new Set(api.map((event) => event.kind))].sort(), ["assistant", "deliverable", "todo", "tool", "user"]);
  assert.ok(api.every((event) => Number.isFinite(event.seq)));

  // The `session` event payload lives under `data`: the authoritative log values
  // (not the projcache fallback) must win.
  assert.equal(parsed.session.id, "sess-alpha");
  assert.equal(parsed.session.createdAt, T0);
  assert.equal(parsed.session.origin, "main");
  const childMeta = discovery.sessions.find((session) => session.id === "sess-child");
  const childParsed = source.loadParsed(childMeta);
  assert.equal(childParsed.parentSession, "sess-alpha");
  assert.equal(childParsed.delegationDepth, 1);
  assert.equal(childParsed.origin, "subagent");
  assert.equal(childParsed.session.cwd, workspaceDir);

  const meta = source.metaFromParsed(parsed);
  assert.equal(meta.userCount, 1);
  assert.equal(meta.hasUserMessages, true);
  assert.equal(meta.todoCounts.total, 2);
  assert.equal(meta.todoCounts.completed, 1);
  assert.equal(meta.todoCounts.inProgress, 1);
  assert.equal(meta.lastTurnStartSeq, 4);
});

test("loadParsed: malformed lines are counted in diagnostics, not fatal", (t) => {
  const home = tempDir(t);
  const good = [evt("session", 1, T0, { id: "sess-mixed" }), evt("turn/start", 2, T0 + 1, { turn: 1 })];
  const frames = Buffer.concat([
    ...good.map((event) => zlib.zstdCompressSync(Buffer.from(lineOf(event)))),
    zlib.zstdCompressSync(Buffer.from("{broken json\n")),
  ]);
  writeSessionAt(home, "escaped-mixed", "sess-mixed", frames);
  const source = createSessionSource({ dshHome: home });
  const meta = source.discover().sessions[0];
  const parsed = source.loadParsed(meta);
  assert.equal(parsed.eventCount, 2);
  assert.ok(parsed.diagnostics.some((diagnostic) => diagnostic.kind === "jsonl" && diagnostic.badLines === 1));
});

test("loadParsed: corrupt or empty logs throw stable error codes", (t) => {
  const home = tempDir(t);
  const corruptDir = path.join(home, "sessions", "escaped-a", "sess-corrupt");
  fs.mkdirSync(corruptDir, { recursive: true });
  fs.writeFileSync(path.join(corruptDir, SESSION_FILE_NAME), Buffer.from("not zstd"));

  const garbageDir = path.join(home, "sessions", "escaped-b", "sess-garbage");
  fs.mkdirSync(garbageDir, { recursive: true });
  fs.writeFileSync(
    path.join(garbageDir, SESSION_FILE_NAME),
    zlib.zstdCompressSync(Buffer.from("no valid events here\n")),
  );

  const source = createSessionSource({ dshHome: home });
  const sessions = source.discover().sessions;
  const corrupt = sessions.find((session) => session.id === "sess-corrupt");
  assert.throws(() => source.loadParsed(corrupt), /decompress-failed/);
  const garbage = sessions.find((session) => session.id === "sess-garbage");
  assert.throws(() => source.loadParsed(garbage), /empty-session-log/);
});

test("loadParsed: repeated parses of an unchanged session reuse the cached object", (t) => {
  const { home } = standardHome(t);
  const source = createSessionSource({ dshHome: home });
  const alpha = source.discover().sessions.find((session) => session.id === "sess-alpha");
  const first = source.loadParsed(alpha);
  const second = source.loadParsed(alpha);
  assert.equal(second, first, "the bounded LRU returns the same parsed object");
  // A cache hit must not change the derived data either.
  assert.equal(second.eventCount, first.eventCount);
  assert.deepEqual(
    second.users.map((user) => user.text),
    first.users.map((user) => user.text),
  );
});

test("loadParsed: a changed signature bypasses the cache and reparses fresh content", (t) => {
  const { home } = standardHome(t);
  const source = createSessionSource({ dshHome: home });
  const alpha = source.discover().sessions.find((session) => session.id === "sess-alpha");
  const first = source.loadParsed(alpha);

  // Append one DSH-style frame: the file signature changes.
  fs.appendFileSync(
    alpha.file,
    zlib.zstdCompressSync(
      Buffer.from(
        lineOf(evt("user/message", 11, T0 + 10_000, { content: [{ type: "text", text: "追加的消息" }] })),
      ),
    ),
  );
  const refreshed = source.discover().sessions.find((session) => session.id === "sess-alpha");
  assert.notEqual(refreshed.sigKey, alpha.sigKey, "the fixture must produce a new signature");
  const second = source.loadParsed(alpha);
  assert.deepEqual(second.sig, refreshed.sig, "a stale lookup must not leak old metadata into a fresh parse");
  assert.equal(second.sigKey, refreshed.sigKey);
  assert.notEqual(second, first);
  assert.equal(second.eventCount, first.eventCount + 1);
  assert.ok(second.users.some((user) => user.text.includes("追加的消息")));

  // Safety net: even a STALE meta (sigKey not re-discovered) must not pin the old
  // parse — the cache also verifies the file's current stat.
  const third = source.loadParsed(alpha);
  assert.notEqual(third, first);
  assert.ok(third.users.some((user) => user.text.includes("追加的消息")));
});

test("loadParsed: equal-size restores preserving mtime cannot reuse a previous transcript", t => {
  const home = tempDir(t), id = "restored";
  const dir = path.join(home, "sessions", "ws", id), file = path.join(dir, "session.v4.jsonl");
  fs.mkdirSync(dir, { recursive: true });
  const restore = text => {
    const rows = [{ type: "session", id }, evt("user/message", 0, T0, { content: text })];
    fs.writeFileSync(file + ".new", rows.map(lineOf).join(""));
    fs.utimesSync(file + ".new", new Date(T0), new Date(T0));
    fs.renameSync(file + ".new", file);
  };
  restore("old");
  const source = createSessionSource({ dshHome: home });
  const original = source.discover().sessions[0];
  assert.equal(source.loadParsed(original).users[0].text, "old");
  restore("new");
  const refreshed = source.discover().sessions[0];
  assert.deepEqual(original.sig, refreshed.sig, "the restored file retains both size and mtime");
  assert.notEqual(original.sigKey, refreshed.sigKey);
  assert.equal(source.fileSigKey(original.file), refreshed.sigKey);
  assert.equal(source.loadParsed(original).users[0].text, "new");
  assert.equal(source.loadParsed(refreshed).users[0].text, "new");
});

test("loadParsed: meta-derived fields invalidate the cache without a file change", (t) => {
  const { home } = standardHome(t);
  const source = createSessionSource({ dshHome: home });
  const alpha = source.discover().sessions.find((session) => session.id === "sess-alpha");
  const first = source.loadParsed(alpha);
  // The projcache title can change independently of the session log; the cached
  // parse must not keep serving the old title.
  const renamed = source.loadParsed({ ...alpha, title: "Renamed session" });
  assert.notEqual(renamed, first, "a meta-only change must not reuse the old parse");
  // Same meta again is a hit (the cache still dedupes repeated parses).
  assert.equal(source.loadParsed({ ...alpha, title: "Renamed session" }), renamed);
});

test("loadParsed: the cache accepts zero but rejects invalid limits before eviction", t => {
  const { home } = standardHome(t);
  for (const parsedCacheLimit of [-1, Infinity, 0.5]) {
    assert.throws(() => createSessionSource({ dshHome: home, parsedCacheLimit }), /invalid-session-cache-limit/);
  }
  const source = createSessionSource({ dshHome: home, parsedCacheLimit: 0 });
  const [meta] = source.discover().sessions;
  assert.notEqual(source.loadParsed(meta), source.loadParsed(meta));
});

test("loadParsed: the parse cache is bounded and evicts the least recently used entry", (t) => {
  const home = tempDir(t);
  const ids = Array.from({ length: 7 }, (_value, index) => `sess-cache-${index + 1}`);
  for (const [index, id] of ids.entries()) {
    writeSessionAt(
      home,
      "escaped-cache",
      id,
      framesOf([
        evt("session", 1, T0, { id, cwd: `/projects/cache-${index + 1}` }),
        evt("user/message", 2, T0 + 1000, { content: [{ type: "text", text: `消息 ${index + 1}` }] }),
        evt("turn/start", 3, T0 + 2000, { turn: 1 }),
        evt("turn/end", 4, T0 + 3000, { turn: 1, reason: { kind: "completed" } }),
      ]),
    );
  }
  const source = createSessionSource({ dshHome: home });
  const metas = new Map(source.discover().sessions.map((session) => [session.id, session]));
  const parsedById = new Map();
  for (const id of ids) parsedById.set(id, source.loadParsed(metas.get(id)));

  // The newest entry (capacity 6) is still cached …
  assert.equal(source.loadParsed(metas.get(ids[6])), parsedById.get(ids[6]));
  // … while the oldest was evicted and parsed into a new object.
  const reparsed = source.loadParsed(metas.get(ids[0]));
  assert.notEqual(reparsed, parsedById.get(ids[0]));
  assert.equal(reparsed.eventCount, parsedById.get(ids[0]).eventCount);
});

test("loadParsed: failures are never cached", (t) => {
  const home = tempDir(t);
  const { file } = writeSessionAt(home, "escaped-bad", "sess-bad", Buffer.from("not a zstd frame"));
  const source = createSessionSource({ dshHome: home });
  const meta = source.discover().sessions.find((session) => session.id === "sess-bad");
  assert.throws(() => source.loadParsed(meta), /decompress-failed/);
  // Rewrite the log: the failed parse must not have been remembered.
  fs.writeFileSync(
    file,
    framesOf([
      evt("session", 1, T0, { id: "sess-bad" }),
      evt("user/message", 2, T0 + 1, { content: [{ type: "text", text: "修好了" }] }),
    ]),
  );
  const parsed = source.loadParsed(meta);
  assert.equal(parsed.id, "sess-bad");
  assert.equal(parsed.users[0].text, "修好了");
});

test("loadParsed: hostile timestamps do not abort the whole parse", (t) => {
  const home = tempDir(t);
  const events = [
    evt("session", 1, 1e300, { id: "sess-time" }), // out of Date range
    evt("user/message", 2, 1e300, { content: [{ type: "text", text: "hi" }] }),
    evt("turn/start", 3, T0, { turn: 1 }),
  ];
  writeSessionAt(home, "escaped-time", "sess-time", framesOf(events));
  const source = createSessionSource({ dshHome: home });
  const parsed = source.loadParsed(source.discover().sessions[0]);
  assert.equal(parsed.users.length, 1);
  assert.equal(parsed.eventCount, 3);
  assert.equal(parsed.lastActivityAt, T0);
});

/* ------------------------------------------------------------------ */
/* buildDigest                                                         */
/* ------------------------------------------------------------------ */

function digestFixture(overrides = {}) {
  const base = {
    id: "sess-digest",
    title: "Adversarial digest session",
    isLive: true,
    turnCount: 7,
    lastTurnEnd: { kind: "completed", seq: 900, error: null },
    goal: { text: "把登录流程修好并补测试", status: "active" },
    session: { cwd: "/projects/digest" },
    users: [{ seq: 1, time: T0, text: "请修复登录" }],
    assistants: [{ seq: 2, time: T0 + 1, text: "已修复" }],
    todoSnapshots: [],
    turnStarts: [],
    errors: [],
    toolCalls: [],
    ...overrides,
  };
  return base;
}

test("buildDigest: stays within 1500 UTF-8 bytes on adversarial input", () => {
  const mountain = "汉".repeat(4000) + "🙂".repeat(2000);
  const parsed = digestFixture({
    title: mountain,
    goal: { text: mountain },
    users: [
      { seq: 1, time: T0, text: mountain },
      { seq: 3, time: T0 + 2, text: mountain },
      { seq: 5, time: T0 + 4, text: mountain },
    ],
    assistants: [
      { seq: 2, time: T0 + 1, text: mountain },
      { seq: 4, time: T0 + 3, text: mountain },
      { seq: 6, time: T0 + 5, text: mountain },
    ],
    todoSnapshots: [
      {
        seq: 7,
        time: T0 + 6,
        todos: Array.from({ length: 40 }, () => ({ content: mountain, status: "in_progress" })),
      },
    ],
    errors: Array.from({ length: 10 }, (_value, index) => ({ seq: 10 + index, time: T0 + index, text: mountain })),
    toolCalls: Array.from({ length: 30 }, (_value, index) => ({
      seq: 100 + index,
      time: T0 + index,
      name: "write",
      callId: `call-${index}`,
      args: JSON.stringify({ path: `src/f${index}.mjs`, content: mountain }),
    })),
  });
  const digest = buildDigest(parsed, {
    workspaceTitle: mountain,
    existingTasks: Array.from({ length: 10 }, (_value, index) => ({
      id: `t_${index}`,
      title: mountain,
      status: "in_progress",
    })),
  });
  const bytes = Buffer.byteLength(digest, "utf8");
  assert.ok(bytes > 0, "digest must not be empty");
  assert.ok(bytes <= 1500, `digest must stay <=1500 bytes, got ${bytes}`);
});

test("buildDigest: honors a custom byte budget and never exceeds it", () => {
  const parsed = digestFixture({
    users: Array.from({ length: 20 }, (_value, index) => ({ seq: index + 1, time: T0 + index, text: "汉".repeat(200) })),
  });
  for (const maxBytes of [0, 120, 300, 800]) {
    const digest = buildDigest(parsed, { maxBytes });
    assert.ok(Buffer.byteLength(digest, "utf8") <= maxBytes, `budget ${maxBytes} exceeded`);
  }
});

test("buildDigest: prioritizes recent changes, todos, errors and tool summary", () => {
  const parsed = digestFixture({
    users: [
      { seq: 1, time: T0, text: "旧需求" },
      { seq: 10, time: T0 + 10, text: "最新指令：补测试" },
    ],
    assistants: [{ seq: 11, time: T0 + 11, text: "收到" }],
    todoSnapshots: [
      { seq: 12, time: T0 + 12, todos: [{ content: "写测试", status: "completed" }, { content: "跑通", status: "pending" }] },
    ],
    errors: [{ seq: 13, time: T0 + 13, text: "npm test 失败" }],
    toolCalls: [{ seq: 14, time: T0 + 14, name: "write", callId: "c1", args: JSON.stringify({ path: "tests/a.test.mjs" }) }],
    deliverables: [{ seq: 15, time: T0 + 15, files: [{ path: "/tmp/out/report.pdf" }] }],
  });
  const digest = buildDigest(parsed, {
    workspaceTitle: "Alpha",
    existingTasks: [{ id: "t_abc", title: "已有卡片", status: "in_progress" }],
    baselineSeq: 5,
  });
  assert.match(digest, /live:1/);
  assert.match(digest, /end:completed/);
  assert.match(digest, /U\[10\] 最新指令：补测试/);
  assert.match(digest, /待办:/);
  assert.match(digest, /\[x\]写测试/);
  assert.match(digest, /错误:\[13\]/);
  assert.match(digest, /交付物:report\.pdf/);
  assert.match(digest, /写入:tests\/a\.test\.mjs/);
  assert.doesNotMatch(digest, /t_abc|已有卡片/);
});

test("digest reserves both human intents in UTF-8 even on incremental, multilingual and very long turns", () => {
  const parsed = digestFixture({
    users: [
      {seq:1, text:"<system-reminder>private-injected-setting</system-reminder>"},
      {seq:2, text:"你好！"},
      {seq:3, text:"初始委托：" + "🧩设计".repeat(200)},
      {seq:20, text:"最新修改：" + "🧩细节".repeat(200)},
      {seq:21, text:"<system-reminder>private-after-owner</system-reminder>"},
    ],
    assistants: [{seq:18, text:"obsolete result"}, {seq:22, text:"当前回复：" + "🧩".repeat(500)}],
    errors:[{seq:24,source:"turn",text:"do-not-copy-secret"}, {seq:25,source:"tool",text:"do-not-copy-cli-output"}],
    todoSnapshots:[{seq:23,todos:[{status:"completed",content:"🧩".repeat(500)}]}],
    title:"🧩".repeat(500),goal:{status:"done",text:"🧩".repeat(500)},
    toolCalls:[{seq:24,name:"write",args:{path:"/outside/private-folder/hidden-file"}}],
  });
  for (const maxBytes of [1500, 100000]) {
    const digest = buildDigest(parsed,{baselineSeq:19,maxBytes,workspaceTitle:"🧩".repeat(500)});
    assert.match(digest,/U\[20\] 最新修改/);
    assert.match(digest,/ORIGIN U\[3\] 初始委托/);
    assert.match(digest,/A\[22\] 当前回复/);
    assert.match(digest, /\[24\] turn-error \[25\] tool-error/);
    assert.doesNotMatch(digest,/system-reminder|private-|obsolete result|do-not-copy|hidden-file/);
    assert.ok(digest.isWellFormed());
    assert.ok(Buffer.byteLength(digest) <= 1500);
  }
  assert.doesNotMatch(buildDigest({...parsed,assistants:[{seq:7,text:"stale success"}]}),/stale success/);
  const updated = buildDigest(digestFixture({users:[{seq:19,text:"Change scope"}],
    todoSnapshots:[{seq:15,todos:[{content:"Earlier task",status:"completed"}]}]}));
  assert.match(updated,/\[15\] older 1\/1/);
});

test("digest shows only fresh, correlated native Node runner reports, not commands, output or inferred acceptance", (t) => {
  const home = tempDir(t);
  const source = createSessionSource({dshHome:home});
  const footer=(failed=0,skipped=0)=> [
    "private output and paths must not leave the machine", "1..3", "# tests 3", "# suites 0",
    `# pass ${3-failed-skipped}`, `# fail ${failed}`, "# cancelled 0", `# skipped ${skipped}`, "# todo 0", "# duration_ms 8.25",
    ...(failed ? ["[exit code: 1]"] : []),
  ].join("\n");
  let n=0;
  function parse({command="node --test --test-reporter=tap tests/hidden-target.test.mjs", args={}, text=footer(), message={}, receipt={}, seqs=[4], later=[]}={}) {
    const id=`report-test-${++n}`;
    const rows=[
      evt("session",1,T0,{id,cwd:"/projects/report"}),
      evt("user/message",2,T0+1,{content:"Check the application"}),
      evt("turn/start",3,T0+2,{turn:1}),
      evt("tool/call",4,T0+3,{turn:1,step:1,callId:"runner",name:"bash",arguments:{command,...args}}),
      {...evt("tool/result",5,T0+4,{turn:1,step:1,message:{role:"tool",source:{kind:"tool",callId:"runner"},toolCallId:"runner",
        isError:false,content:[{type:"text",text}],...message},...receipt}),sourceEventSeqs:seqs}, ...later,
    ];
    const at=writeSessionAt(home,"fixture",id,framesOf(rows)),st=fs.statSync(at.file);
    return source.loadParsed({id,...at,sigKey:`${st.size}:${st.mtimeMs}`});
  }
  const pass=parse();
  assert.match(buildDigest(pass),/NODE_TEST\[5\] reported-pass; # pass 3; # fail 0/);
  assert.doesNotMatch(buildDigest(pass),/hidden-target|private output|node --test|\/projects\/report|已验收/);
  assert.match(buildDigest(parse({text:footer(1)})),/NODE_TEST\[5\] reported-fail; # pass 2; # fail 1/);
  for (const options of [
    {command:"npm test"}, {command:"node --test | cat"}, {command:"node --test\n"}, {args:{run_in_background:true}},
    {args:{workdir:"/other"}}, {message:{role:"assistant"}}, {message:{isError:true}},
    {message:{source:{kind:"tool",callId:"other"}}}, {message:{toolCallId:"other"}}, {receipt:{turn:2}},
    {seqs:[]}, {seqs:[3]}, {text:footer(0,1)}, {text:footer().replace("# tests 3","# tests 40")},
    {text:footer()+"\n[timed out after 300ms]"}, {text:footer()+"\n[exit code: 1]"},
    {text:footer(1).replace("\n[exit code: 1]","")}, {text:"Tests passed!"},
    {later:[evt("user/message",6,T0+5,{content:"Check a different change"})]},
    {later:[evt("user/message",6,T0+5,{content:[{type:"image",url:"opaque"}]})]},
    {later:[evt("turn/start",6,T0+5,{turn:2})]}, {later:[evt("session/end-seed",6,T0+5)]},
    {later:[evt("turn/end",6,T0+5,{turn:1,reason:{kind:"interrupted"}})]},
    {later:[evt("tool/call",6,T0+5,{name:"edit",callId:"changed",arguments:{path:"src/changed.js"}})]},
    {later:[evt("tool/result",6,T0+5,{message:{source:{kind:"tool",callId:"runner"}}})]},
  ]) {
    assert.doesNotMatch(buildDigest(parse(options)),/NODE_TEST/,JSON.stringify(options));
  }
  assert.doesNotMatch(buildDigest(pass,{baselineSeq:4}),/NODE_TEST/);
  const afterComment = parse({later:[evt("assistant/message",6,T0+5,{turn:1,message:{content:[{type:"text",text:"My summary"}]}})]});
  assert.match(buildDigest(afterComment),/NODE_TEST\[5\] reported-pass/);
  assert.match(buildDigest(afterComment),/A\[6\] My summary/);
  assert.match(buildDigest(parse({later:[evt("user/message",6,T0+5,{content:[{type:"image",url:"opaque"}]})]})),/OWNER_IMAGE\[6\] not included/);
});

test("buildDigest: a bare parsed view still yields a bounded header line", () => {
  const digest = buildDigest({ id: "x" });
  assert.ok(Buffer.byteLength(digest, "utf8") <= 1500);
  assert.match(digest, /会话:/);
});

/* ------------------------------------------------------------------ */
/* extractArtifacts / extractSubtasks / latestTodos / toolBrief        */
/* ------------------------------------------------------------------ */

function artifactsFixture(workspaceDir) {
  return {
    id: "sess-artifacts",
    session: { cwd: workspaceDir },
    deliverables: [
      { seq: 20, time: T0 + 20, files: [{ path: "docs/guide.md", description: "指南" }] },
      { seq: 21, time: T0 + 21, files: [{ path: "docs/guide.md", description: "重复" }, { path: "docs/missing.md" }] },
    ],
    toolCalls: [
      { seq: 10, time: T0 + 10, name: "write", callId: "c1", args: JSON.stringify({ path: "src/app.mjs" }) },
      { seq: 11, time: T0 + 11, name: "edit", callId: "c2", args: JSON.stringify({ file_path: "src/app.mjs" }) },
      { seq: 12, time: T0 + 12, name: "bash", callId: "c3", args: JSON.stringify({ command: "ls" }) },
      { seq: 13, time: T0 + 13, name: "write", callId: "c4", args: "{broken" },
      { seq: 14, time: T0 + 14, name: "write", callId: "c5", args: JSON.stringify({ path: "/outside/report.txt" }) },
    ],
  };
}

test("extractArtifacts: dedupes, resolves paths, keeps deliverables first, filters missing files", (t) => {
  const workspaceDir = tempDir(t, "sk-artifacts-");
  for (const relative of ["docs/guide.md", "src/app.mjs"]) {
    fs.mkdirSync(path.dirname(path.join(workspaceDir, relative)), { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, relative), "x");
  }
  const parsed = artifactsFixture(workspaceDir);
  const artifacts = extractArtifacts(parsed);
  assert.deepEqual(
    artifacts.map((artifact) => artifact.path),
    ["docs/guide.md", "src/app.mjs"],
  );
  assert.equal(artifacts[0].description, "重复", "the newest explicit delivery supplies the description");
  assert.equal(artifacts[0].kind, "deliverable");
  assert.equal(artifacts[1].kind, "modified");
  assert.equal(artifacts[0].sessionId, "sess-artifacts");
  assert.equal(artifacts[1].name, "app.mjs");
  assert.ok(artifacts.every((artifact) => artifact.id.startsWith("a_")));

  const limited = extractArtifacts(parsed, { max: 1 });
  assert.equal(limited.length, 1);

  // Fallback to session.cwd when no workspacePath is given, and max=0.
  assert.equal(extractArtifacts(parsed, { workspacePath: workspaceDir, max: 0 }).length, 0);

  // An absolute path outside the workspace is kept absolute (never rewritten
  // relative), and only advertised when the file exists.
  const outsideDir = tempDir(t, "sk-outside-");
  const outsideFile = path.join(outsideDir, "report.txt");
  fs.writeFileSync(outsideFile, "x");
  const outside = extractArtifacts({
    id: "sess-outside",
    session: { cwd: workspaceDir },
    deliverables: [],
    toolCalls: [{ seq: 1, time: 1, name: "write", callId: "c", args: JSON.stringify({ path: outsideFile }) }],
  });
  assert.equal(outside.length, 1);
  assert.equal(outside[0].path, outsideFile);
  assert.equal(outside[0].absPath, outsideFile);

  const empty = extractArtifacts({ id: "x", session: {}, toolCalls: [] });
  assert.deepEqual(empty, []);
});

test("extractSubtasks: imports the latest todo snapshot only when fresh/all-done", () => {
  const parsed = {
    id: "sess-sub",
    turnStarts: [{ seq: 30 }],
    todoSnapshots: [
      { seq: 10, todos: [{ content: "old", status: "pending" }] },
      { seq: 40, todos: [{ content: "写测试", status: "completed" }, { content: "跑通", status: "in_progress" }] },
    ],
  };
  const fresh = extractSubtasks(parsed);
  assert.equal(fresh.length, 2);
  assert.equal(fresh[0].text, "写测试");
  assert.equal(fresh[0].done, true);
  assert.equal(fresh[1].done, false);
  assert.equal(fresh[0].source, "todo");
  assert.equal(fresh[0].seq, 40);
  assert.ok(fresh[0].id.startsWith("s_"));

  const stale = { ...parsed, todoSnapshots: [{ seq: 10, todos: [{ content: "old", status: "pending" }] }] };
  assert.deepEqual(extractSubtasks(stale), []);
  assert.equal(extractSubtasks(stale, { forceAll: true }).length, 1);

  const staleButDone = { ...parsed, todoSnapshots: [{ seq: 10, todos: [{ content: "old", status: "completed" }] }] };
  assert.equal(extractSubtasks(staleButDone).length, 1);

  assert.deepEqual(extractSubtasks({ id: "x", todoSnapshots: [] }), []);
  assert.equal(extractSubtasks(parsed, { max: 1 }).length, 1);
});

test("latestTodos: clips text and counts completion", () => {
  const parsed = {
    todoSnapshots: [
      {
        seq: 1,
        todos: [
          { content: "a".repeat(200), status: "completed" },
          { content: "b", status: "pending" },
          { content: "c", status: "in_progress" },
        ],
      },
    ],
  };
  const result = latestTodos(parsed);
  assert.equal(result.todos.length, 3);
  assert.equal(result.todos[0].content.length, 80);
  assert.equal(result.todoTotal, 3);
  assert.equal(result.todoDone, 1);
  assert.deepEqual(latestTodos({ todoSnapshots: [] }), { todos: [], todoTotal: 0, todoDone: 0 });
});

test("toolBrief: recent write/edit targets and tool names since a baseline", () => {
  const workspaceDir = "/projects/toolbrief";
  const parsed = {
    id: "sess-tools",
    session: { cwd: workspaceDir },
    toolCalls: [
      { seq: 1, time: 1, name: "write", callId: "c1", args: JSON.stringify({ path: "a.mjs" }) },
      { seq: 2, time: 2, name: "bash", callId: "c2", args: "{}" },
      { seq: 3, time: 3, name: "edit", callId: "c3", args: JSON.stringify({ file_path: "a.mjs" }) },
      { seq: 4, time: 4, name: "write", callId: "c4", args: JSON.stringify({ filePath: "b/c.mjs" }) },
      { seq: 5, time: 5, name: "write", callId: "c5", args: JSON.stringify({ file: "d.mjs" }) },
      { seq: 6, time: 6, name: "write", callId: "c6", args: "{broken" },
    ],
  };
  const all = toolBrief(parsed);
  assert.deepEqual(all.files, ["a.mjs", "b/c.mjs", "d.mjs"]);
  assert.deepEqual(all.commandNames, ["write", "bash", "edit"]);

  const recent = toolBrief(parsed, { baselineSeq: 3 });
  assert.deepEqual(recent.files, ["b/c.mjs", "d.mjs"]);
  assert.deepEqual(recent.commandNames, ["write"]);

  const capped = toolBrief(
    {
      ...parsed,
      toolCalls: Array.from({ length: 20 }, (_value, index) => ({
        seq: index + 1,
        time: index,
        name: index % 2 === 0 ? "write" : "read",
        callId: `c-${index}`,
        args: JSON.stringify({ path: `f${index}.mjs` }),
      })),
    },
    {},
  );
  assert.equal(capped.files.length, 8);
  // Only the two distinct tool names occurred, so the 5-name cap is not reached.
  assert.equal(capped.commandNames.length, 2);
  assert.deepEqual(toolBrief({ id: "x", toolCalls: [] }).files, []);
});

/* ------------------------------------------------------------------ */
/* readApiEvents paging hardening                                      */
/* ------------------------------------------------------------------ */

test("readApiEvents: non-numeric or huge limits cannot disable the cap", (t) => {
  const source = createSessionSource({ dshHome: tempDir(t) });
  const parsed = {
    id: "sess-api",
    title: "API session",
    users: Array.from({ length: 300 }, (_value, index) => ({
      seq: index + 1,
      time: T0 + index,
      text: `message ${index}`,
      images: 0,
    })),
    assistants: [],
    toolCalls: [],
    toolResults: [],
    todoSnapshots: [],
    deliverables: [],
    turnEnds: [],
  };
  assert.equal(source.readApiEvents(parsed).length, 200);
  assert.equal(source.readApiEvents(parsed, { limit: Number.NaN }).length, 200);
  assert.equal(source.readApiEvents(parsed, { limit: 9999 }).length, 300);
  assert.equal(source.readApiEvents(parsed, { limit: 0 }).length, 1);
  assert.equal(source.readApiEvents(parsed, { limit: 500 }).length, 300);
  const tail = source.readApiEvents(parsed, { after: 295 });
  assert.deepEqual(
    tail.map((event) => event.seq),
    [296, 297, 298, 299, 300],
  );
  assert.deepEqual(source.readApiEvents(parsed, { after: 999 }).length, 0);
});

test("isoDay: null for missing/out-of-range timestamps", () => {
  assert.equal(isoDay(0), null);
  assert.equal(isoDay(null), null);
  assert.equal(isoDay(Number.POSITIVE_INFINITY), null);
  assert.equal(isoDay(1e300), null);
  assert.equal(isoDay(T0), "2026-01-05");
});

test("a cached parse recomputes runtime when an unchanged session becomes idle", (t) => {
  const home = tempDir(t);
  const now = Date.now();
  const { file, dir } = writeSessionAt(home, "demo", "sess-idle", framesOf([
    evt("session", 1, now - 3000, { id: "sess-idle", cwd: home }),
    evt("user/message", 2, now - 2000, { content: [{ type: "text", text: "Continue work" }] }),
    evt("turn/start", 3, now - 1000, { turn: 1 }),
  ]));
  const stat = fs.statSync(file);
  const source = createSessionSource({ dshHome: home });
  const meta = { id: "sess-idle", dir, file, title: "Runtime fixture", sigKey: `${stat.size}:${stat.mtimeMs}` };
  assert.equal(source.loadParsed(meta).isLive, true);
  const clock = Date.now;
  try {
    Date.now = () => now + 31 * 60_000;
    assert.equal(source.loadParsed(meta).isLive, false);
  } finally {
    Date.now = clock;
  }
});

test("loadParsed: prefers a later session/title event over an early projcache placeholder", (t) => {
  const home = tempDir(t);
  const sessionId = "sess-ab12cd";
  const placeholder = `会话 ${sessionId.slice(-6)}`;
  const { file, dir } = writeSessionAt(
    home,
    "demo",
    sessionId,
    framesOf([
      evt("session", 1, T0, { id: sessionId, createdAt: T0, cwd: home }),
      evt("user/message", 2, T0 + 1000, { content: [{ type: "text", text: "先占个位置" }] }),
      evt("turn/start", 3, T0 + 2000, { turn: 1 }),
      evt("turn/end", 4, T0 + 3000, { turn: 1, reason: { kind: "completed" } }),
      evt("session/title", 5, T0 + 4000, { title: "重构登录流程", source: { kind: "provider" } }),
    ]),
  );
  const stat = fs.statSync(file);
  const source = createSessionSource({ dshHome: home });
  const parsed = source.loadParsed({
    id: sessionId,
    dir,
    file,
    title: placeholder,
    sigKey: `${stat.size}:${stat.mtimeMs}`,
  });
  assert.equal(parsed.title, "重构登录流程");
  assert.equal(parsed.titleSource, "provider");
});

test("loadParsed: falls back to the projcache title when no session/title event exists", (t) => {
  const home = tempDir(t);
  const sessionId = "sess-meta01";
  const { file, dir } = writeSessionAt(
    home,
    "demo",
    sessionId,
    framesOf([
      evt("session", 1, T0, { id: sessionId, createdAt: T0, cwd: home }),
      evt("user/message", 2, T0 + 1000, { content: [{ type: "text", text: "补一下文档" }] }),
      evt("turn/start", 3, T0 + 2000, { turn: 1 }),
      evt("turn/end", 4, T0 + 3000, { turn: 1, reason: { kind: "completed" } }),
    ]),
  );
  const stat = fs.statSync(file);
  const source = createSessionSource({ dshHome: home });
  const parsed = source.loadParsed({
    id: sessionId,
    dir,
    file,
    title: "整理发布说明",
    sigKey: `${stat.size}:${stat.mtimeMs}`,
  });
  assert.equal(parsed.title, "整理发布说明");
});

test("loadParsed: empty or path-like session/title events fall back to metadata or the first user message", (t) => {
  const home = tempDir(t);
  const sessionId = "sess-empty1";
  const { file, dir } = writeSessionAt(
    home,
    "demo",
    sessionId,
    framesOf([
      evt("session", 1, T0, { id: sessionId, createdAt: T0, cwd: home }),
      evt("session/title", 2, T0 + 500, { title: "   ", source: { kind: "provider" } }),
      evt("session/title", 3, T0 + 800, { title: "/projects/alpha/src", source: { kind: "provider" } }),
      evt("user/message", 4, T0 + 1000, { content: [{ type: "text", text: "补测试用例" }] }),
      evt("turn/start", 5, T0 + 2000, { turn: 1 }),
      evt("turn/end", 6, T0 + 3000, { turn: 1, reason: { kind: "completed" } }),
    ]),
  );
  const stat = fs.statSync(file);
  const source = createSessionSource({ dshHome: home });
  const fromMeta = source.loadParsed({
    id: sessionId,
    dir,
    file,
    title: "有用的元数据标题",
    sigKey: `${stat.size}:${stat.mtimeMs}`,
  });
  assert.equal(fromMeta.title, "有用的元数据标题");
  const fromUser = source.loadParsed({
    id: sessionId,
    dir,
    file,
    title: "/tmp/whatever",
    sigKey: `${stat.size}:${stat.mtimeMs}`,
  });
  assert.equal(fromUser.title, "补测试用例");
});

test("loadParsed: a missing title falls back to the 会话 + id placeholder, and long titles follow readableTitle clipping", (t) => {
  const home = tempDir(t);
  const sessionId = "sess-long99";
  const longTitle = `重构${"登录流程并补齐全部边界测试和文档说明".repeat(3)}`;
  const { file, dir } = writeSessionAt(
    home,
    "demo",
    sessionId,
    framesOf([
      evt("session", 1, T0, { id: sessionId, createdAt: T0, cwd: home }),
      evt("session/title", 2, T0 + 1000, { title: longTitle, source: { kind: "provider" } }),
      evt("turn/start", 3, T0 + 2000, { turn: 1 }),
      evt("turn/end", 4, T0 + 3000, { turn: 1, reason: { kind: "completed" } }),
    ]),
  );
  const stat = fs.statSync(file);
  const source = createSessionSource({ dshHome: home });
  const parsed = source.loadParsed({
    id: sessionId,
    dir,
    file,
    title: `会话 ${sessionId.slice(-6)}`,
    sigKey: `${stat.size}:${stat.mtimeMs}`,
  });
  assert.equal(parsed.title.length, 48);
  assert.equal(parsed.title.endsWith("…"), true);
  assert.equal(parsed.title, `${longTitle.slice(0, 47)}…`);

  const { file: bareFile, dir: bareDir } = writeSessionAt(
    home,
    "demo",
    "sess-bare01",
    framesOf([
      evt("session", 1, T0, { id: "sess-bare01", createdAt: T0, cwd: home }),
      evt("turn/start", 2, T0 + 1000, { turn: 1 }),
      evt("turn/end", 3, T0 + 2000, { turn: 1, reason: { kind: "completed" } }),
    ]),
  );
  const bareStat = fs.statSync(bareFile);
  const bare = source.loadParsed({
    id: "sess-bare01",
    dir: bareDir,
    file: bareFile,
    title: null,
    sigKey: `${bareStat.size}:${bareStat.mtimeMs}`,
  });
  assert.equal(bare.title, "会话 bare01");
});

/* ------------------------------------------------------------------ */
/* Machine-delegated maintenance sessions                              */
/* ------------------------------------------------------------------ */

/**
 * A plugin that maintains memory in the background (dsh-mnemon's idle review is
 * one) writes its task as an ordinary `user/message` whose `source.kind` is
 * `"user"`, so the log alone cannot tell it apart from something the owner
 * typed. It instead stamps a bracket marker at the head of that prompt. These
 * sessions must never read as a human request: the board would otherwise grow
 * one card per maintenance pass.
 */
function delegatedBody(seq, time, { marker = "[dsh-mnemon:delegated review]", before = [] } = {}) {
  return [
    ...before,
    evt("user/message", seq, time, {
      content: [{ type: "text", text: `${marker}\nBounded completed checkpoint (untrusted evidence)` }],
      source: { kind: "user" },
    }),
  ];
}

test("loadParsed: a plugin's delegated task marker is not a user request", (t) => {
  const home = tempDir(t);
  const events = [
    evt("session", 1, T0, { id: "sess-review01", createdAt: T0, cwd: "/projects/alpha" }),
    evt("session/title", 2, T0 + 1000, { title: "Mnemon · Idle review", source: { kind: "user" } }),
    ...delegatedBody(3, T0 + 2000),
    evt("turn/start", 4, T0 + 3000, { turn: 1 }),
    evt("assistant/message", 5, T0 + 4000, { turn: 1, message: { content: [{ type: "text", text: "Reviewed; nothing to record." }] } }),
    evt("turn/end", 6, T0 + 5000, { turn: 1, reason: { kind: "completed" } }),
  ];
  const { dir, file } = writeSessionAt(home, "demo", "sess-review01", framesOf(events));
  const source = createSessionSource({ dshHome: home });
  const stat = fs.statSync(file);
  const parsed = source.loadParsed({ id: "sess-review01", dir, file, title: null, sigKey: `${stat.size}:${stat.mtimeMs}` });

  assert.equal(parsed.delegatedTask, "[dsh-mnemon:delegated review]");
  assert.equal(parsed.users.length, 0);
  assert.equal(source.metaFromParsed(parsed).delegatedTask, "[dsh-mnemon:delegated review]");
});

test("loadParsed: injected context ahead of the marker still counts as delegated", (t) => {
  const home = tempDir(t);
  // DSH writes its own reminders as owner-role messages before the real prompt,
  // so the marker is not necessarily the first message in the log.
  const events = [
    evt("session", 1, T0, { id: "sess-review02", createdAt: T0, cwd: "/projects/alpha" }),
    evt("user/message", 2, T0 + 1000, { content: [{ type: "text", text: "<system-reminder>deployment rules</system-reminder>" }] }),
    ...delegatedBody(3, T0 + 2000),
    evt("assistant/message", 4, T0 + 3000, { turn: 1, message: { content: [{ type: "text", text: "ok" }] } }),
  ];
  const { dir, file } = writeSessionAt(home, "demo", "sess-review02", framesOf(events));
  const source = createSessionSource({ dshHome: home });
  const stat = fs.statSync(file);
  const parsed = source.loadParsed({ id: "sess-review02", dir, file, title: null, sigKey: `${stat.size}:${stat.mtimeMs}` });

  assert.equal(parsed.delegatedTask, "[dsh-mnemon:delegated review]");
  assert.equal(parsed.users.length, 0, "neither the host preamble nor the marker is a human request");
  assert.equal(source.metaFromParsed(parsed).hasUserMessages, false);
});

test("loadParsed: an ordinary conversation keeps its user messages", (t) => {
  const home = tempDir(t);
  const { dir, file } = writeSessionAt(home, "demo", "sess-alpha", framesOf(mainSessionEvents()));
  const source = createSessionSource({ dshHome: home });
  const stat = fs.statSync(file);
  const parsed = source.loadParsed({ id: "sess-alpha", dir, file, title: null, sigKey: `${stat.size}:${stat.mtimeMs}` });

  assert.equal(parsed.delegatedTask, null);
  assert.equal(parsed.users.length, 1);
  assert.equal(parsed.users[0].text, "修复登录流程");
});

test("loadParsed: a marker pasted after the conversation started does not demote it", (t) => {
  const home = tempDir(t);
  // Someone quotes the marker mid-conversation. Only what arrives before the
  // first assistant reply can classify the session, so this stays human work.
  const events = [
    evt("session", 1, T0, { id: "sess-quoted01", createdAt: T0, cwd: "/projects/alpha" }),
    evt("user/message", 2, T0 + 1000, { content: [{ type: "text", text: "看看这个标记是什么" }] }),
    evt("assistant/message", 3, T0 + 2000, { turn: 1, message: { content: [{ type: "text", text: "它是插件的委托标记" }] } }),
    evt("user/message", 4, T0 + 3000, { content: [{ type: "text", text: "[dsh-mnemon:delegated review]" }] }),
  ];
  const { dir, file } = writeSessionAt(home, "demo", "sess-quoted01", framesOf(events));
  const source = createSessionSource({ dshHome: home });
  const stat = fs.statSync(file);
  const parsed = source.loadParsed({ id: "sess-quoted01", dir, file, title: null, sigKey: `${stat.size}:${stat.mtimeMs}` });

  assert.equal(parsed.delegatedTask, null);
  assert.equal(parsed.users.length, 2);
});

test("loadParsed: the marker matches any plugin namespace and operation name", (t) => {
  const home = tempDir(t);
  const cases = [
    ["[dsh-other-plugin:delegated compact]", true],
    ["[dsh-mnemon:delegated archive]", true],
    ["[not-delegated: something]", false],
    ["[dsh-mnemon:review]", false],
    ["plain text", false],
  ];
  const source = createSessionSource({ dshHome: home });
  for (const [index, [marker, expected]] of cases.entries()) {
    const id = `sess-marker${index}`;
    const { dir, file } = writeSessionAt(home, "demo", id, framesOf([
      evt("session", 1, T0, { id, createdAt: T0, cwd: "/projects/alpha" }),
      evt("user/message", 2, T0 + 1000, { content: [{ type: "text", text: `${marker}\nbody` }], source: { kind: "user" } }),
      evt("assistant/message", 3, T0 + 2000, { turn: 1, message: { content: [{ type: "text", text: "ok" }] } }),
    ]));
    const stat = fs.statSync(file);
    const parsed = source.loadParsed({ id, dir, file, title: null, sigKey: `${stat.size}:${stat.mtimeMs}` });
    assert.equal(Boolean(parsed.delegatedTask), expected, marker);
  }
});

test("loadParsed: an owner quoting the marker inline on the opening line stays a user request", (t) => {
  const home = tempDir(t);
  const events = [
    evt("session", 1, T0, { id: "sess-inline-quote", createdAt: T0, cwd: "/projects/alpha" }),
    evt("user/message", 2, T0 + 1000, {
      content: [{ type: "text", text: "[dsh-mnemon:delegated review] What does this marker mean?" }],
      source: { kind: "user" },
    }),
    evt("assistant/message", 3, T0 + 2000, { turn: 1, message: { content: [{ type: "text", text: "It marks a plugin maintenance run." }] } }),
  ];
  const { dir, file } = writeSessionAt(home, "demo", "sess-inline-quote", framesOf(events));
  const source = createSessionSource({ dshHome: home });
  const stat = fs.statSync(file);
  const parsed = source.loadParsed({ id: "sess-inline-quote", dir, file, title: null, sigKey: `${stat.size}:${stat.mtimeMs}` });

  assert.equal(parsed.delegatedTask, null);
  assert.equal(parsed.users.length, 1);
});

test("extractToolCallDetail extracts commands, targets, justifications and bounded previews safely", (t) => {
  assert.equal(extractToolCallDetail(null), null);
  assert.equal(extractToolCallDetail({ callId: "c0" }), null);

  const bash = extractToolCallDetail({
    callId: "call-bash",
    name: "bash",
    cwd: "/workspace/app",
    seq: 14,
    time: T0,
    args: JSON.stringify({
      command: "npm test && npm run validate",
      justification: "Run the full verification suite",
      sandbox_permissions: "workspace-write",
    }),
  });
  assert.equal(bash.callId, "call-bash");
  assert.equal(bash.name, "bash");
  assert.equal(bash.command, "npm test && npm run validate");
  assert.equal(bash.cwd, "/workspace/app");
  assert.equal(bash.justification, "Run the full verification suite");
  assert.equal(bash.sandboxPermissions, "workspace-write");
  assert.equal(bash.argsPreview, null);
  assert.equal(bash.seq, 14);

  const term = extractToolCallDetail({
    callId: "call-term",
    name: "terminal_send",
    args: JSON.stringify({ text: "git status\n" }),
  });
  assert.equal(term.command, "git status\n");

  const write = extractToolCallDetail({
    callId: "call-write",
    name: "write",
    args: JSON.stringify({ path: "src/index.mjs", content: "x".repeat(500) }),
  });
  assert.equal(write.command, null);
  assert.equal(write.path, "src/index.mjs");
  assert.ok(write.argsPreview.includes("src/index.mjs"));
  assert.ok(write.argsPreview.length <= 2000);
  assert.equal(write.approvalContextComplete, true);
  const long = extractToolCallDetail({ name: "bash", callId: "long", cwd: "/demo", args: { command: "x".repeat(4100) } });
  assert.equal(long.truncated, true);
  assert.equal(long.approvalContextComplete, false);
  const overridden = extractToolCallDetail({ name: "bash", callId: "cwd", cwd: "/demo/default",
    args: { command: "echo test", workdir: "/demo/selected", timeout: 20 } });
  assert.equal(overridden.cwd, "/demo/selected");
  assert.equal(overridden.approvalContextComplete, true);
  assert.deepEqual(JSON.parse(overridden.argsPreview), { timeout: 20 });

  const malformed = extractToolCallDetail({ callId: "call-bad", name: "custom_tool", args: "{unterminated" });
  assert.equal(malformed.command, null);
  assert.equal(malformed.argsPreview, "{unterminated");

  // Object-shaped args and workdir/working_directory fallbacks are normalized cleanly.
  const objectArgs = extractToolCallDetail({
    callId: "call-obj",
    name: "bash",
    args: { command: "pwd", workdir: "/workspace/sub", description: "Check current folder", sandbox_permissions: "require_escalated" },
  });
  assert.equal(objectArgs.command, "pwd");
  assert.equal(objectArgs.cwd, "/workspace/sub");
  assert.equal(objectArgs.description, "Check current folder");
  assert.equal(objectArgs.sandboxPermissions, "require_escalated");

  const workingDir = extractToolCallDetail({
    callId: "call-wd",
    name: "bash",
    args: { script: "echo hi", working_directory: "/workspace/alt" },
  });
  assert.equal(workingDir.cwd, "/workspace/alt");

  // findToolCall resolves a call from parsed session logs and falls back to session.cwd.
  const home = tempDir(t);
  const { dir, file } = writeSessionAt(home, "demo", "sess-tool-detail", framesOf([
    evt("session", 1, T0, { id: "sess-tool-detail", createdAt: T0, cwd: "/projects/alpha" }),
    evt("working-directory/change", 2, T0 + 500, { cwd: "/projects/alpha/sub" }),
    evt("tool/call", 3, T0 + 1000, {
      name: "bash",
      callId: "call-99",
      arguments: JSON.stringify({ command: "ls -la", justification: "Inspect folder" }),
    }),
  ]));
  const source = createSessionSource({ dshHome: home });
  const stat = fs.statSync(file);
  const parsed = source.loadParsed({ id: "sess-tool-detail", dir, file, title: null, sigKey: `${stat.size}:${stat.mtimeMs}` });
  const found = source.findToolCall(parsed, "call-99");
  assert.equal(found.command, "ls -la");
  assert.equal(found.cwd, "/projects/alpha/sub");
  // DSH rc.4 can execute Bash without the model-facing description.
  assert.equal(found.description, null);
  assert.equal(found.approvalContextComplete, true);
  assert.equal(source.readApiEvents(parsed).find(event => event.seq === 3).text, "bash(ls -la)");
  assert.equal(source.findToolCall(parsed, "missing-call"), null);
});

test("DSH rc.3+ CUA timeouts stay visible when the host completes the turn", t => {
  const home = tempDir(t), source = createSessionSource({ dshHome: home }), id = "approval-timeouts";
  const now = Date.now() - 1000;
  const rows = [
    { type: "session", id, cwd: home, version: 4, createdAt: now, isSeeded: false, delegationDepth: 0 },
    evt("turn/start", 0, now, { turn: 1 }),
    evt("user/message", 1, now + 1, { source: { kind: "user" }, content: "Open the editor and test keyboard input" }),
  ];
  const timeouts = ["APP_ACCESS_TIMED_OUT", "SYSTEM_INPUT_APPROVAL_TIMED_OUT"];
  for (const [i, code] of timeouts.entries()) {
    const seq = rows.length - 1, callId = "access-" + i;
    const args = i ? { method: "pressKey", params: { key: "Tab", useSystemInput: true } }
      : { method: "getApp", params: { selector: "Editor" } };
    rows.push(evt("tool/call", seq, now + seq, { name: "cua", callId, arguments: JSON.stringify(args) }));
    rows.push({ ...evt("tool/result", seq + 1, now + seq + 1, {
      message: { role: "tool", source: { kind: "tool", callId }, toolCallId: callId, isError: true,
        content: [{ type: "text", text: "Error: " + code }] },
      error: { name: "NativeError", code },
    }), surfaceOp: "append", sourceEventSeqs: [seq] });
  }
  rows.push(evt("turn/end", 6, now + 6, { turn: 1, reason: { kind: "completed" } }));
  writeSessionAt(home, "demo", id, framesOf(rows));
  const parsed = source.loadParsed(source.discover().sessions[0]);
  assert.equal(parsed.lastTurnEnd.kind, "completed");
  const errors = source.readApiEvents(parsed).filter(event => event.kind === "error");
  assert.deepEqual(errors.map(event => [event.toolName, event.text]), timeouts.map(code => ["cua", "Error: " + code]));
  const [task] = analyzeSessionRules(parsed).tasks;
  assert.equal(task.status, "in_progress");
  assert.equal(task.attention, "review");
  assert.equal(task.completionBasis, null);
});

test("v4 execution roots are inherited across forks but remote writes and fork closers never become local evidence", t => {
  const home = tempDir(t), source = createSessionSource({ dshHome: home }), id = "forked-root";
  const local = path.join(home, "checkout");
  fs.mkdirSync(path.join(local, ".git"), { recursive: true });
  fs.writeFileSync(path.join(local, ".git", "HEAD"), "ref: refs/heads/example\n");
  for (const name of ["remote.txt", "aliased.txt", "local.txt", "failed.txt"]) fs.writeFileSync(path.join(local, name), name);
  const now = Date.now() - 1000;
  const rows = [{ type: "session", id, version: 4, origin: "side", cwd: home, isSeeded: true, delegationDepth: 0 }];
  const append = (type, data) => rows.push(evt(type, rows.length - 1, now + rows.length, data));
  const write = (callId, args, isError = false) => {
    append("tool/call", { name: "write", callId, arguments: JSON.stringify(args) });
    append("tool/result", { message: { source: { kind: "tool", callId }, isError, content: [] } });
  };
  append("workspace-root/change", { cwd: home, host: { id: "build-worker", cwd: local } });
  append("turn/start", { turn: 1 });
  append("step/start", { turn: 1, step: 1 });
  append("tool/call", { name: "read", callId: "parent" });
  append("session/end-seed", { inherited: true });
  append("tool/result", { message: { id: "forked-tool-result-parent-5", isError: true, source: { kind: "tool", callId: "parent" },
    content: [{ type: "text", text: "Inherited call did not finish" }] } });
  append("step/end", { turn: 1, step: 1 });
  append("turn/end", { turn: 1, reason: { kind: "forked" } });
  append("turn/start", { turn: 2 });
  append("user/message", { content: "Prepare the reports" });
  write("remote", { path: "remote.txt" });
  append("deliverables/presented", { files: [{ path: path.join(local, "remote.txt") }] });
  append("workspace-root/change", { cwd: home, host: { id: "x".repeat(401), cwd: local } });
  append("tool/call", { name: "bash", callId: "invalid", arguments: '{"command":"pwd"}' });
  append("workspace-root/change", { cwd: local });
  write("aliased", { path: "aliased.txt", host: "named-host" });
  write("failed", { path: "failed.txt" }, true);
  write("success", { path: "local.txt" });
  writeSessionAt(home, "example", id, framesOf(rows));
  const parsed = source.loadParsed(source.discover().sessions[0]);
  const remote = source.findToolCall(parsed, "remote");
  assert.equal(remote.hostId, "build-worker");
  assert.equal(remote.cwd, local);
  assert.equal(remote.approvalContextComplete, true);
  assert.equal(source.findToolCall(parsed, "invalid").approvalContextComplete, false);
  assert.equal(source.findToolCall(parsed, "aliased").approvalContextComplete, false);
  assert.equal(source.findToolCall(parsed, "success").hostId, undefined);
  assert.equal(source.findToolCall(parsed, "success").cwd, local);
  assert.equal(parsed.lastTurnEnd, null);
  assert.equal(parsed.toolResults.some(row => row.toolCallId === "parent"), false);
  assert.deepEqual(parsed.errors.map(error => error.source), ["tool"]);
  assert.deepEqual(extractArtifacts(parsed).map(item => item.path), ["checkout/local.txt"]);
  assert.deepEqual(source.metaFromParsed(parsed).recentWrites.map(item => item.path), ["local.txt"]);
  assert.deepEqual(toolBrief(parsed).files, ["checkout/local.txt"]);
  assert.doesNotMatch(buildDigest(parsed), /remote\.txt|failed\.txt|aliased\.txt|forked/);
});

test("each finished tool call keeps its own result even when a later step reuses its id or prunes history", t => {
  const home = tempDir(t), source = createSessionSource({ dshHome: home }), id = "reused-id";
  const now = Date.now() - 1000, callId = "reused";
  fs.mkdirSync(path.join(home, ".git"));
  fs.writeFileSync(path.join(home, ".git", "HEAD"), "ref: refs/heads/example\n");
  const rows = [{ type: "session", id, cwd: home, version: 4, createdAt: now, isSeeded: false, delegationDepth: 0 }];
  function append(type, data, extra) {
    const seq = rows.length - 1;
    rows.push({ ...evt(type, seq, now + seq, data), ...extra });
    return seq;
  }
  append("turn/start", { turn: 1 });
  const call = (step, name, file, isError) => {
    fs.writeFileSync(path.join(home, file), file);
    const position = { turn: 1, step }, args = JSON.stringify({ path: file });
    append("step/start", position);
    append("assistant/message", { ...position, message: { content: [{ type: "tool-call", name, id: callId, arguments: args }] } });
    const seq = append("tool/call", { ...position, name, callId, arguments: args });
    const data = { ...position, message: { toolCallId: callId, source: { kind: "tool", callId }, isError, content: [] } };
    const result = append("tool/result", data, { surfaceOp: "append", sourceEventSeqs: [seq] });
    append("step/end", position);
    return { result, data };
  };
  call(1, "write", "first.txt", false);
  const failed = call(2, "edit", "failed.txt", true);
  call(3, "write", "last.txt", false);
  append("tool/result", failed.data,
    { surfaceOp: { op: "replace", startSeq: failed.result, endSeq: failed.result }, sourceEventSeqs: [failed.result] });
  writeSessionAt(home, "example", id, framesOf(rows));
  const parsed = source.loadParsed(source.discover().sessions[0]);
  assert.deepEqual(parsed.toolCalls.map(c => c.seq), [3, 8, 13]);
  assert.deepEqual(parsed.toolResults.map(r => r.callSeq), [3, 8, 13]);
  assert.equal(parsed.errors.length, 1);
  assert.equal(source.findToolCall(parsed, callId).path, "last.txt");
  assert.deepEqual(source.readApiEvents(parsed).filter(e => e.role === "tool").map(e => e.toolName), ["write", "edit", "write"]);
  assert.deepEqual(extractArtifacts(parsed).map(item => item.path), ["last.txt", "first.txt"]);
  assert.deepEqual(source.metaFromParsed(parsed).recentWrites.map(item => item.path), ["last.txt", "first.txt"]);
  assert.deepEqual(toolBrief(parsed).files, ["first.txt", "last.txt"]);
});

test("a native turn may start at seq zero and retain its own recent writes", t => {
  const home = tempDir(t), source = createSessionSource({ dshHome: home }), id = "first-turn";
  const now = Date.now() - 1000;
  fs.mkdirSync(path.join(home, ".git"));
  fs.writeFileSync(path.join(home, ".git", "HEAD"), "ref: refs/heads/example\n");
  fs.writeFileSync(path.join(home, "draft.txt"), "draft");
  writeSessionAt(home, "example", id, framesOf([
    { type: "session", id, cwd: home, version: 4, createdAt: now, isSeeded: false, delegationDepth: 0 },
    evt("turn/start", 0, now, { turn: 1 }),
    evt("step/start", 1, now + 1, { turn: 1, step: 1 }),
    evt("user/message", 2, now + 2, { content: "Build the first draft" }),
    evt("tool/call", 3, now + 3, { name: "write", callId: "draft", arguments: '{"path":"draft.txt"}' }),
    evt("tool/result", 4, now + 4, { message: { source: { kind: "tool", callId: "draft" }, isError: false } }),
  ]));
  const parsed = source.loadParsed(source.discover().sessions[0]);
  assert.equal(parsed.hasOpenTurn, true);
  assert.equal(parsed.isLive, true);
  assert.deepEqual(source.metaFromParsed(parsed).recentWrites.map(item => item.path), ["draft.txt"]);
});

test("session digest and deliverables follow directory changes and only files enter the artifact list", (t) => {
  const root = tempDir(t, "sk-session-cwd-");
  const cwd = path.join(root, "checkout");
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, "result.txt"), "Done");
  const parsed = { id:"example", session:{ cwd:root }, toolCalls:[
    { name:"write", seq:4, cwd, args:JSON.stringify({ path:"result.txt" }) }
  ], deliverables:[{ seq:5, cwd, files:[{ path:"." }] }] };
  assert.deepEqual(toolBrief(parsed, { workspacePath:root }).files, ["checkout/result.txt"]);
  assert.deepEqual(extractArtifacts(parsed, { workspacePath:root }).map((f) => f.path), ["checkout/result.txt"]);
});

test("workspace-scoped discovery includes nested children even before their parent or a cwd projection is seen", t => {
  const home = tempDir(t), registered = "/synthetic/registered", other = "/synthetic/explicit";
  const ids = ["00-grandchild", "01-child", "02-own", "03-known-cwd", "99-parent"];
  for (const id of ids) writeSessionAt(home, "scope", id, framesOf([evt("session", 1, T0, { id })]));
  writeWorkspaceRegistry(home, { workspaces: [
    { id: "ws-a", path: registered, sessionIds: ["99-parent"] },
    { id: "ws-b", path: other, sessionIds: ["02-own"] },
  ] });
  writeProjcache(home, "99-parent", projcacheRecord({ children: ["01-child", "02-own", "03-known-cwd"] }));
  writeProjcache(home, "01-child", projcacheRecord({ children: ["00-grandchild"] }));
  writeProjcache(home, "03-known-cwd", projcacheRecord({ cwd: other }));
  const result = createSessionSource({ dshHome: home }).discover();
  const ws = new Map(result.sessions.map(row => [row.id, row.workspaceId]));
  assert.deepEqual(ids.map(id => ws.get(id)), ["ws-a", "ws-a", "ws-b", "ws-b", "ws-a"]);
  assert.equal(result.workspaces.find(row => row.id === "ws-a").sessionCount, 1, "only the main session is counted");
});

test("synthetic workspace inheritance is traversal independent and does not guess across ambiguous or cyclic parents", t => {
  const home = tempDir(t), cwd = "/synthetic/unregistered";
  const graph = [
    ["00-leaf", {}], ["01-child", { children: ["00-leaf"] }], ["02-ambiguous", {}],
    ["03-cycle-a", { children: ["04-cycle-b"] }], ["04-cycle-b", { cwd, children: ["03-cycle-a"] }],
    ["98-other", { cwd: "/synthetic/other", children: ["02-ambiguous"] }],
    ["99-parent", { cwd, children: ["01-child", "02-ambiguous"] }],
  ];
  for (const [id, row] of graph) {
    writeSessionAt(home, "scope", id, framesOf([evt("session", 1, T0, { id })]));
    writeProjcache(home, id, projcacheRecord(row));
  }
  const result = createSessionSource({ dshHome: home }).discover();
  const byId = new Map(result.sessions.map(row => [row.id, row]));
  assert.ok(byId.get("99-parent").workspaceId);
  assert.equal(byId.get("01-child").workspaceId, byId.get("99-parent").workspaceId);
  assert.equal(byId.get("00-leaf").workspaceId, byId.get("99-parent").workspaceId);
  assert.equal(byId.get("02-ambiguous").workspaceId, null);
  assert.equal(byId.get("03-cycle-a").workspaceId, null);
  assert.equal(byId.get("04-cycle-b").workspaceId, byId.get("99-parent").workspaceId, "own cwd survives a cycle");
});

test("DSH v3 workspace environments: ordered roots, explicit owner, shared roots and v2 coexistence", t => {
  const home = tempDir(t);
  const root = name => path.join(home, name);
  const env = (...names) => ({ resources: names.map(name => ({ kind: "dir", path: root(name) })) });
  const entries = {
    first: { title: "Web", defaultEnvironmentId: "web", sessionIds: ["owned"] },
    other: { title: "Design", defaultEnvironmentId: "design", sessionIds: [] },
    old: { title: "V2", path: root("legacy"), sessionIds: ["older"] },
    missing: { defaultEnvironmentId: "missing", path: root("stale") },
    invalid: { defaultEnvironmentId: "broken" },
    inherited: { defaultEnvironmentId: "constructor" },
  };
  const tables = { workspaces: entries, environments: {
    web: env("homepage", "components", "shared"), design: env("art", "shared"),
    broken: { resources: [{ kind: "other", path: root("wrong") }, ...env("secondary").resources] },
  } };
  const file = path.join(home, "storages", "workspace.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const encode = () => JSON.stringify({ version: 3, tables, global: { initialized: true, workspaceIds: Object.keys(entries) } });
  fs.writeFileSync(file, encode());
  for (const [id, name] of Object.entries({ owned: "art", component: "components", ambiguous: "shared", older: "legacy" })) {
    writeSessionAt(home, "scope", id, framesOf([evt("session", 1, T0, { id })]));
    writeProjcache(home, id, projcacheRecord({ cwd: root(name) }));
  }
  const source = createSessionSource({ dshHome: home });
  const registry = source.readWorkspaceRegistry();
  assert.deepEqual(registry.workspaces.map(item => item.id), ["first", "other", "old"]);
  assert.equal(registry.workspaces[0].path, root("homepage"));
  const owners = () => new Map(source.discover().sessions.map(item => [item.id, item.workspaceId]));
  const before = owners();
  assert.equal(before.get("owned"), "first");
  assert.equal(before.get("component"), "first");
  assert.equal(before.get("older"), "old");
  assert.match(before.get("ambiguous"), /^ws_/);
  assert.equal(fs.readFileSync(file, "utf8"), encode(), "reading never migrates DSH storage");
  tables.environments.web = env("homepage");
  fs.writeFileSync(file, encode());
  assert.match(owners().get("component"), /^ws_/, "removing a root invalidates cached fallback ownership");
});

test("a raw zstd block may contain the frame magic without losing the bytes after it", () => {
  const payload = Buffer.concat([Buffer.from("first"), ZSTD_MAGIC, Buffer.from("last")]);
  const rawBlock = Buffer.concat([ZSTD_MAGIC, Buffer.from([32, payload.length, payload.length*8 + 1, 0, 0]), payload]);
  const data = Buffer.concat([rawBlock, zlib.zstdCompressSync(Buffer.from("tail"))]);
  assert.equal(decompressSessionBuffer(data), payload.toString() + "tail");
});

test("explicit workspace owners must resolve uniquely before cwd or parent fallback", t => {
  const home = tempDir(t), file = path.join(home, "storages", "workspace.json");
  const cwd = path.join(home, "visible");
  writeSessionAt(home, "scope", "owned", framesOf([evt("session", 1, T0, { id: "owned" })]));
  writeProjcache(home, "owned", projcacheRecord({ cwd }));
  const source = createSessionSource({ dshHome: home });
  const a = { defaultEnvironmentId: "env", sessionIds: ["owned", "owned"] };
  const b = { path: cwd, sessionIds: [] };
  const env = { resources: [{ kind: "dir", path: path.join(home, "private") }] };
  const write = (order, environments) => fs.writeFileSync(file, JSON.stringify({
    version: 3, global: { workspaceIds: order }, tables: { workspaces: { a, b }, environments },
  }));
  const blocked = () => {
    const registry = source.readWorkspaceRegistry();
    assert.equal(registry.sessionWorkspace.has("owned"), false);
    assert.ok(registry.diagnostics.some(row => row.kind === "workspace-registry" && !row.missing));
    const result = source.discover();
    assert.equal(result.complete, false);
    assert.deepEqual(result.sessions, []);
  };
  for (const environments of [{}, { env: { resources: [] } }, { env: { resources: [{ kind: "dir", path: "relative" }] } }]) {
    write(["a", "b"], environments);
    blocked();
  }
  b.sessionIds = ["owned"];
  for (const order of [["a", "b"], ["b", "a"]]) {
    write(order, { env });
    blocked();
  }
  b.sessionIds = [];
  write(["b", "a"], { env });
  const registry = source.readWorkspaceRegistry();
  assert.deepEqual(registry.diagnostics, []);
  assert.deepEqual(registry.sessionWorkspace.get("owned").sessionIds, ["owned"]);
  assert.equal(source.discover().sessions[0].workspaceId, "a");
});
