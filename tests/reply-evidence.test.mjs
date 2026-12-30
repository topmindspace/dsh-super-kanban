import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

const script = new vm.Script(assembleClient({ web: true }) + `
;({ turnInsight, historyInsight, parsePasted, portableHandoff, insightSource, t,
    compare: replyComparison, question: replyQuestion, ReplyEvidence })`);
const app = script.runInNewContext({
  React: { Component: class {} }, document: { documentElement: { lang: "zh" } }, URL,
});
const compare = (task, pasted) => {
  const input = app.parsePasted(pasted);
  const insight = input.pairs ? app.historyInsight(input.pairs, task.title) :
    app.turnInsight({ reply: input.reply, title: task.title });
  return structuredClone(app.compare(task, insight, input.pairs?.at(-1).reply ?? input.reply));
};

test("compare each card requirement against the last reply, never the request, notes or old checklist", () => {
  const task = { title: "展会地图", goal: { text: "交付路线图" }, status: "in_progress", progress: 40,
    acceptanceCriteria: "1. 浏览器测试通过\n2. Windows 测试通过", notes: "已补齐三个展区的出口指示",
    subtasks: ["标注北门电梯位置", "核对东侧坡道坡度", "补齐三个展区的出口指示", "打印草稿"]
      .map((text, i) => ({ text, done: i === 3 })),
    nextSteps: ["打印草稿", "核对东侧坡道坡度", "发送校样"] };
  const original = structuredClone(task);
  const result = compare(task, [
    "用户：交付路线图", "助手：已补齐三个展区的出口指示。",
    "用户：已发送校样", "助手：进展：已标注北门电梯位置，已对照现场照片。",
    "核对东侧坡道坡度：尚未实测，暂不能确认。", "验证结果：浏览器测试通过，Windows 未通过。", "进度：100%",
  ].join("\n"));
  assert.deepEqual(result.rows.map(row => [row.kind, row.state]), [
    ["goal", "missing"], ["criteria", "reported"], ["criteria", "failed"],
    ["subtask", "reported"], ["subtask", "pending"], ["subtask", "missing"], ["next", "missing"],
  ]);
  assert.match(result.rows[2].quotes[0], /Windows 未通过/);
  assert.match(result.rows[4].quotes[0], /尚未实测/);
  assert.equal(result.rows[5].quotes.length, 0);
  assert.deepEqual(task, original);
});

test("a template, a filename, a promise or a contradictory reply cannot substantiate delivery", () => {
  const task = { title: "路线图", goal: { text: "导出中文名单" }, acceptanceCriteria: "无障碍测试通过" };
  for (const reply of [
    app.portableHandoff(task, app.t, app.insightSource),
    "目标：导出中文名单\n验收条件：无障碍测试通过", "请标记已导出中文名单。", "我明天会导出中文名单。",
    "已导出中文名单。其实没做。", "已导出中文名单。\n呵呵，怎么可能。", "已开始导出中文名单。",
    "已把导出中文名单列为待办。", "已收到导出中文名单的要求。", "按你的话说：已导出中文名单。",
    "导出中文名单？才怪。", "并不是已经导出中文名单。", "Files: out/已导出中文名单.csv",
    "已导出英文名单。", "已完成所有工作，进度 100%。", "无障碍测试通过？并没有。",
  ]) {
    const { rows } = compare(task, reply);
    assert.equal(rows.some(row => row.state === "reported"), false, reply);
  }
  const result = compare(task, "已导出中文名单。导出中文名单仍失败。无障碍测试没跑。");
  assert.equal(result.rows[0].state, "conflict");
  assert.equal(result.rows[0].quotes.length, 2);
  assert.equal(result.rows[1].state, "pending");
});

