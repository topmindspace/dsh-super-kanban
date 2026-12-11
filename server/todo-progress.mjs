// Shared by the host and the bundled UI. A bounded rendering is not the
// denominator of a complete checklist; an unreadable item has no known status.
export function boundedTodoProgress(task) {
  const ctx = task?.sessionContext;
  if (!ctx?.todoCoverage || task.archived || task.lockedFields?.some(k => k === "subtasks" || k === "progress") ||
      (task.status === "done" && task.completionBasis !== "session_todos") || ctx.pendingUserSeq ||
      (task.primarySessionId && task.primarySessionId !== ctx.sessionId)) return null;
  if (ctx.todoCoverage === "partial") return { value: null };
  if (ctx.todoCoverage !== "clipped") return null;
  const done = ctx.todoDone, total = ctx.todoTotal;
  if (!Number.isSafeInteger(total) || total < 1 || !Number.isSafeInteger(done) || done < 0 || done > total) return { value: null };
  // A manually adjusted or mixed checklist cannot be silently equated to
  // the native snapshot. The user can still explicitly set the card progress.
  if (task.subtasks?.some(item => item?.source !== "todo" || item.doneByUser === true || item.sessionId !== ctx.sessionId)) return { value: null };
  return { done, total, value: done === total ? 100 : Math.min(99, Math.round(100 * done / total)) };
}
