import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { pastedToolLog, readTranscriptRow } from "../server/manual-transcript.mjs";
import { pastedAntigravity } from "../server/antigravity-transcript.mjs";
import { createSessionInsights } from "../server/session-insights.mjs";

const log = rows => rows.map(row => JSON.stringify(row)).join("\n");
const parse = rows => pastedToolLog(log(rows));
const block = text => ({ type: "text", text });
const hidden = "private-sentinel";
const request = "检查页面布局", reply = "摘要：已调整按钮\n进度：65%\n下一步：核对手机端";
const rules = createSessionInsights(s => s);
const timestamp = "2026-01-01T00:00:00.000Z";
const header = { type: "session", version: 3, id: "demo", timestamp, cwd: "/" + hidden };
const entry = (id, parentId, message) => ({ type: "message", timestamp, id, parentId, message });
const user = (id, parentId, content = request) => entry(id, parentId, { role: "user", content });
const assistant = (id, parentId, content = [block(reply)], stopReason = "stop") =>
  entry(id, parentId, { role: "assistant", content, stopReason });
const pi = [header, user("u", null), assistant("a", "u")];

test("pi v3 uses the last persisted ancestry, never follows parentSession or imports discarded messages", () => {
  const rows = [{ ...header, parentSession: "/" + hidden }, { type: "model_change", id: "0", parentId: null },
    entry("s", "0", { role: "system", sections: [hidden] }),
    user("1", "s", [block(request)]), assistant("2", "1", [block("已复核。")]),
    user("3", "2", hidden), assistant("4", "3", [block(hidden)]),
    { type: "branch_summary", id: "5", parentId: "2", fromId: "4", summary: hidden },
    { type: "compaction", id: "6", parentId: "5", retainedTail: [hidden], summary: hidden },
    user("7", "6", "继续"),
    assistant("8", "7", [{ type: "thinking", thinking: hidden }, block(hidden),
      { type: "toolCall", name: "read", id: "call", arguments: { path: hidden } }], "toolUse"),
    entry("9", "8", { role: "toolResult", toolCallId: "call", toolName: "read", content: [block(hidden)], isError: false }),
    assistant("10", "9", [{ type: "thinking", thinking: hidden }, { ...block(reply), textSignature: hidden }]),
    { type: "session_info", name: hidden, id: "11", parentId: "10" }];
  const input = parse(rows);
  assert.deepEqual(input, { pairs: [{ request, reply: "已复核。" }, { request: "继续", reply }], source: "pi", excerpt: true });
  const review = rules.historyInsight(input.pairs);
  assert.equal(review.progress, 65);
  assert.deepEqual(review.nextSteps, ["核对手机端"]);
  assert.ok(!JSON.stringify([input, review]).includes(hidden));
  for (const patch of [{ toolCallId: "other" }, { isError: true }, { toolName: "other" }]) {
    assert.equal(parse(rows.map(r => r.id === "9" ? { ...r, message: { ...r.message, ...patch } } : r)), null);
  }
  for (const tail of [rows.slice(0, -2), rows.slice(0, -3), rows.filter(row => row.id !== "9")]) assert.equal(parse(tail), null);
});

test("pi refuses a broken tree, unsupported version, ambiguous content or unfinished last branch", () => {
  for (const tail of [user("pending", "a"), user("4", "ghost"), user("u", null), header,
    user("c", "c"), assistant("x", "a"), { type: "context_edit", id: "edited", parentId: "a" },
    { ...assistant("x", "u"), hidden: true }, assistant("d", "u", [{ type: "image", data: hidden }]),
    assistant("x", "u", [block("<tool_output>" + hidden)]), assistant("x", "u", [{ ...block(reply), visible: false }]),
    ...["aborted", "error", "length", "pending", "toolUse"].map(reason => assistant("x", "u", [block(reply)], reason))]) {
    assert.equal(parse([...pi, tail]), null);
  }
  assert.equal(parse([{ ...header, version: 4 }, ...pi.slice(1)]), null);
  assert.equal(parse([header, assistant("a", "u"), user("u", null)]), null);
  assert.equal(parse([header, user("u", null, [block(request), { type: "image" }]), pi[2]]), null);
});

test("pi 0.84 Responses signatures exclude commentary and require an unambiguous final answer", () => {
  const signed = (text, phase) => ({ ...block(text), textSignature: JSON.stringify({ v: 1, id: "msg", phase }) });
  const progress = signed(hidden, "commentary"), answer = signed(reply, "final_answer");
  const read = blocks => parse([header, user("u", null), assistant("a", "u", blocks)]);
  for (const blocks of [[progress, answer], [signed(reply)], [answer]]) {
    assert.deepEqual(read(blocks).pairs, [{ request, reply }]);
  }
  for (const blocks of [[progress], [answer, progress], [progress, block(hidden)], [block(hidden), answer],
    [signed(hidden, "private")], [{ ...answer, textSignature: {} }],
    [{ ...answer, textSignature: '{"v":1,"id":"a","phase":"commentary","phase":"final_answer"}' }]]) {
    assert.equal(read(blocks), null);
  }
});

