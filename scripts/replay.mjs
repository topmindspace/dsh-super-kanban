#!/usr/bin/env node
// Offline, synthetic release check. No log path, tool discovery or model credentials.
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { mock } from "node:test";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import { assembleClient } from "./build-client.mjs";
import { createKanbanService } from "../server/service.mjs";
import { createSessionSource, SESSION_FILE_NAME } from "../server/sessions.mjs";
import { readTaskProjection } from "../server/session-task-read.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture } from "../tests/helpers/card-write-fixture.mjs";
import { tracks } from "../tests/helpers/replay-days.mjs";

const dayMs = 86_400_000, days = tracks[0].days.length;
const tools = ["pi", "Claude", "Grok Build", "OpenCode"];
const goals = ["Inspect the north entrance", "Inspect the south entrance"];
const title = "Check the route";
const rate = (hits, count) => count ? Number((hits / count).toFixed(4)) : null;

export function scoreVerdicts(rows) {
  const classes = {};
  for (const key of ["done", "blocked", "waiting_user", "in_progress"]) {
    const wanted = rows.filter(row => row.expected === key);
    const predicted = rows.filter(row => row.actual === key);
    const tp = wanted.filter(row => row.actual === key).length;
    classes[key] = { tp, fp: predicted.length - tp, fn: wanted.length - tp,
      precision: rate(tp, predicted.length), recall: rate(tp, wanted.length) };
  }
  const errors = rows.filter(row => row.actual !== row.expected);
  return { samples: rows.length, accuracy: rate(rows.length - errors.length, rows.length), classes, errors };
}

// Run the worker's real projection in the same process so the parser, rules
// and service all see one calendar. Keep the worker's copy boundary.
function scanLane(home, { parsedCacheLimit }) {
  const source = createSessionSource({ dshHome: home, parsedCacheLimit });
  return { stop: source.close, async read(job, signal) {
    signal.throwIfAborted();
    if (job.kind === "discover") return structuredClone(source.discover({ trackParents: true }));
    if (job.kind === "parentClaims") return source.parentClaimsCurrent(job.lineage, job.phase);
    return structuredClone(readTaskProjection(source, job));
  } };
}

function writeSession(home, workspace, id, parentSession) {
  const dir = path.join(home, "sessions", workspace, id), file = path.join(dir, SESSION_FILE_NAME);
  fs.mkdirSync(dir, { recursive: true });
  let seq = 0;
  const add = (type, data) => {
    const time = Date.now() - 10000 + ++seq;
    fs.appendFileSync(file, JSON.stringify({ type, seq, time, data }) + "\n");
    fs.utimesSync(file, time / 1000, time / 1000);
  };
  const message = text => ({ content: [{ type: "text", text }] });
  add("session", { id, parentSession, createdAt: Date.now() - 10000, cwd: path.join(home, workspace) });
  add("session/title", { title: "Exhibition launch" });
  return {
    ask: text => add("user/message", message(text)),
    start() { add("turn/start", {}); },
    finish({ reply, pending, outcome = "completed" }) {
      const todos = [{ content: "Prepare draft", status: "completed" }];
      if (pending) todos.push({ content: pending, status: "pending" });
      add("todo/write", { todos });
      add("assistant/message", { message: message(reply) });
      add("turn/end", { reason: { kind: outcome, ...(outcome === "error" && { error: reply }) } });
    },
  };
}

function prepareSessions(home, projects) {
  const workspaces = {}, cache = path.join(home, "storages", "session_projcache", "sessions");
  fs.mkdirSync(cache, { recursive: true });
  const sessions = tracks.map(({ name, goal }, i) => {
    const id = name + "-launch", childId = name + "-review", cwd = path.join(home, name);
    workspaces[name] = { path: cwd, title: name, sessionIds: [id] };
    fs.writeFileSync(path.join(cache, id + ".json"), JSON.stringify({ record: {
      identity: { cwd }, rows: { subagentCatalog: { val: { head: { values: [{ childId }] } } } },
    } }));
    const parent = writeSession(home, name, id);
    parent.ask(goal);
    const child = writeSession(home, name, childId, id);
    return { id, childId, parent, child, projectId: projects[i].id };
  });
  fs.writeFileSync(path.join(home, "storages", "workspace.json"),
    JSON.stringify({ global: { workspaceIds: Object.keys(workspaces) }, tables: { workspaces } }));
  return sessions;
}

