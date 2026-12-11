import test from "node:test";
import assert from "node:assert/strict";

import { analyzeSessionRules, normalizeAnalysis, resolveAnalysisSeq, titleSimilarity } from "../server/analyzer-rules.mjs";

/** Synthetic parsed session shape accepted by normalizeAnalysis. */
function parsedSession(overrides = {}) {
  return {
    id: "demo-session",
    title: "Demo session title",
    timeBySeq: new Map([
      [12, 1700000000000],
      [13, 1700000060000],
    ]),
    ...overrides,
  };
}

/** Parsed-session shape with a real event timeline for seq recovery tests. */
function timelineSession(overrides = {}) {
  return {
    id: "demo-session",
    title: "Demo session title",
    timeBySeq: new Map([
      [12, 1700000000000],
      [13, 1700000060000],
    ]),
    users: [{ seq: 12, time: 1700000000000, text: "please fix the login flow" }],
    assistants: [{ seq: 13, time: 1700000060000, text: "fixed the login flow and added tests" }],
    toolResults: [],
    todoSnapshots: [],
    deliverables: [],
    errors: [],
    signals: [],
    systemNotices: [],
    ...overrides,
  };
}

test("titleSimilarity normalizes case and punctuation", () => {
  assert.equal(titleSimilarity("Fix Login!", "fix login"), 1);
  assert.equal(titleSimilarity("", ""), 0);
  assert.equal(titleSimilarity(null, undefined), 0);
  assert.equal(titleSimilarity("只有一边", ""), 0);
});

test("titleSimilarity detects substring containment beyond the short threshold", () => {
  const base = "修复插件登录问题";
  assert.equal(titleSimilarity(base, "修复插件登录问题（第二轮）"), 0.9);
  assert.equal(titleSimilarity("短", "短"), 1);
});

test("titleSimilarity scores overlapping Chinese characters with bigram Jaccard", () => {
  const similarity = titleSimilarity("实现用户登录", "实现用户注册");
  assert.ok(similarity > 0.4 && similarity < 0.6, `unexpected similarity: ${similarity}`);
  const digits = titleSimilarity("task 1", "task 2");
  assert.ok(digits > 0.5 && digits < 0.7, `unexpected similarity: ${digits}`);
  assert.ok(titleSimilarity("完全不同的话题", "implement login flow") === 0);
});

test("normalizeAnalysis returns null for unusable payloads", () => {
  assert.equal(normalizeAnalysis(null, parsedSession()), null);
  assert.equal(normalizeAnalysis(undefined, parsedSession()), null);
  assert.equal(normalizeAnalysis("nope", parsedSession()), null);
  assert.equal(normalizeAnalysis({}, parsedSession({ title: "" })), null);
});

test("normalizeAnalysis fills defaults and falls back to the session title", () => {
  const analysis = normalizeAnalysis({}, parsedSession());
  assert.equal(analysis.title, "Demo session title");
  assert.equal(analysis.status, "in_progress");
  assert.equal(analysis.priority, "P2");
  assert.equal(analysis.progress, null);
  assert.equal(analysis.confidence, null, "a missing confidence is not a model estimate");
  assert.equal(analysis.engine, "llm");
  assert.deepEqual(analysis.issues, []);
  assert.deepEqual(analysis.keyFacts, []);
  assert.deepEqual(analysis.subtasks, []);
  assert.deepEqual(analysis.evidence, []);
});

test("normalizeAnalysis validates status, priority and numeric ranges", () => {
  const analysis = normalizeAnalysis(
    { title: "Improve board", status: "weird", priority: "P9", progress: 150, confidence: 2 },
    parsedSession(),
  );
  assert.equal(analysis.status, "in_progress");
  assert.equal(analysis.priority, "P2");
  assert.equal(analysis.progress, 100);
  assert.equal(analysis.confidence, 1);

  const negative = normalizeAnalysis({ title: "Improve board", progress: -10, confidence: 0.876 }, parsedSession());
  assert.equal(negative.progress, 0);
  assert.equal(negative.confidence, 0.88);

  const explicitNull = normalizeAnalysis({ title: "Improve board", progress: null }, parsedSession());
  assert.equal(explicitNull.progress, null);

  const backlog = normalizeAnalysis({ title: "Later", status: "backlog", priority: "P0" }, parsedSession());
  assert.equal(backlog.status, "backlog");
  assert.equal(backlog.priority, "P0");
});

