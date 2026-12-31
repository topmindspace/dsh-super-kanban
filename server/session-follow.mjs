import path from "node:path";
import { createHash } from "node:crypto";
import { badRequest, conflict, validSessionId } from "./http.mjs";
import { readSidecar, writeSidecar, unavailable } from "./private-sidecar.mjs";
import { captureLinks } from "./session-plan.mjs";

// Only this owner-UI sidecar knows the host IDs. Tasks, transfers and agents
// continue to see the one-way capture fingerprint alone.
const LIMIT = 20, TTL = 30 * 86400000, MAX_BYTES = 64 * 1024;
const fileFor = dir => path.join(dir, "session-follow.json");
const fingerprint = id => createHash("sha256").update("mm-session/v1:" + id).digest("hex");
const fields = (input, allowed) => input && typeof input === "object" && !Array.isArray(input) &&
  Object.keys(input).every(key => allowed.includes(key));
const text = value => typeof value === "string" && value.length > 0;
const validId = value => validSessionId(value) && value.trim() === value;
const stale = () => conflict("session-follow-stale");

// Resolve all grants in one pass under the lease. An ambiguous task id or
// fingerprint is unsafe even if only one of the claimants is still active.
function owners(tasks) {
  const ids = new Map(), links = new Map();
  for (const task of tasks) {
    ids.set(task.id, ids.has(task.id) ? null : task);
    for (const { key } of captureLinks(task)) links.set(key, links.has(key) ? null : task);
  }
  return row => {
    const task = ids.get(row.id);
    return task && links.get(row.key) === task && task.createdAt === row.createdAt &&
      !task.archived && task.status !== "done" ? task : null;
  };
}

function read(file) {
  const saved = readSidecar(file, MAX_BYTES);
  if (saved === null) return null;
  if (!fields(saved, ["version", "boardId", "epoch", "rows"]) || saved.version !== 1 ||
      !text(saved.boardId) || !Array.isArray(saved.rows) || saved.rows.length > LIMIT) throw unavailable();
  const seen = new Set();
  for (const row of saved.rows) {
    if (!fields(row, ["sessionId", "id", "createdAt", "key", "expiresAt"]) ||
        !validId(row.sessionId) || !text(row.id) || !text(row.createdAt) || !Number.isSafeInteger(row.expiresAt) ||
        row.key !== fingerprint(row.sessionId) || seen.has(row.key)) throw unavailable();
    seen.add(row.key);
  }
  return saved;
}

function active(saved, state, now, owner) {
  if (!saved || state.recoveryRequired || saved.epoch !== (state.pairEpoch ?? null)) return [];
  return saved.rows.filter(row => row.expiresAt > now && row.expiresAt <= now + TTL && owner(row));
}

// Under the board write lease, before publication: even a quick undo or
// relink must not silently revive a previous grant. A broken sidecar cannot
// grant access and must not prevent unrelated board edits.
export function pruneSessionFollows(dir, state) {
  const file = fileFor(dir);
  let saved;
  try { saved = read(file); } catch { return; }
  if (!saved?.rows.length) return;
  const rows = active(saved, state, Date.now(), owners(state.tasks));
  if (rows.length !== saved.rows.length) writeSidecar(file, { ...saved, rows }, MAX_BYTES);
}

export function sessionFollow(store, boardId, state, input) {
  const { action, sessionId, id, createdAt, updatedAt } = input ?? {};
  const keys = ["action", "boardId"];
  if (action === "add" || action === "remove") keys.push("sessionId");
  if (action === "add") keys.push("id", "createdAt", "updatedAt");
  if (!["list", "clear", "add", "remove"].includes(action) || !fields(input, keys) || !text(input.boardId) ||
      (keys.includes("sessionId") && !validId(sessionId)) ||
      (action === "add" && ![id, createdAt, updatedAt].every(text))) throw badRequest("invalid-session-follow");
  if (input.boardId !== boardId) throw stale();
  return store.withCurrentBoard(() => {
    const now = Date.now(), file = fileFor(store.dir);
    const saved = action === "clear" ? null : read(file);
    const owner = action === "add" || saved?.rows.length ? owners(state.tasks) : null;
    const rows = saved?.boardId === boardId ? active(saved, state, now, owner).filter(row => row.sessionId !== sessionId) : [];
    if (action === "add") {
      const row = { sessionId, id, createdAt, key: fingerprint(sessionId), expiresAt: now + TTL };
      if (owner(row)?.updatedAt !== updatedAt) throw stale();
      if (rows.length >= LIMIT) throw conflict("session-follow-limit");
      rows.push(row);
    }
    if (action === "clear" || action === "add" || rows.length !== (saved?.rows.length ?? 0)) {
      writeSidecar(file, { version: 1, boardId, epoch: state.pairEpoch ?? null, rows }, MAX_BYTES);
    }
    return rows;
  });
}
