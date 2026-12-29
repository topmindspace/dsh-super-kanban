import { createHash } from "node:crypto";

const fingerprint = values => createHash("sha256").update(JSON.stringify(values)).digest("hex");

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