test("normalizeAnalysis clamps text lengths", () => {
  const analysis = normalizeAnalysis(
    { title: "t".repeat(60), goal: "g".repeat(200), reason: "r".repeat(200) },
    parsedSession(),
  );
  assert.equal(analysis.title.length, 40);
  assert.equal(analysis.goalText.length, 100);
  assert.equal(analysis.reason.length, 120);
});

test("normalizeAnalysis trims lists and derives ids", () => {
  const analysis = normalizeAnalysis(
    {
      title: "Board work",
      issues: Array.from({ length: 5 }, (_value, index) => ({ text: `issue ${index}`, severity: "high", seq: 12 })),
      keyFacts: Array.from({ length: 7 }, (_value, index) => ({ text: `fact ${index}`, kind: "status", seq: 12 })),
      subtasks: Array.from({ length: 8 }, (_value, index) => ({ text: `subtask ${index}`, done: index % 2 === 0, seq: 13 })),
      nextSteps: ["step one", "step two", "step three", "step four"],
      tags: ["dev", "dev", "ui", "ai", "docs"],
      evidence: [
        { kind: "user", text: "please fix the login", seq: 12 },
        { kind: "assistant", text: "done", seq: 13 },
        { kind: "invalid-kind", text: "ignored" },
        { kind: "tool", text: "npm test", seq: 12 },
        { kind: "todo", text: "write tests", seq: 13 },
        { kind: "error", text: "failed", seq: 12 },
        { kind: "artifact", text: "docs/index.json", seq: 13 },
      ],
    },
    timelineSession({ assistants:[{seq:13,text:"done"}], toolResults:[{seq:14,text:"npm test"}],
      todoSnapshots:[{seq:15,todos:[{content:"write tests"}]}], errors:[{seq:16,text:"failed"}] }),
  );
  assert.equal(analysis.issues.length, 3);
  assert.equal(analysis.keyFacts.length, 5);
  assert.equal(analysis.subtasks.length, 6);
  assert.equal(analysis.nextSteps.length, 3);
  assert.deepEqual(analysis.tags, ["dev", "ui", "ai", "docs"]);
  assert.equal(analysis.evidence.length, 5);
  assert.ok(analysis.evidence.every((item) => item.kind !== "invalid-kind"));
  assert.equal(analysis.issues[0].severity, "high");
  assert.equal(analysis.issues[0].sessionId, "demo-session");
  assert.match(analysis.issues[0].id, /^i_/);
  assert.match(analysis.keyFacts[0].id, /^k_/);
  assert.match(analysis.subtasks[0].id, /^s_/);
  assert.match(analysis.evidence[0].id, /^e_/);
  assert.equal(analysis.subtasks[0].done, true);
  assert.equal(analysis.subtasks[0].source, "ai");
  assert.equal(analysis.evidence[0].time, 1700000000000);
  assert.equal(analysis.evidence[0].quote.length <= 80, true);
  assert.equal(analysis.evidence[0].sessionTitle, "Demo session title");
});

test("normalizeAnalysis drops empty and malformed entries", () => {
  const analysis = normalizeAnalysis(
    {
      title: "Board work",
      issues: [{ text: "   " }, null, { text: "real issue", severity: "weird" }],
      keyFacts: [{ text: "real fact", kind: "unknown-kind" }],
      evidence: [{ kind: "user", text: "" }, { kind: "assistant", quote: "quoted text" }],
    },
    timelineSession({assistants:[{seq:13,text:"quoted text"}]}),
  );
  assert.equal(analysis.issues.length, 1);
  assert.equal(analysis.issues[0].severity, "medium");
  assert.equal(analysis.keyFacts.length, 1);
  assert.equal(analysis.keyFacts[0].kind, "status");
  assert.equal(analysis.evidence.length, 1);
  assert.equal(analysis.evidence[0].text, "quoted text");
});

test("resolveAnalysisSeq accepts only real timeline seqs", () => {
  const parsed = timelineSession();
  assert.equal(resolveAnalysisSeq(12, "", parsed), 12);
  assert.equal(resolveAnalysisSeq("13", "", parsed), 13);
  assert.equal(resolveAnalysisSeq(12.8, "", parsed), null);
  assert.equal(resolveAnalysisSeq(true, "", { timeBySeq: new Map([[1, 1]]) }), null);
  assert.equal(resolveAnalysisSeq(0, "", parsed), null, "0 is never a valid citation");
  assert.equal(resolveAnalysisSeq(-3, "", parsed), null);
  assert.equal(resolveAnalysisSeq(Number.NaN, "", parsed), null);
  assert.equal(resolveAnalysisSeq(999, "totally unrelated quote", parsed), null);
  // Without a timeline map a positive seq cannot be verified but is still accepted.
  assert.equal(resolveAnalysisSeq(5, "", {}), 5);
});

