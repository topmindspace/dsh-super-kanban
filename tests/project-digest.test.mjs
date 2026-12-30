import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

const script = new vm.Script(assembleClient({ web: true }) + "\n;({ projectReviewSnapshot, taskSignal })");
const now = new Date(2026, 2, 10, 16).getTime();
const accepted = { status: "done", completionBasis: "user", acceptedAt: new Date(now).toISOString() };
const card = (id, title, fields) => Object.freeze({
  id, createdAt: "stamp-" + id, title, projectId: "tour", status: "backlog", priority: "P2", ...fields,
});
const depends = taskId => ({ type: "depends_on", taskId });
function review(tasks, { lang = "zh", inventory = tasks, ...options } = {}) {
  const api = script.runInNewContext({
    React: { Component: class {}, createElement() {} }, document: { documentElement: { lang } },
  });
  const index = new Map(inventory.map(task => [task.id, task]));
  const signals = new Map(tasks.map(task => [task.id, api.taskSignal(task, index, now)]));
  return api.projectReviewSnapshot({ scope: "project:tour", tasks, now, signals, ...options });
}

test("one card combines current decisions with dated evidence and keeps private requests off both exports", () => {
  const decision = card("a", "Check map", { ...accepted, scopeProposal: { id: "private-proposal", title: "Private scope" },
    pendingSessions: [{ kind: "question", label: "Private label", title: "Private question" }] });
  const old = card("b", "Old work", { ...accepted, acceptedAt: "2026-01-01", attention: "waiting_user" });
  const hidden = card("c", "Private hidden", { attention: "waiting_user", archived: true });
  const foreign = card("d", "Private foreign", { ...accepted, projectId: "other" });
  const tasks = [old, decision, hidden, decision, foreign];
  const { digest, input, report } = review(tasks);
  assert.equal(digest.rows.length, 1);
  assert.equal(digest.decisions, 1);
  assert.equal(digest.rows[0].section, "reply");
  assert.match(digest.rows[0].text, /等你回应/);
  assert.match(digest.rows[0].text, /原范围已验收/);
  assert.match(digest.rows[0].text, /新范围待核对/);
  assert.equal(report.match(/Check map/g).length, 1);
  assert.doesNotMatch(JSON.stringify(digest) + report + input, /Private|Old work|private-proposal/);
  assert.doesNotMatch(input, /Check map/);
  assert.equal(review([hidden, foreign]), null);
  assert.equal(review([old]).digest.rows.length, 0);
});

test("the local lead follows the visible dependency graph, never a hidden card or another project's deadline", () => {
  const source = card("a", "Proof", { dueDate: "2026-03-14", notes: "Private note" });
  const poster = card("b", "Poster", { dueDate: "2026-03-11", relations: [depends("a"), depends("a")] });
  const tasks = [source, poster];
  const { digest, report, input } = review(tasks);
  assert.equal(digest.rows[0].id, "a");
  assert.equal(digest.rows[0].section, "deadline");
  assert.match(report, /前置到期 2026-03-14.*2026-03-11/);
  assert.doesNotMatch(report + input, /Private/);
  assert.doesNotMatch(input, /Proof|Poster/);
  const limited = review([poster], { inventory: tasks });
  assert.doesNotMatch(limited.report, /Proof|2026-03-14/);
  assert.match(limited.report, /前置任务待核实/);
  assert.equal(limited.digest.rows[0].section, "dependencies");
  const other = review([poster, { ...source, projectId: "elsewhere" }]);
  assert.equal(other.report, limited.report);
});

test("direct impact and a live local choice affect the digest without changing anonymous model input", () => {
  const first = card("a", "Layout", { subtasks: [{ text: "Private checklist", done: false }] });
  const next = card("b", "Print", { relations: [depends("a")] });
  const focus = card("c", "Call", { status: "in_progress" });
  const tasks = [first, next, focus];
  const original = review(tasks);
  assert.match(original.report, /Layout.*1 项只差这一步/);
  assert.doesNotMatch(original.report, /Private/);
  const picked = review(tasks, { projectChoices: { picks: [focus], now } });
  assert.equal(picked.digest.rows[0].id, "c");
  assert.match(picked.report, /今日重点/);
  assert.notEqual(picked.version, original.version);
  assert.equal(picked.input, original.input);
  assert.equal(original.version, review([...tasks].reverse()).version);
});

test("same names retain separate identities, unsafe titles are hidden and decisions survive the short report", () => {
  const tasks = Array.from({ length: 15 }, (_, i) => card("sign-" + i, "Exhibit", accepted));
  tasks.push(card("alert", "private/invoice.pdf", { attention: "acceptance" }));
  const { digest, report } = review(tasks);
  assert.equal(digest.rows.length, 16);
  assert.equal(new Set(digest.rows.map(row => row.title)).size, 16);
  assert.equal(report.match(/•/g).length, 12);
  assert.match(report, /已隐藏任务标题/);
  assert.doesNotMatch(report, /private|invoice/);
  assert.match(report, /另有 4 项未列出/);
});