function createBoard(provider, projects) {
  const forbidden = () => { throw new Error("unexpected-external-source"); };
  return cardFixture({ createStore, createEmptyState, createKanbanService: ({ ctx }) =>
    createKanbanService({ syncHome: process.env.DSH_HOME, localPreview: forbidden, transcriptRead: forbidden,
      makeScanReadLane: scanLane, ctx: { ...ctx, get(key) {
        if (key === "llm") return provider;
        if (key === "agentDefaultModel") return { currentSelection: () => ({ provider: "fixture", model: "offline" }) };
      } } }) }, 0, state => { state.projects = projects; state.settings.aiEnabled = true; });
}

async function scan(board, run, mode) {
  await run("scan.start", { mode });
  const deadline = performance.now() + 20000;
  while (performance.now() < deadline) {
    const { data } = await board.board();
    if (data.scan?.state !== "running") {
      if (data.scan?.resultKind !== "complete") throw new Error("incomplete-scan");
      return board.disk().tasks;
    }
    await yieldTurn();
  }
  throw new Error("scan-timeout");
}

function startClient() {
  return vm.runInNewContext(assembleClient({ web: true }) + `
    ;({ parsePasted, historyInsight, turnDestinations, suggestedTurnDestination, turnTargetReceipt, turnChanges, matchingLogTask })`,
    { React: { Component: class {} }, URL, document: { documentElement: { lang: "zh" } } });
}

// Include the real portable handoff, then change tools and conversation title.
// A wrong or tied suggestion is scored BEFORE a simulated human chooses a card.
async function transfer(client, board, run, day, target, metrics, check) {
  const tasks = board.disk().tasks;
  const original = tasks.find(task => task.id === target);
  const { projectId, progress, status } = original;
  const { prompt } = await run("task.continuePrompt", { id: target, purpose: "portable" });
  const agent = tools[day % tools.length], other = tools[(day + 1) % tools.length];
  const summary = "Checked route marker number " + (day + 1);
  const history = "User: " + prompt + "\n" + agent + ": Summary: Reviewing the plan.\nUser: ";
  function draft(request, reply) {
    const input = client.parsePasted(history + request + "\n" + other + ": " + reply);
    const insight = input && client.historyInsight(input.pairs, "Renamed chat");
    if (!insight) throw new Error("unreadable-transfer");
    return { ...insight, insight, status, progress: progress ?? "", files: [], steps: "", retire: [] };
  }
  function recommend(item) {
    const choices = client.turnDestinations(tasks, item, projectId);
    check(choices.every(({ task }) => task.projectId === projectId), "outside-project");
    return client.suggestedTurnDestination(choices)?.id;
  }
  const item = draft("Continue", "Summary: " + summary);
  const suggested = recommend(item);
  metrics.returns++;
  if (!suggested) metrics.missed++;
  else if (suggested !== target) metrics.wrong++;
  check(suggested === target, suggested ? "wrong-suggestion" : "missed-suggestion");

  // Fresh topic, conflicting reply, or two handoff goals. None can identify
  // one existing card with enough confidence for a unique suggestion.
  const controls = [
    ["new-topic", "New task: Prepare the menu", "Summary: Collected menus."],
    ["contradiction", "Continue", "Goal: " + goals.find(goal => goal !== original.goal.text) + "\nSummary: Checked."],
    ["multiple-goals", "Task: " + title + "\nGoal: " + goals.join("\nGoal: "), "Summary: Checked."],
  ];
  for (const [reason, request, reply] of controls) {
    metrics.controls++;
    if (recommend(draft(request, reply))) {
      metrics.falseSuggestions++;
      check(false, reason);
    }
  }

  const preview = () => run("transcript.preview", { manual: true, detached: true });
  const appendTo = client.turnTargetReceipt(original);
  const delta = client.turnChanges(item, original);
  const fields = { summary: item.summary, status, progress: delta.progress, steps: delta.steps, files: [] };
  const saved = await run("transcript.apply", { ...await preview(), appendTo, fields });
  const stale = await board.command("transcript.apply", { ...await preview(), appendTo, fields });
  metrics.staleRejected += Number(stale.status === 409);
  check(stale.status === 409, "stale-write");
  const after = board.disk().tasks, current = after.find(task => task.id === target);
  const correct = saved.id === target && current?.notes.split("\n\n").includes(summary) &&
    after.filter(task => task.notes?.includes(summary)).length === 1;
  metrics.wrongWrites += Number(!correct);
  check(correct, "wrong-write");
  const repeat = client.matchingLogTask(after, projectId, item);
  const detected = repeat?.id === target && !client.turnChanges(item, current).changed;
  metrics.repeatsDetected += Number(detected);
  check(detected, "repeat-not-detected");
}

