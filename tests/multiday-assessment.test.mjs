import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const DAY = 86_400_000;
const title = "Prepare launch notes";
const projects = { red: "p_" + randomUUID(), blue: "p_" + randomUUID() };
const text = value => ({ content: [{ type: "text", text: value }] });

// Actual DSH readers, command dispatcher, scan, cache and persisted board. Only
// the provider and board clock are simulated. Both teams use the same title.
function replay(t, { ai = true } = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() - 5 * DAY });
  const requests = [];
  let response = { tasks: [{ title, status: "in_progress", reason: "Reviewing the outline" }] };
  const llm = { listProviders: () => [{ id: "fixture" }], async *stream({ messages }) {
    requests.push(messages);
    yield { type: "text-delta", index: 0, text: JSON.stringify(response) };
    yield { type: "finish", reason: { kind: "stop" } };
  } };
  const f = cardFixture({ createStore, createEmptyState, createKanbanService: ({ ctx }) =>
    createKanbanService({ ctx: { ...ctx, get(key) {
      if (key === "llm") return llm;
      if (key === "agentDefaultModel") return { currentSelection: () => ({ provider: "fixture", model: "local" }) };
    } } }) }, 0, state => {
    state.settings.aiEnabled = ai;
    state.projects = Object.entries(projects).map(([name, id]) => ({ id, name, workspaceId: name }));
  });
  t.after(f.dispose);
  const workspaces = {}, sessions = {};
  for (const team of ["red", "blue"]) {
    const id = team + "-notes", cwd = path.join(f.home, team);
    workspaces[team] = { path: cwd, title: team, sessionIds: [id] };
    const dir = path.join(f.home, "sessions", team, id);
    fs.mkdirSync(dir, { recursive: true });
    let seq = 0;
    const add = (type, data) => fs.appendFileSync(path.join(dir, "session.v4.jsonl"),
      JSON.stringify({ type, data, seq: ++seq, time: Date.now() - 1000 + seq }) + "\n");
    add("session", { id, cwd, createdAt: Date.now() - 1000 });
    add("session/title", { title });
    sessions[team] = {
      card: board => board.tasks.find(row => row.primarySessionId === id),
      delegate() {
        const childId = team + "-review", cache = path.join(f.home, "storages", "session_projcache", "sessions");
        fs.mkdirSync(cache, { recursive: true });
        fs.writeFileSync(path.join(cache, id + ".json"), JSON.stringify({ record: {
          identity: { cwd }, rows: { subagentCatalog: { val: { head: { values: [{ childId }] } } } },
        } }));
        const childDir = path.join(f.home, "sessions", team, childId);
        fs.mkdirSync(childDir);
        let seq = 0;
        const event = (type, data) => fs.appendFileSync(path.join(childDir, "session.v4.jsonl"),
          JSON.stringify({ type, data, seq: ++seq, time: Date.now() - 500 + seq }) + "\n");
        event("session", { id: childId, cwd, createdAt: Date.now() - 500, parentSession: id });
        event("user/message", text("Review a draft for " + team));
        event("turn/start", {});
        return (reply, kind) => {
          event("assistant/message", { message: text(reply) });
          event("turn/end", { reason: { kind } });
        };
      },
      ask: request => add("user/message", text(request)),
      goal(operation, objective, phase, revision) {
        add("goal/change", { version: 1, kind: "goal/change", operation,
          goal: { id: "poster", objective, phase, revision } });
      },
      turn(request, reply, checks, error) {
        this.ask(request);
        add("turn/start", {});
        if (checks) add("todo/write", { todos: checks.map(([content, done]) =>
          ({ content, status: done ? "completed" : "pending" })) });
        if (reply) add("assistant/message", { message: text(reply) });
        add("turn/end", { reason: error ? { kind: "error", error } : { kind: "completed" } });
      },
    };
  }
  fs.writeFileSync(path.join(f.home, "storages", "workspace.json"), JSON.stringify({
    global: { workspaceIds: Object.keys(workspaces) }, tables: { workspaces },
  }));
  const command = async (op, payload) => {
    const result = await f.command(op, payload);
    assert.equal(result.status, 200, result.data.message);
    return result.data.data;
  };
  async function scan(mode = "incremental") {
    await command("scan.start", { mode });
    for (let i = 0; i < 2000; i++) {
      const board = (await f.board()).data;
      if (board.scan.state !== "running") {
        assert.equal(board.scan.resultKind, "complete", board.scan.message);
        return board;
      }
      await delay(5);
    }
    assert.fail("scan did not settle");
  }
  return { ...sessions, scan, command, restart: f.restart, requests,
    nextDay() { t.mock.timers.tick(DAY); },
    model(result) { response = result; } };
}