const acp = (sessionUpdate, extra, promptId = "p") => ({
  timestamp: 1234,
  method: sessionUpdate === "turn_completed" ? "_x.ai/session/update" : "session/update",
  params: { sessionId: "grok-test", _meta: { promptId }, update: { sessionUpdate, ...extra } },
});
const question = acp("user_message_chunk", { content: block(request) });
const response = acp("agent_message_chunk", { content: block(reply) });
const terminal = acp("turn_completed", { prompt_id: "p", stop_reason: "end_turn" });
const grok = [question, response, terminal];

test("Grok Build joins text chunks in order after completed tools and checks terminal prompt ids", () => {
  const rows = [question, acp("agent_thought_chunk", { content: block(hidden) }),
    acp("agent_message_chunk", { content: block(hidden) }),
    acp("tool_call", { toolCallId: "t", status: "pending", rawInput: hidden }),
    acp("tool_call_update", { toolCallId: "t", status: "completed", content: [hidden] }),
    acp("agent_message_chunk", { content: block("Ready ") }), acp("agent_message_chunk", { content: block("for review") }),
    terminal, acp("user_message_chunk", { content: block("继续") }, "q"),
    acp("agent_message_chunk", { content: block(reply) }, "q"), acp("turn_completed", { prompt_id: "q", stop_reason: "end_turn" }, "q")];
  assert.deepEqual(parse(rows), { pairs: [{ request, reply: "Ready for review" }, { request: "继续", reply }], source: "grok", excerpt: true });
  assert.equal(parse(rows.slice(0, -1)), null);
  assert.equal(parse(rows.filter(row => row.params.update.sessionUpdate !== "tool_call_update")), null);
  assert.equal(parse(rows.filter(row => row.params.update.sessionUpdate !== "tool_call")), null);
});

test("Grok Build refuses mixed sessions, hidden output, repeated events, interruption or errors", () => {
  for (const middle of [
    { ...response, params: { ...response.params, sessionId: "other" } },
    { ...response, timestamp: 1000 }, acp("agent_message_chunk", { content: block(reply) }, "other"),
    acp("agent_message_chunk", { content: block(reply), hidden: true }),
    acp("agent_message_chunk", { content: block(reply), _meta: { subagentId: "private" } }),
    acp("agent_message_chunk", { content: { ...block(reply), visible: false } }),
    acp("agent_thought_chunk", { content: block(reply) }), acp("tool_call", { status: "failed", toolCallId: "t" }),
    question, terminal, { type: "unknown" }
  ]) assert.equal(parse([question, middle, terminal]), null);
  for (const end of [{ stop_reason: "error" }, { stop_reason: "cancelled" }, { stop_reason: "rate_limit" },
    { prompt_id: "other" }, { error: hidden }, { error_kind: "rate_limit" }]) {
    assert.equal(parse([question, response, acp("turn_completed", { ...terminal.params.update, ...end })]), null);
  }
  assert.equal(parse([...grok, ...grok]), null);
  assert.equal(parse(grok.map(row => ({ ...row, params: { ...row.params, _meta: { eventId: "replayed" } } }))), null);
});

test("Grok Build ignores known ACP configuration and usage events without projecting their payloads", () => {
  const meta = ["current_mode_update", "config_option_update", "session_info_update", "usage_update"]
    .map(kind => acp(kind, { data: hidden }));
  assert.deepEqual(parse([question, ...meta, response, terminal]).pairs, [{ request, reply }]);
  assert.equal(parse([question, ...meta, response]), null);
});

test("Grok ACP applies the main-session metadata checks to pasted and selected transcripts alike", () => {
  const selected = { source: "grok", raw: question.params.sessionId, count: grok.length };
  for (const mode of [undefined, selected, { ...selected, history: true }]) {
    const read = rows => pastedToolLog(log(rows), mode);
    const clean = structuredClone(grok);
    Object.assign(clean[0].params._meta, { session_kind: null, subagent_depth: 0, is_background: false });
    assert.deepEqual(read(clean).pairs, [{ request, reply }]);
    for (const flag of [{ session_kind: "subagent" }, { sessionKind: "subagent" }, { subagent_depth: 1 },
      { fork_parent_prompt_id: "p" }, { inherited_prefix_len: 1 }, { fork_context_source: "another" },
      { forked_at: 123 }, { is_archived: true }, { isDeleted: true }, { isBackground: true }]) {
      for (const index of [0, 1, 2]) {
        const rows = structuredClone(grok);
        Object.assign(rows[index].params._meta, flag);
        assert.equal(read(rows), null);
      }
    }
  }
});

