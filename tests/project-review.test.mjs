import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

// Use the actual shared calendar, acceptance, signal and translation helpers.
const code = new vm.Script(assembleClient({ web: true }) +
  "\n;({ projectReviewSnapshot, projectCheckSection, projectCheckSummary, reviewEvidence, taskSignal, " +
  "taskCollectionRows, pendingProgressReview, canAcceptTask, CHAT_INPUT_LIMIT })");
const board = lang => code.runInNewContext({
  React: { Component: class {}, createElement() {} }, document: { documentElement: { lang } },
});
const { projectReviewSnapshot, taskSignal, CHAT_INPUT_LIMIT } = board("zh");
const now = new Date(2026, 2, 10, 16, 20).getTime();
const start = new Date(2026, 2, 4).getTime();
const stamp = at => new Date(at).toISOString();
const card = (id, data = {}) => Object.freeze({
  id, title: "Private " + id, projectId: "one", workspaceId: "dev",
  status: "backlog", priority: "P2", ...data,
});
function review(tasks, options = {}) {
  const index = new Map(tasks.map(task => [task.id, task]));
  const signals = new Map(tasks.map(task => [task.id, taskSignal(task, index, now)]));
  return projectReviewSnapshot({ scope: "project:one", tasks, signals, now, ...options });
}
const ids = result => Array.from(result.priorities, item => item.id);

test("scope is mandatory and can only narrow the supplied inventory", () => {
  const a = card("a"), b = card("b", { projectId: "two" });
  const c = card("c", { workspaceId: "other" });
  const tasks = Object.freeze([a, b, c, a, card("d", { archived: true })]);
  for (const scope of ["", "project:", "project: ", "one", "ws:missing", "unknown:dev"]) {
    assert.equal(review(tasks, { scope }), null);
  }
  assert.equal(review([], { scope: "project:one" }), null);
  assert.deepEqual(ids(review(tasks)), ["a", "c"]);
  assert.deepEqual(ids(review(tasks, { scope: "ws:dev" })), ["a", "b"]);
  assert.deepEqual(ids(review([a], { scope: "ws:dev" })), ["a"]);
  assert.doesNotMatch(review(tasks, { scope: "ws:dev", dueDate: "2026-03-23" }).input, /2026-03-23/);
});

test("the seven local dates count each task once and use the current human receipt", () => {
  const completed = { status: "done", completionBasis: "user", acceptedAt: stamp(start) };
  const result = review([
    card("accepted", { ...completed, createdAt: stamp(now), lastActivityAt: start }),
    card("previous", { ...completed, acceptedAt: stamp(start - 1), updatedAt: stamp(now) }),
    card("changed", { ...completed, needsAcceptanceReview: true }),
    card("manual", { ...completed, history: [{ kind: "status", to: "done", by: "user", at: stamp(now), action: "move" }] }),
    card("session", { status: "done", completionBasis: "session_goal", acceptedAt: stamp(now) }),
    card("legacy", { status: "done", completionBasis: "user",
      history: [{ kind: "status", to: "done", by: "user", at: stamp(now), note: "Accept" }] }),
    card("old", { lastActivityAt: start - 1, updatedAt: stamp(now) }),
    card("active", { lastActivityAt: start }), card("future", { lastActivityAt: now + 1 }),
  ]);
  assert.deepEqual([result.since, result.today], ["2026-03-04", "2026-03-10"]);
  assert.deepEqual([result.total, result.open, result.done, result.accepted, result.acceptedWeek,
    result.activeWeek, result.review], [9, 3, 6, 3, 2, 4, 1]);
});

