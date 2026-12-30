import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createKanbanService } from "../server/service.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { createStore, createEmptyState, stableTaskId } from "../server/store.mjs";
import { request } from "./helpers/card-write-fixture.mjs";

const quote = "A unique phrase available only in the middle of the session.";
const next = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));

function seed(t, { count = 1, onAsk, answer, settings = {}, filler = 0, workspaces = null, truncateFirst = false,
  title, todo = "Inspect the fixture", prompt = "Prepare detailed migration deliverables and validation tests" } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "board-scan-queue-"));
  const oldHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const now = Date.now() - 3600000;
  const ids = Array.from({ length: count }, (_, i) => "synthetic-" + String(i).padStart(3, "0"));
  const file = id => path.join(home, "sessions", "fixture", id, SESSION_FILE_NAME);
  function write(id, extra = false) {
    const ev = (type, seq, data) => ({ type, seq, time: now + seq, data });
    const events = [
      ev("session", 1, { id, createdAt: now, cwd: home }),
      ev("session/title", 2, { title: title ?? "Audit " + id }),
      ev("user/message", 3, { content: [{ type: "text", text: prompt }] }),
      ev("turn/start", 4, { turn: 1 }),
      ev("assistant/message", 5, { message: { content: [{ type: "text", text: quote }] } }),
      ev("tool/call", 6, { name: "write", callId: "example", arguments: JSON.stringify({ path: "notes.md" }) }),
      ev("todo/write", 7, { todos: todo ? [{ content: todo, status: "pending" }] : [] }),
      ...Array.from({ length: filler }, (_, i) => ev("assistant/message", 8 + i, { message: {
        content: [{ type: "text", text: id + ":" + i + ":" + "0123456789abcdef".repeat(375) }],
      } })),
      ev("deliverables/presented", 8 + filler, { files: [{ path: "notes.md", description: "Draft" }] }),
      ev("assistant/message", 9 + filler, { message: { content: [{ type: "text", text: "Prepared a draft for review." }] } }),
      ev("turn/end", 10 + filler, { turn: 1, reason: { kind: "completed" } }),
    ];
    if (extra) events.push(ev("user/message", 11 + filler, { content: [{ type: "text", text: "New follow-up for an additional migration milestone." }] }));
    fs.mkdirSync(path.dirname(file(id)), { recursive: true });
    fs.writeFileSync(file(id), zlib.zstdCompressSync(Buffer.from(events.map(e => JSON.stringify(e)).join("\n") + "\n")));
  }
  for (const id of ids) write(id);
  const state = createEmptyState();
  Object.assign(state.settings, { aiEnabled: true, autoScan: false, ...settings });
  createStore({ dshHome: home }).saveState(state);
  const registry = path.join(home, "storages", "workspace.json");
  if (workspaces) fs.writeFileSync(registry, JSON.stringify({ tables: { workspaces: workspaces(home, ids) } }));
  let calls = 0;
  const llm = {
    async *stream() {
      calls++;
      if (onAsk) await onAsk(calls, { ids, write });
      if (truncateFirst && calls === 1) {
        yield { type: "finish", reason: { kind: "max-tokens" } };
        return;
      }
      const tasks = ["Migration", "Verification"].map(title => ({
        title, goal: title + " for the sample project", status: "in_progress", priority: "P1", progress: 30,
        keyFacts: [], issues: [], milestones: [], subtasks: [], nextSteps: [], tags: [], reason: title, confidence: 0.8,
        evidence: [{ kind: "assistant", quote, text: "Middle event citation", seq: 99999 }],
      }));
      yield { type: "text-delta", index: 0, text: JSON.stringify(answer ? answer(calls, tasks) : { sessionSummary: "Plan", ignore: false, tasks }) };
      yield { type: "usage", usage: { totalTokens: 100 } };
      yield { type: "finish", reason: { kind: "stop" } };
    },
    listProviders: () => [{ id: "fixture" }],
    listModels: () => [{ provider: "fixture", id: "fixture-model" }],
  };
  const ctx = { get: id => id === "llm" ? llm : id === "agentDefaultModel" ? {
    currentSelection: () => ({ provider: "fixture", model: "fixture-model" }),
  } : undefined, logger: { info() {}, warn() {} } };
  let service = createKanbanService({ ctx });
  const board = async () => (await request(service, "/state")).data;
  const command = (op, payload) => request(service, "/command", { op, payload });
  t.after(() => {
    try { service.stop(); } finally {
      if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
      fs.rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
    }
  });
  async function scan(mode = "full", options = {}) {
    assert.equal((await command("scan.start", { mode, ...options })).status, 200);
    const until = Date.now() + 25000;
    for (;;) {
      const result = await board();
      if (result.scan.state !== "running") return result;
      assert.ok(Date.now() < until, "scan completion deadline");
      await next();
    }
  }
  return { ids, write, file, registry, home, now, board, command, scan, calls: () => calls, restart: afterStop => {
    service.stop(); afterStop?.(); service = createKanbanService({ ctx });
  } };
}

