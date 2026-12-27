import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

const script = new vm.Script(assembleClient({ web: true }) +
  "\n;({ createBriefSummary, briefSettingsDraft, dailyBrief, dailyBriefText, scheduledBriefText, briefScheduleSummary, projectReviewSnapshot, localDateKey, reviewCalendar })");
const load = lang => script.runInNewContext({ React: { Component: class {}, createElement() {} },
  document: { documentElement: { lang } } });
const api = load("zh");
const now = new Date(2026, 2, 10, 12).getTime();
const stamp = (n = 0, h = 9) => new Date(2026, 2, 10 - n, h).toISOString();
const card = (id, fields) => ({ id, title: id, status: "in_progress", projectId: "P", ...fields });
const brief = (...tasks) => api.dailyBrief(tasks, new Map(), now);

test("schedule comparisons show the retained time when off and both disclosure choices", () => {
  const summary = load("en").briefScheduleSummary;
  const settings = { enabled: false, time: "08:34", includeTitles: true, includeProjectNames: true };
  assert.equal(summary(settings), "Off · 08:34 · Task titles and project names");
  assert.equal(api.briefScheduleSummary({ ...settings, includeProjectNames: false }), "未启用 · 08:34 · 仅含任务标题");
  assert.equal(summary({ ...settings, enabled: true, includeTitles: false }), "Daily at 08:34 · No task titles or project names");
  assert.match(api.briefScheduleSummary({ ...settings, enabled: true, time: "" }), /未设置时间/);
});

test("calendar uses local midnights even on daylight saving transitions", () => {
  for (const anchor of [now, new Date(2026, 10, 2, 13)]) {
    const days = api.reviewCalendar(anchor, 7);
    assert.equal(days.length, 7);
    assert.equal(new Set(days.map(day => day.day)).size, 7);
    for (const item of days) {
      assert.equal(new Date(item.start).getHours(), 0);
      assert.notEqual(api.localDateKey(item.start - 1), item.day);
    }
  }
  const task = card("yesterday", { createdAt: stamp(1, 23) });
  assert.equal(api.dailyBrief([task], new Map(), new Date(2026, 2, 10).getTime()).days[1].rows.length, 1);
});

test("each task counts once per day and editing a revision alone cannot manufacture progress", () => {
  const a = card("A", { createdAt: stamp(6), lastActivityAt: now,
    history: [{ at: stamp(1), kind: "status", from: "backlog", to: "in_progress" }],
    captureKey: "a", captureStamp: now, captureLinks: [{ key: "b", stamp: now - 100 }],
    sessions: [{ id: "s", inboxStamp: now - 50 }] });
  const b = brief(a, a, card("edited", { updatedAt: stamp() }), card("archived", { archived: true, createdAt: stamp() }),
    card("future", { lastActivityAt: now + 1 }), card("past", { createdAt: stamp(7) }));
  assert.deepEqual(Array.from(b.days, d => d.rows.length), [1, 1, 0, 0, 0, 0, 1]);
  assert.deepEqual([...b.days[0].rows[0].labels], ["会话进展"]);
});

test("task acceptance, file decisions and moving to done remain independent", () => {
  const series = [{ key: JSON.stringify(["reported", "out.pdf"]), versions: [
    { at: stamp(2), decision: "revise", reviewedAt: stamp(1) },
    { at: stamp(), decision: "accepted", reviewedAt: stamp() },
    { at: stamp(), observed: "" },
  ] }];
  const tasks = [card("done", { status: "done", reportedFiles: ["out.pdf"], deliverySeries: series }),
    card("accepted", { status: "done", completionBasis: "user", acceptedAt: stamp(1) }),
    card("obsolete", { status: "done", completionBasis: "user", acceptedAt: stamp(1), needsAcceptanceReview: true })];
  const b = brief(...tasks);
  assert.equal(b.days[0].accepted, 0);
  assert.equal(b.days[0].passed, 1);
  assert.equal(b.days[1].accepted, 1);
  assert.equal(b.days[1].revise, 1);
  assert.equal(b.actions.length, 2);
  assert.ok(b.actions.find(row => row.task.id === "done").labels.includes("版本待验收"));
  const review = api.projectReviewSnapshot({ scope: "project:P", tasks, now });
  assert.equal(review.versions.pending, 1);
  assert.equal(review.versions.accepted, 0);
  assert.equal(review.accepted, 1);
  assert.equal(review.activeWeek, 2);
});

