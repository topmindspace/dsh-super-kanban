import { createSessionInsights } from "../server/session-insights.mjs";
import { projectTaskText } from "../server/text-projection.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import { captureFields, applyCaptureFields, inboxVersion, assertInboxVersion } from "../server/session-capture.mjs";
import { sessionStepChoices, CAPTURE_LINK_LIMIT, captureLinks } from "../server/session-plan.mjs";

const code = ["session-insights", "session-history", "session-feed", "session-review", "session-inbox"].map(name =>
  readFileSync(new URL("../client/" + name + ".js", import.meta.url), "utf8")).join("\n");
const { inboxRequest, sessionChange, sessionDraft, refreshSessionDraft, sessionInsight, sessionOwnerLookup, sessionWording,
  sessionTargets, suggestedSessionTarget, sessionWatermark, catchupReport, mergeSessionRows, replyChanges, replySnapshot } = vm.runInNewContext(
  code + "\n;({ inboxRequest, sessionChange, sessionDraft, refreshSessionDraft, sessionInsight, sessionOwnerLookup, sessionWording, sessionTargets, suggestedSessionTarget, sessionWatermark, catchupReport, mergeSessionRows, replyChanges, replySnapshot })",
  { createSessionInsights, CAPTURE_LINK_LIMIT, captureLinks, sessionStepChoices, t: s => s, setTimeout, clearTimeout, AbortController, URL });

test("returning to a Mini App keeps the current review for the same host revision", () => {
  const row = { id: "fixture", title: "Review", order: 2, selected: true, stamp: 8, hostStamp: 8, status: "idle" };
  const update = { id: row.id, title: row.title, order: 3, followed: {}, stamp: 8, status: "idle" };
  assert.equal(mergeSessionRows([row], [update])[0], row);
  assert.equal(mergeSessionRows([row], [{ ...update, stamp: 9 }])[0].order, 3);
});

test("link and review-only operations never replace notes with their displayed translation", () => {
  const row = { id: "chat", stamp: 15 };
  const insight = sessionInsight({ title: "Event", text: "Summary: Handout ready" });
  const task = projectTaskText({ id: "manual", status: "in_progress", updatedAt: "r1",
    sessions: [{ id: row.id }], notes: "Handout ready" }, { "Handout ready": "Ready" });
  for (const fixed of [false, true]) {
    const draft = { ...sessionDraft({ task, row, insight }), summary: "Handout ready", steps: "", fixed };
    const change = sessionChange(draft);
    assert.equal(change.op, fixed ? "task.update" : "task.captureSession");
    assert.equal(change.reviewOnly, fixed);
    assert.ok(!Object.hasOwn(change.payload.patch, "notes"));
    assert.equal(sessionChange({ ...draft, summary: "Printed" }).patch.notes, "Handout ready\n\nPrinted");
  }
});

test("only full paragraphs are duplicates, and existing fields are kept on the chosen task", () => {
  const row = { id: "chat", key: "a".repeat(64), stamp: 12 };
  const insight = sessionInsight({ title: "new", text: "进展：上线\n下一步：交接\n交付物：output/poster.png" });
  const task = { id: "manual", status: "blocked", updatedAt: "r1", title: "keep", notes: "不要上线\n\n下一步\n交接" };
  const draft = sessionDraft({ row, insight, task }, "unrelated");
  const { payload: { id, expectedUpdatedAt, patch } } = sessionChange({ ...draft, summary: "上线" });
  assert.equal(id, task.id);
  assert.equal(expectedUpdatedAt, task.updatedAt);
  assert.equal(patch.status, "blocked");
  assert.equal(patch.notes, "不要上线\n\n下一步\n交接\n\n上线");
  assert.equal(patch.captureKey, row.key);
  assert.equal(patch.captureStamp, row.stamp);
  assert.equal(patch.title, undefined);
  assert.equal(patch.projectId, undefined);
  assert.ok(!JSON.stringify(patch).includes(row.id));
  const existing = { ...task, ...patch };
  assert.equal(sessionOwnerLookup([task, existing], true)(row), existing);
  assert.equal(sessionOwnerLookup([task, existing], false)(row), undefined);
  assert.equal(sessionChange({ ...draft, task: existing, summary: "上线" }).payload.patch.notes, undefined);
  assert.ok(sessionChange({ ...draft, task: { ...task, notes: "n".repeat(3999) } }).tooLong);
});

