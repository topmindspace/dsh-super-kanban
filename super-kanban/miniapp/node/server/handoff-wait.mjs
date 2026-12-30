import path from "node:path";
import { randomUUID } from "node:crypto";
import { badRequest, conflict } from "./http.mjs";
import { t } from "./i18n.mjs";
import { HANDOFF_WAIT_LIMITS } from "./portable-handoff.mjs";
import { readSidecar, writeSidecar, regular, unavailable } from "./private-sidecar.mjs";
import { dateOnly } from "./projects.mjs";

// Deliberately outside task snapshots, change history, model input, backups
// and the sync ledger. A removed card can be recovered under its own identity.
// Never transfer a private wait to a merge survivor or to a reused task ID.
const LIMIT = 4 * 1024 * 1024;
const key = row => JSON.stringify([row.id, row.createdAt]);
const fields = ["who", "what", "followUpDate"];
const keys = (value, allowed) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).every(name => allowed.includes(name));
const string = value => typeof value === "string" && value.length > 0;
function validWait(row) {
  return Object.entries(HANDOFF_WAIT_LIMITS).every(([name, limit]) =>
    typeof row[name] === "string" && row[name].length <= limit && !/[\u0000-\u001f\u007f]/.test(row[name])) &&
    (row.followUpDate === "" || dateOnly(row.followUpDate)) &&
    !!(row.who.trim() || row.what.trim() || row.followUpDate);
}

export function createHandoffWaits(store, boardId) {
  const file = path.join(store.dir, "handoff-waits.json");
  function read() {
    store.assertPrivateDirs();
    if (!regular(file, LIMIT)) return new Map();
    const saved = readSidecar(file, LIMIT);
    if (!keys(saved, ["version", "rows"]) || saved.version !== 1 || !Array.isArray(saved.rows)) throw unavailable();
    const rows = new Map();
    for (const row of saved.rows) {
      if (!keys(row, ["id", "createdAt", "revision", ...fields]) || !string(row.id) || !string(row.createdAt) ||
          !string(row.revision) || rows.has(key(row)) || (fields.some(name => Object.hasOwn(row, name)) && !validWait(row))) {
        throw unavailable();
      }
      rows.set(key(row), row);
    }
    return rows;
  }

  function snapshot(tasks) {
    try {
      const rows = read();
      const handoffWaits = [], revisions = Object.create(null);
      if (rows.size) {
        const matches = new Map();
        for (const task of tasks) matches.set(task.id, matches.has(task.id) ? null : task);
        for (const row of rows.values()) {
          if (matches.get(row.id)?.createdAt !== row.createdAt) continue;
          if (Object.hasOwn(row, "who")) handoffWaits.push(row);
          else revisions[row.id] = row.revision;
        }
      }
      return { handoffWaits, handoffWaitRevisions: revisions };
    } catch {
      // A read failure must not offer to replace the file with an empty list.
      return { handoffWaitUnavailable: true };
    }
  }

  function save(payload, tasks) {
    const { id, expectedCreatedAt, expectedUpdatedAt, expectedRevision, wait } = payload;
    if (!keys(payload, ["boardId", "id", "expectedCreatedAt", "expectedUpdatedAt", "expectedRevision", "wait"]) ||
        !string(id) || !string(expectedCreatedAt) || !string(expectedUpdatedAt) ||
        !(expectedRevision === null || string(expectedRevision)) ||
        (wait !== null && (!keys(wait, fields) || !validWait(wait)))) {
      throw badRequest(t("请检查交接对象、等待内容和跟进日期。"));
    }
    const stale = () => conflict(t("任务或交接记录已变化，请核对后再保存。"));
    const matching = tasks.filter(row => row.id === id), task = matching[0];
    if (payload.boardId !== boardId || matching.length !== 1 || task.createdAt !== expectedCreatedAt ||
        task.updatedAt !== expectedUpdatedAt || (wait && (task.archived || task.status === "done"))) throw stale();
    return store.withCurrentBoard(() => {
      const rows = read(), prior = rows.get(key(task));
      if ((prior?.revision ?? null) !== expectedRevision || (!wait && !Object.hasOwn(prior || {}, "who"))) throw stale();
      // Retain only a fresh revision on explicit end. A stale empty form
      // cannot recreate a handoff that another window recorded and ended.
      const next = { id, createdAt: task.createdAt, revision: randomUUID() };
      if (wait) Object.assign(next, { who: wait.who.trim(), what: wait.what.trim(), followUpDate: wait.followUpDate });
      rows.set(key(task), next);
      writeSidecar(file, { version: 1, rows: [...rows.values()] }, LIMIT);
      return wait ? next : null;
    });
  }

  return { snapshot, save };
}