test("historical briefs do not leak today's queue, raw task fields, model notes or paths", () => {
  const yesterday = card("old", { title: "One\n- Title", createdAt: stamp(1), notes: "SECRET", projectName: "Team",
    deliverySeries: [{ key: JSON.stringify(["reported", "SECRET"]), name: "SECRET", versions: [{ note: "SECRET", observed: "", at: stamp(1) }] }],
    reportedFiles: ["SECRET"], memories: [{ text: "SECRET" }] });
  const urgent = card("today-only", { status: "blocked", dueDate: "2026-03-10" });
  const b = brief(urgent, yesterday);
  assert.equal(b.due, 1);
  assert.equal(b.actions.length, 2); // Today’s blocker and the unresolved version from yesterday.
  assert.match(api.dailyBriefText(b, b.days[0]), /today-only/);
  const output = api.dailyBriefText(b, b.days[1]);
  assert.match(output, /One - Title · Team/);
  assert.doesNotMatch(output, /today-only|SECRET|今天先处理/);
  const input = api.projectReviewSnapshot({ scope: "project:P", tasks: [yesterday], now }).input;
  assert.doesNotMatch(input, /SECRET|Team|One/);
  assert.match(input, /版本待验收/);
});

test("English brief caps detail and includes an explicit omitted count", () => {
  const en = load("en");
  const items = Array.from({ length: 20 }, (_, i) => card("item " + i, { createdAt: stamp() }));
  const b = en.dailyBrief(items, new Map(), now);
  const text = en.dailyBriefText(b, b.days[0]);
  assert.equal(text.split("\n").filter(line => line.startsWith("- ")).length, 12);
  assert.match(text, /8 more not shown/);
  assert.doesNotMatch(text, /\p{Script=Han}/u);
});

test("today's activity is listed once alongside its action while historical records and totals stay intact", () => {
  const active = card("Active", { status: "blocked", createdAt: stamp(1), lastActivityAt: now });
  const other = card("Ordinary", { createdAt: stamp() });
  const pending = card("Pending", { dueDate: "2026-03-10" });
  const b = brief(active, other, pending);
  const [today, yesterday] = b.days;
  assert.equal(today.rows.length, 2);
  assert.equal(today.projects[0].active, 2);
  assert.equal(today.projects[0].attention, 2);
  assert.deepEqual(Array.from(today.priorities, row => row.task.id), ["Active", "Pending"]);
  assert.deepEqual(Array.from(today.otherActivity, row => row.task.id), ["Ordinary"]);
  const text = api.dailyBriefText(b, today);
  assert.equal(text.match(/Active/g).length, 1);
  assert.match(text, /Active.*问题与阻碍.*有活动/);
  assert.match(text, /其他动态\n- Ordinary/);
  assert.match(api.dailyBriefText(b, yesterday), /当天动态\n- Active.*新建任务/);
});

