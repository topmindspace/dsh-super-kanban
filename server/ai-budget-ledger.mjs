// The main board may not be persisted until a model finishes. This journal
// records only local calendar dates and reserved logical calls, never model
// input, output, credentials or session identifiers.
import fs from "node:fs";

export function budgetStorageError(cause) {
  return Object.assign(new Error("budget-storage", { cause }), { code: "budget-storage" });
}

export function createAiBudgetLedger({ file, write }) {
  // Switching zones can revisit either adjacent calendar day. Keep the last
  // three distinct reservation dates, including the current one. Older hosts
  // can still read the top-level day and count within the 256-byte limit.
  let recent = new Map();
  let boardFloors = new Map();
  function validDay(day) {
    return typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
      Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;
  }

  function read() {
    let fd;
    try {
      const entry = fs.lstatSync(file);
      if (!entry.isFile() || entry.nlink !== 1) throw new Error("invalid-budget-ledger");
      fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    } catch (error) {
      // First use or upgrade from a version without a ledger: the board's
      // existing usage is the floor. Other read errors must not grant quota.
      if (error.code === "ENOENT") return new Map();
      throw error;
    }
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 256) throw new Error("invalid-budget-ledger");
      const record = JSON.parse(fs.readFileSync(fd, "utf8"));
      const previous = record?.previous === undefined ? [] : record.previous;
      if (!Array.isArray(previous) || previous.length > 2) throw new Error("invalid-budget-ledger");
      const days = new Map();
      for (const row of [record, ...previous]) {
        if (!validDay(row?.day) || days.has(row.day) || !Number.isSafeInteger(row.budgetUsed) || row.budgetUsed < 0)
          throw new Error("invalid-budget-ledger");
        days.set(row.day, row.budgetUsed);
      }
      return days;
    } finally {
      fs.closeSync(fd);
    }
  }

  // State reads and polling never need to re-open the file. A reservation
  // always refreshes this view under the shared writer lease.
  function applyFloor(usage) {
    const saved = boardFloors.get(usage.date) || 0;
    return { ...usage, budgetUsed: Math.max(usage.budgetUsed, saved, recent.get(usage.date) || 0) };
  }

  // An upgrade or a restored backup may have a higher count on the board
  // than in the sidecar. Remember the last committed value, not a live draft.
  function observeBoard(usage, pending) {
    boardFloors = new Map();
    const budgetUsed = Math.ceil(usage?.budgetUsed);
    if (validDay(usage?.date) && Number.isSafeInteger(budgetUsed) && budgetUsed > 0)
      boardFloors.set(usage.date, budgetUsed);
    for (const row of Array.isArray(pending) ? pending.slice(0, 2) : []) {
      if (validDay(row?.day) && Number.isSafeInteger(row.budgetUsed) && row.budgetUsed > 0)
        boardFloors.set(row.day, Math.max(row.budgetUsed, boardFloors.get(row.day) || 0));
    }
  }

  // Only carry unjournaled floors in the private board file. Manual writes
  // across midnight must still work when the model ledger is unavailable.
  function pendingFor(date) {
    return [...boardFloors].filter(([day, count]) => day !== date && count > (recent.get(day) || 0))
      .slice(0, 2).map(([day, budgetUsed]) => ({ day, budgetUsed }));
  }

  function publish(day, budgetUsed) {
    const days = new Map([[day, budgetUsed]]);
    for (const row of pendingFor(day)) days.set(row.day, row.budgetUsed);
    for (const [key, count] of recent) if (days.size < 3 && !days.has(key)) days.set(key, count);
    const previous = [...days].slice(1).map(([day, budgetUsed]) => ({ day, budgetUsed }));
    write({ day, budgetUsed, ...(previous.length && { previous }) });
    recent = days;
  }

  function reconcile(usage) {
    try {
      recent = read();
      const floor = Math.ceil(usage.budgetUsed);
      if (!Number.isSafeInteger(floor) || floor < 0) throw new Error("invalid-board-budget");
      return applyFloor({ ...usage, budgetUsed: floor });
    } catch (error) {
      // Do not move, delete or replace an unreadable ledger. Retrying after a
      // transient storage issue re-reads it; corruption is never a reset.
      throw budgetStorageError(error);
    }
  }

  function reserve(usage, limit) {
    const floor = reconcile(usage);
    if (!Number.isSafeInteger(limit) || floor.budgetUsed >= limit) return null;
    const budgetUsed = floor.budgetUsed + 1;
    try {
      // Synchronous throughout: concurrent jobs on this host cannot interleave
      // between the read and the durable replacement. Never refund a dispatch.
      publish(floor.date, budgetUsed);
    } catch (error) {
      throw budgetStorageError(error);
    }
    return { ...floor, budgetUsed };
  }

  return { reconcile, reserve, applyFloor, observeBoard, pendingFor };
}
