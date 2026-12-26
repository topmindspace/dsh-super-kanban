import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readExternalTurn } from "../server/external-turn.mjs";
import { readLocalIndex } from "../server/local-sources.mjs";
import { createKanbanService } from "../server/service.mjs";
import { request } from "./helpers/card-write-fixture.mjs";
import { ids, privateText, syntheticIndexes } from "./helpers/source-indexes.mjs";
import { jsonl, reply, request as question, resumeTool, secret, toolFixture } from "./helpers/tool-transcripts.mjs";

const update = {
  summary: "Checked on a phone", steps: ["Test on tablet"], status: "in_progress", progress: 70,
  files: ["docs/payment.md"],
};
const fields = { ...update, title: "Review payment", goal: "Recover a dropped order", criteria: "No duplicate charge" };

function fixture(t, { tools = false, read } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-transcript-app-"));
  const old = process.env.DSH_HOME;
  const dshHome = process.env.DSH_HOME = path.join(home, ".dsh");
  const runtime = { kind: "standalone", dataDir: path.join(home, "board") };
  // DSH uses the actual isolated worker. For other tools pass an explicit,
  // empty environment to the same index and transcript readers.
  const scope = { home, env: {} };
  const localPreview = read || (input => readLocalIndex(input, scope));
  const adapters = tools ? { localPreview, transcriptRead: ({ turnRequest }) =>
    readExternalTurn(turnRequest, localPreview, scope) } : {};
  const open = () => createKanbanService({ runtime, ...adapters });
  let service;
  t.after(() => {
    if (old === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = old;
    try { service?.stop(); } finally { fs.rmSync(home, { recursive: true, force: true }); }
  });
  service = open();
  const send = (...args) => request(service, ...args);
  const run = async (op, payload, expected = 200) => {
    const result = await send("/command", { op, payload });
    assert.equal(result.status, expected, op + " " + (result.data.message || ""));
    if (expected !== 200) assert.ok(!JSON.stringify(result.data).includes(home));
    return result.data.data;
  };
  const pick = async (tool = "dsh", options = {}) => {
    const { folders } = await run("external.folders", { tool, ...options });
    assert.equal(folders.length, 1, tool);
    const { rows } = await run("external.sessions", { token: folders[0].token });
    assert.ok(rows.length > 0);
    return { ...rows[0], folderToken: folders[0].token };
  };
  const preview = (token, manual = false, status) => run("transcript.preview", { token, manual }, status);
  const history = (token, status) => run("transcript.preview", { token, manual: false, history: true }, status);
  const apply = (ticket, extra = {}, status) => run("transcript.apply", { ticket, fields, ...extra }, status);
  return { run, send, pick, preview, history, apply, home, dshHome, restart() { service.stop(); service = open(); } };
}

// DSH workspace v2 with a projected title and a separate v4 event log.
function dsh(home) {
  const id = "session-" + randomUUID(), at = Date.now() - 1000, cwd = path.join(home, "Checkout");
  const registry = { unit: { name: "workspace", version: 2 },
    global: { initialized: true, workspaceIds: ["shop"], archivedSessionIds: [] },
    tables: { workspaces: { shop: { path: cwd, sessionIds: [id] } } } };
  const write = (name, content) => {
    const file = path.join(home, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  function save({ createdAt = at - 1000, answer = reply, kind = "completed", prior = [] } = {}) {
    write("storages/workspace.json", JSON.stringify(registry));
    const events = [...prior, { request: question, reply: answer, kind }].flatMap((entry, index) => {
      const turn = index + 1;
      return [
        ["turn/start", { turn }],
        ["user/message", { role: "user", source: { kind: "user" }, content: [{ type: "text", text: entry.request }] }, "append"],
        ["assistant/message", { turn, step: 1, message: { role: "assistant", source: { kind: "model" },
          content: [{ type: "reasoning", text: secret }, { type: "text", text: entry.reply }] } }, "append"],
        ["turn/end", { turn, reason: { kind: entry.kind ?? "completed" } }],
      ];
    });
    write("sessions/shop/" + id + "/session.v4.jsonl", jsonl([
      { type: "session", version: 4, id, cwd, createdAt, isSeeded: false, delegationDepth: 0 },
      ...events.map(([type, data, surfaceOp], seq) => ({ type, seq, time: at, data, surfaceOp })),
    ]));
    write("storages/session_projcache/sessions/" + id + ".json", JSON.stringify({ version: 7, record: {
      identity: { cwd, formatVersion: 4, createdAt, isSeeded: false, inheritedEventCount: 0 },
      rows: { title: { ver: 1, val: "An unconfirmed session name" }, agentTeam: { val: { id } },
        sessionListMetadata: { val: { blank: false, lastPromptAt: at } } },
    } }));
  }
  save();
  return { id, cwd, at, registry, save };
}

test("Mini App imports one reviewed DSH turn via worker, updates its owner after restart and restores the reviewed card", async t => {
  const b = fixture(t), session = dsh(b.dshHome);
  const project = await b.run("project.create", { name: "Payments" });
  const { token, folderToken } = await b.pick();
  await b.preview(folderToken, false, 409);
  const review = await b.preview(token);
  assert.equal(review.insight.request, question);
  assert.match(review.insight.reply, /Progress: 70%/);
  assert.equal(review.insight.progress, 70);
  assert.deepEqual(review.insight.artifacts.map(item => item.ref), fields.files);
  assert.ok(!JSON.stringify(review).includes(secret));
  const task = await b.apply(review.ticket, { projectId: project.id });
  assert.deepEqual(Object.keys(task).sort(), ["createdAt", "id", "title"]);
  await b.apply(review.ticket, {}, 409);
  const backup = (await b.send("/export")).data;
  for (const value of [session.id, session.cwd, token, review.ticket, question, reply, secret, "An unconfirmed session name"]) {
    assert.ok(!JSON.stringify(backup).includes(value), value);
  }
  b.restart();
  await b.preview(token, false, 409);
  const selected = await b.pick();
  assert.equal(selected.taskId, task.id);
  const retry = await b.run("external.create", { token: selected.token, title: "No duplicate" });
  assert.equal(retry.id, task.id);
  const next = await b.preview(selected.token);
  assert.equal(next.owner.id, task.id);
  const patch = { ...update, summary: "Need a tablet", status: "blocked" };
  await b.apply(next.ticket, { projectId: project.id, fields: patch }, 400);
  await b.apply(next.ticket, { fields: patch });
  const { tasks } = (await b.send("/state")).data;
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].notes, fields.summary + "\n\n" + patch.summary);
  assert.equal(tasks[0].projectId, project.id);
  assert.equal(tasks[0].status, patch.status);
  assert.deepEqual(tasks[0].reportedFiles, fields.files);
  assert.deepEqual(tasks[0].tags, ["DSH"]);
  assert.ok(!tasks[0].sessions?.length && !tasks[0].externalRefs?.length && !tasks[0].captureKey);
  const pending = await b.preview(selected.token);
  const { expectedSavedAt, backupHash } = (await b.send("/backup/preview", backup)).data.data;
  const restored = await b.send("/backup/restore", backup, {
    "x-super-kanban-expected-saved-at": expectedSavedAt, "x-super-kanban-backup-hash": backupHash,
  });
  assert.equal(restored.status, 200);
  await b.apply(pending.ticket, { fields: patch }, 409);
  assert.equal((await b.pick()).taskId, task.id);
  const draft = await b.run("task.continuePrompt", { id: task.id, purpose: "handoff" });
  for (const part of [fields.title, fields.goal, fields.summary, ...fields.steps]) assert.ok(draft.prompt.includes(part));
  for (const part of [session.id, session.cwd, question, reply, secret, patch.summary]) assert.ok(!draft.prompt.includes(part));
  assert.equal(draft.sessionId, null);
});

test("only the selected DSH row is readable, never a client-supplied path, session id or body", async t => {
  const b = fixture(t), session = dsh(b.dshHome);
  const { token } = await b.pick();
  const preview = { token, manual: false };
  for (const extra of [{ home: b.home }, { nativeId: session.id }, { tool: "dsh" }, { input: {} },
    { dshHome: b.dshHome }, { directory: session.cwd }, { row: {} }, { reply }, { manual: "yes" }]) {
    await b.run("transcript.preview", { ...preview, ...extra }, 400);
  }
  await b.run("transcript.preview", { ...preview, sessionId: session.id }, 403);
  await b.run("transcript.preview", { token }, 400);
  await b.run("source.preview", { tool: "dsh" }, 403);
  const { ticket } = await b.preview(token);
  await b.preview(ticket, false, 409);
  await b.apply(token, {}, 409);
  for (const extra of [{ token }, { tool: "dsh" }, { projectId: {} }, { nativeId: session.id },
    { fields: { ...fields, captureKey: session.id } }, { fields: { ...fields, status: "done" } }]) {
    await b.apply(ticket, extra, 400);
  }
  assert.deepEqual((await b.send("/state")).data.tasks, []);
});

test("Mini App rechecks all selected DSH turns before creating or updating the same card", async t => {
  const b = fixture(t), session = dsh(b.dshHome);
  const early = { request: "Review the order flow.", reply: "Progress: 25%\nDeliverable: docs/orders.md" };
  session.save({ prior: [early] });
  const { token, folderToken } = await b.pick();
  await b.history(folderToken, 409);
  for (const extra of [{ manual: true }, { nativeId: session.id }, { dshHome: session.cwd },
    { timeline: [early] }, { history: "all" }]) {
    await b.run("transcript.preview", { token, manual: false, history: true, ...extra }, 400);
  }
  const review = await b.history(token);
  assert.deepEqual(review.insight.timeline.map(entry => entry.request), [early.request, question]);
  assert.deepEqual(review.insight.timeline.map(entry => entry.progress), [25, 70]);
  assert.equal(review.insight.progress, 70);
  assert.equal(review.insight.artifacts[0].ref, fields.files[0]);
  for (const value of [secret, session.id, session.cwd]) assert.ok(!JSON.stringify(review).includes(value));
  const revised = { ...early, reply: early.reply.replace("25%", "26%") };
  session.save({ prior: [revised] });
  await b.apply(review.ticket, {}, 409);
  assert.deepEqual((await b.send("/state")).data.tasks, []);
  const rechecked = await b.history(token);
  assert.equal(rechecked.insight.timeline[0].progress, 26);
  const latest = await b.preview(token);
  assert.equal(latest.insight.timeline, undefined);
  const card = await b.apply(latest.ticket);
  await b.apply(rechecked.ticket, {}, 409);
  const updateReview = await b.history(token);
  assert.equal(updateReview.owner.id, card.id);
  await b.apply(updateReview.ticket, { fields: update, history: false }, 400);
  await b.apply(updateReview.ticket, { fields: { ...update, summary: "Checked history" } });
  const { tasks } = (await b.send("/state")).data;
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].id, card.id);
  assert.equal(tasks[0].notes, fields.summary + "\n\nChecked history");
  const exported = JSON.stringify((await b.send("/export")).data);
  for (const text of [early.request, "orders.md", secret, token, session.cwd, session.id]) assert.ok(!exported.includes(text));
  session.save({ prior: [{ ...early, kind: "aborted" }] });
  await b.history(token, 400);
  assert.equal((await b.preview(token)).owner.id, card.id);
});