test("blocking work, deadlines, review and file evidence remain distinct", () => {
  const file = { kind: "deliverable", path: "/private/file.txt" };
  const result = review([
    card("due", { dueDate: "2026-03-10" }),
    card("review", { attention: "acceptance", reportedFiles: ["x.txt", "y.txt"] }),
    card("overdue", { dueDate: "2026-03-08", artifacts: [{ ...file, missing: true }] }),
    card("closed", { status: "done", dueDate: "2025-01-01", artifacts: [{ ...file, kind: "file" }] }),
    card("blocked", { status: "blocked", dueDate: "2026-03-07", artifacts: [file, file] }),
    card("reply", { attention: "waiting_user" }),
    card("issue", { issues: [{ text: "private note" }] }),
    card("dependency", { relations: [{ type: "depends_on", taskId: "missing" }] }),
  ]);
  assert.deepEqual(ids(result).slice(0, 4), ["reply", "blocked", "dependency", "issue"]);
  assert.deepEqual([result.blocked, result.overdue, result.review, result.delivered, result.reported], [3, 2, 1, 1, 1]);
  assert.deepEqual(Array.from(result.priorities.slice(0, 2), row => row.reason), ["等你回应", "问题与阻碍"]);
});

test("a transition is shown only for a recent known status pair ending at the current state", () => {
  const transition = { kind: "status", at: stamp(start), by: "ai", from: "done", to: "in_progress", note: "Private" };
  const moved = (id, fields) => card(id, { status: "in_progress", history: [{ ...transition, ...fields }] });
  const result = review([
    moved("reopened"), moved("old", { at: stamp(start - 1) }),
    moved("stale", { to: "blocked" }), moved("unknown", { from: "Private" }),
  ]);
  assert.equal(result.activeWeek, 1);
  assert.equal(result.input.match(/→/g)?.length, 1);
  assert.match(result.input, /已完成 → 进行中/);
  assert.doesNotMatch(result.input, /Private/);
});

test("the prompt contains no free-form values and the complete local key matches both languages", () => {
  const privateText = "UNTRUSTED confidential text synthetic-private/secrets.txt";
  const tasks = Array.from({ length: 80 }, (_, i) => card("PRIVATE-" + i, {
    title: privateText, priority: privateText, pinned: true, notes: privateText, dueDate: "2026-03-05",
    goal: { text: privateText }, reportedFiles: [privateText], captureKey: privateText,
    issues: [{ text: privateText }], artifacts: [{ kind: "deliverable", name: privateText }],
    lastActivityAt: now, attention: "acceptance",
  }));
  const signals = new Map(tasks.map(task => [task.id, { rank: 0, text: privateText, label: privateText }]));
  for (const lang of ["zh", "en"]) {
    const api = board(lang);
    const result = api.projectReviewSnapshot({ scope: "project:one", tasks, now, signals, dueDate: "2026-03-31" });
    assert.match(result.input, /2026-03-31/);
    assert.doesNotMatch(result.input, /UNTRUSTED|PRIVATE|secrets|confidential/);
    if (lang === "en") assert.doesNotMatch(result.input, /\p{Script=Han}/u);
    assert.equal(result.total, 80);
    assert.equal(result.count, 12);
    assert.ok(result.input.length <= CHAT_INPUT_LIMIT);
    const lines = result.input.split("\n").filter(line => line.startsWith("- "));
    assert.equal(lines.length, result.count);
    result.priorities.forEach(({ number, label, id, title }, i) => {
      assert.equal(number, i + 1);
      assert.equal(label, (lang === "en" ? "Task " : "任务 ") + number);
      assert.ok(lines[i].startsWith("- " + label + " · "));
      assert.equal(title, privateText);
      assert.ok(tasks.some(task => task.id === id));
    });
  }
  const invalid = review([card("bogus", { dueDate: "2026-03-01 " + privateText, status: privateText })],
    { dueDate: "2026-02-31" });
  assert.equal(invalid.overdue, 0);
  assert.doesNotMatch(invalid.input, /UNTRUSTED|2026-02-31/);
});

test("revision is stable across polling and rejects stale dates, scopes, restores and off-list edits", () => {
  const tasks = Array.from({ length: 20 }, (_, i) => card(String(i)));
  const original = review(tasks).version;
  assert.equal(review([...tasks].reverse(), { now: now + 30000 }).version, original);
  assert.notEqual(review(tasks, { now: new Date(2026, 2, 11).getTime() }).version, original);
  assert.notEqual(review(tasks, { scope: "ws:dev" }).version, original);
  assert.notEqual(review(tasks, { dueDate: "2026-04-01" }).version, original);
  assert.notEqual(review([card("0", { createdAt: stamp(start - 1) }), ...tasks.slice(1)]).version, original);
  const numbered = new Set(ids(review(tasks)));
  const omitted = tasks.find(task => !numbered.has(task.id));
  assert.notEqual(review(tasks.map(task => task === omitted ? { ...task, updatedAt: stamp(now) } : task)).version, original);
});

