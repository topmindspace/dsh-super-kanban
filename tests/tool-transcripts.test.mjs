import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readLocalIndex } from "../server/local-sources.mjs";
import { readExternalTurn } from "../server/external-turn.mjs";
import { readToolHistory, readToolTranscript } from "../server/tool-transcripts.mjs";
import { toolFixture, request, reply, secret, jsonl, resumeTool } from "./helpers/tool-transcripts.mjs";

function sample(t, tool) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-turn-test-"));
  const f = toolFixture(home, tool);
  t.after(() => {
    if (f.db?.isOpen) f.db.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  return { ...f, home, read: (row, env = {}) => readToolTranscript(row, { home, env }),
    history: row => readToolHistory(row, { home, env: {} }) };
}

async function rejectBoth(f, reason = /incomplete|changed/) {
  const row = await f.row();
  assert.throws(() => f.read(row), reason);
  assert.throws(() => f.history(row), reason);
}

async function acceptBoth(f) {
  const row = await f.row();
  assert.deepEqual(f.read(row), { request, reply });
  assert.deepEqual(f.history(row), [{ request, reply }]);
}

for (const tool of ["codex", "claude", "opencode"]) test(tool + " returns one completed user/assistant pair and rejects mismatched identity", async t => {
  const f = sample(t, tool);
  const ref = await f.row();
  assert.deepEqual(f.read(ref), { request, reply });
  assert.throws(() => f.read({ ...ref, nativeId: "../another" }), /unsupported/);
  assert.throws(() => f.read({ ...ref, at: ref.at + 10 }), /changed/);
  assert.throws(() => f.read({ ...ref, directory: path.dirname(ref.directory) }), /changed|missing/);
});

for (const tool of ["codex", "claude", "opencode"]) test(tool + " projects confirmed progress and references without exposing tool data", async t => {
  const f = sample(t, tool), row = await f.row();
  const input = { tool, directory: f.directory, ids: [f.id] };
  const review = () => readExternalTurn({ row, input, language: "en" }, readLocalIndex, { home: f.home, env: {} });
  const result = await review();
  assert.ok(!JSON.stringify(result).includes(secret));
  assert.ok(!JSON.stringify(result).includes(f.id));
  assert.equal(result.insight.goal, request);
  assert.equal(result.insight.progress, 70);
  assert.deepEqual(result.insight.artifacts.map(x => x.ref), ["docs/payment.md"]);
  // A same-title edit can retain the source index's timestamp.
  if (tool === "opencode") f.part("c2", "answer", { type: "text", text: "Progress: 80%" });
  else {
    f.replace(JSON.parse(JSON.stringify(f.rows).replaceAll("70%", "80%")));
    if (tool === "claude") fs.utimesSync(f.log, new Date(row.at + 1000), new Date(row.at + 1000));
  }
  if (tool === "claude") await assert.rejects(review(), /changed/);
  else {
    const updated = await review();
    assert.notEqual(updated.revision, result.revision);
    assert.equal(updated.insight.progress, 80);
  }
});

test("Codex joins text fragments verbatim across native and legacy events without duplicating turns", async t => {
  const f = sample(t, "codex");
  const blocks = (type, text) => [text.slice(0, 3), text.slice(3, 13), text.slice(13)].map(text => ({ type, text }));
  f.rows[4].payload.item.content = blocks("text", request);
  f.rows[6].payload.item.content = blocks("Text", reply);
  f.replace(f.rows);
  await acceptBoth(f);
  f.rows.splice(7, 0, f.event("agent_message", { message: reply }));
  f.rows.splice(5, 0, f.event("user_message", { message: request }));
  f.replace(f.rows);
  await acceptBoth(f);
  resumeTool("codex", f, [followUp]);
  const row = await f.row(), input = { tool: row.tool, directory: row.directory, ids: [row.nativeId] };
  assert.deepEqual(f.read(row), followUp);
  assert.deepEqual(f.history(row), [{ request, reply }, followUp]);
  const { insight } = await readExternalTurn({ row, input, language: "en", history: true }, readLocalIndex, { home: f.home, env: {} });
  assert.equal(insight.progress, 82);
  assert.ok(!JSON.stringify(insight).includes(secret));
});

test("Codex never upgrades an ineligible structured answer through its legacy echo", async t => {
  const f = sample(t, "codex");
  for (const patch of [{ phase: "commentary" }, { isHidden: true }, { isSynthetic: true }, { isMeta: true },
    { content: [{ type: "Text", text: reply, ignored: true }] }]) {
    const rows = structuredClone(f.rows);
    Object.assign(rows[6].payload.item, patch);
    rows.splice(7, 0, f.event("agent_message", { message: reply }));
    f.replace(rows);
    await rejectBoth(f);
  }
  const echo = f.event("agent_message", { message: secret });
  const final = f.event("agent_message", { message: reply, phase: "final_answer" });
  f.replace([...f.rows.slice(0, 6), echo, ...f.rows.slice(6)]);
  await acceptBoth(f);
  f.replace([...f.rows.slice(0, 6), echo, final, f.rows.at(-1)]);
  await acceptBoth(f);
  f.replace([...f.rows.slice(0, 4), f.event("user_message", { message: request }),
    f.event("agent_message", { message: reply }), f.rows.at(-1)]);
  await acceptBoth(f);
});

test("Codex excludes internal and delegated sources before discovery, paging, intake and transcript checks", async t => {
  const f = sample(t, "codex"), original = await f.row();
  const read = args => readLocalIndex({ tool: "codex", ...args }, { home: f.home, env: {} });
  const setSource = f.db.prepare("UPDATE threads SET source=?, thread_source=?");
  for (const [source, kind] of [
    ['{"internal":"guardian"}', "user"], ['{"internal":"memory_consolidation"}', "user"],
    ["internal_guardian", null], ['"subagent_review"', null], ["subagent_thread_spawn_parent_d1", null],
    ["cli", "memory_consolidation"],
  ]) {
    setSource.run(source, kind);
    assert.deepEqual((await read({ discover: true })).directories, []);
    assert.deepEqual((await read({ matchDirectories: [f.directory] })).directories, []);
    assert.equal((await read({ directory: f.directory, matchOnly: true })).matched, false);
    for (const q of [{}, { ids: [f.id] }, { importSince: original.at, page: { filter: "new" } }])
      assert.deepEqual((await read({ directory: f.directory, ...q })).rows, []);
    assert.throws(() => f.read(original), /changed/);
    assert.throws(() => f.history(original), /changed/);
  }
  setSource.run("exec", "user");
  await acceptBoth(f);
});

test("Codex turn events supersede older text and do not trust role=user context or raw assistant output", async t => {
  const f = sample(t, "codex");
  const ref = await f.row();
  const append = (...rows) => {
    f.replace([...f.rows, ...rows]);
    assert.throws(() => f.read(ref), /incomplete/);
  };
  const turn = (...args) => f.event(...args);
  for (const extra of ["task_started", "turn_aborted", "error", "thread_rolled_back", "task_failed", "user_message"]) append(turn(extra));
  append({ type: "response_item", payload: { type: "message", role: "user", message: secret } });
  for (const changes of [{ turn_id: "wrong" }, { last_agent_message: secret }, { status: "failed" }]) {
    f.replace([...f.rows.slice(0, -1), turn("task_complete", { last_agent_message: reply, ...changes })]);
    assert.throws(() => f.read(ref), /incomplete/);
  }
  const start = turn("task_started");
  const requestEvent = turn("user_message", { message: "new question" });
  const replyEvent = turn("agent_message", { message: "new answer", phase: "final_answer" });
  const done = turn("task_complete", { last_agent_message: "new answer" });
  append(start, replyEvent, done);
  append(start, requestEvent, turn("turn_aborted"), replyEvent, done);
  append(start, requestEvent, turn("agent_message", { message: "new answer", phase: "commentary" }), done);
  append(start, requestEvent, turn("agent_message", { message: "new answer", phase: "hidden" }), done);
  append(start, requestEvent, turn("agent_message", { message: "new answer", synthetic: true }), done);
  append(turn("task_started", { root_turn_id: "other" }), requestEvent, replyEvent, done);
  f.replace([...f.rows, start, requestEvent, replyEvent, done]);
  assert.deepEqual(f.read(ref), { request: "new question", reply: "new answer" });
});

test("Codex verifies the current index, origin and exact path before using a rollout", async t => {
  const f = sample(t, "codex"), ref = await f.row();
  f.db.exec("UPDATE threads SET archived = 1");
  assert.throws(() => f.read(ref), /changed/);
  f.db.exec("UPDATE threads SET archived = 0");
  f.db.prepare("UPDATE threads SET rollout_path = ?").run(path.join(f.home, path.basename(f.log)));
  assert.throws(() => f.read(ref), /unsupported/);
  f.db.prepare("UPDATE threads SET rollout_path = ?").run(f.log);
  for (const change of [{ id: "foreign" }, { source: "subagent" }, { cwd: f.home }]) {
    f.replace([{ type: "session_meta", payload: { ...f.rows[0].payload, ...change } }, ...f.rows.slice(1)]);
    assert.throws(() => f.read(ref), /changed/);
  }
});

test("Codex rejects foreign attribution and hidden messages even when only the latest turn is requested", async t => {
  const f = sample(t, "codex");
  for (const mutate of [
    rows => { rows[3].payload.root_turn_id = "another"; },
    rows => { rows[6].payload.turn_attribution = { parent_turn_id: "another" }; },
    rows => { rows[4].payload.item.role = "assistant"; },
    rows => { rows[6].payload.item.role = "user"; },
    rows => { rows[0].payload.agent_type = "review"; },
    rows => { rows[0].payload.attached_thread = true; },
    rows => { rows[1].payload.thread_id = "foreign"; },
    rows => { rows[1].payload.turn_attribution = { root_turn_id: "parent" }; },
    rows => { rows[3].payload.thread_id = "foreign"; },
    rows => { rows[4].payload.item.turn_id = "another"; },
    rows => { rows[4].isHidden = true; },
    rows => { rows[4].payload.isSynthetic = true; },
    rows => { rows[4].payload.item.isInternal = true; },
    rows => { rows[6].payload.hidden = true; },
    rows => { rows[6].payload.item.isMeta = true; },
    rows => { rows[6].payload.item.content[0].ignored = true; },
    rows => { rows[7].payload.visible = false; },
  ]) {
    const rows = structuredClone(f.rows);
    mutate(rows);
    f.replace(rows);
    await rejectBoth(f);
  }
  f.rows[4].payload.item.content.push({ type: "text", isSynthetic: true, text: secret });
  f.replace(f.rows);
  await acceptBoth(f);
});

test("Codex requires matched tool results before a final answer and never returns tool text", async t => {
  const f = sample(t, "codex");
  const tool = (type, id) => ({ type: "response_item", payload: { type, call_id: id, output: secret } });
  const insert = (...items) => f.replace([...f.rows.slice(0, -2), ...items, ...f.rows.slice(-2)]);
  for (const type of ["function_call", "custom_tool_call"]) {
    const call = tool(type, "a"), result = tool(type + "_output", "a");
    const other = type === "function_call" ? "custom_tool_call_output" : "function_call_output";
    const foreign = { ...result, payload: { ...result.payload, thread_id: "foreign" } };
    for (const items of [[call], [result], [call, tool(type + "_output", "b")], [call, result, result],
      [call, foreign], [call, tool(other, "a")]]) {
      insert(...items);
      await rejectBoth(f);
    }
    insert(call, result);
    await acceptBoth(f);
  }
});

for (const tool of ["codex", "claude"]) test(tool + " recovers a complete latest turn across a long tool result", async t => {
  const f = sample(t, tool);
  const latest = { request: "Verify the fix", reply: "Ready for review." };
  resumeTool(tool, f, [latest]);
  // Exercise both overlapping windows and a gap between them.
  const output = "x".repeat((tool === "codex" ? 9 : 5) * 1024 * 1024);
  if (tool === "codex") {
    f.rows.splice(-2, 0,
      { type: "response_item", payload: { type: "function_call", call_id: "check" } },
      { type: "response_item", payload: { type: "function_call_output", call_id: "check", output } });
  } else {
    f.rows.at(-2).parentUuid = "checked";
    f.rows.splice(-2, 0,
      f.line("assistant", [{ type: "tool_use", id: "check" }], "resumed-0", "checking", "tool_use"),
      f.line("user", [{ type: "tool_result", tool_use_id: "check", content: output }], "checking", "checked"));
  }
  f.replace(f.rows);
  assert.deepEqual(f.read(await f.row()), latest);
  // A missing reply or broken tool chain must not revive the earlier pair.
  f.replace(f.rows.slice(0, -2));
  const unfinished = await f.row();
  assert.throws(() => f.read(unfinished), /incomplete/);
  f.rows.splice(-4, 1);
  f.replace(f.rows);
  const broken = await f.row();
  assert.throws(() => f.read(broken), /incomplete/);
});

test("long chats use finite windows, reject truncated or oversized turns and notice replacement", async t => {
  const f = sample(t, "codex"), ref = await f.row();
  const large = { type: "response_item", payload: { type: "function_call_output", output: "X".repeat(5 * 1024 * 1024) } };
  f.replace([f.rows[0], large, ...f.rows.slice(1)]);
  const read = fs.readSync;
  let total = 0, replace = false;
  t.mock.method(fs, "readSync", (...args) => {
    const len = read(...args);
    total += len;
    if (replace) { replace = false; fs.appendFileSync(f.log, jsonl([f.event("task_started")])); }
    return len;
  });
  assert.deepEqual(f.read(ref), { request, reply });
  assert.ok(total <= 8 * 1024 * 1024 + 1);
  f.replace([...f.rows.slice(0, 5), large, ...f.rows.slice(5)]);
  assert.throws(() => f.read(ref), /incomplete|oversize/);
  f.replace(f.rows);
  fs.appendFileSync(f.log, '{"type":');
  assert.throws(() => f.read(ref), /incomplete/);
  f.replace(f.rows);
  replace = true;
  assert.throws(() => f.read(ref), /changed/);
});

for (const tool of ["codex", "claude", "opencode"]) test(tool + " refuses redirected logs, database or parent directory", async t => {
  const f = sample(t, tool), ref = await f.row();
  const file = f.log || f.file;
  fs.linkSync(file, file + ".hardlink");
  assert.throws(() => f.read(ref), /unsupported/);
  fs.unlinkSync(file + ".hardlink");
  if (tool !== "opencode") {
    fs.renameSync(file, file + ".other");
    fs.symlinkSync(file + ".other", file);
    assert.throws(() => f.read(ref), /unsupported/);
    fs.unlinkSync(file);
    fs.renameSync(file + ".other", file);
  } else f.db.close(); // Release the SQLite writer before moving its parent on Windows.
  const parent = path.dirname(file);
  fs.renameSync(parent, parent + ".other");
  fs.symlinkSync(parent + ".other", parent, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => f.read(ref), /unsupported/);
});

test("Claude requires an unbroken user/tool-result/assistant chain, no stale, hidden or interrupted answer", async t => {
  const f = sample(t, "claude");
  const end = f.rows.at(-2), prefix = f.rows.slice(0, -2);
  for (const change of [{ parentUuid: "unexpected" }, { isApiErrorMessage: true }, { isMeta: true }, { isSidechain: true },
    { userType: "internal" }, { message: { ...end.message, content: [{ type: "text", hidden: true, text: secret }] } },
    { sessionId: "foreign" }, { cwd: f.home }, { message: { ...end.message, stop_reason: "max_tokens" } },
    { message: { ...end.message, content: [{ type: "thinking", text: secret }] } }]) {
    f.replace([...prefix, { ...end, ...change }]);
    const ref = await f.row();
    assert.throws(() => f.read(ref), /incomplete|changed/);
  }
  for (const extra of [f.line("user", "next question", "answer", "next"), f.rows[0], { type: "last-prompt", leafUuid: "other" }]) {
    f.replace([...f.rows, extra]);
    const ref = await f.row();
    assert.throws(() => f.read(ref), /incomplete/);
  }
  f.replace([...f.rows, f.line("user", "next question", "answer", "next"),
    f.line("assistant", [{ type: "text", text: "done" }], "next", "final", "end_turn")]);
  assert.deepEqual(f.read(await f.row()), { request: "next question", reply: "done" });
});

test("Claude validates nested identity and visibility before either preview", async t => {
  const f = sample(t, "claude");
  for (const [index, patch] of [
    [2, { sessionId: "foreign" }], [2, { isSynthetic: true }], [2, { isMeta: true }],
    [5, { hidden: true }], [5, { internal: true }], [5, { parentUuid: "foreign" }],
  ]) {
    const rows = structuredClone(f.rows);
    Object.assign(rows[index].message, patch);
    f.replace(rows);
    await rejectBoth(f);
  }
  f.rows.at(-2).message.content.push({ type: "text", isHidden: true, text: secret });
  f.replace(f.rows);
  await acceptBoth(f);
});

test("Claude never derives a main directory, title or answer from nested agents", async t => {
  const f = sample(t, "claude");
  const read = args => readLocalIndex({ tool: "claude", ...args }, { home: f.home, env: {} });
  const other = path.join(f.home, "work-test");
  const child = { ...f.rows[2], cwd: other, agentId: "worker" };
  const rename = { type: "custom-title", sessionId: f.id, customTitle: "Payments" };
  f.replace([child, ...f.rows, rename, { ...rename, agentId: "worker", customTitle: secret }]);
  assert.deepEqual((await read({ discover: true })).directories.map(r => r.directory), [f.directory]);
  assert.deepEqual((await read({ matchDirectories: [other, f.directory] })).directories, [f.directory]);
  assert.equal((await read({ directory: other, matchOnly: true })).matched, false);
  assert.deepEqual((await read({ directory: other, ids: [f.id] })).rows, []);
  assert.equal((await f.row()).title, "Payments");
  await acceptBoth(f);
  for (const patch of [{ isSidechain: true }, { agentId: "worker" }, { parent_tool_use_id: "call" }]) {
    const rows = structuredClone(f.rows);
    Object.assign(rows[5].message, patch);
    f.replace(rows);
    await rejectBoth(f);
  }
});

test("Claude pairs parallel tools across separate user records and requires a unique matching chain", async t => {
  const f = sample(t, "claude");
  f.rows[3].message.content = ["call-a", "call-b"].map(id => ({ type: "tool_use", id, input: secret }));
  const result = (id, parent, uuid) => ({
    ...f.line("user", [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text: secret }] }], parent, uuid),
    sourceToolAssistantUUID: "call",
  });
  const a = result("call-a", "first-result", "result"), b = result("call-b", "call", "first-result");
  const write = second => f.replace([...f.rows.slice(0, 4), b, second, ...f.rows.slice(5)]);
  write(a);
  await acceptBoth(f);
  const cycle = { ...b, uuid: "call" };
  f.replace([...f.rows.slice(0, 4), cycle, { ...a, parentUuid: "call" }, ...f.rows.slice(5)]);
  await rejectBoth(f);
  for (const bad of [result("call-b", "first-result", "result"), result("call-a", "call", "result"),
    { ...a, sourceToolAssistantUUID: "another" }, { ...a, message: { ...a.message, content: [...a.message.content, { type: "text", text: secret }] } }]) {
    write(bad);
    await rejectBoth(f);
  }
});