test("a new failed turn overrides a cached model verdict, then a successful retry clears the blocker offline", async t => {
  const f = replay(t);
  for (const team of [f.red, f.blue]) {
    team.ask("Prepare a launch plan for the release.");
    team.turn("Include the support notes.", "Draft ready.", [["Draft", true], ["Review", false]]);
  }
  const start = await f.scan();
  assert.equal(start.tasks.length, 2);
  assert.equal(f.requests.length, 2);
  const red = f.red.card(start), blue = f.blue.card(start);
  assert.equal(red.title, blue.title);
  assert.equal(red.projectId, projects.red);
  assert.equal(blue.projectId, projects.blue);
  await f.command("task.issue", { id: red.id, text: "Check with the editor" });
  await f.command("settings.update", { patch: { aiEnabled: false } });
  f.nextDay();
  f.red.turn("Review the release notes.", "", undefined, "Reference file missing");
  const failed = f.red.card(await f.scan());
  assert.equal(failed.status, "blocked");
  assert.equal(failed.progress, null);
  assert.ok(failed.issues.some(row => row.text.includes("Reference file missing")));
  assert.ok(failed.nextSteps.some(step => step.includes("Reference file missing")));
  assert.doesNotMatch(failed.ai.reason, /Reviewing the outline/);

  f.nextDay();
  f.restart();
  f.red.turn("Restored the source. Retry the review.", "All tests passed.", [["Review", true]]);
  const after = await f.scan();
  const retried = f.red.card(after);
  assert.equal(retried.id, red.id);
  assert.equal(retried.status, "done");
  assert.equal(retried.completionBasis, "session_todos");
  assert.equal(retried.progress, 100);
  assert.deepEqual(retried.issues.map(item => item.text), ["Check with the editor"]);
  assert.deepEqual(retried.nextSteps, []);
  assert.doesNotMatch(JSON.stringify(retried.keyFacts), /Reference file missing/);
  const draft = await f.command("task.continuePrompt", { id: red.id, target: "newSession" });
  assert.doesNotMatch(draft.prompt, /Reference file missing/);
  assert.deepEqual(f.blue.card(after), blue);
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.red.card(await f.scan("full")), retried);
});

test("a prior failed attempt stays in evidence without resurfacing on a new assignment", async t => {
  const f = replay(t, { ai: false });
  f.red.turn("Prepare a launch plan.", "", undefined, "Reference file missing");
  const failed = f.red.card(await f.scan());
  assert.equal(failed.status, "blocked");
  assert.equal(failed.issues.length, 1);
  f.nextDay();
  f.red.turn("Restored the source. Retry the review.", "Review finished.", [["Review", true]]);
  assert.equal(f.red.card(await f.scan()).status, "done");
  f.nextDay();
  f.restart();
  f.red.turn("Add a French summary.", "Preparing the translation.", [["Translate", false]]);
  const current = f.red.card(await f.scan());
  assert.equal(current.status, "in_progress");
  assert.equal(current.completionBasis, null);
  assert.equal(current.progress, 0);
  assert.deepEqual(current.issues, []);
  assert.doesNotMatch(JSON.stringify(current.keyFacts), /Reference file missing/);
  assert.ok(current.evidence.some(row => row.kind === "error"));
  const draft = await f.command("task.continuePrompt", { id: current.id, target: "newSession" });
  assert.match(draft.prompt, /French/);
  assert.doesNotMatch(draft.prompt, /Reference file missing/);
  assert.deepEqual(f.red.card(await f.scan("full")), current);
});

