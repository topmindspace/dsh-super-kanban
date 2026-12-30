import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeSessionRules, isCasualConversation, isSmallForAutoAi, normalizeAnalysis, progressSignals, trustedAnalysis,
} from "../server/analyzer-rules.mjs";
import { buildDigest, latestGoalRevision } from "../server/sessions.mjs";

function conversation(messages, reply = "", extra = {}) {
  return {
    id: "owner-intent", title: "Demo", users: messages.map((text, index) => ({ seq: index + 1, text })),
    assistants: reply ? [{ seq: 12, text: reply }] : [], toolCalls: [], toolResults: [],
    turnStarts: [{ seq: 10 }], lastTurnEnd: { seq: 13, kind: "completed" }, lastActivityAt: Date.now(),
    todoSnapshots: [], deliverables: [], errors: [], ...extra,
  };
}
const rule = parsed => analyzeSessionRules(parsed).tasks[0];

test("digest retains a final restriction and failed check inside the latest speakers' existing budgets", () => {
  const parsed = {
    title: "夜市简报", users: [{ text: "修改简报", seq: 1 },
      { seq: 3, text: "面向公众准备夜市简报，公布最终方案。" + "背景资料，场地准备，具体事宜。".repeat(16) + "先不要发布，等我确认。" }],
    assistants: [{ seq: 4, text: "摘要已经完成。" + "已核对各处摆放，现场照片也整理好了。".repeat(12) + "但付款流程测试失败，请不要验收。" }],
    errors: [], deliverables: [], toolCalls: [], toolResults: [],
  };
  for (const maxBytes of [760, 1500]) {
    const digest = buildDigest(parsed, { maxBytes });
    assert.match(digest, /U\[3\] 面向公众准备夜市简报.*….*先不要发布，等我确认。/);
    assert.match(digest, /A\[4\] 摘要已经完成。.*….*但付款流程测试失败，请不要验收。/);
    assert.match(digest, /ORIGIN U\[1\] 修改简报/);
    assert.ok(Buffer.byteLength(digest) <= maxBytes);
  }
  const english = conversation(["Prepare a draft. " + "🌱 context. ".repeat(40) + "API_KEY=synthetic-value. Do not publish."],
    "Draft complete. " + "More info. ".repeat(50) + "Tests did not pass.");
  for (const end of ["请不要\n发布正式版。", "Do not\npublish the final release."]) {
    const digest = buildDigest(conversation(["Word ".repeat(110) + end]));
    assert.doesNotMatch(digest, /…\s*(?:发布|publish)/);
  }
  for (const maxBytes of [0, 1, 10, 60, 90, 121, 320, 490, 760, 1500, 2000]) {
    const digest = buildDigest(english, { maxBytes });
    assert.ok(digest.isWellFormed());
    assert.ok(Buffer.byteLength(digest) <= Math.min(1500, maxBytes));
    assert.doesNotMatch(digest, /synthetic-value|…\s*(?:publish|pass)\b/);
    if (maxBytes >= 760) {
      assert.match(digest, /U\[1\] Prepare.*….*Do not publish\./);
      assert.match(digest, /A\[12\] Draft.*….*Tests did not pass\./);
    }
  }
});

test("a cropped denial cannot authorize a model suggestion, including via a full negative citation", () => {
  for (const [message, action, allowed] of [
    ["先不要发布正式版，等我验收。", "发布正式版", ""],
    ["先不要发布正式版，请核对签名。", "发布正式版", "核对签名"],
    ["发布前验证未通过，请复查。", "通过", "复查"],
    ["Do not publish the release, please review the notes.", "publish the release", "review the notes"],
    ["Don't publish the release yet. Prepare a draft.", "publish the release", "Prepare a draft"],
    ["Don’t publish the release but check the draft.", "publish the release", "check the draft"],
    ["Tests did not pass. Run them again.", "pass", "Run them again"],
  ]) {
    for (const quote of [action, message]) {
      const parsed = conversation(["整理设计稿", "新任务：准备发布说明", message]);
      const steps = [action, allowed].filter(Boolean);
      const model = normalizeAnalysis({
        title: "准备发布说明", status: "in_progress", nextSteps: steps,
        evidence: [quote, allowed].filter(Boolean).map(text => ({ kind: "user", seq: 3, quote: text })),
        subtasks: steps.map(text => ({ text, seq: 3, done: false })),
      }, parsed);
      assert.deepEqual(model.evidence.map(item => item.quote), [quote === message ? message : "", allowed].filter(Boolean), message);
      // The scanner also projects the original owner message independently of model evidence.
      parsed.evidence = [{ seq: 3, kind: "user", quote: message }];
      const result = trustedAnalysis(model, { engine: "llm", rules: analyzeSessionRules(parsed) });
      for (const labels of [result.nextSteps, result.subtasks.map(item => item.text)]) {
        assert.ok(!labels.includes(action), message);
        if (allowed) assert.ok(labels.includes(allowed), message);
      }
    }
  }
  const parsed = conversation(["整理设计稿", "新任务：准备发布说明", "请发布正式版。"]);
  const model = normalizeAnalysis({ title: "准备发布说明", evidence: [{ kind: "user", seq: 3, quote: "发布正式版" }],
    nextSteps: ["发布正式版"], subtasks: [{ text: "发布正式版", seq: 3 }] }, parsed);
  const result = trustedAnalysis(model, { engine: "llm", rules: analyzeSessionRules(parsed) });
  assert.equal(model.evidence.length, 1);
  assert.ok(result.nextSteps.includes("发布正式版"));
  assert.equal(result.subtasks[0].text, "发布正式版");
});