test("current DSH turn, workspace membership and session incarnation must still match on apply", async t => {
  const b = fixture(t), session = dsh(b.dshHome);
  const { token } = await b.pick();
  const { ticket } = await b.preview(token);
  session.save({ answer: "Changed with no title or timestamp change" });
  await b.apply(ticket, {}, 409);
  session.save({ kind: "aborted" });
  await b.preview(token, false, 400);
  session.registry.global.archivedSessionIds.push(session.id);
  session.save();
  await b.preview(token, true, 409);
  session.registry.global.archivedSessionIds = [];
  session.registry.tables.workspaces.shop.sessionIds = [];
  session.save();
  await b.apply(ticket, {}, 409);
  const orphan = await b.pick("dsh", { includeUngrouped: true });
  assert.equal(orphan.ungrouped, true);
  const ungrouped = await b.preview(orphan.token);
  session.registry.tables.workspaces.shop.sessionIds.push(session.id);
  session.save();
  await b.apply(ungrouped.ticket, {}, 409);
  session.save({ createdAt: session.at - 500 });
  await b.preview(token, false, 409);
  await b.apply(ticket, {}, 409);
  assert.equal((await b.send("/state")).data.tasks.length, 0);
});

test("a title import and a body review share ownership, including during deletion", async t => {
  const b = fixture(t);
  dsh(b.dshHome);
  const { token } = await b.pick();
  const reviewed = await b.preview(token);
  const original = await b.run("external.create", { token, title: "Earlier title" });
  await b.apply(reviewed.ticket, {}, 409);
  const existing = await b.preview(token);
  assert.equal(existing.owner.id, original.id);
  await b.apply(existing.ticket, { fields: update });
  const [saved] = (await b.send("/state")).data.tasks;
  assert.equal(saved.title, original.title);
  assert.equal(saved.notes, update.summary);
  assert.deepEqual(saved.reportedFiles, fields.files);
  const pending = await b.preview(token);
  await b.run("task.delete", { id: saved.id });
  await b.apply(pending.ticket, { fields: update }, 409);
  const gone = await b.pick();
  assert.equal(gone.deleted, true);
  await b.preview(gone.token, false, 409);
  assert.equal((await b.send("/state")).data.tasks.length, 0);
});