test("every preview leaves final acceptance to its owner, including a claimed sign-off", () => {
  const insight = sessionInsight({ title: "Work", text: "用户已验收整项任务。" });
  assert.equal(insight.status, "in_progress");
  assert.equal(insight.review, true);
  const row = { id: "test", key: "b".repeat(64), stamp: 71 };
  const { payload } = sessionChange(sessionDraft({ row, insight, requestId: "once" }, "project"));
  assert.equal(payload.status, "in_progress");
  assert.equal(payload.captureReview, true);
  assert.equal(payload.requestId, "once");
  assert.equal(payload.sessionId, undefined);
});

test("a saved reply has no new write unless its content, date, review or source time changes", () => {
  const insight = sessionInsight({ title: "Original", text: "Summary: Done today\nDue: 2031-01-03" });
  for (const standalone of [true, false]) {
    const row = { id: "chat", key: standalone ? "a".repeat(64) : null, stamp: 14 };
    const task = { status: "in_progress", notes: insight.summary,
      ...(standalone ? { captureKey: row.key, captureStamp: 14 } : { sessions: [{ id: row.id, inboxStamp: 14 }] }) };
    const draft = sessionDraft({ row, task, insight });
    assert.equal(sessionChange(draft).duplicate, true);
    for (const patch of [{ summary: "Added by hand" }, { applyDate: true }, { status: "blocked" }, { fixed: false }]) {
      assert.equal(sessionChange({ ...draft, ...patch }).duplicate, false);
    }
    assert.equal(sessionChange({ ...draft, row: { ...row, stamp: 15 } }).reviewOnly, true);
  }
});

test("a matching review time keeps different text available without re-appending omitted content", () => {
  const insight = { ...sessionInsight({ title: "Poster", text: "进展：完成排版\n下一步：复核二维码\n交付物：output/poster.png" }),
    review: true };
  for (const standalone of [true, false]) {
    const row = { id: "source", key: standalone ? "a".repeat(64) : null, stamp: 42 };
    const task = { status: "in_progress", notes: "人工核对后的摘要", lastActivityAt: 42,
      ...(standalone ? { captureKey: "elsewhere", captureStamp: 80, captureLinks: [{ key: row.key, stamp: 42 }] }
        : { sessions: [{ id: "elsewhere", inboxStamp: 80 }, { id: row.id, inboxStamp: 42 }] }) };
    const draft = sessionDraft({ row, task, insight });
    assert.equal(draft.summary, "完成排版");
    assert.equal(draft.steps, "复核二维码");
    const check = sessionChange(draft);
    assert.deepEqual([...check.confirm], ["summary", "steps"]);
    assert.ok(check.checkAgain && check.noWrite);
    assert.equal(check.duplicate, false, "a timestamp alone cannot identify duplicate wording");
    const ai = sessionChange({ ...draft, summary: "AI variant", model: { summary: "AI variant" }, modelKeys: ["summary"] });
    assert.ok(ai.noWrite);
    assert.equal(ai.patch.notes, undefined);
    assert.deepEqual([...check.newFiles], []);
    assert.equal(check.patch.notes, undefined);
    const selected = sessionChange({ ...draft, includeSteps: true, files: ["output/poster.png"] });
    assert.equal(selected.patch.notes, task.notes + "\n\n下一步\n复核二维码");
    assert.deepEqual([...selected.newFiles], ["output/poster.png"]);
    assert.equal(selected.noWrite, false);
    assert.equal(sessionChange({ ...draft, summary: "人工补充" }).patch.notes, task.notes + "\n\n人工补充");
    for (const different of [{ stamp: 0 }, { stamp: 43 }, standalone ? { key: "another" } : { id: "another" }]) {
      const other = sessionChange(sessionDraft({ row: { ...row, ...different }, task, insight }));
      assert.equal(other.confirm.length, 0);
      assert.equal(other.additions.length, 2);
      assert.deepEqual([...other.newFiles], ["output/poster.png"]);
    }
    if (standalone) {
      assert.equal(check.confirmReview, true);
      assert.equal(check.patch.captureReview, false);
      assert.equal(sessionChange({ ...draft, includeReview: true }).patch.captureReview, true);
    }
  }
});