test("ordinary model suggestions follow the last explicit owner direction on each action", () => {
  const build = (messages, action, other, quote, seq) => {
    const parsed = conversation(messages, "已记录要求");
    const steps = [action, other];
    const model = normalizeAnalysis({ title: "准备发布说明", status: "in_progress",
      evidence: [{ kind: "user", seq, quote }], nextSteps: steps,
      subtasks: steps.map(text => ({ text, seq, done: false })) }, parsed);
    const rules = analyzeSessionRules(parsed);
    assert.ok(!rules.tasks[0].revisedGoalSeq);
    return trustedAnalysis(model, { engine: "llm", rules });
  };
  const base = ["请准备发布说明", "需要包含新功能和变更记录"];
  for (const [hold, action, other, allow] of [
    ["先不要发布正式版，等我验收。", "发布正式版", "准备发布说明", "现在可以发布正式版了。"],
    ["请先核对签名，但不要发布正式版！", "发布正式版。", "核对签名", "请发布正式版。"],
    ["Do not publish the release yet, but check the notes.", "Publish the release!", "Check the notes", "Please publish the release now."],
    ["Don’t publish the release. Prepare a draft.", "publish the release", "Prepare a draft", "You can publish the release."],
    ["Don't publish the release until I approve. Check spelling.", "Publish the release", "Check spelling", "Publish the release."],
  ]) {
    for (const [messages, quote, seq] of [
      [[...base, hold], action, 3], [[...base, hold], hold, 3],
      [[...base, hold], hold, undefined], [[...base, allow, hold], allow, 3],
    ]) {
      const result = build(messages, action, other, quote, seq);
      assert.deepEqual(result.nextSteps, [other], hold);
      assert.deepEqual(result.subtasks.map(item => item.text), [other], hold);
    }
    const allowed = build([...base, hold, allow], action, other, allow);
    assert.deepEqual(allowed.nextSteps, [action, other]);
    assert.deepEqual(allowed.subtasks.map(item => item.text), [action, other]);
  }
  const result = build([...base, "不要发布正式版说明。", "> 不要发布正式版"], "发布正式版", "校对说明");
  assert.deepEqual(result.nextSteps, ["发布正式版", "校对说明"]);
  const parsed = conversation([...base, "不要发布正式版"]);
  const raw = { title: "Notes", subtasks: [{ text: "发布正式版" }], nextSteps: ["发布正式版"] };
  const filtered = normalizeAnalysis(raw, parsed);
  assert.equal(filtered.supplied.nextSteps, false);
  assert.equal(filtered.supplied.subtasks, false);
  const manual = normalizeAnalysis(raw, parsed, { engine: "manual" });
  assert.deepEqual(manual.nextSteps, ["发布正式版"]);
  assert.equal(manual.subtasks.length, 1);
});