test("reanalyzing an older card retires only the superseded goal from the same session, including continuation", async t => {
  const f = seed(t, { settings: { aiEnabled: false } });
  const [task] = (await f.scan()).tasks;
  const facts = [
    { id: "old", sessionId: f.ids[0], kind: "goal", seq: 3, text: "Old vertical draft" },
    { id: "peer", sessionId: "another", kind: "goal", seq: 3, text: "Separate source" },
  ];
  f.restart(() => {
    const file = path.join(f.home, "storages", "super-kanban", "state.json");
    const old = JSON.parse(fs.readFileSync(file, "utf8"));
    old.tasks[0].keyFacts = facts;
    fs.writeFileSync(file, JSON.stringify(old));
  });
  assert.equal((await f.board()).tasks[0].keyFacts[0].text, facts[0].text);
  const result = await f.command("task.analyze", { id: task.id });
  assert.equal(result.status, 200);
  const board = await f.board();
  assert.deepEqual(board.tasks.map(row => row.id), [task.id]);
  const goals = board.tasks[0].keyFacts.filter(f => f.kind === "goal").map(f => f.text);
  assert.deepEqual(goals, ["Prepare detailed migration deliverables and validation tests", facts[1].text]);
  const draft = await f.command("task.continuePrompt", { id: task.id, target: "newSession" });
  assert.equal(draft.status, 200);
  assert.doesNotMatch(draft.data.data.prompt, /Old vertical draft/);
  assert.equal(f.calls(), 0);
});

test("a repeated subject on the first paid scan falls back to one native card without retrying an ambiguous split", async t => {
  const f = seed(t, { answer(_n, tasks) {
    return { tasks: [{ ...tasks[0], title: "Verify  sign-in" }, { ...tasks[1], title: " Verify sign-in ", status: "done" }] };
  } });
  const board = await f.scan();
  assert.equal(board.tasks.length, 1);
  assert.equal(board.tasks[0].ai.engine, "rules");
  assert.equal(board.scan.aiFailures, 1);
  assert.equal(f.calls(), 1);
  assert.equal((await f.scan("incremental")).tasks.length, 1);
  assert.equal(f.calls(), 1);
});

test("actual AI split keeps a deleted sibling in the bin across a rescan and restores exact citations after restart", async t => {
  const f = seed(t);
  const [sid] = f.ids, first = stableTaskId(sid, 0), second = stableTaskId(sid, 1);
  const b = await f.scan();
  assert.deepEqual(b.tasks.map(t => t.id).sort(), [first, second].sort());
  const ref = b.tasks.find(t => t.id === second).evidence.find(e => e.quote === quote);
  assert.deepEqual([ref?.seq, ref?.time, ref?.kind, ref?.text], [5, f.now + 5, "assistant", quote]);
  assert.equal((await f.command("task.delete", { id: second })).status, 200);
  f.write(sid, true);
  // The new turn bypasses the normal AI cooldown only when marked as due.
  const cacheFile = path.join(f.home, "storages", "super-kanban", "sessions-cache.json");
  f.restart(() => {
    const cache = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    cache.sessions[sid].meta.aiAt = null;
    fs.writeFileSync(cacheFile, JSON.stringify(cache));
  });
  assert.deepEqual((await f.scan()).tasks.map(t => t.id), [first]);
  assert.ok(f.calls() >= 2, "rescan really attempted to split");
  const restored = await f.command("task.restore", { id: second });
  assert.equal(restored.status, 200, JSON.stringify(restored.data));
  assert.deepEqual(restored.data.data.evidence.find(e => e.quote === quote), ref);
});

test("budgeted jobs recover citations after the read phase; deferred jobs retain deterministic data", async t => {
  const f = seed(t, { count: 9, settings: { aiBudgetMode: "fixed", maxAiCallsPerScan: 5 } });
  const b = await f.scan();
  assert.equal(b.scan.aiCalls, 5); assert.equal(b.scan.aiPending, 4);
  assert.equal(b.tasks.length, 14);
  for (const task of b.tasks) {
    assert.equal(task.subtasks.some(x => x.text === "Inspect the fixture"), task.ai.engine === "rules");
    if (task.ai.engine === "llm") {
      const ref = task.evidence.find(e => e.quote === quote);
      assert.deepEqual([ref?.seq, ref?.time, ref?.kind, ref?.text], [5, f.now + 5, "assistant", quote]);
    }
  }
});