test("an unresponsive host cannot lock the inbox or deliver after cancellation", async () => {
  const parent = new AbortController();
  let aborted, deliver;
  const attempt = inboxRequest(signal => new Promise(resolve => {
    deliver = resolve;
    signal.addEventListener("abort", () => { aborted = true; });
  }), parent.signal);
  parent.abort();
  await assert.rejects(attempt, { code: "CANCELLED" });
  assert.ok(aborted);
  deliver("late");
  await assert.rejects(inboxRequest(() => new Promise(() => {}), null, 5), { code: "TIMEOUT" });
});

test("owner lookup keeps the first matching card and separates host identity domains", () => {
  const first = { primarySessionId: "one", sessions: [{ id: "two" }], captureKey: "local" };
  const other = { primarySessionId: "two" };
  const dsh = sessionOwnerLookup([first, other], false);
  assert.equal(dsh({ id: "one" }), first);
  assert.equal(dsh({ id: "two" }), first);
  assert.equal(dsh({ key: "local" }), undefined);
  const mini = sessionOwnerLookup([first, other], true);
  assert.equal(mini({ id: "one" }), undefined);
  assert.equal(mini({ key: "local" }), first);
});

test("split native conversations follow the open cards and never silently pick one of two projects", () => {
  const row = { id: "shared", stamp: 20 };
  const primary = (id, status, inboxStamp) => ({ id, origin: "auto", status, projectId: "p-" + id,
    primarySessionId: row.id, sessions: [{ id: row.id, inboxStamp }] });
  const done = primary("A", "done", 10), live = primary("B", "in_progress", 10);
  const seen = primary("C", "blocked", 20);
  for (const tasks of [[done, live], [live, done], [{ ...seen, archived: true }, live]]) {
    const owner = sessionOwnerLookup(tasks, false);
    const report = catchupReport([row], tasks, false, owner);
    assert.equal(report.missing, 0);
    assert.equal(report.newer, 1);
    assert.equal(owner(row), live);
  }
  for (const tasks of [[seen, live, done], [live, seen]]) {
    const owner = sessionOwnerLookup(tasks, false);
    assert.equal(owner(row), undefined);
    assert.deepEqual(new Set(owner.shared(row)), new Set([live, seen]));
    const report = catchupReport([row], tasks, false, owner);
    assert.equal(report.missing, 0);
    assert.equal(report.newer, 1);
    assert.equal(report.matches.length, 1);
  }
});

test("a conflicting goal or an unassigned draft cannot promote a same-title card in a different scope", () => {
  const title = "核对展厅路线";
  const north = { id: "north", title, projectId: "p", goal: { text: "检查北门" } };
  const south = { id: "south", title, projectId: "p", goal: { text: "检查南门" }, status: "done" };
  const tasks = [north, south];
  for (const standalone of [true, false]) {
    const choices = sessionTargets(tasks, { title }, standalone, "p");
    const visible = new Map(tasks.map(row => [row.id, row]));
    const suggest = (goal, scope = "p") => suggestedSessionTarget(choices, visible, title, scope, goal);
    assert.equal(suggest("检查南门"), null);
    assert.equal(suggest("检查北门", ""), null);
    assert.equal(suggest("检查北门。"), north);
    assert.equal(suggestedSessionTarget(choices, visible, title, "p", "检查北门", "检查南门"), null);
    assert.equal(suggest(""), north);
    assert.equal(choices[0].task, north, "manual selection remains available");
  }
});

