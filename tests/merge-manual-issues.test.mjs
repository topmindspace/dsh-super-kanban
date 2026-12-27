import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";

import { createKanbanService } from "../server/service.mjs";
import { mergeTaskIssues } from "../server/task-merge.mjs";
import { createEmptyState, createStore, ISSUE_LIMIT } from "../server/store.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const target = "card-0", source = "card-1";

function fixture(t, prepare) {
  const f = cardFixture({ createStore, createEmptyState, createKanbanService }, 2, prepare);
  t.after(f.dispose);
  return f;
}

async function ok(f, op, payload) {
  const { status, data } = await f.command(op, payload);
  assert.equal(status, 200, data.message);
  return data.data;
}

const merge = f => ok(f, "task.merge", { id: target, sourceId: source });
const byId = (state, id) => state.tasks.find(card => card.id === id);

test("resolving ambiguous legacy entries must not remove all items with a shared key", async t => {
  const f = fixture(t, ({ tasks: [card] }) => {
    card.issues = [{ text: "Review alerts" }, { text: "Review   alerts" }];
  });
  const r = await f.command("task.issue", { id: target, text: "Review alerts", resolve: true });
  assert.equal(r.status, 409);
  assert.equal(byId(f.disk(), target).issues.length, 2);
});

test("rephrased punctuation cannot reopen resolved issues or duplicate an owner's issue", () => {
  const owner = { text: "Check résumé", source: "manual" };
  const closed = ["Missing attachments", "文件类型不符。"];
  const candidates = ["missing   attachments!", "文件类型不符", "check re\u0301sume\u0301.", "Missing permissions", "Missing permissions."];
  const updated = mergeTaskIssues([owner], candidates.map(text => ({ text })), closed);
  assert.deepEqual(updated, { issues: [owner, { text: "Missing permissions" }], resolvedIssues: closed });
});

test("merge reserves room for source manual issues, even against a full target, and undo restores both originals", async t => {
  const f = fixture(t, ({ tasks: [a, b] }) => {
    a.issues = [
      { id: "inferred-dupe", text: "Review   alerts", seq: 15, sessionId: "session-0" },
      ...Array.from({ length: ISSUE_LIMIT - 1 }, (_, i) => ({ id: "ai-" + i, text: "Diagnosis " + i })),
    ];
    b.issues = [
      { id: "owner-dupe", text: "Review alerts", source: "manual", severity: "high" },
      { id: "owner-new", text: "Missing owner follow-up", source: "manual" },
    ];
    a.resolvedIssues = ["Missing owner follow-up"];
  });
  const before = f.disk();
  const merged = await merge(f);
  assert.deepEqual(merged.issues.map(item => item.id), ["owner-dupe", "owner-new", "ai-0", "ai-1", "ai-2"]);
  assert.deepEqual(merged.issues[0], byId(before, source).issues[0], "keep the owner's record, not the inferred citation");
  assert.deepEqual(merged.resolvedIssues, []);
  assert.equal(f.disk().tasks.length, 1);
  f.restart();
  await ok(f, "task.restore", { id: source });
  const after = f.disk();
  assert.equal(after.tasks.length, 2);
  assert.equal(after.recovery.length, 0);
  for (const id of [target, source]) {
    assert.deepEqual(byId(after, id).issues, byId(before, id).issues);
    assert.deepEqual(byId(after, id).resolvedIssues, byId(before, id).resolvedIssues);
  }
});

test("too many distinct manual issues: reject atomically, then succeed once one is resolved", async t => {
  const f = fixture(t);
  for (let i = 0; i < ISSUE_LIMIT; i++) await ok(f, "task.issue", { id: target, text: "Owner item " + i });
  await ok(f, "task.issue", { id: source, text: "Owner   item 1" });
  await ok(f, "task.issue", { id: source, text: "Another manual issue" });
  const diskBefore = fs.readFileSync(f.stateFile);
  const boardBefore = (await f.board()).data;
  const refused = await f.command("task.merge", { id: target, sourceId: source });
  assert.equal(refused.status, 400);
  assert.match(refused.data.message, new RegExp(String(ISSUE_LIMIT)));
  assert.match(refused.data.message, /解决|resolve/i);
  assert.deepEqual(fs.readFileSync(f.stateFile), diskBefore, "no write, recovery entry or revision change");
  const boardAfter = (await f.board()).data;
  assert.deepEqual(boardAfter.tasks, boardBefore.tasks, "no in-memory mutation either");
  await ok(f, "task.issue", { id: target, text: "Owner item 0", resolve: true });
  const result = await merge(f);
  assert.deepEqual(result.issues.map(issue => issue.text), [
    ...Array.from({ length: ISSUE_LIMIT - 1 }, (_, i) => "Owner item " + (i + 1)), "Another manual issue",
  ], "whitespace variants of the same manual issue only consume one slot; target wins the tie");
  assert.ok(result.issues.every(issue => issue.source === "manual"));
  assert.deepEqual(result.resolvedIssues, ["Owner item 0"]);
});

// Synthetic DSH log; re-judgement exercises the real suggestion pipeline offline.
function writeFeedbackSession(home) {
  const dir = path.join(home, "sessions", "synthetic", "session-0");
  fs.mkdirSync(dir, { recursive: true });
  const time = Date.now() - 60_000;
  const messages = ["复核这项工作", "复核 A 报错", "复核 B 失败", "复核 C 不对"];
  const events = [
    { type: "session", seq: 1, time, data: { id: "session-0", createdAt: time, cwd: home } },
    ...messages.map((text, i) => ({
      type: "user/message", seq: i + 2, time: time + i + 1, data: { content: [{ type: "text", text }] },
    })),
  ];
  const jsonl = events.map(event => JSON.stringify(event)).join("\n") + "\n";
  fs.writeFileSync(path.join(dir, SESSION_FILE_NAME), zstdCompressSync(Buffer.from(jsonl)));
}

test("reanalysis keeps the cross-card manual reopening, dedupes its AI equivalent, and honors unrelated resolutions", async t => {
  const f = fixture(t);
  writeFeedbackSession(f.home);
  const analyze = async () => {
    const result = await ok(f, "task.analyze", { id: target });
    assert.equal(result.engine, "rules");
    return result.task;
  };
  const initial = await analyze();
  const { text: wasReopened } = initial.issues.find(issue => issue.text.includes("复核 A"));
  const { text: staysClosed } = initial.issues.find(issue => issue.text.includes("复核 B"));
  const { text: staysOpen } = initial.issues.find(issue => issue.text.includes("复核 C"));
  const manualText = wasReopened.replace("复核 A", "复核   A");
  await ok(f, "task.issue", { id: target, text: wasReopened, resolve: true });
  await ok(f, "task.issue", { id: target, text: staysClosed, resolve: true });
  await ok(f, "task.issue", { id: source, text: manualText });
  const merged = await merge(f);
  assert.deepEqual(merged.resolvedIssues, [staysClosed]);
  f.restart();
  const judged = await analyze();
  assert.deepEqual(judged.issues.map(issue => issue.text), [manualText, staysOpen]);
  assert.equal(judged.issues[0].source, "manual");
  assert.equal(judged.issues[0].seq, null);
  assert.deepEqual(judged.resolvedIssues, [staysClosed]);

  await ok(f, "task.issue", { id: target, text: wasReopened, resolve: true });
  assert.deepEqual((await analyze()).issues.map(issue => issue.text), [staysOpen]);
});