test("a newer log is not judged using an older digest; next incremental scan picks it up", async t => {
  const f = seed(t, { count: 4, onAsk(n, { ids, write }) { if (n === 1) write(ids[3], true); } });
  const b = await f.scan();
  assert.equal(b.scan.aiCalls, 3); assert.equal(b.scan.aiPending, 1);
  assert.equal(b.tasks.some(t => t.primarySessionId === f.ids[3]), false);
  const again = await f.scan("incremental");
  assert.equal(again.tasks.some(t => t.primarySessionId === f.ids[3] && t.sessions[0].seqEnd === 11), true);
});

test("scan notice keeps genuine budget deferrals separate from a changed version and a broken log", async t => {
  const f = seed(t, { count: 9, settings: { aiBudgetMode: "fixed", maxAiCallsPerScan: 5 },
    // Wait for the first two calls to finish. Their results still await writeback.
    onAsk(n, { ids, write }) { if (n === 3) write(ids[0], true); } });
  fs.writeFileSync(f.file(f.ids[8]), "invalid synthetic session");
  const { scan, usage } = await f.scan();
  assert.deepEqual([scan.resultKind, scan.sessionReadFailures, scan.applyFailures, scan.aiDeferredReason],
    ["partial", 1, 1, "budget"]);
  assert.deepEqual([scan.aiCalls, scan.tokens, scan.aiPending, usage.budgetUsed], [5, 500, 4, 5]);
  assert.match(scan.message, /已处理 7 个会话 · 1 个会话读取失败 · 1 个会话的结果未应用/);
  assert.match(scan.message, /AI 5 次\/500 tokens/);
  assert.match(scan.message, /核对后重新扫描/);
  assert.match(scan.message, /剩余 3 个会话下次扫描继续/);
  const again = await f.scan("incremental");
  assert.equal(again.scan.aiCalls, 4, "a changed but still eligible session can be analyzed along with the three deferred ones");
  assert.equal(again.scan.aiPending, 0);
});

function allowNewAnalysis(f) {
  f.write(f.ids[0], true);
  f.restart(() => {
    const file = path.join(f.home, "storages", "super-kanban", "sessions-cache.json");
    const cache = JSON.parse(fs.readFileSync(file, "utf8"));
    cache.sessions[f.ids[0]].meta.aiAt = new Date(Date.now() - 300_000).toISOString();
    fs.writeFileSync(file, JSON.stringify(cache));
  });
}

test("background review matches existing split subjects independent of order, and can add a genuinely new third subject", async t => {
  const f = seed(t,{answer(n,tasks) {
    if (n === 1) return {tasks};
    const first = {...tasks[0],goal:"New migration plan",priority:"P0"};
    const second = {...tasks[1],goal:"New verification plan",priority:"P3"};
    return {tasks:[second,{...tasks[1],title:"Docs",goal:"New reference"},first]};
  }});
  const original = await f.scan(), byTitle = title => original.tasks.find(c=>c.title===title).id;
  allowNewAnalysis(f);
  const result=await f.scan("incremental");
  assert.equal(result.scan.aiCalls,1); assert.equal(result.scan.resultKind,"complete");
  const byId = id=>result.tasks.find(c=>c.id===id);
  assert.deepEqual([byId(byTitle("Migration")).title,byId(byTitle("Migration")).goal.text,byId(byTitle("Migration")).priority],
    ["Migration","New migration plan","P0"]);
  assert.deepEqual([byId(byTitle("Verification")).title,byId(byTitle("Verification")).goal.text,byId(byTitle("Verification")).priority],
    ["Verification","New verification plan","P3"]);
  assert.ok(result.tasks.find(c=>c.title==="Docs" && c.goal.text==="New reference"));
});