test("resolveAnalysisSeq recovers a missing seq from exact/contained quotes", () => {
  const parsed = timelineSession();
  assert.equal(resolveAnalysisSeq(999, "please fix the login flow", parsed), 12, "exact quote match");
  assert.equal(resolveAnalysisSeq(undefined, "added tests", parsed), 13, "quote contained in a message");
  assert.equal(resolveAnalysisSeq(0, "the login flow", parsed), 12, "invalid seq recovered by quote");
  assert.equal(resolveAnalysisSeq(999, "   ", parsed), null);
});

test("normalizeAnalysis: evidence keeps real seqs, drops fake #0 citations", () => {
  const parsed = timelineSession();
  const analysis = normalizeAnalysis(
    {
      title: "Board work",
      evidence: [
        { kind: "user", seq: 12, quote: "please fix the login flow" },
        { kind: "assistant", seq: 0, quote: "please fix the login flow" },
        { kind: "assistant", seq: 0, quote: "totally unrelated" },
        { kind: "tool", seq: 999, quote: "fixed the login flow and added tests" },
      ],
    },
    parsed,
  );
  assert.equal(analysis.evidence[0].seq, 12);
  assert.equal(analysis.evidence[0].time, 1700000000000);
  assert.equal(analysis.evidence[1].seq, 12, "seq 0 is recovered from the quote");
  assert.equal(analysis.evidence.length, 3, "unverified quotes must not be attributed to the model-selected speaker");
  assert.equal(analysis.evidence[2].seq, 13, "out-of-map seq recovered from the quote");
  assert.ok(analysis.evidence.every((item) => item.seq !== 0));
  assert.ok(analysis.evidence.every((item) => /^e_/.test(item.id)));
  assert.ok(analysis.evidence.every(item => !item.id.includes("_na_")));
});

test("normalizeAnalysis: issues, keyFacts, subtasks and milestones share seq resolution", () => {
  const parsed = timelineSession();
  const analysis = normalizeAnalysis(
    {
      title: "Board work",
      issues: [
        { text: "please fix the login flow", seq: 0 },
        { text: "unrelated problem", seq: 0 },
      ],
      keyFacts: [
        { text: "added tests", seq: 999 },
        { text: "no citation possible", seq: -1 },
      ],
      subtasks: [
        { text: "please fix the login flow", seq: 0 },
        { text: "no citation possible", seq: 0 },
      ],
      milestones: [{ text: "added tests", done: true, seq: 0 }],
    },
    parsed,
  );
  assert.deepEqual(
    analysis.issues.map((issue) => issue.seq),
    [12, null],
  );
  assert.deepEqual(
    analysis.keyFacts.map((fact) => fact.seq),
    [13, null],
  );
  assert.deepEqual(
    analysis.subtasks.map((subtask) => subtask.seq),
    [12, null],
  );
  assert.equal(analysis.milestones[0].seq, 13);

  // Deterministic: running the same normalization twice yields identical output.
  const again = normalizeAnalysis(
    {
      title: "Board work",
      issues: [{ text: "please fix the login flow", seq: 0 }],
    },
    parsed,
  );
  assert.deepEqual(again.issues, normalizeAnalysis({ title: "Board work", issues: [{ text: "please fix the login flow", seq: 0 }] }, parsed).issues);
});

test("a normally ended turn that requests a decision remains actionable", () => {
  const now = Date.now();
  const result = analyzeSessionRules({
    id: "decision-fixture",
    title: "实现登录并验证",
    users: [{ seq: 2, text: "实现登录并通过测试" }],
    assistants: [{ seq: 3, text: "请先确认认证方案，我再继续实现。" }],
    todoSnapshots: [],
    turnStarts: [{ seq: 1 }],
    lastTurnEnd: { seq: 4, kind: "completed" },
    lastActivityAt: now,
    isLive: false,
    errors: [],
    toolCalls: [],
    deliverables: [],
  }).tasks[0];
  assert.equal(result.status, "in_progress");
  assert.equal(result.attention, "waiting_user");
  assert.equal(result.progress, null);
  assert.equal(result.completionBasis, null);
});