test("Claude keeps tool-originated user text and delegated text blocks out of the visible pair", async t => {
  const f = sample(t, "claude");
  f.replace([...f.rows.slice(0, 2), { ...f.rows[2], sourceToolAssistantUUID: "other" }, ...f.rows.slice(3)]);
  await rejectBoth(f);
  const childText = { type: "text", text: secret, agentId: "child" };
  f.rows[2].message.content = [{ type: "text", text: request }, childText];
  f.rows[5].message.content.push({ ...childText, isSidechain: true });
  f.replace(f.rows);
  await acceptBoth(f);
});

test("Claude rejects missing, duplicated and mismatched tool results in both modes", async t => {
  const f = sample(t, "claude");
  f.replace([...f.rows.slice(0, 4), { ...f.rows[5], parentUuid: "call" }, f.rows[6]]);
  await rejectBoth(f);
  const calls = ["call-a", "call-b"].map(id => ({ type: "tool_use", id, input: secret }));
  const result = id => ({ type: "tool_result", tool_use_id: id, content: secret });
  const [a, b] = [result("call-a"), result("call-b")];
  f.rows[3].message.content = calls;
  for (const results of [[a], [a, a], [b, result("unknown")]]) {
    f.rows[4].message.content = results;
    f.replace(f.rows);
    await rejectBoth(f);
  }
  f.rows[4].message.content = [b, a];
  f.replace(f.rows);
  await acceptBoth(f);
});