async function firstModelPass(t, { limit = 2, todo = true, files = false, wait = "guide",
  truncateFirst = false, dependency = false, titles = ["Check diagrams", "Prepare guide"] } = {}) {
  const f = seed(t, { truncateFirst, settings: { aiEnabled: false, maxTasksPerSession: limit },
    title: "Prepare guide", todo: todo ? "Guide preface" : null, prompt: "Prepare the guide and check all the diagrams.",
    answer(_n, tasks) {
      return { tasks: titles.map((title, index) => ({ ...tasks[index], title, goal: title + " for review" })) };
    },
  });
  if (files) fs.writeFileSync(path.join(f.home, "notes.md"), "Guide draft");
  const initial = await f.scan();
  const [card] = initial.tasks;
  assert.deepEqual([initial.tasks.length, f.calls(), card.title, card.origin, card.ai.engine],
    [1, 0, "Prepare guide", "auto", "rules"]);
  assert.deepEqual(card.subtasks.map(item => [item.text, item.source]), todo ? [["Guide preface", "todo"]] : []);
  assert.equal(card.artifacts.length > 0, files);
  if (dependency) {
    const dependent = (await f.command("task.create", { title: "Publish guide" })).data.data;
    assert.equal((await f.command("task.relate", { id: dependent.id, taskId: card.id, type: "depends_on" })).status, 200);
  }
  if (wait) {
    const owner = wait === "other" ? (await f.command("task.create", { title: "Another draft" })).data.data : card;
    const saved = await f.command("handoff.wait", { boardId: initial.storage.boardId, id: owner.id,
      expectedCreatedAt: owner.createdAt, expectedUpdatedAt: owner.updatedAt, expectedRevision: null,
      wait: { who: "Fixture editor", what: "Private draft feedback", followUpDate: "2030-02-28" } });
    assert.equal(saved.status, 200);
  }
  assert.equal((await f.command("settings.update", { patch: { aiEnabled: true } })).status, 200);
  const before = await f.board();
  assert.deepEqual(before.tasks.find(row => row.id === card.id), card);
  assert.equal(before.handoffWaits.length, wait ? 1 : 0);
  if (wait === "unreadable") fs.writeFileSync(path.join(f.home, "storages", "super-kanban", "handoff-waits.json"), "{");
  const result = await f.scan();
  assert.equal(f.calls(), truncateFirst ? 2 : 1);
  if (truncateFirst) assertCompactUsage(result);
  if (wait === "unreadable") assert.equal(result.handoffWaitUnavailable, true);
  else assert.deepEqual(result.handoffWaits, before.handoffWaits);
  return { f, card, before, result };
}

function assertCompactUsage({ scan, usage }) {
  assert.deepEqual([scan.aiCalls, scan.tokens, usage.budgetUsed, usage.attempts, usage.tokens], [1, 100, 1, 2, 100]);
}

for (const limit of [1, 3]) {
  test("compact retry matches the original subject before keeping one result at limit " + limit, async t => {
    const { card, result } = await firstModelPass(t, { truncateFirst: true, limit });
    assert.equal(result.scan.resultKind, "complete");
    assert.deepEqual(result.tasks.map(row => [row.id, row.title, row.goal.text, row.ai.engine, row.subtasks]),
      [[card.id, "Prepare guide", "Prepare guide for review", "llm", card.subtasks]]);
    assert.equal(result.tasks[0].sessions[0].splitSubject, true);
    assert.equal(result.handoffWaits[0].id, card.id);
  });
}

for (const [reason, titles] of [
  ["no matching subject", ["Check diagrams", "Publish release"]],
  ["two matching subjects", ["Prepare guide", " Prepare   GUIDE. "]],
]) {
  test("compact retry with " + reason + " preserves the protected card without a second charge", async t => {
    const { f, card, result } = await firstModelPass(t, { truncateFirst: true, titles });
    assert.equal(result.scan.resultKind, "partial");
    assert.deepEqual(result.tasks, [card]);
    const details = await f.command("scan.details", { startedAt: result.scan.startedAt });
    assert.equal(details.data.data.failures[0].reason, "split-subject-unmatched");
    assert.equal((await f.scan("incremental")).scan.resultKind, "partial");
    assert.equal(f.calls(), 2);
  });
}

test("compact retry without a bound card still creates at most one task", async t => {
  const f = seed(t, { truncateFirst: true, settings: { maxTasksPerSession: 3 } });
  const result = await f.scan();
  assertCompactUsage(result);
  assert.deepEqual(result.tasks.map(row => [row.title, row.ai.engine]), [["Migration", "llm"]]);
});

test("first AI split preserves a rules card referenced only by an incoming dependency", async t => {
  const { before, card, result } = await firstModelPass(t, { todo: false, wait: null, dependency: true,
    titles: ["Check diagrams", "Publish release"] });
  assert.deepEqual(card.relations || [], []);
  assert.deepEqual(before.tasks.find(row => row.id !== card.id).relations, [{ type: "depends_on", taskId: card.id }]);
  assert.equal(result.scan.resultKind, "partial");
  assert.deepEqual(result.tasks, before.tasks);
});

