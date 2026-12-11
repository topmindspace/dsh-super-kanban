import { currentLanguage, t } from "./i18n.mjs";
/**
 * Super Kanban — session source.
 *
 * Discovers DSH sessions on disk, decompresses their append-only zstd event log,
 * parses events into a compact structured form, and exposes three derived views:
 *
 *   - `buildDigest()`    compact text for the LLM analyzer (bounded size)
 *   - `collectEvidence()` traceable evidence candidates for rules analysis
 *   - `readApiEvents()`  event timeline served by GET /session/:id
 *
 * Layout (read-only):
 *   $DSH_HOME/storages/workspace.json                                   workspace registry
 *   $DSH_HOME/sessions/<escaped-path>/<session-id>/session.v4.jsonl.zstd
 *   $DSH_HOME/storages/session_projcache/sessions/<session-id>.json    title/turn cache
 *
 * The session log is NOT a single zstd frame: DSH appends one frame per write,
 * so a file is a concatenation of many frames. Node's zstdDecompressSync only
 * returns the first frame, hence the segment walk in `decompressSessionBuffer`.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
export const SESSION_FILE_NAME = "session.v4.jsonl.zstd";
export const RECENT_WRITE_MS = 15 * 60_000;
const MAX_LINEAGE_DEPTH = 8;
const PROJCACHE_DIR = ["storages", "session_projcache", "sessions"];
/**
 * Bounded LRU capacity for parsed session logs. /session polling, task.analyze
 * and importTodos re-read the same log within a short window; caching the parse
 * avoids repeated read+zstd+JSONL+event work on long sessions. Kept small (6)
 * because each parsed log retains its full event-derived structure in memory.
 */
const PARSED_CACHE_LIMIT = 6;
const MAX_COMPRESSED_SESSION_BYTES = 64 * 1024 * 1024;
const MAX_DECODED_SESSION_BYTES = 128 * 1024 * 1024;
/** Injected user-role events that are useful context but not human requests. */
const ASYNC_SIGNAL_KINDS = new Set(["agent-message", "subagent-settled", "tool-jobs", "model-selection"]);

/**
 * A plugin-owned maintenance session writes its task as an ordinary `user/message`
 * with `source.kind === "user"`, so it is indistinguishable from a human request
 * by role alone. The plugin stamps a bracket marker at the head of that prompt
 * instead, e.g. `[dsh-mnemon:delegated review]`. Such a conversation is machine
 * work, never a card for the owner: it has no human requester, and surfacing it
 * duplicates the real task it was spawned to maintain.
 *
 * Kept as a shape (namespace + verb) rather than one literal string so a plugin
 * that renames its operation, or a second plugin adopting the same convention,
 * is still recognised without touching this table.
 */
const DELEGATED_TASK_MARKER = /^(\[dsh-[a-z0-9][a-z0-9-]*:delegated\s+[a-z][a-z0-9_-]*\])[ \t]*(?:\r?\n|$)/i;
/** Upper bound on the stored marker, so cache metadata never carries the prompt. */
const DELEGATED_TASK_LIMIT = 60;

/* ------------------------------------------------------------------ */
/* Low level: zstd + JSONL                                             */
/* ------------------------------------------------------------------ */

// zlib returns a view into a 16 KiB (or larger) backing allocation even
// for a 40-byte event. Do not retain one such allocation per native frame.
// Keep bytes (not per-frame strings): UTF-8 characters may cross frames.
function frameCollector() {
  const chunks = [], chunkSize = 32 * 1024;
  let page = null, used = 0;
  return {
    append(bytes) {
      let pos = 0;
      while (pos < bytes.length) {
        if (!page && bytes.length - pos >= chunkSize) {
          chunks.push(bytes.subarray(pos));
          return;
        }
        page ||= Buffer.allocUnsafeSlow(chunkSize);
        const n = Math.min(page.length - used, bytes.length - pos);
        bytes.copy(page, used, pos, pos + n);
        pos += n; used += n;
        if (used === page.length) { chunks.push(page); page = null; used = 0; }
      }
    },
    text(byteLength) {
      if (used) chunks.push(page.subarray(0, used));
      return chunks.length === 1 ? chunks[0].toString("utf8") : Buffer.concat(chunks, byteLength).toString("utf8");
    },
  };
}

/**
 * Decompress an append-only DSH session buffer.
 * Returns "" for an empty buffer; throws only when nothing could be decoded.
 * A truncated final frame degrades to the events that are still decodable.
 */
export function decompressSessionBuffer(buf, { complete = false } = {}) {
  if (!buf || buf.length === 0) return "";
  if (!Buffer.isBuffer(buf)) {
    if (buf instanceof Uint8Array) buf = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
    else return "";
  }
  if (buf.length > MAX_COMPRESSED_SESSION_BYTES) throw new Error("session-log-too-large");
  if (complete) {
    // Normal scans salvage readable frames. An archive preflight must consume
    // every byte: Node's one-shot decoder otherwise ignores an unfinished tail.
    const frames = frameCollector();
    // A truncated last frame may produce a prefix and report all supplied
    // bytes consumed. A trailing probe byte distinguishes it from a completed
    // frame, whose decoder stops before the probe.
    const probe = Buffer.concat([buf, Buffer.alloc(1)]);
    let offset = 0, size = 0, count = 0;
    while (offset < buf.length) {
      if (++count > 65_536 || !buf.subarray(offset, offset + ZSTD_MAGIC.length).equals(ZSTD_MAGIC)) throw new Error("incomplete-session-log");
      const { buffer, engine } = zlib.zstdDecompressSync(probe.subarray(offset),
        { info: true, maxOutputLength: Math.max(1, MAX_DECODED_SESSION_BYTES - size) });
      if (!(engine.bytesWritten > 0) || offset + engine.bytesWritten > buf.length ||
          (size += buffer.length) > MAX_DECODED_SESSION_BYTES) throw new Error("invalid-session-frame");
      frames.append(buffer);
      offset += engine.bytesWritten;
    }
    return frames.text(size);
  }
  const decompress = (input, remaining = MAX_DECODED_SESSION_BYTES) =>
    zlib.zstdDecompressSync(input, { maxOutputLength: Math.max(1, remaining) });
  let start = buf.indexOf(ZSTD_MAGIC);
  if (start === -1) {
    // Future/uncompressed logs: a plain JSONL file starts with '{' (tolerate UTF-8 BOM).
    const head = buf.subarray(0, 32).toString("utf8").replace(/^\uFEFF/, "").trimStart();
    if (head.startsWith("{")) return buf.toString("utf8").replace(/^\uFEFF/, "");
    return decompress(buf).toString("utf8");
  }

  const outputs = frameCollector();
  let decodedBytes = 0, sawFrame = false;
  let lastError = null;
  const nextFrame = (offset) => buf.indexOf(ZSTD_MAGIC, offset + ZSTD_MAGIC.length);
  while (start !== -1) {
    let out = null;
    const firstBoundary = nextFrame(start);
    let boundary = firstBoundary;
    // A magic sequence may also occur inside compressed payload: if a segment
    // fails, widen it across the next boundary and retry (bounded attempts).
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        out = decompress(buf.subarray(start, boundary === -1 ? buf.length : boundary), MAX_DECODED_SESSION_BYTES - decodedBytes);
        break;
      } catch (error) {
        if (error?.code === "ERR_BUFFER_TOO_LARGE") throw new Error("session-log-too-large");
        lastError = error;
      }
      if (boundary === -1 || attempt === 3) break;
      boundary = nextFrame(boundary);
    }
    if (out) {
      decodedBytes += out.length;
      if (decodedBytes > MAX_DECODED_SESSION_BYTES) throw new Error("session-log-too-large");
      sawFrame = true;
      outputs.append(out);
      start = boundary;
    } else {
      start = firstBoundary;
    }
  }
  if (!sawFrame) {
    // Empty/corrupt file: fall back to the first-frame-only decoder.
    try {
      return decompress(buf).toString("utf8");
    } catch {
      throw lastError || new Error("zstd-decompress-failed");
    }
  }
  return outputs.text(decodedBytes);
}

/** Parse JSONL text into events; malformed lines are counted, not fatal. */
export function parseJsonlEvents(text) {
  const events = [];
  let badLines = 0;
  if (!text) return { events, badLines };
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (!line) continue;
    try {
      const event = JSON.parse(line);
      if (!event || typeof event !== "object" || typeof event.type !== "string") {
        badLines += 1;
        continue;
      }
      // JSON allows huge/overflowing numbers (e.g. 1e999 → Infinity); those would
      // poison sorting and Date math, so normalize them defensively.
      if (typeof event.seq !== "number" || !Number.isFinite(event.seq)) event.seq = index;
      if (typeof event.time !== "number" || !Number.isFinite(event.time) || Math.abs(event.time) > 8.64e15) event.time = 0;
      events.push(event);
    } catch {
      badLines += 1;
    }
  }
  // Events may be appended out of order by concurrent writers; sort defensively
  // only when the log is not already monotonic (cheap for sorted data).
  for (let i = 1; i < events.length; i++) {
    if (events[i].seq < events[i - 1].seq) {
      events.sort((a, b) => a.seq - b.seq || a.time - b.time);
      break;
    }
  }
  return { events, badLines };
}

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function textOfContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const item of content) {
    if (item && item.type === "text" && typeof item.text === "string") parts.push(item.text);
  }
  return parts.join("\n");
}

// DSH writes injected context as user-role content. Separate the known
// leading envelope per text block, so a genuine instruction or an attachment
// in the same event survives. An incomplete wrapper is not user evidence.
function ownerMessageText(content) {
  const parts = typeof content === "string" ? [content] : Array.isArray(content)
    ? content.filter(item => item?.type === "text" && typeof item.text === "string").map(item => item.text) : [];
  return parts.map(part => {
    let text = part.trim();
    while (/^<system-reminder[\s>]/i.test(text)) {
      const end = /<\/system-reminder\s*>/i.exec(text);
      if (!end) return "";
      text = text.slice(end.index + end[0].length).trimStart();
    }
    return text;
  }).filter(Boolean).join("\n").trim();
}

function clip(text, max) {
  const value = typeof text === "string" ? text : String(text ?? "");
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}

function shortHash(value, length = 10) {
  return crypto.createHash("sha1").update(String(value)).digest("hex").slice(0, length);
}

export function isoDay(time) {
  if (!time || !Number.isFinite(time) || Math.abs(time) > 8.64e15) return null;
  return new Date(time).toISOString().slice(0, 10);
}

