/**
 * Hermetic tests for the v3 AI route + budget scheduling (server/service.mjs).
 *
 * A synthetic `ctx.llm` (async-generator scripts) and a synthetic
 * `ctx.agentDefaultModel` stand in for the DSH host, so these tests never touch
 * the network or the real `$DSH_HOME`. Every case gets a temp home.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { EventEmitter } from "node:events";

import { createKanbanService } from "../server/service.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { createSessionReadLane } from "../server/session-reads.mjs";
import { DEFAULT_SETTINGS, emptyUsage, todayKey } from "../server/store.mjs";

// Recent enough for initialDays=30 eligibility, old enough not to be "live".
const T0 = Date.now() - 3_600_000;

/* ------------------------------------------------------------------ */
/* Session fixtures                                                    */
/* ------------------------------------------------------------------ */

function event(type, seq, time, data = {}) {
  return { type, seq, time, data };
}

function writeFileDeep(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function sessionFrames(sessionId, workspaceDir, title, request = "修复登录流程并补测试") {
  const zstd = (chunk) => zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(chunk)}\n`));
  const events = [
    event("session", 1, T0, { id: sessionId, createdAt: T0, cwd: workspaceDir }),
    event("session/title", 3, T0 + 1000, { title, source: { kind: "provider" } }),
    event("user/message", 3, T0 + 2000, { content: [{ type: "text", text: request }] }),
    event("turn/start", 4, T0 + 3000, { turn: 1 }),
    event("assistant/message", 5, T0 + 4000, { message: { content: [{ type: "text", text: "已修复登录流程" }] } }),
    event("todo/write", 6, T0 + 5000, {
      todos: [
        { content: "定位问题", status: "completed" },
        { content: "补充测试", status: "pending" },
      ],
    }),
    event("tool/call", 7, T0 + 6000, { name: "write", callId: "call-1", arguments: JSON.stringify({ path: "README.md" }) }),
    event("tool/result", 8, T0 + 7000, { toolCallId: "call-1", message: { content: [{ type: "text", text: "written" }] } }),
    event("deliverables/presented", 9, T0 + 8000, { files: [{ path: "README.md", description: "说明" }] }),
    event("turn/end", 10, T0 + 9000, { turn: 1, reason: { kind: "completed" } }),
  ];
  return Buffer.concat(events.map(zstd));
}

/**
 * Seed N main sessions, each in its own workspace (distinct workspaceId keeps
 * the duplicate-merge phase from collapsing cards across sessions).
 */
function seedSessions(home, sessionIds) {
  const workspaces = {};
  const workspaceIds = [];
  for (const [index, sessionId] of sessionIds.entries()) {
    const workspaceId = `ws-${index}`;
    workspaceIds.push(workspaceId);
    const workspaceDir = path.join(home, `workspace-${index}`);
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, "README.md"), `# demo ${index}\n`);
    writeFileDeep(path.join(home, "sessions", "escaped-demo", sessionId, SESSION_FILE_NAME), sessionFrames(sessionId, workspaceDir, `会话 ${index}`));
    writeFileDeep(
      path.join(home, "storages", "session_projcache", "sessions", `${sessionId}.json`),
      JSON.stringify({
        record: {
          identity: { createdAt: T0, cwd: workspaceDir },
          rows: {
            title: { val: `会话 ${index}` },
            sessionStats: { val: { turns: 1 } },
            timeContext: { val: { lastMessageTime: T0 + 9000 } },
          },
        },
      }),
    );
    workspaces[workspaceId] = {
      path: workspaceDir,
      title: `Workspace ${index}`,
      sessionIds: [sessionId],
      createdAt: new Date(T0).toISOString(),
      updatedAt: new Date(T0 + 9000).toISOString(),
    };
  }
  writeFileDeep(
    path.join(home, "storages", "workspace.json"),
    JSON.stringify({ global: { workspaceIds }, tables: { workspaces } }),
  );
}

/* ------------------------------------------------------------------ */
/* HTTP harness                                                        */
/* ------------------------------------------------------------------ */

class MockResponse {
  constructor() {
    this.status = null;
    this.headers = null;
    this.body = "";
    this.headersSent = false;
    this.writableEnded = false;
    this.destroyed = false;
  }

  writeHead(status, headers) {
    this.status = status;
    this.headers = headers;
    this.headersSent = true;
  }

  write() {
    return true;
  }

  end(chunk) {
    if (chunk !== undefined && chunk !== "") this.body += String(chunk);
    this.writableEnded = true;
  }

  flushHeaders() {}
}

function call(service, { method = "GET", route = "/state", body } = {}) {
  const req = new EventEmitter();
  req.headers = body !== undefined ? { "content-type": "application/json" } : {};
  req.destroyed = false;
  req.destroy = () => {
    req.destroyed = true;
  };
  const res = new MockResponse();
  const url = new URL(`http://plugin.local${route}`);
  const pending = service.handle(req, res, { route, url, method });
  if (body !== undefined) {
    req.emit("data", Buffer.from(JSON.stringify(body)));
    req.emit("end");
  }
  return pending.then(() => {
    let json = null;
    try {
      json = JSON.parse(res.body);
    } catch {
      /* non-JSON */
    }
    return { status: res.status, json };
  });
}

function command(service, op, payload = {}) {
  return call(service, { method: "POST", route: "/command", body: { op, payload } });
}

async function getState(service) {
  return (await call(service)).json;
}

