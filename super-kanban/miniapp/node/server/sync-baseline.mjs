// Shared by the sender and the local loader. A loader must be able to
// compare identities before portable projection or task normalization.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { badRequest } from "./http.mjs";
import { t } from "./i18n.mjs";
import { readSidecar } from "./private-sidecar.mjs";

export const channelId = seed => createHash("sha256").update(seed).digest("hex");
export const keyOf = (kind, row, project = "") => [kind, project, row.id].join("/");
export const digest = value => createHash("sha256").update(JSON.stringify(value, (_, item) =>
  item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(k => [k, item[k]])) : item)).digest("base64url");

// DSH automatic IDs are shorter than the portable manual ID space. Preserve
// compatible IDs, otherwise give every reference the same deterministic ID.
export function taskId(id) {
  if (typeof id !== "string" || !id) throw badRequest(t("迁移内容不兼容，请检查任务、项目和交付版本后重试。"));
  if (/^t_(?:[0-9a-f]{16}|[0-9a-f-]{36})$/.test(id)) return id;
  return "t_" + createHash("sha256").update("portable-task/v1:" + id).digest("hex").slice(0, 16);
}

// Read only this installation's files, never the relay or another board.
// A first sender can legitimately have no epoch on either side of the check.
function pairedRows(dir, raw) {
  try {
    const local = readSidecar(join(dir, "paired-sync.json"), 4096);
    if (typeof local?.secret !== "string" || !/^[\w-]{43}$/.test(local.secret)) return null;
    const data = readSidecar(join(dir, "paired-ledger.json"), 64 * 1024 ** 2);
    if (!data || data.epoch !== raw.pairEpoch || data.channel !== channelId(Buffer.from(local.secret, "base64url"))) return null;
    const peers = Object.values(data.peers);
    const sent = data.out?.baseline;
    const received = peers.length === 1 ? peers[0].baseline : null;
    const touched = new Set(data.out?.touched);
    return key => {
      const prior = sent?.version === 1 && sent.rows?.[key];
      // An inbound commit may precede the first send or invalidate a
      // previously sent row. Otherwise a peer's old value is not local proof.
      if ((!prior || touched.has(key)) && received?.version === 1) return received.rows?.[key] ?? prior;
      return prior;
    };
  } catch {
    // An unreadable ledger cannot establish a prior value. The pairing
    // protocol independently refuses to sync through an unreadable ledger.
    return null;
  }
}

export function lostPairedDeadline(dir, raw) {
  let lookup;
  const lost = (kind, row) => {
    if (!row || typeof row.id !== "string" || !row.id || Object.hasOwn(row, "dueDate")) return false;
    // Sparse legacy projects and cards predate mandatory deadline keys.
    const task = kind === "task";
    const fields = task ? ["createdAt", "sessionContext", "keyFacts"] : ["notes", "workspaceId", "archived", "updatedAt"];
    if (!fields.every(key => Object.hasOwn(row, key)) || (task && typeof row.createdAt !== "string")) return false;
    if (lookup === undefined) lookup = pairedRows(dir, raw);
    const prior = lookup?.(keyOf(kind, task ? { id: taskId(row.id) } : row));
    return typeof prior?.dueDate === "string" && /^[\w-]{43}$/.test(prior.dueDate) &&
      prior.dueDate !== digest(null) && (!task || prior.born === digest(row.createdAt));
  };
  return (Array.isArray(raw.tasks) && raw.tasks.some(row => lost("task", row))) ||
    (Array.isArray(raw.projects) && raw.projects.some(row => lost("project", row)));
}