/**
 * Titles that merely echo a filesystem path (or are truncated mid-path) are
 * useless on a board; derive something readable from the first user message.
 */
function readableTitle(raw, fallbackText) {
  let title = typeof raw === "string" ? raw.trim() : "";
  const looksLikePath = !title || title.startsWith("/") || title.startsWith("~") || /^[A-Za-z]:[\\/]/.test(title);
  if (looksLikePath) title = "";
  if (!title) {
    const firstLine = String(fallbackText || "").split("\n").find((line) => line.trim()) || "";
    // Drop a leading @path / absolute path token (POSIX or Windows) and its punctuation.
    title = firstLine.replace(/^\s*@?["']?(?:\/|~\/|[A-Za-z]:[\\/])[^\s，,。;；:：]+["']?\s*[，,。;；:：\-—]?\s*/, "");
  }
  title = title.replace(/^[#>*\-\s]+/, "").replace(/\s+/g, " ").trim();
  return clip(title, 48);
}

/** Last path segment, used for unregistered workspaces (directory deleted). */
function basenameOf(p) {
  const normalized = String(p || "").replace(/[\\/]+$/, "");
  return normalized.split(/[\\/]/).pop() || normalized;
}

/* ------------------------------------------------------------------ */
/* Session source                                                      */
/* ------------------------------------------------------------------ */

/**
 * @typedef {Object} SessionMeta
 * @property {string} id
 * @property {string} file
 * @property {string} dir
 * @property {{size:number, mtimeMs:number}} sig
 * @property {string} sigKey   `${size}:${mtimeMs}`
 * @property {string} title
 * @property {number} createdAt
 * @property {string} cwd
 * @property {string|null} parentSession
 * @property {number} delegationDepth
 * @property {"main"|"subagent"} origin
 * @property {number} lastActivityAt
 * @property {number} eventCount
 * @property {number} turnCount
 * @property {boolean} isLive
 * @property {string|null} workspaceId
 * @property {string|null} workspaceTitle
 * @property {string|null} workspacePath
 * @property {{badLines:number, error?:string}} diagnostics
 */


/* ------------------------------------------------------------------ */
/* Deterministic extraction (v2 — no LLM tokens)                       */
/* ------------------------------------------------------------------ */

export const LOCAL_SUBTASK_LIMIT = 12;
export const LOCAL_ARTIFACT_LIMIT = 6;
export const CASUAL_MESSAGES = /^(?:你好(?:呀|啊|吗)?|您好(?:呀|啊)?|嗨|哈[啰喽]|哈哈+|早安|早上好|晚上好|晚安|你是谁|在吗|谢谢(?:你|您)?(?:啦|了)?|多谢|感谢(?:你|您)?|再见|拜拜|hi|hey|hello|hello there|good (?:morning|evening|night)|how are you|who are you|are you there|thanks(?: a lot)?|thank you(?: very much)?|bye|goodbye)[\s\p{P}]*$/iu;
const DIGEST_MAX_BYTES = 1500;
const TOOL_CALL_COMMAND_LIMIT = 4000;
const TOOL_CALL_SUMMARY_LIMIT = 2000;
const TOOL_CALL_TEXT_LIMIT = 600;

function parseToolArgs(call) {
  if (call?.args && typeof call.args === "object" && !Array.isArray(call.args)) return call.args;
  try {
    const args = JSON.parse(call?.args || "{}");
    return args && typeof args === "object" && !Array.isArray(args) ? args : {};
  } catch {
    return {};
  }
}

function sanitizeArgsPreview(args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  const entries = Object.entries(args).slice(0, 12);
  if (!entries.length) return null;
  const compact = {};
  for (const [key, value] of entries) {
    if (typeof value === "string") compact[key] = clip(value, 240);
    else if (value === null || typeof value === "number" || typeof value === "boolean") compact[key] = value;
    else {
      try {
        compact[key] = clip(JSON.stringify(value), 240);
      } catch {
        compact[key] = String(value);
      }
    }
  }
  try {
    return clip(JSON.stringify(compact, null, 2), TOOL_CALL_SUMMARY_LIMIT);
  } catch {
    return null;
  }
}

/**
 * Extract safe, bounded display details for one tool call (used by in-board
 * approval cards so the user always sees the exact command/target before deciding).
 */
export function extractToolCallDetail(call) {
  if (!call || typeof call !== "object") return null;
  const name = typeof call.name === "string" ? call.name.trim() : "";
  if (!name) return null;
  const rawArgs = typeof call.args === "string" ? call.args.trim() : "";
  const args = parseToolArgs(call);
  const nonEmpty = (value, max) => (typeof value === "string" && value.trim() ? clip(value.trim(), max) : null);
  const preserveText = (value, max) => (typeof value === "string" && value.trim() ? clip(value, max) : null);
  const commandKey = (name === "terminal_send" ? ["text"] : ["command", "script", "code"])
    .find((key) => typeof args[key] === "string" && args[key].trim());
  const rawCommand = commandKey ? args[commandKey] : null;
  const command = preserveText(rawCommand, TOOL_CALL_COMMAND_LIMIT);
  const targetPath = nonEmpty(args.path || args.file_path || args.filePath || args.file, 400);
  const cwdKey = ["cwd", "workdir", "working_directory"].find((key) => typeof args[key] === "string" && args[key].trim());
  const rawCwd = cwdKey ? args[cwdKey] : call.cwd;
  const cwd = nonEmpty(rawCwd, 400);
  const description = nonEmpty(args.description, TOOL_CALL_TEXT_LIMIT);
  const justification = nonEmpty(args.justification, TOOL_CALL_TEXT_LIMIT);
  const sandboxPermissions = nonEmpty(args.sandbox_permissions, 80);
  let argsPreview = null;
  if (!command) {
    argsPreview = sanitizeArgsPreview(args);
    if (!argsPreview && rawArgs && rawArgs !== "{}" && rawArgs !== '""') {
      argsPreview = clip(rawArgs, TOOL_CALL_SUMMARY_LIMIT);
    }
  }
  let serializedArgs = null;
  let extraArgs = null;
  try {
    const value = typeof call.args === "string" ? JSON.parse(call.args) : call.args;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      if (command) {
        const visibleKeys = new Set([commandKey, cwdKey, "description", "justification", "sandbox_permissions"]);
        const extra = Object.entries(value).filter(([key]) => !visibleKeys.has(key));
        if (extra.length) extraArgs = JSON.stringify(Object.fromEntries(extra), null, 2);
      } else serializedArgs = JSON.stringify(value, null, 2);
      if (command) serializedArgs = extraArgs || "{}";
    }
  } catch { /* Keep the bounded raw preview available. */ }
  const argumentPreviewComplete = Boolean(serializedArgs && serializedArgs.length <= TOOL_CALL_SUMMARY_LIMIT);
  if (command && extraArgs) argsPreview = clip(extraArgs, TOOL_CALL_SUMMARY_LIMIT);
  else if (!command && argumentPreviewComplete) argsPreview = serializedArgs;
  const truncated = Boolean((rawCommand?.length || 0) > TOOL_CALL_COMMAND_LIMIT || (typeof rawCwd === "string" && rawCwd.trim().length > 400) ||
    (serializedArgs && !argumentPreviewComplete) || (command && [
      [args.description, TOOL_CALL_TEXT_LIMIT], [args.justification, TOOL_CALL_TEXT_LIMIT], [args.sandbox_permissions, 80],
    ].some(([value, max]) => typeof value === "string" && value.trim().length > max)));
  return {
    callId: typeof call.callId === "string" && call.callId ? call.callId : null,
    name,
    command,
    path: targetPath,
    cwd,
    description,
    justification,
    sandboxPermissions,
    argsPreview,
    truncated,
    approvalContextComplete: command ? Boolean(cwd && serializedArgs && !truncated) : argumentPreviewComplete && !truncated,
    seq: Number.isInteger(call.seq) && call.seq > 0 ? call.seq : null,
    time: Number.isFinite(Number(call.time)) && Number(call.time) > 0 ? Number(call.time) : 0,
  };
}

/** Workspace-relative paths use "/" on every platform so cards, digests and matching read the same on Windows. */
function posixPath(relative) {
  return path.sep === "/" ? relative : relative.split(path.sep).join("/");
}

function resolveArtifactPath(rawPath, root) {
  if (typeof rawPath !== "string") return null;
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > 400) return null;
  try {
    if (path.isAbsolute(trimmed)) return path.resolve(trimmed);
    return root ? path.resolve(root, trimmed) : null;
  } catch {
    return null;
  }
}

// Session imports can remap the original workspace. Explicit directory changes
// still belong to their recorded checkout in both the card and the digest.
function eventRoot(event, parsed, workspaceRoot) {
  return event.cwd && event.cwd !== parsed.session?.cwd ? event.cwd : workspaceRoot;
}

/**
 * Artifacts = deliverable files + write/edit tool targets (deduped).
 * Relative to the workspace when possible; deterministic, zero tokens.
 */
export function extractArtifacts(parsed, { workspacePath = null, max = LOCAL_ARTIFACT_LIMIT } = {}) {
  const workspaceRoot = workspacePath
    ? path.resolve(workspacePath)
    : parsed?.session?.cwd
      ? path.resolve(parsed.session.cwd)
      : null;
  const candidates = [];
  const failedCalls = new Set((parsed.toolResults || []).filter((item) => item.isError && item.toolCallId).map((item) => item.toolCallId));
  for (const item of parsed.deliverables || []) {
    for (const file of item.files || []) {
      const absPath = resolveArtifactPath(file.path, eventRoot(item, parsed, workspaceRoot));
      if (!absPath) continue;
      candidates.push({ absPath, seq: item.seq, time: item.time, description: file.description || "", priority: 0 });
    }
  }
  for (const call of parsed.toolCalls || []) {
    if (call.name !== "write" && call.name !== "edit") continue;
    if (failedCalls.has(call.callId)) continue;
    const args = parseToolArgs(call);
    const absPath = resolveArtifactPath(
      args.path || args.file_path || args.filePath || args.file,
      eventRoot(call, parsed, workspaceRoot),
    );
    if (!absPath) continue;
    candidates.push({ absPath, seq: call.seq, time: call.time, description: "", priority: 1 });
  }
  candidates.sort((left, right) => left.priority - right.priority || right.seq - left.seq);
  const seen = new Set();
  const chosen = [];
  for (const candidate of candidates) {
    if (chosen.length >= max) break;
    if (seen.has(candidate.absPath)) continue;
    // Only advertise artifacts that still exist on disk (DSH preview must open).
    try {
      if (!fs.statSync(candidate.absPath, { throwIfNoEntry:false })?.isFile()) continue;
    } catch {
      continue;
    }
    seen.add(candidate.absPath);
    chosen.push(candidate);
  }
function relativeWithinRoot(workspaceRoot, absPath) {
  if (!workspaceRoot || !absPath) return absPath;
  const rel = path.relative(workspaceRoot, absPath);
  if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return absPath;
  return posixPath(rel);
}

  return chosen.map((candidate) => ({
    id: `a_${shortHash(`${parsed.id}:${candidate.absPath}`)}`,
    name: path.basename(candidate.absPath),
    path: relativeWithinRoot(workspaceRoot, candidate.absPath),
    absPath: candidate.absPath,
    sessionId: parsed.id,
    seq: candidate.seq,
    time: candidate.time,
    description: clip(candidate.description, 120),
    kind: candidate.priority === 0 ? "deliverable" : "modified",
  }));
}

function gitWorktreeRoot(cwd) {
  for (let current = fs.realpathSync(cwd); ; current = path.dirname(current)) {
    const marker = path.join(current, ".git");
    const stat = fs.statSync(marker, { throwIfNoEntry: false });
    if (stat) {
      let gitDir = marker;
      if (stat.isFile() && stat.size <= 4096) {
        const target = /^gitdir: (.+)$/m.exec(fs.readFileSync(marker, "utf8"))?.[1]?.trim();
        if (!target) return null;
        gitDir = path.resolve(current, target);
      } else if (!stat.isDirectory()) return null;
      return fs.statSync(path.join(gitDir, "HEAD"), { throwIfNoEntry: false })?.isFile() ? current : null;
    }
    if (path.dirname(current) === current) return null;
  }
}

/** Positive evidence only: successful write/edit operations from the current open turn. */
function recentWritesOf(parsed, now) {
  if (!parsed.hasOpenTurn) return [];
  const turnStart = parsed.turnStarts.at(-1)?.seq;
  if (!turnStart) return [];
  const cutoff = now - RECENT_WRITE_MS;
  const results = new Map(parsed.toolResults.filter((item) => item.seq > turnStart && item.toolCallId).map((item) => [item.toolCallId, item]));
  const roots = new Map();
  const writes = new Map();
  for (let index = parsed.toolCalls.length - 1; index >= 0 && writes.size < 12; index--) {
    const call = parsed.toolCalls[index];
    if (call.seq <= turnStart) break;
    if (!call.cwd || !["write", "edit"].includes(call.name)) continue;
    const result = results.get(call.callId);
    if (!result || result.isError || result.seq <= call.seq || result.time < cutoff || result.time > now) continue;
    const args = parseToolArgs(call);
    const target = resolveArtifactPath(args.path || args.file_path || args.filePath || args.file, call.cwd);
    if (!target) continue;
    try {
      if (!roots.has(call.cwd)) roots.set(call.cwd, gitWorktreeRoot(call.cwd));
      const root = roots.get(call.cwd);
      if (!root) continue;
      const file = fs.realpathSync(target);
      const relative = path.relative(root, file);
      if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) || !fs.statSync(file).isFile()) continue;
      const key = shortHash(`${root}\0${file}`, 24);
      if (!writes.has(key)) writes.set(key, { key, path: posixPath(relative), seq: result.seq, at: result.time });
    } catch { /* missing or inaccessible checkout evidence is omitted */ }
  }
  return [...writes.values()];
}