test("OpenCode never borrows an earlier answer from an incomplete, reverted or compacted session", async t => {
  const f = sample(t, "opencode"), ref = await f.row();
  for (const change of [{ finish: "length" }, { finish: "tool-calls" }, { parentID: "other" },
    { summary: true }, { error: { message: secret } }, { path: { cwd: f.home } }, { time: { created: f.at - 10 } }]) {
    f.message("answer", f.at - 10, { ...f.final, ...change });
    assert.throws(() => f.read(ref), /incomplete/);
  }
  f.message("answer", f.at - 10, f.final);
  for (const field of ["revert", "time_compacting", "time_archived", "parent_id"]) {
    f.db.exec("UPDATE session SET " + field + " = 1");
    assert.throws(() => f.read(ref), /changed/);
    f.db.exec("UPDATE session SET " + field + " = NULL");
  }
  f.message("new", f.at, { role: "user" });
  assert.throws(() => f.read(ref), /incomplete/);
  f.db.exec("ALTER TABLE session ADD COLUMN owner_id TEXT");
  assert.throws(() => f.read(ref), /unsupported/);
});

test("OpenCode rejects non-tables, malformed, mismatched and excessive parts", async t => {
  const f = sample(t, "opencode"), ref = await f.row();
  f.part("c4", "answer", { type: "step-finish", reason: "length" });
  assert.throws(() => f.read(ref), /incomplete/);
  f.part("c4", "answer", { type: "step-finish", reason: "stop" });
  f.part("c5", "answer", { type: "text", text: secret, hidden: true });
  assert.deepEqual(f.read(ref), { request, reply });
  f.part("c2", "answer", { type: "text", text: secret, messageID: "another" });
  assert.throws(() => f.read(ref), /changed/);
  f.part("c2", "answer", { type: "text", text: "z".repeat(70000) });
  assert.throws(() => f.read(ref), /oversize/);
  f.db.exec("UPDATE part SET data='{' WHERE id='c2'");
  assert.throws(() => f.read(ref), /oversize|incomplete/);
  f.db.exec("ALTER TABLE part RENAME TO private; CREATE VIEW part AS SELECT * FROM private");
  assert.throws(() => f.read(ref), /unsupported/);
});