test("only one explicit, complete calendar date can be offered for approval", () => {
  const due = text => sessionInsight({ text }).dueDate;
  assert.equal(due("**截止日：** 2028年2月29日。\nDeadline: 2028-02-29"), "2028-02-29");
  assert.equal(due("截止日期：2030年5月6日"), "2030-05-06");
  const action = sessionInsight({ text: "下一步：\n- 校对\n截止日：2030-05-06" });
  assert.deepEqual([...action.nextSteps], ["校对"]);
  assert.equal(action.summary, "");
  assert.match(sessionInsight({ text: "下一步：\n- 校对\n截止日：下周" }).summary, /下周/);
  for (const text of ["截止：明天", "Due: 2027-02-29", "Due date: 2028-01-01\n截止：后天",
    "Due: 2030-01-01\n截止：2031-01-01", "Due: 2030-01-01\n" + "a".repeat(8200),
    "> Due: 2030-01-01", "Example: Due: 2028-01-01", "截止日期：2028-01-01 或待定"]) {
    assert.equal(due(text), "");
  }
});

test("step review and date are opt-in, bounded by capacity and scoped to the original card", () => {
  const row = { id: "session" };
  const insight = sessionInsight({ text: "Due: 2030-05-06\nNext steps:\n- Check output\n- Send draft\n- Archive" });
  const task = { id: "x", status: "in_progress", dueDate: "2029-01-01",
    subtasks: [{ text: "Check output.", source: "manual" }] };
  const draft = sessionDraft({ row, insight, task }, "");
  const initial = sessionChange(draft, 2);
  assert.equal(initial.available, 1);
  assert.equal(initial.patch.dueDate, undefined);
  assert.equal(initial.patch.reviewedSteps, undefined);
  assert.equal(initial.choices[0].reason, "existing");
  const approved = { ...draft, applyDate: true, selectedSteps: ["Check output", "Send draft", "Old"] };
  const change = sessionChange(approved, 2);
  assert.deepEqual(Array.from(change.patch.reviewedSteps), ["Send draft"]);
  assert.equal(change.patch.sessionId, row.id);
  assert.equal(change.patch.dueDate, "2030-05-06");
  assert.equal(sessionChange({ ...approved, steps: "Edited" }, 2).patch.reviewedSteps, undefined);
  assert.equal(sessionChange({ ...approved, selectedSteps: ["Send draft", "Archive"] }, 2).tooLong, true);
  assert.equal(sessionChange(approved).patch.reviewedSteps, undefined);
});

test("undo restores only fields actually refined and leaves approved actions intact", () => {
  const base = sessionInsight({ title: "Original", text: "进展：本地草稿\n下一步：核实" });
  const draft = { ...sessionDraft({ row: {}, insight: base }, ""), title: "Edited" };
  const result = { ...base, title: "Edited", goal: "Review", summary: "New", nextSteps: ["Review files"] };
  const changed = sessionWording(draft, base, result);
  assert.equal(changed.title, undefined);
  const after = { ...draft, ...changed, summary: "Handwritten", selectedSteps: ["Review files"] };
  const undo = sessionWording(after, result, base, Object.keys(changed));
  assert.deepEqual({ ...undo }, { goal: "" });
});

test("a changed reply retires untouched AI wording and previous approvals but preserves human edits", () => {
  const result = text => ({ row: { id: "chat", stamp: 8 }, input: text, insight: sessionInsight({ title: "Chat", text }) });
  const original = result("Summary: First draft\nNext step: Read");
  const fresh = result("Summary: Revised\nNext step: Verify");
  const model = { ...original.insight, title: "AI title", summary: "AI progress", nextSteps: ["Old AI step"] };
  const seed = sessionDraft(original);
  const values = sessionWording(seed, original.insight, model);
  const draft = { ...seed, ...values, title: "My title", model, modelKeys: Object.keys(values),
    includeSummary: true, includeReview: true, includeSteps: true };
  assert.equal(refreshSessionDraft(draft, original).summary, "AI progress");
  const updated = refreshSessionDraft(draft, fresh);
  assert.equal(updated.title, "My title");
  assert.equal(updated.summary, fresh.insight.summary);
  assert.equal(updated.steps, fresh.insight.nextSteps.join("\n"));
  assert.equal(updated.model, null);
  assert.ok(!updated.includeSummary && !updated.includeSteps && !updated.includeReview);
});