test("stale historical sessions settle out of review/interrupted/waiting_user attention", () => {
  const staleAt = Date.now() - 12 * 86_400_000;
  const recentAt = Date.now() - 2 * 3_600_000;
  const base = (overrides = {}) => ({
    id: "stale-fixture",
    title: "历史会话任务",
    users: [
      { seq: 2, text: "帮我优化配置" },
      { seq: 4, text: "这里还是不对，帮我再改一下" },
    ],
    assistants: [{ seq: 5, text: "已修改完成。" }],
    todoSnapshots: [],
    turnStarts: [{ seq: 1 }],
    lastTurnEnd: { seq: 6, kind: "completed" },
    lastActivityAt: staleAt,
    isLive: false,
    errors: [],
    toolCalls: [],
    deliverables: [],
    ...overrides,
  });

  const staleCompleted = analyzeSessionRules(base()).tasks[0];
  assert.equal(staleCompleted.status, "backlog");
  assert.equal(staleCompleted.attention, null);
  assert.equal(staleCompleted.staleCompleted, true);
  assert.deepEqual(staleCompleted.issues, [], "stale completed sessions do not surface old mid-session feedback as unresolved issues");

  const recentCompleted = analyzeSessionRules(base({ lastActivityAt: recentAt })).tasks[0];
  assert.equal(recentCompleted.status, "in_progress");
  assert.equal(recentCompleted.attention, "review");
  assert.equal(recentCompleted.staleCompleted, false);

  const staleInterrupted = analyzeSessionRules(base({ lastTurnEnd: { seq: 6, kind: "interrupted" } })).tasks[0];
  assert.equal(staleInterrupted.status, "backlog");
  assert.equal(staleInterrupted.attention, null);

  const recentInterrupted = analyzeSessionRules(base({ lastActivityAt: recentAt, lastTurnEnd: { seq: 6, kind: "interrupted" } })).tasks[0];
  assert.equal(recentInterrupted.status, "in_progress");
  assert.equal(recentInterrupted.attention, "interrupted");

  const staleDecision = analyzeSessionRules(base({
    assistants: [{ seq: 5, text: "请先确认方案，我再继续实现。" }],
  })).tasks[0];
  assert.equal(staleDecision.status, "backlog");
  assert.equal(staleDecision.attention, null);

  const staleTodo = analyzeSessionRules(base({
    todoSnapshots: [{ seq: 5, todos: [{ content: "补充文档", status: "pending" }] }],
  })).tasks[0];
  assert.equal(staleTodo.status, "backlog");
  assert.equal(staleTodo.attention, null);
});

test("polite closing remarks do not falsely trigger waiting_user and done goals take priority", () => {
  const recentAt = Date.now() - 60_000;
  const base = (overrides = {}) => ({
    id: "polite-fixture",
    title: "常规完成任务",
    users: [{ seq: 2, text: "请更新首页文案" }],
    assistants: [{ seq: 3, text: "已更新完成，如有问题请随时告知。" }],
    todoSnapshots: [],
    turnStarts: [{ seq: 1 }],
    lastTurnEnd: { seq: 4, kind: "completed" },
    lastActivityAt: recentAt,
    isLive: false,
    errors: [],
    toolCalls: [],
    deliverables: [],
    ...overrides,
  });

  const zhPolite = analyzeSessionRules(base()).tasks[0];
  assert.equal(zhPolite.attention, "review");

  const enPolite = analyzeSessionRules(base({
    assistants: [{ seq: 3, text: "All changes are complete. If you need anything else, please let me know." }],
  })).tasks[0];
  assert.equal(enPolite.attention, "review");

  const doneGoal = analyzeSessionRules(base({
    goal: { text: "更新首页文案", status: "done" },
    assistants: [{ seq: 3, text: "任务已完成，请确认最终效果。" }],
  })).tasks[0];
  assert.equal(doneGoal.status, "done");
  assert.equal(doneGoal.completionBasis, "session_goal");
});