test("OpenCode verifies each intermediate tool's ownership and result without opening its output", async t => {
  const f = sample(t, "opencode");
  const call = { role: "assistant", parentID: "first", finish: "tool-calls" };
  for (const patch of [{ path: { cwd: f.home } }, { parentID: "other" }, { isInternal: true }, { isMeta: true }]) {
    f.message("call", f.at - 20, { ...call, ...patch });
    await rejectBoth(f);
  }
  f.message("call", f.at - 20, call);
  f.db.exec("DELETE FROM part WHERE message_id='call'");
  await rejectBoth(f);
  const complete = { type: "tool", state: { status: "completed", output: secret } };
  for (const patch of [{ state: { status: "pending" } }, { state: { status: "running" } },
    { sessionID: "another" }, { messageID: "another" }, { id: "foreign" }]) {
    f.part("b", "call", { ...complete, ...patch });
    await rejectBoth(f);
  }
  f.part("b", "call", complete);
  f.part("b1", "call", { type: "step-finish", reason: "tool-calls" });
  await acceptBoth(f);
});

test("OpenCode respects parent and hidden markers on user, assistant and text parts in both modes", async t => {
  const f = sample(t, "opencode");
  for (const patch of [{ parentID: "foreign" }, { isSynthetic: true }, { visible: false }, { ignored: true }]) {
    f.message("first", f.at - 30, { role: "user", ...patch });
    await rejectBoth(f);
  }
  f.message("first", f.at - 30, { role: "user" });
  for (const patch of [{ isHidden: true }, { internal: true }, { isMeta: true }]) {
    f.message("answer", f.at - 10, { ...f.final, ...patch });
    await rejectBoth(f);
  }
  f.message("answer", f.at - 10, f.final);
  f.part("c5", "answer", { type: "text", text: secret, isInternal: true });
  f.part("c6", "answer", { type: "text", text: secret, display: false });
  await acceptBoth(f);
});

