import path from "node:path";
import { homedir } from "node:os";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, workerData, parentPort } from "node:worker_threads";

import { LOCAL_TOOLS, SOURCE_LIMIT, normalizeRefs, validDirectory, validSourceId } from "./source-records.mjs";
export { LOCAL_TOOLS, SOURCE_LIMIT, REF_LIMIT, FILE_LIMIT, normalizeRefs, normalizeConnections, validDirectory, sourceKey, localFileRecord } from "./source-records.mjs";

const DAY = 86400000;
const CLOCK_SKEW_MS = 5 * 60000;
function indexDirectory(value) {
  return validDirectory(value) ? path.resolve(value) : null;
}
// Do not mistake a stale v5 alongside a newer generation for the active
// index. Check only immediate file names; never open an unverified version.
function codexIndexFile(home, env) {
  const root = env.CODEX_HOME || path.join(home, ".codex");
  let v5 = false, older = false;
  const dir = fs.opendirSync(root);
  try {
    for (let entry; (entry = dir.readSync());) {
      const match = /^state_([1-9]\d*)\.sqlite$/.exec(entry.name);
      if (!match || !entry.isFile()) continue;
      if (match[1] === "5") v5 = true;
      else if (Number(match[1]) > 5) throw new Error("incompatible");
      else older = true;
    }
  } finally { dir.closeSync(); }
  if (older && !v5) throw new Error("incompatible");
  return path.join(root, "state_5.sqlite");
}

const definitions = {
  codex: {
    file: codexIndexFile,
    table: "threads", id: "id", directory: "cwd",
    schema(db) {
      const columns = new Set(db.prepare("PRAGMA table_info(threads)").all().map((row) => row.name));
      const visibility = ["archived = 0"];
      if (!["agent_role", "source", "thread_source"].some((name) => columns.has(name))) throw new Error("incompatible");
      if (columns.has("agent_role")) visibility.push("agent_role IS NULL");
      if (columns.has("thread_source")) visibility.push("coalesce(thread_source, '') NOT IN ('subagent', 'guardian_review')");
      if (columns.has("source")) {
        const json = "CASE WHEN json_valid(source) THEN source ELSE '{}' END";
        visibility.push("coalesce(source, '') <> 'subagent'", `coalesce(json_extract(${json}, '$'), '') <> 'subagent'`,
          `json_type(${json}, '$.subagent') IS NULL`);
      }
      for (const field of ["creator_user_id", "creator_account_id"]) {
        if (columns.has(field) && db.prepare(`SELECT DISTINCT ${field} FROM threads WHERE ${field} IS NOT NULL LIMIT 2`).all().length > 1)
          throw new Error("accounts");
      }
      const timestamps = ["recency_at_ms", "recency_at", "updated_at_ms", "updated_at"]
        .filter((name) => columns.has(name))
        .map((name) => name.endsWith("_ms") ? `nullif(${name},0)` : `nullif(${name},0)*1000`);
      if (!timestamps.length) throw new Error("incompatible");
      return { visible: visibility.join(" AND "),
        title: columns.has("name") ? "coalesce(nullif(trim(name), ''), title)" : "title",
        time: `coalesce(${timestamps.join(",")},NULL)` };
    },
  },
  opencode: {
    file: (home, env) => path.join(env.XDG_DATA_HOME || path.join(home, ".local/share"), "opencode", "opencode.db"),
    table: "session", id: "id", directory: "directory", time: "time_updated", mixedEpoch: true, visible: "parent_id IS NULL AND time_archived IS NULL",
  },
  workbuddy: {
    file: (home) => path.join(home, ".workbuddy", "workbuddy.db"),
    table: "sessions", id: "id", directory: "cwd", time: "updated_at", mixedEpoch: true,
    title: "coalesce(nullif(trim(custom_title),''), title)",
    schema(db) {
      const columns = new Set(db.prepare("PRAGMA table_info(sessions)").all().map((row) => row.name));
      return { time: columns.has("last_activity_at") ? "coalesce(nullif(last_activity_at,0),updated_at)" : "updated_at",
        visible: this.visible + (columns.has("is_playground") ? " AND coalesce(is_playground,0) = 0" : "") };
    },
    visible: "deleted_at IS NULL AND coalesce(is_background_automation,0) = 0 AND coalesce(visibility,'') = ''",
  },
  antigravity: {
    file: (home) => path.join(home, ".gemini", "antigravity", "conversation_summaries.db"),
    table: "conversation_summaries, json_each(CASE WHEN json_valid(workspace_uris) THEN CASE WHEN json_type(workspace_uris) = 'array' THEN workspace_uris END END) AS dirs",
    id: "conversation_id", directory: "local_directory(dirs.value)", time: "cast(round(unixepoch(last_modified_time, 'subsec') * 1000) AS INTEGER)",
    visible: "nesting_depth = 0 AND coalesce(parent_conversation_id,'') = '' AND dirs.type = 'text'",
  },
};