export async function replay() {
  if (!tracks.every(track => track.days.length === days)) throw new Error("unequal-tracks");
  const client = startClient();
  const projects = tracks.map(({ name }) => ({ id: "p_" + randomUUID(), name: "Exhibition", workspaceId: name }));
  const metrics = { returns: 0, wrong: 0, missed: 0, controls: 0, falseSuggestions: 0,
    wrongWrites: 0, staleRejected: 0, repeatsDetected: 0 };
  const rows = [], failures = [], extras = new Set(), bound = new Map();
  let response, modelCalls = 0, rescans = 0, reports = 0, retries = 0;
  const provider = { listProviders: () => [{ id: "fixture" }], async *stream() {
    modelCalls++;
    yield { type: "text-delta", index: 0, text: JSON.stringify(response) };
    yield { type: "finish", reason: { kind: "stop" } };
  } };
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 26, 12) });
  let board;
  try {
    board = createBoard(provider, projects);
    const run = async (op, payload) => {
      const result = await board.command(op, payload);
      if (result.status !== 200) throw new Error(op + "-" + result.status);
      return result.data.data;
    };
    const sessions = prepareSessions(board.home, projects);
    const cards = [];
    for (const project of projects) for (const goal of goals) {
      const payload = { requestId: randomUUID(), title, goal, projectId: project.id, status: "in_progress" };
      const { id } = await run("task.create", payload);
      cards.push({ id, payload });
    }
    for (let day = 0; day < days; day++) {
      const check = (ok, issue, track) => { if (!ok) failures.push({ day: day + 1, issue, track }); };
      const phase = day % 7;
      // A deliberately overconfident answer, compact/no status, ignore,
      // then a day without AI. No label or real metadata enters this stub.
      response = phase === 5 ? { ignore: true, tasks: [] } : { tasks: [{ title: "Exhibition launch",
        ...(phase !== 4 && { status: "done", progress: 100, reason: "Ready to ship" }) }] };
      if (phase === 6 || phase === 0 && day) await run("settings.update", { patch: { aiEnabled: phase === 0 } });
      sessions.forEach(({ parent, child }, i) => {
        const event = tracks[i].days[day];
        parent.ask(event.request || "Check the next revision and report what remains.");
        parent.start();
        parent.finish(event);
        if (phase === 0) { child.ask("Review the draft independently."); child.start(); }
        if (phase === 2 + i) child.finish({ reply: "Review " + i + " week " + Math.floor(day / 7),
          outcome: i === 1 ? "error" : "completed" });
      });
      const beforeCalls = modelCalls;
      const tasks = await scan(board, run, "incremental");
      check(modelCalls - beforeCalls === (phase === 6 ? 0 : sessions.length), "unexpected-provider-calls");
      sessions.forEach(({ id, childId, projectId }, i) => {
        const { expected } = tracks[i].days[day], track = tracks[i].name;
        const task = tasks.find(item => item.primarySessionId === id);
        const actual = task?.status === "in_progress" && task.attention === "waiting_user" ?
          "waiting_user" : task?.status || "missing";
        rows.push({ day: day + 1, track, expected, actual });
        if (task) check(actual === "done" ? task.progress === 100 && task.completionBasis === "session_todos" :
          task.progress !== 100 && !task.completionBasis, "inconsistent-completion", track);
        if (task && !bound.has(id)) bound.set(id, task.id);
        check(task && task.id === bound.get(id) && task.projectId === projectId, "lost-binding", track);
        check(!task?.evidence.some(row => row.sessionId !== id && row.sessionId !== childId), "foreign-evidence", track);
        if (phase === 2 + i) {
          reports++;
          check(task?.evidence.some(row => row.sessionId === childId &&
            row.quote === "Review " + i + " week " + Math.floor(day / 7)), "missing-child", track);
        }
      });
      await transfer(client, board, run, day, cards[day % cards.length].id, metrics, check);
      if (phase === 6) {
        const before = board.disk().tasks;
        board.restart();
        await scan(board, run, "full");
        rescans++;
        for (const { id, payload } of cards) {
          retries++;
          check((await run("task.create", payload)).id === id, "retry-created-card");
        }
        check(JSON.stringify(board.disk().tasks) === JSON.stringify(before), "rescan-changed-cards");
      }
      const known = new Set([...bound.values(), ...cards.map(card => card.id)]);
      for (const task of board.disk().tasks) if (!known.has(task.id)) extras.add(task.id);
      mock.timers.tick(dayMs);
    }
    const assessment = scoreVerdicts(rows);
    return { days, projects: projects.length, agents: ["DSH", ...tools], simulatedModelCalls: modelCalls, reports, rescans, retries,
      assessment, handoff: metrics, extraCards: extras.size, failures,
      ok: modelCalls > 0 && !assessment.errors.length && !extras.size && !failures.length };
  } finally {
    try { board?.dispose(); } finally { mock.timers.reset(); }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2) throw new Error("Usage: node scripts/replay.mjs");
  const report = await replay();
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}