for (const limit of [1, 2]) {
  test("first AI split matches the rules card before applying the cap of " + limit, async t => {
    const { card, result } = await firstModelPass(t, { limit, files: true });
    assert.equal(result.scan.resultKind, "complete");
    assert.equal(result.tasks.length, limit);
    const guide = result.tasks.find(row => row.id === card.id);
    assert.deepEqual([guide.title, guide.goal.text, guide.ai.engine, guide.sessions[0].splitSubject],
      ["Prepare guide", "Prepare guide for review", "llm", true]);
    assert.deepEqual(guide.subtasks, card.subtasks);
    assert.deepEqual(guide.artifacts, card.artifacts);
    assert.equal(result.handoffWaits[0].id, guide.id);
    if (limit > 1) {
      const diagrams = result.tasks.find(row => row.id !== card.id);
      assert.deepEqual([diagrams.title, diagrams.goal.text, diagrams.subtasks, diagrams.artifacts],
        ["Check diagrams", "Check diagrams for review", [], []]);
    }
  });
}

for (const [protection, options] of [
  ["checklist", { wait: null }],
  ["deliverable", { todo: false, wait: null, files: true }],
  ["private wait", { todo: false }],
  ["unreadable private wait", { todo: false, wait: "unreadable" }],
]) {
  test("first AI split without a matching subject preserves the rules card and its " + protection, async t => {
    const { f, card, result } = await firstModelPass(t, { ...options,
      titles: ["Check diagrams", "Publish release"] });
    assert.equal(result.scan.resultKind, "partial");
    assert.deepEqual(result.tasks, [card]);
    const details = await f.command("scan.details", { startedAt: result.scan.startedAt });
    assert.equal(details.data.data.failures[0].reason, "split-subject-unmatched");
    assert.equal((await f.scan("incremental")).scan.resultKind, "partial");
    assert.equal(f.calls(), 1);
  });
}

test("first AI split rejects two matches for the original rules card before capping", async t => {
  const { card, result } = await firstModelPass(t, { limit: 1, titles: ["Prepare guide", " Prepare   GUIDE. "] });
  assert.equal(result.scan.aiFailures, 1);
  assert.deepEqual(result.tasks, [card]);
});

test("first AI split can refine an unprotected rules title without changing another card's wait", async t => {
  const { card, result } = await firstModelPass(t, { todo: false, wait: "other",
    titles: ["Prepare illustrated guide", "Check diagrams"] });
  assert.equal(result.scan.resultKind, "complete");
  assert.equal(result.tasks.find(row => row.id === card.id).title, "Prepare illustrated guide");
  assert.ok(result.tasks.some(row => row.title === "Check diagrams"));
  assert.equal(result.tasks.find(row => row.id === result.handoffWaits[0].id).title, "Another draft");
});

for (const truncateFirst of [false, true]) {
  test((truncateFirst ? "compact retry" : "first response") +
      " with a single AI subject can refine a rules title with a checklist and private wait", async t => {
    const { card, result } = await firstModelPass(t, { truncateFirst, titles: ["Prepare illustrated guide"] });
    assert.equal(result.scan.resultKind, "complete");
    assert.deepEqual(result.tasks.map(row => [row.id, row.title, row.subtasks]),
      [[card.id, "Prepare illustrated guide", card.subtasks]]);
  });
}

test("the one-card creation limit does not select an unrelated first result on later scans", async t => {
  const f = seed(t, { settings: { maxTasksPerSession: 1 }, answer(n, tasks) {
    return { tasks: n === 1 ? tasks : [
      { ...tasks[1], goal: "Wrong subject" },
      { ...tasks[0], title: "migration.", goal: "Updated plan" },
    ] };
  } });
  const original = (await f.scan()).tasks;
  assert.equal(original.length, 1);
  assert.equal(original[0].title, "Migration");
  allowNewAnalysis(f);
  const update = await f.scan("incremental");
  assert.equal(update.scan.resultKind, "complete");
  assert.deepEqual(update.tasks.map(item => [item.id, item.title, item.goal.text]),
    [[original[0].id, "Migration", "Updated plan"]]);
  assert.equal(f.calls(), 2);
});