test("tools without a verified transcript format stay metadata-only", () => {
  for (const tool of ["antigravity", "workbuddy", "unknown"]) {
    assert.throws(() => readToolTranscript({ tool, nativeId: "example", directory: path.resolve("demo"), at: 1 },
      { home: path.resolve("no-access"), env: {} }), /unsupported/);
  }
});

const followUp = { request: "Check accessibility", reply: "Progress: 82%\nDeliverable: docs/accessibility.md" };
for (const tool of ["codex", "claude", "opencode"]) {
  test(tool + " returns only complete visible pairs in chronological order, never a partial history", async t => {
    const f = sample(t, tool);
    assert.deepEqual(f.history(await f.row()), [{ request, reply }]);
    const turns = [followUp, { request: "Confirm acceptance", reply: "Waiting for approval" }];
    resumeTool(tool, f, turns);
    const ref = await f.row();
    assert.deepEqual(f.history(ref), [{ request, reply }, ...turns]);
    assert.deepEqual(f.read(ref), turns.at(-1));
    assert.throws(() => f.history({ ...ref, at: ref.at + 1 }), /changed/);
    if (tool === "codex") f.replace([...f.rows, f.event("task_started", { turn_id: "later" })]);
    if (tool === "claude") f.replace([...f.rows, f.line("user", "later", "resumed-1-answer", "new")]);
    if (tool === "opencode") f.message("later", f.at + 50, { role: "user" });
    const changed = await f.row();
    assert.throws(() => f.history(changed), /incomplete/);
    assert.throws(() => f.read(changed), /incomplete/);
  });

  test(tool + " a failed earlier reply never becomes part of a successful retry", async t => {
    const f = sample(t, tool);
    if (tool === "codex") f.rows.at(-1).payload.status = "failed";
    if (tool === "claude") f.rows.at(-2).isApiErrorMessage = true;
    if (tool === "opencode") f.message("answer", f.at - 10, { ...f.final, error: { message: secret } });
    resumeTool(tool, f, [followUp]);
    const ref = await f.row();
    assert.deepEqual(f.read(ref), followUp);
    assert.throws(() => f.history(ref), /incomplete/);
  });

  test(tool + " history accepts 100 pairs and rejects 101 rather than trimming a turn", async t => {
    for (const count of [100, 101]) {
      const f = sample(t, tool);
      const turns = Array.from({ length: count - 1 }, (_, i) => ({ request: "Step " + i, reply: "Result " + i }));
      resumeTool(tool, f, turns);
      const ref = await f.row();
      if (count === 100) assert.deepEqual(f.history(ref), [{ request, reply }, ...turns]);
      else assert.throws(() => f.history(ref), /oversize/);
      assert.deepEqual(f.read(ref), turns.at(-1));
    }
  });

  test(tool + " enforces both per-message and aggregate character limits before returning any history", async t => {
    const full = "x".repeat(65536);
    for (const extra of [0, 1]) {
      const f = sample(t, tool);
      const last = { request: full, reply: full.slice(request.length + reply.length - extra) };
      resumeTool(tool, f, [...Array(3).fill({ request: full, reply: full }), last]);
      const ref = await f.row();
      if (extra) assert.throws(() => f.history(ref), /oversize/);
      else assert.equal(f.history(ref).length, 5);
      assert.deepEqual(f.read(ref), last);
    }
    const f = sample(t, tool);
    resumeTool(tool, f, [{ request: full + "x", reply: "ok" }, followUp]);
    const ref = await f.row();
    assert.throws(() => f.history(ref), /oversize/);
    assert.deepEqual(f.read(ref), followUp);
  });
}