test("hidden and child markers on ACP event, update or content metadata never expose either speaker", () => {
  const flags = [{ isMeta: true }, { ignored: true }, { isIgnored: true }, { isVisible: false },
    { display: false }, { isInternal: true }, { isSynthetic: true }, { syntheticPrompt: true },
    { synthetic_prompt: true }, { hideFromScrollback: true },
    { hostTurn: true }, { _meta: { hidden: true } }, { parentToolCallId: "other" },
    { parent_tool_call_id: "other" }, { subagentId: "other" }, { subagent_id: "other" },
    { parentSessionId: "other" }, { parent_session_id: "other" }, { session_kind: "subagent" }, { subagent_depth: 1 }];
  for (const flag of flags) for (const i of [0, 1]) for (const level of [0, 1, 2]) {
    const rows = structuredClone(grok);
    const { params } = rows[i];
    params.update.content.text = hidden;
    [params, params.update, params.update.content][level]._meta = flag;
    assert.equal(parse(rows), null);
  }
  for (const key of ["isMeta", "isIgnored", "parent_session_id", "_meta"]) {
    for (const i of [1, 2]) {
      const rows = structuredClone(pi);
      rows[i].message[key] = true;
      assert.equal(parse(rows), null);
    }
  }
});

const mirror = (role, text) => ({ role, message: { content: [block(text)] } });
const cursor = [mirror("user", "<user_query>\n" + request + "\n</user_query>"), mirror("assistant", reply),
  { type: "turn_ended", status: "success" }];
test("legacy Cursor mirror takes only the last successful turn and rejects ambiguous mixed thinking text", () => {
  const context = [{ type: "metadata", metadata: { overview: hidden } }, cursor[0], mirror("assistant", hidden)];
  const call = { role: "assistant", message: { content: [block(hidden), { type: "tool_use", name: "Read", input: hidden }] } };
  const rows = [...context, cursor[0], call, ...cursor.slice(1)];
  assert.deepEqual(parse(rows), { source: "cursor", pairs: [{ request, reply }], excerpt: true });
  for (const tail of [[], [call], [cursor[1]], [cursor[1], { type: "turn_ended", status: "error" }],
    [cursor[1], { ...cursor[2], error: hidden }], [cursor[1], cursor[2], cursor[0]],
    [mirror("assistant", reply + "\n\n" + hidden), cursor[2]],
    [mirror("assistant", "[REDACTED]"), cursor[2]],
    [mirror("assistant", "<thinking>masked</thinking>"), cursor[2]]]) {
    assert.equal(parse([...context, cursor[0], ...tail]), null);
  }
  assert.equal(parse([mirror("user", hidden), ...cursor.slice(1)]), null);
});

test("manual JSONL is bounded and never accepts duplicate keys, malformed tails or unknown role objects", () => {
  for (const rows of [pi, grok, cursor]) {
    const data = log(rows);
    assert.deepEqual(pastedToolLog(data.replaceAll("\n", "\r\n") + "\r\n"), parse(rows));
    for (const invalid of [data + "\n{", data.replace("\n", "\n\n"), data.padEnd(524289),
      data.replace('"text":', '"te\\u0078t":"hidden","text":'), "preamble\n" + data]) assert.equal(pastedToolLog(invalid), null);
  }
  for (const raw of [null, "text", {}, log([{ role: "user" }, { role: "assistant" }]), "[{}]", "[]", "{}\n".repeat(4097)]) {
    assert.equal(pastedToolLog(raw), null);
  }
  const many = [header];
  for (let i = 0; i < 101; i++) many.push(user("u" + i, i === 0 ? null : "a" + (i - 1)), assistant("a" + i, "u" + i));
  assert.equal(parse(many), null);
  assert.equal(parse(many.slice(0, -2)).pairs.length, 100);
  assert.equal(parse([...pi, assistant("b", "u", [block("a".repeat(65537))])]), null);
});

test("embedded parser works without node APIs and matched progress only prompts within the selected project", () => {
  const src = readFileSync(new URL("../client/transcript-review.js", import.meta.url), "utf8");
  const run = vm.runInNewContext([readTranscriptRow, pastedAntigravity, pastedToolLog, src, "({ pastedToolLog, matchingLogTask })"].join("\n"),
    { stepKey: rules.stepKey, goalInfoOf: task => task.goal }, { contextCodeGeneration: { strings: false, wasm: false } });
  for (const rows of [pi, grok, cursor]) assert.deepEqual(JSON.parse(JSON.stringify(run.pastedToolLog(log(rows)))), parse(rows));
  const task = { projectId: "a", title: "Renamed", notes: "已改按钮", goal: { text: request } };
  const draft = { goal: request, summary: task.notes, insight: { logSource: "grok" } };
  assert.equal(run.matchingLogTask([task], "a", draft), task);
  assert.ok(!run.matchingLogTask([task], "b", draft));
  assert.ok(!run.matchingLogTask([task], "a", { ...draft, insight: {} }));
  assert.ok(!run.matchingLogTask([task], "a", { ...draft, goal: "不同目标" }));
  for (const role of ["pi", "Grok Build", "Grok", "Cursor"]) {
    assert.deepEqual(rules.parsePasted("用户：" + request + "\n" + role + "：" + reply).pairs, [{ request, reply }]);
  }
  for (const rows of [grok, cursor]) assert.equal(rules.parsePasted("prelude\n" + log(rows.slice(0, 1))), null);
});