test("a failed appointment, reschedule, decision and retry stay separate from the other team's trip", async t => {
  const f = replay(t);
  f.model({ tasks: [{ title, status: "done", progress: 100, reason: "Ready to go" }] });
  const checked = [["整理申请材料", true]];
  f.red.ask("帮我预约周二上午的场地。");
  f.red.turn("提交申请并告诉我结果。", "预约失败，该时段已被占用。", checked);
  f.blue.ask("Arrange travel for the event.");
  f.blue.turn("Finish booking the hotel.", "The travel plan is ready but I haven't booked the hotel.", [["Plan", true]]);
  const first = await f.scan();
  const red = f.red.card(first), blue = f.blue.card(first);
  assert.equal(red.status, "blocked");
  assert.equal(blue.status, "in_progress");
  for (const task of [red, blue]) {
    assert.equal(task.progress, null);
    assert.equal(task.completionBasis, null);
  }
  f.nextDay();
  f.red.turn("把周二上午改成周四下午。", "需要您选一个时间才能预约。", checked);
  const second = f.red.card(await f.scan());
  assert.equal(second.id, red.id);
  assert.match(second.goal.text, /周四下午/);
  assert.equal(second.attention, "waiting_user");
  assert.equal(second.progress, null);
  assert.doesNotMatch(JSON.stringify([second.nextSteps, second.keyFacts, second.issues]), /周二|预约失败/);
  const draft = await f.command("task.continuePrompt", { id: second.id, purpose: "portable" });
  assert.match(draft.prompt, /周四下午/);
  assert.match(draft.prompt, /有待答复/);
  assert.doesNotMatch(draft.prompt, /周二|预约失败/);
  f.nextDay();
  f.restart();
  f.red.turn("我选三点，重新提交吧。", "预约申请已经提交，仍在等场地方回复。", checked);
  const pending = f.red.card(await f.scan());
  assert.equal(pending.status, "in_progress");
  assert.notEqual(pending.attention, "waiting_user");
  assert.equal(pending.progress, null);
  f.nextDay();
  f.red.turn("再查一下场地回执。", "周四下午三点预约成功。", checked);
  const last = await f.scan();
  const finished = f.red.card(last);
  assert.equal(finished.id, red.id);
  assert.equal(finished.status, "done");
  assert.equal(finished.completionBasis, "session_todos");
  assert.ok(!finished.acceptedAt);
  assert.deepEqual(f.blue.card(last), blue);
  assert.deepEqual(f.red.card(await f.scan("full")), finished);
});

for (const status of ["done", "in_progress", "blocked"]) test(status +
  " model proposal cannot bring back an abandoned target, progress claims or instructions", async t => {
  const f = replay(t);
  f.model({ tasks: [{ title: "Publish the English version", goal: "Publish the English version",
    status: "done", progress: 100, reason: "English version complete", nextSteps: ["Publish in English"],
    keyFacts: [{ text: "Publish in English", kind: "decision", seq: 4 },
      { text: "English version complete", kind: "status", seq: 7 }] }] });
  f.red.ask("Prepare launch materials.");
  f.red.turn("Publish the English version.", "English version complete", [["English version", true]]);
  const original = f.red.card(await f.scan());
  assert.equal(original.status, "done");
  f.nextDay();
  f.model({ tasks: [{ title: "Publish the English version", goal: "Publish the English version", status,
    reason: "English version awaiting approval", issues: [{ text: "English approval pending", seq: 4 }],
    keyFacts: [{ text: "English approval pending", kind: "status", seq: 12 }],
    nextSteps: ["Publish in English"], subtasks: [{ text: "Approve in English", done: false }] }] });
  f.red.turn("New goal: Write a French summary", "Draft prepared.", [["Draft", true], ["Review translation", false]]);
  const check = card => {
    assert.equal(card.id, original.id);
    assert.equal(card.status, "in_progress");
    assert.equal(card.completionBasis, null);
    assert.equal(card.progress, 50);
    assert.match(card.goal.text, /French/);
    assert.deepEqual(card.nextSteps, ["Review translation"]);
    assert.doesNotMatch(JSON.stringify([card.title, card.ai.reason, card.keyFacts, card.issues, card.subtasks]), /English/);
  };
  const current = f.red.card(await f.scan());
  check(current);
  f.restart();
  assert.deepEqual(f.red.card(await f.scan("full")), current);
  assert.equal(f.requests.length, 2);
  check((await f.command("task.analyze", { id: current.id })).task);
  assert.equal(f.requests.length, 3);
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /English/);
  const draft = await f.command("task.continuePrompt", { id: current.id, target: "newSession" });
  assert.match(draft.prompt, /French/);
  assert.doesNotMatch(draft.prompt, /English/);
});

