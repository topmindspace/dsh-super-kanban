import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { previewLocalIndex } from "../server/local-sources.mjs";
import { createKanbanService } from "../server/service.mjs";
import { createTranscriptReview } from "../server/transcript-review.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture, request as serviceRequest } from "./helpers/card-write-fixture.mjs";
import { createMiniMaxIndex } from "./helpers/minimax-index.mjs";

const request = "Prepare launch notes in English.";
const reply = [
  "标题：核对发布说明", "目标：明确交付内容", "进度：65%", "已完成初稿。",
  "下一步：请同事核对", "验收条件：通过人工复核", "交付物：reports/launch.md",
  "~~~", "excluded-private-value", "~~~",
].join("\n");
const fields = {
  title: "Reviewed title", goal: "Edited goal", criteria: "Reviewed criteria",
  summary: "Reviewed notes", steps: ["Review the draft"], files: ["reports/launch.md"],
  status: "in_progress", progress: 65,
};
const update = {
  summary: "Awaiting response", steps: ["Review the draft", "Ask for feedback"],
  status: "blocked", progress: 70, files: ["reports/launch.md"],
};
const followUp = {
  request: "Recheck the revised notes.",
  reply: ["目标：复核修订稿", "进度：70%", "摘要：修订稿已完成。", "下一步：核对英文措辞",
    "交付物：reports/revised.md", "password: excluded-test-string"].join("\n"),
};
const revisedFiles = ["reports/revised.md"];

// The real worker inherits only this fixture's source root. No persistent
// profile, model, linked directory, or previously saved credential is needed.
function fixture(t, options = {}) {
  const projectId = "p_" + randomUUID();
  const board = cardFixture({ createStore, createEmptyState,
    createKanbanService: config => createKanbanService({ ...config, ...options }),
  }, 0, state => { state.projects = [{ id: projectId, name: "Isolated" }]; });
  const prior = process.env.MINIMAX_DATA_DIR;
  process.env.MINIMAX_DATA_DIR = path.join(board.home, ".minimax");
  let index;
  t.after(() => {
    if (prior === undefined) delete process.env.MINIMAX_DATA_DIR;
    else process.env.MINIMAX_DATA_DIR = prior;
    try { index?.close(); } finally { board.dispose(); }
  });
  index = createMiniMaxIndex(board.home);
  const directory = path.join(board.home, "Synthetic project");
  const nativeId = index.add(directory, { id: "native-" + randomUUID(), title: "Index title", at: Date.now() - 500 });
  index.addTurn(nativeId, { request, reply });
  const key = { directory, tool: "minimax", scope: "project:" + projectId };
  const run = async (op, payload) => {
    const result = await board.command(op, payload);
    assert.equal(result.status, 200, op + " " + (result.data.message || ""));
    return result.data.data;
  };
  const source = async () => {
    const { token, rows } = await run("source.preview", key);
    assert.ok(rows.some(r => r.nativeId === nativeId));
    assert.ok(!JSON.stringify(rows).includes(request));
    return { token, nativeId };
  };
  const preview = async (manual = false) => run("transcript.preview", { ...await source(), manual });
  const history = async () => run("transcript.preview", { ...await source(), manual: false, history: true });
  const apply = (ticket, input = fields) => run("transcript.apply", { ticket, fields: input });
  const rejected = async (op, payload, code = 409) => {
    const result = await board.command(op, payload);
    assert.equal(result.status, code, op + " " + (result.data.message || ""));
    const data = JSON.stringify(result.data);
    for (const text of [directory, request, "excluded-private-value"]) assert.ok(!data.includes(text));
  };
  return { ...board, ...index, run, key, nativeId, projectId, source, preview, history, apply, rejected };
}

test("advice cannot be replayed on a different selection or a changed reply with the same title and timestamp", async t => {
  const b = fixture(t);
  const choose = async () => (await b.run("intake.discover", { tools: ["minimax"] })).rows[0].token;
  const original = { token: await choose(), intake: true, manual: false };
  const { ticket } = await b.run("transcript.preview", original);
  const review = { ...original, adviceTicket: ticket };
  await b.rejected("transcript.preview", { ...review, token: await choose() });
  await b.rejected("transcript.preview", { ...review, manual: true });
  await b.run("transcript.preview", review);
  const record = b.db.prepare("SELECT data_json FROM local_runtime_message_rows WHERE role='assistant'").get();
  const data = { ...JSON.parse(record.data_json), msg_content: "Replaced response" };
  b.db.prepare("UPDATE local_runtime_message_rows SET data_json=? WHERE role='assistant'").run(JSON.stringify(data));
  await b.rejected("transcript.preview", review);
  await b.rejected("transcript.apply", { ticket, fields });
});

test("an intake advice ticket pins earlier turns through reopening and saving a continuation", async t => {
  const b = fixture(t);
  b.addTurn(b.nativeId, { request: "继续", reply: "本轮已复核" });
  const { token } = (await b.run("intake.discover", { tools: ["minimax"] })).rows[0];
  const key = { intake: true, token, manual: false };
  const result = await b.run("transcript.preview", { ...key, history: true, allowLatest: true });
  assert.equal(result.insight.timeline.length, 2);
  assert.equal(result.insight.request, "继续");
  const review = { ...key, adviceTicket: result.ticket };
  await b.rejected("transcript.preview", { ...review, history: false });
  const reopened = await b.run("transcript.preview", review);
  assert.equal(reopened.insight.timeline[0].request, request);
  b.db.prepare("UPDATE local_runtime_message_rows SET data_json=json_set(data_json,'$.msg_content',?) WHERE id=1")
    .run("Different earlier goal");
  await b.rejected("transcript.preview", review);
  await b.rejected("transcript.apply", { ticket: reopened.ticket, fields: { ...fields, files: [] } });
  assert.equal(b.disk().tasks.length, 0);
});