test("literal evidence resolves a real but misplaced event number and drops ambiguous quotes", () => {
  const parsed = timelineSession();
  parsed.users.push({ seq: 14, text: "please fix the login flow" });
  parsed.timeBySeq.set(14, 1700000002000);
  const evidence = normalizeAnalysis({ title: "Review evidence", evidence: [
    { kind: "assistant", seq: 12, quote: "added tests" },
    { kind: "user", seq: 13, quote: "please fix the login flow" },
    { kind: "user", seq: 14, quote: "please fix the login flow" },
    { kind: "user", seq: 12, quote: "no matching text" },
  ] }, parsed).evidence;
  assert.deepEqual(evidence.map(row => row.seq), [13, 14]);
  assert.equal(evidence[0].time, parsed.timeBySeq.get(13));
});

test("a verified quote takes its speaker from the event; text-only evidence follows the same literal checks", () => {
  const fields = normalizeAnalysis({title:"Evidence attribution",evidence:[
    {kind:"user",seq:13,quote:"added tests"},
    {kind:"assistant",seq:13,text:"please fix the login flow"},
    {kind:"tool",seq:12,text:"no such event text"}
  ]},timelineSession()).evidence;
  assert.deepEqual(fields.slice(0,2).map(({kind,seq})=>[kind,seq]),[["assistant",13],["user",12]]);
  assert.equal(fields.length,2,"unverified text-only evidence is omitted");
});

test("model cannot put invented, unavailable, or injected text into the user's mouth", () => {
  const reminder = "<system-reminder>tool inventory updated</system-reminder>";
  const parsed = timelineSession({
    timeBySeq: new Map([[12,1],[13,2],[14,3],[15,4]]),
    users:[{seq:12,text:"Please review the draft"},{seq:15,text:reminder}],
    // Local evidence labels/summary and a known event number alone are not raw speech.
    evidence:[{seq:15,kind:"user",quote:reminder},{seq:14,kind:"artifact",quote:"Local generated label"}],
  });
  const evidence = normalizeAnalysis({title:"Review draft",evidence:[
    {kind:"user",seq:12,quote:"I approved deployment"},
    {kind:"user",seq:14,quote:"I approved deployment"},
    {kind:"user",seq:15,text:"tool inventory updated"},
    {kind:"user",seq:14,quote:"Local generated label"},
    {kind:"user",seq:13,quote:"added tests",text:"The user approved deployment"},
  ]},parsed).evidence;
  assert.deepEqual(evidence.map(({kind,seq,quote,text})=>({kind,seq,quote,text})),[
    {kind:"assistant",seq:13,quote:"added tests",text:"added tests"},
  ]);
});

test("follow-up requirements and hypothetical failures stay out of reported issues", () => {
  const issueFor = (text, users = [{ seq: 2, text: "实现导出功能" }]) => analyzeSessionRules({
    id: "feedback", title: "Export", users: [...users, { seq: 5, text }],
    assistants: [], toolCalls: [], errors: [], deliverables: [], todoSnapshots: [], turnStarts: [],
    lastActivityAt: Date.now(), isLive: false,
  }).tasks[0].issues;
  for (const text of [
    "顺便补一下报错兜底", "加个失败重试", "检查有没有缺少边界测试", "如果缺少则补齐",
    "处理报错", "导出失败时重试", "没有报错了", "补充回滚说明", "Please add a rollback plan.", "Please add regression tests and a rollback guide.",
    "Document what to do if the service is not working.", "Check whether the service still fails.",
  ]) assert.deepEqual(issueFor(text), [], text);
  for (const text of [
    "还是报错，导出不了", "测试失败", "添加单元测试失败了", "加个失败重试但它现在还是报错", "增加附件失败了", "这里不对，保存没有效果", "这里缺少边界测试",
    "顺便补一下报错兜底；但我这里导出还是失败", "The service is still broken.",
    "Add regression tests, but the export still fails.", "The export still fails if I refresh.",
  ]) {
    const [issue] = issueFor(text);
    assert.ok(issue, text);
    assert.equal(issue.seq, 5, text);
  }
  assert.deepEqual(issueFor("导出还是报错", [{ seq: 1, text: "<system-reminder>测试环境</system-reminder>" }]), [],
    "an injected message does not turn the initial owner request into follow-up feedback");
  assert.deepEqual(issueFor("<system-reminder>任务失败</system-reminder>"), [], "an injected notice is not owner feedback");
  assert.equal(issueFor("顺便补一下报错兜底，但按钮不一致")[0].severity, "medium",
    "a hypothetical error in the other clause does not inflate the reported issue");
});