test("parallel release holds stay independent when the owner later allows just one action", () => {
  const check = (quote, steps, followUp, expected) => {
    const parsed = conversation(["准备发行说明", "需要包含新功能和变更记录", quote, ...followUp], "已记录要求");
    const model = normalizeAnalysis({ title: "准备发行说明", status: "in_progress",
      evidence: [{ kind: "user", seq: 3, quote }], nextSteps: steps,
      subtasks: steps.map(text => ({ text, seq: 3, done: false })) }, parsed);
    const result = trustedAnalysis(model, { engine: "llm", rules: analyzeSessionRules(parsed) });
    assert.deepEqual([result.nextSteps, result.subtasks.map(item => item.text)], [expected, expected], quote);
  };
  const draft = "更新原草稿 PR #47";
  for (const hold of ["先不合并不发版", "先不合并、不发版", "先不要合并，也不要发版"]) {
    const quote = draft + "，" + hold + "。";
    const steps = ["合并", "发版", draft];
    check(quote, steps, [], [draft]);
    check(quote, steps, ["现在只允许合并。"], ["合并", draft]);
    check(quote, steps, ["仅允许发版。"], ["发版", draft]);
  }
  const english = "Update the draft, don't merge or release.";
  const steps = ["Merge", "Release", "Update the draft"];
  check(english, steps, [], [steps[2]]);
  check(english, ["Merge or release", steps[2]], [], [steps[2]]);
  check(english, steps, ["You may merge now."], [steps[0], steps[2]]);
  check(english, steps, ["You may release now."], steps.slice(1));
  const keep = ["合格", "变", "发布正式版"];
  check("不合格，不变，不要发布正式版说明。", keep, [], keep);
  check("Don't merge or release notes.", steps, [], steps);
  check("Do not edit merge or release notes.", steps, [], steps);
});

test("quoted examples, negated failures and zero counts are not reports of an incident", () => {
  const issues = text => rule(conversation(["修复登录", text])).issues;
  const examples = [
    "请把“登录失败”改成“请重新登录”。", "现在没报错了，继续。", "本次测试全部通过，0 失败。",
    "> 登录还是失败\n这条是旧记录，现已修复。请继续整理说明。",
    "无需回滚，测试失败：0。", "没有再出现错误，也没有失败。", "请不要回滚，只更新测试说明。",
    'Please change "still broken" to "try again".', "This is not a regression.", "No rollback needed.",
    "~~~\nThe export is still broken.\n~~~\nPlease update the guide.",
  ];
  assert.deepEqual(examples.filter(text => issues(text).length), []);
  for (const text of ["请继续，登录还是失败", "文案“登录失败”已改，但登录还是报错。",
    "0 失败，不过登录还是不行", "登录失败：10", "10 失败。", "> 登录失败\n但我这边还是报错。",
    'Change "still broken" to "try again", but the export still fails.']) {
    assert.equal(issues(text)[0]?.severity, "high", text);
  }
  assert.equal(issues("请把“登录失败”改成“请重试”，另外按钮不一致。")[0]?.severity, "medium");
});

test("a definite replacement after a continuation changes the goal once, including in the digest", () => {
  for (const [original, revision, expected, followUp] of [
    ["导出 PDF", "继续，把导出 PDF 改成导出 CSV。", "导出 CSV", "继续"],
    ["Export PDF", "Please continue, replace Export PDF with Export CSV.", "Export CSV", "Go ahead."],
  ]) {
    const parsed = conversation([original, revision, followUp]);
    assert.deepEqual(latestGoalRevision(parsed.users), { seq: 2, text: expected });
    const draft = rule(parsed);
    assert.equal(draft.goalText, expected);
    assert.equal(draft.revisedGoalSeq, 2);
    assert.equal(draft.keyFacts.filter(item => item.kind === "goal").length, 1);
    assert.ok(buildDigest(parsed).includes("UPDATED GOAL U[2] " + expected));
    const ai = trustedAnalysis({ title: original, goalText: original }, { engine: "llm", rules: { tasks: [draft] } });
    assert.equal(ai.goalText, expected);
  }
  for (const request of ["继续，把导出 PDF 改成导出 CSV 吗？", "继续，别把导出 PDF 改成导出 CSV。",
    "继续，把“导出 PDF”改成“导出 CSV”。", "继续，把按钮文案改成下载。", "> 继续，把导出 PDF 改成导出 CSV。",
    "Continue, don't replace Export PDF with Export CSV."]) {
    assert.equal(latestGoalRevision(conversation(["导出 PDF，优化按钮文案", request]).users), undefined, request);
  }
});

test("a short request outranks discussion, pasted examples and longer follow-up feedback", () => {
  for (const [before, request, after] of [
    ["只讨论一下导出方案，先别开始。", "导出 PDF", "继续，页脚还是不对，请参照样稿把字体颜色修改一下。"],
    ["Let's discuss only.", "Fix login", "Please continue. The login button is still broken on mobile."],
    ["继续", "修复登录", "> 请改成其他功能，这是一条很长的旧需求，已经被取消。\n继续。"],
  ]) {
    const parsed = conversation([before, request, after]);
    const draft = rule(parsed);
    assert.equal(draft.goalText, request);
    assert.equal(draft.keyFacts.find(row => row.kind === "goal").seq, 2);
    assert.doesNotMatch(draft.keyFacts.find(row => row.kind === "decision")?.text || "", /旧需求/);
  }
  assert.equal(rule(conversation(["> 旧要求：导出 PDF。\n请导出 CSV。"])).goalText, "请导出 CSV。");
});