test("Mini App reads display-only evidence from Codex, Claude Code and OpenCode through the same API", async t => {
  const b = fixture(t, { tools: true });
  const privateValues = [b.home, secret, question, reply];
  for (const tool of ["codex", "claude", "opencode"]) {
    const source = toolFixture(b.home, tool);
    try {
      const page = await b.pick(tool);
      privateValues.push(source.id);
      for (const value of privateValues) assert.ok(!JSON.stringify(page).includes(value));
      privateValues.push(page.token);
      const review = await b.preview(page.token);
      assert.equal(review.insight.request, question, tool);
      assert.match(review.insight.reply, /Progress: 70%/);
      assert.equal(review.insight.progress, 70);
      assert.deepEqual(review.insight.artifacts.map(item => item.ref), fields.files);
      assert.ok(!JSON.stringify(review).includes(secret));
      const card = await b.apply(review.ticket);
      assert.equal((await b.pick(tool)).taskId, card.id);
    } finally { source.db?.close(); }
  }
  assert.equal((await b.send("/state")).data.tasks.length, 3);
  const backup = JSON.stringify((await b.send("/export")).data);
  for (const value of privateValues) assert.ok(!backup.includes(value));
});

test("Mini App history selection covers resumed Codex, Claude Code and OpenCode sessions without importing tool outputs", async t => {
  const b = fixture(t, { tools: true });
  const second = { request: "Check the large text layout.", reply: "Progress: 85%\nDeliverable: docs/layout.md" };
  for (const tool of ["codex", "claude", "opencode"]) {
    const source = toolFixture(b.home, tool);
    try {
      resumeTool(tool, source, [second]);
      const { token } = await b.pick(tool);
      const { insight, ticket } = await b.history(token);
      assert.deepEqual(insight.timeline.map(item => item.request), [question, second.request], tool);
      assert.deepEqual(insight.timeline.map(item => item.progress), [70, 85], tool);
      assert.equal(insight.artifacts[0].ref, "docs/layout.md", tool);
      for (const value of [secret, source.id, source.directory]) assert.ok(!JSON.stringify(insight).includes(value));
      const card = await b.apply(ticket, { fields: { ...fields, progress: 85, files: ["docs/layout.md"] } });
      const latest = await b.preview(token);
      assert.equal(latest.owner.id, card.id, tool);
      assert.equal(latest.insight.request, second.request);
    } finally { source.db?.close(); }
  }
  assert.equal((await b.send("/state")).data.tasks.length, 3);
});

