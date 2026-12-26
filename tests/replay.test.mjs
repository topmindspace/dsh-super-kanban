import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";
import { replay, scoreVerdicts } from "../scripts/replay.mjs";
import { inferStatus } from "../server/analyzer-rules.mjs";
import { createSessionInsights } from "../server/session-insights.mjs";

test("the scorer counts crossed, missed and spurious verdicts and reports empty denominators", () => {
  const rows = [
    { expected: "done", actual: "done" },
    { expected: "done", actual: "missing" },
    { expected: "in_progress", actual: "done" },
    { expected: "blocked", actual: "in_progress" },
  ];
  const { accuracy, classes, errors } = scoreVerdicts(rows);
  assert.equal(accuracy, 0.25);
  assert.deepEqual(errors, rows.slice(1));
  assert.deepEqual(classes.done, { tp: 1, fp: 1, fn: 1, precision: 0.5, recall: 0.5 });
  assert.deepEqual(classes.blocked, { tp: 0, fp: 0, fn: 1, precision: null, recall: 0 });
  assert.equal(classes.waiting_user.recall, null);
});

test("four weeks replay identically across fresh isolated boards, without reading the caller's DSH home", async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kanban-replay-sentinel-"));
  const previous = process.env.DSH_HOME;
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    fs.rmSync(home, { recursive: true, force: true });
  });
  process.env.DSH_HOME = home;
  const attempts = [];
  for (const method of ["readFileSync", "readdirSync", "openSync"]) {
    const original = fs[method];
    t.mock.method(fs, method, function (file, ...args) {
      if (String(file).startsWith(home)) attempts.push(method);
      return original.call(this, file, ...args);
    });
  }
  t.mock.method(globalThis, "fetch", () => { attempts.push("fetch"); throw new Error("offline"); });
  const first = await replay();
  assert.equal(process.env.DSH_HOME, home);
  assert.deepEqual(await replay(), first);
  assert.deepEqual(attempts, []);
  assert.equal(first.days, 28);
  assert.equal(first.projects, 3);
  assert.equal(first.reports, 12);
  assert.equal(first.rescans, 4);
  assert.equal(first.retries, 24);
  assert.equal(first.simulatedModelCalls, 72);
  assert.equal(first.assessment.samples, 84);
  assert.deepEqual(first.assessment.errors, []);
  for (const result of Object.values(first.assessment.classes)) {
    assert.ok(result.tp > 0);
    assert.equal(result.fp + result.fn, 0);
  }
  assert.deepEqual(first.handoff, { returns: 28, wrong: 0, missed: 0, controls: 84, falseSuggestions: 0,
    wrongWrites: 0, staleRejected: 28, repeatsDetected: 28 });
  assert.equal(first.extraCards, 0);
  assert.deepEqual(first.failures, []);
  assert.equal(first.ok, true);
  assert.doesNotMatch(JSON.stringify(first), /kanban-card-write|north-launch|Checked route marker/);
});

const { replySignals, sessionInsight, refineSessionInsight } = createSessionInsights(key => key);

test("runner separators, elapsed times and platform caveats override a checked plan in scans and previews", () => {
  function check(text, ready) {
    const decision = inferStatus({
      users: [{ seq: 1, text: "Verify this build." }], turnStarts: [{ seq: 2 }],
      todoSnapshots: [{ seq: 3, todos: [{ content: "Build", status: "completed" }] }],
      assistants: [{ seq: 4, text }], lastTurnEnd: { seq: 5, kind: "completed" },
      lastActivityAt: Date.now(), deliverables: [],
    });
    assert.equal(decision.verificationPending, !ready, text);
    assert.equal(decision.status, ready ? "done" : "in_progress", text);
    assert.equal(decision.completionBasis, ready ? "session_todos" : null, text);
    const draft = sessionInsight({ text });
    assert.equal(draft.review, ready, text);
    if (!ready) assert.equal(refineSessionInsight(draft, '{"summary":"Ready to ship"}').summary, draft.summary, text);
  }
  for (const text of [
    "Delivered. Tests: 1 failed | 15 passed (16).",
    "Delivered. Tests: 15 passed, 1 failed in 0.3s.",
    "Delivered. Test Suites: 17 passed | 2 skipped in 75 ms.",
    "Delivered. Tests: 20 passed; 3 failed in 2 seconds.",
    "已交付。测试：通过 15 项；失败 1 项。",
    "已交付。测试结果：通过 4 项｜1 项未通过（5 项）。",
    "已交付。暂未进行 Windows 测试。",
    "已交付。尚未在 Windows 11 上验证。",
    "已交付。未执行 macOS 回归测试。",
    "Delivered. I did not run the Linux tests.",
    "Delivered. No Windows tests were run.",
  ]) check(text, false);
  for (const text of [
    "Delivered. Tests: 15 passed | 0 failed in 0.3s.",
    "Delivered. Tests failed: 0 | 15 passed (15).",
    "Delivered. Tests: 15 passed; 1 failed deployment was repaired.",
    "Delivered. Previously tests: 1 failed | 15 passed (16). All tests passed.",
    "已交付。测试：通过 15 项；失败 0 项。",
    "已交付。Windows 测试已通过。",
    "已交付。没有 Windows 测试失败。",
    "Delivered. No Windows 11 tests failed.",
    "Delivered. 0 Linux tests were skipped.",
    "已交付。已修改说明“暂未进行 Windows 测试”。",
  ]) check(text, true);
});

