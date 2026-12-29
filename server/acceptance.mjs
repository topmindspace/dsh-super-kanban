import { createHash } from "node:crypto";

const fingerprint = values => createHash("sha256").update(JSON.stringify(values)).digest("hex");

// MiniMax 0.2.1 and 0.2.2 reject new task fields on disk and in backups.
// Keep the status lock's scope in two reserved, bounded lock records there.
// Decode before normalizing the task. Live locks and cross-host transfers
// never contain these records. No history slots or user text are reserved.
const scopeLock = field => typeof field === "string" && field.startsWith("accept:");

function packedScope(task) {
  const fields = Array.isArray(task.lockedFields) && task.lockedFields.filter(scopeLock);
  if (!fields?.length) return undefined; // legacy receipt, or pre-release acceptedScope
  if (fields.length !== 2 || Object.hasOwn(task, "acceptedScope")) return null;
  const first = fields.find(field => /^accept:1a:[\w-]{22}$/.test(field));
  const last = fields.find(field => /^accept:1b:[\w-]{21}$/.test(field));
  if (!first || !last) return null;
  const value = first.slice(10) + last.slice(10);
  const bytes = Buffer.from(value, "base64url");
  return bytes.toString("base64url") === value ? bytes.toString("hex") : null;
}

export function validStandaloneScope(task) {
  return packedScope(task) !== null;
}

export function unpackStandaloneScope(task) {
  const scope = packedScope(task);
  if (scope !== undefined) {
    task.lockedFields = task.lockedFields.filter(field => !scopeLock(field));
    // null is a damaged binding, never a legacy receipt to bind anew.
    task.acceptedScope = scope;
  }
  delete task.acceptedStatusReleased;
}

// Project only copies for persistence. Include both sides of undoable merges.
export function mapStoredTasks(state, project) {
  return { ...state, tasks: state.tasks.map(project), recovery: state.recovery.map(entry => ({
    ...entry, task: project(entry.task), ...(entry.beforeTarget && { beforeTarget: project(entry.beforeTarget) }),
  })) };
}

export function encodeStandaloneScopes(state) {
  return mapStoredTasks(state, task => {
    // The editor has 13 genuine lock names. Preserve unusual older records
    // with over 18 locks in their native shape instead of truncating either
    // their locks or the receipt to fit the 20-slot file limit.
    if (!task.acceptedScope || task.lockedFields.length > 18) return task;
    const { acceptedScope, ...copy } = task;
    const value = Buffer.from(acceptedScope, "hex").toString("base64url");
    copy.lockedFields = [...task.lockedFields, "accept:1a:" + value.slice(0, 22), "accept:1b:" + value.slice(22)];
    return copy;
  });
}

// Compare the work the owner saw, independently of host IDs, evidence order,
// the derived goal status and history eviction. Legacy receipts bind on load.
export function reconcileAcceptance(task, receipt) {
  if (receipt) {
    const scope = fingerprint([task.goal.text || task.title, task.acceptanceCriteria, task.nextSteps,
      task.subtasks.map(item => [item.text, item.done === true])]);
    if (task.acceptedScope === undefined || task.acceptedScope === scope) {
      task.acceptedScope = scope;
      if (receipt.at) task.acceptedAt = receipt.at;
      return;
    }
    task.needsAcceptanceReview = true;
    task.completionBasis = null;
  }
  delete task.acceptedScope;
  delete task.acceptedAt;
}

export function proposalKey({ sessionId, seq, title, goal, nextSteps, subtasks }) {
  return fingerprint([sessionId, seq, title, goal, nextSteps, subtasks]);
}

// The host and browser use this same predicate. A manually completed task
// has no approval receipt unless the owner actually used Accept.
export function currentAcceptanceReceipt(task) {
  if (task?.status !== "done" || task.completionBasis !== "user" || task.needsAcceptanceReview === true) return null;
  const stamp = v => typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) && Number.isFinite(Date.parse(v)) ? v : null;
  const saved = stamp(task.acceptedAt);
  const latest = Array.isArray(task.history) && task.history.findLast(entry => entry?.kind === "status");
  if (latest) {
    // A later manual Done supersedes an old acceptance even on mixed-version data.
    if (latest.by !== "user" || latest.to !== "done" || !(latest.action === "accept" ||
        (!latest.action && ["确认验收", "Accept"].includes(latest.note)))) return null;
    return { at: stamp(latest.at) || saved };
  }
  return saved ? { at: saved } : null;
}