test("a stale waiting flag cannot promote a finished task above active work", () => {
  const result = review([card("old", { status: "done", attention: "waiting_user" }), card("open")]);
  assert.deepEqual(ids(result), ["open", "old"]);
  assert.doesNotMatch(result.input, /等你回应/);
});

test("the local delivery list covers every in-scope task and keeps accepted work with open manual issues", () => {
  const completed = { status: "done", completionBasis: "user", acceptedAt: stamp(start) };
  const recorded = { text: "Private owner issue", source: "manual" };
  const archived = { text: "Old automatic issue", source: "ai", severity: "high" };
  const issues = card("owner", { ...completed, issues: [archived, recorded] });
  const historical = card("history", { ...completed, issues: [archived] });
  const unverified = card("session", { status: "done", completionBasis: "session_todos", acceptedAt: stamp(start) });
  const tasks = [...Array.from({ length: 14 }, (_, i) => card("late-" + i, { dueDate: "2026-03-08" })),
    issues, historical, unverified, issues, card("archived", { archived: true }), card("other", { projectId: "two" })];
  assert.equal(taskSignal(issues, new Map(), now).text, recorded.text);
  assert.equal(taskSignal(historical, new Map(), now), null);
  const data = review(tasks);
  assert.deepEqual([data.checks.length, data.count, data.accepted, data.blocked], [17, 12, 2, 1]);
  assert.ok(!ids(data).includes("session"));
  assert.deepEqual(Array.from(data.checks.filter(row => row.unaccepted), row => row.id), ["session"]);
  const owner = data.checks.find(row => row.id === "owner");
  assert.equal(owner.acceptedOn, "2026-03-04");
  assert.equal(owner.manualIssues, 1);
  const api = board("zh");
  assert.equal(api.projectCheckSection(owner, "blocked"), "issues");
  assert.equal(api.projectCheckSection(owner, "accepted"), "trace");
  assert.match(api.projectCheckSummary(owner), /已人工验收.*未解决的手动问题 1/);
  assert.match(api.projectCheckSummary(data.checks.find(row => row.id === "session")), /会话已完成，未经人工验收/);
  assert.doesNotMatch(JSON.stringify(data), /Private owner issue|Old automatic issue/);
  const renamed = tasks.map(task => task === unverified ? { ...task, title: "Another output" } : task);
  assert.equal(review(renamed).input, data.input);
  assert.notEqual(review(renamed).version, data.version);
});

test("the attention group and bulk list agree after a move, without turning verification into bulk eligibility", () => {
  const api = board("zh");
  const context = { primarySessionId: "source", sessionContext: { sessionId: "source", verificationPending: true } };
  const moved = card("moved", { ...context, status: "in_progress", attention: null });
  const done = card("done", { ...context, status: "done", completionBasis: "user" });
  const tasks = [moved, done, { ...done, id: "accepted", acceptedAt: stamp(now) },
    { ...done, id: "former", primarySessionId: null, sessions: [{ id: "current" }, { id: "source" }] },
    { ...done, id: "old", primarySessionId: "current" }, { ...done, id: "archived", archived: true }];
  const signals = new Map(tasks.map(task => [task.id, taskSignal(task, new Map(), now)]).filter(([, signal]) => signal));
  assert.deepEqual([...signals.keys()], ["moved", "done"]);
  assert.deepEqual([...signals.values()].map(signal => signal.label), ["待验证", "待验证"]);
  const list = api.taskCollectionRows(tasks, "list", "review", signals, now);
  assert.deepEqual(Array.from(list.rows, task => task.id).sort(), ["done", "moved"]);
  assert.ok(list.rows.every(api.pendingProgressReview));
  assert.equal(api.canAcceptTask(done), true, "individual confirmation remains available");
  assert.equal(api.pendingProgressReview({ ...done, primarySessionId: null, sessions: [] }).label, "待验证");
  assert.equal(api.pendingProgressReview({ ...moved, primarySessionId: null, sessions: [{ id: "source" }] }).label, "待验证");
  assert.equal(review(tasks).review, 2);
  assert.equal(review(tasks).accepted, 1);
});