test("rechecking newer source text keeps handwritten fields, step choices and project but does not opt into a changed date", () => {
  const result = (version, text) => ({ row: { id: "source", stamp: 22, version }, requestId: version,
    input: text, insight: sessionInsight({ title: "Source", text }) });
  const old = result("old", "Summary: Old\nNext step: Test on mobile\nDue: 2031-01-01");
  const newer = result("new", "Summary: New\nNext step: Publish\nDue: 2031-01-02");
  const draft = { ...sessionDraft(old, "project-a"), title: "Manual title", selectedSteps: ["Test on mobile"],
    summary: "My notes", dirty: true, recheck: true, applyDate: true };
  const checked = refreshSessionDraft(draft, newer);
  assert.equal(checked.recheck, false);
  assert.equal(checked.projectId, "project-a");
  assert.equal(checked.title, "Manual title");
  assert.equal(checked.summary, "My notes");
  assert.equal(checked.steps, "Test on mobile");
  assert.deepEqual(checked.selectedSteps, ["Test on mobile"]);
  assert.equal(checked.applyDate, false);
  assert.equal(checked.prior.summary, "Old");
  assert.equal(sessionChange(checked).payload.inboxVersion, "new");
  assert.equal(refreshSessionDraft(draft, { ...newer, row: { ...newer.row, id: "other" } }), null);
  assert.equal(refreshSessionDraft(draft, { ...newer, task: { id: "other" } }), null);
});

test("undated replies require their decoded source revision and do not advance a watermark", () => {
  const meta = { id: "source", file: "/fixture", sigKey: "one" };
  const row = { id: meta.id, stamp: 0, version: inboxVersion(meta, 0) };
  const insight = sessionInsight({ text: "Summary: Undated" });
  const { payload } = sessionChange(sessionDraft({ row, insight }, ""));
  assert.equal(Object.hasOwn(payload, "inboxStamp"), false);
  assert.doesNotThrow(() => assertInboxVersion(payload, meta));
  assert.throws(() => assertInboxVersion({}, meta), { code: "revision-conflict" });
  assert.throws(() => assertInboxVersion(payload, { ...meta, sigKey: "two" }), { code: "revision-conflict" });
});

test("new progress cannot silently clear a pending acceptance", () => {
  const row = { id: "abc", key: "b".repeat(64), stamp: 100 };
  const task = { status: "in_progress", attention: "acceptance" };
  const insight = sessionInsight({ text: "Summary: Editing documentation" });
  const draft = sessionDraft({ task, row, insight });
  assert.equal(sessionChange(draft).pendingReview, true);
  assert.equal(sessionChange(draft).patch.captureReview, true);
  assert.equal(sessionChange({ ...draft, dismissReview: true }).patch.captureReview, false);
  assert.equal(sessionChange({ ...draft, row: { ...row, key: null } }).patch.captureReview, undefined);
});

test("catch-up counts only open links and compares each source to its own reviewed time", () => {
  const tasks = [{ id: "a", updatedAt: 9999, lastActivityAt: 1000, primarySessionId: "a",
    sessions: [{ id: "a", inboxStamp: 42 }, { id: "b" }, { id: "c", inboxStamp: 200 }, { id: "d" }] },
    { archived: true, primarySessionId: "x" }, { status: "done", primarySessionId: "y" }];
  const rows = ["a", "b", "c", "x", "y", "unlinked"].map(id => ({ id, stamp: 100 }));
  const result = catchupReport(rows, tasks, false, sessionOwnerLookup(tasks, false));
  assert.deepEqual([...result.ids], ["a", "b"]);
  assert.deepEqual([result.matches.length, result.newer, result.uncertain, result.missing], [3, 1, 1, 1]);
  const mini = [{ captureKey: "m", captureStamp: 80 }];
  const match = catchupReport([{ id: "short", key: "m", stamp: 0 }], mini, true, sessionOwnerLookup(mini, true));
  assert.deepEqual([match.uncertain, match.missing, match.newer], [1, 0, 0]);
});