test("a long queue of decisions cannot displace a separate deadline risk or a recent result", () => {
  const tasks = Array.from({ length: 17 }, (_, i) => card("request-" + i, "Request " + i, {
    attention: "waiting_user", nextSteps: ["Private request"],
  }));
  tasks.push(card("late", "Poster", { dueDate: "2026-03-08" }), card("done", "Postcard", accepted));
  tasks.push(card("proof", "Check proof"), card("seats", "Check seats", { followUpDate: "2026-03-10" }));
  const { report } = review(tasks, { projectChoices: { handoffDates: new Map([["proof", "2026-03-09"]]) } });
  assert.equal(report.match(/•/g).length, 12);
  assert.match(report, /Poster.*已逾期/);
  assert.match(report, /Postcard/);
  assert.match(report, /Check proof.*交接跟进/);
  assert.match(report, /Check seats.*跟进提醒/);
  assert.doesNotMatch(report, /Private/);
});

test("a private handoff can flag a conflict without quoting the local follow-up date or polluting the outline", () => {
  const task = card("proof", "Color sample", { dueDate: "2026-03-12" });
  const choices = { handoffDates: new Map([[task.id, "2026-04-25"]]) };
  for (const lang of ["zh", "en"]) {
    const { digest, input, report } = review([task], { lang, projectChoices: choices });
    assert.equal(digest.rows[0].section, "handoff");
    assert.match(report, /2026-03-12/);
    assert.doesNotMatch(JSON.stringify(digest) + input + report, /2026-04-25/);
    assert.equal(input, review([task], { lang }).input);
    if (lang === "en") assert.doesNotMatch(report, /\p{Script=Han}/u);
  }
});

test("a higher priority overdue task cannot hide today's private handoff or due ordinary reminder", () => {
  const opening = card("time", "确认开幕时间", { priority: "P0", status: "blocked", dueDate: "2026-03-09" });
  const map = card("map", "展厅导览图", accepted);
  const audio = card("audio", "语音导览", { status: "done", history: [
    { kind: "status", at: accepted.acceptedAt, from: "in_progress", to: "done", by: "user" }] });
  const poster = card("poster", "发布展览海报", { status: "in_progress", progress: 40 });
  const tasks = [opening, map, audio, poster];
  const handoffDates = new Map([[poster.id, "2026-03-10"]]);
  const current = review(tasks, { projectChoices: { handoffDates } });
  assert.equal(current.digest.rows[0].id, opening.id);
  assert.equal(current.digest.rows.length, 4);
  assert.equal(current.digest.rows.find(row => row.id === poster.id)?.section, "handoff");
  assert.match(current.report, /发布展览海报.*交接跟进/);
  assert.equal(current.input, review(tasks).input);
  const ordinary = { ...poster, followUpDate: "2026-03-09" };
  const due = review([opening, ordinary]);
  assert.equal(due.digest.rows[1]?.section, "followup");
  assert.match(due.report, /发布展览海报.*跟进提醒/);
  const both = review([opening, ordinary], { projectChoices: { handoffDates } });
  assert.equal(both.digest.rows[1]?.section, "handoff");
  assert.equal(both.report.match(/发布展览海报/g).length, 1);
});

test("a future, deferred, cleared or retired reminder cannot create a follow-up row", () => {
  const lead = card("first", "First", { dueDate: "2026-03-09" });
  const task = card("later", "Invitation", { status: "in_progress", followUpDate: "2026-03-10" });
  const future = "2026-03-11", past = "2026-03-08";
  const quiet = (card, choices) => {
    const { report, digest } = review([lead, card], { projectChoices: { now, ...choices } });
    assert.doesNotMatch(report, /Invitation/);
    assert.deepEqual(Array.from(digest.rows, row => row.id), [lead.id]);
  };
  quiet({ ...task, followUpDate: future }, { handoffDates: new Map([[task.id, future]]) });
  quiet({ ...task, followUpDate: null });
  quiet(task, { deferred: new Map([[task.id, { ...task, lane: "followup", at: 0 }]]) });
  quiet({ ...task, status: "done" }, { handoffDates: new Map([[task.id, past]]) });
  quiet({ ...task, archived: true }, { handoffDates: new Map([[task.id, past]]) });
  const prior = review([lead, { ...task, followUpDate: future }], { projectChoices: { handoffDates: new Map([[task.id, past]]) } });
  assert.equal(prior.digest.rows[1]?.section, "handoff");
  assert.doesNotMatch(JSON.stringify(prior.digest) + prior.report, /2026-03-08|2026-03-11/);
});

test("a lead with recent evidence still opens the evidence, and a tool filter can only narrow that shortcut", () => {
  const task = card("art", "Art board", { status: "in_progress",
    artifacts: [{ kind: "deliverable", path: "private/drawing.pdf", time: now }] });
  const result = review([task]);
  assert.equal(result.digest.rows[0].section, "delivery");
  assert.equal(review([{ ...task, reviewTools: ["dsh"] }]).digest.rows[0].section, null);
  assert.doesNotMatch(result.report, /private|drawing|pdf/);
});
