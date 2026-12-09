import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import { createKanbanService } from "../server/service.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { request } from "./helpers/card-write-fixture.mjs";

const main = "judged-session", rulesOnly = "checklist-session";
function seed(t, ignore) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-scan-version-"));
  const old = process.env.DSH_HOME, ts = Date.now() - 60_000;
  process.env.DSH_HOME = home;
  let service;
  t.after(() => {
    try { service?.stop(); } finally {
      if (old === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = old;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
  function write(id, updated) {
    const file = path.join(home, "sessions", "ws", id, SESSION_FILE_NAME);
    const ev = (type, seq, data) => ({ type, seq, time: ts + seq, data });
    const text = (s) => ({ content: [{ type: "text", text: s }] });
    const rows = [ev("session", 1, { id, cwd: home, createdAt: ts }), ev("session/title", 2, { title: id }),
      ev("user/message", 3, text("Prepare the delivery and check the release plan")), ev("turn/start", 4, { turn: 1 }),
      ev("assistant/message", 5, { message: text("The original plan is complete.") }),
      ev("todo/write", 6, { todos: [{ content: "Initial release", status: "completed" }] })];
    if (id === main) rows.push(ev("deliverables/presented", 7, { files: [{ path: "README.md", description: "Delivery plan" }] }));
    rows.push(ev("turn/end", 8, { turn: 1, reason: { kind: "completed" } }));
    if (updated) rows.push(ev("user/message", 9, text("Wait: add a rollback check before releasing")),
      ev("todo/write", 10, { todos: [{ content: "Verify the new rollback path", status: "pending" }] }),
      ev("turn/end", 11, { turn: 2, reason: { kind: "completed" } }));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, zstdCompressSync(Buffer.from(rows.map((r) => JSON.stringify(r)).join("\n") + "\n")));
  }
  write(main, false); write(rulesOnly, false);
  const state = createEmptyState();
  Object.assign(state.settings, { aiEnabled: true, autoScan: !ignore });
  createStore({ dshHome: home }).saveState(state);
  const workspace = { path: home, title: "Fixture", sessionIds: [main, rulesOnly] };
  fs.writeFileSync(path.join(home, "storages", "workspace.json"), JSON.stringify({
    global: { workspaceIds: ["ws"] }, tables: { workspaces: { ws: workspace } },
  }));
  const pending = Promise.withResolvers(), release = Promise.withResolvers();
  let calls = 0;
  const llm = { listProviders: () => [{ id: "fixture" }], async *stream() {
    const n = ++calls;
    if (n === 1) { pending.resolve(); await release.promise; }
    const data = n === 1 && ignore ? { ignore: true, tasks: [] } : { tasks: [
      { title: n === 1 ? "Old verdict" : "New verdict", status: n === 1 ? "done" : "in_progress", progress: n === 1 ? 100 : 30 },
    ] };
    yield { type: "text-delta", index: 0, text: JSON.stringify(data) };
    yield { type: "usage", usage: { totalTokens: 21 } };
    yield { type: "finish", reason: { kind: "stop" } };
  } };
  service = createKanbanService({ ctx: { logger: { info() {}, warn() {} }, get(id) {
    if (id === "llm") return llm;
    if (id === "agentDefaultModel") return { currentSelection: () => ({ provider: "fixture", model: "test" }) };
  } } });
  const cmd = (op, payload = {}) => request(service, "/command", { op, payload });
  const cache = () => JSON.parse(fs.readFileSync(path.join(home, "storages", "super-kanban", "sessions-cache.json"))).sessions;
  async function settled() {
    for (;;) {
      const { data } = await request(service, "/state");
      if (data.scan.state !== "running") return data;
      await new Promise(setImmediate);
    }
  }
  return { cmd, cache, settled, write, pending: pending.promise, resume: () => release.resolve() };
}

for (const ignore of [false, true]) {
  const label = ignore ? "workspace ignore" : "automatic completed";
  test(label + ": a new source version discards both model and rules jobs, tracks the expense and remains retryable", { timeout: 15_000 }, async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const f = seed(t, ignore);
    const created = (await f.cmd("task.create", { title: "Existing owner card", sessionId: main })).data.data;
    if (ignore) assert.equal((await f.cmd("scan.start", { mode: "full", workspaceId: "ws" })).status, 200);
    else t.mock.timers.tick(3000); // real startup scan, without sleeping 3 seconds
    await f.pending;
    // Neither the in-flight model job nor the queued rules-only job belongs
    // to this version. No live DSH event is necessary to detect the change.
    f.write(main, true); f.write(rulesOnly, true); f.resume();
    const board = await f.settled();
    assert.equal(board.scan.manual, ignore); assert.equal(board.scan.workspaceId, ignore ? "ws" : null);
    assert.equal(board.scan.aiCalls, 1); assert.equal(board.scan.tokens, 21);
    assert.equal(board.usage.budgetUsed, 1);
    assert.equal(board.scan.aiPending, 1);
    assert.equal(board.scan.resultKind, "partial");
    assert.equal(board.tasks.length, 1, "no stale rules-only card");
    assert.deepEqual(board.tasks[0].review, created.review, "no review for the old turn");
    assert.equal(board.tasks[0].updatedAt, created.updatedAt);
    assert.equal(board.tasks[0].status, created.status);
    for (const entry of Object.values(f.cache())) {
      assert.equal(entry.pendingApply, true);
      assert.ok(!entry.meta.aiAt); assert.ok(!entry.meta.aiIgnored);
    }
    const details = (await f.cmd("scan.details", { startedAt: board.scan.startedAt })).data.data;
    assert.deepEqual(details.failures.map(({ id, phase, reason }) => [id, phase, reason]).sort(), [
      [main, "apply", "session-changed"], [rulesOnly, "apply", "session-changed"],
    ].sort());
    assert.equal((await f.cmd("scan.retry", { startedAt: board.scan.startedAt, id: main })).status, 200);
    const retry = await f.settled(), card = retry.tasks.find(task => task.id === created.id);
    assert.equal(retry.scan.resultKind, "complete"); assert.equal(retry.scan.retryOf, board.scan.startedAt);
    assert.equal(retry.usage.budgetUsed, 2); assert.ok(f.cache()[main].meta.aiAt);
    assert.equal(card.sessionContext.lastEventSeq, 11);
    assert.ok(card.subtasks.some(item => item.text === "Verify the new rollback path"));
    assert.equal((await f.cmd("scan.start", { mode: "incremental" })).status, 200);
    const again = await f.settled();
    assert.ok(again.tasks.find(task => task.primarySessionId === rulesOnly)?.sessionContext.lastEventSeq === 11);
    assert.ok(!f.cache()[rulesOnly].pendingApply);
  });
}