test("unknown body formats remain usable through reviewed paste without copying private index fields", async t => {
  const { read } = syntheticIndexes(t);
  const b = fixture(t, { tools: true, read });
  for (const tool of ["workbuddy", "antigravity"]) {
    const { token } = await b.pick(tool);
    await b.preview(token, false, 400);
    await b.history(token, 400);
    const review = await b.preview(token, true);
    assert.deepEqual(Object.keys(review), ["ticket"]);
    await b.apply(review.ticket, { fields: { ...fields, files: ["../other.md"] } }, 400);
    const task = await b.apply(review.ticket);
    assert.equal((await b.pick(tool)).taskId, task.id);
  }
  assert.equal((await b.send("/state")).data.tasks.length, 2);
  const backup = JSON.stringify((await b.send("/export")).data);
  for (const value of [privateText, ...ids]) assert.ok(!backup.includes(value));
});

test("detached paste is local, cannot select an index, and creates a normal unbound task", async t => {
  const b = fixture(t, { tools: true, read: () => assert.fail("unexpected index access") });
  const minimal = { detached: true, manual: true };
  for (const extra of [{ manual: false }, { history: true }, { token: "unrequested" }, { nativeId: "other" }, { reply }]) {
    await b.run("transcript.preview", { ...minimal, ...extra }, 400);
  }
  const preview = await b.run("transcript.preview", minimal);
  assert.deepEqual(Object.keys(preview), ["ticket"]);
  const receipt = await b.apply(preview.ticket);
  await b.apply(preview.ticket, {}, 409);
  b.restart();
  const state = (await b.send("/state")).data;
  assert.equal(state.tasks.length, 1);
  const [task] = state.tasks;
  assert.equal(task.id, receipt.id);
  assert.equal(task.progress, 70);
  assert.deepEqual(task.nextSteps, fields.steps);
  assert.deepEqual(task.reportedFiles, fields.files);
  assert.ok(!task.sessions?.length && !task.externalRefs?.length && !task.tags?.length && !task.captureKey && !task.createIntent);
});