test("automatic suggestions pin all history until explicitly discarded or reanalyzed", async () => {
  const signal = new AbortController().signal;
  const request = { token: "candidate", intake: true, manual: false };
  const versions = [], saved = [];
  let revision = "original";
  const review = createTranscriptReview({
    select: () => ({ intake: true, row: { tool: "minimax" }, owner: () => undefined, adviceVersion: "original" }),
    getState: () => ({ projects: [], tasks: [] }),
    read: ({ turnRequest }) => {
      versions.push(!!turnRequest.history);
      return { revision, insight: { artifacts: [] } };
    },
    commit: (...args) => { saved.push(args); return {}; },
  });
  const open = extras => review.commands["transcript.preview"]({ ...request, ...extras }, signal);
  const { ticket } = await open();
  revision = "changed";
  await assert.rejects(open(), { code: "busy" });
  await assert.rejects(review.commands["transcript.apply"]({ ticket, fields: { ...fields, files: [] } }, signal), { code: "busy" });
  assert.equal(saved.length, 0);
  await open({ history: true, allowLatest: true });
  await open({ ignoreAdvice: true, history: true });
  await open({ ignoreAdvice: true });
  assert.deepEqual(versions, [true, true, true, true, true, false]);
});

test("only a requested intake fallback can use a verified latest exchange, never after a stale or denied history read", async t => {
  let issue = "incomplete";
  const reads = [];
  const b = fixture(t, { transcriptRead(input, options) {
    reads.push(!!input.turnRequest.history);
    if (input.turnRequest.history) throw new Error(issue);
    return previewLocalIndex(input, options);
  } });
  const choose = async () => (await b.run("intake.discover", { tools: ["minimax"] })).rows[0];
  const initial = { token: (await choose()).token, intake: true, manual: false };
  await b.rejected("transcript.preview", { ...initial, allowLatest: true }, 400);
  await b.rejected("transcript.preview", { ...await b.source(), manual: false, history: true, allowLatest: true }, 400);
  // Opening the source just bound this previously unassigned directory.
  // The original selection cannot read even a fallback in the new scope.
  await b.rejected("transcript.preview", { ...initial, history: true, allowLatest: true });
  const fresh = await choose();
  assert.equal(fresh.projectId, b.projectId);
  const key = { ...initial, token: fresh.token };
  assert.deepEqual(reads, []);
  const input = { ...key, history: true, allowLatest: true };
  const data = await b.run("transcript.preview", input);
  assert.equal(data.latestOnly, true);
  assert.equal(data.insight.request, request);
  await b.run("transcript.preview", { ...key, adviceTicket: data.ticket });
  assert.deepEqual(reads, [true, false, false]);
  for (const error of ["changed", "permission", "locked", "filtered"]) {
    issue = error;
    reads.length = 0;
    await b.rejected("transcript.preview", input, ["permission", "filtered"].includes(error) ? 400 : 409);
    assert.deepEqual(reads, [true]);
  }
});

test("DSH previews a single completed MiniMax turn then saves only approved card fields and a local source", async t => {
  const b = fixture(t);
  const { ticket, owner, insight } = await b.preview();
  assert.equal(owner, undefined);
  assert.equal(insight.request, request);
  assert.doesNotMatch(insight.reply, /excluded-private-value/);
  assert.equal(insight.title, "核对发布说明");
  assert.equal(insight.goal, "明确交付内容");
  assert.equal(insight.criteria, "通过人工复核");
  assert.equal(insight.progress, 65);
  assert.equal(insight.status, "in_progress");
  assert.deepEqual(insight.nextSteps, ["请同事核对"]);
  assert.deepEqual(insight.artifacts.map(item => item.ref), fields.files);
  assert.equal(b.disk().tasks.length, 0);
  const receipt = await b.apply(ticket);
  await b.rejected("transcript.apply", { ticket, fields });
  const saved = b.disk();
  for (const text of [ticket, request, "已完成初稿", "excluded-private-value"]) assert.ok(!JSON.stringify(saved).includes(text));
  assert.equal(saved.tasks.length, 1);
  const task = saved.tasks[0];
  assert.deepEqual(receipt, { id: task.id, title: fields.title, createdAt: task.createdAt });
  assert.equal(task.projectId, b.projectId);
  assert.equal(task.title, fields.title);
  assert.equal(task.notes, fields.summary);
  assert.equal(task.goal.text, fields.goal);
  assert.equal(task.acceptanceCriteria, fields.criteria);
  assert.equal(task.status, fields.status);
  assert.equal(task.progress, fields.progress);
  assert.deepEqual(task.nextSteps, fields.steps);
  assert.deepEqual(task.reportedFiles, fields.files);
  assert.equal(task.externalRefs.length, 1);
  assert.equal(task.externalRefs[0].nativeId, b.nativeId);
  assert.equal(task.externalRefs[0].tool, "minimax");
  assert.ok(!task.sessions?.length && !task.primarySessionId && !task.acceptedAt);
});