test("greetings and short confirmations alone cannot raise the automatic model budget", () => {
  for (const messages of [["你好", "修复登录"], ["Fix login", "Thanks!"], ["导出 PDF", "继续"], ["OK", "Go ahead."],
    ["好的，谢谢！", "收到。"]]) {
    assert.equal(isSmallForAutoAi(conversation(messages), {}), true, messages.join("/"));
  }
  assert.equal(isCasualConversation(conversation(["好的，谢谢！", "收到。"], "不用谢。")), true);
  assert.equal(isCasualConversation(conversation(["你好", "Thanks.", "继续"])), false);
  for (const messages of [["Fix login", "Try Safari."], ["修复登录", "继续，登录还是失败"]]) {
    const parsed = conversation(messages);
    assert.equal(isSmallForAutoAi(parsed, {}), false);
    assert.equal(isCasualConversation(parsed), false);
  }
  assert.equal(isSmallForAutoAi(conversation(["OK", "Fix login"]), { deliverableCount: 1 }), false);
  assert.equal(isCasualConversation(conversation(["好的"], "已修改登录页")), false);
});

test("a no-action reference differs from a request containing quotes or specific constraints", () => {
  for (const request of ["> 请实现导出功能\n只作参考，先不要执行。", "仅作示例，请勿动手。",
    "For reference only. Do not implement this.", "Just discuss this. Don't write code."]) {
    assert.equal(progressSignals(conversation([request])).discussionOnly, true, request);
  }
  for (const request of ["不要改代码，分析崩溃原因并列出风险。", "请把“不要写代码”改成“稍后再试”。",
    "请整理报告，先不改代码。", "只讨论需求，然后写一份清单。", "Please replace “discussion only” in the title.",
    "Discuss the options and prepare a report.", "> Don't implement this\nPlease fix login."]) {
    assert.equal(progressSignals(conversation([request])).discussionTurn, false, request);
  }
});

test("a commitment to act later cannot complete a checked planning list or an asserted host goal", () => {
  const plan = { todoSnapshots: [{ seq: 11, todos: [{ content: "Draft", status: "completed" }] }] };
  for (const reply of ["草稿已完成，接下来我会导出报告。", "我计划明天发送邀请。", "准备开始修复登录。",
    "I’ll send the report next.", "The draft is ready. We will export it tomorrow.", "I plan to run the tests."]) {
    for (const goal of [null, { text: "Prepare and send", status: "done" }]) {
      const draft = rule(conversation(["Prepare and send"], reply, { ...plan, goal }));
      const ai = trustedAnalysis({ status: "done", progress: 100 }, { engine: "llm", rules: { tasks: [draft] } });
      for (const result of [draft, ai]) {
        assert.equal(result.status, "in_progress", reply);
        assert.equal(result.progress, null);
        assert.equal(result.completionBasis, null);
      }
    }
  }
  for (const reply of ["已交付报告。", "已补充示例“接下来我会导出报告”。", "之前计划导出，现在已交付。",
    "The label reads “I’ll send it next”.", "I will not send any personal data.", "I sent the invitation."]) {
    assert.equal(rule(conversation(["Prepare and send"], reply, plan)).status, "done", reply);
  }
});

test("repeated model labels cannot displace distinct work or close an open suggestion", () => {
  const analysis = normalizeAnalysis({
    title: "Export", nextSteps: ["Check totals.", "check  totals", "Validate inputs", "Verify headers"],
    subtasks: ["Check totals.", "check  totals", "CHECK TOTALS", "Check totals!", "check totals", "Check totals",
      "Read A.md", "Read a.md", "Check summary"].map((text, i) => ({ text, done: i === 0 })),
    keyFacts: [{ kind: "goal", text: "Export CSV." }, { kind: "goal", text: "export csv" }],
  }, conversation(["Export CSV"]));
  assert.deepEqual(analysis.nextSteps, ["Check totals.", "Validate inputs", "Verify headers"]);
  assert.deepEqual(analysis.subtasks.map(item => item.text), ["check  totals", "Read A.md", "Read a.md", "Check summary"]);
  assert.equal(analysis.subtasks[0].done, false);
  const result = trustedAnalysis(analysis, { engine: "llm", rules: analyzeSessionRules(conversation(["Export CSV"])) });
  assert.equal(result.keyFacts.filter(fact => fact.kind === "goal").length, 1);
});