test("numbered test reports keep a nonzero failure or skip even after passes and a proposed rewrite", () => {
  for (const text of ["Tests: 200 passed, 10 failed.", "Test suites: 13 passed, 1 skipped.",
    "Test failures: 12.", "测试统计：共 102 项，失败 10 项。", "测试失败：0 项，跳过：1 项。",
    "回归测试：20 项通过，1 项未通过。", "尚未在手机上做 UI 测试。"]) {
    const source = "Delivered. " + text;
    assert.equal(replySignals(source).verification, false, text);
    const original = sessionInsight({ text: source });
    assert.equal(original.review, false, text);
    assert.equal(refineSessionInsight(original, '{"summary":"Ready to ship"}').summary, original.summary, text);
  }
  for (const text of ["Tests failed: 0.", "Tests: 40 passed, 0 failed, 0 skipped.",
    "Tests passed: 10, failed: 0", "测试：通过 32 项，失败 0 项。", "测试失败：0 项。",
    "Fixed 3 failed tests.", "已修复 2 项失败测试。", "Ran tests against 3 failed deployments.",
    "Previously tests: 7 failed. All tests passed.", 'Updated label “Test Suites: 2 failed”.']) {
    assert.notEqual(replySignals(text).verification, false, text);
    assert.equal(sessionInsight({ text: "Delivered. " + text }).review, true, text);
  }
});

test("resolved permissions do not hide another blocker or a pending owner decision", () => {
  for (const text of ["已解决权限不足问题。", "The permission denied issue is fixed.", "I've resolved the permission denied error."])
    assert.equal(replySignals(text).blocked, false, text);
  for (const text of ["I haven't fixed the permission denied error.", "I can’t proceed until access is restored.",
    "已解决权限不足的问题，但仍然无法继续。", "Resolved the permission denied error but I am still blocked."])
    assert.equal(replySignals(text).blocked, true, text);
  for (const text of ["需要你批准。", "Waiting for you to choose an option.", "Please select the region."])
    assert.equal(replySignals(text).waiting, true, text);
  for (const text of ["I am no longer waiting for your decision.", "无需等待批准。"])
    assert.equal(replySignals(text).waiting, false, text);
});

test("conflicting handoffs never promote one card, even after another round, until the owner clarifies", () => {
  const client = vm.runInNewContext(assembleClient({ web: true }) + `
    ;({ historyInsight, turnInsight, turnDestinations, suggestedTurnDestination })`,
    { React: { Component: class {} }, document: { documentElement: { lang: "zh" } } });
  const title = "核对展厅路线", goals = ["检查北门", "检查南门"];
  const tasks = goals.map((text, id) => ({ id, title, goal: { text }, status: "in_progress", createdAt: "c", updatedAt: "u" }));
  const choices = (insight, cards = tasks) => client.turnDestinations(cards, { ...insight, insight }, "");
  const first = { request: "任务：" + title + "\n目标：" + goals[0], reply: "进展：开始核对" };
  const other = { request: "继续", reply: "目标：" + goals[1] + "\n进展：已核对" };
  const next = { request: "继续", reply: "进展：再次检查" };
  for (const item of [
    client.turnInsight({ ...first, reply: other.reply }),
    client.turnInsight({ ...first, reply: "新目标：检查南门\n进展：已检查" }),
    client.historyInsight([first, { ...next, reply: "新目标：检查南门\n进展：已检查" }]),
    client.historyInsight([first, { ...next, reply: "New goal: 检查南门\nSummary: Checked" }, next]),
    client.historyInsight([first, { ...next, reply: "新任务：检查南门\n进展：已检查" }, next]),
    client.historyInsight([first, other, next]),
    client.historyInsight([{ ...first, request: first.request + "\n目标：" + goals[1] }, next]),
    client.historyInsight([{ ...first, request: first.request + "\n任务：其他任务" }, next]),
  ]) {
    for (const cards of [tasks, tasks.slice(1)]) {
      const rows = choices(item, cards);
      assert.equal(rows.length, cards.length);
      assert.equal(client.suggestedTurnDestination(rows), null);
    }
  }
  const clarified = client.historyInsight([first, other, { ...next, request: "新目标：" + goals[1] }]);
  assert.equal(client.suggestedTurnDestination(choices(clarified)), tasks[1]);
  const echo = client.historyInsight([first, { ...next, reply: "目标：" + goals[0] + "。" }]);
  assert.equal(client.suggestedTurnDestination(choices(echo)), tasks[0]);
  // A closed destination should not make another same-title card the
  // winner, even when the remaining card also has identical notes.
  const south = { ...first, request: "任务：" + title + "\n目标：" + goals[1],
    reply: "进展：Checked the last marker of the route" };
  for (const item of [client.turnInsight(south), client.historyInsight([south, next])]) {
    assert.equal(client.suggestedTurnDestination(choices(item)), tasks[1]);
    for (const closed of [{ status: "done" }, { archived: true }]) {
      const north = { ...tasks[0], notes: item.summary };
      const rows = choices(item, [north, { ...tasks[1], ...closed }]);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].task, north);
      assert.equal(rows[0].rank, 0);
      assert.equal(client.suggestedTurnDestination(rows), null);
    }
  }
});