function readFull(fd, buffer, length, pos) {
  let total = 0;
  while (total < length) {
    const n = fs.readSync(fd, buffer, total, length - total, pos + total);
    if (n <= 0) break;
    total += n;
  }
  return total;
}

function readClaudeRecord(file, id, titleDirectory) {
  // O_NOFOLLOW also guards a file swapped for a symlink after readdir.
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error("incompatible");
    const size = stat.size;
    const windowSize = 64 * 1024;
    function readWindow(start, end, originWindow = false) {
      // Include the preceding newline so an arbitrary window boundary never creates a record.
      const offset = Math.max(0, start - 1);
      const bytes = Buffer.alloc(end - offset);
      const length = readFull(fd, bytes, bytes.length, offset);
      let first = 0, last = length;
      if (start > 0) {
        first = bytes.subarray(0, length).indexOf(10);
        if (first < 0) return {};
        first++;
      }
      if (offset + length < size) last = bytes.subarray(0, length).lastIndexOf(10);
      const record = {};
      if (first >= last) return record;
      for (const line of bytes.toString("utf8", first, last).split("\n")) {
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        if (!row || row.isSidechain || (row.sessionId && row.sessionId !== id)) continue;
        if (!record.cwd && row.sessionId === id) record.cwd = indexDirectory(row.cwd);
        // Slugs are deliberately lossy (including Unicode). Once the first
        // verified cwd is foreign, do not collect a title or inspect its tail.
        if (record.cwd && (!titleDirectory || (originWindow && record.cwd !== titleDirectory))) break;
        if (titleDirectory && row.type === "custom-title" && typeof row.customTitle === "string") record.title = row.customTitle.trim();
        if (titleDirectory && row.type === "ai-title" && typeof row.aiTitle === "string") record.aiTitle = row.aiTitle.trim();
      }
      return record;
    }
    let headEnd = Math.min(size, windowSize);
    const prefixEnd = Math.min(size, 4 * 1024 * 1024);
    let head = readWindow(0, headEnd, true);
    if (!head.cwd && headEnd < prefixEnd) {
      head = readWindow(0, prefixEnd, true);
      headEnd = prefixEnd;
    }
    // Only a contiguous prefix can prove the first main cwd; a later cd in
    // the tail must not assign an unreadable origin to a different project.
    if (!head.cwd || head.cwd !== titleDirectory) return { cwd: head.cwd };
    const tail = headEnd < size ? readWindow(size - windowSize, size) : {};
    if (headEnd < prefixEnd && !head.title && !tail.title && !head.aiTitle && !tail.aiTitle) {
      head = readWindow(0, prefixEnd, true);
    }
    const title = tail.title || head.title || tail.aiTitle || head.aiTitle;
    return { cwd: head.cwd, title: title || "Claude Code · " + id.slice(0, 8), titleFallback: !title };
  } finally { fs.closeSync(fd); }
}

const claudeFolder = directory => directory.replace(/[^a-zA-Z0-9]/g, "-");

