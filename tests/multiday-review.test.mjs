import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

const script = new vm.Script(assembleClient({ web: true }) + `
  ;({ dailyBrief, dailyBriefText, scheduledBriefText, projectReviewSnapshot, portfolioReviewSnapshot,
    portfolioGroups, PortfolioReviewBody, taskSignal, briefProjectLabels, reviewCalendar, localDateKey, CHAT_INPUT_LIMIT })`);
const client = lang => script.runInNewContext({
  React: { Component: class {}, createElement(type, props, ...children) { return { type, props, children }; } },
  document: { documentElement: { lang } },
});
const api = client("zh");
// Thursday, January 29 through Wednesday, February 4. No fixed-length day offsets.
const time = (day, hour = 9, minute = 0) => new Date(2026, 0, 29 + day, hour, minute).getTime();
const stamp = (...args) => new Date(time(...args)).toISOString();
const projects = ["private-a", "private-b"].map(id => ({ id, name: "Twin" }));
const card = (id, fields = {}, index = 0) => ({
  id, title: "Same title", projectId: projects[index].id, projectName: projects[index].name,
  status: "in_progress", createdAt: stamp(-30), priority: "P2", notes: "private notes", ...fields,
});
function read(tasks, now = time(6, 12), app = api) {
  const index = new Map(tasks.map(task => [task.id, task]));
  const signals = new Map(tasks.map(task => [task.id, app.taskSignal(task, index, now)]));
  const brief = app.dailyBrief(tasks, signals, now);
  const project = app.projectReviewSnapshot({ scope: "project:private-a", tasks, signals, now });
  const portfolio = app.portfolioReviewSnapshot(app.portfolioGroups(tasks, projects), signals, now);
  return { brief, project, portfolio };
}

test("a week of linked chats, edits, rechecks and delivery decisions agrees across all reviews", () => {
  const chat = card("private-chat", { captureKey: "private-tool", captureStamp: time(-2),
    captureLinks: [{ key: "private-second", stamp: time(0, 0) }, { key: "private-third", stamp: time(0, 22) }],
    sessions: [{ id: "private-session", inboxStamp: time(2, 23, 59) }] });
  const edited = card("private-edited", { lastActivityAt: time(7), dueDate: "2026-02-06",
    history: [{ kind: "edit", by: "user", at: stamp(3, 0), note: "private date change" }] });
  const report = card("private-report", { status: "done", completionBasis: "user", acceptedAt: stamp(5),
    reportedFiles: ["private.txt"], deliverySeries: [{ key: JSON.stringify(["reported", "private.txt"]),
      versions: [{ at: stamp(0), observed: "", decision: "revise", reviewedAt: stamp(1), reviewNote: "private" },
        { at: stamp(3), observed: "", decision: "accepted", reviewedAt: stamp(4) }] }] });
  const stale = card("private-stale", { status: "done", completionBasis: "user",
    acceptedAt: stamp(2), needsAcceptanceReview: true, updatedAt: stamp(6) }, 1);
  const tasks = [chat, chat, edited, report, stale, card("private-old", { lastActivityAt: time(-1, 23, 59) }),
    card("private-future", { lastActivityAt: time(6, 13) }), card("private-hidden", { archived: true, createdAt: stamp(6) })];
  for (const app of [api, client("en")]) {
    const { brief, project, portfolio } = read(tasks, time(6, 12), app);
    assert.deepEqual([project.activeWeek, portfolio.activeWeek, portfolio.acceptedWeek, portfolio.attention], [3, 3, 1, 1]);
    const metrics = day => [day.active, day.accepted, day.passed, day.revise];
    const expected = [[0, 0, 0, 0], [1, 1, 0, 0], [1, 0, 1, 0], [2, 0, 0, 0], [1, 0, 0, 0],
      [1, 0, 0, 1], [2, 0, 0, 0]];
    assert.deepEqual(Array.from(brief.days, day => metrics({ ...day, active: day.rows.length })), expected);
    for (const review of [project, portfolio]) {
      assert.deepEqual(Array.from(review.days, metrics), expected);
      assert.match(review.input, /2026-01-30 1\/0\/0\/1/);
      assert.match(review.input, /2026-02-02 1\/0\/1\/0/);
      assert.doesNotMatch(review.input, /Twin|private|Same title/);
      if (app !== api) assert.doesNotMatch(review.input, /\p{Script=Han}/u);
      assert.ok(review.input.length <= app.CHAT_INPUT_LIMIT);
    }
    const rescanned = tasks.map(task => ({ ...task, updatedAt: stamp(6, 10) })).reverse();
    assert.equal(read(rescanned, time(6, 11), app).portfolio.input, portfolio.input);
  }
});