test("project drill-down separates identical names, retains all version events and ranks urgent work once", () => {
  const reply = card("answer", { projectId: "B", projectName: "Twin", attention: "waiting_user" });
  const b = brief(
    card("version", { projectName: "Twin", status: "blocked", createdAt: stamp(), deliverySeries: [{ versions: [
      { at: stamp(1), decision: "revise", reviewedAt: stamp() },
      { at: stamp(), decision: "accepted", reviewedAt: stamp() },
    ] }] }),
    reply, reply,
    card("done", { status: "done", projectId: null, completionBasis: "user", acceptedAt: stamp() }),
    card("hidden", { archived: true, projectId: "hidden", createdAt: stamp() }));
  const [day, yesterday] = b.days;
  assert.deepEqual(Array.from(day.projects, g => [g.id, g.active, g.attention, g.passed, g.revise, g.accepted]), [
    ["B", 0, 1, 0, 0, 0], ["P", 1, 1, 1, 1, 0], [null, 1, 0, 0, 0, 1],
  ]);
  assert.equal(day.projects[1].rows.length, 1);
  assert.equal(yesterday.projects.length, 1);
  const text = api.dailyBriefText(b, day);
  assert.match(text, /Twin · #1.*等你回应/);
  assert.match(text, /Twin · #2.*版本通过 1 个 · 退修 1 个/);
  assert.doesNotMatch(api.dailyBriefText(b, yesterday), /等你回应|待处理|问题与阻碍|answer/);
});

test("anonymous project names, action reasons and omissions render in both languages without task IDs", () => {
  const row = { day: "2026-03-10", at: now, active: 3, accepted: 0, passed: 0, revise: 0,
    due: 0, blocked: 1, overdue: 0, review: 0, items: [], projectNames: false, moreProjects: 2,
    projects: [{ name: "", active: 1, attention: 1, reason: "blocked" }] };
  assert.match(api.scheduledBriefText(row), /项目组 1.*问题与阻碍/);
  assert.match(api.scheduledBriefText(row), /另有 2 组未列出/);
  const text = load("en").scheduledBriefText(row);
  assert.match(text, /Project group 1/);
  assert.doesNotMatch(text, /undefined|\p{Script=Han}/u);
});

test("a missing or replaced source keeps history but cannot count as an approved current output", () => {
  const task = card("A", { deliverySeries: [{
    key: JSON.stringify(["host", ["s", "out.pdf"]]), name: "out.pdf",
    versions: [{ observed: JSON.stringify(["s", 1, 5]), at: stamp(2), decision: "accepted", reviewedAt: stamp(1) }],
  }] });
  const review = task => api.projectReviewSnapshot({ scope: "project:P", tasks: [task], now });
  assert.equal(review(task).versions.accepted, 0);
  assert.equal(brief(task).days[1].passed, 1);
  const changed = card("B", { ...task, artifacts: [{ sessionId: "s", path: "out.pdf", kind: "deliverable", seq: 2, time: 10 }] });
  assert.equal(review(changed).versions.changed, 1);
  assert.equal(review(changed).versions.accepted, 0);
  assert.ok(brief(changed).actions[0].versionAction);
});

test("disabling a brief keeps the last saved time without enabling any new disclosure or rebasing a draft", () => {
  const saved = { revision: "fresh", time: "08:15", enabled: true, includeTitles: true, includeProjectNames: false };
  const draft = { revision: "older", time: "", enabled: true, includeTitles: true, includeProjectNames: true };
  const result = api.briefSettingsDraft(saved, draft, { enabled: false });
  assert.deepEqual({ ...result }, { ...saved, revision: "older", enabled: false });
  const revoked = api.briefSettingsDraft(saved, { ...draft, includeTitles: false }, { enabled: false });
  assert.deepEqual([revoked.includeTitles, revoked.includeProjectNames], [false, false]);
  assert.equal(api.briefSettingsDraft(saved, result, { enabled: true }).time, saved.time);
});

test("folded brief matches the seven-day report across query scopes, live signals, edits and midnight", () => {
  const summary = api.createBriefSummary();
  const a = card("a", { dueDate: api.localDateKey(now), createdAt: stamp(1), history: [{ by: "user", at: stamp(1, 7) }] });
  const b = card("b", { status: "blocked", createdAt: stamp(2), lastActivityAt: now });
  const c = card("c", { externalRefs: [{ tool: "pi", at: Date.parse(stamp(1)) }], reviewTools: ["claude"] });
  const signals = new Map();
  const check = (tasks, time = now) => {
    const full = api.dailyBrief(tasks, signals, time);
    assert.deepEqual({ ...summary(tasks, signals, time) },
      { yesterday: full.days[1].rows.length, due: full.due, actions: full.actions.length });
  };
  check([a, b, c, a, card("hidden", { archived: true, status: "blocked" })]);
  check([c]);
  signals.set(c.id, { rank: 0, kind: "waiting_user" });
  check([c, b]);
  signals.clear();
  check([c, b, a]);
  check([{ ...a, dueDate: "", createdAt: stamp(6), history: [] }, { ...c, reviewTools: ["pi"] }]);
  check([a, b, c], new Date(2026, 2, 11, 0, 1).getTime());
  check([]);
});

test("a second search over unchanged cards does not traverse their histories again", () => {
  let reads = 0;
  const item = card("reuse");
  Object.defineProperty(item, "history", { get() { reads++; return []; } });
  const summary = api.createBriefSummary();
  summary([item], new Map(), now);
  const first = reads;
  assert.ok(first > 0);
  summary([card("another"), item], new Map(), now + 5000);
  assert.equal(reads, first);
});
