// Minimal records matching the isolated Codex 0.180.0-alpha.5.1,
// Claude Code 2.1.177 and OpenCode 1.18.32 CLI captures.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readLocalIndex } from "../../server/local-sources.mjs";

export const request = "Check the mobile payment flow.";
export const reply = "Progress: 70%\nDeliverable: docs/payment.md";
export const secret = "non-public-tool-output";
export const jsonl = rows => rows.map(r => JSON.stringify(r) + "\n").join("");
export function toolFixture(home, tool) {
  const directory = path.join(home, "work", "test");
  const at = Date.now() - 1000;
  const id = randomUUID();
  const row = async () => {
    const { rows } = await readLocalIndex({ tool, directory, ids: [id] }, { home, env: {} });
    return rows[0];
  };
  const write = (file, rows) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, jsonl(rows));
  };
  const sqlite = file => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    return new DatabaseSync(file);
  };
  if (tool === "codex") {
    const root = path.join(home, ".codex");
    const log = path.join(root, "sessions", "2026", "12", "24", "rollout-2026-12-24T10-00-01-" + id + ".jsonl");
    const db = sqlite(path.join(root, "state_5.sqlite"));
    db.exec("CREATE TABLE threads(id TEXT PRIMARY KEY, title, source, thread_source, updated_at_ms, cwd, rollout_path, archived DEFAULT 0)");
    db.prepare("INSERT INTO threads(id,title,source,thread_source,updated_at_ms,cwd,rollout_path) VALUES (?,?,?,?,?,?,?)")
      .run(id, "Payments", "exec", "user", at, directory, log);
    const event = (type, fields) => ({ type: "event_msg", payload: { type, turn_id: "turn", ...fields } });
    const rows = [
      { type: "session_meta", payload: { id, session_id: id, cwd: directory, source: "exec", thread_source: "user" } },
      event("task_started", { root_turn_id: "turn" }),
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: secret }] } },
      { type: "turn_context", payload: { turn_id: "turn", cwd: directory } },
      event("item_completed", { thread_id: id, item: { type: "UserMessage", content: [{ type: "text", text: request }] } }),
      event("item_completed", { thread_id: id, item: { type: "AgentMessage", content: [{ type: "Text", text: secret }], phase: "commentary" } }),
      event("item_completed", { thread_id: id, item: { type: "AgentMessage", content: [{ type: "Text", text: reply }], phase: "final_answer" } }),
      event("task_complete", { last_agent_message: reply }),
    ];
    write(log, rows);
    return { id, directory, db, row, rows, log, event, replace: rs => write(log, rs) };
  }
  if (tool === "claude") {
    const log = path.join(home, ".claude", "projects", directory.replace(/[^a-zA-Z0-9]/g, "-"), id + ".jsonl");
    function line(type, content, parentUuid, uuid, stop_reason) {
      return { type, sessionId: id, isSidechain: false, userType: "external", uuid, parentUuid,
        cwd: directory, message: { role: type, content, ...(stop_reason && { stop_reason }) } };
    }
    const rows = [
      { type: "queue-operation", sessionId: id, operation: "enqueue", content: request },
      { type: "queue-operation", sessionId: id, operation: "dequeue" },
      line("user", request, null, "first"),
      line("assistant", [{ type: "tool_use", input: secret }], "first", "call", "tool_use"),
      line("user", [{ type: "tool_result", content: secret }], "call", "result"),
      line("assistant", [{ type: "thinking", thinking: secret }, { type: "text", text: reply }], "result", "answer", "end_turn"),
      { type: "last-prompt", sessionId: id, lastPrompt: request, leafUuid: "answer" },
    ];
    write(log, rows);
    return { id, directory, row, rows, log, line, replace: rs => write(log, rs) };
  }
  if (tool !== "opencode") throw new Error("fixture-tool");
  const file = path.join(home, ".local", "share", "opencode", "opencode.db");
  const db = sqlite(file);
  db.exec(`CREATE TABLE session(id TEXT PRIMARY KEY, title, directory, time_updated, parent_id, time_archived, revert, time_compacting);
    CREATE TABLE message(id TEXT PRIMARY KEY, session_id, time_created, data);
    CREATE TABLE part(id TEXT PRIMARY KEY, message_id, session_id, data)`);
  db.prepare("INSERT INTO session(id,title,directory,time_updated) VALUES (?, ?, ?, ?)").run(id, "Payments", directory, at);
  const message = (mid, created, data) => db.prepare("INSERT OR REPLACE INTO message VALUES (?,?,?,?)")
    .run(mid, id, created, JSON.stringify({ time: { created }, ...data }));
  const part = (key, mid, data) => db.prepare("INSERT OR REPLACE INTO part VALUES (?,?,?,?)")
    .run(key, mid, id, JSON.stringify(data));
  const final = { role: "assistant", parentID: "first", finish: "stop", path: { cwd: directory },
    time: { created: at - 10, completed: at } };
  message("first", at - 30, { role: "user" });
  message("call", at - 20, { role: "assistant", parentID: "first", finish: "tool-calls" });
  message("answer", at - 10, final);
  part("a1", "first", { type: "text", text: secret, synthetic: true });
  part("a2", "first", { type: "text", text: request });
  part("b", "call", { type: "tool", output: secret });
  part("c1", "answer", { type: "reasoning", text: secret });
  part("c2", "answer", { type: "text", text: reply });
  part("c3", "answer", { type: "text", text: secret, ignored: true });
  part("c4", "answer", { type: "step-finish", reason: "stop" });
  return { id, directory, db, row, file, message, part, final, at };
}

// Append resumed CLI exchanges, retaining the original turn and its hidden
// context. Claude links to the prior leaf, the others use per-turn IDs.
export function resumeTool(tool, f, turns) {
  let previous = "answer";
  for (const [index, { request, reply }] of turns.entries()) {
    const id = "resumed-" + index, answer = id + "-answer";
    if (tool === "codex") {
      const event = (type, fields) => f.event(type, { ...fields, turn_id: id });
      f.rows.push(
        event("task_started", { root_turn_id: id }),
        { type: "turn_context", payload: { turn_id: id, cwd: f.directory } },
        event("item_completed", { thread_id: f.id, item: { type: "UserMessage", content: [{ type: "text", text: request }] } }),
        event("item_completed", { thread_id: f.id, item: { type: "AgentMessage", content: [{ type: "Text", text: reply }], phase: "final_answer" } }),
        event("task_complete", { last_agent_message: reply }),
      );
    } else if (tool === "claude") {
      f.rows.push(
        { type: "queue-operation", sessionId: f.id, operation: "enqueue", content: request },
        { type: "queue-operation", sessionId: f.id, operation: "dequeue" },
        f.line("user", request, previous, id),
        f.line("assistant", [{ type: "text", text: reply }], id, answer, "end_turn"),
        { type: "last-prompt", sessionId: f.id, lastPrompt: request, leafUuid: answer },
      );
      previous = answer;
    } else {
      const created = f.at + 10 * (index + 1);
      f.message(id, created, { role: "user" });
      f.message(answer, created + 1, { ...f.final, parentID: id, time: { created: created + 1, completed: created + 2 } });
      f.part(id, id, { type: "text", text: request });
      f.part(answer, answer, { type: "text", text: reply });
      f.db.prepare("UPDATE session SET time_updated=?").run(created + 2);
    }
  }
  if (f.log) f.replace(f.rows);
}