for (const mode of ["rules", "scan", "explicit", "matching", "raised limit"]) {
  test("one retained split subject stays isolated across restart: " + mode, async t => {
    const f = seed(t, { settings: { maxTasksPerSession: 1 }, answer(n, tasks) {
      if (n === 1) return { tasks };
      if (mode === "raised limit") return { tasks: tasks.reverse() };
      const part = mode === "matching" ? tasks[0] : tasks[1];
      return { tasks: [{ ...part, goal: "Revised " + part.title }] };
    } });
    const first = await f.scan();
    assert.deepEqual(first.tasks.map(row => row.title), ["Migration"]);
    const { id } = first.tasks[0];
    const events = [
      ["user/message", { content: [{ type: "text", text: "Only work on Verification." }] }],
      ["turn/start", { turn: 2 }],
      ["todo/write", { todos: [{ content: "Adjust diagram contrast", status: "pending" }] }],
      ["deliverables/presented", { files: [{ path: "diagram.svg", description: "Diagram proof" }] }],
      ["turn/end", { turn: 2, reason: { kind: "completed" } }],
    ].map(([type, data], i) => JSON.stringify({ type, seq: 11 + i, time: f.now + 60_000 + i, data }));
    fs.writeFileSync(path.join(f.home, "diagram.svg"), "fixture");
    fs.appendFileSync(f.file(f.ids[0]), zlib.zstdCompressSync(Buffer.from(events.join("\n") + "\n")));
    f.restart();
    const clock = Date.now;
    t.mock.method(Date, "now", () => clock() + 240_000);
    if (mode === "rules" || mode === "raised limit") {
      const patch = mode === "rules" ? { aiEnabled: false } : { maxTasksPerSession: 2 };
      assert.equal((await f.command("settings.update", { patch })).status, 200);
    }
    const before = (await f.board()).tasks;
    if (mode === "explicit") {
      const result = await f.command("task.analyze", { id });
      assert.equal(result.status, 200);
      assert.equal(result.data.data.unchanged, true);
    } else await f.scan("incremental");
    const { tasks } = await f.board();
    assert.equal(f.calls(), mode === "rules" ? 1 : 2);
    assert.equal(tasks.length, mode === "raised limit" ? 2 : 1);
    const original = tasks.find(row => row.id === id);
    assert.equal(original.title, "Migration");
    assert.deepEqual([original.subtasks, original.artifacts], [[], []]);
    if (mode === "matching") assert.equal(original.goal.text, "Revised Migration");
    else if (mode === "raised limit") assert.equal(tasks.find(row => row.id !== id).title, "Verification");
    else assert.deepEqual(tasks, before);
  });
}

test("an explicitly bound card keeps the owner's progress and only the matching subject's next steps", async t => {
  const f = seed(t, { settings: { maxTasksPerSession: 1 }, answer(_n, tasks) {
    return { tasks: [
      { ...tasks[0], nextSteps: ["Wrong action"] },
      { ...tasks[1], nextSteps: ["Check final file"] },
    ] };
  } });
  const created = await f.command("task.create", { title: "Verification", sessionId: f.ids[0], progress: 41 });
  assert.equal(created.status, 200);
  const scan = await f.scan();
  assert.equal(scan.scan.resultKind, "complete");
  assert.equal(f.calls(), 1);
  assert.deepEqual(scan.tasks.map(item => [item.id, item.title, item.progress, item.nextSteps]),
    [[created.data.data.id, "Verification", 41, ["Check final file"]]]);
  assert.deepEqual(scan.tasks[0].subtasks, []);
  await f.command("settings.update", { patch: { aiEnabled: false } });
  const file = f.file(f.ids[0]);
  const snapshot = (seq, todos) => {
    const rows = [{ seq, type: "todo/write", data: { todos } }, { seq: seq + 1, type: "turn/end", data: { reason: { kind: "completed" } } }];
    fs.appendFileSync(file, zlib.zstdCompressSync(Buffer.from(rows.map(row => JSON.stringify({ ...row, time: f.now + row.seq })).join("\n") + "\n")));
  };
  const initial = [{ content: "Read", status: "completed" }, { content: "Verify", status: "pending" }];
  snapshot(11, initial);
  const refreshed = (await f.scan()).tasks[0];
  assert.deepEqual([refreshed.progress, refreshed.subtasks], [41, []]);
  const imported = await f.command("task.importTodos", { id: refreshed.id });
  assert.equal(imported.data.data.progress, 50);
  snapshot(13, initial.map(todo => ({ ...todo, status: "completed" })));
  const synced = (await f.scan()).tasks[0];
  assert.equal(synced.progress, 100);
  assert.deepEqual(synced.subtasks.map(row => row.done), [true, true]);
});

