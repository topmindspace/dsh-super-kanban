// Scan phases yield to commands, which replace the task array transactionally.
// Build the index on demand and add new scan-created tasks in board order.
export function createScanTaskIndex(readTasks) {
  let tasks, ids, bindings, reviewers;

  function remember(task) {
    if (!ids.has(task.id)) ids.set(task.id, task);
    function bind(id) {
      if (!id) return;
      const previous = bindings.get(id);
      if (!previous || (previous.archived && !task.archived)) bindings.set(id, task);
    }
    bind(task.primarySessionId);
    if (!task.archived && task.primarySessionId && !reviewers.get(task.primarySessionId)?.primarySessionId) {
      reviewers.set(task.primarySessionId, task);
    }
    for (const { id } of task.sessions || []) {
      bind(id);
      if (id && !task.archived && !task.primarySessionId && !reviewers.has(id)) reviewers.set(id, task);
    }
  }

  function refresh() {
    const current = readTasks();
    if (current === tasks) return;
    tasks = current;
    ids = new Map();
    bindings = new Map();
    reviewers = new Map();
    for (const task of tasks) remember(task);
  }

  return {
    byId(id) { refresh(); return ids.get(id) || null; },
    bySession(id) { refresh(); return bindings.get(id) || null; },
    reviewOwner(id) { refresh(); return reviewers.get(id) || null; },
    add(task) { refresh(); remember(task); },
    invalidate() { tasks = null; },
  };
}