function claudeRows(home, env, directory, since, until, linkedIds, matchOnly, page, includeId, matchesText, partial) {
  // Only aggregate discovery may skip a denied folder. A linked-ID refresh
  // can salvage individual verified files, never a denied directory/root.
  const noteDenied = (error, folder = false) => {
    if (!partial || (folder && !partial.folders) || !["EACCES", "EPERM"].includes(error.code)) return false;
    partial.denied = true;
    return true;
  };
  const root = path.join(env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), "projects");
  const folders = directory ? [claudeFolder(directory)] :
    fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  if (directory) fs.accessSync(root, fs.constants.R_OK);
  const rows = [], dirs = new Map();
  for (const name of folders) {
    const folder = path.join(root, name);
    try {
      if (!fs.lstatSync(folder).isDirectory()) continue;
      const files = [];
      for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
        if (!entry.isFile() || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\.jsonl$/i.test(entry.name)) continue;
        const id = entry.name.slice(0,-6);
        // Membership is known from the filename. Do not stat or open a
        // transcript whose identity already excludes it from this request.
        if ((linkedIds && !linkedIds.has(id)) || !includeId(id)) continue;
        const file = path.join(folder, entry.name);
        try {
          const stat = fs.lstatSync(file);
          if (!stat.isFile() || stat.isSymbolicLink()) continue;
          const at = Math.floor(stat.mtimeMs);
          if (at >= since && at <= until) files.push({ file, id, at });
        } catch (error) { if (error.code !== "ENOENT" && !noteDenied(error)) throw error; }
      }
      files.sort((a,b) => b.at - a.at || a.id.localeCompare(b.id));
      for (const { file, id, at } of files) {
        try {
          const record = readClaudeRecord(file, id, matchOnly ? null : directory);
          if (!record.cwd || (directory ? record.cwd !== directory : claudeFolder(record.cwd) !== name)) continue;
          if (matchOnly) return [{ id }];
          if (directory) {
            if (!matchesText(id, record.title)) continue;
            rows.push({ id, at, title: record.title, titleFallback: record.titleFallback });
            if (!linkedIds && rows.length > (page?.offset || 0) + SOURCE_LIMIT) break;
          } else dirs.set(record.cwd, Math.max(dirs.get(record.cwd) || 0, at));
        } catch (error) { if (!["ENOENT", "ELOOP"].includes(error.code) && !noteDenied(error)) throw error; }
      }
    } catch (error) { if (error.code !== "ENOENT" && !noteDenied(error, true)) throw error; }
  }
  const items = directory ? rows : [...dirs].map(([directory, at]) => ({ directory, at }));
  const offset = page?.offset || 0;
  return items.sort((a, b) => b.at - a.at || (a.id || a.directory).localeCompare(b.id || b.directory))
    .slice(offset, linkedIds ? undefined : offset + SOURCE_LIMIT + 1);
}

