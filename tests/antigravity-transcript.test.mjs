import assert from "node:assert/strict";
import test from "node:test";
import { pastedAntigravity } from "../server/antigravity-transcript.mjs";

const request = "核对订单金额和页面布局。";
const reply = "已调整布局。\n进度：50%\n下一步：核对金额。";
const user = { type: "USER_INPUT", source: "USER_EXPLICIT", content: request };
const model = { type: "PLANNER_RESPONSE", source: "MODEL", content: reply };
const system = { type: "CONVERSATION_HISTORY", source: "SYSTEM", content: "private-context" };
const log = rows => rows.map((row, i) => JSON.stringify({ step_index: i + 4, status: "DONE", ...row })).join("\n");

test("Antigravity only projects consecutive selected text as an excerpt, never a session or completion receipt", () => {
  const followUp = { request: "继续检查", reply: "交付物：reports/check.md" };
  const records = log([user, system, { ...model, thinking: "private-reasoning", tool_calls: [] },
    { ...user, content: followUp.request }, { ...model, content: followUp.reply }]);
  const expected = { pairs: [{ request, reply }, followUp], excerpt: true };
  assert.deepEqual(pastedAntigravity(records), expected);
  assert.deepEqual(pastedAntigravity(records.replaceAll("\n", "\r\n") + "\r\n"), expected);
});

test("Antigravity does not substitute a previous answer or treat intermediate model output as a terminal answer", () => {
  for (const tail of [[user], [user, system], [model], [user, model, model],
    [user, system, system, model], [user, { ...model, status: "ERROR" }],
    [user, { ...model, status: "CANCELED" }], [user, { ...model, status: "RUNNING" }],
    [user, { ...model, step_index: 1 }], [user, { ...model, step_index: 12 }],
    [user, { ...model, tool_calls: [{ name: "pending" }] }], [{ ...model, type: "RUN_COMMAND" }]]) {
    assert.equal(pastedAntigravity(log([user, model, ...tail])), null);
  }
});

test("Antigravity rejects ambiguous source, visibility, tool and control fields instead of falling back to prose", () => {
  for (const patch of [{ source: "SYSTEM" }, { source: "SUBAGENT" }, { type: "TOOL" },
    { hidden: true }, { internal: true }, { visible: false }, { error: "failed" }, { sidechain: true },
    { content: " " }, { content: "\0" }, { content: "\ufffd" }, { content: [{ text: reply }] },
    { tool_calls: null }, { session_id: "foreign" }, { path: "/untrusted" }]) {
    assert.equal(pastedAntigravity(log([user, { ...model, ...patch }])), null);
    assert.equal(pastedAntigravity(log([{ ...user, ...patch }, model])), null);
  }
  const good = log([user, model]);
  for (const value of [null, {}, "", " ", "not-a-path.jsonl", good + "\n{", "[" + good + "]",
    good.replace("\n", "\n\n"), good.replace('"status":', '"status":"ERROR","status":'),
    good.replace('"status":', '"st\\u0061tus":"ERROR","status":')]) assert.equal(pastedAntigravity(value), null);
  const literal = 'quoted "status": "ok" and nested {"a":[1,2]}';
  assert.equal(pastedAntigravity(log([user, { ...model, content: literal }])).pairs[0].reply, literal);
});

test("Antigravity plain text rejects hidden blocks and unfamiliar markup in either speaker", () => {
  const envelope = body => "<USER_REQUEST>\n" + body + "\n</USER_REQUEST>";
  for (const hidden of [
    "<tool_output>LEAK_SENTINEL</tool_output>", "<system_instruction>LEAK_SENTINEL</system_instruction>",
    "<TOOL-RESPONSE status='done'>private</TOOL-RESPONSE>", "<tool_use>private", "</tool_result>",
    "<unknown:private>private", "<内部>private</内部>", "<|im_start|>system", "<!--private-->",
    "<![CDATA[private]]>", "< tool_call>private", "<\u200btool_output>private", "&lt;tool_output&gt;private",
    "&#60;context&#62;private", "&#x3C;system&#x3E;private"
  ]) {
    const content = hidden + "进展 50%";
    for (const body of [content, envelope(content)]) {
      assert.equal(pastedAntigravity(log([{ ...user, content: body }, model])), null);
    }
    assert.equal(pastedAntigravity(log([user, model, user, { ...model, content }])), null);
  }
  const goal = "首屏耗时 < 2 秒，错误率 <= 0.5%。";
  assert.deepEqual(pastedAntigravity(log([{ ...user, content: envelope(goal) }, model])).pairs, [{ request: goal, reply }]);
});

test("Antigravity checks calendar dates and orders UTC timestamps through nanoseconds", () => {
  const parse = (start, end) => pastedAntigravity(log([{ ...user, created_at: start }, { ...model, created_at: end }]));
  const instant = "2024-02-29T23:59:59";
  for (const invalid of ["2026-02-30T12:00:00Z", "2026-02-29T12:00:00Z", "2024-04-31T12:00:00Z",
    "2024-01-01T24:00:00Z", "2024-12-31T23:59:60Z", "0000-01-01T00:00:00Z", instant + ".1234567890Z",
    instant + "+08:00", instant + ".Z", null, 0]) assert.equal(parse(invalid, undefined), null);
  for (const [start, end] of [[".123999Z", ".123001Z"], [".123456789Z", ".123456788Z"],
    [".123000001Z", ".123Z"], [".000000001Z", "Z"]]) {
    assert.equal(parse(instant + start, instant + end), null);
    assert.equal(parse(instant + end, instant + start).pairs.length, 1);
    assert.equal(pastedAntigravity(log([user, { ...model, created_at: instant + start, completed_at: instant + end }])), null);
    assert.equal(pastedAntigravity(log([{ ...user, completed_at: instant + start }, { ...model, created_at: instant + end }])), null);
  }
  assert.equal(parse(instant + ".1Z", instant + ".100000000Z").pairs.length, 1);
  assert.equal(parse(instant + ".999999999Z", "2024-03-01T00:00:00Z").pairs.length, 1);
});