test("a reviewed update preserves manual fields and deduplicates notes, references and next steps", async t => {
  const b = fixture(t);
  const { id } = await b.apply((await b.preview()).ticket);
  b.addTurn(b.nativeId, { request: "Next", reply: "进度：70%\n遇到阻塞，等待同事确认。\n交付物：reports/launch.md", at: Date.now() });
  for (let attempt = 0; attempt < 2; attempt++) {
    const review = await b.preview();
    assert.equal(review.owner.id, id);
    assert.equal(review.insight.progress, 70);
    await b.rejected("transcript.apply", { ticket: review.ticket, fields }, 400);
    assert.equal((await b.apply(review.ticket, update)).id, id);
  }
  const saved = b.disk().tasks;
  assert.equal(saved.length, 1);
  const task = saved[0];
  assert.equal(task.title, fields.title);
  assert.equal(task.goal.text, fields.goal);
  assert.equal(task.acceptanceCriteria, fields.criteria);
  assert.equal(task.notes, fields.summary + "\n\n" + update.summary);
  assert.deepEqual(task.reportedFiles, fields.files);
  assert.deepEqual(task.nextSteps, update.steps);
  assert.equal(task.status, update.status);
  assert.equal(task.progress, update.progress);
  assert.equal(task.externalRefs.length, 1);
});

test("DSH reviews chronological MiniMax history, suggests the latest work and persists no timeline", async t => {
  const b = fixture(t);
  b.addTurn(b.nativeId, followUp);
  const latest = await b.preview();
  assert.equal(latest.insight.timeline, undefined);
  assert.equal(latest.insight.request, followUp.request);
  const { insight, ticket } = await b.history();
  assert.deepEqual(insight.timeline.map(item => item.request), [request, followUp.request]);
  assert.deepEqual(insight.timeline.map(item => item.progress), [65, 70]);
  assert.deepEqual(insight.timeline.map(item => item.goal), ["明确交付内容", "复核修订稿"]);
  assert.deepEqual(insight.timeline.map(item => item.changed), [false, true]);
  assert.equal(insight.start, 2);
  assert.match(insight.timeline[0].reply, /已完成初稿/);
  assert.doesNotMatch(JSON.stringify(insight), /excluded-private-value|excluded-test-string/);
  assert.equal(insight.progress, 70);
  assert.equal(insight.goal, "复核修订稿");
  assert.deepEqual(insight.nextSteps, ["核对英文措辞"]);
  assert.deepEqual(insight.earlierSteps, []);
  assert.deepEqual(insight.artifacts.map(item => item.ref), revisedFiles);
  await b.rejected("transcript.apply", { ticket: latest.ticket, fields }, 400);
  await b.rejected("transcript.apply", { ticket, fields }, 400);
  await b.rejected("transcript.apply", { ticket, fields, history: false }, 400);
  await b.rejected("transcript.apply", { ticket, fields: { ...fields, timeline: insight.timeline } }, 400);
  const approved = { ...fields, files: revisedFiles, progress: 70 };
  const receipt = await b.apply(ticket, approved);
  await b.rejected("transcript.apply", { ticket: latest.ticket, fields: approved });
  const owner = await b.preview();
  assert.equal(owner.owner.id, receipt.id);
  assert.equal((await b.apply(owner.ticket, { ...update, files: revisedFiles })).id, receipt.id);
  const saved = b.disk();
  assert.equal(saved.tasks.length, 1);
  assert.equal(saved.tasks[0].externalRefs.length, 1);
  assert.deepEqual(saved.tasks[0].reportedFiles, revisedFiles);
  for (const text of [request, followUp.request, "已完成初稿", "修订稿已完成", "excluded-test-string"]) {
    assert.ok(!JSON.stringify(saved).includes(text));
  }
});

test("history marks clipped evidence, clears resolved steps and rejects a withdrawn file", async t => {
  const b = fixture(t);
  b.addTurn(b.nativeId, {
    request: "Check the revision. ".repeat(32),
    reply: ["已完成：请同事核对", "已撤回：reports/launch.md", "交付物：reports/revised.md",
      "本次复核尚未确认最终比例。".repeat(80), "下一步：请负责人确认"].join("\n"),
  });
  const { ticket, insight } = await b.history();
  assert.equal(insight.start, 1);
  assert.equal(insight.goal, "明确交付内容");
  assert.equal(insight.progress, null);
  assert.deepEqual(insight.earlierSteps, []);
  assert.deepEqual(insight.resolvedSteps, ["请同事核对"]);
  assert.deepEqual(insight.nextSteps, ["请负责人确认"]);
  assert.deepEqual(insight.artifacts.map(item => item.ref), revisedFiles);
  const latest = insight.timeline[1];
  assert.equal(latest.clipped, true);
  assert.ok(latest.request.length <= 300 && latest.reply.length <= 700);
  assert.deepEqual(latest.withdrawn, fields.files);
  assert.deepEqual(latest.finished, ["请同事核对"]);
  await b.rejected("transcript.apply", { ticket, fields }, 400);
  await b.apply(ticket, { ...fields, files: revisedFiles, steps: insight.nextSteps, progress: insight.progress });
  const [saved] = b.disk().tasks;
  assert.deepEqual(saved.reportedFiles, revisedFiles);
  assert.deepEqual(saved.nextSteps, insight.nextSteps);
  assert.equal(saved.progress, null);
});