test("a manual reschedule, reminder, acceptance and return replay over seven dates without duplicate actions", () => {
  const task = card("a", { status: "blocked", dueDate: "2026-01-30", followUpDate: "2026-01-30", history: [] });
  const other = card("b", { dueDate: "2026-02-01" }, 1);
  const labels = [
    ["问题与阻碍"], ["问题与阻碍", "今天到期", "跟进提醒"], [], ["跟进提醒"], ["跟进提醒"], [], ["待核对的结果"],
  ];
  for (let day = 0; day < 7; day++) {
    if (day === 2) {
      Object.assign(task, { status: "in_progress", dueDate: "2026-02-03", followUpDate: "2026-02-01" });
      task.history.push({ kind: "status", from: "blocked", to: "in_progress", by: "user", at: stamp(day, 8) },
        { kind: "edit", by: "user", at: stamp(day, 9), note: "private reschedule" });
    }
    if (day === 5) {
      Object.assign(task, { status: "done", acceptedAt: stamp(day), completionBasis: "user" });
      task.history.push({ kind: "status", action: "accept", from: "in_progress", to: "done", by: "user", at: stamp(day) });
    }
    if (day === 6) {
      task.needsAcceptanceReview = true;
      task.history.push({ kind: "edit", at: stamp(day), by: "user", note: "private criteria" });
    }
    const now = time(day, 12);
    const { brief, project, portfolio } = read([task, other, task], now);
    assert.deepEqual(Array.from(brief.actions.filter(row => row.task.id === "a"), row => [...row.labels]),
      labels[day].length ? [labels[day]] : []);
    assert.deepEqual([brief.due, project.overdue, project.blocked], [Number(day === 1 || day === 3), 0, Number(day < 2)]);
    assert.equal(project.acceptedWeek, Number(day === 5));
    assert.equal(portfolio.acceptedWeek, project.acceptedWeek);
    assert.equal(brief.days.reduce((sum, row) => sum + row.accepted, 0), project.acceptedWeek);
    if (day === 3) assert.deepEqual(Array.from(brief.actions, row => row.task.id), ["b", "a"]);
    for (const past of brief.days.slice(1)) assert.doesNotMatch(api.dailyBriefText(brief, past), /跟进提醒|今天到期|已逾期/);
    const cleared = read([{ ...task, followUpDate: "" }, other], now);
    // Only the current anonymous reason should reach an optional model.
    // It must disappear when cleared, accepted or still in the future.
    for (const [key, value] of Object.entries({ portfolio, project })) {
      assert.equal(value.input.includes("跟进提醒"), labels[day].includes("跟进提醒"));
      assert.doesNotMatch(cleared[key].input, /跟进提醒/);
    }
  }
  const saved = { day: "2026-02-01", at: time(3), active: 0, accepted: 0, passed: 0, revise: 0,
    due: 0, blocked: 0, overdue: 0, review: 0, items: [{ title: "Item", reason: "followup" }] };
  assert.match(api.scheduledBriefText(saved), /跟进提醒 · Item/);
  assert.match(client("en").scheduledBriefText(saved), /Follow-up · Item/);
});

test("a full week of dense activity still leaves space for action references from every sampled project", () => {
  const groups = Array.from({ length: 8 }, (_, i) => ({ id: "private-" + i, dueDate: "2026-02-01", name: "Twin" }));
  const dates = Array.from({ length: 7 }, (_, i) => ({ kind: "edit", by: "user", at: stamp(i) }));
  const tasks = groups.flatMap(({ id }) => Array.from({ length: 2 }, (_, i) => card(id + i, {
    projectId: id, status: "blocked", dueDate: "2026-01-31", history: dates,
    pendingSessions: [{ id: "private", label: "private" }], needsAcceptanceReview: true,
    reportedFiles: ["private-1", "private-2", "private-3"],
    deliverySeries: ["pending", "revise", "changed"].map((state, n) => ({
      key: JSON.stringify(["reported", "private-" + (n + 1)]),
      versions: [{ at: stamp(1), observed: state === "changed" ? "replaced" : "",
        ...(state === "revise" && { decision: "revise", reviewedAt: stamp(2) }) }],
    })),
  })));
  for (const app of [api, client("en")]) {
    const result = app.portfolioReviewSnapshot(app.portfolioGroups(tasks, groups), new Map(), time(6, 12));
    assert.ok(result.input.length <= app.CHAT_INPUT_LIMIT);
    assert.doesNotMatch(result.input, /private|Twin/);
    assert.equal(result.priorities.length, 12);
    assert.equal(new Set(result.priorities.map(item => item.project)).size, 8);
    assert.ok(result.priorities.every(item => result.input.includes(item.label + " · " + item.project + " · ")));
  }
});