test("Codex never combines a rolled-back, duplicated or child turn with the active conversation", async t => {
  const f = sample(t, "codex");
  resumeTool("codex", f, [followUp]);
  const ref = await f.row(), start = f.rows.at(-5), older = f.rows.slice(0, -5);
  for (const prefix of [[f.event("thread_rolled_back")], [{ type: "compacted" }], older.slice(1)]) {
    f.replace([...older, ...prefix, ...f.rows.slice(-5)]);
    assert.throws(() => f.history(ref), /incomplete/);
  }
  for (const change of [{ turn_attribution: { parent_turn_id: "turn" } }, { thread_id: "another" }]) {
    f.replace([...older, { ...start, payload: { ...start.payload, ...change } }, ...f.rows.slice(-4)]);
    assert.throws(() => f.history(ref), /incomplete/);
  }
  older.at(-1).payload.completed_at = 200;
  f.replace([...older, { ...start, payload: { ...start.payload, started_at: 199 } }, ...f.rows.slice(-4)]);
  assert.throws(() => f.history(ref), /incomplete/);
  f.replace(f.rows);
  fs.truncateSync(f.log, 16 * 1024 * 1024 + 1);
  assert.throws(() => f.history(ref), /oversize/);
});

test("Claude history cannot splice a different parent, a compacted summary or a pending queue", async t => {
  const f = sample(t, "claude");
  resumeTool("claude", f, [followUp]);
  for (const change of [{ parentUuid: "first" }, { parentUuid: null }, { uuid: "first" }, { isCompactSummary: true }]) {
    f.replace([...f.rows.slice(0, -3), { ...f.rows.at(-3), ...change }, ...f.rows.slice(-2)]);
    const ref = await f.row();
    assert.throws(() => f.history(ref), /incomplete/);
  }
  f.replace([...f.rows, f.rows[0]]);
  const ref = await f.row();
  assert.throws(() => f.history(ref), /incomplete/);
  f.rows.at(-3).timestamp = "2026-12-24T12:00:00Z";
  f.rows.at(-2).timestamp = "2026-12-24T11:59:00Z";
  f.replace(f.rows);
  const changed = await f.row();
  assert.throws(() => f.history(changed), /incomplete/);
});

test("OpenCode history rejects a parallel reply, an overlapping turn or a compaction marker", async t => {
  const f = sample(t, "opencode");
  resumeTool("opencode", f, [followUp]);
  const ref = await f.row();
  f.message("fork", f.at + 1, { ...f.final, time: { created: f.at + 1, completed: f.at + 2 } });
  assert.throws(() => f.history(ref), /incomplete/);
  f.db.exec("DELETE FROM message WHERE id='fork'");
  f.message("answer", f.at - 10, { ...f.final, time: { created: f.at - 10, completed: f.at + 20 } });
  assert.throws(() => f.history(ref), /incomplete/);
  f.message("answer", f.at - 10, f.final);
  f.part("a3", "first", { type: "compaction", auto: true });
  assert.throws(() => f.history(ref), /incomplete/);
});