test("history validation covers earlier requests and even filtered edits at an unchanged MiniMax timestamp", async t => {
  const b = fixture(t);
  b.addTurn(b.nativeId, followUp);
  const stamp = () => b.db.prepare("SELECT updated_at_ms FROM local_runtime_sessions").get().updated_at_ms;
  const at = stamp();
  const latest = await b.preview();
  const approved = { ...fields, files: revisedFiles };
  for (const [id, text] of [[1, "Updated first question"], [2, reply.replace("excluded-private-value", "different-private-value")]]) {
    const review = await b.history();
    b.db.prepare("UPDATE local_runtime_message_rows SET data_json=json_set(data_json,'$.msg_content',?) WHERE id=?")
      .run(text, id);
    assert.equal(stamp(), at);
    await b.rejected("transcript.apply", { ticket: review.ticket, fields: approved });
    assert.equal(b.disk().tasks.length, 0);
  }
  const created = await b.apply(latest.ticket, approved);
  const review = await b.history();
  assert.equal(review.owner.id, created.id);
  await b.apply(review.ticket, { ...update, files: revisedFiles });
  assert.equal(b.disk().tasks.length, 1);
  assert.equal(b.disk().tasks[0].id, created.id);
});

test("a history flag cannot override manual input, selection or authorization", async t => {
  let reads = 0;
  const b = fixture(t, { transcriptRead(input, options) {
    reads++;
    return previewLocalIndex(input, options);
  } });
  b.addTurn(b.nativeId, followUp);
  const payload = { ...await b.source(), manual: false, history: true };
  for (const extra of [{ manual: true }, { history: 1 }, { history: "true" }, { history: {} },
    { path: b.file }, { directory: b.home }, { timeline: [] }]) {
    await b.rejected("transcript.preview", { ...payload, ...extra }, 400);
  }
  await b.rejected("transcript.preview", { ...payload, nativeId: "absent" });
  assert.equal(reads, 0);
  const { ticket } = await b.run("transcript.preview", payload);
  await b.run("source.pause", { ...b.key, paused: true });
  await b.rejected("transcript.apply", { ticket, fields: { ...fields, files: revisedFiles } });
  assert.equal(reads, 1);
  assert.equal(b.disk().tasks.length, 0);
});

test("an incomplete or oversized history stays unavailable without silently returning the latest pair", async t => {
  const b = fixture(t);
  b.addTurn(b.nativeId, followUp);
  const payload = { ...await b.source(), manual: false, history: true };
  const { ticket } = await b.run("transcript.preview", payload);
  b.db.exec("UPDATE local_runtime_turn_ingress SET status='failed' WHERE accepted_sequence=1");
  await b.rejected("transcript.apply", { ticket, fields: { ...fields, files: revisedFiles } }, 400);
  await b.rejected("transcript.preview", payload, 400);
  assert.equal((await b.preview()).insight.request, followUp.request);
  b.db.exec("UPDATE local_runtime_turn_ingress SET status='completed'");
  for (let i = 2; i < 101; i++) b.addTurn(b.nativeId, followUp);
  await b.rejected("transcript.preview", payload, 400);
  assert.equal((await b.preview()).insight.request, followUp.request);
  assert.equal(b.disk().tasks.length, 0);
});

test("preview has no path or identity overrides, and a manual paste never reads message rows", async t => {
  const modes = [];
  const b = fixture(t, { transcriptRead(input, options) {
    modes.push(input.turnRequest.metadataOnly);
    return previewLocalIndex(input, options);
  } });
  const key = await b.source();
  const payload = { ...key, manual: false };
  for (const override of [{ directory: b.home }, { home: b.home }, { path: b.file }, { tool: "codex" },
    { input: b.key }, { manual: 1 }, { reply }, { row: { ...b.key, nativeId: b.nativeId } }]) {
    await b.rejected("transcript.preview", { ...payload, ...override }, 400);
  }
  await b.rejected("transcript.preview", { ...payload, nativeId: "not-on-the-page" });
  await b.rejected("transcript.preview", { ...payload, token: "not-a-preview" });
  assert.deepEqual(modes, []);
  b.db.exec("DROP TABLE local_runtime_message_rows");
  const manual = await b.run("transcript.preview", { ...key, manual: true });
  assert.deepEqual(Object.keys(manual), ["ticket"]);
  await b.apply(manual.ticket, { ...fields, files: [], progress: null });
  assert.deepEqual(modes, [true, true]);
  assert.equal(b.disk().tasks[0].progress, null);
  await b.rejected("transcript.preview", payload, 400);
  assert.deepEqual(modes, [true, true, false]);
});

test("DSH cannot redirect a review, invent a file, or turn a completed reply into user acceptance", async t => {
  const b = fixture(t);
  const { ticket } = await b.preview();
  for (const override of [{ projectId: b.projectId }, { nativeId: b.nativeId }, { sessionId: b.nativeId },
    { files: ["reports/not-in-the-answer.md"] }, { files: ["../private.md"] }, { acceptedAt: "now" },
    { progress: 100 }, { status: "done" }, { status: "accepted" }, { summary: "bad\0text" }]) {
    await b.rejected("transcript.apply", { ticket, fields: { ...fields, ...override } }, 400);
  }
  await b.rejected("transcript.apply", { ticket, fields, projectId: b.projectId }, 400);
  await b.rejected("transcript.apply", { ticket, fields, token: b.nativeId }, 400);
  assert.equal(b.disk().tasks.length, 0);
  await b.apply(ticket);
  assert.equal(b.disk().tasks.length, 1);
});

