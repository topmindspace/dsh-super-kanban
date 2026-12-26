import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

// Synthetic subset of the MiniMax Code v2 index. No message tables or config
// are necessary to list sessions. Each call requires an isolated test home.
export function createMiniMaxIndex(home) {
  const file = path.join(home, ".minimax", "v2", "sqlite", "runtime-state.sqlite");
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE local_runtime_projects (
      project_id INTEGER PRIMARY KEY, project_kind TEXT NOT NULL DEFAULT 'workspace',
      workspace_dir TEXT UNIQUE, hidden INTEGER NOT NULL DEFAULT 0, pinned INTEGER DEFAULT 0,
      order_index INTEGER, recent_at_ms INTEGER, latest_activity_at_ms INTEGER,
      session_count INTEGER, extra_data_json TEXT DEFAULT '{}', created_at_ms INTEGER,
      updated_at_ms INTEGER, display_name TEXT, listed_at_ms INTEGER
    );
    CREATE TABLE local_runtime_sessions (
      session_id TEXT PRIMARY KEY, record_json TEXT NOT NULL DEFAULT '{}', updated_at_ms INTEGER NOT NULL,
      columnar_version INTEGER DEFAULT 3, agent_name TEXT DEFAULT 'mavis', runtime TEXT DEFAULT 'pi-agent',
      session_type TEXT DEFAULT 'branch', status TEXT DEFAULT 'idle', archived INTEGER DEFAULT 0,
      visibility TEXT DEFAULT 'visible', session_kind TEXT DEFAULT 'conversation', purpose TEXT,
      purpose_kind TEXT DEFAULT '', origin_cron_id TEXT, parent_session_id TEXT,
      workspace_dir TEXT, project_workspace_dir TEXT, is_default_workspace INTEGER DEFAULT 0,
      title TEXT, created_at_ms INTEGER, error_message TEXT, error_code INTEGER,
      extra_data_json TEXT, project_id INTEGER, history_relative_dir TEXT
    )`);
  let next = 0;
  function add(directory, { id = `mm-${++next}`, title = id, at = Date.now(), extra = {}, ...fields } = {}) {
    db.prepare("INSERT OR IGNORE INTO local_runtime_projects(workspace_dir) VALUES (?)").run(directory);
    const project = db.prepare("SELECT project_id FROM local_runtime_projects WHERE workspace_dir IS ?").get(directory);
    const row = {
      session_id: id, title, updated_at_ms: at, created_at_ms: at,
      workspace_dir: directory, project_workspace_dir: directory, project_id: project.project_id,
      extra_data_json: JSON.stringify({ origin: "user", sessionOrigin: "local-runtime", ...extra }),
      ...fields,
    };
    const names = Object.keys(row);
    db.prepare(`INSERT INTO local_runtime_sessions (${names.join(",")}) VALUES (${names.map(() => "?").join(",")})`)
      .run(...Object.values(row));
    return id;
  }
  // Opt in per fixture. Ordinary title-only tests have no message tables.
  let sequence = 0;
  function addTurn(id, { request, reply, at }) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS local_runtime_turn_ingress (
        turn_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, source TEXT, claim_source TEXT, status TEXT,
        accepted_at_ms INTEGER, accepted_sequence INTEGER, completed_at_ms INTEGER, input_metadata_json TEXT);
      CREATE TABLE IF NOT EXISTS local_runtime_message_rows (
        id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, msg_id TEXT, role TEXT, turn_id TEXT,
        created_at_ms INTEGER, data_json TEXT, source TEXT, source_context_json TEXT)`);
    const session = db.prepare("SELECT updated_at_ms FROM local_runtime_sessions WHERE session_id=?").get(id);
    const time = at ?? session.updated_at_ms, turnId = "turn_" + (++sequence);
    db.prepare("UPDATE local_runtime_sessions SET updated_at_ms=? WHERE session_id=?").run(time, id);
    db.prepare("INSERT INTO local_runtime_turn_ingress VALUES(?,?,'turn',NULL,'completed',?,?,?,?)")
      .run(turnId, id, time, sequence, time, JSON.stringify({ source: "api", foreground: true, hasContent: true }));
    const insert = db.prepare("INSERT INTO local_runtime_message_rows VALUES(NULL,?,?,?,?,?,?,'api',NULL)");
    for (const [role, text] of [["user", request], ["assistant", reply]]) {
      if (text === undefined) continue;
      const key = role + "-" + sequence;
      const msg = { msg_id: key, role, msg_type: 1, msg_content: text, timestamp: time,
        turnId, source: "api", query_key: "query-" + sequence,
        ...(role === "assistant" && { turn_id: turnId, finish_reason: "stop" }) };
      insert.run(id, key, role, turnId, time, JSON.stringify(msg));
    }
    return turnId;
  }
  return { file, db, add, addTurn, close: () => db.close() };
}