test("only an approved current version permits a separate acceptance without other evidence", () => {
  const api = board("zh");
  const file = "private-output.pdf";
  const revision = { id: "v1", observed: "", decision: "accepted", note: "Private version" };
  const key = JSON.stringify(["reported", file]);
  const raw = card("map", { status: "in_progress", reportedFiles: [file] });
  const approved = { ...raw, deliverySeries: [{ key, versions: [revision] }] };
  const retired = { ...approved, reportedFiles: [] };
  const changed = { ...raw, deliverySeries: [{ key, versions: [{ ...revision, observed: "changed" }] }] };
  const superseded = { ...raw, deliverySeries: [{ key, versions: [revision, { id: "v2", observed: "" }] }] };
  assert.ok(api.canAcceptTask(approved));
  assert.equal(api.canAcceptTask(approved, undefined, false), false, "no new bulk or quick acceptance");
  for (const item of [raw, retired, changed, superseded, { ...approved, runningSessions: 1 },
    { ...approved, pendingSessions: [{}] }, { ...approved, archived: true }]) assert.equal(api.canAcceptTask(item), false);
  for (const item of [raw, approved, retired, changed, superseded]) {
    const data = review([item]);
    assert.equal(data.accepted, 0);
    assert.doesNotMatch(JSON.stringify(data), /private-output|Private version/);
  }
  assert.ok(review([retired]).checks[0].retired);
  assert.equal(review([changed]).checks[0].versions.changed, 1);
  assert.equal(api.projectCheckSection(review([superseded]).checks[0], "all"), "versions");
  const hidden = review([api.reviewEvidence(approved, ["codex"])]).checks[0];
  assert.equal(hidden.versions.accepted, 0);
  assert.ok(!hidden.retired && !hidden.reported);
  const artifact = { kind: "deliverable", path: "report.pdf", time: 1 };
  const missing = review([{ ...raw, artifacts: [artifact, { ...artifact, missing: true, time: 2 }] }]);
  assert.equal(missing.delivered, 0);
  assert.ok(missing.checks[0].missing);
  const restored = review([{ ...raw, artifacts: [{ ...artifact, missing: true }, { ...artifact, time: 2 }] }]);
  assert.equal(restored.delivered, 1);
  assert.equal(restored.checks[0].missing, false);
  assert.equal(api.projectCheckSection(restored.checks[0], "reported"), "references");
});

test("a restored title changes the local task key but not the anonymous prompt", () => {
  const original = review([card("one")]);
  const restored = review([card("one", { title: "Another card" })]);
  assert.equal(original.input, restored.input);
  assert.notEqual(original.version, restored.version);
});

// Advance a suspended view's clock independently of the timer and polls.
function reviewDialog({ fetch, lang = "zh", context } = {}) {
  let clock = now, index, called = 0, signal, alert;
  const slots = [], reply = Promise.withResolvers();
  const React = {
    Component: class {},
    createElement(type, props, ...children) { return { type, props, children }; },
    useRef(value) { return slots[index++] ||= { current: value }; },
    useState(value) {
      const n = index++;
      if (!(n in slots)) slots[n] = value;
      return [slots[n], next => { slots[n] = next; }];
    },
    useEffect() {},
    useLayoutEffect(effect) { effect(); },
  };
  const modal = vm.runInNewContext(assembleClient({ web: true }) +
    "\n;useDialogFocus = useBodyScrollLock = () => {}; ProjectReviewModal", {
    React, AbortController, URL, TextDecoder, fetch,
    document: { documentElement: { lang }, baseURI: "https://fixture.invalid/" },
    Date: class extends Date { static now() { return clock; } },
    setTimeout() {}, clearTimeout() {},
  });
  const snapshot = review([card("a")]);
  const project = context?.projects[0];
  const route = fetch && { ok: true, provider: "offline", model: "example" };
  const host = { standalone: !fetch, reviewProject(input, child) {
    assert.equal(input, snapshot.input);
    called++;
    signal = child;
    return reply.promise;
  } };
  const nodes = item => item?.children ? [item, ...item.children.flatMap(nodes)] : [];
  const render = (current = snapshot) => {
    index = 0;
    const all = nodes(modal({ snapshot, current, host, route, board: context, project, tasks: context?.tasks }));
    alert = all.find(node => node.props?.role === "alert")?.children.join("");
    const button = name => all.find(node => node.type === "button" && node.children[0] === name)?.props.onClick;
    button.pick = all.find(node => node.type?.name === "ProjectReviewMemories")?.props.onPick;
    return button;
  };
  if (project) render().pick({ id: project.id, revision: project.updatedAt, items: [project.memories[0]] });
  render()(lang === "zh" ? "预览 AI 复盘" : "Preview AI review")();
  const submit = render()(lang === "zh" ? "确认发送并复盘" : "Send and review");
  return { submit, render, reply, nextDay() { clock += 86400000; }, get signal() { return signal; },
    get alert() { return alert; }, calls: () => called };
}