test("ambiguous split review keeps cards and their successful checkpoint; only explicit retry pays again on unchanged input",async t=>{
  const f=seed(t,{answer(n,tasks){
    if(n===2) return {tasks:[{...tasks[0],title:"Unidentified subject",goal:"must not overwrite a different task"}]};
    return {tasks:tasks.map(task=>({...task,goal:n===3?"Recovered "+task.title:task.goal}))};
  }});
  const initial=await f.scan(); allowNewAnalysis(f);
  const meta=()=>JSON.parse(fs.readFileSync(path.join(f.home,"storages","super-kanban","sessions-cache.json"))).sessions[f.ids[0]].meta;
  const checkpoint=meta().aiLastSeq, partial=await f.scan("incremental");
  assert.equal(partial.scan.resultKind,"partial"); assert.equal(partial.scan.aiCalls,1);
  assert.match(partial.scan.message,/扫描未完成 · 1 个会话的结果未应用 · AI 1 次\/100 tokens/);
  assert.doesNotMatch(partial.scan.message,/扫描范围|下次扫描继续/);
  const visible=task=>[task.id,task.title,task.goal.text,task.ai,task.issues,task.tags];
  assert.deepEqual(partial.tasks.map(visible),initial.tasks.map(visible));
  assert.equal(meta().aiLastSeq,checkpoint); assert.notEqual(meta().aiIgnored,true);
  const details=(await f.command("scan.details",{startedAt:partial.scan.startedAt})).data.data;
  assert.equal(details.failures[0].reason,"split-subject-unmatched");
  f.restart();
  assert.equal((await f.scan("incremental")).scan.resultKind,"partial");
  assert.equal(f.calls(),2,"no repeated paid evaluation of identical ambiguous input after restart");
  assert.equal((await f.command("scan.retry",{startedAt:partial.scan.startedAt})).status,200);
  let done;
  for(let i=0;i<1000;i++) { done=await f.board(); if(done.scan.state!=="running")break; await next(); }
  assert.equal(done.scan.resultKind,"complete"); assert.equal(f.calls(),3);
  assert.ok(done.tasks.every(c=>c.goal.text==="Recovered "+c.title));
  assert.equal(meta().aiLastSeq,11);
});

function pairedWorkspaces(home, [open, paused]) {
  return {
    open: { path: path.join(home, "open"), title: "Selected workspace", sessionIds: [open] },
    paused: { path: path.join(home, "paused"), title: "Excluded workspace", sessionIds: [paused] },
  };
}

for (const scoped of [false, true]) test((scoped ? "workspace" : "global") +
    " scan refuses an unreadable workspace registry and recovers without touching excluded sessions", async t => {
  const f = seed(t, { count: 2, workspaces: pairedWorkspaces, settings: { excludeWorkspaces: ["paused"] } });
  const scopedRequest = { workspaceId: "open" };
  const first = await f.scan("full", scopedRequest);
  assert.deepEqual([...new Set(first.tasks.map(task => task.primarySessionId))], [f.ids[0]]);
  const goodRegistry = fs.readFileSync(f.registry);
  fs.writeFileSync(f.registry, "{truncated");
  const bad = await f.scan("full", scoped ? scopedRequest : {});
  assert.deepEqual([bad.scan.resultKind, bad.scan.aiCalls, f.calls()], ["failed", 0, 1]);
  assert.deepEqual(bad.tasks.map(task => task.id), first.tasks.map(task => task.id));
  assert.equal(bad.workspaces.find(ws => ws.id === "paused")?.included, false);
  fs.writeFileSync(f.registry, goodRegistry);
  const after = await f.scan("full", scoped ? scopedRequest : {});
  assert.equal(after.scan.resultKind, "complete");
  assert.deepEqual(after.tasks.map(task => task.id), first.tasks.map(task => task.id));
  assert.equal(f.calls(), 1, "the previous successful verdict is intact");
});

function replaceIncarnation(f, { rewind = false } = {}) {
  const file = f.file(f.ids[0]);
  const events = zlib.zstdDecompressSync(fs.readFileSync(file)).toString().trim().split("\n").map(s => JSON.parse(s));
  if (rewind) events.pop();
  else events[0].data.createdAt += 6000;
  events[2].data.content[0].text = "Prepare the rollout checklist for the new project.";
  fs.writeFileSync(file, zlib.zstdCompressSync(Buffer.from(events.map(e => JSON.stringify(e)).join("\n") + "\n")));
}