export async function readLocalIndex({ tool, directory, discover = false, ids, matchOnly = false, matchDirectories, page, importSince, partialLinked = false }, { home = homedir(), env = process.env, now = Date.now() } = {}) {
  if (matchDirectories !== undefined && (!Array.isArray(matchDirectories) || !matchDirectories.length ||
      matchDirectories.length > SOURCE_LIMIT || !matchDirectories.every(validDirectory))) throw new Error("invalid");
  if (!LOCAL_TOOLS.includes(tool) || (!discover && !matchDirectories && !validDirectory(directory))) throw new Error("invalid");
  const linkedIds = Array.isArray(ids) && !discover ? new Set(ids.filter(validSourceId)) : null;
  if (partialLinked && (tool !== "claude" || !linkedIds || discover || matchOnly || matchDirectories || page)) throw new Error("invalid");
  if (linkedIds && !linkedIds.size) return { rows: [], more: false };
  const intake = importSince !== undefined;
  if (intake && (!Number.isSafeInteger(importSince) || importSince <= 0 || !directory || discover ||
      linkedIds || matchOnly || matchDirectories || page?.filter !== "new" || page.allTime)) throw new Error("invalid");
  const since = intake ? Math.max(importSince, now - 7 * DAY) : linkedIds || page?.allTime ? 1 : Math.max(1, now - 7 * DAY);
  const until = intake ? now : now + CLOCK_SKEW_MS;
  directory = indexDirectory(directory);
  const normalizedMatchDirs = matchDirectories ? [...new Set(matchDirectories.map(indexDirectory).filter(Boolean))] : null;
  const query = String(page?.query || "").toLowerCase();
  const owned = new Set(page?.owned || []), ignored = new Set(page?.ignored || []);
  const includeId = id => {
    if (!page) return true;
    const status = ignored.has(id) ? "ignored" : owned.has(id) ? "linked" : "new";
    return page.filter === "all" ? status !== "ignored" : status === page.filter;
  };
  const matchesText = (id, title) => !query || `${title || ""} ${id}`.toLowerCase().includes(query);
  let rows, partial;
  if (tool === "claude") {
    try {
      if (normalizedMatchDirs) {
        let denied = false;
        const directories = normalizedMatchDirs.filter(dir => {
          const check = { folders:true };
          const found = claudeRows(home, env, dir, since, until, null, true, null, includeId, matchesText, check).length > 0;
          if (!found && check.denied) denied = true; // one confirmed match is enough for this directory
          return found;
        });
        return { directories, ...(denied ? { warning:"permission" } : {}) };
      }
      partial = discover || partialLinked ? { folders:discover } : undefined;
      rows = claudeRows(home, env, discover ? null : directory, since, until, linkedIds, matchOnly, page, includeId, matchesText, partial);
    }
    catch (error) { if (error.code === "ENOENT") throw new Error("missing"); throw error; }
    if (matchOnly) return { matched: rows.length > 0 };
  } else {
    const adapter = definitions[tool];
    let file;
    try {
      file = adapter.file(home, env);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink()) throw Object.assign(new Error("incompatible"), { code: "ELOOP" });
      fs.accessSync(file, fs.constants.R_OK);
    }
    catch (error) { if (error.code === "ENOENT") throw new Error("missing"); throw error; }
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout=1500; PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN");
      if (tool === "workbuddy" && db.prepare("SELECT DISTINCT user_id FROM sessions WHERE user_id IS NOT NULL AND trim(user_id) <> '' LIMIT 2").all().length > 1) throw new Error("accounts");
      const spec = { ...adapter, ...adapter.schema?.(db) };
      db.function("index_directory", { deterministic: true }, indexDirectory);
      if (tool === "antigravity") db.function("local_directory", { deterministic: true }, (uri) => {
        try { return indexDirectory(fileURLToPath(uri)); }
        catch { return null; }
      });
      const raw = spec.time;
      // These two adapters have no unit-qualified timestamp column. Ten-digit
      // whole numbers are modern Unix seconds; never reinterpret tiny historical
      // sentinels, fractional values, text, or fields whose schema declares ms.
      const at = spec.mixedEpoch ? `(CASE WHEN ${raw} BETWEEN 1000000000 AND 9999999999 THEN ${raw} * 1000 ELSE ${raw} END)` : raw;
      // Keep raw range predicates available to an index before sorting the
      // merged units. Recheck the normalized value against the *exact* window:
      // a second-precision event must not jump a subsecond intake-consent floor.
      const rawRange = spec.mixedEpoch ? ` AND (${raw} BETWEEN ? AND ? OR ${raw} BETWEEN ? AND ?)` : "";
      const times = spec.mixedEpoch ? [since, until, Math.ceil(since / 1000), Math.floor(until / 1000), since, until] : [since, until];
      const dir = tool === "antigravity" ? spec.directory : `index_directory(${spec.directory})`;
      const previewLimit = SOURCE_LIMIT + 1;
      // Apply identical eligibility rules before pagination in all three views.
      // One Antigravity conversation can deliberately span several workspaces.
      // Keep it browsable everywhere but never guess a destination for automatic intake.
      const singleHome = intake && tool === "antigravity"
        ? " AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(workspace_uris) THEN CASE WHEN json_type(workspace_uris) = 'array' THEN workspace_uris END END) AS peer WHERE peer.type <> 'text' OR local_directory(peer.value) IS NOT local_directory(dirs.value))" : "";
      const from = `FROM ${spec.table} WHERE ${spec.visible}${singleHome}${rawRange} AND ${at} BETWEEN ? AND ?
        AND typeof(${raw}) IN ('integer','real') AND cast(${raw} AS INTEGER) = ${raw}
        AND typeof(${spec.id}) = 'text' AND length(${spec.id}) BETWEEN 1 AND 160
        AND instr(${spec.id},char(0)) = 0 AND ${spec.id} NOT GLOB '*[^a-zA-Z0-9_.-]*'`;
      const title = spec.title || "title";
      if (matchOnly || discover || matchDirectories) {
        // Validate title compatibility without retrieving titles during discovery.
        db.prepare(`SELECT ${title} FROM ${spec.table} LIMIT 0`);
      }
      if (normalizedMatchDirs) {
        const placeholders = normalizedMatchDirs.map(() => "?").join(",");
        const matches = db.prepare(`SELECT DISTINCT ${dir} AS directory ${from} AND ${dir} IN (${placeholders})`)
          .all(...times, ...normalizedMatchDirs);
        return { directories: matches.map((row) => row.directory) };
      }
      if (matchOnly) {
        const found = db.prepare(`SELECT 1 ${from} AND ${dir} = ? LIMIT 1`).get(...times, directory);
        return { matched: Boolean(found) };
      }
      if (discover) {
        rows = db.prepare(`SELECT ${dir} AS directory, max(${at}) AS at ${from}
          AND ${dir} IS NOT NULL GROUP BY ${dir} ORDER BY at DESC, directory LIMIT ?`).all(...times, previewLimit);
      } else {
        const displayTitle = `CASE WHEN typeof(${title}) = 'text' THEN substr(${title},1,160) END`;
        if (page) db.function("source_include", { deterministic: true }, (id, label) => Number(includeId(id) && matchesText(id, label)));
        const select = `SELECT DISTINCT ${spec.id} AS id, ${displayTitle} AS title, ${at} AS at ${from} AND ${dir} = ?` +
          (page ? ` AND source_include(${spec.id}, ${displayTitle}) = 1` : "");
        if (linkedIds) {
          rows = [];
          const keys = [...linkedIds];
          for (let offset = 0; offset < keys.length; offset += 200) {
            const chunk = keys.slice(offset, offset + 200);
            const params = chunk.map(() => "?").join(",");
            rows.push(...db.prepare(`${select} AND ${spec.id} IN (${params})`).all(...times, directory, ...chunk));
          }
        } else rows = db.prepare(`${select} ORDER BY at DESC, ${spec.id} LIMIT ? OFFSET ?`)
          .all(...times, directory, previewLimit, page?.offset || 0);
      }
    } finally { db.close(); }
  }
  const more = !linkedIds && rows.length > SOURCE_LIMIT;
  const warning = partial?.denied ? { warning:"permission" } : {};
  if (discover) return { more, ...warning, directories: rows.slice(0, SOURCE_LIMIT).map(({ directory, at }) => ({ directory, at })) };
  return { more, ...warning, rows: normalizeRefs((linkedIds ? rows : rows.slice(0, SOURCE_LIMIT)).map((row) => ({
    tool, directory, nativeId: row.id, title: row.title || row.id, at: row.at,
    titleFallback: row.titleFallback === true || !row.title?.trim(),
  }))) };
}