test("DSH project reviews localize only typed recovery advice, keep the local outline and never resend partial replies", async () => {
  for (const [lang, kind, action] of [
    ["zh", "credential", /DSH 设置 → 模型/], ["zh", "sign-in", /重新登录 DeepSeek/],
    ["en", "quota", /provider.*quota/], ["en", "rate-limit", /switch models/],
    ["en", "context", /Shorten the text/], ["zh", "model", /重新选择模型/],
    ["zh", "upgrade", /升级 DSH/], ["zh", "timeout", /模型请求超时/],
    ["zh", "denied", /没有收到完整复盘/], ["zh", undefined, /没有收到完整复盘/],
  ]) {
    let calls = 0;
    const session = reviewDialog({ lang, fetch: async () => {
      calls++;
      const frames = [{ type: "start", model: "example" }, { type: "delta", text: "private partial" },
        { type: "error", failureKind: kind, message: "private provider diagnostics" }];
      return new Response(frames.map(JSON.stringify).join("\n") + "\n", { headers: { "content-type": "application/x-ndjson" } });
    } });
    await session.submit();
    await session.submit();
    const button = session.render();
    assert.ok(button(lang === "zh" ? "复制提纲" : "Copy outline"));
    assert.equal(button(lang === "zh" ? "复制复盘" : "Copy review"), undefined);
    assert.match(session.alert, action);
    assert.match(session.alert, /可能已计费|Charges may apply/);
    assert.doesNotMatch(session.alert, /private|未发送给模型|Nothing was sent/);
    assert.equal(calls, 1);
  }
});

test("a review denied by the host retains local results without a billing warning or another call", async () => {
  const session = reviewDialog();
  const pending = session.submit();
  session.reply.reject({ code: "AGENT_NOT_STARTED", reason: "PERMISSION_DENIED" });
  await pending;
  await session.submit();
  assert.equal(session.render()("复制复盘"), undefined);
  assert.match(session.alert, /未发送给模型/);
  assert.doesNotMatch(session.alert, /计费/);
  assert.equal(session.calls(), 1);
});

test("an expired preview never sends and a late reply cannot be copied after midnight", async () => {
  const stale = reviewDialog();
  stale.nextDay();
  await stale.submit();
  assert.equal(stale.calls(), 0);
  assert.equal(stale.render()("确认发送并复盘"), undefined);
  const pending = reviewDialog();
  const run = pending.submit();
  await Promise.resolve();
  assert.equal(pending.calls(), 1);
  pending.nextDay();
  pending.reply.resolve("Late result");
  await run;
  assert.equal(pending.render()("复制复盘"), undefined);
});

test("a replaced scope invalidates even a completed answer and cannot revive it", async () => {
  const session = reviewDialog();
  const run = session.submit();
  session.reply.resolve("Current result");
  await run;
  assert.ok(session.render()("复制复盘"));
  assert.equal(session.render(null)("复制复盘"), undefined);
  assert.equal(session.render()("复制复盘"), undefined);
});

test("a scope change cancels the active review and discards a non-cooperative host's late reply", async () => {
  const session = reviewDialog();
  const run = session.submit();
  await Promise.resolve();
  assert.equal(session.signal.aborted, false);
  session.render(null);
  assert.equal(session.signal.aborted, true);
  session.reply.resolve("Late after cancellation");
  await run;
  assert.equal(session.render()("复制复盘"), undefined);
  assert.equal(session.calls(), 1);
});

