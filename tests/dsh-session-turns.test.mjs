import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Script } from "node:vm";
import { zstdCompressSync } from "node:zlib";
import { createSessionReadLane } from "../server/session-reads.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";

const bridge = new Script(readFileSync(new URL("../client/host-bridge.js", import.meta.url), "utf8") +
  "\n;dshConversations()");
const id = "sample";
const user = text => ["user/message", { content: [{ type: "text", text }] }];
const start = ["turn/start", {}];
const answer = text => ["assistant/message", { message: { content: [{ type: "text", text }] } }];
const end = (kind = "completed") => ["turn/end", { reason: { kind, error: "Private diagnostic" } }];
const file = path => ["deliverables/presented", { files: [{ path }] }];
const first = [user("Private request"), start, answer("First reply"),
  ["todo/write", { todos: [{ status: "pending", content: "First checklist" }] }],
  file("first.png"), end()];

// Use the real worker, compressed DSH log and browser adapter. The host
// transport is stubbed so the test needs no running desktop or network.
async function read(t, entries, { now = 1_700_000_000_000, limit = 180, tail = "" } = {}) {
  const home = mkdtempSync(join(tmpdir(), "sk-dsh-turn-"));
  const lane = createSessionReadLane(home);
  t.after(() => { lane.stop(); rmSync(home, { recursive: true, force: true }); });
  const dir = join(home, "sessions", "ws", id);
  const path = join(dir, SESSION_FILE_NAME);
  mkdirSync(dir, { recursive: true });
  const rows = [["session", { id, cwd: home, createdAt: now }], ...entries];
  const log = rows.map(([type, data], i) => JSON.stringify({ type, data, time: now + i, seq: i + 1 })).join("\n");
  writeFileSync(path, zstdCompressSync(Buffer.from(log + "\n" + tail)));
  const signal = new AbortController().signal;
  const meta = { id, title: "Synthetic", file: path, dir, cwd: home };
  const apiRequest = async (url, options) => {
    assert.equal(url, "/session/sample?limit=180");
    assert.equal(options.signal, signal);
    return lane.read({ kind: "page", meta, after: null, limit }, signal);
  };
  return bridge.runInNewContext({ apiRequest }).read(id, signal);
}

test("DSH isolates amended turns and preserves only the preceding closed reply as a comparison", async t => {
  const item = await read(t, [...first, user("New private task"), start, answer("Stale within turn"),
    file("superseded.png"), user("Please change the output"), answer("Second reply"),
    ["tool/call", { name: "read", callId: "sample", arguments: { path: "private.txt" } }],
    file("new.png"), file("new.pdf"), end()]);
  assert.equal(item.status, "completed");
  assert.equal(item.text, "Second reply\nnew.png\nnew.pdf");
  assert.equal(item.previous.status, "completed");
  assert.equal(item.previous.text, "First reply\n[ ] First checklist\nfirst.png");
  assert.ok(item.previous.updatedAt < item.updatedAt);
  assert.doesNotMatch(JSON.stringify(item), /private|superseded|stale|change the output/i);
});

test("DSH hides the previous delivery while a new request is queued or a writer is still active", async t => {
  const queued = await read(t, [...first, user("Please revisit the result")]);
  assert.equal(queued.status, "pending");
  assert.equal(queued.text, "");
  assert.match(queued.previous.text, /first.png/);
  const live = await read(t, [...first, user("New task"), start, answer("Work in progress")], { now: Date.now() - 2000 });
  assert.equal(live.status, "running");
  assert.equal(live.text, "");
  assert.match(live.previous.text, /First reply/);
});

test("DSH does not promote an expired open turn, an empty end, or a pre-amendment reply", async t => {
  for (const tail of [[answer("Partial")], [end()], [answer("Too early"), user("Revise it"), end()]]) {
    const item = await read(t, [...first, user("New task"), start, ...tail]);
    assert.equal(item.status, "pending");
    assert.equal(item.text, "");
    assert.match(item.previous.text, /First reply/);
  }
});

test("DSH retains terminal failures but never copies diagnostics or invents missing comparison data", async t => {
  const failed = await read(t, [...first, user("New task"), start, end("blocked")]);
  assert.equal(failed.status, "error");
  assert.equal(failed.text, "");
  assert.doesNotMatch(JSON.stringify(failed), /diagnostic/);
  const short = await read(t, [...first, user("New task"), start, answer("Interrupted reply"), end("aborted")], { limit: 2 });
  assert.equal(short.status, "aborted");
  assert.equal(short.text, "Interrupted reply");
  assert.equal(short.previous, undefined);
});

test("DSH excludes delegated history and refuses a timeline with invalid JSON rows", async t => {
  const machine = [user("[dsh-synthetic:delegated review]\nPrivate job"), start, answer("Maintenance"), end()];
  await assert.rejects(read(t, machine), { code: "SESSION_NOT_FOUND" });
  const own = await read(t, [...machine, user("Make a poster"), start, answer("Poster"), end()]);
  assert.equal(own.text, "Poster");
  assert.equal(own.previous, undefined);
  await assert.rejects(read(t, first, { tail: "malformed row\n" }), { code: "SESSION_NOT_FOUND" });
});

test("DSH mixed versions accept only a single unambiguous reply and reject delegated sessions", async () => {
  const session = { id, status: "completed", turns: 1 };
  const events = [{ kind: "assistant", text: "Old client reply" }, { kind: "deliverable", text: "unbounded.png" }];
  const source = bridge.runInNewContext({ apiRequest: async () => ({ session, events }) });
  assert.equal((await source.read(id)).text, "Old client reply");
  events.push({ kind: "user", text: "Later request" });
  assert.equal((await source.read(id)).status, "pending");
  session.turns++;
  events.push({ kind: "assistant", text: "No confirmed boundary" });
  assert.equal((await source.read(id)).text, "");
  session.delegationDepth = 1;
  await assert.rejects(source.read(id), { code: "SESSION_NOT_FOUND" });
});

test("explicit metadata search queries the local index without reading transcripts or showing delegated or ignored entries", async () => {
  const calls = [];
  const adapter = bridge.runInNewContext({ apiRequest: async path => {
    calls.push(path);
    return { sessions: [{ id: "selected", workspaceTitle: "Reports" },
      { id: "ignored", ignored: true }, { id: "child", parentId: "selected" }] };
  } });
  const matches = await adapter.searchMetadata("早期/报告?");
  assert.deepEqual(calls, ["/sessions?q=" + encodeURIComponent("早期/报告?")]);
  assert.deepEqual(Array.from(matches, item => item.id), ["selected"]);
  assert.equal(matches[0].workspaceTitle, "Reports");
});