test("an ignore verdict from an older incarnation cannot hide a new native task reusing its ID", async t => {
  const f = seed(t, { answer: (n, tasks) => n === 1 ? { ignore: true, tasks: [] } : { tasks: [tasks[0]] } });
  const first = await f.scan();
  assert.deepEqual([first.tasks.length, f.calls()], [0, 1]);
  // A recreated native log has a new creation time but the same user/event counts.
  replaceIncarnation(f);
  const fresh = await f.scan("incremental");
  assert.deepEqual([fresh.tasks.length, fresh.scan.aiCalls, f.calls()], [1, 1, 2]);
  assert.equal(fresh.tasks[0].ai.engine, "llm");
  await f.scan("incremental");
  assert.equal(f.calls(), 2, "the new incarnation is checkpointed once");
});

test("an absent registry is valid on first use, but not after registered scopes have disappeared", async t => {
  const f = seed(t);
  assert.equal((await f.scan()).scan.resultKind, "complete");
  fs.writeFileSync(f.registry, JSON.stringify({ tables: { workspaces: {
    open: { title: "Registered workspace", path: f.home, sessionIds: f.ids },
  } } }));
  assert.equal((await f.scan("full", { workspaceId: "open" })).scan.resultKind, "complete");
  const before = await f.board();
  fs.unlinkSync(f.registry);
  f.restart();
  const missing = await f.scan();
  assert.equal(missing.scan.resultKind, "failed");
  assert.equal(missing.scan.discoveryIncomplete, true);
  assert.deepEqual(missing.tasks.map(task => task.id), before.tasks.map(task => task.id));
  assert.equal(missing.settings.lastScanAt, before.settings.lastScanAt);
  assert.equal(f.calls(), 1);
});

test("no registry and an unresolvable exclusion on first use does not analyze unassigned sessions", async t => {
  const f = seed(t, { settings: { excludeWorkspaces: ["registered-elsewhere"] } });
  const board = await f.scan();
  assert.deepEqual([board.scan.resultKind, f.calls(), board.tasks.length], ["failed", 0, 0]);
});

for (const choice of ["ignore", "delete"]) test("an owner's explicit " + choice +
    " survives a replacement log even when its automatic checkpoint is reset", async t => {
  const f = seed(t, { answer: (n, tasks) => choice === "ignore" && n === 1 ?
    { ignore: true, tasks: [] } : { tasks: [tasks[0]] } });
  const board = await f.scan();
  const saved = choice === "ignore" ? await f.command("session.ignore", { sessionId: f.ids[0] }) :
    await f.command("task.delete", { id: board.tasks[0].id });
  assert.equal(saved.status, 200);
  f.restart();
  replaceIncarnation(f);
  const after = await f.scan();
  assert.deepEqual([after.scan.resultKind, after.tasks.length, f.calls()], ["complete", 0, 1]);
  if (choice === "ignore") {
    assert.equal((await f.command("session.unignore", { sessionId: f.ids[0] })).status, 200);
    assert.equal((await f.scan("incremental")).tasks.length, 1);
    assert.equal(f.calls(), 2);
  }
});

test("rewinding the same log below a verdict's event cursor invalidates its ignore checkpoint", async t => {
  const f = seed(t, { answer: (n, tasks) => n === 1 ? { ignore: true, tasks: [] } : { tasks: [tasks[0]] } });
  await f.scan();
  replaceIncarnation(f, { rewind: true });
  // A still-open turn must settle before automatic AI can run: last event
  // now predates the previous verdict, but the replacement is not live.
  const after = await f.scan("incremental");
  assert.deepEqual([after.tasks.length, f.calls()], [1, 2]);
  assert.equal((await f.scan("incremental")).scan.aiCalls, 0);
});

test("reassessing a replaced native source preserves the bound card's owner-locked fields", async t => {
  const f = seed(t, { answer: (n, tasks) => ({ tasks: [{ ...tasks[0], title: "AI title " + n,
    goal: "AI goal " + n, status: n === 1 ? "in_progress" : "done" }] }) });
  const [first] = (await f.scan()).tasks;
  const fields = { title: "Owner title", goal: "Owner acceptance target", status: "blocked" };
  assert.equal((await f.command("task.update", { id: first.id, expectedUpdatedAt: first.updatedAt,
    patch: fields, lockFields: Object.keys(fields) })).status, 200);
  replaceIncarnation(f);
  const after = await f.scan("incremental");
  assert.deepEqual([after.tasks.length, after.scan.aiCalls, f.calls()], [1, 1, 2]);
  const [card] = after.tasks;
  assert.deepEqual([card.id, card.title, card.goal.text, card.status], [first.id, fields.title, fields.goal, fields.status]);
});