function sessionTodoId(sessionId, seq, index) {
  return `s_${shortHash(`${sessionId}:todo:${seq}:${index}`)}`;
}

/** Legacy imports do not carry sessionId. Their bounded original IDs still
 * prove their source after a relink or card merge; arbitrary IDs prove nothing. */
export function sessionOwnsTodo(item, sessionId) {
  if (!sessionId || item?.source !== "todo") return false;
  if (item.sessionId != null) return item.sessionId === sessionId;
  if (!Number.isSafeInteger(item.seq) || item.seq < 1 || !/^s_[0-9a-f]{10}$/.test(item.id)) return false;
  for (let index = 0; index < LOCAL_SUBTASK_LIMIT; index++) {
    if (sessionTodoId(sessionId, item.seq, index) === item.id) return true;
  }
  return false;
}

/** Absence from a partial or historical projection cannot certify deletion.
 * Never ship the full log or every unbounded todo just to prove membership. */
export function completeTodoSeq(parsed, { forceAll = false, pendingUserSeq = 0 } = {}) {
  const last = parsed.todoSnapshots?.at(-1);
  if (!last || !Number.isSafeInteger(last.seq) || last.seq < 1 ||
      last.incomplete || last.todos.length > LOCAL_SUBTASK_LIMIT) return null;
  if (!forceAll && last.seq <= Math.max(parsed.turnStarts?.at(-1)?.seq || 0, pendingUserSeq)) return null;
  return last.seq;
}

/**
 * Latest todo snapshot → subtasks. A snapshot written before the current turn
 * started is stale (the plan often changes); import it only when fully done.
 * `forceAll` powers the manual task.importTodos op.
 */
export function extractSubtasks(parsed, { max = LOCAL_SUBTASK_LIMIT, forceAll = false } = {}) {
  const last = parsed.todoSnapshots?.[parsed.todoSnapshots.length - 1];
  if (!last) return [];
  const lastTurnStartSeq = parsed.turnStarts?.[parsed.turnStarts.length - 1]?.seq ?? 0;
  const fresh = last.seq > lastTurnStartSeq;
  const allDone = last.todos.every((todo) => todo.status === "completed");
  if (!forceAll && !fresh && !allDone) return [];
  // In a long checklist make remaining actions reachable rather than showing
  // only the first 12 checked boxes. Stable IDs use the native index.
  const indices = [];
  if (last.todos.length > max) {
    for (let i = 0; i < last.todos.length && indices.length < max; i++) {
      if (last.todos[i].status !== "completed") indices.push(i);
    }
    for (let i = 0; i < last.todos.length && indices.length < max; i++) {
      if (last.todos[i].status === "completed") indices.push(i);
    }
    indices.sort((a,b) => a-b);
  } else for (let i = 0; i < last.todos.length; i++) indices.push(i);
  return indices.map(index => {
    const todo = last.todos[index];
    return {
      id: sessionTodoId(parsed.id, last.seq, index), sessionId: parsed.id,
      text: clip(todo.content, 40), done: todo.status === "completed",
      source: "todo", seq: last.seq,
    };
  });
}

export function latestTodos(parsed) {
  const last = parsed.todoSnapshots?.[parsed.todoSnapshots.length - 1];
  const todos = last ? last.todos.map((todo) => ({ content: clip(todo.content, 80), status: todo.status })) : [];
  return { todos, todoTotal: todos.length, todoDone: todos.filter((todo) => todo.status === "completed").length,
    ...(last?.incomplete ? { todoIncomplete: true } : {}) };
}

/** Files written/edited + tool names since `baselineSeq` (digest tool summary). */
export function toolBrief(parsed, { baselineSeq = 0, workspacePath = null } = {}) {
  const workspaceRoot = workspacePath
    ? path.resolve(workspacePath)
    : parsed?.session?.cwd
      ? path.resolve(parsed.session.cwd)
      : null;
  const files = [];
  const seen = new Set();
  for (const call of parsed.toolCalls || []) {
    if (call.seq <= baselineSeq) continue;
    if (call.name !== "write" && call.name !== "edit") continue;
    const args = parseToolArgs(call);
    const absPath = resolveArtifactPath(
      args.path || args.file_path || args.filePath || args.file,
      eventRoot(call, parsed, workspaceRoot),
    );
    if (!absPath) continue;
    const relative = workspaceRoot ? (() => {
      const rel = path.relative(workspaceRoot, absPath);
      return rel && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel) ? posixPath(rel) : absPath;
    })() : absPath;
    if (seen.has(relative)) continue;
    seen.add(relative);
    files.push(clip(relative, 80));
    if (files.length >= 8) break;
  }
  const names = [];
  for (const call of parsed.toolCalls || []) {
    if (call.seq <= baselineSeq) continue;
    if (!names.includes(call.name)) names.push(call.name);
    if (names.length >= 8) break;
  }
  return { files, commandNames: names.slice(0, 5) };
}

/** Ignore DSH's injected owner-role reminders and greetings as intent anchors. */
function digestOwnerText(message) {
  const text = typeof message?.text === "string" ? message.text.trim() : "";
  return text && !/^<system-reminder[\s>]/i.test(text) && !CASUAL_MESSAGES.test(text);
}

// DSH 0.2.2-rc.5 logs bash content and isError, not the executor's exitCode;
// a nonzero exit can have isError:false. Only project a canonical Node TAP
// footer on a correlated foreground call. This is a runner report, NOT proof
// of task completion. Never copy the command, its arguments, cwd or output.
function nodeTestReport(call, data, event, text) {
  const message = data.message;
  if (call?.name !== "bash" || !call.callId || call.seq >= event.seq ||
      !call.nativeCall || message?.role !== "tool" || message.source?.kind !== "tool" ||
      message.source.callId !== call.callId || message.toolCallId !== call.callId ||
      (data.toolCallId !== undefined && data.toolCallId !== call.callId) ||
      !Number.isSafeInteger(call.nativeTurn) || call.nativeTurn < 1 || call.nativeTurn !== data.turn ||
      message.isError !== false || data.error || message.content?.length !== 1 ||
      message.content[0]?.type !== "text" || typeof text !== "string" ||
      (!Array.isArray(event.sourceEventSeqs) || event.sourceEventSeqs.length !== 1 || event.sourceEventSeqs[0] !== call.seq) ||
      (typeof call.args === "string" && call.args.length > 2048)) return null;
  const args = parseToolArgs(call);
  // The limited grammar permits a simple relative test path, not a shell
  // pipeline, custom script, changed directory, env override or a job handle.
  const command = args.command;
  if (typeof command !== "string" || command.length > 300 || /[\r\n]/.test(command) ||
      !/^node --test(?: --test-reporter(?:=| )tap)?(?: (?:[\w-]+\/)*[\w.-]+\.test\.[cm]?js)*$/.test(command) ||
      (args.run_in_background !== undefined && args.run_in_background !== false) ||
      (args.workdir !== undefined && args.workdir !== call.cwd)) return null;
  const tail = text.slice(-750).replace(/\r\n/g,"\n").trimEnd();
  const footer = /(?:^|\n)1\.\.\d{1,8}\n# tests (\d{1,8})\n# suites \d{1,8}\n# pass (\d{1,8})\n# fail (\d{1,8})\n# cancelled (\d{1,8})\n# skipped (\d{1,8})\n# todo (\d{1,8})\n# duration_ms \d{1,12}(?:\.\d{1,9})?(?:\n\[exit code: ([1-9]\d{0,2})\])?$/.exec(tail);
  if (!footer) return null;
  const [total, passed, failed, cancelled, skipped, todo, exit] = footer.slice(1).map(Number);
  if (!total || total !== passed + failed + cancelled + skipped + todo || cancelled || skipped || todo ||
      (failed > 0) !== Boolean(exit)) return null;
  return { outcome: failed ? "reported-fail" : "reported-pass", passed, failed };
}