test("same-name project keys stay with the project on quiet days and after urgency changes", () => {
  const first = card("a", { createdAt: stamp(5), status: "blocked" });
  const second = card("b", { attention: "waiting_user", createdAt: stamp(6) }, 1);
  const { brief, portfolio } = read([second, first]);
  assert.deepEqual(Array.from(api.briefProjectLabels(projects.slice().reverse())), ["Twin · #2", "Twin · #1"]);
  const reserved = api.briefProjectLabels([...projects, { id: "third", name: "Twin · #1" }]);
  assert.equal(new Set(reserved).size, 3);
  assert.deepEqual(Array.from(portfolio.priorities, row => row.name), ["Twin · #2", "Twin · #1"]);
  const today = api.dailyBriefText(brief, brief.days[0]);
  assert.match(today, /Same title · Twin · #2 · 等你回应/);
  assert.match(today, /Same title · Twin · #1 · 问题与阻碍/);
  assert.match(api.dailyBriefText(brief, brief.days[1]), /Same title · Twin · #1 · 新建任务/);
  assert.doesNotMatch(api.dailyBriefText(brief, brief.days[1]), /#2|问题与阻碍/);
  const swapped = read([{ ...first, attention: "waiting_user" }, { ...second, status: "blocked", attention: "" }]);
  assert.deepEqual(Array.from(swapped.portfolio.priorities, row => row.name), ["Twin · #1", "Twin · #2"]);
});

test("synced sibling actions link to an open follow-up and stay out of the next portfolio sample", () => {
  const source = card("source", { status: "blocked" });
  const other = card("other", {}, 1);
  const follow = { tags: ["review:ai"], relations: [{ type: "parent", taskId: source.id }] };
  const tasks = [source, other, card("open", follow), card("closed", { ...follow, status: "done" })];
  const { portfolio } = read(tasks);
  assert.equal(portfolio.input, read([source, other]).portfolio.input);
  let opened;
  const tree = api.PortfolioReviewBody({ snapshot: portfolio, tasks, onOpen: id => { opened = id; } });
  const nodes = node => node?.children ? [node, ...node.children.flat().flatMap(nodes)] : [];
  const links = nodes(tree).filter(node => node.props?.className?.includes("sk-review-linked"));
  assert.equal(links.length, 1);
  links[0].props.onClick();
  assert.equal(opened, "open");
});

test("a real reply survives a running second session and keeps the latest activity in its project", () => {
  const task = card("a", { runningSessions: 1, pendingSessions: [{ id: "private", label: "private question" }],
    history: ["blocked", "in_progress", "blocked", "in_progress"].map((to, i) => ({
      at: stamp(6, i + 1), kind: "status", by: "user", from: i % 2 ? "blocked" : "in_progress", to,
    })) });
  const { brief, project, portfolio } = read([task, card("b", {}, 1)]);
  assert.deepEqual([brief.actions.length, project.blocked, portfolio.attention], [1, 0, 1]);
  assert.deepEqual([...brief.days[0].projects[0].rows[0].labels], ["等你回应", "移至进行中"]);
  assert.match(project.input, /等你回应/);
  assert.doesNotMatch(project.input + portfolio.input, /private/);
});

test("crossing a skipped local midnight does not shift earlier days by an hour", () => {
  const old = process.env.TZ;
  try {
    process.env.TZ = "America/Santiago";
    const week = api.reviewCalendar(new Date(2026, 8, 8, 12), 7);
    for (const row of week) assert.notEqual(api.localDateKey(row.start - 1), row.day);
  } finally {
    if (old == null) delete process.env.TZ;
    else process.env.TZ = old;
  }
});