for (const phase of ["active", "paused", "blocked"]) test("an owner replacement retires an older " + phase +
  " goal but not a later native edit", async t => {
  const f = replay(t, { ai: phase === "blocked" });
  f.red.ask("制作竖版海报");
  f.red.goal("create", "制作竖版海报", "active", 1);
  if (phase !== "active") f.red.goal(phase === "paused" ? "pause" : "block", "制作竖版海报", phase, 2);
  f.red.turn("竖版报错了。", "正在排查。");
  const first = f.red.card(await f.scan());
  assert.equal(first.goal.text, "制作竖版海报");
  assert.equal(first.status, { active: "in_progress", paused: "backlog", blocked: "blocked" }[phase]);
  assert.ok(first.issues.some(issue => issue.text.includes("竖版")));
  await f.command("task.issue", { id: first.id, text: "手动保留印刷要求" });
  f.nextDay();
  f.red.turn("新目标：制作横版海报", "横版初稿已输出。");
  const check = current => {
    assert.equal(current.goal.text, "制作横版海报");
    assert.equal(current.goal.source, "task");
    assert.equal(current.status, "in_progress");
    assert.deepEqual(current.issues.map(issue => issue.text), ["手动保留印刷要求"]);
    assert.doesNotMatch(JSON.stringify(current.keyFacts), /竖版/);
  };
  check(f.red.card(await f.scan()));
  f.restart();
  check(f.red.card(await f.scan("full")));
  check((await f.command("task.analyze", { id: first.id })).task);
  const draft = await f.command("task.continuePrompt", { id: first.id, target: "newSession" });
  assert.match(draft.prompt, /制作横版海报/);
  assert.doesNotMatch(draft.prompt, /竖版/);
  f.nextDay();
  f.red.goal("edit", "制作方形海报", "active", 3);
  f.red.goal("block", "制作方形海报", "blocked", 4);
  const latest = f.red.card(await f.scan());
  assert.equal(latest.status, "blocked");
  assert.equal(latest.goal.source, "session");
  assert.equal(latest.goal.text, "制作方形海报");
  assert.doesNotMatch(JSON.stringify(latest.keyFacts), /横版|竖版/);
});

test("a revised scope keeps supported model suggestions and new feedback alongside the new plan", async t => {
  const f = replay(t);
  f.red.turn("制作竖版海报", "竖版设计中。");
  f.red.turn("竖版报错了。", "正在排查竖版报错。");
  await f.scan();
  f.nextDay();
  f.red.ask("新目标：制作横版海报");
  f.red.turn("横版配色不对", "需要确认横版配色。请核对横版尺寸。", [["横版初稿", true], ["横版配色", false]]);
  f.model({ tasks: [{ title: "竖版设计", status: "in_progress", reason: "竖版设计中。",
    issues: [{ text: "竖版报错了。" }, { text: "需要确认横版配色" }],
    subtasks: [{ text: "重做竖版" }, { text: "核对横版尺寸" }], nextSteps: ["重做竖版", "核对横版尺寸"] }] });
  const current = f.red.card(await f.scan());
  assert.equal(current.goal.text, "制作横版海报");
  assert.equal(current.progress, 50);
  assert.ok(current.issues.some(issue => issue.text.includes("横版配色不对")));
  assert.ok(current.issues.some(issue => issue.text.includes("需要确认横版配色")));
  assert.ok(current.subtasks.some(item => item.text === "核对横版尺寸"));
  assert.ok(current.nextSteps.includes("核对横版尺寸"));
  assert.doesNotMatch(JSON.stringify([current.ai.reason, current.issues, current.subtasks, current.nextSteps, current.keyFacts]), /竖版/);
});

test("a follow-up or hypothetical does not revoke a blocked native goal, an explicit replacement does", async t => {
  const f = replay(t, { ai: false });
  f.red.ask("准备宣传材料。");
  f.red.goal("create", "制作竖版海报", "active", 1);
  f.red.goal("block", "制作竖版海报", "blocked", 2);
  f.red.turn("核对预算。", "仍需权限。");
  const first = f.red.card(await f.scan());
  assert.equal(first.status, "blocked");
  f.nextDay();
  f.red.turn("如果放弃竖版，改为横版会怎么样？", "横版可能更适合。");
  const unchanged = f.red.card(await f.scan());
  assert.equal(unchanged.status, "blocked");
  assert.deepEqual(unchanged.goal, first.goal);
  f.nextDay();
  f.red.turn("放弃竖版，改为横版。", "横版已导出。", [["导出横版", true]]);
  const changed = f.red.card(await f.scan());
  assert.equal(changed.status, "done");
  assert.equal(changed.completionBasis, "session_todos");
  assert.equal(changed.goal.text, "制作横版海报");
});