test("late list responses cannot eclipse live updates, or evict requested undated matches", () => {
  const previous = Array.from({ length: 50 }, (_, i) => ({ id: String(i), stamp: 100 + i, order: 1 }));
  const [live] = mergeSessionRows(previous, [{ id: "0", stamp: 300, order: 3, event: true }]);
  const rows = mergeSessionRows([live, ...previous.slice(1)], [
    { id: "0", stamp: 101, order: 2 }, { id: "missing", stamp: 0, order: 2 }]);
  assert.equal(rows.length, 50);
  assert.equal(rows[0].event, true);
  assert.equal(rows.at(-1).id, "missing");
  const fresh = { id: "new", stamp: 301, order: 4, event: true };
  const replaced = mergeSessionRows([live, fresh, ...previous.slice(1)], [{ id: "known", stamp: 250, order: 2 }], 2);
  assert.deepEqual(Array.from(replaced, row => row.id), ["new", "0", "known"]);
});

test("rereading the same final reply keeps the previous baseline and leaves omitted work unresolved", () => {
  const first = sessionInsight({ text: "Summary: First\nNext step: Review delivery" });
  const second = sessionInsight({ text: "Summary: Second\nNext step: Test in Chrome" });
  let rows = [];
  for (const [i, insight] of [first, second, second].entries()) {
    rows = mergeSessionRows(rows, [{ id: "one", stamp: i + 1, order: i + 1, last: replySnapshot(insight, i + 1) }]);
  }
  assert.equal(rows[0].prior.stamp, 1);
  const diff = replyChanges(rows[0].prior, second);
  assert.deepEqual([...diff.omitted], ["Review delivery"]);
  assert.deepEqual([...diff.added], ["Test in Chrome"]);
});

test("a missing date is distinguished from unchanged and explicitly changed dates", () => {
  const prior = replySnapshot(sessionInsight({ text: "Due: 2031-01-01" }));
  for (const [text, omitted, changed] of [["Summary: complete", true, false],
    ["Due: 2031-01-01", false, false], ["Due: 2031-02-01", false, true]]) {
    const diff = replyChanges(prior, sessionInsight({ text }));
    assert.equal(diff.dateOmitted, omitted);
    assert.equal(Boolean(diff.date), changed);
  }
});

test("review time is persisted on the matching DSH link and survives unrelated edits", () => {
  const task = { sessions: [{ id: "one", inboxStamp: 60 }, { id: "two", inboxStamp: 90 }] };
  const input = { sessionId: "one", inboxStamp: 72 };
  const approved = captureFields(input, false, task);
  applyCaptureFields(task, approved, input.sessionId);
  applyCaptureFields(task, captureFields({ notes: "edited" }, false, task));
  assert.deepEqual(task.sessions, [{ id: "one", inboxStamp: 72 }, { id: "two", inboxStamp: 90 }]);
  assert.equal(Object.hasOwn(task, "inboxStamp"), false);
  assert.throws(() => captureFields({ ...input, inboxStamp: 71 }, false, task), { code: "busy" });
});

test("DSH review times reject foreign, inactive, invalid and standalone inputs", () => {
  const task = { sessions: [{ id: "one" }] };
  const input = { sessionId: "one", inboxStamp: 77 };
  for (const change of [{ archived: true }, { status: "done" }, { sessions: [] }]) {
    assert.throws(() => captureFields(input, false, { ...task, ...change }), /invalid-inbox-stamp/);
  }
  for (const inboxStamp of [-1, 0, 1.2, "1", null, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => captureFields({ ...input, inboxStamp }, false, task), /invalid-inbox-stamp/);
  }
  assert.throws(() => captureFields(input, true, task), /invalid-inbox-stamp/);
  assert.throws(() => applyCaptureFields(task, { inboxStamp: 10 }, "other"), /invalid-inbox-stamp/);
  assert.deepEqual(task.sessions, [{ id: "one" }]);
});

