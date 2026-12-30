import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import { createKanbanService } from "../server/service.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { createEmptyState, createStore, EVIDENCE_QUOTE_LIMIT } from "../server/store.mjs";
import { request } from "./helpers/card-write-fixture.mjs";

const parent = "fixture-parent", child = "child-a-123456", sibling = "child-b-123456";
const text = s => ({ content: [{ type: "text", text: s }] });
const rowsOf = (board, id) => board.tasks[0]?.evidence?.filter(row => row.sessionId === id) || [];
function fixture(t, titles = ["Existing verdict"]) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kanban-child-"));
  const old = process.env.DSH_HOME, ts = Date.now() - 5_000;
  process.env.DSH_HOME = home;
  let service, calls = 0;
  t.after(() => {
    try { service?.stop(); } finally {
      if (old === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = old;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
  const file = id => path.join(home, "sessions", "ws", id, SESSION_FILE_NAME);
  function write(file, val) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, val); }
  const ev = (type, seq, data) => ({ type, seq, time: ts + seq, data });
  const pack = rows => zstdCompressSync(Buffer.from(rows.map(JSON.stringify).join("\n") + "\n"));
  function append(id, seq, quote, kind = "completed") {
    fs.appendFileSync(file(id), pack([ev("assistant/message", seq, { message: text(quote) }),
      ev("turn/end", seq + 1, { turn: 1, reason: { kind } })]));
  }
  for (const id of [parent, child, sibling]) {
    const sub = id !== parent;
    const rows = [ev("session", 1, { id, cwd: home, ...(sub && { parentSession: parent }) }),
      ev("user/message", 2, text("Prepare a delivery plan and verify release readiness")),
      ev("turn/start", 3, { turn: 1 }), ev("assistant/message", 4, { message: text("Initial work for " + id) })];
    if (!sub) rows.push(ev("deliverables/presented", 5, { files: [{ path: "README.md", description: "Plan" }] }),
      ev("turn/end", 6, { turn: 1, reason: { kind: "completed" } }));
    write(file(id), pack(rows));
    write(path.join(home, "storages", "session_projcache", "sessions", id + ".json"), JSON.stringify({
      record: { identity: { cwd: home, createdAt: ts }, rows: {
        title: { val: "Synthetic " + id }, ...(!sub && { subagentCatalog: { val: { head: {
          values: [{ childId: child }, { childId: sibling }] } } } }),
      } },
    }));
  }
  write(path.join(home, "storages", "workspace.json"), JSON.stringify({
    global: { workspaceIds: ["ws"] }, tables: { workspaces: { ws: { path: home, title: "Fixture", sessionIds: [parent] } } },
  }));
  const state = createEmptyState();
  Object.assign(state.settings, { aiEnabled: true, autoScan: false });
  createStore({ dshHome: home }).saveState(state);
  const llm = { listProviders: () => [{ id: "fixture" }], async *stream() {
    calls++;
    const tasks = titles.map(title => ({ title, status: "in_progress", progress: 50 }));
    yield { type: "text-delta", index: 0, text: JSON.stringify({ tasks }) };
    yield { type: "usage", usage: { totalTokens: 17 } };
    yield { type: "finish", reason: { kind: "stop" } };
  } };
  const ctx = { logger: { info() {}, warn() {} }, get(id) {
    if (id === "llm") return llm;
    if (id === "agentDefaultModel") return { currentSelection: () => ({ provider: "fixture", model: "test" }) };
  } };
  service = createKanbanService({ ctx });
  async function cmd(op, payload = {}) {
    const res = await request(service, "/command", { op, payload });
    assert.equal(res.status, 200, JSON.stringify(res.data)); return res.data.data;
  }
  async function settled() {
    for (let i = 0; i < 1000; i++) {
      const board = (await request(service, "/state")).data;
      if (board.scan.state !== "running") return board;
      await new Promise(r => setTimeout(r, 5));
    }
    assert.fail("synthetic scan did not finish");
  }
  return { cmd, settled, append, file, calls: () => calls,
    scan: async (mode = "incremental") => { await cmd("scan.start", { mode }); return settled(); },
    restart() { service.stop(); service = createKanbanService({ ctx }); },
    cache: () => JSON.parse(fs.readFileSync(path.join(home, "storages", "super-kanban", "sessions-cache.json"))).sessions,
  };
}

test("a shared parent's child evidence has no implicit owner before or after restart", async t => {
  const f = fixture(t, ["Delivery", "Verification"]), first = await f.scan();
  assert.equal(first.tasks.length, 2);
  const summary = board => board.tasks.map(task => [task.evidence, task.artifacts, task.review ?? null]);
  assert.deepEqual(summary(first), [[[], [], null], [[], [], null]]);
  f.restart();
  f.append(child, 5, "New report without a subject");
  assert.deepEqual(summary(await f.scan()), summary(first));
  assert.equal(f.calls(), 1);
});

test("child-only changes refresh one existing owner without another model call; colliding short IDs stay distinct", async t => {
  const f = fixture(t), first = await f.scan();
  assert.equal(first.tasks.length, 1); assert.equal(f.calls(), 1);
  assert.equal(rowsOf(first, child)[0].seq, 4); assert.equal(rowsOf(first, sibling)[0].id, rowsOf(first, child)[0].id);
  const original = first.tasks[0];
  const edited = await f.cmd("task.update", { id: original.id, patch: { notes: "Keep my note", title: "Owner's title" } });
  const quote = "Evidence confirmed. ".repeat(50);
  f.append(child, 5, quote); f.append(sibling, 5, "Second outcome", "error");
  const board = await f.scan(), card = board.tasks[0];
  assert.equal(board.tasks.length, 1); assert.equal(board.scan.newTasks, 0);
  assert.equal(board.scan.updatedTasks, 1); assert.equal(board.scan.applyProcessed, 0);
  assert.equal(board.scan.aiCalls, 0); assert.equal(f.calls(), 1);
  assert.deepEqual([card.title, card.notes, card.status, card.ai, card.review, card.history, card.lockedFields],
    [edited.title, edited.notes, edited.status, edited.ai, edited.review, edited.history, edited.lockedFields]);
  const [a] = rowsOf(board, child), [b] = rowsOf(board, sibling);
  assert.equal(rowsOf(board, child).length, 1); assert.equal(rowsOf(board, sibling).length, 1);
  assert.equal(a.seq, 6); assert.equal(a.kind, "artifact"); assert.equal(a.quote.length, EVIDENCE_QUOTE_LIMIT);
  assert.equal(b.seq, 6); assert.equal(b.quote, "Second outcome"); assert.notEqual(a.text, b.text);
  assert.equal(f.cache()[child].meta.childEvidence.quote, a.quote);
  f.restart();
  const again = await f.scan("full");
  assert.equal(again.scan.updatedTasks, 0); assert.equal(f.calls(), 1);
  assert.deepEqual(rowsOf(again, child), [a]); assert.deepEqual(rowsOf(again, sibling), [b]);
});

function pauseChildStat(t, f) {
  const pending = Promise.withResolvers(), resume = Promise.withResolvers();
  const original = fs.promises.lstat; let active = true;
  t.mock.method(fs.promises, "lstat", async function(file, ...args) {
    if (file === f.file(child) && active) { active = false; pending.resolve(); await resume.promise; }
    return original.call(this, file, ...args);
  });
  t.after(resume.resolve);
  return { pending: pending.promise, resume: resume.resolve };
}

test("a later child append discards just its stale result; child-only retry reads the new version", { timeout: 12_000 }, async t => {
  const f = fixture(t); await f.scan();
  f.append(child, 5, "Superseded"); f.append(sibling, 5, "Sibling completed");
  const gate = pauseChildStat(t, f);
  await f.cmd("scan.start", { mode: "incremental" }); await gate.pending;
  f.append(child, 7, "Newest child message", "error"); gate.resume();
  const partial = await f.settled();
  assert.equal(partial.scan.resultKind, "partial"); assert.equal(rowsOf(partial, child)[0].seq, 4);
  assert.equal(rowsOf(partial, sibling)[0].seq, 6);
  const detail = await f.cmd("scan.details", { startedAt: partial.scan.startedAt });
  assert.deepEqual(detail.failures.map(({ id, phase, reason }) => [id, phase, reason]), [[child, "apply", "session-changed"]]);
  await f.cmd("scan.retry", { startedAt: partial.scan.startedAt, id: child });
  const retry = await f.settled();
  assert.equal(retry.scan.resultKind, "complete"); assert.equal(retry.scan.total, 1);
  assert.equal(rowsOf(retry, child)[0].seq, 8); assert.equal(rowsOf(retry, child)[0].quote, "Newest child message");
  assert.equal(f.calls(), 1);
});

test("a cancelled child-only apply replays from the compact cache after restart", { timeout: 12_000 }, async t => {
  const f = fixture(t); await f.scan();
  f.append(child, 5, "Saved after cancel");
  const gate = pauseChildStat(t, f);
  await f.cmd("scan.start", { mode: "incremental" }); await gate.pending;
  await f.cmd("scan.cancel"); gate.resume();
  const cancelled = await f.settled();
  assert.equal(rowsOf(cancelled, child)[0].seq, 4); assert.equal(f.cache()[child].meta.lastEventSeq, 6);
  f.restart();
  const replayed = await f.scan();
  assert.equal(replayed.scan.updatedTasks, 1); assert.equal(rowsOf(replayed, child)[0].seq, 6);
  assert.equal(replayed.scan.aiCalls, 0);
});

test("deleting the parent while child evidence is being checked cannot recreate its card", { timeout: 12_000 }, async t => {
  const f = fixture(t), first = await f.scan();
  f.append(child, 5, "No surviving owner");
  const gate = pauseChildStat(t, f);
  await f.cmd("scan.start", { mode: "incremental" }); await gate.pending;
  await f.cmd("task.delete", { id: first.tasks[0].id }); gate.resume();
  assert.equal((await f.settled()).tasks.length, 0);
  assert.equal((await f.scan("full")).tasks.length, 0);
  assert.equal(f.calls(), 1);
});

test("a new parent source version during child validation invalidates the group; Retry updates it", { timeout: 12_000 }, async t => {
  const f = fixture(t); await f.scan();
  f.append(child, 5, "Behind parent version check");
  const gate = pauseChildStat(t, f);
  await f.cmd("scan.start", { mode: "incremental" }); await gate.pending;
  f.append(parent, 7, "Parent changed during scan"); gate.resume();
  const partial = await f.settled();
  assert.equal(partial.scan.resultKind, "partial"); assert.equal(rowsOf(partial, child)[0].seq, 4);
  const detail = await f.cmd("scan.details", { startedAt: partial.scan.startedAt });
  assert.deepEqual(detail.failures.map(item => item.id).sort(), [parent, child].sort());
  await f.cmd("scan.retry", { startedAt: partial.scan.startedAt });
  const again = await f.settled();
  assert.equal(again.scan.resultKind, "complete"); assert.equal(rowsOf(again, child)[0].seq, 6);
});

test("a parent rebound while checking a child writes neither stale owner, then refreshes the new one", { timeout: 12_000 }, async t => {
  const f = fixture(t), first = await f.scan(), old = first.tasks[0].id;
  f.append(child, 5, "For the new owner");
  const gate = pauseChildStat(t, f);
  await f.cmd("scan.start", { mode: "incremental" }); await gate.pending;
  await f.cmd("task.relink", { id: old, sessionIds: ["replacement-session"] });
  const next = await f.cmd("task.create", { title: "Explicit new owner", sessionId: parent });
  gate.resume();
  const byId = (board, id) => board.tasks.find(card => card.id === id).evidence.filter(row => row.sessionId === child);
  const raced = await f.settled();
  assert.equal(byId(raced, old)[0].seq, 4); assert.deepEqual(byId(raced, next.id), []);
  const again = await f.scan();
  assert.equal(byId(again, old)[0].seq, 4); assert.equal(byId(again, next.id)[0].seq, 6);
  assert.equal(again.tasks.length, 2); assert.equal(f.calls(), 1);
});

test("conflicting parent catalogs never attach the child's answer to either task", async t => {
  const f = fixture(t), extra = "zzz-other-parent", home=process.env.DSH_HOME;
  const catalog = id => path.join(home,"storages","session_projcache","sessions",id+".json");
  const file = f.file(extra), stamp=Date.now()-2_000;
  fs.mkdirSync(path.dirname(file), {recursive:true});
  const events=[["session",{id:extra,cwd:home,createdAt:stamp}],["user/message",text("Prepare a second independent work plan")],
    ["turn/start",{turn:1}],["turn/end",{turn:1,reason:{kind:"completed"}}]];
  fs.writeFileSync(file,zstdCompressSync(Buffer.from(events.map(([type,data],i)=>JSON.stringify({type,seq:i+1,time:stamp+i,data})).join("\n")+"\n")));
  fs.writeFileSync(catalog(extra),JSON.stringify({record:{identity:{cwd:home},rows:{subagentCatalog:{val:{head:{values:[{childId:child}]}}}}}}));
  // A legacy child only has a directory-catalog relationship. It must not
  // become a top-level task while the catalogs disagree or stay orphaned
  // after the owner is unambiguous, even without another write to its log.
  const legacy = [["session",{id:child,cwd:home,createdAt:stamp,delegationDepth:0}],["user/message",text("Follow the primary task")],
    ["turn/start",{turn:1}],["assistant/message",{message:text("Legacy child answer") }]];
  fs.writeFileSync(f.file(child), zstdCompressSync(Buffer.from(legacy.map(([type,data],i)=>JSON.stringify({type,seq:i+1,time:stamp+i,data})).join("\n")+"\n")));
  const inspect = board => board.tasks.flatMap(c=>c.evidence.filter(e=>e.sessionId===child));
  const first=await f.scan();
  assert.equal(first.tasks.length,2,"ambiguous child is still subordinate");
  assert.deepEqual(inspect(first),[],"not even the first directory/candidate wins");
  f.restart(); f.append(child,5,"This message is not evidence for either parent");
  assert.deepEqual(inspect(await f.scan()),[]);
  fs.writeFileSync(catalog(extra),JSON.stringify({record:{identity:{cwd:home},rows:{}}}));
  const repaired=await f.scan();
  const owner=repaired.tasks.find(c=>c.primarySessionId===parent);
  assert.equal(inspect(repaired).length,1);
  assert.equal(owner.evidence.find(e=>e.sessionId===child)?.quote,"This message is not evidence for either parent");
});