async function runScan(service, mode = "full") {
  const started = await command(service, "scan.start", { mode });
  assert.equal(started.status, 200, `scan.start failed: ${JSON.stringify(started.json)}`);
  const deadline = Date.now() + 5000;
  for (;;) {
    const state = await getState(service);
    if (state.scan.state !== "running") return state;
    if (Date.now() > deadline) throw new Error("scan did not finish in time");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Poll `predicate` until true (bounded); used to wait for a held provider call. */
async function waitFor(predicate, { timeoutMs = 2000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Poll the board until the current scan finishes (for tests that start one). */
async function waitForScan(service) {
  const deadline = Date.now() + 5000;
  for (;;) {
    const state = await getState(service);
    if (state.scan.state !== "running") return state;
    if (Date.now() > deadline) throw new Error("scan did not finish in time");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** A provider call that stays open until `resolve()` — proves the AI mutex. */
function deferredScript(inner) {
  let open;
  const gate = new Promise((resolve) => {
    open = resolve;
  });
  return { script: () => gate.then(() => inner), resolve: () => open() };
}

/* ------------------------------------------------------------------ */
/* Fake DSH host (ctx.llm + ctx.agentDefaultModel)                     */
/* ------------------------------------------------------------------ */

const TASK_PAYLOAD = (title = "修复登录流程") => ({
  sessionSummary: "修复登录并补测试",
  ignore: false,
  tasks: [
    {
      title,
      goal: "登录可用并通过测试",
      status: "in_progress",
      progress: 50,
      priority: "P1",
      tags: [],
      keyFacts: [],
      issues: [],
      nextSteps: [],
      subtasks: [],
      evidence: [],
      confidence: 0.8,
      reason: "已修复一半",
      mergeWith: null,
    },
  ],
});

function okScript(payload = TASK_PAYLOAD(), usage = { inputTokens: 1200, outputTokens: 300, totalTokens: 1500 }) {
  return [
    { type: "text-delta", index: 0, text: JSON.stringify(payload) },
    { type: "usage", usage },
    { type: "finish", reason: { kind: "stop" } },
  ];
}

function ignoreScript() {
  return [
    { type: "text-delta", index: 0, text: JSON.stringify({ sessionSummary: "无委托", ignore: true, tasks: [] }) },
    { type: "usage", usage: { inputTokens: 900, outputTokens: 20, totalTokens: 920 } },
    { type: "finish", reason: { kind: "stop" } },
  ];
}

function appendTurn(home, id, firstSeq = 11) {
  const items = [
    event("user/message", firstSeq, T0 + 60_000, { content: [{ type: "text", text: "把回归结果补进交付报告" }] }),
    event("turn/start", firstSeq + 1, T0 + 61_000, { turn: firstSeq }),
    event("turn/end", firstSeq + 2, T0 + 62_000, { turn: firstSeq, reason: { kind: "completed" } }),
  ];
  const frames = items.map((item) => zlib.zstdCompressSync(Buffer.from(JSON.stringify(item) + "\n")));
  fs.appendFileSync(path.join(home, "sessions", "escaped-demo", id, SESSION_FILE_NAME), Buffer.concat(frames));
}

test("an ignored AI verdict survives rescans and restart until the next user task", async (t) => {
  const id = "sess-01";
  const { home, service, host } = await setup(t, { sessionIds: [id], host: makeHost({ scripts: [ignoreScript()] }) });
  assert.equal((await runScan(service)).tasks.length, 0);
  assert.equal((await runScan(service, "incremental")).tasks.length, 0);
  assert.equal(host.streams.length, 1);
  service.stop();

  const reopened = createKanbanService({ ctx: host.ctx });
  try {
    assert.equal((await runScan(reopened)).tasks.length, 0);
    appendTurn(home, id);
    const changed = await runScan(reopened, "incremental");
    assert.equal(changed.tasks.length, 1);
    assert.equal(changed.tasks[0].primarySessionId, id);
  } finally {
    reopened.stop();
  }
});

test("an ignored verdict survives an identical rewrite but not replaced owner text at the same sequence", async t => {
  const id = "sess-restored";
  const host = makeHost({ scripts: [ignoreScript(), okScript()] });
  const { home, service } = await setup(t, { sessionIds: [id], host });
  const file = path.join(home, "sessions", "escaped-demo", id, SESSION_FILE_NAME);
  assert.equal((await runScan(service)).tasks.length, 0);
  fs.writeFileSync(file, fs.readFileSync(file));
  assert.equal((await runScan(service)).tasks.length, 0);
  assert.equal(host.streams.length, 1);
  service.stop();
  fs.writeFileSync(file, sessionFrames(id, path.join(home, "workspace-0"), "会话 0", "修复下载流程并补测试"));
  const reopened = createKanbanService({ ctx: host.ctx });
  try {
    const changed = await runScan(reopened, "incremental");
    assert.equal(changed.scan.aiCalls, 1);
    assert.equal(changed.tasks.length, 1);
    assert.match(JSON.stringify(host.streams[1].messages), /修复下载流程/);
    assert.equal((await runScan(reopened)).scan.aiDue, 0);
  } finally { reopened.stop(); }
});

test("an older ignored cache learns the input key without a new model call", async t => {
  const id = "sess-legacy";
  const host = makeHost({ scripts: [ignoreScript(), okScript()] });
  const { home, service } = await setup(t, { sessionIds: [id], host });
  assert.equal((await runScan(service)).tasks.length, 0);
  service.stop();
  const { sessions } = readCacheFile(home);
  delete sessions[id].meta.aiIgnoreInput;
  writeCacheFile(home, sessions);
  const reopened = createKanbanService({ ctx: host.ctx });
  try {
    assert.equal((await runScan(reopened, "incremental")).tasks.length, 0);
    assert.equal(host.streams.length, 1);
    assert.match(readCacheFile(home).sessions[id].meta.aiIgnoreInput, /^[a-f0-9]{64}$/);
    assert.equal((await command(reopened, "session.ignore", { sessionId: id })).status, 200);
    fs.writeFileSync(path.join(home, "sessions", "escaped-demo", id, SESSION_FILE_NAME),
      sessionFrames(id, path.join(home, "workspace-0"), "会话 0", "整理现有样本并生成报告"));
    assert.equal((await runScan(reopened)).tasks.length, 0);
    assert.equal(host.streams.length, 1);
  } finally { reopened.stop(); }
});

for (const revoke of ["ignore", "exclude"]) {
  test(`scan checks ${revoke} after async model preparation without cancelling another session`, async t => {
    const gate = Promise.withResolvers();
    const host = makeHost({ scripts: [okScript(), okScript()] });
    let preparing = 0;
    host.llm.prepareCall = async config => {
      preparing++;
      await gate.promise;
      return { config, stream: host.llm.stream };
    };
    const { service } = await setup(t, { sessionIds: ["first", "second"], host });
    assert.equal((await command(service, "scan.start")).status, 200);
    try {
      await waitFor(() => preparing === 2);
      assert.equal(host.streams.length, 0);
      const res = revoke === "ignore" ? await command(service, "session.ignore", { sessionId: "first" }) :
        await command(service, "settings.update", { patch: { excludeWorkspaces: ["ws-0"] } });
      assert.equal(res.status, 200);
    } finally { gate.resolve(); }
    const board = await waitForScan(service);
    assert.equal(host.streams.length, 1);
    assert.match(JSON.stringify(host.streams[0].messages), /会话 1/);
    assert.equal(board.scan.aiFailures, 0);
    assert.deepEqual(board.tasks.map(task => task.primarySessionId), ["second"]);
  });
}

test("restoring a real JSON export keeps a fifteen-day-old session outside the three-day AI window", async t => {
  const clock = Date.now;
  t.mock.method(Date, "now", () => clock() + 15 * 86_400_000);
  const { service, host } = await setup(t, { sessionIds: ["older"], host: makeHost({ scripts: [okScript()] }),
    state: { settings: { autoScan: true, initialDays: 30, scanIntervalSeconds: 60 } } });
  const apply = async (op, payload) => {
    const r = await command(service, op, payload);
    assert.equal(r.status, 200);
    return r.json.data;
  };
  await apply("settings.update", { patch: { autoScan: true } });
  const backup = (await call(service, { route: "/export" })).json;
  await apply("settings.update", { patch: { initialDays: 3, scanIntervalSeconds: 300 } });
  await runScan(service, "incremental");
  assert.equal(host.streams.length, 0);
  const preview = await apply("backup.preview", { backup });
  await apply("backup.restore", { backup, ...preview });
  const after = await runScan(service, "incremental");
  assert.deepEqual([host.streams.length, after.settings.initialDays, after.settings.scanIntervalSeconds], [0, 3, 300]);
  assert.equal(after.settings.aiEnabled, true);
  assert.equal(preview.consent.initialDays, 3);
  assert.equal(preview.consent.scanIntervalSeconds, 300);
  assert.equal((await runScan(service, "full")).scan.aiCalls, 1);
});

test("shortening the active window during incremental scan stops retries but full history remains explicit", async t => {
  // Advance the cutoff while keeping polling deadlines on a running clock.
  const now = Date.now;
  t.mock.method(Date, "now", () => now() + 5 * 86_400_000);
  const gate = deferredScript(okScript("invalid"));
  const host = makeHost({ scripts: [gate.script, okScript()] });
  const { service } = await setup(t, { sessionIds: ["older"], host, state: { settings: { initialDays: 30 } } });
  assert.equal((await command(service, "scan.start", { mode: "incremental" })).status, 200);
  try {
    await waitFor(() => host.streams.length === 1);
    assert.equal((await command(service, "settings.update", { patch: { initialDays: 1 } })).status, 200);
  } finally { gate.resolve(); }
  assert.equal((await waitForScan(service)).tasks.length, 0);
  assert.equal(host.streams.length, 1);
  assert.equal((await runScan(service, "full")).scan.aiCalls, 1);
});

for (const stage of ["prepare", "correction", "response", "unchanged"]) {
  test(`explicit analysis checks current workspace ownership during ${stage}`, async t => {
    const gate = deferredScript(stage === "correction" ? okScript("bad") : okScript());
    const host = makeHost({ scripts: [gate.script, okScript()] });
    let preparing = false;
    const prepared = Promise.withResolvers();
    host.llm.prepareCall = async config => {
      preparing = true;
      if (stage === "prepare") await prepared.promise;
      return { config, stream: host.llm.stream };
    };
    const { service, home } = await setup(t, { sessionIds: ["source", "outside"], host,
      state: { settings: { excludeWorkspaces: ["ws-1"] } } });
    const { id, updatedAt } = (await command(service, "task.create", { title: "Keep this title", sessionId: "source" })).json.data;
    const pending = command(service, "task.analyze", { id, expectedUpdatedAt: updatedAt });
    try {
      await waitFor(() => stage === "prepare" ? preparing : host.streams.length === 1);
      if (stage !== "unchanged") {
        const file = path.join(home, "storages", "workspace.json");
        const registry = JSON.parse(fs.readFileSync(file));
        registry.tables.workspaces["ws-0"].sessionIds = [];
        registry.tables.workspaces["ws-1"].sessionIds.push("source");
        fs.writeFileSync(file + ".next", JSON.stringify(registry));
        fs.renameSync(file + ".next", file);
      }
    } finally { prepared.resolve(); gate.resolve(); }
    const reply = await pending;
    const board = await getState(service);
    assert.equal(host.streams.length, stage === "prepare" ? 0 : 1);
    assert.equal(board.usage.budgetUsed, 1);
    if (stage === "unchanged") {
      assert.equal(reply.status, 200);
      assert.equal(reply.json.data.engine, "llm");
    } else {
      assert.equal(reply.status, 409);
      assert.equal(reply.json.error, "revision-conflict");
      assert.equal(board.tasks[0].updatedAt, updatedAt);
      assert.equal(board.tasks[0].title, "Keep this title");
    }
  });
}

test("an edited card stops explicit format retries and still reports a revision conflict", async t => {
  const gate = deferredScript(okScript("invalid"));
  const host = makeHost({ scripts: [gate.script, okScript()] });
  const { service } = await setup(t, { sessionIds: ["edited"], host });
  const { id } = (await command(service, "task.create", { title: "原始标题", sessionId: "edited" })).json.data;
  const pending = command(service, "task.analyze", { id });
  try {
    await waitFor(() => host.streams.length === 1);
    assert.equal((await command(service, "task.update", { id, patch: { title: "已修改" } })).status, 200);
  } finally { gate.resolve(); }
  assert.equal((await pending).status, 409);
  assert.equal(host.streams.length, 1);
  assert.equal((await getState(service)).usage.budgetUsed, 1);
});

for (const retry of ["correction", "compact"]) {
  test(`scan retracts an out-of-scope ${retry} retry while keeping the first reservation`, async t => {
    const gate = deferredScript(retry === "compact" ? [{ type: "finish", reason: { kind: "max-tokens" } }] : okScript("bad"));
    const host = makeHost({ scripts: [gate.script, okScript()] });
    const { service } = await setup(t, { sessionIds: ["outside"], host });
    assert.equal((await command(service, "scan.start")).status, 200);
    try {
      await waitFor(() => host.streams.length === 1);
      assert.equal((await command(service, "session.ignore", { sessionId: "outside" })).status, 200);
    } finally { gate.resolve(); }
    const board = await waitForScan(service);
    assert.equal(host.streams.length, 1);
    assert.equal(board.scan.aiAttempts, 1);
    assert.equal(board.usage.budgetUsed, 1);
    assert.equal(board.scan.aiFailures, 0);
    assert.equal(board.tasks.length, 0);
  });
}

for (const action of ["move", "rename", "notes"]) {
  test(`scan applies a card-specific verdict only to its original context after ${action}`, async t => {
    const id = "sess-move", answer = TASK_PAYLOAD();
    answer.tasks[0].nextSteps = ["旧卡专有内容"];
    const gate = deferredScript(okScript(answer));
    const host = makeHost({ scripts: [gate.script, okScript()] });
    const { home, service } = await setup(t, { sessionIds: [id], host });
    const first = (await command(service, "task.create", { title: "旧卡专有内容", sessionId: id })).json.data;
    const second = (await command(service, "task.create", { title: "新卡" })).json.data;
    assert.equal((await command(service, "scan.start")).status, 200);
    try {
      await waitFor(() => host.streams.length === 1);
      assert.match(JSON.stringify(host.streams[0].messages), /旧卡专有内容/);
      if (action === "move") {
        assert.equal((await command(service, "task.linkSession", { id: first.id, sessionId: id, remove: true })).status, 200);
        assert.equal((await command(service, "task.linkSession", { id: second.id, sessionId: id })).status, 200);
      } else {
        const patch = action === "rename" ? { title: "手动更新" } : { notes: "手动更新" };
        assert.equal((await command(service, "task.update", { id: first.id, patch })).status, 200);
      }
    } finally { gate.resolve(); }
    const board = await waitForScan(service);
    const owner = board.tasks.find(row => row.primarySessionId === id);
    assert.equal(board.scan.aiCalls, 1);
    assert.equal(board.usage.budgetUsed, 1);
    const checkpoint = readCacheFile(home).sessions[id].meta;
    if (action === "notes") {
      assert.equal(owner.notes, "手动更新");
      assert.deepEqual(owner.nextSteps, ["旧卡专有内容"]);
      assert.ok(checkpoint.aiAt);
    } else {
      assert.equal(owner.title, action === "rename" ? "手动更新" : "新卡");
      assert.ok(!owner.nextSteps?.includes("旧卡专有内容"));
      assert.ok(!checkpoint.aiAt);
      assert.equal(board.scan.aiPending, 1);
      assert.equal((await runScan(service, "incremental")).scan.aiCalls, 1);
      assert.doesNotMatch(JSON.stringify(host.streams[1].messages), /旧卡专有内容/);
    }
  });
}

test("an unsolicited provider abort cools down the session just like a provider error", async t => {
  const id = "sess-remote-stop";
  const host = makeHost({ scripts: [[{ type: "finish", reason: { kind: "aborted" } }], okScript()] });
  const { home, service } = await setup(t, { sessionIds: [id], host });
  const first = await runScan(service);
  assert.equal(first.scan.aiFailures, 1);
  assert.equal(first.scan.aiCalls, 0);
  assert.ok(readCacheFile(home).sessions[id].meta.aiErrorAt);
  assert.equal((await runScan(service)).usage.budgetUsed, 1);
  assert.equal(host.streams.length, 1);
});

test("manual analysis checkpoints the latest parsed turn and does not pay for it again", async (t) => {
  const id = "sess-01";
  const host = makeHost({ scripts: [okScript(), okScript(), okScript()] });
  const { home, service } = await setup(t, { sessionIds: [id], host });
  const [task] = (await runScan(service)).tasks;
  appendTurn(home, id);
  const analysis = await command(service, "task.analyze", { id: task.id });
  assert.equal(analysis.status, 200);
  assert.equal(analysis.json.data.task.sessions[0].seqEnd, 13);
  const checkpoint = readCacheFile(home).sessions[id].meta;
  assert.equal(checkpoint.aiLastSeq, 13);
  assert.equal(checkpoint.lastEventSeq, 13);
  assert.equal(checkpoint.aiUserCount, 2);
  const state = await runScan(service, "incremental");
  assert.equal(state.scan.aiDue, 0);
  assert.equal(host.streams.length, 2);
});

test("the current DSH todo wins when the model disagrees on completion", async (t) => {
  const payload = TASK_PAYLOAD();
  payload.tasks[0].subtasks = [{ text: "补充测试", done: true, seq: 6 }];
  const { service } = await setup(t, { sessionIds: ["sess-01"], host: makeHost({ scripts: [okScript(payload), okScript(payload)] }) });
  const [task] = (await runScan(service)).tasks;
  const assertTodoProgress = (card) => {
    const matches = card.subtasks.filter((item) => item.text === "补充测试");
    assert.equal(matches.length, 1);
    assert.equal(matches[0].source, "todo");
    assert.equal(matches[0].done, false);
    assert.equal(card.progress, 50);
  };
  assertTodoProgress(task);
  const analysis = await command(service, "task.analyze", { id: task.id });
  assert.equal(analysis.status, 200);
  assertTodoProgress(analysis.json.data.task);
});

test("reanalysis keeps a current ratio and the owner's decisions despite guessed steps and colliding progress facts", async t => {
  const plan = TASK_PAYLOAD();
  Object.assign(plan.tasks[0], {
    progress: 93,
    keyFacts: [{ kind: "decision", text: "Review the scope" }, { kind: "progress", text: "Invented progress 93%", seq: 6 }],
    subtasks: [{ text: "Optional screen-reader check", done: false, seq: 5 }],
    milestones: [{ text: "Invented progress 93%", done: true, seq: 6 }],
  });
  const rejected = TASK_PAYLOAD();
  rejected.tasks[0].subtasks = [{ text: "Invented automatic sign-off", done: true, seq: 5 }];
  const host = makeHost({ scripts: [okScript(plan), okScript(rejected), okScript(rejected), okScript(plan)] });
  const { service } = await setup(t, { sessionIds: ["progress-case"], host });
  const [task] = (await runScan(service)).tasks;
  const review = async () => (await command(service, "task.analyze", { id: task.id })).json.data.task;
  const suggestion = task.subtasks.find(s => s.source === "ai");
  assert.equal(suggestion.done, false);
  for (const current of [task, await review()]) {
    assert.equal(current.progress, 50);
    assert.ok(current.keyFacts.some(item => item.kind === "progress" && item.text.includes("1/2")));
    assert.equal(new Set(current.keyFacts.map(item => item.id)).size, current.keyFacts.length);
    assert.doesNotMatch(JSON.stringify([current.keyFacts, current.milestones, current.subtasks]), /Invented/);
    assert.deepEqual(current.subtasks.find(s => s.id === suggestion.id), suggestion);
  }
  await command(service, "task.toggleSubtask", { id: task.id, subtaskId: suggestion.id, done: true });
  await command(service, "task.update", { id: task.id, patch: { progress: 41 }, lockFields: ["progress"] });
  for (const current of [await review(), await review()]) {
    assert.equal(current.progress, 41);
    assert.equal(current.subtasks.find(s => s.id === suggestion.id).doneByUser, true);
    assert.equal(current.subtasks.filter(s => s.text === suggestion.text).length, 1);
  }
});

test("a native completion never fabricates checkmarks for extra steps invented by a model", async t => {
  const answer = TASK_PAYLOAD();
  Object.assign(answer.tasks[0], { status: "done", subtasks: [
    { text: "Proposed later publication", done: false }, { text: "Fictional acceptance", done: true },
  ] });
  const id = "real-checks";
  const { service, home } = await setup(t, { sessionIds: [id], host: makeHost({ scripts: [okScript(answer), okScript(answer)] }) });
  const file = path.join(home, "sessions", "escaped-demo", id, SESSION_FILE_NAME);
  const append = (type, seq, data) => fs.appendFileSync(file, zlib.zstdCompressSync(Buffer.from(JSON.stringify(event(type, seq, T0 + seq * 1000, data)) + "\n")));
  append("todo/write", 11, { todos: [{ content: "Review requested edits", status: "completed" }] });
  append("turn/end", 12, { reason: { kind: "completed" } });
  const [task] = (await runScan(service)).tasks;
  for (const current of [task, (await command(service, "task.analyze", { id: task.id })).json.data.task]) {
    assert.equal(current.ai.engine, "llm");
    assert.equal(current.completionBasis, "session_todos");
    assert.equal(current.progress, 100);
    assert.deepEqual(current.subtasks.map(item => [item.text, item.done]), [["Review requested edits", true]]);
  }
});

test("a cancelled scan resumes unapplied updates even when the log is unchanged and AI is disabled", async (t) => {
  const held = deferredScript(okScript());
  const host = makeHost({ scripts: [okScript(), held.script] });
  const { home, service } = await setup(t, { sessionIds: ["sess-a-refresh", "sess-z-hold"], host,
    state: { settings: { dailyAiCallLimit: 10 }, usage: { date: todayKey(), calls: 9, tokens: 0 } } });
  const first = await runScan(service);
  const existing = first.tasks.find((task) => task.primarySessionId === "sess-a-refresh");
  assert.equal(existing?.ai?.engine, "llm");
  const log = path.join(home, "sessions", "escaped-demo", "sess-a-refresh", SESSION_FILE_NAME);
  fs.appendFileSync(log, zlib.zstdCompressSync(Buffer.from(JSON.stringify(event(
    "session/title", 11, T0 + 10000, { title: "取消后仍应应用的新标题", source: { kind: "provider" } },
  )) + "\n")));
  await command(service, "settings.update", { patch: { dailyAiCallLimit: 12 } });
  assert.equal((await command(service, "scan.start", { mode: "incremental" })).status, 200);
  try {
    await waitFor(() => host.streams.length === 2);
    assert.equal((await command(service, "scan.cancel")).json.data.cancelling, true);
    const cancelled = await waitForScan(service);
    assert.equal(cancelled.scan.cancelled, true);
    assert.equal(cancelled.tasks.find((task) => task.id === existing.id).sessions[0].title, existing.sessions[0].title);
  } finally {
    held.resolve();
  }
  await command(service, "settings.update", { patch: { aiEnabled: false } });
  assert.equal((await command(service, "scan.start", { mode: "incremental" })).status, 200);
  const recovered = await waitForScan(service);
  assert.equal(recovered.tasks.find((task) => task.id === existing.id).sessions[0].title, "取消后仍应应用的新标题");
});

function errorScript(code) {
  return [
    { type: "usage", usage: { inputTokens: 10, outputTokens: 0, totalTokens: 10 } },
    { type: "finish", reason: { kind: "error", failure: { code, message: `${code} failed` } } },
  ];
}

/**
 * @param {object} options
 * @param {boolean} [options.noLlm] host composition without the native llm service.
 * @param {Array<Array<object>>} [options.scripts] one chunk script per analyze call.
 * @param {Array<{id:string,name?:string}>} [options.providers] registered provider routes.
 * @param {object} [options.models] provider id -> model list | Error | function.
 * @param {{provider:string,model:string}|null} [options.defaultSelection]
 */
function makeHost({
  noLlm = false,
  scripts = [],
  providers = [{ id: "deepseek-account", name: "DeepSeek Account" }],
  models = { "deepseek-account": [{ id: "deepseek-flash", name: "DeepSeek Flash" }] },
  defaultSelection = { provider: "deepseek-account", model: "deepseek-flash" },
} = {}) {
  const streams = [];
  const listModelCalls = [];
  const warns = [];
  const onHandlers = [];
  const queue = [...scripts];
  const llm = {
    stream(options) {
      streams.push(options);
      const script = queue.shift() || errorScript("EMPTY_SCRIPT");
      return (async function* replay() {
        // A script may be a factory returning a promise: mutex tests use it to
        // hold one provider call open while they probe concurrent commands.
        const chunks = typeof script === "function" ? await script() : script;
        for (const chunk of chunks) yield chunk;
      })();
    },
    listProviders() {
      return providers.map((provider) => ({ ...provider }));
    },
    async listModels(providerId) {
      listModelCalls.push(providerId);
      const entry = models[providerId];
      if (entry instanceof Error) throw entry;
      if (typeof entry === "function") return entry();
      return (entry || []).map((model) => ({
        provider: providerId,
        id: model.id,
        name: model.name || model.id,
      }));
    },
  };
  const ctx = {
    logger: {
      info() {},
      warn(message) {
        warns.push(String(message));
      },
    },
    get(name) {
      if (name === "llm") return noLlm ? undefined : llm;
      if (name === "agentDefaultModel") {
        if (!defaultSelection) return undefined;
        return {
          currentSelection: () => ({ ...defaultSelection, reasoningEffort: "max" }),
        };
      }
      return undefined;
    },
    on(event, handler) {
      onHandlers.push({ event, handler });
      return () => {};
    },
  };
  return { ctx, llm, streams, listModelCalls, warns, queue };
}

/* ------------------------------------------------------------------ */
/* Setup                                                               */
/* ------------------------------------------------------------------ */

function writeStateFile(home, { settings = {}, usage = {}, tasks = [] } = {}) {
  const dir = path.join(home, "storages", "super-kanban");
  fs.mkdirSync(dir, { recursive: true });
  const state = {
    version: 2,
    savedAt: new Date().toISOString(),
    tasks,
    settings: { ...DEFAULT_SETTINGS, autoScan: false, aiEnabled: true, ...settings },
    usage: { ...emptyUsage(), ...usage },
    ignoredSessions: [],
    suppressedSessions: [],
    deletedLog: [],
    workspaces: [],
    activity: [],
    scan: { state: "idle", message: "等待首次扫描" },
  };
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(state));
}

function writeCacheFile(home, sessions) {
  const dir = path.join(home, "storages", "super-kanban");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "sessions-cache.json"), JSON.stringify({ version: 2, updatedAt: new Date().toISOString(), sessions }));
}

function readCacheFile(home) {
  return JSON.parse(fs.readFileSync(path.join(home, "storages", "super-kanban", "sessions-cache.json"), "utf8"));
}

async function setup(t, { sessionIds = [], state = {}, cache = null, host = makeHost(), serviceOptions = {} } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-aibudget-"));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  if (sessionIds.length) seedSessions(home, sessionIds);
  writeStateFile(home, state);
  if (cache) writeCacheFile(home, cache);
  const service = createKanbanService({ ctx: host.ctx, ...serviceOptions });
  // Keep the autonomous scanner out of the assertions: state already has
  // autoScan=false, but a stale prepare() could flip it back on.
  await command(service, "settings.update", { patch: { autoScan: false } });
  t.after(() => {
    try {
      service.stop();
    } catch {
      /* already stopped */
    }
    try {
      fs.rmSync(home, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
  });
  return { home, service, host };
}

function aiTasks(state, engine) {
  return state.tasks.filter((task) => task.ai && task.ai.engine === engine);
}

/* ------------------------------------------------------------------ */
/* Budget: auto                                                        */
/* ------------------------------------------------------------------ */

test("auto budget analyzes every due session and reports no remainder", async (t) => {
  const host = makeHost({
    scripts: [okScript(TASK_PAYLOAD("修复登录流程")), okScript(TASK_PAYLOAD("更新部署文档")), okScript(TASK_PAYLOAD("补充单元测试"))],
  });
  const { service } = await setup(t, { sessionIds: ["sess-01", "sess-02", "sess-03"], host });

  const state = await runScan(service);
  const scan = state.scan;
  assert.equal(scan.state, "done");
  assert.equal(scan.aiDue, 3);
  assert.equal(scan.aiBudget, 3, "auto budget = min(due sessions, daily remaining)");
  assert.equal(scan.aiCalls, 3);
  assert.equal(scan.aiAttempts, 3);
  assert.equal(scan.aiPending, 0);
  assert.equal(scan.aiDeferredReason, null);
  assert.match(scan.message, /AI 3 次\/4500 tokens/);
  assert.doesNotMatch(scan.message, /剩余/);
  assert.equal(host.streams.length, 3);
  // The deprecated settings.model must never be used as the request model.
  for (const options of host.streams) {
    assert.equal(options.provider, "deepseek-account");
    assert.equal(options.model, "deepseek-flash");
    assert.equal("sessionId" in options, false);
  }
  const llmTasks = aiTasks(state, "llm");
  assert.equal(llmTasks.length, 3);
  for (const task of llmTasks) {
    assert.equal(task.ai.provider, "deepseek-account");
    assert.equal(task.ai.model, "deepseek-flash");
  }
  // usage is post-scan: 3 calls / 4500 tokens recorded for today.
  assert.equal(state.usage.calls, 3);
  assert.equal(state.usage.tokens, 4500);
});

/* ------------------------------------------------------------------ */
/* Budget: fixed / daily caps                                          */
/* ------------------------------------------------------------------ */

test("fixed budget truncates the scan and reports the remaining sessions", async (t) => {
  const scripts = Array.from({ length: 5 }, (_value, index) => okScript(TASK_PAYLOAD(`任务方向 ${index}`)));
  const host = makeHost({ scripts });
  const { service } = await setup(t, {
    sessionIds: ["sess-01", "sess-02", "sess-03", "sess-04", "sess-05", "sess-06", "sess-07", "sess-08"],
    state: { settings: { aiBudgetMode: "fixed", maxAiCallsPerScan: 5 } },
    host,
  });

  const state = await runScan(service);
  const scan = state.scan;
  assert.equal(scan.aiDue, 8);
  assert.equal(scan.aiBudget, 5);
  assert.equal(scan.aiCalls, 5);
  assert.equal(scan.aiAttempts, 5);
  assert.equal(scan.aiPending, 3, "aiPending counts sessions that got no AI verdict");
  assert.equal(scan.aiDeferredReason, "budget");
  assert.match(scan.message, /本次 AI 预算已用完（5 次）其余仅规则/);
  assert.match(scan.message, /剩余 3 个会话下次扫描继续/);
  assert.equal(host.streams.length, 5);
});

test("daily-capped budget reports post-scan usage and resumes after the limit is raised", async (t) => {
  const scripts = [
    okScript(TASK_PAYLOAD("修复登录流程")),
    okScript(TASK_PAYLOAD("更新部署文档")),
    okScript(TASK_PAYLOAD("补充单元测试")),
    okScript(TASK_PAYLOAD("重构计费服务")),
  ];
  const host = makeHost({ scripts });
  const { service } = await setup(t, {
    sessionIds: ["sess-01", "sess-02", "sess-03", "sess-04"],
    // 148/150 used: the daily remainder (2) binds below the fixed cap (5).
    state: { settings: { aiBudgetMode: "fixed", maxAiCallsPerScan: 5 }, usage: { date: todayKey(), calls: 148, tokens: 100 } },
    host,
  });

  const first = await runScan(service);
  assert.equal(first.scan.aiBudget, 2);
  assert.equal(first.scan.aiCalls, 2);
  assert.equal(first.scan.aiPending, 2);
  assert.equal(first.scan.aiDeferredReason, "daily");
  // Post-scan accounting: 148 + 2 = 150, never the stale pre-scan 148/150.
  assert.match(first.scan.message, /今日 AI 预算已用完（150\/150）/);
  assert.doesNotMatch(first.scan.message, /148\/150/);
  assert.match(first.scan.message, /剩余 2 个会话可在看板每日额度重置后扫描/);

  // Raising the daily limit lets the deferred sessions resume on the next scan.
  const patched = await command(service, "settings.update", { patch: { dailyAiCallLimit: 500 } });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.data.dailyAiCallLimit, 500);
  const second = await runScan(service);
  assert.equal(second.scan.aiDue, 2, "only the deferred sessions are still due");
  assert.equal(second.scan.aiCalls, 2);
  assert.equal(second.scan.aiPending, 0);
  assert.equal(second.scan.aiDeferredReason, null);
  assert.match(second.scan.message, /AI 2 次\/3000 tokens/);
});

test("daily budget already exhausted: no calls, rules cards, owner-controlled rescan message", async (t) => {
  const host = makeHost({ scripts: [okScript()] });
  const { service } = await setup(t, {
    sessionIds: ["sess-01", "sess-02"],
    state: { usage: { date: todayKey(), calls: 150, tokens: 5000 } },
    host,
  });

  const state = await runScan(service);
  assert.equal(state.scan.aiDue, 2);
  assert.equal(state.scan.aiBudget, 0);
  assert.equal(state.scan.aiCalls, 0);
  assert.equal(state.scan.aiPending, 2);
  assert.equal(state.scan.aiDeferredReason, "daily");
  assert.equal(host.streams.length, 0, "no provider call may happen when the daily budget is gone");
  assert.match(state.scan.message, /今日 AI 预算已用完（150\/150）/);
  assert.match(state.scan.message, /剩余 2 个会话可在看板每日额度重置后扫描/);
  assert.match(state.scan.message, /本次无 AI 调用/);
  // Rules cards are still produced and existing cards are untouched.
  assert.equal(state.tasks.length, 2);
  for (const task of state.tasks) {
    assert.equal(task.ai.engine, "rules");
    assert.equal(task.ai.model, "");
    assert.equal(task.ai.provider, null);
  }
});

/* ------------------------------------------------------------------ */
/* Priority                                                            */
/* ------------------------------------------------------------------ */

test("AI priority: never-analyzed debt wins over a changed session", async (t) => {
  const host = makeHost({ scripts: [okScript(TASK_PAYLOAD("重构计费服务幂等层"))] });
  // sess-changed already got an AI verdict earlier and has new activity since
  // (the cached signature differs, so this scan re-parses it); sess-debt has
  // never been analyzed. Budget 1 forces a choice between them.
  const cache = {
    "sess-changed": {
      sigKey: "0:0",
      meta: {
        id: "sess-changed",
        origin: "main",
        hasUserMessages: true,
        userCount: 1,
        eventCount: 10,
        deliverableCount: 1,
        errorCount: 0,
        lastActivityAt: T0 + 9000,
        aiAt: new Date(Date.now() - 300_000).toISOString(),
        aiLastSeq: 1,
        aiUserCount: 0,
      },
    },
  };
  const { home, service } = await setup(t, {
    sessionIds: ["sess-changed", "sess-debt"],
    state: { settings: { aiBudgetMode: "fixed", maxAiCallsPerScan: 5 }, usage: { date: todayKey(), calls: 149, tokens: 0 } },
    cache,
    host,
  });
  // Deterministically put the preferred source's preflight one event-loop turn
  // behind the other, without relying on a timing threshold or real disk order.
  const log = id => path.join(home, "sessions", "escaped-demo", id, SESSION_FILE_NAME);
  const slow = log("sess-debt"), fast = log("sess-changed");
  const slowStat = fs.lstatSync(slow), fastStat = fs.lstatSync(fast);
  const lstat = fs.promises.lstat.bind(fs.promises);
  t.mock.method(fs.promises, "lstat", (file, ...args) => {
    if (file === slow) return new Promise(resolve => setImmediate(() => resolve(slowStat)));
    if (file === fast) return Promise.resolve(fastStat);
    return lstat(file, ...args);
  });

  const state = await runScan(service);
  assert.equal(state.scan.aiDue, 2);
  assert.equal(state.scan.aiBudget, 1);
  assert.equal(state.scan.aiCalls, 1);
  assert.equal(state.scan.aiPending, 1);
  const llmCards = aiTasks(state, "llm");
  assert.equal(llmCards.length, 1);
  assert.equal(llmCards[0].primarySessionId, "sess-debt", "the never-analyzed session must spend the only budget unit");
  const rulesCards = aiTasks(state, "rules");
  assert.equal(rulesCards.length, 1);
  assert.equal(rulesCards[0].primarySessionId, "sess-changed");
});

test("AI priority: a stale first choice leaves the last slot for the next eligible source", async (t) => {
  const host = makeHost({ scripts: [okScript()] });
  const { home, service } = await setup(t, {
    sessionIds: ["sess-01-stale", "sess-02-ready"],
    state: { usage: { date: todayKey(), calls: 149, tokens: 0 } }, host,
  });
  const stale = path.join(home, "sessions", "escaped-demo", "sess-01-stale", SESSION_FILE_NAME);
  const lstat = fs.promises.lstat.bind(fs.promises);
  let changed = false;
  t.mock.method(fs.promises, "lstat", (file, ...args) => {
    if (file === stale && !changed) {
      changed = true;
      fs.appendFileSync(stale, zlib.zstdCompressSync(Buffer.from(JSON.stringify(event(
        "session/title", 11, T0 + 10000, { title: "updated before dispatch" },
      )) + "\n")));
    }
    return lstat(file, ...args);
  });
  const state = await runScan(service);
  assert.ok(changed);
  assert.equal(state.scan.aiDue, 2);
  assert.equal(state.scan.aiBudgetUsed, 1);
  assert.equal(host.streams.length, 1);
  assert.deepEqual(aiTasks(state, "llm").map(task => task.primarySessionId), ["sess-02-ready"]);
});

test("AI priority: two funded calls can start before either completes", async (t) => {
  const held = deferredScript(okScript());
  const host = makeHost({ scripts: [held.script, held.script] });
  const { service } = await setup(t, { sessionIds: ["sess-01", "sess-02"],
    state: { usage: { date: todayKey(), calls: 148, tokens: 0 } }, host });
  assert.equal((await command(service, "scan.start", { mode: "full" })).status, 200);
  try { await waitFor(() => host.streams.length === 2, { timeoutMs: 5000 }); }
  finally { held.resolve(); }
  const state = await waitForScan(service);
  assert.equal(state.scan.aiCalls, 2);
  assert.equal(state.scan.aiPending, 0);
});

/* ------------------------------------------------------------------ */
/* Wall clock                                                          */
/* ------------------------------------------------------------------ */

test("AI wall-clock guard defers the remaining sessions", async (t) => {
  const host = makeHost({ scripts: [okScript(), okScript()] });
  const { service } = await setup(t, {
    sessionIds: ["sess-01", "sess-02"],
    host,
    serviceOptions: { aiScanMaxMs: 0 },
  });

  const state = await runScan(service);
  assert.equal(state.scan.aiDue, 2);
  assert.equal(state.scan.aiBudget, 2);
  assert.equal(state.scan.aiCalls, 0);
  assert.equal(state.scan.aiAttempts, 0);
  assert.equal(state.scan.aiPending, 2);
  assert.equal(state.scan.aiDeferredReason, "time");
  assert.match(state.scan.message, /本次 AI 阶段已达 10 分钟上限/);
  assert.match(state.scan.message, /剩余 2 个会话下次扫描继续/);
  assert.equal(host.streams.length, 0);
});

function observeScanWork(beforeRead) {
  const jobs = [];
  return { jobs, makeScanReadLane(home, options) {
    const lane = createSessionReadLane(home, options);
    return { ...lane, async read(job, signal) {
      jobs.push(job.kind);
      if (beforeRead) await beforeRead(job);
      return lane.read(job, signal);
    } };
  } };
}

for (const stage of ["discover", "scanRules"]) {
  for (const change of ["enabled", "available", "provider", "model", "daily"]) {
    test(`manual scan keeps its original permission during ${stage}: ${change}`, async t => {
      const gate = Promise.withResolvers();
      const meter = observeScanWork(job => job.kind === stage ? gate.promise : undefined);
      const defaultSelection = { provider: "alpha", model: "original" };
      const providers = [{ id: "beta" }];
      if (change !== "available") providers.push({ id: "alpha" });
      const host = makeHost({ scripts: [okScript()], providers, defaultSelection });
      const { service } = await setup(t, { sessionIds: ["scope-pin"], host, serviceOptions: meter,
        state: { settings: { aiEnabled: change !== "enabled", dailyAiCallLimit: 10 },
          usage: { budgetUsed: change === "daily" ? 10 : 0 } } });
      // Legacy clients have no expectedRoute. They still cannot gain a
      // recipient, scope or budget between acceptance and the AI phase.
      assert.equal((await command(service, "scan.start")).status, 200);
      try {
        await waitFor(() => meter.jobs.includes(stage));
        if (change === "enabled" || change === "daily") {
          const patch = change === "enabled" ? { aiEnabled: true } : { dailyAiCallLimit: 50 };
          assert.equal((await command(service, "settings.update", { patch })).status, 200);
        } else if (change === "available") providers.push({ id: "alpha" });
        else defaultSelection[change] = change === "provider" ? "beta" : "new";
      } finally { gate.resolve(); }
      const board = await waitForScan(service);
      assert.equal(host.streams.length, 0);
      assert.equal(board.scan.aiBudgetUsed, 0);
      assert.equal(aiTasks(board, "rules").length, 1);
      assert.equal((await runScan(service, "incremental")).scan.aiCalls, 1);
    });
  }
}

for (const stage of ["scanDigest", "prepare", "correction", "taskCitations"]) {
  test(`a live default change during ${stage} invalidates the old manual scan`, async t => {
    let paused = false;
    const gate = Promise.withResolvers();
    const pause = () => { paused = true; return gate.promise; };
    const meter = observeScanWork(job => job.kind === stage ? pause() : undefined);
    const defaultSelection = { provider: "deepseek-account", model: "first" };
    const host = makeHost({ defaultSelection, scripts: [
      stage === "correction" ? async () => { await pause(); return okScript("bad"); } : okScript(),
      okScript(),
    ] });
    if (stage === "prepare") host.llm.prepareCall = async config => {
      await pause();
      return { config, stream: host.llm.stream };
    };
    const { service } = await setup(t, { sessionIds: ["changing-route"], host, serviceOptions: meter });
    const { scanScope } = await getState(service);
    assert.equal((await command(service, "scan.start", { expectedRoute: defaultSelection, expectedScope: scanScope })).status, 200);
    try {
      await waitFor(() => paused);
      defaultSelection.model = "second";
    } finally { gate.resolve(); }
    const board = await waitForScan(service);
    const sent = ["correction", "taskCitations"].includes(stage);
    assert.deepEqual(host.streams.map(call => call.model), sent ? ["first"] : []);
    assert.equal(board.scan.aiBudgetUsed, stage === "scanDigest" ? 0 : 1);
    assert.equal(board.scan.aiFailures, 0);
    assert.equal(aiTasks(board, "rules").length, 1);
    assert.equal(board.scan.aiDeferredReason, "settings");
  });
}

for (const retry of [false, true]) {
  test(`${retry ? "scan.retry" : "scan.start"} honors local-only or stale recipients from a click`, async t => {
    const host = makeHost({ scripts: [okScript()] });
    const { service, home } = await setup(t, { sessionIds: ["click"], host });
    const file = path.join(home, "sessions", "escaped-demo", "click", SESSION_FILE_NAME);
    const bytes = fs.readFileSync(file);
    for (const expectedRoute of [null, {}, { provider: "other", model: "deepseek-flash" },
      { provider: "deepseek-account", model: "other" }]) {
      const payload = { expectedRoute };
      if (retry) {
        fs.writeFileSync(file, "fixture incomplete");
        const { scan } = await runScan(service, "incremental");
        assert.equal(scan.sessionReadFailures, 1);
        fs.writeFileSync(file, bytes);
        Object.assign(payload, { startedAt: scan.startedAt, id: "click" });
      }
      payload.expectedScope = (await getState(service)).scanScope;
      assert.equal((await command(service, retry ? "scan.retry" : "scan.start", payload)).status, 200);
      const board = await waitForScan(service);
      assert.equal(host.streams.length, 0);
      assert.equal(board.scan.aiBudgetUsed, 0);
      assert.equal(board.scan.mode, "incremental");
      assert.equal(aiTasks(board, "rules").length, 1);
    }
    const { scanScope, aiRoute: { provider, model } } = await getState(service);
    assert.equal((await command(service, "scan.start", { expectedScope: scanScope, expectedRoute: { provider, model } })).status, 200);
    assert.equal((await waitForScan(service)).scan.aiCalls, 1);
  });
}

test("manual scan rejects a stale scope before discovery, and never widens exclusions while waiting", async t => {
  const gate = Promise.withResolvers();
  const meter = observeScanWork(job => job.kind === "discover" ? gate.promise : undefined);
  const host = makeHost({ scripts: [okScript(), okScript()] });
  const { service } = await setup(t, { sessionIds: ["allowed", "excluded", "revoked", "ignored"], host, serviceOptions: meter,
    state: { settings: { excludeWorkspaces: ["ws-1"] } } });
  const change = patch => command(service, "settings.update", { patch });
  for (const patch of [{ initialDays: 20 }, { aiBudgetMode: "fixed" }, { maxAiCallsPerScan: 10 },
    { dailyAiCallLimit: 50 }, { excludeWorkspaces: [] }]) {
    const expectedScope = (await getState(service)).scanScope;
    assert.equal((await change(patch)).status, 200);
    const stale = await command(service, "scan.start", { expectedScope });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.error, "revision-conflict");
  }
  assert.equal(meter.jobs.length, 0);
  assert.equal((await change({ excludeWorkspaces: ["ws-1"] })).status, 200);
  assert.equal((await command(service, "scan.start")).status, 200);
  try {
    await waitFor(() => meter.jobs.includes("discover"));
    assert.equal((await change({ excludeWorkspaces: ["ws-2"] })).status, 200);
    assert.equal((await change({ excludeWorkspaces: [] })).status, 200);
    assert.equal((await command(service, "session.ignore", { sessionId: "ignored" })).status, 200);
    assert.equal((await command(service, "session.unignore", { sessionId: "ignored" })).status, 200);
  } finally { gate.resolve(); }
  const board = await waitForScan(service);
  assert.equal(host.streams.length, 1);
  assert.deepEqual(board.tasks.map(task => task.primarySessionId), ["allowed"]);
});

test("an explicitly local-only click with an exhausted daily allowance reports that limit", async t => {
  const { service, host } = await setup(t, { sessionIds: ["spent"],
    state: { settings: { dailyAiCallLimit: 10 }, usage: { budgetUsed: 10 } } });
  const { scanScope } = await getState(service);
  assert.equal((await command(service, "scan.start", { expectedRoute: null, expectedScope: scanScope })).status, 200);
  const board = await waitForScan(service);
  assert.equal(host.streams.length, 0);
  assert.equal(board.scan.aiDeferredReason, "daily");
  assert.equal(aiTasks(board, "rules").length, 1);
});

test("turning off automatic scans during discovery stops the pending background scan only", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const entered = Promise.withResolvers(), gate = Promise.withResolvers();
  const meter = observeScanWork(job => {
    if (job.kind === "discover") { entered.resolve(); return gate.promise; }
  });
  const host = makeHost({ scripts: [okScript()] });
  const { service } = await setup(t, { sessionIds: ["background"], host, serviceOptions: meter });
  assert.equal((await command(service, "settings.update", { patch: { autoScan: true } })).status, 200);
  t.mock.timers.tick(3000);
  await entered.promise;
  t.mock.timers.reset();
  try {
    assert.equal((await command(service, "settings.update", { patch: { autoScan: false } })).status, 200);
  } finally { gate.resolve(); }
  const board = await waitForScan(service);
  assert.equal(board.scan.manual, false);
  assert.equal(board.scan.cancelled, true);
  assert.equal(host.streams.length, 0);
  assert.equal(board.tasks.length, 0);
  assert.equal((await runScan(service, "incremental")).scan.aiCalls, 1);
});

for (const [code, reason] of [["MISSING_CREDENTIAL", "credential"], ["ACCOUNT_SIGN_IN_REQUIRED", "sign-in"], ["QUOTA", "quota"]]) {
  test(`a ${reason} failure stops queued dispatch without consuming the remaining board allowance`, async t => {
    const host = makeHost({ scripts: Array.from({ length: 8 }, () => errorScript(code)) });
    const meter = observeScanWork();
    const ids = Array.from({ length: 8 }, (_, i) => `sess-0${i}`);
    const { service } = await setup(t, { sessionIds: ids, host,
      serviceOptions: { makeScanReadLane: meter.makeScanReadLane } });
    const state = await runScan(service);
    assert.ok(host.streams.length >= 1 && host.streams.length <= 2, "already-dispatched work may finish, but no later batch starts");
    assert.equal(state.scan.aiFailures, host.streams.length);
    assert.equal(state.scan.aiFallbackReason, reason);
    assert.equal(state.scan.aiBudgetUsed, host.streams.length);
    assert.equal(state.scan.aiAttempts, host.streams.length);
    assert.equal(state.scan.aiCalls, 0);
    assert.equal(state.scan.aiPending, ids.length);
    assert.equal(state.scan.aiDeferredReason, null, "provider quota is not a board allowance");
    assert.equal(aiTasks(state,"rules").length, ids.length);
    assert.ok(meter.jobs.filter(k => k === "scanDigest").length <= 2);
    assert.doesNotMatch(state.scan.message, /5 分钟后重试|明日继续|每日额度重置/);
    assert.equal(state.lastManualScan?.aiFallbackReason ?? state.lastManualScan?.scan?.aiFallbackReason, reason);
    // Changing the route immediately retries on unchanged data, including
    // sources that never reached the unavailable provider.
    host.queue.splice(0, host.queue.length, ...ids.map(() => okScript()));
    await command(service, "settings.model", { provider:"deepseek-account", model:"replacement" });
    const recovered = await runScan(service, "incremental");
    assert.equal(recovered.scan.aiCalls, ids.length);
    assert.equal(recovered.scan.aiFallbackReason, null);
  });
}

for (const mode of ["local-quota", "no-route"]) test(`unchanged ${mode} debt remains visible without a transcript or unused prompt`, async t => {
  const ids = Array.from({ length: 8 }, (_, i) => `work-0${i}`), meter = observeScanWork();
  const host = makeHost({ scripts: ids.map(() => okScript()) });
  const stateOptions = mode === "local-quota" ? { usage: { date: todayKey(), calls: 150, tokens: 0 } } :
    { settings: { aiProvider: "unregistered", aiModel: "offline" } };
  const { service } = await setup(t, { sessionIds:ids, host, state:stateOptions,
    serviceOptions: { makeScanReadLane: meter.makeScanReadLane } });
  for(const kind of ["full", "incremental"]) {
    meter.jobs.length = 0;
    const state = await runScan(service, kind);
    assert.equal(state.scan.aiDue, ids.length);
    assert.equal(state.scan.aiPending, ids.length);
    assert.equal(state.scan.aiFallbackReason, mode === "no-route" ? "provider-unavailable" : null);
    assert.equal(state.scan.aiDeferredReason, mode === "local-quota" ? "daily" : null);
    assert.equal(aiTasks(state, "rules").length, ids.length);
    assert.equal(meter.jobs.filter(k => k === "scanRules").length, kind === "full" ? ids.length : 0);
    assert.equal(meter.jobs.filter(k => k === "scanDigest").length, 0);
    assert.equal(host.streams.length, 0);
  }
  if(mode === "local-quota") await command(service,"settings.update",{patch:{dailyAiCallLimit:152}});
  else await command(service,"settings.model",{provider:"deepseek-account",model:"replacement"});
  meter.jobs.length=0;
  const recovered=await runScan(service,"incremental");
  const funded=mode === "local-quota" ? 2 : ids.length;
  assert.equal(recovered.scan.aiCalls,funded);
  assert.equal(recovered.scan.aiPending,ids.length-funded);
  assert.equal(meter.jobs.filter(k => k === "scanDigest").length,funded);
});

test("request-specific model failures do not stop later funded sources", async t => {
  const ids=["one","two","three","four"];
  const host=makeHost({ scripts:[errorScript("CONTEXT_WINDOW_EXCEEDED"), ...ids.map(() => okScript())] });
  const {service}=await setup(t,{sessionIds:ids,host});
  const state=await runScan(service);
  assert.equal(state.scan.aiFailures,1); assert.equal(state.scan.aiFallbackReason,null);
  assert.equal(state.scan.aiCalls,3); assert.equal(state.scan.aiBudgetUsed,4);
  assert.equal(aiTasks(state,"rules").length,1);
});

test("manual reanalysis and polish distinguish provider quota and preserve the user's original draft", async t => {
  const host=makeHost({ scripts:[errorScript("QUOTA"), errorScript("ACCOUNT_SIGN_IN_REQUIRED")] });
  const {service}=await setup(t,{sessionIds:["one"],host});
  const card=(await command(service,"task.create",{title:"My card",sessionId:"one"})).json.data;
  const judged=(await command(service,"task.analyze",{id:card.id})).json.data;
  assert.equal(judged.engine,"rules"); assert.match(judged.message,/提供方.*额度|余额/);
  assert.doesNotMatch(judged.message,/今日 AI 预算已用完/);
  const draft=(await command(service,"task.polishPrompt",{prompt:"My original"})).json.data;
  assert.equal(draft.prompt,"My original"); assert.equal(draft.polished,false);
  assert.match(draft.message,/重新登录/); assert.match(draft.message,/保留原稿/);
});

/* ------------------------------------------------------------------ */
/* Failure cooldown                                                    */
/* ------------------------------------------------------------------ */

test("a failed analysis cools down and then retries after the cooldown", async (t) => {
  const host = makeHost({ scripts: [errorScript("AUTH")] });
  const { home, service } = await setup(t, { sessionIds: ["sess-01"], host });

  await runScan(service);
  assert.equal(host.streams.length, 1, "a non-retryable AUTH failure gets one attempt");
  const cache = readCacheFile(home);
  const entry = cache.sessions["sess-01"];
  assert.ok(entry?.meta?.llmError, "the failure is cached on the session meta");
  assert.ok(Number.isNaN(Date.parse(entry.meta.aiErrorAt)) === false, "aiErrorAt is an ISO timestamp");
  service.stop();

  // Second service, same home, immediately after the failure: cooling down.
  const secondHost = makeHost({ scripts: [okScript()] });
  const second = createKanbanService({ ctx: secondHost.ctx });
  t.after(() => second.stop());
  await command(second, "settings.update", { patch: { autoScan: false } });
  const cooling = await runScan(second);
  assert.equal(cooling.scan.aiDue, 0, "the failed session is cooling down");
  assert.equal(cooling.scan.aiCalls, 0);
  assert.equal(secondHost.streams.length, 0);
  assert.match(cooling.scan.message, /本次无 AI 调用/);
  second.stop();

  // Expire the cooldown on disk, then the session is retried and analyzed.
  const expired = readCacheFile(home);
  expired.sessions["sess-01"].meta.aiErrorAt = new Date(Date.now() - 600_000).toISOString();
  fs.writeFileSync(path.join(home, "storages", "super-kanban", "sessions-cache.json"), JSON.stringify(expired));
  const thirdHost = makeHost({ scripts: [okScript()] });
  const third = createKanbanService({ ctx: thirdHost.ctx });
  t.after(() => third.stop());
  await command(third, "settings.update", { patch: { autoScan: false } });
  const retried = await runScan(third);
  assert.equal(retried.scan.aiDue, 1);
  assert.equal(retried.scan.aiCalls, 1);
  assert.equal(thirdHost.streams.length, 1);
  const cards = aiTasks(retried, "llm");
  assert.equal(cards.length, 1);
});

test("an unchanged log with an older AI verdict is retried after a failed newer verdict", async (t) => {
  const host = makeHost({ scripts: [okScript()] });
  const { home, service } = await setup(t, { sessionIds: ["sess-01"], host });
  await runScan(service);
  service.stop();

  const { sessions } = readCacheFile(home);
  const meta = sessions["sess-01"].meta;
  meta.aiLastSeq = 1;
  meta.aiAt = new Date(Date.now() - 900_000).toISOString();
  meta.aiErrorAt = new Date(Date.now() - 600_000).toISOString();
  meta.llmError = "llm-failed";
  writeCacheFile(home, sessions);

  const reopened = createKanbanService({ ctx: host.ctx });
  t.after(() => reopened.stop());
  host.queue.push(okScript());
  assert.equal((await command(reopened, "scan.start", { mode: "incremental" })).status, 200);
  const result = await waitForScan(reopened);
  assert.equal(result.scan.aiDue, 1);
  assert.equal(result.scan.aiCalls, 1);
  assert.equal(result.tasks.length, 1);
  assert.equal(readCacheFile(home).sessions["sess-01"].meta.llmError, null);
});

/* ------------------------------------------------------------------ */
/* task.analyze                                                        */
/* ------------------------------------------------------------------ */

test("task.analyze counts an ignore verdict as a consumed AI call", async (t) => {
  const host = makeHost({ scripts: [ignoreScript()] });
  const { service } = await setup(t, { sessionIds: ["sess-01"], host });
  const created = await command(service, "task.create", { title: "Manual card", sessionId: "sess-01" });
  assert.equal(created.status, 200);
  const analyzed = await command(service, "task.analyze", { id: created.json.data.id });
  assert.equal(analyzed.status, 200, JSON.stringify(analyzed.json));
  const data = analyzed.json.data;
  assert.equal(data.engine, "llm", "the model, not the local rules, issued this no-change verdict");
  assert.equal(data.provider,"deepseek-account"); assert.equal(data.model,"deepseek-flash");
  assert.equal(data.aiCalls, 1, "the ignored analysis still consumed one budget unit");
  assert.equal(data.tokens, 920);
  assert.equal(data.ignored, true);
  assert.deepEqual(data.task, created.json.data, "no-task verdict preserves the original card and revision");
  assert.match(data.message, /无需建卡/);
  const state = await getState(service);
  assert.equal(state.usage.calls, 1);
});

test("a stale or local-only recipient cannot redirect a review or a draft and consumes no budget", async t => {
  const host = makeHost({ scripts: [ignoreScript()] });
  const { service } = await setup(t, { sessionIds: ["sess-01"], host });
  const card = (await command(service, "task.create", { title: "Review", sessionId: "sess-01" })).json.data;
  const route = { provider: "deepseek-account", model: "deepseek-flash" };
  for (const op of ["task.polishPrompt", "task.analyze"]) {
    for (const expectedRoute of [null, {}, { ...route, provider: "previous" }, { ...route, model: "previous" }]) {
      const result = await command(service, op, { id: card.id, prompt: "Keep local", expectedRoute });
      assert.equal(result.status, 409);
      assert.equal(result.json.error, "route-changed");
    }
  }
  assert.equal(host.streams.length, 0);
  const state = await getState(service);
  assert.equal(state.usage.calls, 0);
  assert.equal(state.tasks[0].updatedAt, card.updatedAt);
  const retry = await command(service, "task.analyze", { id: card.id, expectedRoute: route });
  assert.equal(retry.status, 200);
  assert.equal(host.streams.length, 1);
});

test("task.analyze uses the resolved route and returns provider/model", async (t) => {
  const host = makeHost({
    scripts: [okScript(TASK_PAYLOAD("修复登录流程"))],
    providers: [{ id: "minimax-cn", name: "MiniMax" }],
    models: { "minimax-cn": [{ id: "MiniMax-M2.7" }] },
    defaultSelection: { provider: "minimax-cn", model: "MiniMax-M2.7" },
  });
  const { service } = await setup(t, { sessionIds: ["sess-01"], host });
  assert.equal((await command(service, "settings.update", { patch: { aiProvider: "minimax-cn", aiModel: "MiniMax-M2.7" } })).status, 200);
  const created = await command(service, "task.create", { title: "Explicit route", sessionId: "sess-01" });
  const analyzed = await command(service, "task.analyze", { id: created.json.data.id });
  assert.equal(analyzed.status, 200, JSON.stringify(analyzed.json));
  assert.equal(analyzed.json.data.engine, "llm");
  assert.equal(analyzed.json.data.provider, "minimax-cn");
  assert.equal(analyzed.json.data.model, "MiniMax-M2.7");
  assert.equal(host.streams[0].provider, "minimax-cn");
  assert.equal(host.streams[0].model, "MiniMax-M2.7");
  assert.equal(analyzed.json.data.task.ai.provider, "minimax-cn");
});

test("manual analysis recovers a model citation from the session quote through the service", async (t) => {
  const payload = TASK_PAYLOAD();
  payload.tasks[0].keyFacts = [{ text: "已修复登录流程", kind: "progress", seq: 999 }];
  payload.tasks[0].evidence = [
    { kind: "user", seq: 3, quote: "已修复登录流程", text: "验证助手引文" },
    { kind: "user", seq: 3, quote: "已同意发布到线上" },
  ];
  const host = makeHost({ scripts: [okScript(payload)] });
  const { service } = await setup(t, { sessionIds: ["sess-01"], host });
  const { json: created } = await command(service, "task.create", { title: "Review", sessionId: "sess-01" });
  const analyzed = await command(service, "task.analyze", { id: created.data.id });
  assert.equal(analyzed.status, 200);
  assert.equal(analyzed.json.data.task.keyFacts.find(fact => fact.text === "已修复登录流程").seq, 5);
  const evidence = analyzed.json.data.task.evidence;
  const actual = evidence.find(row => row.quote === "已修复登录流程");
  assert.deepEqual([actual.seq, actual.kind, actual.text], [5, "assistant", "已修复登录流程"]);
  assert.ok(evidence.every(row => row.text !== "验证助手引文" && row.quote !== "已同意发布到线上"));
});

test("task.polishPrompt uses the resolved route and counts one AI call", async (t) => {
  const host = makeHost({ scripts: [[{ type: "text-delta", index: 0, text: "润色后的提示词" }, { type: "finish", reason: { kind: "stop" } }]] });
  const { service } = await setup(t, { host });
  const polished = await command(service, "task.polishPrompt", { prompt: "继续修复登录" });
  assert.equal(polished.status, 200, JSON.stringify(polished.json));
  assert.equal(polished.json.data.polished, true);
  assert.equal(polished.json.data.prompt, "润色后的提示词");
  assert.equal(host.streams[0].provider, "deepseek-account");
  assert.equal(host.streams[0].model, "deepseek-flash");
  const state = await getState(service);
  assert.equal(state.usage.calls, 1);
});

test("an oversized polish result keeps the complete original and records the attempt", async (t) => {
  const host = makeHost({ scripts: [
    [{ type: "usage", usage: { totalTokens: 85 } },
      { type: "text-delta", text: "修".repeat(3001) },
      { type: "finish", reason: { kind: "stop" } }],
  ] });
  const { service } = await setup(t, { host });
  const original = "保持 login.ts 与验收条件 3.5 秒";
  const result = await command(service, "task.polishPrompt", { prompt: original });
  assert.equal(result.status, 200);
  assert.equal(result.json.data.prompt, original);
  assert.equal(result.json.data.polished, false);
  assert.match(result.json.data.message, /超出长度限制/);
  assert.match(host.streams[0].system, /保持原语言/);
  assert.equal(host.streams[0].messages[0].content[0].text, original);
  const { usage } = await getState(service);
  assert.equal(usage.budgetUsed, 1);
  assert.equal(usage.attempts, 1);
  assert.equal(usage.tokens, 85);
});

test("failed scans and explicit calls share the daily budget across reload and backup restore", async (t) => {
  // Request-specific failures must use both reservations; route-wide failures
  // now deliberately stop the rest of a scan before an avoidable dispatch.
  const host = makeHost({ scripts: [errorScript("CONTEXT_WINDOW_EXCEEDED"), errorScript("CONTEXT_WINDOW_EXCEEDED"), errorScript("AUTH")] });
  const { service, home } = await setup(t, {
    sessionIds: ["sess-01", "sess-02"], host,
    state: { settings: { dailyAiCallLimit: 10 }, usage: { ...emptyUsage(), calls: 8 } },
  });
  const backup = (await call(service, { route: "/export" })).json;
  const scan = await runScan(service);
  assert.equal(scan.scan.aiBudgetUsed, 2);
  assert.equal(scan.scan.aiCalls, 0);
  assert.equal(scan.scan.aiDeferredReason, "daily");
  assert.match(scan.scan.message, /10\/10/);
  assert.equal(scan.usage.budgetUsed, 10);
  assert.equal(scan.usage.calls, 8);
  const preview = await command(service, "backup.preview", { backup });
  assert.equal((await command(service, "backup.restore", { backup, ...preview.json.data })).status, 200);
  await command(service, "task.polishPrompt", { prompt: "额度已用完" });
  assert.equal(host.streams.length, 2);
  await command(service, "settings.update", { patch: { dailyAiCallLimit: 11 } });
  const polish = await command(service, "task.polishPrompt", { prompt: "还剩一次" });
  assert.equal(polish.json.data.polished, false);
  assert.equal(host.streams.length, 3);
  const state = JSON.parse(fs.readFileSync(path.join(home, "storages", "super-kanban", "state.json"), "utf8"));
  assert.equal(state.usage.budgetUsed, 11);
  assert.equal(state.usage.calls, 8);
});

test("the scan deadline releases a hung model request and applies the local verdict", async (t) => {
  const stuck = deferredScript(okScript());
  const host = makeHost({ scripts: [stuck.script] });
  // The deadline includes digest preparation in another worker. Ensure this
  // test reaches the held provider before expiring the actual phase timer.
  const { service } = await setup(t, { sessionIds: ["sess-01"], host, serviceOptions: { aiScanMaxMs: 5000 } });
  t.after(() => stuck.resolve());
  t.mock.timers.enable({ apis: ["setTimeout"] });
  assert.equal((await command(service, "scan.start", { mode: "full" })).status, 200);
  const until = Date.now() + 5000;
  while (!host.streams.length) {
    if (Date.now() > until) assert.fail("model request did not start");
    await new Promise(setImmediate);
  }
  t.mock.timers.tick(5000);
  t.mock.timers.reset();
  const state = await waitForScan(service);
  assert.equal(state.scan.aiDeferredReason, "time");
  assert.equal(state.scan.aiBudgetUsed, 1);
  assert.equal(state.scan.aiCalls, 0);
  assert.equal(state.tasks[0].ai.engine, "rules");
  assert.equal(host.streams[0].signal.aborted, true);
});

test("a session merged while its AI call is pending still contributes local evidence", async (t) => {
  const gate = deferredScript(ignoreScript());
  const host = makeHost({ scripts: [gate.script] });
  const { service } = await setup(t, {
    sessionIds: ["sess-01"],
    host,
    state: { tasks: [
      { id: "target", title: "Keep this task", origin: "manual", primarySessionId: "primary", sessions: [{ id: "primary" }] },
      { id: "source", title: "Source task", origin: "auto", primarySessionId: "sess-01", sessions: [{ id: "sess-01" }] },
    ] },
  });
  t.after(() => gate.resolve());
  assert.equal((await command(service, "scan.start", { mode: "full" })).status, 200);
  await waitFor(() => host.streams.length === 1);
  assert.equal((await command(service, "task.merge", { id: "target", sourceId: "source" })).status, 200);
  gate.resolve();

  const after = await waitForScan(service);
  assert.equal(after.scan.aiCalls, 1);
  assert.equal(after.scan.updatedTasks, 1);
  assert.equal(after.scan.newTasks, 0);
  assert.deepEqual(after.tasks.map((task) => task.id), ["target"]);
  assert.ok(after.tasks[0].evidence.some((item) => item.sessionId === "sess-01"));
});

/* ------------------------------------------------------------------ */
/* Settings                                                           */
/* ------------------------------------------------------------------ */

test("budget settings: auto/fixed roundtrip, clamp, invalid mode and old-client inference", async (t) => {
  const host = makeHost();
  const { service } = await setup(t, { host });

  let state = await getState(service);
  assert.equal(state.settings.aiBudgetMode, "auto");
  assert.equal(state.settings.maxAiCallsPerScan, 40);

  const fixed = await command(service, "settings.update", { patch: { aiBudgetMode: "fixed", maxAiCallsPerScan: 80 } });
  assert.equal(fixed.json.data.aiBudgetMode, "fixed");
  assert.equal(fixed.json.data.maxAiCallsPerScan, 80);

  const clamped = await command(service, "settings.update", { patch: { maxAiCallsPerScan: 9999 } });
  assert.equal(clamped.json.data.maxAiCallsPerScan, 150);

  const invalidMode = await command(service, "settings.update", { patch: { aiBudgetMode: "bogus" } });
  assert.equal(invalidMode.json.data.aiBudgetMode, "fixed", "an invalid mode leaves the previous value untouched");

  // I1: a legacy full-form save (unrelated settings + a numeric budget value)
  // is not a budget-only action, so it must NOT silently flip auto → fixed.
  await command(service, "settings.update", { patch: { aiBudgetMode: "auto" } });
  const legacyForm = await command(service, "settings.update", {
    patch: { autoScan: false, maxAiCallsPerScan: 30, dailyAiCallLimit: 120 },
  });
  assert.equal(legacyForm.json.data.aiBudgetMode, "auto", "legacy full-form save keeps the current mode");
  assert.equal(legacyForm.json.data.maxAiCallsPerScan, 30);
  assert.equal(legacyForm.json.data.dailyAiCallLimit, 120);

  // A budget-only patch from an old client is still inferred as fixed.
  const legacy = await command(service, "settings.update", { patch: { maxAiCallsPerScan: 20 } });
  assert.equal(legacy.json.data.aiBudgetMode, "fixed");
  assert.equal(legacy.json.data.maxAiCallsPerScan, 20);

  // A new client that sends aiBudgetMode explicitly keeps it (even alongside a
  // numeric value), and an invalid mode leaves the previous value untouched.
  const explicitAuto = await command(service, "settings.update", {
    patch: { aiBudgetMode: "auto", maxAiCallsPerScan: 40 },
  });
  assert.equal(explicitAuto.json.data.aiBudgetMode, "auto");

  // Unrelated updates never flip the mode.
  await command(service, "settings.update", { patch: { aiBudgetMode: "fixed" } });
  const unrelated = await command(service, "settings.update", { patch: { autoScan: false } });
  assert.equal(unrelated.json.data.aiBudgetMode, "fixed", "unrelated save keeps the current mode");

  const backToAuto = await command(service, "settings.update", { patch: { aiBudgetMode: "auto" } });
  assert.equal(backToAuto.json.data.aiBudgetMode, "auto");
  state = await getState(service);
  assert.equal(state.settings.aiBudgetMode, "auto");
  // Never persist the deprecated model as an AI route.
  assert.equal(typeof state.settings.model, "string");
});

/* ------------------------------------------------------------------ */
/* Model resolution (proposal §2.3-2 table)                            */
/* ------------------------------------------------------------------ */

test("no native llm service: rules-only scan, explicit message, rules provenance", async (t) => {
  const host = makeHost({ noLlm: true });
  const { service } = await setup(t, { sessionIds: ["sess-01"], host });

  const state = await runScan(service);
  assert.equal(state.scan.aiDue, 1);
  assert.equal(state.scan.aiBudget, 0);
  assert.equal(state.scan.aiCalls, 0);
  assert.equal(state.scan.aiPending, 1);
  assert.equal(state.scan.aiDeferredReason, null);
  assert.match(state.scan.message, /当前 DSH 未提供 AI 模型服务/);
  assert.match(state.scan.message, /剩余 1 个会话下次扫描继续/, "CONTRACT §5.4: aiPending must be stated in the message");
  assert.equal(host.streams.length, 0);
  assert.equal(state.tasks.length, 1);
  assert.equal(state.tasks[0].ai.engine, "rules");
  assert.equal(state.tasks[0].ai.model, "");
  assert.equal(state.tasks[0].ai.provider, null);
  // Prompt polish degrades to the original text instead of failing.
  const polished = await command(service, "task.polishPrompt", { prompt: "继续修复登录" });
  assert.equal(polished.status, 200);
  assert.equal(polished.json.data.polished, false);
  assert.equal(polished.json.data.prompt, "继续修复登录");
});

test("explicit route: used as-is, recorded in task.ai, and no catalog I/O in the scan path", async (t) => {
  const host = makeHost({
    scripts: [okScript()],
    providers: [{ id: "minimax-cn", name: "MiniMax" }],
    models: { "minimax-cn": [] }, // empty catalog: must NOT block the explicit route
    defaultSelection: { provider: "deepseek-account", model: "deepseek-flash" },
  });
  const { service } = await setup(t, {
    sessionIds: ["sess-01"],
    state: { settings: { aiProvider: "minimax-cn", aiModel: "MiniMax-M2.7" } },
    host,
  });

  const state = await runScan(service);
  assert.equal(state.scan.aiCalls, 1);
  assert.equal(host.streams.length, 1);
  assert.equal(host.streams[0].provider, "minimax-cn");
  assert.equal(host.streams[0].model, "MiniMax-M2.7");
  assert.equal(host.listModelCalls.length, 0, "the scan hot path must not list models");
  const card = aiTasks(state, "llm")[0];
  assert.equal(card.ai.provider, "minimax-cn");
  assert.equal(card.ai.model, "MiniMax-M2.7");
});

test("explicit route with an unregistered provider: rules-only, never switches models", async (t) => {
  const host = makeHost({ scripts: [okScript()] });
  const { service } = await setup(t, {
    sessionIds: ["sess-01"],
    state: { settings: { aiProvider: "ghost-provider", aiModel: "ghost-model" } },
    host,
  });

  const state = await runScan(service);
  assert.equal(state.scan.aiCalls, 0);
  assert.equal(state.scan.aiPending, 1);
  assert.equal(host.streams.length, 0);
  assert.match(state.scan.message, /所选模型提供方 ghost-provider 已不可用/);
  assert.equal(state.tasks[0].ai.engine, "rules");
});

test("half-set model route normalizes to follow-default with a warning", async (t) => {
  const host = makeHost({ scripts: [okScript()] });
  const { service } = await setup(t, { sessionIds: ["sess-01"], host });

  const updated = await command(service, "settings.update", {
    patch: { aiProvider: "deepseek-account", aiModel: "" },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.data.aiProvider, "");
  assert.equal(updated.json.data.aiModel, "");
  assert.ok(host.warns.some((message) => /half-set AI model route/.test(message)), "the normalization is logged");

  const state = await runScan(service);
  assert.equal(state.scan.aiCalls, 1);
  assert.equal(host.streams[0].provider, "deepseek-account", "follows the DSH default after normalization");
});

test("unregistered DSH default provider: rules-only, never falls back to the catalog", async (t) => {
  const host = makeHost({
    scripts: [okScript()],
    providers: [{ id: "deepseek-account", name: "DeepSeek Account" }],
    models: { "deepseek-account": [{ id: "deepseek-flash" }] },
    defaultSelection: { provider: "ghost-default", model: "ghost-model" },
  });
  const { service } = await setup(t, { sessionIds: ["sess-01"], host });

  const state = await runScan(service);
  assert.equal(state.scan.aiCalls, 0);
  assert.equal(host.streams.length, 0);
  assert.match(state.scan.message, /DSH 默认模型提供方 ghost-default 不可用/);
  assert.equal(state.tasks[0].ai.engine, "rules");
});

test("no default model: scan stays local until the user selects a model", async (t) => {
  const host = makeHost({
    scripts: [okScript()],
    providers: [{ id: "p1", name: "Provider One" }],
    models: { p1: [{ id: "m1", name: "Model One" }] },
    defaultSelection: null,
  });
  const { service } = await setup(t, { sessionIds: ["sess-01"], host });

  const initial = await runScan(service);
  assert.equal(initial.scan.aiCalls, 0);
  assert.match(initial.scan.message, /DSH 尚未设置默认模型/);
  assert.equal(host.streams.length, 0);
  assert.equal((await command(service, "settings.model", { provider: "p1", model: "m1" })).status, 200);
  const state = await runScan(service);
  assert.equal(state.scan.aiCalls, 1);
  assert.equal(host.streams.length, 1);
  assert.equal(host.streams[0].provider, "p1");
  assert.equal(host.streams[0].model, "m1");
  const card = aiTasks(state, "llm")[0];
  assert.equal(card.ai.provider, "p1");
  assert.equal(card.ai.model, "m1");
});

test("no default model and an empty catalog: rules-only with a setup message", async (t) => {
  const host = makeHost({
    scripts: [okScript()],
    providers: [{ id: "p1", name: "Provider One" }],
    models: { p1: [] },
    defaultSelection: null,
  });
  const { service } = await setup(t, { sessionIds: ["sess-01"], host });

  const state = await runScan(service);
  assert.equal(state.scan.aiCalls, 0);
  assert.equal(host.streams.length, 0);
  assert.match(state.scan.message, /DSH 尚未设置默认模型/);
  assert.equal(state.tasks[0].ai.engine, "rules");
});

test("registered provider with an empty catalog still gets one attempt, then degrades with a cooldown", async (t) => {
  const host = makeHost({
    scripts: [errorScript("MISSING_CREDENTIAL")],
    providers: [{ id: "deepseek-account", name: "DeepSeek Account" }],
    models: { "deepseek-account": [] },
  });
  const { service } = await setup(t, { sessionIds: ["sess-01"], host });

  const state = await runScan(service);
  assert.equal(host.streams.length, 1, "no pre-emptive block: one route attempt is made");
  assert.equal(state.scan.aiCalls, 0);
  assert.equal(state.scan.aiPending, 1);
  assert.equal(state.scan.aiFallbackReason, "credential");
  assert.match(state.scan.message, /凭证/);
  assert.match(state.scan.message, /1 个会话研判失败/);
  assert.doesNotMatch(state.scan.message, /5 分钟后重试/);
  assert.match(state.scan.message, /剩余 1 个会话下次扫描继续/);
  assert.equal(state.tasks[0].ai.engine, "rules");
});

/* ------------------------------------------------------------------ */
/* B1: explicit AI commands and scans share ONE analyzer mutex         */
/* ------------------------------------------------------------------ */

test("task.analyze holds the AI mutex: scans and a second analyze get 409", async (t) => {
  const gate = deferredScript(okScript(TASK_PAYLOAD("挂起研判")));
  const host = makeHost({ scripts: [gate.script] });
  const { service } = await setup(t, { sessionIds: ["sess-01"], host });
  const created = await command(service, "task.create", { title: "Mutex card", sessionId: "sess-01" });
  assert.equal(created.status, 200);

  const pendingAnalyze = command(service, "task.analyze", { id: created.json.data.id });
  // The analyze command acquired the mutex and is now waiting on the provider.
  await waitFor(() => host.streams.length === 1);

  const blockedScan = await command(service, "scan.start", { mode: "full" });
  assert.equal(blockedScan.status, 409, "a scan must not start while an explicit AI command runs");
  assert.equal(blockedScan.json.error, "busy");
  assert.match(blockedScan.json.message, /AI 任务进行中/);

  const blockedAnalyze = await command(service, "task.analyze", { id: created.json.data.id });
  assert.equal(blockedAnalyze.status, 409, "two concurrent analyzes must not share the analyzer budget");
  assert.match(blockedAnalyze.json.message, /其他 AI 任务进行中/);

  const blockedPolish = await command(service, "task.polishPrompt", { prompt: "继续修复登录" });
  assert.equal(blockedPolish.status, 409, "polish must be rejected while an analyze runs");

  gate.resolve();
  const analyzed = await pendingAnalyze;
  assert.equal(analyzed.status, 200, JSON.stringify(analyzed.json));
  assert.equal(analyzed.json.data.engine, "llm");

  // The mutex is released on the normal path: the scan can start and finish.
  const started = await command(service, "scan.start", { mode: "full" });
  assert.equal(started.status, 200, JSON.stringify(started.json));
  const scanned = await waitForScan(service);
  assert.equal(scanned.scan.state, "done");
  // Accounting stayed coherent: exactly the one successful analyze was recorded.
  const state = await getState(service);
  assert.equal(state.usage.calls, 1);
  assert.ok(state.usage.calls <= state.settings.dailyAiCallLimit);
});

test("task.polishPrompt holds the same AI mutex as task.analyze", async (t) => {
  const gate = deferredScript([
    { type: "text-delta", index: 0, text: "润色后的提示词" },
    { type: "finish", reason: { kind: "stop" } },
  ]);
  const host = makeHost({ scripts: [gate.script, okScript(TASK_PAYLOAD("锁释放后的研判"))] });
  const { service } = await setup(t, { sessionIds: ["sess-01"], host });
  const created = await command(service, "task.create", { title: "Polish mutex", sessionId: "sess-01" });

  const pendingPolish = command(service, "task.polishPrompt", { prompt: "继续修复登录" });
  await waitFor(() => host.streams.length === 1);
  const blockedAnalyze = await command(service, "task.analyze", { id: created.json.data.id });
  assert.equal(blockedAnalyze.status, 409);
  assert.match(blockedAnalyze.json.message, /其他 AI 任务进行中/);

  gate.resolve();
  const polished = await pendingPolish;
  assert.equal(polished.status, 200);
  assert.equal(polished.json.data.polished, true);

  // Lock released: the next analyze runs normally.
  const analyzed = await command(service, "task.analyze", { id: created.json.data.id });
  assert.equal(analyzed.status, 200, JSON.stringify(analyzed.json));
  assert.equal(analyzed.json.data.engine, "llm");
});

test("the AI mutex is released when the provider call fails", async (t) => {
  const host = makeHost({ scripts: [errorScript("AUTH")] });
  const { service } = await setup(t, { sessionIds: ["sess-01"], host });
  const created = await command(service, "task.create", { title: "Fail releases", sessionId: "sess-01" });
  const analyzed = await command(service, "task.analyze", { id: created.json.data.id });
  assert.equal(analyzed.status, 200, JSON.stringify(analyzed.json));
  assert.equal(analyzed.json.data.engine, "rules");
  // The failed attempt released the lock: a scan can start immediately.
  const started = await command(service, "scan.start", { mode: "full" });
  assert.equal(started.status, 200, JSON.stringify(started.json));
  const scanned = await waitForScan(service);
  assert.equal(scanned.scan.state, "done");
});

test("the AI mutex is released when the analyze command throws", async (t) => {
  const host = makeHost();
  const { home, service } = await setup(t, { sessionIds: ["sess-01"], host });
  const created = await command(service, "task.create", { title: "Throw releases", sessionId: "sess-01" });
  // Corrupt the session log so the explicit re-judge throws after taking the lock.
  fs.writeFileSync(path.join(home, "sessions", "escaped-demo", "sess-01", SESSION_FILE_NAME), "not a zstd frame");
  const analyzed = await command(service, "task.analyze", { id: created.json.data.id });
  assert.equal(analyzed.status, 400);
  assert.match(analyzed.json.message, /session-parse-failed/);
  // A thrown command must not leave the mutex stuck.
  const started = await command(service, "scan.start", { mode: "full" });
  assert.equal(started.status, 200, JSON.stringify(started.json));
  const scanned = await waitForScan(service);
  assert.equal(scanned.scan.state, "done");
});

/* ------------------------------------------------------------------ */
/* B2: task.analyze re-judges only the primary source session          */
/* ------------------------------------------------------------------ */

test("task.analyze re-judges only the primary session of a multi-session card", async (t) => {
  const host = makeHost({
    scripts: [okScript(TASK_PAYLOAD("主会话研判结果")), okScript(TASK_PAYLOAD("第二会话研判结果"))],
  });
  const { service } = await setup(t, { sessionIds: ["sess-main", "sess-other"], host });
  const created = await command(service, "task.create", { title: "Multi session", sessionId: "sess-main" });
  const relinked = await command(service, "task.relink", {
    id: created.json.data.id,
    sessionIds: ["sess-main", "sess-other"],
  });
  assert.equal(relinked.status, 200);
  assert.equal(relinked.json.data.sessions.length, 2);
  assert.equal(relinked.json.data.primarySessionId, "sess-main");

  const analyzed = await command(service, "task.analyze", { id: created.json.data.id });
  assert.equal(analyzed.status, 200, JSON.stringify(analyzed.json));
  const data = analyzed.json.data;
  assert.equal(data.aiCalls, 1, "one click spends at most one budget unit");
  assert.equal(data.sessions, 1, "only the primary session is parsed/re-judged");
  assert.equal(host.streams.length, 1, "the provider is called exactly once");
  assert.equal(host.queue.length, 1, "the second session's script is never consumed");
  assert.equal(data.task.title, "主会话研判结果", "the final card reflects the primary session only");
  assert.equal(data.task.ai.engine, "llm");
  assert.equal(data.task.ai.model, "deepseek-flash");
  assert.equal(data.task.ai.provider, "deepseek-account");
  assert.equal(data.task.sessions.length, 2, "the card keeps both linked sessions");
  const state = await getState(service);
  assert.equal(state.usage.calls, 1);
});

test("task.analyze falls back to the first linked session when primarySessionId is missing", async (t) => {
  const host = makeHost({ scripts: [okScript(TASK_PAYLOAD("回退研判结果"))] });
  const legacyTask = {
    id: "t_legacy",
    title: "Legacy linked card",
    status: "in_progress",
    progress: 40,
    priority: "P2",
    origin: "manual",
    primarySessionId: null,
    sessions: [{ id: "sess-01", title: "会话 0", seqEnd: 10, evidenceCount: 0 }],
    tags: [],
    issues: [],
    nextSteps: [],
    milestones: [],
    evidence: [],
    keyFacts: [],
    subtasks: [],
    artifacts: [],
    lockedFields: [],
    history: [],
    archived: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const { service } = await setup(t, {
    sessionIds: ["sess-01", "sess-02"],
    state: { tasks: [legacyTask] },
    host,
  });
  const analyzed = await command(service, "task.analyze", { id: "t_legacy" });
  assert.equal(analyzed.status, 200, JSON.stringify(analyzed.json));
  assert.equal(analyzed.json.data.sessions, 1);
  assert.equal(host.streams.length, 1);
  assert.equal(analyzed.json.data.task.title, "回退研判结果");
});

test("a manual workspace scan only analyzes its sessions and does not advance the global scan clock", async (t) => {
  const host = makeHost({ scripts:[okScript(), okScript()] });
  const { service } = await setup(t, { sessionIds:["demo-one","demo-two"], host });
  const before = await getState(service);
  assert.equal((await command(service, "scan.start", { workspaceId:"unknown" })).status, 400);
  const started = await command(service, "scan.start", { workspaceId:"ws-1" });
  assert.equal(started.json.data.workspaceId, "ws-1");
  const state = await waitForScan(service);
  assert.equal(state.scan.total, 1);
  assert.equal(state.scan.manual, true);
  assert.equal(state.scan.workspaceTitle, "Workspace 1");
  assert.equal(state.settings.lastScanAt, before.settings.lastScanAt);
  assert.ok(state.tasks.length && state.tasks.every((task) => task.workspaceId === "ws-1"));
  assert.equal(host.streams.length, 1);
  const all = await runScan(service);
  assert.equal(all.scan.total, 2);
  assert.equal(all.scan.workspaceId, null);
  assert.ok(all.tasks.some((task) => task.workspaceId === "ws-0"));
  assert.equal(host.streams.length, 2, "a global scan does not pay to reanalyze the unchanged scoped session");
  await command(service, "settings.update", { patch:{ excludeWorkspaces:["ws-1"] } });
  assert.equal((await command(service, "scan.start", { workspaceId:"ws-1" })).status, 400);
});

test("closing AI during a scan cancels the current model call and still applies rules", async (t) => {
  const gate = deferredScript(okScript(TASK_PAYLOAD("Model-only title")));
  const host = makeHost({ scripts:[gate.script] });
  const { service } = await setup(t, { sessionIds:["demo-one"], host });
  t.after(() => gate.resolve());
  assert.equal((await command(service, "scan.start", {})).status, 200);
  await waitFor(() => host.streams.length === 1);
  assert.equal((await command(service,"settings.update",{ patch:{ aiEnabled:false } })).status, 200);
  const state = await waitForScan(service);
  assert.equal(host.streams[0].signal.aborted, true);
  assert.equal(state.scan.aiDeferredReason, "settings");
  assert.equal(state.scan.cancelled, false);
  assert.equal(state.scan.aiCalls, 0);
  assert.ok(state.tasks.length && state.tasks.every((task) => task.ai.engine === "rules"));
  assert.match(state.scan.message, /研判设置已更新/);
});

test("a scan applies evidence to a supporting link made while the model is running", async (t) => {
  const gate = deferredScript(okScript(TASK_PAYLOAD("Discard this primary verdict")));
  const host = makeHost({ scripts: [gate.script] });
  const { service } = await setup(t, {
    sessionIds: ["sess-01", "sess-02"],
    state: { settings: { excludeWorkspaces: ["ws-1"] } },
    host,
  });
  t.after(gate.resolve);
  const primary = (await command(service, "task.create", { title: "Owner task", sessionId: "sess-02" })).json.data;
  assert.equal((await command(service, "scan.start")).status, 200);
  await waitFor(() => host.streams.length === 1);
  assert.equal((await command(service, "task.linkSession", { id: primary.id, sessionId: "sess-01" })).status, 200);
  gate.resolve();
  const state = await waitForScan(service);
  assert.equal(state.tasks.length, 1);
  const [task] = state.tasks;
  assert.equal(task.id, primary.id);
  assert.equal(task.title, "Owner task");
  assert.equal(task.primarySessionId, "sess-02");
  assert.equal(task.ai, null);
  assert.ok(task.evidence.some((item) => item.sessionId === "sess-01"));
});

test("switching models retries an unchanged session immediately after the previous route fails", async (t) => {
  const host = makeHost({ scripts:[errorScript("AUTH"), okScript()] });
  const { service } = await setup(t, { sessionIds:["demo-one"], host });
  assert.equal((await runScan(service)).scan.aiCalls, 0);
  assert.equal((await runScan(service)).scan.aiDue, 0);
  const changed = await command(service,"settings.model",{ provider:"deepseek-account", model:"another-model" });
  assert.equal(changed.status, 200);
  assert.equal((await runScan(service)).scan.aiCalls, 1);
  assert.deepEqual(host.streams.map((call) => call.model), ["deepseek-flash","another-model"]);
});

test("excluded workspaces are omitted before parsing and remain discoverable for configuration", async (t) => {
  const host = makeHost({ scripts:[okScript()] });
  const { service, home } = await setup(t, { sessionIds:["demo-included","demo-excluded"], host });
  await command(service,"settings.update",{ workspaceChanges:[{ id:"ws-1", excluded:true }] });
  const state = await runScan(service);
  assert.equal(state.scan.total, 1);
  assert.equal(state.scan.processed, 1);
  assert.equal(host.streams.length, 1);
  assert.ok(state.tasks.every((task) => task.workspaceId === "ws-0"));
  assert.equal(state.workspaces.find((w) => w.id === "ws-1").included, false);
  assert.equal(readCacheFile(home).sessions["demo-excluded"], undefined);
});

test("switching model during manual analysis leaves the card available for retry", async (t) => {
  const gate = deferredScript(okScript(TASK_PAYLOAD("Old model verdict")));
  const host = makeHost({ scripts: [gate.script, okScript()] });
  const { service, home } = await setup(t, { sessionIds: ["sess-01"], host });
  t.after(gate.resolve);
  const created = (await command(service, "task.create", { title: "Keep this card", sessionId: "sess-01" })).json.data;
  const pending = command(service, "task.analyze", { id: created.id });
  await waitFor(() => host.streams.length === 1);
  await command(service, "settings.model", { provider: "deepseek-account", model: "another-model" });
  gate.resolve();
  assert.equal((await pending).status, 409);
  assert.ok(host.streams[0].signal.aborted);
  assert.deepEqual((await getState(service)).tasks[0].updatedAt, created.updatedAt);
  const retry = await command(service, "task.analyze", { id: created.id });
  assert.equal(retry.json.data.engine, "llm");
  assert.equal(host.streams[1].model, "another-model");
  assert.ok(readCacheFile(home).sessions["sess-01"].meta.aiAt);
});

test("disabling AI during prompt polish returns the user's draft", async (t) => {
  const gate = deferredScript(okScript());
  const host = makeHost({ scripts: [gate.script] });
  const { service } = await setup(t, { host });
  t.after(gate.resolve);
  const pending = command(service, "task.polishPrompt", { prompt: "Keep my draft" });
  await waitFor(() => host.streams.length === 1);
  await command(service, "settings.update", { patch: { aiEnabled: false } });
  gate.resolve();
  const result = (await pending).json.data;
  assert.equal(result.reason, "settings-changed");
  assert.equal(result.prompt, "Keep my draft");
  assert.equal(result.polished, false);
});

test("editing a card during reanalysis does not checkpoint the discarded verdict", async (t) => {
  const gate = deferredScript(okScript());
  const host = makeHost({ scripts: [gate.script, okScript()] });
  const { service, home } = await setup(t, { sessionIds: ["sess-01"], host });
  t.after(gate.resolve);
  const created = (await command(service, "task.create", { title: "Draft", sessionId: "sess-01" })).json.data;
  const pending = command(service, "task.analyze", { id: created.id });
  await waitFor(() => host.streams.length === 1);
  const edited = await command(service, "task.update", { id: created.id, patch: { notes: "User edit" } });
  assert.equal(edited.status, 200);
  gate.resolve();
  assert.equal((await pending).status, 409);
  assert.equal((await getState(service)).tasks[0].notes, "User edit");
  const state = await runScan(service);
  assert.equal(state.scan.aiDue, 1);
  assert.equal(state.scan.aiCalls, 1);
  assert.ok(readCacheFile(home).sessions["sess-01"].meta.aiAt);
});

test("scan and manual analysis account for corrections and failed attempts with reported usage", async (t) => {
  const host = makeHost({ scripts: [
    okScript({ tasks: [] }, { totalTokens: " ", inputTokens: 42, outputTokens: -5 }),
    okScript(TASK_PAYLOAD(), { totalTokens: 130 }), errorScript("AUTH"),
  ] });
  const { service } = await setup(t, { sessionIds: ["sess-01"], host });
  const initial = await runScan(service);
  assert.equal(initial.scan.aiCalls, 1);
  assert.equal(initial.scan.aiAttempts, 2);
  assert.equal(initial.scan.tokens, 172);
  const recheck = (await command(service, "task.analyze", { id: initial.tasks[0].id })).json.data;
  assert.equal(recheck.engine, "rules");
  assert.equal(recheck.tokens, 10);
  const { usage } = await getState(service);
  assert.equal(usage.tokens, 182);
  assert.equal(usage.calls, 1);
  assert.equal(usage.attempts, 3);
  assert.equal(usage.budgetUsed, 2);
});

test("changing route drops completed but unapplied scan verdicts and retries the same inputs", async (t) => {
  const gate = deferredScript(okScript());
  const host = makeHost({ scripts: [ignoreScript(), okScript(), gate.script, okScript(), okScript(), okScript()] });
  const { service, home } = await setup(t, { sessionIds: ["one", "two", "three"], host });
  t.after(gate.resolve);
  assert.equal((await command(service, "scan.start")).status, 200);
  await waitFor(() => host.streams.length === 3);
  assert.equal((await command(service, "settings.model", { provider:"deepseek-account", model:"replacement" })).status, 200);
  gate.resolve();
  const state = await waitForScan(service);
  assert.equal(state.scan.aiPending, 3);
  assert.equal(state.scan.aiDeferredReason, "settings");
  assert.equal(state.tasks.length, 3);
  assert.ok(state.tasks.every((task) => task.ai.engine === "rules"));
  assert.ok(Object.values(readCacheFile(home).sessions).every((entry) => !entry.meta.aiAt));
  const retried = await runScan(service, "incremental");
  assert.equal(retried.scan.aiCalls, 3);
  assert.ok(retried.tasks.every((task) => task.ai.model === "replacement"));
});

test("scan batches spanning midnight keep dispatch-day reservations separate from completion-day telemetry", { timeout: 15_000 }, async t => {
  const late = new Date(2030, 0, 12, 23, 59, 59, 500).getTime(), early = late + 1000;
  let clock = late, priorDispatches = 0, ledger;
  t.mock.method(Date, "now", () => clock);
  const both = Promise.withResolvers();
  const beforeMidnight = async () => {
    if (++priorDispatches === 2) {
      assert.deepEqual(ledger(), { day: todayKey(late), budgetUsed: 2 });
      clock = early; both.resolve();
    }
    await both.promise;
    return okScript();
  };
  const host = makeHost({ scripts: [beforeMidnight, beforeMidnight, () => {
    assert.deepEqual(ledger(), { day: todayKey(early), budgetUsed: 1,
      previous: [{ day: todayKey(late), budgetUsed: 2 }] }); return okScript();
  }] });
  const { home, service } = await setup(t, { sessionIds: ["day-a", "day-b", "day-c"], state: { settings: { dailyAiCallLimit: 10 } }, host });
  ledger = () => JSON.parse(fs.readFileSync(path.join(home, "storages", "super-kanban", "ai-budget.json"), "utf8"));
  const board = await runScan(service);
  assert.equal(host.streams.length, 3); assert.equal(board.scan.aiCalls, 3);
  assert.equal(board.usage.date, todayKey(early)); assert.equal(board.usage.budgetUsed, 1);
  assert.equal(board.usage.calls, 3); assert.equal(board.usage.attempts, 3); assert.equal(board.usage.tokens, 4500);
});

for (const mode of ["released", "accepted", "open", "archived sibling", "deleted sibling", "matching model", "same title"]) {
  test("split subjects never inherit session-wide work: " + mode, async t => {
    const id = "shared-source", first = mode === "same title" ? "会话 0" : "Prepare guide", second = "Check diagrams";
    const part = title => ({ ...TASK_PAYLOAD(title).tasks[0], goal: title,
      subtasks: [{ text: title + " draft", done: false }] });
    const matched = mode === "matching model";
    const host = makeHost({ scripts: [okScript({ tasks: [part(first), part(second)] }),
      okScript({ tasks: [{ ...part(second), nextSteps: ["Adjust diagram contrast"] }] })] });
    const { home, service } = await setup(t, { sessionIds: [id], host });
    const op = async (name, payload) => {
      const result = await command(service, name, payload);
      assert.equal(result.status, 200, name + " " + result.json.message);
      return result.json.data;
    };
    const cards = async () => (await call(service, { route: "/export" })).json.state.tasks;
    await runScan(service);
    const [a, b] = await cards();
    assert.deepEqual([a.title, b.title], [first, second]);
    for (const card of [a, b]) {
      assert.deepEqual(card.subtasks.map(row => row.text), [card.title + " draft"]);
      assert.deepEqual([card.artifacts, card.evidence, card.keyFacts], [[], [], []]);
    }
    if (mode !== "open") {
      for (const item of a.subtasks.filter(row => !row.done))
        await op("task.toggleSubtask", { id: a.id, subtaskId: item.id, done: true });
      assert.ok((await op("task.accept", { id: a.id })).acceptedAt);
      if (mode !== "accepted") await op("task.unlock", { id: a.id, fields: ["status"] });
    }
    if (mode === "archived sibling") await op("task.archive", { id: b.id, archived: true });
    if (mode === "deleted sibling") await op("task.delete", { id: b.id });
    if (!matched) await op("settings.update", { patch: { aiEnabled: false } });
    const before = await cards();
    const events = [
      ["user/message", { content: [{ type: "text", text: "Only work on Check diagrams in this turn." }] }],
      ["turn/start", { turn: 2 }],
      ["todo/write", { todos: [{ content: "Adjust diagram contrast", status: "pending" }] }],
      ["deliverables/presented", { files: [{ path: "diagram.svg", description: "Diagram proof" }] }],
      ["assistant/message", { message: { content: [{ type: "text", text: "Diagram draft only." }] } }],
      ["turn/end", { turn: 2, reason: { kind: "completed" } }],
    ].map(([type, data], i) => event(type, 11 + i, T0 + 60_000 + i, data));
    fs.writeFileSync(path.join(home, "workspace-0", "diagram.svg"), "fixture");
    fs.appendFileSync(path.join(home, "sessions", "escaped-demo", id, SESSION_FILE_NAME),
      zlib.zstdCompressSync(Buffer.from(events.map(row => JSON.stringify(row)).join("\n") + "\n")));
    const clock = Date.now;
    t.mock.method(Date, "now", () => clock() + 240_000);
    const scanned = await runScan(service);
    assert.equal(scanned.scan.state, "done");
    if (mode === "same title") {
      const local = await op("task.analyze", { id: a.id });
      assert.equal(local.unchanged, true);
      assert.equal(local.aiCalls, 0);
    }
    const after = await cards();
    assert.equal(host.streams.length, matched ? 2 : 1);
    assert.equal(after[0].status, before[0].status);
    assert.deepEqual(after[0].scopeProposal, before[0].scopeProposal);
    assert.deepEqual(after[0], before[0]);
    if (matched) {
      assert.deepEqual(after[1].nextSteps, ["Adjust diagram contrast"]);
      for (const name of ["subtasks", "artifacts", "evidence", "keyFacts"]) assert.deepEqual(after[1][name], before[1][name], name);
    } else assert.deepEqual(after, before);
  });
}

test("model requests do not disclose neighbouring cards; an explicit split review updates only a unique matching subject", async t => {
  const sid = "scope-case", one = "Prepare guide", two = "Check diagrams";
  const parts = (items) => ({ignore:false,tasks:items.map(([title,goal])=>({...TASK_PAYLOAD(title).tasks[0],goal}))});
  const neighbor = {id:"other-card",title:"Unrelated private campaign",origin:"auto",workspaceId:"ws-0",
    status:"in_progress",lastActivityAt:T0,createdAt:new Date(T0).toISOString(),updatedAt:new Date(T0).toISOString(),sessions:[]};
  const host=makeHost({scripts:[okScript(parts([[one,"First"],[two,"Second"]])),
    okScript(parts([[one,"Do not copy"],[two,"Updated second"]])),okScript(parts([[one,"Another card only"]])),ignoreScript()]});
  const {service}=await setup(t,{sessionIds:[sid],state:{tasks:[neighbor]},host});
  const board=await runScan(service), initial=board.tasks.find(c=>c.title===two), first=board.tasks.find(c=>c.title===one);
  assert.ok(initial && first);
  const content = i=>JSON.stringify(host.streams[i].messages);
  assert.doesNotMatch(content(0), /Unrelated private campaign|other-card/);
  const action=()=>command(service,"task.analyze",{id:initial.id});
  const saved=(await action()).json.data;
  assert.ok(content(1).includes(two)); assert.ok(!content(1).includes(one)); assert.ok(!content(1).includes(initial.id));
  assert.equal(saved.task.id,initial.id); assert.equal(saved.task.title,two);assert.equal(saved.task.goal.text,"Updated second");
  assert.equal(saved.task.creationSource,"llm");
  assert.equal(saved.task.history.find(h=>h.kind==="create").engine,"llm");
  const stable=(await call(service)).json.tasks.find(c=>c.id===initial.id);
  const skipped=(await action()).json.data;
  assert.equal(skipped.unchanged,true); assert.equal(skipped.aiCalls,1);
  assert.deepEqual(skipped.task,stable);
  assert.deepEqual((await call(service)).json.tasks.find(c=>c.id===first.id),first);
  const ignored = (await action()).json.data;
  assert.equal(ignored.ignored,true); assert.equal(ignored.engine,"llm"); assert.equal(ignored.aiCalls,1);
  assert.deepEqual(ignored.task,stable);
  await command(service,"settings.update",{patch:{aiEnabled:false}});
  const local = (await action()).json.data;
  assert.equal(local.unchanged,true); assert.equal(local.engine,"rules"); assert.equal(local.aiCalls,0);
  assert.deepEqual(local.task,stable,"an unfocused single-session rule cannot stand in for the split subject");
});

test("reviewing an owner-named card finds the matching subject before the creation limit and refuses ambiguous proposals", async t => {
  const id = "owner-review";
  const proposal = (title, next) => ({ title, status: "in_progress", nextSteps: [next] });
  const unrelated = proposal("Proofread handbook", "Wrong next step");
  const match = proposal("review   cafe\u0301.", "Check address");
  const host = makeHost({ scripts: [
    okScript({ tasks: [unrelated, match] }),
    okScript({ tasks: [unrelated, proposal("New summary", "Wrong destination")] }),
    okScript({ tasks: [match, proposal("Review café", "Repeated subject")] }),
  ] });
  const { service } = await setup(t, { sessionIds: [id], host, state: { settings: { maxTasksPerSession: 1 } } });
  const created = (await command(service, "task.create", { title: "Old title", sessionId: id })).json.data;
  const title = "Review café";
  await command(service, "task.update", { id: created.id, patch: { title }, lockFields: ["title"] });
  const review = async () => (await command(service, "task.analyze", { id: created.id })).json.data;
  const first = await review();
  assert.equal(first.task.title, title);
  assert.deepEqual(first.task.nextSteps, ["Check address"]);
  const saved = (await getState(service)).tasks;
  assert.equal(saved.length, 1);
  for (const reason of ["no matching subject", "duplicate subject"]) {
    const result = await review();
    assert.equal(result.unchanged, true, reason);
    assert.deepEqual((await getState(service)).tasks, saved);
  }
  assert.equal(host.streams.length, 3);
});

test("creation provenance survives history rollover and export without attributed guesses on old cards", async t => {
  const history = Array.from({length:20},()=>({kind:"status",by:"ai",note:"Earlier automatic edit"}));
  history[0] = {kind:"edit",by:"user",engine:"llm"}; history[1].engine = "invalid";
  const legacy={id:"old-auto",title:"Old task",origin:"auto",status:"backlog",creationSource:"unknown",history,ai:{engine:"llm"}};
  const {service}=await setup(t,{sessionIds:["local-rules-case"],state:{tasks:[legacy],settings:{aiEnabled:false}}});
  const rules=(await runScan(service)).tasks.find(c=>c.primarySessionId==="local-rules-case");
  assert.equal(rules.creationSource,"rules"); assert.equal(rules.history.find(h=>h.kind==="create").engine,"rules");
  const human=(await command(service,"task.create",{title:"Human-owned",creationSource:"llm"})).json.data;
  assert.equal(human.creationSource,"manual");
  for(let i=0;i<23;i++) await command(service,"task.update",{id:human.id,patch:{title:"Human "+i}});
  const snapshot=(await call(service,{route:"/export"})).json;
  const all=snapshot.state.tasks, saved=all.find(c=>c.id===human.id), old=all.find(c=>c.id===legacy.id);
  assert.equal(saved.creationSource,"manual"); assert.ok(!saved.history.some(h=>h.kind==="create"));
  assert.equal(old.creationSource,undefined);assert.ok(old.history.every(h=>!h.engine));
});

test("explicit compact reanalysis selects the bound subject and leaves an unmatched retry unchanged", async t => {
  const title = "Prepare guide";
  const truncated = [{ type: "usage", usage: { totalTokens: 40 } }, { type: "finish", reason: { kind: "max-tokens" } }];
  const other = { title: "Check diagrams", goal: "Unrelated review", status: "in_progress" };
  const guide = { title, goal: "Revise preface", status: "in_progress" };
  const host = makeHost({ scripts: [
    okScript(TASK_PAYLOAD(title)), truncated, okScript({ tasks: [other, { ...other, title: "Print proofs" }] }),
    truncated, okScript({ tasks: [other, guide] }),
  ] });
  const { service } = await setup(t, { sessionIds: ["compact-review"], host });
  const [card] = (await runScan(service)).tasks;
  const analyze = async () => {
    const response = await command(service, "task.analyze", { id: card.id });
    assert.equal(response.status, 200);
    const { data } = response.json;
    assert.deepEqual([data.aiCalls, data.tokens], [1, 1540]);
    return data;
  };
  const skipped = await analyze();
  assert.equal(skipped.unchanged, true);
  assert.deepEqual(skipped.task, card);
  const matched = await analyze();
  assert.equal(matched.task.title, title);
  assert.equal(matched.task.goal.text, guide.goal);
  assert.deepEqual(matched.task.subtasks, card.subtasks);
  assert.equal(host.streams.length, 5);
});

test("compact retry after a length limit does not erase unrequested fields; explicit empty arrays can clear model-owned data",async t=>{
  const id="sparse-review";
  const first=TASK_PAYLOAD("Review migration"); Object.assign(first.tasks[0],{
    tags:["release"],priority:"P0",issues:[{text:"Pending compatibility check",severity:"high",seq:5}],
    nextSteps:["Verify both platforms"],subtasks:[{text:"Read change notes",done:false,seq:3}] });
  const truncated=[{type:"text-delta",index:0,text:'{"tasks":[{"title":"Partial"'},
    {type:"usage",usage:{totalTokens:40}},{type:"finish",reason:{kind:"max-tokens"}}];
  const short={title:"Review migration",goal:"Updated narrow goal",status:"in_progress"};
  const host=makeHost({scripts:[okScript(first),truncated,okScript({tasks:[short]}),okScript({tasks:[{...short,
    tags:[],issues:[],nextSteps:[],subtasks:[],priority:"P3"}]})]});
  const {service}=await setup(t,{sessionIds:[id],host});
  const original=(await runScan(service)).tasks[0];
  const action=async()=>{const r=await command(service,"task.analyze",{id:original.id}); assert.equal(r.status,200); return r.json.data;};
  const reduced=await action();
  assert.equal(reduced.engine,"llm");assert.equal(reduced.task.goal.text,short.goal);
  assert.equal(reduced.task.priority,"P0");assert.deepEqual(reduced.task.tags,["release"]);
  assert.deepEqual(reduced.task.issues,original.issues); assert.deepEqual(reduced.task.nextSteps,original.nextSteps);
  assert.deepEqual(reduced.task.subtasks,original.subtasks); assert.equal(reduced.task.ai.confidence,null);
  assert.equal(host.streams.length,3);
  const cleared=(await action()).task;
  assert.deepEqual(cleared.tags,[]);assert.deepEqual(cleared.issues,[]);assert.deepEqual(cleared.nextSteps,[]);
  assert.equal(cleared.priority,"P3");assert.ok(!cleared.subtasks.some(x=>x.text==="Read change notes"));
  assert.ok(cleared.subtasks.some(x=>x.source==="todo"),"native todos remain authoritative");
});

test("an in-flight first turn is rules-only until it settles, while a lingering DSH writer lock does not delay the finished turn",async t=>{
  const id="live-first-review",host=makeHost({scripts:[okScript()]});
  const {home,service}=await setup(t,{sessionIds:[id],host});
  const file=path.join(home,"sessions","escaped-demo",id,SESSION_FILE_NAME);
  const now=Date.now(),append=(type,seq,data)=>fs.appendFileSync(file,zlib.zstdCompressSync(Buffer.from(JSON.stringify(event(type,seq,now+seq,data))+"\n")));
  append("user/message",11,{content:[{type:"text",text:"Check the newest report before sending."}]});
  append("turn/start",12,{turn:2});fs.writeFileSync(path.join(path.dirname(file),"session.lock"),"");
  const open=await runScan(service);
  assert.equal(open.tasks.length,1); assert.equal(open.tasks[0].ai.engine,"rules");
  assert.equal(open.scan.aiDue,0); assert.equal(open.usage.budgetUsed,0); assert.equal(host.streams.length,0);
  append("turn/end",13,{turn:2,reason:{kind:"completed"}});
  const settled=await runScan(service,"incremental");
  assert.equal(settled.scan.aiCalls,1);assert.equal(settled.tasks[0].ai.engine,"llm");
  assert.equal(settled.usage.budgetUsed,1);
  assert.equal((await runScan(service,"incremental")).scan.aiDue,0);
});

test("a persisted legacy goalObject lock protects the goal during an explicit model review; unlocking just that alias restores opted-in writes",async t=>{
  const id="legacy-goal-lock",cardId="locked-manual-card";
  const card={id:cardId,title:"Owner card",origin:"auto",primarySessionId:id,sessions:[{id,title:"Session"}],
    status:"in_progress",goal:{text:"Original owner goal",status:"active",source:"task"},lockedFields:["goalObject","priority"],priority:"P0"};
  const host=makeHost({scripts:[okScript(),okScript()]});
  const {service}=await setup(t,{sessionIds:[id],state:{tasks:[card]},host});
  const review=async()=>{const out=await command(service,"task.analyze",{id:cardId});assert.equal(out.status,200);return out.json.data.task;};
  const retained=await review(); assert.equal(retained.goal.text,card.goal.text); assert.equal(retained.priority,"P0");
  assert.equal((await command(service,"task.unlock",{id:cardId,fields:["goalObject"],expectedUpdatedAt:retained.updatedAt})).status,200);
  const refreshed=await review(); assert.equal(refreshed.goal.text,TASK_PAYLOAD().tasks[0].goal);
  assert.equal(refreshed.priority,"P0");assert.deepEqual(refreshed.lockedFields,["priority"]);
});

test("single-turn substantive work is eligible with consent and budget, not small talk or injected text", async (t) => {
  const longRequest = "对比两条发布路线，分析迁移成本、验证方案和限制，并给出各自适用的条件。".repeat(5);
  const longAnswer = "测试记录显示路线甲在短任务下延迟较低，路线乙在大批量任务下内存占用更稳定。建议先比较当前任务的长度分布，再决定采用哪条路线。".repeat(13);
  const cases = [
    ["research-request", longRequest, "简短结论"],
    ["research-report", "比较两个方案", longAnswer],
    ["research-tools", "检查工作区布局", "已检查", ["one", "two", "three"]],
    ["ordinary", "今天几号", "星期五"],
    ["casual", "谢谢", longAnswer],
    ["injected", "<system-reminder>" + longRequest + "</system-reminder>", longAnswer],
    ["tool-output", "看看日期", "星期五", ["one"]],
    ["duplicate-tools", "检查例子", "已检查", ["same", "same", "same"]],
    ["reused-tools", "检查例子", "已检查", ["read", "edit", "read"]],
    ["delegated", "[dsh-mnemon:delegated review]\n" + longRequest, longAnswer],
  ];
  const host = makeHost({ scripts: Array.from({ length: 3 }, () => okScript()) });
  const ids = cases.map(([id]) => id);
  const { home, service } = await setup(t, { sessionIds: ids,
    state: { settings: { aiEnabled: false }, usage: { date: todayKey(), calls: 148, tokens: 100 } }, host });
  for (const [index, [id, user, assistant, callIds = []]] of cases.entries()) {
    const events = [];
    const add = (type, data) => events.push(event(type, events.length + 1, T0 + events.length * 1000, data));
    const text = (message) => [{ type: "text", text: message }];
    add("session", { id, cwd: path.join(home, `workspace-${index}`), createdAt: T0 });
    add("user/message", { content: text(user) });
    add("turn/start", { turn: 1 });
    for (const callId of callIds) {
      add("tool/call", { name: "read", callId, arguments: { path: "docs/example.md" } });
      add("tool/result", { toolCallId: callId, message: { content: text(longAnswer) } });
    }
    add("assistant/message", { message: { content: text(assistant) } });
    add("turn/end", { turn: 1, reason: { kind: "completed" } });
    writeFileDeep(path.join(home, "sessions", "escaped-demo", id, SESSION_FILE_NAME),
      zlib.zstdCompressSync(Buffer.from(events.map(item => JSON.stringify(item)).join("\n") + "\n")));
  }
  assert.equal((await runScan(service)).scan.aiCalls, 0);
  service.stop();
  // Upgrade a genuine rules-only board whose small-session decision predates the new signal.
  const { sessions } = readCacheFile(home);
  for (const [id, { meta }] of Object.entries(sessions)) {
    assert.equal(meta.smallForAutoAi, !ids.slice(0, 3).includes(id), id);
    delete meta.smallForAutoAi;
  }
  assert.ok(!JSON.stringify(sessions).includes(longAnswer), "cache must not retain report or tool-result bodies");
  writeCacheFile(home, sessions);
  const reopened = createKanbanService({ ctx: host.ctx });
  t.after(() => reopened.stop());
  await command(reopened, "settings.update", { patch: { aiEnabled: true } });
  const first = await runScan(reopened, "incremental");
  assert.equal(first.scan.aiDue, 3, "only long genuine instructions/answers or three distinct tool calls are due");
  assert.equal(first.scan.aiCalls, 2, "normal daily cap applies");
  assert.equal(first.scan.aiDeferredReason, "daily");
  await command(reopened, "settings.update", { patch: { dailyAiCallLimit: 500 } });
  const second = await runScan(reopened, "incremental");
  assert.equal(second.scan.aiCalls, 1);
  assert.deepEqual(aiTasks(second, "llm").map(task => task.primarySessionId).sort(), ids.slice(0, 3).sort());
  assert.equal((await runScan(reopened, "incremental")).scan.aiCalls, 0, "unchanged evidence does not spend again");
  assert.equal(host.streams.length, 3);
});

test("owner-role host reminders neither create rule cards nor spend a fresh AI unit; mixed human work survives", async t => {
  const id = "mixed-owner", phantom = "host-notice", notice = "<system-reminder>private injected housekeeping text</system-reminder>";
  const ask = "Compare the two release paths and document how to verify a recovered task.";
  const host = makeHost({ scripts: Array.from({length: 3}, () => okScript()) });
  const { home, service } = await setup(t, {sessionIds:[id, phantom], state:{settings:{aiEnabled:false}}, host});
  const line = text => ({type:"text",text});
  const file = sid => path.join(home,"sessions","escaped-demo",sid,SESSION_FILE_NAME);
  const frame = (type,seq,data) => zlib.zstdCompressSync(Buffer.from(JSON.stringify(event(type,seq,T0+seq,data))+"\n"));
  for (const sid of [id,phantom]) {
    const messages = [frame("session",1,{id:sid,createdAt:T0,cwd:home}), frame("user/message",2,{content:[line(notice)]})];
    if (sid===id) messages.push(frame("user/message",3,{content:[line(notice+"\n"+ask),line(notice)]}));
    messages.push(frame("turn/start",4,{turn:1}),frame("assistant/message",5,{message:{content:[line("Checked the candidate release.")]}}),
      frame("deliverables/presented",6,{files:[{path:"report.md"}]}),frame("turn/end",7,{turn:1,reason:{kind:"completed"}}));
    fs.writeFileSync(file(sid),Buffer.concat(messages));
  }
  const cards = (await runScan(service)).tasks;
  assert.deepEqual(cards.map(c=>c.primarySessionId),[id], "no task or review for a host-only prompt");
  assert.match(cards[0].goal.text,/Compare the two/);
  assert.doesNotMatch(JSON.stringify(cards[0]),/private injected/,"no goal, evidence or fact claims machine text as owner input");
  await command(service,"settings.update",{patch:{aiEnabled:true}});
  assert.equal((await runScan(service)).scan.aiCalls,1);
  assert.match(JSON.stringify(host.streams[0]),/Compare the two/);
  assert.doesNotMatch(JSON.stringify(host.streams[0]),/private injected/);
  service.stop();
  const {sessions} = readCacheFile(home);
  // Simulate the pre-fix cache. Its raw count includes system wrappers.
  sessions[id].meta.aiUserCount = 2; delete sessions[id].meta.lastOwnerIntentSeq;
  sessions[id].meta.aiAt = new Date(T0-3600_000).toISOString();
  writeCacheFile(home,sessions);
  const next=createKanbanService({ctx:host.ctx}); t.after(()=>next.stop());
  fs.appendFileSync(file(id),frame("user/message",8,{content:[line(notice)]}));
  assert.equal((await runScan(next,"incremental")).scan.aiCalls,0, "a later reminder is not a changed instruction");
  fs.appendFileSync(file(id),frame("user/message",9,{content:[line("Actually use the staging build first, then repeat the verification.")]}));
  assert.equal((await runScan(next,"incremental")).scan.aiCalls,1, "legacy counts must not hide a real newer instruction");
  assert.equal(host.streams.length,2);
});

test("restoring a local point cannot fund a provider call after today's stricter limit is spent", async t => {
  const { home, service, host } = await setup(t, {
    state: { settings: { dailyAiCallLimit: 150 }, usage: { budgetUsed: 10 } },
  });
  const ok = reply => (assert.equal(reply.status, 200, JSON.stringify(reply.json).slice(0, 300)), reply.json.data);
  const op = async (name, payload) => ok(await command(service, name, payload));
  const restore = async payload => op("backup.restore", { ...payload, ...await op("backup.preview", payload) });
  const file = path.join(home, "storages", "super-kanban", "state.json");
  await restore({ backup: { state: JSON.parse(fs.readFileSync(file, "utf8")) } });
  const [point] = await op("backup.points", {});
  await op("settings.update", { patch: { dailyAiCallLimit: 10 } });
  const polish = () => op("task.polishPrompt", { prompt: "Synthetic draft" });
  assert.equal((await polish()).reason, "daily-budget");
  await restore({ restorePointId: point.id });
  assert.equal((await polish()).reason, "daily-budget");
  assert.equal(host.streams.length, 0);
});

test("a restored board does not regenerate a locally deleted automatic source unless its card is actually in the backup", async t => {
  const id = "sess-deleted";
  const { home, service, host } = await setup(t, { sessionIds: [id], state: { settings: { aiEnabled: false } } });
  const file = path.join(home, "storages", "super-kanban", "state.json");
  const snapshot = () => ({ state: JSON.parse(fs.readFileSync(file, "utf8")) });
  const op = async (name, payload) => {
    const result = await command(service, name, payload);
    assert.equal(result.status, 200, JSON.stringify(result.json).slice(0, 300));
    return result.json.data;
  };
  const restore = async backup => op("backup.restore", { backup, ...await op("backup.preview", { backup }) });
  const empty = snapshot();
  const [card] = (await runScan(service)).tasks;
  assert.equal(card.primarySessionId, id);
  const withCard = snapshot();
  await op("task.delete", { id: card.id, expectedUpdatedAt: card.updatedAt });
  assert.deepEqual(snapshot().state.suppressedSessions, [id]);
  await restore(empty);
  assert.deepEqual((await runScan(service)).tasks, [], "a backup containing no card is not an instruction to track this source again");
  assert.deepEqual(snapshot().state.suppressedSessions, [id]);
  await restore(withCard);
  assert.deepEqual(snapshot().state.suppressedSessions, []);
  assert.equal((await runScan(service)).tasks[0]?.id, card.id, "explicitly restoring the card still works");
  assert.equal(host.streams.length, 0);
});

test("a planning-only conversation consumes no model allowance or card until work is requested", async t => {
  const id = "design-discussion";
  const host = makeHost({ scripts: [okScript()] });
  const { home, service } = await setup(t, { sessionIds: [id], host });
  const file = path.join(home, "sessions", "escaped-demo", id, SESSION_FILE_NAME);
  let seq = 0;
  const frame = (type, data) => zlib.zstdCompressSync(Buffer.from(JSON.stringify(event(type, ++seq, T0 + seq, data)) + "\n"));
  writeFileDeep(file, Buffer.concat([
    frame("session", { id, cwd: path.join(home, "workspace-0"), createdAt: T0 }),
    frame("user/message", { content: "先讨论登录方案，不要改代码。" }),
    frame("turn/start", {}), frame("assistant/message", { message: { content: "有两种可选方案。" } }),
    frame("turn/end", { reason: { kind: "completed" } }),
    frame("user/message", { content: "只聊一下迁移成本。" }), frame("turn/start", {}),
    frame("todo/write", { todos: [{ content: "Discuss", status: "completed" }] }),
    frame("turn/end", { reason: { kind: "completed" } }),
  ]));
  for (const mode of ["full", "incremental"]) {
    const board = await runScan(service, mode);
    assert.equal(board.tasks.length, 0);
    assert.equal(board.scan.aiDue, 0);
    assert.equal(board.scan.conversationSkipped, 1);
  }
  assert.equal(host.streams.length, 0);
  fs.appendFileSync(file, Buffer.concat([
    frame("user/message", { content: "按方案一实现登录流程并补测试。" }), frame("turn/start", {}),
    frame("todo/write", { todos: [{ content: "Implement", status: "completed" }, { content: "Verify", status: "pending" }] }),
    frame("turn/end", { reason: { kind: "completed" } }),
  ]));
  const updated = await runScan(service, "incremental");
  assert.equal(updated.tasks.length, 1);
  assert.equal(updated.tasks[0].progress, 50);
  assert.equal(host.streams.length, 1);
});

for (const action of ["create", "reopen", "ignore", "same", "steps", "checklist", "repeat-todo", "native-goal", "rule-todo"]) {
  test("accepted session scope keeps the signed work and reviews a later request: " + action, async t => {
    const id = "approved-scope", initial = TASK_PAYLOAD(), next = TASK_PAYLOAD();
    const changedGoal = ["create", "reopen", "ignore"].includes(action);
    if (changedGoal) Object.assign(next.tasks[0], { title: "申请展位", goal: "完成展位申请", nextSteps: ["邮寄资料"] });
    if (action === "same") next.tasks[0].evidence = [{ kind: "assistant", seq: 13, quote: "记录了新进展" }];
    if (action === "steps") next.tasks[0].nextSteps = ["检查移动端"];
    if (action === "checklist") next.tasks[0].subtasks = [{ text: "检查移动端", done: false }];
    const host = makeHost({ scripts: [okScript(initial), okScript(next), okScript(next)] });
    const { home, service } = await setup(t, { sessionIds: [id], host });
    const op = async (name, args) => {
      const result = await command(service, name, args);
      assert.equal(result.status, 200, name + " " + result.json.message);
      return result.json.data;
    };
    const original = (await runScan(service)).tasks[0];
    const ref = { id: original.id };
    for (const item of original.subtasks.filter(row => !row.done)) {
      await op("task.toggleSubtask", { ...ref, subtaskId: item.id, done: true });
    }
    const accepted = await op("task.accept", ref);
    assert.ok(accepted.acceptedAt);
    const rulesOnly = action === "rule-todo" || action === "repeat-todo";
    if (rulesOnly) await op("settings.update", { patch: { aiEnabled: false } });
    const request = action === "native-goal" ? "放弃修复登录流程并补测试，改为完成展位申请。" : changedGoal ? "帮我申请展位并邮寄资料" : action === "same" ? "补充登录验证截图" : "还需检查移动端";
    const rows = [
      event("user/message", 11, T0 + 60_000, { content: [{ type: "text", text: request }] }),
      event("turn/start", 12, T0 + 61_000, { turn: 2 }),
      event("assistant/message", 13, T0 + 62_000, { message: { content: [{ type: "text", text: "记录了新进展" }] } }),
      ...(rulesOnly ? [event("todo/write", 14, T0 + 62_500, { todos: [
        { content: action === "repeat-todo" ? "补充测试" : "检查移动端", status: "pending" },
      ] })] : []),
      event("turn/end", 15, T0 + 63_000, { turn: 2, reason: { kind: "completed" } }),
    ];
    fs.appendFileSync(path.join(home, "sessions", "escaped-demo", id, SESSION_FILE_NAME),
      zlib.zstdCompressSync(Buffer.from(rows.map(row => JSON.stringify(row)).join("\n") + "\n")));
    const clock = Date.now;
    t.mock.method(Date, "now", () => clock() + 200_000);
    if (["steps", "ignore"].includes(action)) await op("task.analyze", ref);
    else await runScan(service);
    assert.equal(host.streams.length, rulesOnly ? 1 : 2);
    const exported = (await call(service, { route: "/export" })).json;
    const [card] = exported.state.tasks;
    for (const key of ["goal", "title", "subtasks", "nextSteps", "acceptedAt", "status", "completionBasis", "keyFacts"]) {
      assert.deepEqual(card[key], accepted[key], key);
    }
    assert.ok(accepted.evidence.every(e => card.evidence.some(row => row.id === e.id && row.quote === e.quote)));
    if (action === "same") {
      assert.ok(card.evidence.some(row => row.seq === 13 && row.quote === "记录了新进展"));
      return assert.equal(card.scopeProposal, undefined);
    }
    const proposal = card.scopeProposal;
    assert.equal(proposal.sessionId, id);
    if (action === "native-goal") return assert.equal(proposal.goal, "完成展位申请");
    if (action === "repeat-todo") {
      assert.deepEqual(proposal.subtasks, ["补充测试"]);
      const { task } = await op("task.resolveScope", { ...ref, expectedCreatedAt: card.createdAt,
        expectedUpdatedAt: card.updatedAt, proposalId: proposal.id, action: "reopen" });
      assert.deepEqual(task.subtasks.filter(item => item.text === "补充测试").map(item => item.done), [false]);
      return assert.equal(task.acceptedAt, undefined);
    }
    if (!changedGoal) return assert.deepEqual(proposal[action === "steps" ? "nextSteps" : "subtasks"], ["检查移动端"]);
    assert.equal(proposal.goal, "完成展位申请");
    assert.deepEqual(proposal.nextSteps, ["邮寄资料"]);
    for (const purpose of ["continue", "portable"]) {
      const { prompt } = await op("task.continuePrompt", { ...ref, purpose });
      assert.doesNotMatch(prompt, /展位|邮寄资料/);
      assert.match(prompt, /提案/);
    }
    const preview = await op("backup.preview", { backup: exported });
    await op("backup.restore", { backup: exported, ...preview });
    const current = (await getState(service)).tasks[0];
    assert.deepEqual(current.scopeProposal, proposal);
    const choose = { ...ref, expectedUpdatedAt: current.updatedAt, expectedCreatedAt: current.createdAt, action, proposalId: proposal.id };
    for (const stale of [{ expectedUpdatedAt: card.updatedAt }, { proposalId: "other" }, { expectedCreatedAt: null }]) {
      assert.equal((await command(service, "task.resolveScope", { ...choose, ...stale })).status, 409);
    }
    const { task, created } = await op("task.resolveScope", choose);
    assert.equal(task.scopeProposal, undefined);
    assert.equal((await command(service, "task.resolveScope", choose)).status, 409);
    if (action !== "reopen") assert.equal(task.acceptedAt, accepted.acceptedAt);
    if (action === "ignore") {
      const repeated = await op("task.analyze", ref);
      assert.equal(repeated.task.scopeProposal, undefined);
      assert.equal(repeated.task.acceptedAt, accepted.acceptedAt);
      return;
    }
    const adopted = action === "create" ? created : task;
    assert.equal(adopted.goal.text, proposal.goal);
    assert.equal(adopted.goal.status, "active");
    assert.deepEqual(adopted.nextSteps, proposal.nextSteps);
    assert.equal(adopted.acceptedAt, undefined);
    assert.notEqual(adopted.status, "done");
    if (created) {
      assert.notEqual(created.id, task.id);
      assert.equal(created.primarySessionId, null);
      assert.deepEqual(created.evidence, []);
    }
  });
}