test("repeated model headings and copied inputs keep the local review without another call", async () => {
  for (const text of ["### 项目概述\n" + "#### 项目快照\n\n".repeat(6),
    "### T1\n" + "- **任务状态**: 待核对\n".repeat(4), review([card("a")]).input]) {
    const dialog = reviewDialog();
    const pending = dialog.submit();
    dialog.reply.resolve(text);
    await pending;
    const action = dialog.render();
    assert.equal(action("复制复盘"), undefined);
    assert.equal(typeof action("复制提纲"), "function");
    assert.equal(action("确认发送并复盘"), undefined);
    assert.equal(dialog.calls(), 1);
  }
});

test("open manual step counts are distinct from acceptance and raw checklist text never enters a review", () => {
  const step = { source: "manual", text: "Private manual step", done: false };
  const open = card("visible", { subtasks: [step, { ...step, done: true }, { ...step, done: true, source: "ai" },
    { ...step, source: "todo" }, { ...step, source: undefined }, { ...step, done: "unknown" }, { ...step, text: "" }] });
  const tasks = [open, card("done", { status: "done", subtasks: [step] }),
    card("foreign", { projectId: "elsewhere", subtasks: [step] }), card("hidden", { archived: true, subtasks: [step] }),
    card("legacy", { milestones: [step] })];
  for (const lang of ["zh", "en"]) {
    const api = board(lang);
    const facts = api.projectReviewSnapshot({ scope: "project:one", tasks, now });
    assert.match(facts.stepSummary, /1\/2/);
    assert.match(facts.priorities.find(row => row.id === open.id).checklist, /1\/2/);
    assert.ok(facts.input.includes(facts.stepSummary));
    assert.doesNotMatch(facts.input, /Private|unknown/);
    if (lang === "en") assert.doesNotMatch(facts.input, /\p{Script=Han}/u);
    assert.equal(facts.done, 1);
    assert.equal(facts.accepted, 0);
  }
  const checked = review([{ ...open, subtasks: [{ ...step, done: true }] }]);
  assert.equal(checked.done, 0);
  assert.equal(checked.accepted, 0);
  assert.match(checked.stepSummary, /1\/1/);
  assert.notEqual(checked.version, review([{ ...open, subtasks: [step] }]).version);
  assert.equal(review([card("none")]).stepSummary, "");
});

test("a review with memory verifies its board and selected evidence before and after generation", async () => {
  for (const change of ["board", "source", "none"]) {
    const task = card("a", { createdAt: "created", updatedAt: "revision" });
    const memory = { id: "one-note", text: "Choose matte stock", kind: "decision", createdAt: "a", updatedAt: "b",
      source: { taskId: task.id, createdAt: task.createdAt, updatedAt: task.updatedAt } };
    const context = { storage: { boardId: "original" }, tasks: [task],
      projects: [{ id: task.projectId, updatedAt: "checked", memories: [memory] }] };
    let reads = 0, sent = 0;
    const session = reviewDialog({ context, fetch: async (url, options) => {
      if (url.pathname.endsWith("/state")) {
        const fresh = structuredClone(context);
        reads++;
        if (change === "board") fresh.storage.boardId = "different";
        if (change === "source" && reads === 2) fresh.tasks[0].updatedAt = "later";
        return Response.json(fresh);
      }
      assert.ok(url.pathname.endsWith("/chat"));
      const { input } = JSON.parse(options.body);
      assert.match(input, /Choose matte stock/);
      assert.doesNotMatch(input, /Private|one-note|revision/);
      sent++;
      const frames = [{ type: "start", model: "example" }, { type: "delta", text: "Inspect the print." }, { type: "done" }];
      return new Response(frames.map(JSON.stringify).join("\n") + "\n", { headers: { "content-type": "application/x-ndjson" } });
    } });
    await session.submit();
    assert.equal(sent, change === "board" ? 0 : 1);
    assert.equal(reads, change === "board" ? 1 : 2);
    assert.equal(!!session.render()("复制复盘"), change === "none");
  }
});