test("Mini App can add a different tool's reviewed progress without adopting its native identity", async t => {
  const b = fixture(t);
  const source = dsh(b.dshHome);
  const project = await b.run("project.create", { name: "Mobile launch" });
  const card = await b.run("task.create", { title: "Earlier draft", notes: "Prior note", tags: ["pi"], projectId: project.id });
  const appendTo = { id: card.id, createdAt: card.createdAt, updatedAt: card.updatedAt, projectId: project.id };
  const { token } = await b.pick();
  const preview = await b.preview(token);
  await b.apply(preview.ticket, { appendTo: { ...appendTo, projectId: "" }, fields: update }, 409);
  await b.apply(preview.ticket, { appendTo, fields: update, projectId: project.id }, 400);
  const receipt = await b.apply(preview.ticket, { appendTo, fields: update });
  assert.equal(receipt.id, card.id);
  assert.equal(receipt.title, card.title);
  b.restart();
  const { tasks } = (await b.send("/state")).data;
  assert.equal(tasks.length, 1);
  const [saved] = tasks;
  assert.equal(saved.notes, card.notes + "\n\n" + update.summary);
  assert.deepEqual(saved.nextSteps, update.steps);
  assert.deepEqual(saved.tags, card.tags);
  assert.ok(!saved.captureKey && !saved.externalRefs?.length && !saved.sessions?.length);
  assert.equal((await b.pick()).taskId, undefined);
  const exported = JSON.stringify((await b.send("/export")).data);
  for (const text of [source.id, source.cwd, token, preview.ticket, question, secret]) assert.ok(!exported.includes(text));
});