test("a same-timestamp change in either message invalidates the pending DSH review", async t => {
  const b = fixture(t);
  const stamp = b.db.prepare("SELECT updated_at_ms AS n FROM local_runtime_sessions").get().n;
  for (const role of ["user", "assistant"]) {
    const { ticket } = await b.preview();
    b.db.prepare("UPDATE local_runtime_message_rows SET data_json=json_set(data_json,'$.msg_content',?) WHERE role=?")
      .run(role === "user" ? "An entirely new request" : "Replacement response", role);
    assert.equal(b.db.prepare("SELECT updated_at_ms AS n FROM local_runtime_sessions").get().n, stamp);
    await b.rejected("transcript.apply", { ticket, fields });
  }
  assert.equal(b.disk().tasks.length, 0);
});

test("a second DSH host pausing a source blocks pending and later body reads on the old host", { timeout: 12_000 }, async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let reads = 0;
  const b = fixture(t, { async transcriptRead(input, options) {
    const result = await previewLocalIndex(input, options);
    if (++reads === 2) { entered.resolve(); await release.promise; }
    return result;
  } });
  const payload = { ...await b.source(), manual: false };
  const { ticket } = await b.run("transcript.preview", payload);
  const pending = b.command("transcript.preview", payload);
  await entered.promise;
  const second = createKanbanService({ ctx: { logger: { info() {}, warn() {} } } });
  try {
    const paused = await serviceRequest(second, "/command", { op: "source.pause", payload: { ...b.key, paused: true } });
    assert.equal(paused.status, 200);
  } finally { second.stop(); release.resolve(); }
  const response = await pending;
  assert.equal(response.status, 409);
  assert.ok(!JSON.stringify(response.data).includes(request));
  await b.rejected("transcript.preview", payload);
  await b.rejected("transcript.apply", { ticket, fields });
  assert.equal(reads, 2, "the stale host never reopens a paused transcript");
  assert.equal(b.disk().tasks.length, 0);
  assert.equal(b.disk().localSources[0].paused, true);
});

for (const action of ["pause", "ignore", "disconnect", "hidden"]) {
  test("DSH rejects " + action + " between a reviewed extraction and the final write", async t => {
    const b = fixture(t);
    const key = await b.source();
    const payload = { ...key, manual: false };
    const { ticket } = await b.run("transcript.preview", payload);
    if (action === "pause") await b.run("source.pause", { ...b.key, paused: true });
    else if (action === "ignore") await b.run("source.apply", { ...key, action: "ignore" });
    else if (action === "disconnect") await b.run("source.disconnect", b.key);
    else b.db.exec("UPDATE local_runtime_sessions SET visibility='hidden'");
    await b.rejected("transcript.apply", { ticket, fields });
    await b.rejected("transcript.preview", payload);
    assert.equal(b.disk().tasks.length, 0);
  });
}

for (const action of ["pause", "ignore"]) {
  test("reversing " + action + " does not reauthorize an older body review", async t => {
    const b = fixture(t);
    const key = await b.source();
    const { ticket } = await b.run("transcript.preview", { ...key, manual: false });
    if (action === "pause") {
      for (const paused of [true, false]) await b.run("source.pause", { ...b.key, paused });
    } else {
      await b.run("source.apply", { ...key, action: "ignore" });
      await b.run("source.restoreIgnored", { ...b.key, nativeId: b.nativeId });
    }
    await b.rejected("transcript.apply", { ticket, fields });
    assert.equal(b.disk().tasks.length, 0);
    await b.apply((await b.preview()).ticket);
    assert.equal(b.disk().tasks.length, 1);
  });
}

test("expired previews, running sessions and terminal failures cannot be imported through an old token", async t => {
  const b = fixture(t);
  const key = await b.source();
  const payload = { ...key, manual: false };
  const { ticket } = await b.run("transcript.preview", payload);
  for (const status of ["started", "aborted", "error", "interrupted"]) {
    b.db.prepare("UPDATE local_runtime_sessions SET status=?").run(status);
    await b.rejected("transcript.preview", payload, 400);
    await b.rejected("transcript.apply", { ticket, fields }, 400);
  }
  b.db.exec("UPDATE local_runtime_sessions SET status='idle'");
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now + 301000);
  await b.rejected("transcript.apply", { ticket, fields });
  clock.mock.mockImplementation(() => now + 601000);
  await b.rejected("transcript.preview", payload);
  assert.equal(b.disk().tasks.length, 0);
});

test("two clients reviewing the same new card cannot duplicate it or overwrite intervening edits", async t => {
  const b = fixture(t);
  const first = await b.preview(), second = await b.preview();
  const results = await Promise.all([first, second].map(({ ticket }) => b.command("transcript.apply", { ticket, fields })));
  assert.deepEqual(results.map(item => item.status).sort(), [200, 409]);
  assert.equal(b.disk().tasks.length, 1);
  const { id } = b.disk().tasks[0];
  const review = await b.preview();
  const edited = await b.run("task.update", { id, expectedUpdatedAt: review.owner.updatedAt, patch: { notes: "Changed by hand" } });
  await b.rejected("transcript.apply", { ticket: review.ticket, fields: update });
  assert.equal(b.disk().tasks[0].notes, edited.notes);
  const pending = await b.preview();
  await b.run("task.delete", { id, expectedUpdatedAt: edited.updatedAt });
  await b.rejected("transcript.apply", { ticket: pending.ticket, fields: update });
  const source = await b.source();
  await b.rejected("transcript.preview", { ...source, manual: false });
  assert.equal(b.disk().tasks.length, 0);
  assert.equal(b.disk().recovery[0].task.id, id);
});