test("scope checks compare explicit declarations, not the title of a neighbouring same-name task", () => {
  const card = { title: "校对名单", goal: { text: "导出中文名单" }, acceptanceCriteria: "浏览器测试通过" };
  const result = compare(card, "标题：校对名单\n目标：导出英文名单\n验收条件：只核对页面\n进展：已导出中文名单。");
  assert.ok(result.mismatch);
  assert.deepEqual(result.differences, [
    { kind: "goal", original: "导出中文名单", declared: "导出英文名单" },
    { kind: "criteria", original: "浏览器测试通过", declared: "只核对页面" },
  ]);
  assert.equal(result.rows[0].state, "unclear");
  assert.equal(compare(card, "标题：校对名单\n目标：导出中文名单\n验收条件：浏览器测试通过").mismatch, false);
  assert.equal(compare(card, "用户：请导出英文名单\n助手：已完成").mismatch, false, "the question is not a declared goal");
  assert.equal(compare(card, "用户：目标：导出英文名单\n助手：已完成").mismatch, true);
});

test("check results by platform and preserve caveats for unrun, incomplete or conflicting tests", () => {
  const card = { title: "Map", goal: "Export the route map", acceptanceCriteria: "Browser tests pass; Windows tests pass",
    nextSteps: ["Send the proof"] };
  const { rows } = compare(card, "Summary: Exported the route map.\nVerification: Browser tests passed, Windows failed.\n" +
    "Windows tests passed.\nI will send the proof.");
  assert.deepEqual(rows.map(row => row.state), ["reported", "reported", "conflict", "plan"]);
  assert.doesNotMatch(app.question(rows), /Browser tests|route map|Windows failed/);
  assert.match(app.question(rows), /Windows tests pass/);
  assert.match(app.question(rows), /Send the proof/);
  for (const text of ["Windows was updated", "Windows tests did not run", "Windows tests skipped", "Windows 未测",
    "Windows tests passed, 1 failed", "Windows 测试通过。才怪。", "Windows tests passed? Yeah right.",
    "Acceptance criteria:\n- Windows tests passed", "Windows tests 0/4 passed", "I wish Windows tests passed."]) {
    assert.notEqual(compare(card, text).rows[2].state, "reported", text);
  }
  const clipped = compare(card, "Windows tests passed.\n" + "A partial line.\n".repeat(300) + "Windows tests failed.");
  assert.equal(clipped.clipped, true);
  assert.equal(clipped.rows[2].state, "unclear");
});

test("partial or zero passes leave a follow-up and never turn an interim delivery into a review", () => {
  const task = { title: "Map", acceptanceCriteria: "Windows 测试通过" };
  const wrong = [];
  for (const result of [
    "Windows 测试通过率为 0%。", "Windows 测试通过 0 项。", "Windows 测试通过了一半。",
    "Windows 测试 ０ 项通过。", "Windows 测试通过 2/5。", "Windows 测试通过率为 99.9%。",
    "Windows tests passed: 0.", "Windows tests passed 50%.", "Only half of Windows tests passed.",
    "0 Windows tests passed.", "Windows tests passed 2 of 3.", "Windows tests partially passed.",
    "Windows test pass rate: 0%.", "Windows tests passed 0/0.", "Windows 测试通过，另 2 项失败。",
  ]) {
    const text = "Delivered. " + result;
    const { rows } = compare(task, text);
    if (rows[0].state === "reported" || !app.question(rows).includes(task.acceptanceCriteria) ||
        app.turnInsight({ reply: text, title: task.title }).review) wrong.push(result);
  }
  assert.deepEqual(wrong, []);
  for (const result of ["Windows 测试通过率为 100%。", "Windows tests passed 3 of 3.",
    "Windows tests passed, 0 failed.", "Windows 测试通过，0 项失败。", "Windows tests passed with 50% coverage."]) {
    const reply = "Delivered. " + result;
    assert.equal(compare(task, reply).rows[0].state, "reported", result);
    assert.ok(app.turnInsight({ reply, title: task.title }).review, result);
  }
  for (const result of ["Windows 测试通过 4/4。", "Windows tests passed on 2/5.", "Windows 10/11 tests passed."]) {
    assert.ok(app.turnInsight({ reply: "Delivered. " + result, title: task.title }).review, result);
  }
});