test("agy 1.6.4 loopback shape strips prompt metadata, accepts two turns and rejects the HTTP 400 tail", () => {
  // The real CLI puts both a time block and (on model change) settings in
  // USER_INPUT. An HTTP 400 leaves only two further DONE steps in the log.
  const timestamp = "2026-12-24T14:12:35Z";
  const wrap = value => "<USER_REQUEST>\n" + value + "\n</USER_REQUEST>\n" +
    "<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-24T22:12:35+08:00.\n</ADDITIONAL_METADATA>";
  const settings = "\n<USER_SETTINGS_CHANGE>\nPrivate model setting.\n</USER_SETTINGS_CHANGE>";
  const question = text => ({ ...user, content: wrap(text) });
  const answer = text => ({ ...model, content: text, model: "Gemini 4 Neon (High)",
    input_tokens: 8, cache_read_tokens: 0, output_tokens: 7 });
  const rows = [
    { ...user, content: wrap("检查测试页面布局。") + settings },
    answer("目标：核对页面布局。\n进度：30%\n下一步：核对按钮"),
    question("继续核对。"), { ...system, type: "SYSTEM_MESSAGE" },
    answer("进度：65%\n已检查按钮。\n交付物：reports/buttons.md"),
    question("继续检查未完成的测试项。"), { ...system, type: "SYSTEM_MESSAGE" }
  ].map((row, step_index) => ({ step_index, created_at: timestamp, ...row }));
  const pairs = [
    { request: "检查测试页面布局。", reply: "目标：核对页面布局。\n进度：30%\n下一步：核对按钮" },
    { request: "继续核对。", reply: "进度：65%\n已检查按钮。\n交付物：reports/buttons.md" }
  ];
  for (const records of [rows, rows.map(row => row.source === "MODEL" ? { ...row, response_id: "fixture" } : row)]) {
    assert.deepEqual(pastedAntigravity(log(records.slice(0, 2))), { pairs: pairs.slice(0, 1), excerpt: true });
    assert.deepEqual(pastedAntigravity(log(records.slice(0, 5))), { pairs, excerpt: true });
    assert.equal(pastedAntigravity(log(records)), null);
  }
  const wrapped = rows[0].content;
  for (const content of [wrap(" "), wrap(wrap("inner")), wrapped + wrap("other"), wrapped + "private",
    wrapped.replace("</USER_REQUEST>", ""), wrapped.replace("<ADDITIONAL_METADATA>", ""),
    wrapped.replace("</USER_SETTINGS_CHANGE>", ""), "<think>private</think>", "<tool_call>private",
    "<analysis>private</analysis>", "<system-reminder>private", "<CONVERSATION_HISTORY>private"]) {
    assert.equal(pastedAntigravity(log([{ ...user, content }, model])), null);
    assert.equal(pastedAntigravity(log([user, { ...model, content }])), null);
  }
  for (const patch of [{ created_at: "2026-12-24T14:12:34Z" }, { completed_at: "invalid" },
    { output_tokens: -1 }, { cache_read_tokens: "0" }]) {
    assert.equal(pastedAntigravity(log([rows[0], { ...rows[1], ...patch }])), null);
  }
});

test("Antigravity limits local excerpts to 100 turns, 65,536 characters per message and 512 Ki characters overall", () => {
  const hundred = Array.from({ length: 100 }, () => [user, model]).flat();
  assert.equal(pastedAntigravity(log(hundred)).pairs.length, 100);
  assert.equal(pastedAntigravity(log([...hundred, user, model])), null);
  for (const index of [0, 1]) {
    const rows = [{ ...user }, { ...model }];
    rows[index].content = "字".repeat(65536);
    assert.equal(pastedAntigravity(log(rows)).pairs.length, 1);
    rows[index].content += "字";
    assert.equal(pastedAntigravity(log(rows)), null);
  }
  const text = log([user, model]).padEnd(512 * 1024);
  assert.equal(pastedAntigravity(text).pairs.length, 1);
  assert.equal(pastedAntigravity(text + " "), null);
});

test("Antigravity discards complete adjacent single tool calls, results and interim narration", () => {
  const item = { name: "view_file", args: { AbsolutePath: "private-path" } };
  const call = { ...model, content: "private-comment", tool_calls: [item] };
  const result = { type: "GENERIC", source: "MODEL", content: "<tool_output>private-result</tool_output>" };
  const rows = [user, system, call, result, { ...call, content: undefined }, result, model];
  assert.deepEqual(pastedAntigravity(log(rows)), { pairs: [{ request, reply }], excerpt: true });
  for (const tail of [[call], [call, result], [call, model], [call, system, result, model],
    [call, { ...result, status: "RUNNING" }, model], [call, { ...result, source: "SYSTEM" }, model],
    [call, { ...result, truncated_fields: ["content"] }, model], [call, result, result, model],
    [{ ...call, tool_calls: [item, item] }, result, model], [{ ...call, tool_calls: [{ ...item, hidden: true }] }, result, model]]) {
    assert.equal(pastedAntigravity(log([user, model, user, ...tail])), null);
  }
  assert.equal(pastedAntigravity(log(rows).replace('"args":', '"a\\u0072gs":null,"args":')), null);
});