// Keep file parsing, SQLite locks and large indexes off the host event loop.
export function previewLocalIndex(input, { signal } = {}) {
  return new Promise((resolve, reject) => {
    const cancelled = () => signal?.reason ?? new DOMException("Aborted", "AbortError");
    if (signal?.aborted) return reject(cancelled());
    let settled = false;
    const worker = new Worker(new URL(import.meta.url), { workerData: { ...input, localSource: true } });
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      fn(value);
    };
    const terminate = () => { void worker.terminate().catch(() => {}); };
    const abort = () => { done(reject, cancelled()); terminate(); };
    const timer = setTimeout(() => { done(reject, new Error("timeout")); terminate(); }, 8000);
    timer.unref?.();
    signal?.addEventListener("abort", abort, { once: true });
    worker.once("message", (result) => {
      if (result.error) done(reject, new Error(result.error));
      else done(resolve, result);
    });
    worker.once("error", (error) => { done(reject, error); terminate(); });
    worker.once("exit", () => done(reject, new Error("incompatible")));
  });
}
if (!isMainThread && parentPort && workerData?.localSource === true) {
  try { parentPort.postMessage(await readLocalIndex(workerData)); }
  catch (error) {
    let reason = ["missing", "accounts"].includes(error.message) ? error.message : "incompatible";
    const sqliteCode = error.errcode & 255;
    if (["EACCES", "EPERM"].includes(error.code) || [3, 8, 14, 23].includes(sqliteCode)) reason = "permission";
    if ([5, 6].includes(sqliteCode)) reason = "locked";
    parentPort.postMessage({ error: reason });
  }
}