test("the final worker read cannot race a manual change to the same task", async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let hold = false;
  const b = fixture(t, { async transcriptRead(input, options) {
    const result = await previewLocalIndex(input, options);
    if (hold) {
      entered.resolve();
      await release.promise;
    }
    return result;
  } });
  const { id } = await b.apply((await b.preview()).ticket);
  const { ticket, owner } = await b.preview();
  hold = true;
  const pending = b.rejected("transcript.apply", { ticket, fields: update });
  try {
    await entered.promise;
    await b.run("task.update", { id, expectedUpdatedAt: owner.updatedAt, patch: { notes: "Saved during read" } });
  } finally { release.resolve(); }
  await pending;
  const [task] = b.disk().tasks;
  assert.equal(task.notes, "Saved during read");
  assert.equal(task.progress, fields.progress);
  assert.equal(task.status, fields.status);
});

test("restore and restart preserve reviewed context in drafts but not external chat targets or authorizations", async t => {
  const b = fixture(t);
  const { id } = await b.apply((await b.preview()).ticket);
  const backup = { state: b.disk() };
  const { ticket } = await b.preview();
  await b.run("task.update", { id, patch: { notes: "Not in backup" } });
  await b.run("backup.restore", { backup, ...await b.run("backup.preview", { backup }) });
  await b.rejected("transcript.apply", { ticket, fields: update });
  const afterRestore = await b.preview();
  assert.equal(afterRestore.owner.id, id);
  b.restart();
  await b.rejected("transcript.apply", { ticket: afterRestore.ticket, fields: update });
  const [saved] = (await b.board()).data.tasks;
  assert.equal(saved.id, id);
  assert.equal(saved.notes, fields.summary);
  assert.deepEqual(saved.reportedFiles, fields.files);
  assert.equal(saved.externalRefs[0].nativeId, b.nativeId);
  const draft = await b.run("task.continuePrompt", { id, target: "newSession" });
  assert.equal(draft.sessionId, null);
  assert.equal(draft.target, "newSession");
  for (const text of [fields.title, fields.goal, fields.summary, fields.steps[0], "65%"]) assert.ok(draft.prompt.includes(text), text);
  for (const text of [b.nativeId, b.key.directory, request, "excluded-private-value", "Not in backup"]) assert.ok(!draft.prompt.includes(text), text);
  await b.rejected("task.continuePrompt", { id, sessionId: b.nativeId }, 400);
});

test("only two reads can be active and a pause during either read discards both replies", async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let calls = 0;
  const b = fixture(t, { async transcriptRead(input, options) {
    const result = await previewLocalIndex(input, options);
    if (++calls === 2) entered.resolve();
    await release.promise;
    return result;
  } });
  const payload = { ...await b.source(), manual: false };
  const pending = Promise.all([1, 2].map(() => b.rejected("transcript.preview", payload)));
  try {
    await entered.promise;
    await b.rejected("transcript.preview", payload);
    assert.equal(calls, 2);
    await b.run("source.pause", { ...b.key, paused: true });
  } finally { release.resolve(); }
  await pending;
  assert.equal(b.disk().tasks.length, 0);
  await b.run("source.pause", { ...b.key, paused: false });
  await b.apply((await b.preview()).ticket);
  assert.equal(b.disk().tasks.length, 1);
});

test("a verified turn with no usable text is distinct from an incomplete turn", async t => {
  const b = fixture(t);
  b.addTurn(b.nativeId, { request: "Check the package", reply: "交付物：" });
  const result = await b.command("transcript.preview", { ...await b.source(), manual: false });
  assert.equal(result.status, 400);
  assert.match(result.data.message, /过滤后|after filtering/i);
  assert.equal(b.disk().tasks.length, 0);
});

test("read failures are bounded, sanitized and leave the selection retryable", async t => {
  let fault;
  const b = fixture(t, { transcriptRead(input, options) {
    if (fault) throw new Error(fault);
    return previewLocalIndex(input, options);
  } });
  const payload = { ...await b.source(), manual: false };
  for (fault of ["locked", "permission", "timeout", "oversize", b.key.directory + request]) {
    await b.rejected("transcript.preview", payload, fault === "locked" ? 409 : 400);
  }
  fault = "";
  const { ticket } = await b.run("transcript.preview", payload);
  fault = "timeout";
  await b.rejected("transcript.apply", { ticket, fields }, 400);
  assert.equal(b.disk().tasks.length, 0);
  fault = "";
  await b.apply(ticket);
  assert.equal(b.disk().tasks.length, 1);
});

for (const op of ["task.archive", "task.confirmCompleted"]) {
  test(op + " prevents both opening and applying an external session review", async t => {
    const b = fixture(t);
    const { id } = await b.apply((await b.preview()).ticket);
    const review = await b.preview();
    await b.run(op, { id, expectedUpdatedAt: review.owner.updatedAt });
    const saved = b.disk().tasks;
    await b.rejected("transcript.apply", { ticket: review.ticket, fields: update });
    await b.rejected("transcript.preview", { ...await b.source(), manual: false });
    assert.deepEqual(b.disk().tasks, saved);
  });
}