test("the title being reviewed can suggest exactly one visible card without switching its destination", () => {
  const task = { id: "t", title: "ＡＢＣＤ 记录", createdAt: "birth", updatedAt: "edit", projectId: "p" };
  const other = { ...task, id: "u", projectId: "q" };
  const archived = { ...task, id: "old", archived: true };
  const completed = { ...task, id: "done", status: "done" };
  const rows = [task, other, archived, completed];
  const proposed = "abcd记录";
  for (const standalone of [false, true]) {
    const choices = sessionTargets(rows, { title: "打开轻应用" }, standalone, "");
    assert.ok(choices.every(item => !item.match));
    const suggest = (visible, title = proposed, project = "p") =>
      suggestedSessionTarget(choices, new Map(visible.map(item => [item.id, item])), title, project);
    assert.equal(suggest(rows), task);
    assert.equal(suggest(rows, "其他记录"), null);
    assert.equal(suggest(rows, proposed, ""), null, "a title tie cannot select a task");
    assert.equal(suggest([other, archived, completed]), null, "a hidden card cannot surface");
    assert.equal(suggest([{ ...task, createdAt: "restored" }]), null);
    assert.equal(suggest([{ ...task, updatedAt: "newer" }]), null);
    assert.equal(suggest([{ ...task, runningSessions: 0 }]), task, "scope uses projected copies of visible cards");
  }
});

test("matching existing tasks only ranks suggestions; confirmation adds a separately tracked source on either host", () => {
  const tasks = [{ id: "other", title: "Unrelated", projectId: "p" }, { id: "fit", title: "ＡＢＣＤ",
    projectId: "p", status: "blocked", captureKey: "old", captureStamp: 95,
    captureLinks: [{ key: "alt", stamp: 2 }] }, { title: "ABCD", archived: true }, { title: "ABCD", status: "done" }];
  const row = { id: "host-id", title: "abcd updated", key: "new", stamp: 4 };
  const options = sessionTargets(tasks, row, true, "p");
  assert.deepEqual(Array.from(options, opt => [opt.task.id, opt.match, opt.count]), [["fit", true, 2], ["other", false, 0]]);
  const draft = sessionDraft({ row, insight: sessionInsight({ title: row.title, text: "Summary: Verify" }) }, "p");
  assert.equal(sessionChange(draft).op, "task.create");
  const chosen = { ...draft, task: tasks[1], status: tasks[1].status };
  const mini = sessionChange(chosen);
  assert.equal(mini.patch.appendCapture, true);
  assert.equal(mini.op, "task.update");
  assert.doesNotMatch(JSON.stringify(mini.payload), /host-id/);
  const native = sessionChange({ ...chosen, row: { ...row, key: null } });
  assert.equal(native.op, "task.captureSession");
  assert.equal(native.payload.sessionId, row.id);
  assert.equal(native.payload.patch.inboxStamp, 4);
  const owner = sessionOwnerLookup(tasks, true);
  assert.equal(owner({ key: "alt" }), tasks[1]);
  assert.equal(sessionWatermark(tasks[1], { key: "alt" }), 2);
  const found = catchupReport([{ id: "a", key: "old", stamp: 90 }, { id: "b", key: "alt", stamp: 4 }], tasks, true, owner);
  assert.deepEqual([...found.ids], ["b"]);
  assert.equal(found.missing, 0);
});

test("a native reply skips the previous tool's steps in structured fields and bilingual notes", () => {
  const row = { id: "a chat", key: "a".repeat(64), stamp: 5 };
  const task = { status: "blocked", nextSteps: ["Check receipt"], notes: "Prior note\n\nNext step\nCheck phone\n\n下一步\n核对平板" };
  const insight = sessionInsight({ title: "Mobile", text: "Summary: Prior note\nNext steps:\nCheck receipt\nCheck phone\n核对平板\nRetest" });
  const draft = sessionDraft({ row, task, insight }, "");
  const next = sessionChange(draft);
  assert.deepEqual([...next.additions], ["下一步\nRetest"]);
  assert.equal(next.patch.notes, task.notes + "\n\n下一步\nRetest");
});

test("neither host writes a credential following an emphasized empty label into task notes", () => {
  for (const key of [null, "a".repeat(64)]) {
    const row = { id: "chat", key, stamp: 15 };
    for (const label of ["**密码：**", "__API key:__", "`access_token:`"]) {
      const text = "进展：甲\n" + label + "\nDEMO_PLACEHOLDER\n下一步：乙";
      const insight = sessionInsight({ text, title: "Review" });
      const { payload } = sessionChange(sessionDraft({ row, insight }));
      assert.equal(payload.notes, "甲\n\n下一步\n乙");
      assert.doesNotMatch(JSON.stringify(payload), /DEMO_PLACEHOLDER/);
    }
  }
});