/** Only use the latest foreground call after the current intent/turn/baseline.
 * A new edit, an unknown outcome or a missing/ambiguous receipt invalidates
 * any earlier green badge. No cross-file or cross-turn error-resolution guess. */
function latestNodeReport(parsed, floor) {
  const call = parsed.toolCalls?.at(-1);
  if (!call?.callId || call.seq <= floor || !call.cwd || call.cwd !== parsed.session?.cwd) return null;
  const results = parsed.toolResults || [];
  const receipt = results.at(-1);
  if (!receipt?.nodeReport || receipt.toolCallId !== call.callId || receipt.seq <= call.seq ||
      receipt.callSeq !== call.seq || results.some((row) => row !== receipt && row.toolCallId === call.callId)) return null;
  if (parsed.lastTurnEnd?.seq > receipt.seq && parsed.lastTurnEnd.kind !== "completed") return null;
  if ((parsed.errors?.at(-1)?.seq || 0) > receipt.seq) return null;
  return receipt;
}

/** Preserve intent and current evidence within the existing 1.5KB privacy
 * budget. Per-section byte ceilings keep long CJK/emoji excerpts from starving
 * another speaker. A caller can request a smaller ceiling, never a larger one. */
export function buildDigest(
  parsed,
  { workspaceTitle = null, baselineSeq = 0, maxBytes = DIGEST_MAX_BYTES } = {},
) {
  const pieces = [];
  const budget = Math.max(0, Math.min(DIGEST_MAX_BYTES, Number.isFinite(maxBytes) ? Math.floor(maxBytes) : DIGEST_MAX_BYTES));
  let used = 0;
  const add = (label, value, maxItemChars = 240, sectionBytes = budget) => {
    const text = String(value || "").replace(/\s+/g, " ").trim().toWellFormed();
    if (!text) return;
    const bytes = Math.min(sectionBytes, budget - used) - Buffer.byteLength(label) - (pieces.length ? 1 : 0);
    if (bytes < 4) return;
    let excerpt = "", n = 0, truncated = false;
    for (const point of text) {
      const width = Buffer.byteLength(point);
      if (excerpt.length + point.length > maxItemChars || n + width > bytes) { truncated = true; break; }
      excerpt += point;
      n += width;
    }
    if (truncated) {
      // Drop whole Unicode characters (never one half of an emoji).
      const points = [...excerpt];
      while (points.length && n + 3 > bytes) n -= Buffer.byteLength(points.pop());
      excerpt = points.join("") + "…";
    }
    if (excerpt === "…" || !excerpt) return;
    const line = label + excerpt;
    used += Buffer.byteLength(line) + (pieces.length ? 1 : 0);
    pieces.push(line);
  };

  const endKind = parsed.lastTurnEnd?.kind || "none";
  const users = parsed.users || [];
  const firstUser = users.find(digestOwnerText);
  const latestUser = users.findLast(digestOwnerText);
  const startSeq = parsed.turnStarts?.at(-1)?.seq || 0;
  // Image-only owner turns also supersede previous tests despite being omitted
  // from a text-only model request.
  const latestIntent = users.findLast((m) => m.images || digestOwnerText(m));
  const latestIntentSeq = latestIntent?.seq || 0;
  const goal = parsed.goal?.text ? t(" | 目标:{0}", [clip(parsed.goal.text, 45)]) : "";
  const endSeq = parsed.lastTurnEnd?.seq;
  const header = t("会话:{0} | 工作区:{1} | live:{2} | turns:{3} | end:{4}{5}",
    [clip(parsed.title, 32), clip(workspaceTitle || "?", 20), parsed.isLive ? 1 : 0, parsed.turnCount || 0,
    endKind + (Number.isSafeInteger(endSeq) ? `[${endSeq}]` : "") + (parsed.goal?.status === "done" ? " | goal:done" : ""), goal]);
  add("", header, 240, 340);
  if (latestIntent?.images && latestIntent !== latestUser) add("", `OWNER_IMAGE[${latestIntentSeq}] not included`);
  if (latestUser) add(`U[${latestUser.seq}] `, latestUser.text, 200, firstUser === latestUser ? 440 : 340);
  if (firstUser && firstUser !== latestUser) add(`ORIGIN U[${firstUser.seq}] `, firstUser.text, 120, 235);
  const receipt = latestNodeReport(parsed, Math.max(baselineSeq, startSeq, latestIntentSeq, parsed.archiveHeader?.lastSeedSeq || 0));
  if (receipt) {
    const {outcome, passed, failed} = receipt.nodeReport;
    add("", `NODE_TEST[${receipt.seq}] ${outcome}; # pass ${passed}; # fail ${failed}`);
  }
  const errors = (parsed.errors || []).filter((error) => error.seq > baselineSeq).slice(-2);
  // Keep trace locations, not potentially sensitive command output or provider error messages.
  if (errors.length) add(t("错误:"), errors.map((e) => `[${e.seq}] ${e.source === "turn" ? "turn-error" : "tool-error"}`).join(" "));
  const latestAssistant = parsed.assistants?.at(-1);
  if (latestAssistant && latestAssistant.seq > latestIntentSeq) add(`A[${latestAssistant.seq}] `, latestAssistant.text, 200, 335);

  const lastTodo = parsed.todoSnapshots?.at(-1);
  if (lastTodo?.todos?.length || lastTodo?.incomplete) {
    const mark = (status) => (status === "completed" ? "[x]" : status === "in_progress" ? "[~]" : "[ ]");
    const fresh = lastTodo.seq > Math.max(startSeq, latestIntentSeq);
    const done = lastTodo.todos.filter((todo) => todo.status === "completed").length;
    add(t("待办:"), `[${lastTodo.seq}] ${fresh ? "current" : "older"} ${lastTodo.incomplete ? "partial" : `${done}/${lastTodo.todos.length}`} ` +
      lastTodo.todos.slice(0, 6).map((todo) => `${mark(todo.status)}${clip(todo.content, 24)}`).join(" "), 250, 290);
  }
  const brief = toolBrief(parsed, { baselineSeq, workspacePath: parsed.session?.cwd });
  const deliverableNames = [];
  for (const item of parsed.deliverables || []) {
    if (item.seq <= baselineSeq) continue;
    for (const file of item.files || []) {
      const name = basenameOf(file?.path);
      if (name && !deliverableNames.includes(name)) deliverableNames.push(clip(name, 48));
      if (deliverableNames.length >= 3) break;
    }
    if (deliverableNames.length >= 3) break;
  }
  const toolParts = [];
  if (deliverableNames.length) toolParts.push(t("交付物:{0}", [deliverableNames.join(",")]));
  const relativeWrites = brief.files.filter((file) => !path.isAbsolute(file) && !path.win32.isAbsolute(file));
  if (relativeWrites.length) toolParts.push(t("写入:{0}", [relativeWrites.slice(0, 5).join(",")]));
  if (brief.commandNames.length) toolParts.push(t("工具:{0}", [brief.commandNames.join(",")]));
  if (toolParts.length) add("", toolParts.join(" | "), 220);

  // Optional context is recent and from its actual speaker; no injected system text.
  const olderUser = users.findLast((m) => m !== firstUser && m !== latestUser && m.seq > baselineSeq && digestOwnerText(m));
  if (olderUser) add(`U[${olderUser.seq}] `, olderUser.text, 120);
  const previousAssistant = parsed.assistants?.at(-2);
  if (previousAssistant && previousAssistant.seq > Math.max(baselineSeq, latestIntentSeq)) {
    add(`A[${previousAssistant.seq}] `, previousAssistant.text, 120);
  }

  return pieces.join("\n");
}