test("paste without a tool saves only the approved fields and project, never an inferred source", async t => {
  const b = fixture(t);
  const { ticket } = await b.run("transcript.preview", { detached: true, manual: true });
  const receipt = await b.run("transcript.apply", { ticket, fields, projectId: b.projectId });
  const [task] = b.disk().tasks;
  assert.equal(task.id, receipt.id);
  assert.equal(task.projectId, b.projectId);
  assert.ok(!task.sessions?.length && !task.externalRefs?.length && !task.tags?.length);
  assert.equal(task.notes, fields.summary);
  const draft = await b.run("task.continuePrompt", { id: task.id, target: "newSession" });
  assert.match(draft.prompt, /1 条未核实|1 unverified/);
  assert.ok(!draft.prompt.includes(fields.files[0]));
});

test("ignoring a different row must not discard another review on the same connection", async t => {
  const b = fixture(t);
  const other = b.add(b.key.directory, { id: "other-" + randomUUID(), title: "Unrelated", at: Date.now() - 100 });
  const { ticket } = await b.preview();
  await b.run("source.apply", { ...await b.source(), nativeId: other, action: "ignore" });
  await b.apply(ticket);
  assert.equal(b.disk().tasks[0].title, fields.title);
});

test("long-running tasks keep original context and newest approved progress in a continuation", async t => {
  const b = fixture(t);
  const first = { ...fields, summary: "Original scope " + "a".repeat(540), steps: ["A", "B", "C"] };
  const { id } = await b.apply((await b.preview()).ticket, first);
  await b.apply((await b.preview()).ticket, { ...update, steps: ["D", "Retest final payment"] });
  const { prompt } = await b.run("task.continuePrompt", { id, target: "newSession" });
  for (const text of ["Original scope", update.summary, "Retest final payment"]) assert.ok(prompt.includes(text), text);
  assert.ok(!prompt.includes(fields.files[0]));
});

test("retiring an original step requires both an exact card entry and explicit resolution in reviewed history", async t => {
  const b = fixture(t);
  const step = "请同事核对";
  const saved = await b.apply((await b.preview()).ticket, { ...fields, steps: [step, "Test on phone"] });
  b.addTurn(b.nativeId, { request: "继续", reply: "已完成：请同事核对。\n下一步：Retest\n进度：75%" });
  const { ticket, insight } = await b.history();
  assert.deepEqual(insight.resolvedSteps, [step]);
  const edits = { ...update, files: [], progress: 75, steps: ["Retest", "RETEST.", "test  on phone"] };
  for (const retire of [["Test on phone"], ["不存在"], [step + "。"]]) {
    await b.rejected("transcript.apply", { ticket, fields: { ...edits, retire } }, 400);
  }
  const manual = await b.preview(true);
  await b.rejected("transcript.apply", { ticket: manual.ticket, fields: { ...edits, retire: [step] } }, 400);
  assert.deepEqual(b.disk().tasks[0].nextSteps, [step, "Test on phone"]);
  assert.equal((await b.apply(ticket, { ...edits, retire: [step] })).id, saved.id);
  assert.deepEqual(b.disk().tasks[0].nextSteps, ["Test on phone", "Retest"]);
  assert.equal(b.disk().tasks.length, 1);
});

function appendTarget({ id, createdAt, updatedAt, projectId }) {
  return { id, createdAt, updatedAt, projectId: projectId || "" };
}

test("workspace-scoped review can update a card in that workspace's project without crossing workspaces", async t => {
  const b = fixture(t);
  writeFileSync(path.join(b.home, "storages", "workspace.json"), JSON.stringify({
    global: { workspaceIds: ["w", "other"] }, tables: { workspaces: {
      w: { path: b.key.directory, title: "Shop", sessionIds: [] },
      other: { path: path.join(b.home, "Other"), title: "Second", sessionIds: [] },
    } },
  }));
  const create = workspaceId => b.run("task.create", { title: "Test checkout", projectId: b.projectId, workspaceId });
  const card = await create("w"), other = await create("other");
  const { token } = await b.run("source.preview", { ...b.key, scope: "ws:w" });
  const { ticket } = await b.run("transcript.preview", { token, nativeId: b.nativeId, manual: false });
  const payload = { ticket, fields: update };
  await b.rejected("transcript.apply", { ...payload, appendTo: appendTarget(other) });
  await b.rejected("transcript.apply", { ...payload, appendTo: { ...appendTarget(card), projectId: "" } });
  assert.equal((await b.run("transcript.apply", { ...payload, appendTo: appendTarget(card) })).id, card.id);
  const { tasks } = b.disk();
  const saved = tasks.find(task => task.id === card.id);
  assert.equal(saved.projectId, b.projectId);
  assert.equal(saved.workspaceId, "w");
  assert.equal(saved.externalRefs[0].nativeId, b.nativeId);
  assert.ok(!tasks.find(task => task.id === other.id).externalRefs?.length);
});