for (const mode of ["ignored", "omitted", "compact", "offline"]) test(mode +
  " verdict with newer work respects a manual progress lock, acceptance criteria and a later human acceptance", async t => {
  const f = replay(t);
  f.model({ tasks: [{ title, status: "blocked", reason: "Editor offline",
    issues: [{ text: "Editor offline" }], nextSteps: ["Ask the editor to reconnect"] }] });
  f.red.turn("Prepare a launch plan.", "", undefined, "Editor offline");
  const failed = f.red.card(await f.scan());
  assert.equal(failed.status, "blocked");
  await f.command("task.update", { id: failed.id, patch: {
    title: "My launch notes", acceptanceCriteria: "I will check the final edition.", progress: 37,
  }, lockFields: ["title", "progress"] });
  if (mode === "offline") await f.command("settings.update", { patch: { aiEnabled: false } });
  else f.model(mode === "ignored" ? { ignore: true, tasks: [] } :
    { tasks: [mode === "compact" ? { title, status: "done" } : { title }] });
  f.nextDay();
  f.red.turn("The editor is back. Finish the review.", "Review finished.", [["Editor review", true]]);
  const review = f.red.card(await f.scan());
  assert.equal(review.status, "in_progress");
  assert.equal(review.completionBasis, null);
  assert.equal(review.attention, "acceptance");
  assert.equal(review.progress, 37);
  assert.equal(review.title, "My launch notes");
  assert.deepEqual(review.issues, []);
  assert.deepEqual(review.nextSteps, []);
  f.restart();
  assert.deepEqual(f.red.card(await f.scan("full")), review);
  assert.equal(f.requests.length, mode === "offline" ? 1 : 2);
  const accepted = await f.command("task.accept", { id: review.id });
  f.nextDay();
  f.red.turn("Prepare another draft.", "", undefined, "Draft unavailable");
  const manual = f.red.card(await f.scan());
  assert.equal(manual.acceptedAt, accepted.acceptedAt);
  assert.equal(manual.status, "done");
  assert.equal(manual.completionBasis, "user");
  assert.equal(manual.progress, 37);
  assert.deepEqual(manual.subtasks, accepted.subtasks);
});

test("two delegated reviewers report on different days without crossing projects or deciding the parent result", async t => {
  const f = replay(t);
  for (const team of [f.red, f.blue]) {
    team.ask("Prepare the launch review.");
    team.turn("Include an independent review.", "Review started.", [["Review", false]]);
  }
  const redReport = f.red.delegate(), blueReport = f.blue.delegate();
  const start = await f.scan();
  assert.equal(start.tasks.length, 2);
  f.nextDay();
  blueReport("Blue draft verified", "completed");
  const second = await f.scan();
  assert.deepEqual(f.red.card(second), f.red.card(start));
  f.nextDay();
  f.restart();
  redReport("Red draft unreadable", "error");
  const last = await f.scan();
  assert.equal(last.tasks.length, 2);
  assert.deepEqual(f.blue.card(last), f.blue.card(second));
  for (const [team, expected] of [[f.blue, "Blue draft verified"], [f.red, "Red draft unreadable"]]) {
    const card = team.card(last);
    assert.equal(card.status, "in_progress");
    assert.equal(card.progress, 0);
    assert.deepEqual(card.evidence.filter(row => row.sessionId !== card.primarySessionId).map(row => row.quote), [expected]);
  }
  assert.equal(f.requests.length, 2);
});

test("a completed plan with a human step outstanding stays stable on repeated full scans", async t => {
  const f = replay(t, { ai: false });
  f.red.turn("Prepare a draft.", "Preparing.", [["Prepare", false]]);
  const { id } = f.red.card(await f.scan());
  await f.command("task.addSubtask", { id, text: "Read out loud before publishing" });
  f.nextDay();
  f.red.turn("Finish the draft.", "Draft ready.", [["Prepare", true]]);
  const current = f.red.card(await f.scan());
  assert.equal(current.status, "in_progress");
  assert.equal(current.progress, 50);
  assert.ok(current.history.some(row => row.engine === "rules" && row.from === "done" && row.to === "in_progress"));
  f.nextDay();
  f.restart();
  const again = await f.scan("full");
  assert.equal(again.scan.updatedTasks, 0);
  assert.deepEqual(f.red.card(again), current);
});