export function createSessionSource({ dshHome, parsedCacheLimit = PARSED_CACHE_LIMIT } = {}) {
  if (!dshHome) throw new Error("createSessionSource requires dshHome");
  const home = dshHome;
  const sessionsRoot = path.join(home, "sessions");
  /**
   * file path -> { sigKey, actualSig, parsed }. Map iteration order is the LRU
   * order: reading an entry re-inserts it at the end, writing evicts the front.
   * Entries are only stored for successfully parsed logs.
   */
  const parsedCache = new Map();
  let workspaceRegistryCache = null;

  function readWorkspaceRegistry() {
    const file = path.join(home, "storages", "workspace.json");
    const diagnostics = [];
    let registry = { workspaces: [], sessionWorkspace: new Map() };
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024 * 1024) {
        diagnostics.push({ kind: "workspace-registry", message: "workspace.json is invalid or too large" });
        return { workspaces: [], sessionWorkspace: new Map(), diagnostics };
      }
      const signature = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
      if (workspaceRegistryCache?.signature === signature) return workspaceRegistryCache.value;
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!raw || typeof raw !== "object" || Array.isArray(raw) || !raw.tables || typeof raw.tables !== "object" ||
          Array.isArray(raw.tables) || (Array.isArray(raw.global?.workspaceIds) && raw.global.workspaceIds.length && !raw.tables.workspaces) ||
          (Object.hasOwn(raw.tables, "workspaces") &&
            (!raw.tables.workspaces || typeof raw.tables.workspaces !== "object" || Array.isArray(raw.tables.workspaces)))) {
        diagnostics.push({ kind: "workspace-registry", message: "workspace.json has an unexpected shape" });
        return { workspaces: [], sessionWorkspace: new Map(), diagnostics };
      }
      const table = raw.tables.workspaces && typeof raw.tables.workspaces === "object" ? raw.tables.workspaces : {};
      const order = Array.isArray(raw.global?.workspaceIds) ? new Set(raw.global.workspaceIds) : Object.keys(table);
      const workspaces = [];
      const sessionWorkspace = new Map();
      for (const id of order) {
        if (typeof id !== "string" || !Object.hasOwn(table, id)) continue;
        const entry = table[id];
        if (!entry || typeof entry.path !== "string" || !entry.path) continue;
        const workspace = {
          id,
          title: typeof entry.title === "string" && entry.title.trim() ? entry.title : basenameOf(entry.path),
          path: entry.path,
          sessionIds: Array.isArray(entry.sessionIds) ? entry.sessionIds : [],
          createdAt: Date.parse(entry.createdAt || "") || 0,
          updatedAt: Date.parse(entry.updatedAt || "") || 0,
          source: "registry",
        };
        workspaces.push(workspace);
        for (const sessionId of workspace.sessionIds) sessionWorkspace.set(sessionId, workspace);
      }
      registry = { workspaces, sessionWorkspace };
      workspaceRegistryCache = { signature, value: { ...registry, diagnostics } };
    } catch (error) {
      diagnostics.push({
        kind: "workspace-registry",
        ...(error?.code === "ENOENT" ? { missing: true } : {}),
        message: error?.code === "ENOENT" ? "workspace.json not found" : String(error?.message || error),
      });
    }
    return { ...registry, diagnostics };
  }

  /**
   * DSH Session Goal lives in projcache `rows.goal.val.current` and may be
   * null. Accept string or {objective|description|text, status} shapes.
   */
  function parseProjcacheGoal(rows) {
    const current = rows?.goal?.val?.current;
    if (!current) return { text: null, status: null };
    const text =
      typeof current === "string"
        ? current
        : current.objective || current.description || current.text || current.goal || current.summary || "";
    const clean = typeof text === "string" ? text.trim() : "";
    if (!clean) return { text: null, status: null };
    const rawStatus = current.status || current.state;
    const done = rawStatus === "done" || rawStatus === "completed" || current.done === true;
    return { text: clean, status: done ? "done" : "active" };
  }

  function readProjcache(sessionId) {
    const file = path.join(home, ...PROJCACHE_DIR, `${sessionId}.json`);
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024) return null;
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      const record = raw?.record || {};
      const rows = record.rows || {};
      const catalogValues = rows.subagentCatalog?.val?.head?.values;
      const teamMembers = rows.agentTeam?.val?.members;
      const children = new Set();
      if (Array.isArray(catalogValues)) {
        for (const child of catalogValues) if (child?.childId) children.add(String(child.childId));
      }
      if (Array.isArray(teamMembers)) {
        for (const member of teamMembers) if (member?.id) children.add(String(member.id));
      }
      return {
        title: typeof rows.title?.val === "string" ? rows.title.val : null,
        createdAt: Number(record.identity?.createdAt) || 0,
        cwd: typeof record.identity?.cwd === "string" && record.identity.cwd ? record.identity.cwd
          : typeof rows.workingDirectory?.val === "string" && rows.workingDirectory.val ? rows.workingDirectory.val : null,
        turns: Number(rows.sessionStats?.val?.turns) || 0,
        turnOutline: Array.isArray(rows.turnOutline?.val?.turns) ? rows.turnOutline.val.turns : [],
        blank: rows.sessionListMetadata?.val?.blank === true,
        lastPromptAt: Number(rows.sessionListMetadata?.val?.lastPromptAt) || 0,
        lastMessageTime: Number(rows.timeContext?.val?.lastMessageTime) || 0,
        children: [...children],
        goal: parseProjcacheGoal(rows),
      };
    } catch {
      return null;
    }
  }

  /**
   * Walk $DSH_HOME/sessions. Cheap: only stats files and reads small projcache
   * JSON blobs — no zstd work here (that happens lazily in loadParsed).
   */
  function discover({ verifyUniqueId } = {}) {
    let duplicateId = false;
    const registry = readWorkspaceRegistry();
    const diagnostics = [...registry.diagnostics];
    const discovered = new Map();
    let inaccessible = false;
    let sessionDirs = [];
    try {
      sessionDirs = fs.readdirSync(sessionsRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory());
    } catch (error) {
      diagnostics.push({
        kind: "sessions-root",
        message: error?.code === "ENOENT" ? "sessions directory not found" : String(error?.message || error),
      });
      const missingRoot = error?.code === "ENOENT";
      return { workspaces: registry.workspaces, sessions: [], diagnostics, complete: false, missingRoot, inaccessible: !missingRoot };
    }

    const projcache = new Map();
    for (const dirEntry of sessionDirs) {
      const dir = path.join(sessionsRoot, dirEntry.name);
      let names = [];
      try {
        names = fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory());
      } catch (error) {
        if (error?.code !== "ENOENT") inaccessible = true;
        continue;
      }
      for (const entry of names) {
        const sessionDir = path.join(dir, entry.name);
        const file = path.join(sessionDir, SESSION_FILE_NAME);
        let stat;
        try {
          stat = fs.lstatSync(file);
        } catch (error) {
          if (error?.code !== "ENOENT") inaccessible = true;
          continue; // dir without a log (e.g. lock-only) — not a session
        }
        if (!stat.isFile()) continue;
        const previous = discovered.get(entry.name);
        if (previous && entry.name === verifyUniqueId) duplicateId = true;
        if (previous && (previous.sig.mtimeMs > stat.mtimeMs ||
            (previous.sig.mtimeMs === stat.mtimeMs && previous.file <= file))) continue;
        const cache = projcache.has(entry.name) ? projcache.get(entry.name) : readProjcache(entry.name);
        projcache.set(entry.name, cache);
        discovered.set(entry.name, {
          id: entry.name,
          file,
          dir: sessionDir,
          escapedWorkspace: dirEntry.name,
          sig: { size: stat.size, mtimeMs: stat.mtimeMs },
          projcache: cache,
        });
      }
    }

    // Parent/child: DSH records spawned subagents in the parent's projcache
    // (subagentCatalog / agentTeam). Build the reverse index once.
    const childToParent = new Map(), ambiguousParents = new Set();
    for (const [parentId, cache] of projcache) {
      for (const childId of cache?.children || []) {
        if (!childToParent.has(childId)) childToParent.set(childId, parentId);
        else if (childToParent.get(childId) !== parentId) ambiguousParents.add(childId);
      }
    }
    const evidenceParents = new Map(childToParent);
    for (const childId of ambiguousParents) evidenceParents.delete(childId);

    // Workspace mapping: registry session list first, then cwd, then parent.
    const byPath = new Map();
    for (const workspace of registry.workspaces) byPath.set(path.resolve(workspace.path), workspace);
    const sessionWorkspace = registry.sessionWorkspace;
    const synthetic = new Map(); // path -> workspace

    const fallbackWorkspace = (cwd) => {
      if (!cwd) return null;
      const key = path.resolve(cwd);
      if (!synthetic.has(key)) {
        synthetic.set(key, {
          id: `ws_${shortHash(key, 12)}`,
          title: basenameOf(cwd),
          path: cwd,
          sessionIds: [],
          createdAt: 0,
          updatedAt: 0,
          source: "discovered",
        });
      }
      return synthetic.get(key);
    };

    const registeredFor = (id, cwd) => sessionWorkspace.get(id) || (cwd && byPath.get(path.resolve(cwd))) || null;
    const lineageFor = (sessionId, cwd) => {
      const direct = registeredFor(sessionId, cwd);
      let current = sessionId, depth = 0, nearestRegistry = null, nearestCwd = null;
      const seen = new Set([current]);
      while (childToParent.has(current)) {
        const parent = childToParent.get(current);
        if (depth >= MAX_LINEAGE_DEPTH || ambiguousParents.has(current) || seen.has(parent) || !discovered.has(parent)) {
          // The session is subordinate, but neither ancestor workspace nor
          // parent card is established. Never send a child's evidence to the
          // first claimant merely because its catalog was traversed first.
          evidenceParents.delete(sessionId);
          return { parentSession: null, depth: Math.max(1, depth), workspace: direct || fallbackWorkspace(cwd) };
        }
        depth++;
        seen.add(parent);
        const parentCwd = projcache.get(parent)?.cwd;
        nearestRegistry ||= registeredFor(parent, parentCwd);
        nearestCwd ||= parentCwd;
        current = parent;
      }
      return { parentSession: childToParent.get(sessionId) || null, depth,
        workspace: direct || nearestRegistry || fallbackWorkspace(cwd || nearestCwd) };
    };

    /** @type {SessionMeta[]} */
    const sessions = [...discovered.values()].map((item) => {
      const cache = item.projcache;
      const createdAt = cache?.createdAt || 0;
      const cwd = cache?.cwd || null;
      const { parentSession, depth, workspace } = lineageFor(item.id, cwd);
      return {
        id: item.id,
        file: item.file,
        dir: item.dir,
        sig: item.sig,
        sigKey: `${item.sig.size}:${item.sig.mtimeMs}`,
        title: cache?.title || null,
        createdAt,
        cwd,
        parentSession,
        delegationDepth: depth,
        origin: depth > 0 ? "subagent" : "main",
        lastActivityAt: cache?.lastMessageTime || 0,
        lastPromptAt: cache?.lastPromptAt || 0,
        eventCount: 0,
        turnCount: cache?.turns || 0,
        isLive: false,
        workspaceId: workspace?.id || null,
        workspaceTitle: workspace?.title || null,
        workspacePath: workspace?.path || null,
        blank: cache?.blank === true,
        goalText: cache?.goal?.text || null,
        goalStatus: cache?.goal?.status || null,
        turnOutline: cache?.turnOutline || [],
        cached: false,
        diagnostics: { badLines: 0 },
      };
    });

    // Merge synthetic workspaces into the public workspace list.
    const workspaces = [...registry.workspaces.map((workspace) => ({ ...workspace, synthetic: false }))];
    for (const candidate of synthetic.values()) workspaces.push({ ...candidate, synthetic: true });

    const byWorkspace = new Map(workspaces.map((workspace) => [workspace.id, new Set(workspace.sessionIds)]));
    const mainCounts = new Map();
    for (const session of sessions) {
      byWorkspace.get(session.workspaceId)?.add(session.id);
      if (session.workspaceId && session.origin === "main") {
        mainCounts.set(session.workspaceId, (mainCounts.get(session.workspaceId) || 0) + 1);
      }
    }
    for (const workspace of workspaces) {
      workspace.sessionIds = [...byWorkspace.get(workspace.id)];
      workspace.sessionCount = mainCounts.get(workspace.id) || 0;
    }
    workspaces.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || a.title.localeCompare(b.title, "zh"));
    return { workspaces, sessions, diagnostics, childToParent: evidenceParents, complete: !inaccessible, inaccessible,
      ...(verifyUniqueId ? { duplicateId } : {}) };
  }

  /** Current `${size}:${mtimeMs}` signature of a session file ("" when unreadable). */
  function fileSigKey(file) {
    try {
      const stat = fs.statSync(file);
      return `${stat.size}:${stat.mtimeMs}`;
    } catch {
      return "";
    }
  }

  /**
   * Metadata the parser bakes into its result. Goals and lineage come from the
   * projcache or workspace registry; the session title prefers a `session/title`
   * event and only falls back to `meta.title`. Those fields can change without a
   * new session-file signature, so the cache must compare them too: otherwise a
   * parse whose fallback title or goal is stale relative to the caller's meta
   * could be reused.
   */
  function metaFingerprint(meta) {
    return JSON.stringify([
      currentLanguage(),
      meta?.id,
      meta?.title,
      meta?.parentSession,
      meta?.delegationDepth,
      meta?.createdAt,
      meta?.cwd,
      meta?.dir,
      meta?.goalText,
      meta?.goalStatus,
      meta?.turnOutline,
    ]);
  }

  function rememberParsed(file, sigKey, actualSig, metaKey, parsed) {
    parsedCache.delete(file);
    parsedCache.set(file, { sigKey, actualSig, metaKey, parsed });
    while (parsedCache.size > parsedCacheLimit) {
      // Map preserves insertion order: evict the least recently used entry.
      parsedCache.delete(parsedCache.keys().next().value);
    }
  }

  function sessionLiveness({ dir, file, hasOpenTurn, lastActivityAt }, now = Date.now()) {
    const sessionDir = dir || (file ? path.dirname(file) : null);
    if (sessionDir) {
      try {
        if (now - fs.statSync(path.join(sessionDir, "session.lock")).mtimeMs < 5 * 60_000) return true;
      } catch {
        // A session may have no active writer.
      }
    }
    return Boolean(hasOpenTurn && lastActivityAt > 0 && now - lastActivityAt < 30 * 60_000);
  }

  /**
   * Read + decompress + parse one session file (synchronous, ~10-300ms).
   *
   * A caller may hold a stale `meta` (e.g. `sessionsById` from before the last
   * file write), so a cache hit requires BOTH the caller's `sigKey` and the
   * file's current stat to match the cached entry; otherwise the file is parsed
   * again. Failures are never cached, so a corrupt log can be retried after it
   * is rewritten.
   */
  function loadParsed(meta, { complete = false } = {}) {
    const file = typeof meta?.file === "string" ? meta.file : "";
    const sigKey = typeof meta?.sigKey === "string" ? meta.sigKey : "";
    let actualSig = "";
    let metaKey = "";
    if (file) {
      actualSig = fileSigKey(file);
      metaKey = metaFingerprint(meta);
      const cached = parsedCache.get(file);
      if (!complete && cached && actualSig && cached.actualSig === actualSig && cached.metaKey === metaKey) {
        // LRU touch: re-insert so the hottest session survives eviction.
        parsedCache.delete(file);
        parsedCache.set(file, cached);
        const isLive = sessionLiveness(cached.parsed);
        return isLive === cached.parsed.isLive ? cached.parsed : { ...cached.parsed, isLive };
      }
    }
    const diagnostics = [];
    let bytes, text;
    let readSig = actualSig;
    try {
      const stat = fs.lstatSync(meta.file);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("invalid-session-file");
      if (stat.size > MAX_COMPRESSED_SESSION_BYTES) throw new Error("session-log-too-large");
      readSig = `${stat.size}:${stat.mtimeMs}`;
      bytes = fs.readFileSync(meta.file);
    } catch (error) {
      if (["invalid-session-file", "session-log-too-large"].includes(error?.message)) throw error;
      // A temporary inability to open or stat the file says nothing about
      // its bytes. Keep the historical public error text, flag for rescans.
      throw Object.assign(new Error(`decompress-failed: ${String(error?.message || error)}`), { retryableRead: true });
    }
    try {
      text = decompressSessionBuffer(bytes, { complete });
    } catch (error) {
      const code = String(error?.message || error);
      if (["invalid-session-file", "session-log-too-large", "zstd-decompress-failed"].includes(code)) throw error;
      throw new Error(`decompress-failed: ${code}`);
    }
    const { events, badLines } = parseJsonlEvents(text);
    if (badLines > 0) diagnostics.push({ kind: "jsonl", badLines });
    if (events.length === 0) throw new Error("empty-session-log");
    const effectiveMeta = readSig && readSig !== sigKey ? { ...meta, sigKey: readSig } : meta;
    const parsed = parseEvents(effectiveMeta, events, diagnostics);
    if (file && readSig) rememberParsed(file, readSig, readSig, metaKey || metaFingerprint(meta), parsed);
    return parsed;
  }

  /**
   * Parse raw events into the compact structure consumed by analyzers and API.
   * Unknown event types are ignored defensively; every single-session parse
   * failure is isolated by the caller (scan records diagnostics and continues).
   */
  function parseEvents(meta, events, diagnostics = []) {
    const sessionEvent = events.find((event) => event.type === "session") || {};
    // `session` events carry their payload as `{type, seq, time, data:{id,cwd,…}}`.
    // Keep a flat-event fallback for older logs written before that envelope.
    const sessionInfo = sessionEvent.data && typeof sessionEvent.data === "object" ? sessionEvent.data : sessionEvent;
    // Missing IDs are valid in older logs. An explicit disagreement is not:
    // never attribute a restored or misplaced transcript to its directory name.
    if (sessionInfo.id != null && sessionInfo.id !== meta.id) throw new Error("session-identity-mismatch");
    const users = [];
    const assistants = [];
    const toolCallsById = new Map();
    const toolResults = [];
    const todoSnapshots = [];
    const turnEnds = [];
    const turnStarts = [];
    const deliverables = [];
    const workspaceChanges = [];
    const errors = [];
    const signals = [];
    const systemNotices = [];
    const activity = Object.create(null);
    /** Opening plugin marker when this session was started by machine work, else null. */
    let delegatedTask = null;
    /** Set on the first assistant reply: the delegation marker can only precede it. */
    let conversationStarted = false;
    let title = null;
    let titleSource = null;
    let lastActivityAt = 0;
    let lastEvent = null;
    let lastAssistantText = null;
    let assistantTexts = 0;
    let turnsSeen = 0;
    let lastSeedSeq = 0, lastWakeEnvelopeSeq = 0;
    const initialCwd = typeof sessionInfo.cwd === "string" ? sessionInfo.cwd : meta.cwd;
    let workingDirectory = typeof initialCwd === "string" && path.isAbsolute(initialCwd) ? initialCwd : null;

    for (const event of events) {
      const data = event.data || {};
      if (event.time > lastActivityAt) lastActivityAt = event.time;
      lastEvent = event;
      const day = isoDay(event.time);
      if (day) activity[day] = (activity[day] || 0) + 1;

      switch (event.type) {
        case "session/end-seed":
          lastSeedSeq = event.seq;
          break;
        case "working-directory/change":
          if (typeof data.cwd === "string" && path.isAbsolute(data.cwd)) workingDirectory = data.cwd;
          break;
        case "user/message": {
          const images = countImages(data.content);
          const sourceKind = data.source?.kind;
          // The host enqueues native reminders as user/message and may wake a
          // reused session before its next turn/start is on disk. A wake is not
          // an owner request: keep reminder text out of task/AI evidence.
          if (sourceKind === "schedule") { lastWakeEnvelopeSeq = event.seq; break; }
          if (sourceKind === undefined || sourceKind === "user") {
            // Archive advice is separate: even an opaque native input after
            // turn/end means we cannot certify that the host session is idle.
            const text = ownerMessageText(data.content);
            if (text || images || textOfContent(data.content).trim()) lastWakeEnvelopeSeq = event.seq;
            if (!text && !images) break;
            if (!conversationStarted && !users.length) {
              const marker = DELEGATED_TASK_MARKER.exec(text);
              if (marker !== null) {
                delegatedTask = marker[1].slice(0, DELEGATED_TASK_LIMIT);
                break;
              }
            }
            if (delegatedTask && conversationStarted) delegatedTask = null;
            users.push({ seq: event.seq, time: event.time, text, images });
          } else if (ASYNC_SIGNAL_KINDS.has(sourceKind)) {
            const text = textOfContent(data.content).trim();
            if (text) signals.push({ seq: event.seq, time: event.time, kind: sourceKind, text });
          }
          break;
        }
        case "assistant/message": {
          assistantTexts += 1;
          conversationStarted = true;
          const text = textOfContent(data.message?.content).trim();
          const images = countImages(data.message?.content);
          if (text || images) assistants.push({ seq: event.seq, time: event.time, turn: Number(data.turn) || 0, text, images });
          if (text) {
            lastAssistantText = { seq: event.seq, time: event.time, text };
          }
          for (const content of data.message?.content || []) {
            if (content?.type === "tool-call" && content.name && content.id && !toolCallsById.has(content.id)) {
              // The authoritative call event is `tool/call`; keep this as fallback
              // for older logs where that event was not written.
              toolCallsById.set(content.id, {
                seq: event.seq,
                time: event.time,
                name: String(content.name),
                callId: content.id,
                cwd: workingDirectory,
                args: typeof content.arguments === "string" ? content.arguments : JSON.stringify(content.arguments ?? ""),
              });
            }
          }
          break;
        }
        case "tool/call": {
          if (data.name) {
            toolCallsById.set(data.callId || `seq:${event.seq}`, {
              seq: event.seq,
              time: event.time,
              name: String(data.name),
              callId: data.callId || null,
              ...(data.name === "bash" ? { nativeCall: true, nativeTurn: data.turn } : {}),
              cwd: workingDirectory,
              args: typeof data.arguments === "string" ? data.arguments : JSON.stringify(data.arguments ?? ""),
            });
          }
          break;
        }
        case "tool/result": {
          const isError = data.message?.isError === true || Boolean(data.error);
          const text = textOfContent(data.message?.content);
          const toolCallId = data.toolCallId || data.message?.source?.callId || null;
          const call = toolCallsById.get(toolCallId);
          const report = nodeTestReport(call, data, event, text);
          toolResults.push({
            seq: event.seq,
            time: event.time,
            isError,
            text,
            toolCallId,
            ...(report ? { callSeq: call.seq, nodeReport: report } : {}),
          });
          if (isError) errors.push({ seq: event.seq, time: event.time, source: "tool", text });
          break;
        }
        case "todo/write": {
          if (!Array.isArray(data.todos)) {
            // A damaged current write supersedes the earlier snapshot; it is
            // not proof that the earlier plan is still complete or now empty.
            todoSnapshots.push({ seq: event.seq, time: event.time, todos: [], incomplete: true });
          } else {
            todoSnapshots.push({
              seq: event.seq,
              time: event.time,
              ...(data.todos.some(todo => typeof todo?.content !== "string" || !todo.content.trim()) ? { incomplete: true } : {}),
              todos: data.todos
                .filter((todo) => typeof todo?.content === "string" && todo.content.trim())
                .map((todo) => ({ content: todo.content, status: String(todo.status || "pending") })),
            });
          }
          break;
        }
        case "turn/start": {
          turnsSeen += 1;
          turnStarts.push({ seq: event.seq, time: event.time, turn: Number(data.turn) || turnsSeen });
          break;
        }
        case "turn/end": {
          const reason = data.reason || {};
          const kind = String(reason.kind || "completed");
          turnEnds.push({
            seq: event.seq,
            time: event.time,
            turn: Number(data.turn) || 0,
            kind,
            error: reason.error ? String(reason.error.message || reason.error) : null,
          });
          if (kind !== "completed") {
            errors.push({ seq: event.seq, time: event.time, source: "turn", text: reason.error?.message || `turn ${kind}` });
          }
          break;
        }
        case "session/title": {
          const candidate = typeof data.title === "string" ? data.title.trim() : "";
          const source = data.source?.kind || "event";
          const rank = (kind) => (kind === "user" ? 3 : kind === "provider" ? 2 : 1);
          // Explicit user renames always take priority over LLM/provider titles.
          if (candidate && (!title || rank(source) >= rank(titleSource))) {
            title = candidate;
            titleSource = source;
          }
          break;
        }
        case "deliverables/presented": {
          const files = Array.isArray(data.files) ? data.files : [];
          if (files.length) {
            deliverables.push({
              cwd: workingDirectory,
              seq: event.seq,
              time: event.time,
              files: files
                .filter((file) => file && file.path)
                .map((file) => ({ path: String(file.path), description: clip(file.description || "", 120) })),
            });
          }
          break;
        }
        case "workspace/changes": {
          workspaceChanges.push({ seq: event.seq, time: event.time, turn: Number(data.turn) || 0 });
          break;
        }
        case "system/message": {
          const text = textOfContent(data.message?.content);
          if (text) systemNotices.push({ seq: event.seq, time: event.time, text });
          break;
        }
        default:
          break;
      }
    }

    const toolCalls = [...toolCallsById.values()].sort((a, b) => a.seq - b.seq);
    // seq → wall-clock time, used to enrich LLM evidence citations (which only
    // know seq numbers) when mapping into the task model.
    const timeBySeq = new Map();
    for (const list of [
      users,
      signals,
      systemNotices,
      assistants,
      toolCalls,
      toolResults,
      todoSnapshots,
      turnStarts,
      turnEnds,
      deliverables,
      workspaceChanges,
      errors,
    ]) {
      for (const item of list) if (!timeBySeq.has(item.seq)) timeBySeq.set(item.seq, item.time);
    }
    const parentSession = typeof sessionInfo.parentSession === "string" ? sessionInfo.parentSession : meta.parentSession;
    // A contradictory/legacy zero-depth header never promotes work listed
    // by a DSH parent to a top-level user session.
    const delegationDepth = Math.max(Number.isFinite(sessionInfo.delegationDepth) ? sessionInfo.delegationDepth : 0,
      parentSession || sessionInfo.origin === "subagent" ? 1 : 0, meta.delegationDepth || 0);
    const createdAt = Number(sessionInfo.createdAt) || meta.createdAt || (events[0]?.time ?? 0);
    const cwd = typeof sessionInfo.cwd === "string" ? sessionInfo.cwd : meta.cwd;
    // Prefer the latest usable session/title event. The discovery / projcache
    // title (meta.title) is often an early placeholder such as "会话 ab12cd"
    // and must only fill in when the log has no readable title. Do not pass the
    // first user message as a fallback to readableTitle(event): an empty or
    // path-like event would otherwise swallow a good metadata title.
    const fromEvent = title ? readableTitle(title) : "";
    if (!fromEvent) titleSource = null;
    const resolvedTitle =
      fromEvent ||
      readableTitle(meta.title, users.find(digestOwnerText)?.text) ||
      t("会话 {0}", [meta.id.slice(-6)]);
    const lastTurnEnd = turnEnds[turnEnds.length - 1] || null;
    const hasOpenTurn = (turnStarts.at(-1)?.seq || 0) > Math.max(lastTurnEnd?.seq || 0, lastSeedSeq);
    const isLive = sessionLiveness({ ...meta, lastActivityAt, hasOpenTurn });

    return {
      id: meta.id,
      file: meta.file,
      dir: meta.dir,
      sig: meta.sig,
      sigKey: meta.sigKey,
      origin: delegationDepth > 0 ? "subagent" : "main",
      // Ordinary readers tolerate legacy/missing headers. A native archive
      // recommendation cannot infer identity or lineage from a directory name.
      lastWakeEnvelopeSeq,
      archiveHeader: { id: sessionInfo.id, depth: sessionInfo.delegationDepth, version: sessionInfo.version,
        seeded: sessionInfo.isSeeded, lastSeedSeq, parent: sessionInfo.parentSession, origin: sessionInfo.origin },
      parentSession,
      delegationDepth,
      // Machine work with no human requester: the marker names the plugin
      // operation. Downstream treats it exactly like a subagent conversation.
      delegatedTask,
      session: {
        id: sessionInfo.id || meta.id,
        createdAt,
        cwd: cwd || null,
        origin: sessionInfo.origin || (delegationDepth > 0 ? "subagent" : "main"),
        agentPreset: sessionInfo.agentPreset || null,
      },
      title: resolvedTitle,
      titleSource,
      goal: {
        text: typeof meta.goalText === "string" && meta.goalText.trim() ? clip(meta.goalText.trim(), 160) : null,
        status: meta.goalStatus === "done" ? "done" : meta.goalStatus ? "active" : null,
      },
      users,
      signals,
      timeBySeq,
      assistants,
      toolCalls,
      toolResults,
      todoSnapshots,
      turnEnds,
      turnStarts,
      deliverables,
      workspaceChanges,
      errors,
      systemNotices,
      activity,
      lastActivityAt,
      lastEvent: lastEvent ? { type: lastEvent.type, seq: lastEvent.seq, time: lastEvent.time } : null,
      lastAssistantText,
      lastTurnEnd,
      turnCount: Math.max(turnStarts.length, turnEnds.length),
      turnOutline: Array.isArray(meta.turnOutline) ? meta.turnOutline : [],
      assistantMessageCount: assistantTexts,
      eventCount: events.length,
      isLive,
      hasOpenTurn,
      diagnostics,
    };
  }

  function countImages(content) {
    if (!Array.isArray(content)) return 0;
    return content.filter((item) => item && item.type === "image").length;
  }

  /** Compact meta persisted in sessions-cache.json (no event payloads). */
  function metaFromParsed(parsed) {
    const lastTodoSnapshot = parsed.todoSnapshots[parsed.todoSnapshots.length - 1] || null;
    const todoCounts = { total: 0, completed: 0, pending: 0, inProgress: 0 };
    if (lastTodoSnapshot) {
      todoCounts.total = lastTodoSnapshot.todos.length;
      for (const todo of lastTodoSnapshot.todos) {
        if (todo.status === "completed") todoCounts.completed += 1;
        else if (todo.status === "in_progress") todoCounts.inProgress += 1;
        else todoCounts.pending += 1;
      }
    }
    return {
      id: parsed.id,
      file: parsed.file,
      dir: parsed.dir,
      sig: parsed.sig,
      sigKey: parsed.sigKey,
      title: parsed.title,
      titleSource: parsed.titleSource,
      createdAt: parsed.session.createdAt,
      cwd: parsed.session.cwd,
      parentSession: parsed.parentSession,
      delegationDepth: parsed.delegationDepth,
      origin: parsed.origin,
      nativeIdentityRev: 1, // available only after the header has been checked against this ID
      delegatedTask: parsed.delegatedTask || null,
      lastActivityAt: parsed.lastActivityAt,
      eventCount: parsed.eventCount,
      turnCount: parsed.turnCount,
      isLive: parsed.isLive,
      hasOpenTurn: parsed.hasOpenTurn,
      lastEventType: parsed.lastEvent?.type || null,
      lastEventSeq: parsed.lastEvent?.seq ?? 0,
      lastTurnEnd: parsed.lastTurnEnd,
      lastOwnerIntentSeq: parsed.users.findLast(m => m.images || digestOwnerText(m))?.seq || 0,
      userCount: parsed.users.length,
      hasUserMessages: parsed.users.length > 0,
      signalCount: parsed.signals.length,
      deliverableCount: parsed.deliverables.reduce((sum, item) => sum + item.files.length, 0),
      errorCount: parsed.errors.length,
      todoCounts,
      todoSnapshotIncomplete: Boolean(lastTodoSnapshot?.incomplete),
      lastTodoSeq: lastTodoSnapshot?.seq ?? null,
      lastTurnStartSeq: parsed.turnStarts[parsed.turnStarts.length - 1]?.seq ?? 0,
      goalText: parsed.goal?.text || null,
      goalStatus: parsed.goal?.status || null,
      activity: parsed.activity,
      recentWrites: recentWritesOf(parsed, Date.now()),
      parsedAt: new Date().toISOString(),
    };
  }

  /* ------------------------------ digest ---------------------------- */

  function toolCallLabel(call) {
    const name = call.name;
    const args = parseToolArgs(call);
    const description = args.description || args.command || args.code || args.path || args.query || "";
    const compact = String(description).replace(/\s+/g, " ").trim();
    return `${name}(${clip(compact, 90)})`;
  }

  /* --------------------------- evidence ---------------------------- */

  const EVIDENCE_LIMIT = 8;
  const QUOTE_LIMIT = 160;

  /**
   * Traceable evidence candidates, ranked by signal value then capped at 40.
   * `sessionId`/`sessionTitle`/`seq`/`time` always point back to the real log.
   */
  function collectEvidence(parsed, { limit = EVIDENCE_LIMIT } = {}) {
    const sessionId = parsed.id;
    const sessionTitle = parsed.title;
    /** @type {Array<{priority:number, order:number, kind:string, text:string, quote:string, seq:number, time:number}>} */
    const candidates = [];
    const push = (priority, order, kind, text, quote, seq, time) => {
      candidates.push({ priority, order, kind, text: clip(String(text || ""), 220), quote: clip(String(quote || text || ""), QUOTE_LIMIT), seq, time: time || 0 });
    };

    const firstUser = parsed.users[0];
    if (firstUser) {
      push(100, 0, "user", t("用户提出初始需求"), firstUser.text, firstUser.seq, firstUser.time);
    }
    const lastUser = parsed.users[parsed.users.length - 1];
    if (lastUser && lastUser !== firstUser) {
      push(80, 1, "user", t("用户最新指令"), lastUser.text, lastUser.seq, lastUser.time);
    }

    parsed.deliverables.forEach((item, index) => {
      const names = item.files.map((file) => path.basename(file.path)).join("、");
      const descriptions = item.files
        .map((file) => file.description)
        .filter(Boolean)
        .join("；");
      push(98, 10 + index, "deliverable", t("交付物：{0}", [clip(names, 160)]), descriptions || item.files.map((file) => file.path).join("\n"), item.seq, item.time);
    });

    parsed.workspaceChanges.forEach((change, index) => {
      push(60, 20 + index, "artifact", t("第 {0} 轮产生了工作区文件变更", [change.turn || "?"]), "", change.seq, change.time);
    });

    const lastAssistant = parsed.lastAssistantText;
    if (lastAssistant) {
      push(90, 30, "assistant", t("助手最新总结"), lastAssistant.text, lastAssistant.seq, lastAssistant.time);
    }
    const finalAssistant = [...parsed.assistants].reverse().find((message) => message.seq < (parsed.lastTurnEnd?.seq ?? Number.MAX_SAFE_INTEGER));
    if (finalAssistant && finalAssistant !== lastAssistant) {
      push(70, 31, "assistant", t("上一轮完成时的答复"), finalAssistant.text, finalAssistant.seq, finalAssistant.time);
    }

    parsed.errors.slice(-6).forEach((error, index) => {
      push(92, 40 + index, "error", t("错误：{0}", [clip(error.text.replace(/\s+/g, " "), 140)]), error.text, error.seq, error.time);
    });

    const lastTodos = parsed.todoSnapshots[parsed.todoSnapshots.length - 1];
    if (lastTodos) {
      const summary = lastTodos.todos
        .slice(0, 12)
        .map((todo) => `${todo.status === "completed" ? "[x]" : todo.status === "in_progress" ? "[~]" : "[ ]"} ${todo.content}`)
        .join("\n");
      const done = lastTodos.todos.filter((todo) => todo.status === "completed").length;
      push(88, 50, "todo", t("待办进度 {0}/{1}", [done, lastTodos.todos.length]), summary, lastTodos.seq, lastTodos.time);
    }

    const interestingCalls = parsed.toolCalls.filter((call) =>
      ["write", "edit", "present", "bash", "run_code"].includes(call.name),
    );
    interestingCalls.slice(-10).forEach((call, index) => {
      const label = toolCallLabel(call);
      push(50, 60 + index, "tool", t("工具：{0}", [label]), label, call.seq, call.time);
    });

    const olderUsers = parsed.users.slice(Math.max(0, parsed.users.length - 8), -1);
    olderUsers.forEach((message, index) => {
      push(55, 80 + index, "user", t("用户反馈"), message.text, message.seq, message.time);
    });

    parsed.assistants.slice(-5).forEach((message, index) => {
      push(45, 100 + index, "assistant", t("助手进展"), message.text, message.seq, message.time);
    });

    // Rank, dedupe by (kind,seq), then present in timeline order.
    candidates.sort((a, b) => b.priority - a.priority || b.seq - a.seq);
    const seen = new Set();
    const chosen = [];
    for (const candidate of candidates) {
      const key = `${candidate.kind}:${candidate.seq}`;
      if (seen.has(key)) continue;
      seen.add(key);
      chosen.push(candidate);
      if (chosen.length >= limit) break;
    }
    chosen.sort((a, b) => a.seq - b.seq);
    return chosen.map((candidate) => ({
      id: `e_${shortHash(`${sessionId}:${candidate.kind}:${candidate.seq}`)}`,
      kind: candidate.kind,
      text: candidate.text,
      quote: candidate.quote,
      seq: candidate.seq,
      time: candidate.time,
      sessionId,
      sessionTitle,
    }));
  }

  /* --------------------------- API events -------------------------- */

  const API_KINDS = new Set(["user", "assistant", "todo", "tool", "error", "deliverable"]);

  /** Convert parsed events to the GET /session contract event list. */
  function readApiEvents(parsed, { after = null, limit = 200 } = {}) {
    const events = [];
    const push = (event) => {
      if (!API_KINDS.has(event.kind)) return;
      events.push(event);
    };
    const toolNames = new Map();
    for (const call of parsed.toolCalls) if (call.callId) toolNames.set(call.callId, call.name);

    for (const message of parsed.users) {
      push({ seq: message.seq, time: message.time, kind: "user", role: "user", text: clip(message.text, 2000), toolName: null, todos: null, isError: false });
    }
    for (const message of parsed.assistants) {
      push({ seq: message.seq, time: message.time, kind: "assistant", role: "assistant", text: clip(message.text, 2000), toolName: null, todos: null, isError: false });
    }
    for (const call of parsed.toolCalls) {
      push({
        seq: call.seq,
        time: call.time,
        kind: "tool",
        role: "assistant",
        text: clip(toolCallLabel(call), 2000),
        toolName: call.name,
        todos: null,
        isError: false,
      });
    }
    for (const result of parsed.toolResults) {
      push({
        seq: result.seq,
        time: result.time,
        kind: result.isError ? "error" : "tool",
        role: "tool",
        text: clip(result.text, 2000),
        toolName: result.toolCallId ? toolNames.get(result.toolCallId) || null : null,
        todos: null,
        isError: result.isError,
      });
    }
    for (const snapshot of parsed.todoSnapshots) {
      push({
        seq: snapshot.seq,
        time: snapshot.time,
        kind: "todo",
        role: "system",
        text: snapshot.todos.map((todo) => `${todo.status === "completed" ? "[x]" : todo.status === "in_progress" ? "[~]" : "[ ]"} ${todo.content}`).join("\n"),
        toolName: null,
        todos: snapshot.todos,
        isError: false,
      });
    }
    for (const item of parsed.deliverables) {
      push({
        seq: item.seq,
        time: item.time,
        kind: "deliverable",
        role: "system",
        text: item.files.map((file) => `${file.path}${file.description ? ` —— ${file.description}` : ""}`).join("\n"),
        toolName: null,
        todos: null,
        isError: false,
      });
    }
    for (const end of parsed.turnEnds) {
      if (end.kind === "completed") continue;
      push({
        seq: end.seq,
        time: end.time,
        kind: "error",
        role: "system",
        text: clip(t("本轮{0}：{1}", [end.kind === "error" ? t("失败") : t("中止"), end.error || end.kind]), 2000),
        toolName: null,
        todos: null,
        isError: true,
      });
    }

    events.sort((a, b) => a.seq - b.seq || a.time - b.time);
    // Sanitize the paging window: a non-numeric ?limit= must not disable the cap.
    const capped = Number.isFinite(limit) ? Math.min(Math.max(1, Math.floor(limit)), 500) : 200;
    if (after !== null && Number.isFinite(after)) {
      return events.filter((event) => event.seq > after).slice(0, capped);
    }
    return events.slice(-capped);
  }

  /** Read-only, worker-only preflight. Never use an imported cache/path or a cached default "main"/"idle". */
  function nativeArchiveReason(id) {
    try {
      const found = discover({ verifyUniqueId: id });
      if (!found.complete || found.duplicateId) return "unverified";
      const meta = found.sessions.find(row => row.id === id);
      if (!meta) return "unverified";
      const before = fs.lstatSync(meta.file);
      // This decision crosses into another app's state. Do not reuse a previous
      // HTTP parse: copy/restore can replace equal-size bytes with the same mtime.
      const parsed = loadParsed(meta, { complete: true });
      const header = parsed.archiveHeader;
      if (meta.sigKey !== parsed.sigKey || fileSigKey(meta.file) !== parsed.sigKey ||
          parsed.diagnostics.length || header.id !== id || header.version !== 4 ||
          typeof header.seeded !== "boolean") return "unverified";
      if (meta.parentSession || meta.delegationDepth > 0 || parsed.parentSession ||
          header.origin === "subagent" || header.depth > 0 || parsed.delegatedTask) return "subordinate";
      // Native roots have an explicit numeric zero depth, no parent and no origin.
      if (header.depth !== 0 || header.parent !== undefined || header.origin !== undefined) return "unverified";
      if (parsed.hasOpenTurn || parsed.isLive) return "active";
      const end = parsed.lastTurnEnd;
      if (!(Number.isSafeInteger(end?.seq) && end.seq > 0) ||
          !["completed", "error", "interrupted", "aborted"].includes(end.kind) ||
          (header.seeded && (!header.lastSeedSeq || end.seq <= header.lastSeedSeq))) return "unverified";
      // A new owner input or a native scheduled delivery can start a turn not yet on disk.
      if (parsed.lastWakeEnvelopeSeq > end.seq) return "active";
      // Unlike ordinary activity badges, an unreadable/malformed lock is not evidence of idle.
      try {
        const lock = fs.lstatSync(path.join(meta.dir, "session.lock"));
        if (!lock.isFile()) return "unverified";
        if (Date.now() - lock.mtimeMs < 5 * 60_000) return "active";
      } catch (error) { if (error?.code !== "ENOENT") return "unverified"; }
      const after = fs.lstatSync(meta.file);
      return after.isFile() && after.ino === before.ino && after.dev === before.dev && after.ctimeMs === before.ctimeMs &&
        after.mtimeMs === before.mtimeMs && after.size === before.size ? null : "unverified";
    } catch { return "unverified"; }
  }

  /** Locate one correlated tool call by callId in a parsed session log. */
  function findToolCall(parsed, callId) {
    if (!parsed || typeof callId !== "string" || !callId) return null;
    for (let index = (parsed.toolCalls || []).length - 1; index >= 0; index -= 1) {
      const call = parsed.toolCalls[index];
      if (call?.callId === callId) {
        return extractToolCallDetail({ ...call, cwd: call.cwd || parsed.session?.cwd || null });
      }
    }
    return null;
  }

  return {
    discover,
    nativeArchiveReason,
    fileSigKey,
    readWorkspaceRegistry,
    loadParsed,
    sessionLiveness,
    metaFromParsed,
    buildDigest,
    collectEvidence,
    readApiEvents,
    findToolCall,
    extractArtifacts,
    extractSubtasks,
    latestTodos,
    toolBrief,
    parseJsonlEvents,
    decompressSessionBuffer,
    sessionsRoot,
    registryPath: path.join(home, "storages", "workspace.json"),
  };
}

export { readableTitle, shortHash, clip };