test("a reviewed source links and appends atomically to the chosen card in its own project", async t => {
  const b = fixture(t);
  const original = await b.run("task.create", { title: "Launch", notes: "Scope\n\nAlready reviewed",
    goal: "Original goal", acceptanceCriteria: "Original sign-off", projectId: b.projectId });
  const other = await b.run("task.create", { title: original.title });
  const { ticket } = await b.preview();
  const appendTo = appendTarget(original);
  const patch = { ...update, summary: "Already reviewed\n\nNew check\n\nNew check", steps: ["Review", "REVIEW."] };
  const payload = { ticket, appendTo, fields: patch };
  for (const target of [appendTarget(other), { ...appendTo, projectId: "" }, { ...appendTo, createdAt: "replacement" },
    { ...appendTo, updatedAt: "older" }]) await b.rejected("transcript.apply", { ...payload, appendTo: target });
  for (const extra of [{ projectId: b.projectId }, { fields }, { fields: { ...patch, status: "done" } },
    { appendTo: { ...appendTo, scope: b.key.scope } }, { appendTo: { id: original.id } }]) {
    await b.rejected("transcript.apply", { ...payload, ...extra }, 400);
  }
  assert.equal(b.disk().tasks.some(item => item.externalRefs?.length), false);
  assert.equal((await b.run("transcript.apply", payload)).id, original.id);
  const { tasks } = b.disk();
  assert.equal(tasks.length, 2);
  const card = tasks.find(item => item.id === original.id);
  assert.equal(card.notes, "Scope\n\nAlready reviewed\n\nNew check");
  assert.equal(card.title, original.title);
  assert.equal(card.goal.text, original.goal.text);
  assert.equal(card.acceptanceCriteria, original.acceptanceCriteria);
  assert.deepEqual(card.nextSteps, ["Review"]);
  assert.deepEqual(card.reportedFiles, update.files);
  assert.equal(card.status, "blocked");
  assert.equal(card.externalRefs.length, 1);
  assert.equal(card.externalRefs[0].nativeId, b.nativeId);
  assert.equal(tasks.find(item => item.id === other.id).notes, other.notes);
  assert.equal(card.creationSource, "manual");
  assert.ok(!card.acceptedAt && !card.sessions?.length);
  await b.rejected("transcript.apply", payload);
  b.restart();
  const review = await b.preview();
  assert.equal(review.owner.id, original.id);
  await b.rejected("transcript.apply", { ...payload, ticket: review.ticket, appendTo: appendTarget(other) }, 400);
  await b.apply(review.ticket, patch);
  const saved = b.disk().tasks.find(item => item.id === original.id);
  assert.equal(saved.notes, card.notes);
  assert.equal(saved.updatedAt, card.updatedAt);
  assert.equal(saved.externalRefs.length, 1);
  const draft = await b.run("task.continuePrompt", { id: card.id, purpose: "portable" });
  assert.equal(draft.target, "copy");
  for (const text of [card.title, "MiniMax Code", card.goal.text, "New check", "Review"]) assert.ok(draft.prompt.includes(text), text);
  for (const text of [b.nativeId, b.key.directory, request, update.files[0], "excluded-private-value"]) assert.ok(!draft.prompt.includes(text), text);
});

test("a target edit or changed source during a reviewed append leaves no partial association", async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let calls = 0;
  const b = fixture(t, { async transcriptRead(input, options) {
    const result = await previewLocalIndex(input, options);
    if (++calls === 2) { entered.resolve(); await release.promise; }
    return result;
  } });
  const original = await b.run("task.create", { title: "Mobile review", projectId: b.projectId });
  const { ticket } = await b.preview();
  const pending = b.rejected("transcript.apply", { ticket, appendTo: appendTarget(original), fields: update });
  try {
    await entered.promise;
    await b.run("task.update", { id: original.id, patch: { notes: "Concurrent edit" } });
  } finally { release.resolve(); }
  await pending;
  const [task] = b.disk().tasks;
  assert.equal(task.notes, "Concurrent edit");
  assert.ok(!task.externalRefs?.length);
  const next = await b.preview();
  b.addTurn(b.nativeId, followUp);
  await b.rejected("transcript.apply", { ticket: next.ticket, appendTo: appendTarget(task), fields: update });
  assert.deepEqual(b.disk().tasks, [task]);
});

test("pasted progress requires the project reviewed before an intervening rename", async t => {
  const b = fixture(t, { transcriptRead: () => assert.fail("no transcript access") });
  const card = await b.run("task.create", { title: "Route", projectId: b.projectId });
  const preview = () => b.run("transcript.preview", { detached: true, manual: true });
  const payload = { ...await preview(), appendTo: appendTarget(card), fields: update };
  await b.run("project.update", { id: b.projectId, patch: { name: "Different exhibition" } });
  await b.rejected("transcript.apply", payload);
  assert.deepEqual(b.disk().tasks, [card]);
  assert.equal((await b.run("transcript.apply", { ...payload, ...await preview() })).id, card.id);
});

test("pasted progress is allowed on the chosen active card and never claims an external source", async t => {
  const b = fixture(t, { transcriptRead: () => assert.fail("no transcript access") });
  const card = await b.run("task.create", { title: "Target", projectId: b.projectId });
  const apply = async (target, expected = 200) => {
    const { ticket } = await b.run("transcript.preview", { detached: true, manual: true });
    const payload = { ticket, appendTo: appendTarget(target), fields: update };
    if (expected !== 200) return b.rejected("transcript.apply", payload, expected);
    return b.run("transcript.apply", payload);
  };
  assert.equal((await apply(card)).id, card.id);
  await apply(card, 409);
  const [saved] = b.disk().tasks;
  assert.equal(saved.title, card.title);
  assert.equal(saved.notes, update.summary);
  assert.ok(!saved.externalRefs?.length && !saved.captureKey && !saved.sessions?.length);
  await b.run("task.archive", { id: saved.id, expectedUpdatedAt: saved.updatedAt });
  await apply(b.disk().tasks[0], 409);
  assert.equal(b.disk().tasks.length, 1);
});