test("pass fractions remain visible as claims only when all checks pass, without exposing paths", () => {
  for (const criteria of ["Windows tests pass", "Windows 测试通过"]) {
    const task = { title: "Map", acceptanceCriteria: criteria };
    for (const reply of ["Windows tests passed: 0 of 8", "Windows tests passed: 1 out of 8",
      "Windows tests passed: 3/4", "Windows tests passed: 9/9, 1 skipped", "Windows 测试通过：0/8。",
      "Windows 测试通过：3/4，1 项失败。", "Windows 测试通过率：0%。", "Windows 测试通过 9 项；1 项失败。",
      "Windows tests passed: 9, failed: 1", "Windows tests passed: 9; 1 failed"]) {
      const { rows } = compare(task, reply);
      assert.notEqual(rows[0].state, "reported", reply);
      assert.ok(app.question(rows).includes(criteria), reply);
    }
    for (const reply of ["Windows tests passed: 9/9", "Windows tests passed: 9 of 9, 0 failed",
      "Windows tests passed: 9/9 | 0 failed", "Windows tests passed:9/9.", "Windows 测试通过：9/9。",
      "Windows 测试通过 9/9，0 项失败。", "Windows 测试通过率：100%。", "Windows tests passed: 9, failed: 0"]) {
      const { rows } = compare(task, reply);
      assert.equal(rows[0].state, "reported", reply);
      assert.equal(app.question(rows), "");
    }
    for (const reply of ["Windows tests passed: 9/9/private", "Windows tests passed: private/9/9",
      "Windows tests passed: 9/9/private.txt", "Windows tests passed: /9/9"]) {
      assert.equal(compare(task, reply).rows[0].state, "missing", reply);
    }
  }
});

test("filtered lines, old steps, internal identifiers and contact details stay out of evidence and follow-ups", () => {
  const card = { title: "Exhibit", primarySessionId: "QF321", sessionContext: { sessionId: "QF321", previousChecklist: true },
    subtasks: [{ text: "Old checklist", source: "todo", sessionId: "QF321" }], goal: "Mark the north lift",
    acceptanceCriteria: "Export the map\nSend to sample@example.org\nProof in out/private.pdf\nSession ID: QF321",
    notes: "Private note", nextSteps: ["Collect receipts", "Discuss QF321"], reportedFiles: ["archive/private.pdf"] };
  const result = compare(card, "Marked the north lift.\nExported the map with QF321\nCollect receipts from sample@example.org\n" +
    "> Collected receipts\n<think>Collected receipts</think>\nFiles: archive/private.pdf");
  assert.ok(result.omitted);
  assert.deepEqual(result.rows.map(row => row.state), ["reported", "missing", "missing"]);
  const draft = app.question(result.rows);
  assert.doesNotMatch(JSON.stringify({ result, draft }), /sample@|QF321|private|Private|Old checklist|Collected receipts/);
  assert.match(draft, /Collect receipts/);
  assert.doesNotMatch(draft, /north lift/);
});

test("a late clipboard rejection cannot fall back to a different or closed follow-up", async () => {
  for (const action of ["edit", "close"]) {
    let release, close;
    const attempts = [], notices = [];
    const render = script.runInNewContext({
      React: {
        Component: class {}, createElement: (type, props, ...children) => ({ type, props, children }),
        useRef: current => ({ current }), useState: value => [value, text => notices.push(text)],
        useLayoutEffect: fn => { close = fn(); },
      },
      document: { documentElement: { lang: "zh" }, createElement: () => { attempts.push("fallback"); } },
      navigator: { clipboard: { writeText: value => new Promise((_, reject) => { attempts.push(value); release = reject; }) } },
    }).ReplyEvidence;
    const root = render({ draft: { comparison: { rows: [{ kind: "goal", state: "missing", text: "Map", quotes: [] }] } } });
    const flatten = node => Array.isArray(node) ? node.flatMap(flatten) :
      node && typeof node === "object" ? [node, ...flatten(node.children)] : [];
    const nodes = flatten(root);
    const editor = nodes.find(item => item.type === "textarea").props;
    editor.ref.current = { value: editor.value };
    const writing = nodes.find(item => item.children.includes("复制追问稿")).props.onClick();
    if (action === "edit") editor.ref.current.value = "New follow-up";
    else close();
    release(new Error("blocked"));
    await writing;
    assert.deepEqual(attempts, [editor.value]);
    assert.deepEqual(notices, [""]);
  }
});
