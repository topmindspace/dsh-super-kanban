import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";
import { createKanbanService } from "../server/service.mjs";
import { buildContinuePrompt } from "../server/continue-prompt.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const client = new vm.Script(assembleClient({ web: true }) + `
if (typeof requestFixture === "function") command = requestFixture;
;({ reviewNameMap, turnDestinations, turnTargetReceipt, turnChanges, progressAddition, turnInsight, historyInsight,
  matchingLogTask, parsePasted, suggestedTurnDestination, localContinuePrompt, taskProgressPlan, taskProgressPayload, taskProgressHints,
  sessionInsight, sessionDraft, sessionChange, TurnReview })`);
const mount = (lang = "zh", React = {}, requestFixture) => client.runInNewContext({
  React: { Component: class {}, ...React }, document: { documentElement: { lang } },
  requestFixture, URL, AbortSignal, AbortController, setTimeout, clearTimeout,
});
const app = mount();
const title = "Review seating plan", goal = "Keep the north entrance accessible";
const day = 86_400_000;
const approved = (insight, card) => ({ insight, summary: insight.summary, steps: insight.nextSteps.join("\n"),
  retire: [], status: card.status, progress: card.progress ?? "", files: [] });

test("three days from pi to Claude back to pi, with a rename, same-title cards and a delayed reply", async context => {
  context.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 3, 30, 18) });
  const board = cardFixture({ createStore, createEmptyState,
    createKanbanService: options => createKanbanService({ ...options, transcriptRead: () => assert.fail("pasted only") }),
  }, 0);
  context.after(board.dispose);
  const run = async (op, payload) => {
    const result = await board.command(op, payload);
    assert.equal(result.status, 200, op + " " + result.data.message);
    return result.data.data;
  };
  const review = () => run("transcript.preview", { manual: true, detached: true });
  const read = id => board.disk().tasks.find(item => item.id === id);
  const projects = await Promise.all([1, 2].map(() => run("project.create", { name: "Exhibition" })));
  const projectId = projects[0].id;
  assert.notEqual(projectId, projects[1].id);
  const names = app.reviewNameMap(projects);
  assert.notEqual(names.get(projectId), names.get(projects[1].id));
  assert.equal(app.reviewNameMap(projects.slice().reverse()).get(projectId), names.get(projectId));
  const sameProject = await run("task.create", { title, projectId, goal: "Check the stage lighting" });
  const otherProject = await run("task.create", { title, projectId: projects[1].id, goal });
  const first = "Marked the accessible route.\nKept a wide path.";
  const firstTurn = app.parsePasted("User: " + goal + "\npi: Title: " + title + "\nSummary: " + first + "\nProgress: 60%");
  const initial = app.historyInsight(firstTurn.pairs);
  const { id } = await run("transcript.apply", { ...await review(), projectId, fields: {
    title: initial.title, goal: initial.goal, criteria: "", summary: initial.summary,
    progress: initial.progress, status: initial.status, steps: [], files: [],
  } });
  const source = read(id);
  const draft = await run("task.continuePrompt", { id, purpose: "portable" });
  assert.equal(draft.target, "copy");
  for (const hidden of [id, projectId, "Exhibition", "#1", "#2"]) assert.ok(!draft.prompt.includes(hidden));
  context.mock.timers.tick(day);
  board.restart();

  const second = "Confirmed the fire exit is clear.";
  const pasted = "User: " + draft.prompt + "\nClaude: Summary: " + first + "\nUser: Continue\nClaude: Summary: " +
    second + "\nProgress: 30%\nNext step: Print signs";
  const input = app.parsePasted(pasted);
  const history = app.historyInsight(input.pairs, "Changed topic name");
  const changes = { ...approved(history, source), title: history.title, goal: history.goal };
  const candidates = app.turnDestinations([sameProject, otherProject, source], changes, projectId, undefined, names);
  assert.deepEqual(Array.from(candidates, row => row.task.id), [id, sameProject.id]);
  assert.match(candidates[0].reason, /交接标题相同/);
  assert.ok(candidates[0].rank > candidates[1].rank);
  const chosen = candidates[0].task;
  const withHistory = { ...changes, ...app.progressAddition(changes, history.timeline[0]) };
  const delta = app.turnChanges(withHistory, chosen);
  assert.deepEqual([...delta.additions], [second]);
  const request = { appendTo: app.turnTargetReceipt(chosen), fields: { summary: withHistory.summary, progress: delta.progress,
    status: changes.status, steps: delta.steps, files: [] } };
  await run("transcript.apply", { ...await review(), ...request });
  const revised = read(id);
  assert.equal(revised.notes, first + "\n\n" + second);
  assert.equal(revised.progress, 60);
  assert.deepEqual(revised.nextSteps, ["Print signs"]);
  assert.equal(app.turnChanges(withHistory, revised).changed, false);
  assert.equal(app.matchingLogTask([revised], projectId, changes), revised);
  assert.equal(app.matchingLogTask([revised], projectId, withHistory), revised);
  assert.equal(app.matchingLogTask([revised], projectId, { ...withHistory, summary: first + "\n\nNew detail" }), undefined);

  context.mock.timers.tick(day);
  board.restart();
  const late = { ...await review(), ...request, appendTo: app.turnTargetReceipt(revised) };
  const returned = app.parsePasted("User: Continue\npi: Summary: Checked the printed signs.");
  const latest = app.historyInsight(returned.pairs);
  await run("transcript.apply", { ...await review(), ...request, appendTo: app.turnTargetReceipt(revised),
    fields: { ...request.fields, summary: latest.summary, steps: [] } });
  assert.equal((await board.command("transcript.apply", late)).status, 409);
  const final = read(id);
  assert.equal(final.notes, first + "\n\n" + second + "\n\n" + latest.summary);
  assert.equal(final.title, title);
  assert.equal(final.goal.text, goal);
  assert.ok(!final.externalRefs?.length && !final.sessions?.length && !final.acceptedAt);
  assert.equal(board.disk().tasks.length, 3);
  assert.deepEqual(read(otherProject.id), otherProject);
  assert.deepEqual(read(sameProject.id), sameProject);
});

test("a new goal, an ambiguous handoff or identical titles alone never pick an earlier destination", () => {
  const card = { title, goal: { text: goal }, id: "first", createdAt: "first", updatedAt: "edit", status: "in_progress" };
  const other = { ...card, id: "second", goal: { text: "Check the lights" } };
  const choices = insight => app.turnDestinations([other, card], { ...insight, insight }, "");
  const request = "Task: " + title + "\nGoal: " + goal;
  const latest = app.turnInsight({ request, title: "New tool", reply: "Summary: Reviewed" });
  assert.equal(choices(latest)[0].task, card);
  const reset = app.historyInsight([{ request, reply: "Summary: Checked signs" },
    { request: "New task: Review lighting", reply: "Summary: Checked lighting" }], "Other");
  assert.equal(reset.start, 2);
  assert.ok(choices(reset).every(row => row.rank === 0));
  assert.ok(choices({ request: request + "\nTask: Something else" }).every(row => row.rank === 0));
  const tied = choices({ title });
  assert.equal(tied[0].rank, tied[1].rank);
});

test("a reschedule survives a delayed answer across DSH and MiniMax Code without choosing the wrong same-title card", () => {
  const shared = "Both times were considered and discussed.";
  const card = (id, text) => ({ id, title: "安排周会", goal: text ? { text } : undefined,
    createdAt: "created", updatedAt: "edited", status: "in_progress", notes: shared });
  const before = card("first", "周二上午"), after = card("second", "周四下午"), missing = card("third");
  const history = [
    "用户：任务：安排周会\n目标：周二上午\nDSH：下一步：通知前台\n交付物：old.pdf",
    "用户：请把周二上午改成周四下午。\nMiniMax Code：新邀请已拟好，还没发出。",
    "User: Continue\nClaude Code: 标题：安排周会\n目标：周二上午\n进展：" + shared,
    "用户：继续\nDSH：进展：" + shared,
  ].join("\n");
  const first = app.parsePasted(history).pairs;
  assert.equal(first.length, 4);
  assert.equal(app.parsePasted(history + "\n用户：先等等"), null);
  for (const lang of ["zh", "en"]) {
    const { historyInsight, turnDestinations, suggestedTurnDestination, matchingLogTask } = mount(lang);
    const suggest = (insight, cards, expected, duplicate = expected) => {
      const draft = { ...insight, insight };
      const choices = turnDestinations(cards, draft, "");
      assert.equal(choices.length, cards.filter(item => item.status !== "done").length);
      assert.equal(suggestedTurnDestination(choices), expected || null);
      assert.equal(matchingLogTask(cards, "", draft), duplicate);
    };
    const conflict = historyInsight(first);
    assert.equal(conflict.ambiguousHandoff, true);
    assert.equal(conflict.goal, "周四下午");
    assert.equal(conflict.start, 2);
    assert.deepEqual([...conflict.earlierSteps, ...conflict.artifacts], []);
    suggest(conflict, [before, after, missing]);
    const approved = historyInsight([...first, { request: "新目标：周四下午", reply: "进展：" + shared }]);
    suggest(approved, [before, after, missing], after);
    const echo = historyInsight([{ request: "继续", reply: "标题：安排周会\n目标：周四下午\n进展：" + shared }, first.at(-1)]);
    // A completed original can still explain a duplicate warning. It must
    // neither accept an append nor turn a different task into a suggestion.
    const closed = { ...after, status: "done" };
    suggest(echo, [before, closed, missing], undefined, closed);
    suggest(historyInsight([first.at(-1)]), [before, after]);
  }
});

test("a delayed reply repeats checked steps, with only new paragraphs and current work left in the preview", () => {
  const card = { id: "target", title, createdAt: "birth", updatedAt: "edit", status: "in_progress", projectId: "first",
    projectName: "Exhibition", notes: "Decision\nNo stairs\n\nChecked signs", subtasks: [
      { text: "Print signs", done: true }, { text: "Check lighting" }] };
  const mixed = app.taskProgressPlan(card, "Decision\r\nNo stairs\r\n\r\nRechecked the lift\n\nChecked signs");
  assert.equal(mixed.skipped, 2);
  assert.equal(mixed.addition, "Rechecked the lift");
  assert.equal(mixed.notes, card.notes + "\n\n" + mixed.addition);
  assert.equal(app.taskProgressPayload(mixed, { ...card, projectId: "other" }), null);
  assert.equal(app.taskProgressPayload({ ...mixed, savedAt: "save" },
    { ...card, notes: mixed.notes, updatedAt: "save" }).patch.notes, card.notes);
  const reply = "Summary: Checked signs\nNext step: PRINT  SIGNS!";
  const turn = app.turnInsight({ reply });
  assert.equal(app.turnChanges(approved(turn, card), card).changed, false);
  const distinct = app.turnChanges({ ...approved(turn, card), steps: "Review Docs/plan.md" },
    { ...card, subtasks: [{ text: "Review docs/plan.md", done: true }] });
  assert.deepEqual([...distinct.steps], ["Review Docs/plan.md"]);
  const native = app.sessionDraft({ row: { id: "test" }, insight: app.sessionInsight({ text: reply }), task: card });
  const { patch, additions } = app.sessionChange(native);
  assert.equal(additions.length, 0);
  assert.equal(Object.hasOwn(patch, "notes"), false, "a repeated reply must not write existing notes back");
  assert.equal({ ...card, ...patch }.notes, card.notes);
  assert.equal(app.taskProgressHints(card, [], reply).text, "Check lighting");
  const stale = { ...card, origin: "auto", sessionContext: { sessionId: "session", previousChecklist: true },
    subtasks: [{ text: "Previous request", source: "todo", sessionId: "session" }] };
  assert.equal(app.taskProgressHints(stale, [], "Updated").text, undefined);
});

test("offline drafts retain initial constraints, the latest appended result, and the fifth next step", () => {
  const notes = "Keep entrances clear. " + "🏠".repeat(500) + "\n\nRetested the lift.";
  const prompt = app.localContinuePrompt({ title, notes, status: "in_progress",
    nextSteps: ["one", "two", "three", "four", "Final door check"] }, "continue");
  assert.match(prompt, /Keep entrances clear[^\n]+…\n[^\n]+\n\nRetested the lift\./u);
  assert.match(prompt, /Final door check/);
  assert.ok(prompt.isWellFormed());
});

test("latest evidence is bounded by the last request in each session, with no cross-session sequence comparisons", () => {
  const source = (sessionId, seq, kind, text) => ({ sessionId, seq, kind, text });
  const task = { title, primarySessionId: "a", sessions: [{ id: "a" }, { id: "b" }],
    evidence: [source("a", 80, "user", "Discarded plan"), source("a", 82, "error", "Old failure"),
      source("b", 1, "user", "Original plan"), source("a", 91, "user", "Updated plan"),
      source("b", 3, "assistant", "Rechecked lighting"), source("a", 92, "assistant", "Reviewed signs")] };
  const snapshot = structuredClone(task);
  const draft = (source, pending) => buildContinuePrompt(source, { sessionId: "b" }, {
    metaForSessionId: () => ({ pendingUserSeq: pending }), sessionContextFromMeta: meta => meta,
  }).prompt;
  const prompt = draft(task);
  assert.doesNotMatch(prompt, /Discarded plan|Old failure|Original plan/);
  assert.match(prompt, /Updated plan[\s\S]+Rechecked lighting[\s\S]+Reviewed signs/);
  assert.doesNotMatch(draft({ ...task, sessionContext: { sessionId: "a", pendingUserSeq: 94 } }, 4),
    /Updated plan|Rechecked lighting|Reviewed signs/);
  assert.deepEqual(task, snapshot);
});

test("a tied result requires a choice and the 51st same-title card remains reachable without sending edits", async () => {
  const cards = Array.from({ length: 51 }, (_, i) => ({ id: "card-" + i, title, status: "in_progress",
    projectId: "a", createdAt: "2026-04-30", updatedAt: "2026-05-03", notes: "Day three", progress: 88 }));
  const projects = ["b", "a"].map(id => ({ id, name: "Exhibition" }));
  const tasks = [...cards, { ...cards[0], projectId: "b", id: "other" }];
  const state = [], requests = [];
  let cursor, start;
  const { TurnReview } = mount("zh", {
    useState(seed) {
      const i = cursor++;
      if (!(i in state)) state[i] = seed;
      return [state[i], v => { state[i] = typeof v === "function" ? v(state[i]) : v; }];
    },
    useEffect(fn) { start ||= fn; },
    useRef: current => ({ current }), useMemo: fn => fn(), useLayoutEffect() {},
    createElement: (type, props, ...children) => ({ type, props, children }),
  }, async (op, payload) => {
    requests.push(op);
    assert.equal(payload.manual, false);
    return { data: { ticket: "preview", insight: app.turnInsight({ reply: "Title: " + title + "\nProgress: 30%\nSummary: Earlier" }) } };
  });
  const picker = { choice: { key: { token: "test" }, tool: "pi", at: Date.parse("2026-05-01"), projectId: "a" }, exit: {} };
  const flatten = node => Array.isArray(node) ? node.flatMap(flatten) :
    node && typeof node === "object" ? [node, ...flatten(node.children)] : [];
  const render = () => {
    cursor = 0;
    const nodes = flatten(TurnReview({ picker, tasks, projects, standalone: true }));
    return {
      find: label => nodes.find(n => n.props?.["aria-label"] === label) || nodes.find(n => n.children.includes(label)),
      option: id => nodes.find(n => n.type === "option" && n.props.value === id),
    };
  };
  render();
  const dispose = start();
  await new Promise(setImmediate);
  let view = render();
  assert.equal(view.find("核对这张卡"), undefined);
  assert.ok(view.find("有多张卡片可能相关。请选择要追加的任务。"));
  assert.equal(view.option("card-50"), undefined);
  assert.equal(view.option("other"), undefined);
  assert.notEqual(view.option("a").children[0], view.option("b").children[0]);
  view.find("查看更多").props.onClick();
  view = render();
  assert.notEqual(view.option("card-50").children[0], view.option("card-0").children[0]);
  view.find("选择已有任务").props.onChange({ target: { value: "card-50" } });
  view = render();
  assert.equal(view.find("进度（%）").children[1].props.value, 88);
  assert.ok(view.find("这条会话早于卡片的最近更新。请先对照原备注和下一步，以免恢复旧安排。"));
  assert.ok(view.find("Day three"));
  view.find("改选任务或新建").props.onClick();
  assert.equal(render().find("进度（%）").children[1].props.value, 30);
  assert.deepEqual(requests, ["transcript.preview"]);
  dispose();
});
