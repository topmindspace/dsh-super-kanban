// Keep the impact graph local to the current view. A missing project, just
// like an archived one, cannot contribute a task, label or count.
function dependencyIndex(tasks, projects) {
  const active = new Set(projects.filter(project => !project.archived).map(project => project.id));
  const index = new Map();
  for (const task of tasks) {
    if (!task.archived && (!task.projectId || active.has(task.projectId))) index.set(task.id, task);
  }
  return index;
}

// A dependency may outrank a task's issue in the usual attention queue.
// Check the underlying fields too, without quoting any signal text.
function dependencyConcern(task, signal, today, handoffDates) {
  if (task.pendingSessions?.length || task.attention === "waiting_user") return t("等你回应");
  if (task.status === "blocked" || task.issues?.length || task.writeOverlap || signal?.kind === "failed" ||
      task.sessionContext?.lastTurnEnd === "error") return t("仍有待处理问题");
  if (taskRunningLabel(task) || hasPendingSessionTurn(task)) return t("核对任务进展");
  if (task.needsAcceptanceReview || task.scopeProposal?.id || ["review", "acceptance"].includes(task.attention) ||
      task.sessionContext?.verificationPending || signal?.versions?.length) return t("待核对的结果");
  const handoff = reviewDate(handoffDates?.get(task.id));
  if (handoff) return t("交接跟进 · {0}", [handoff]);
  if (reviewDate(task.followUpDate) > today) return t("{0} 跟进", [task.followUpDate]);
  return "";
}

// Only direct links count. No transitive expansion, even in a malformed
// graph. Every member of an open cycle has an unmet prerequisite itself
// and is therefore ineligible as a starting point.
function dependencyImpact(index, signals, today, handoffDates) {
  const byTask = new Map(), waiting = new Map();
  for (const task of index.values()) {
    if (task.status === "done") continue;
    const state = taskDependencies(task, index);
    if (!state) continue;
    waiting.set(task.id, state);
    if (!state.open.length) continue;
    const reason = [state.open.length > 1 && t("还有其他前置任务"), state.unknown && t("前置任务待核实"),
      dependencyConcern(task, signals.get(task.id), today, handoffDates)].filter(Boolean).join(" · ");
    for (const prerequisite of state.open) {
      if (!byTask.has(prerequisite.id)) byTask.set(prerequisite.id, { task: prerequisite, affected: [] });
      byTask.get(prerequisite.id).affected.push({ task, reason });
    }
  }
  const ranked = [];
  for (const entry of byTask.values()) {
    const { task, affected } = entry;
    const blocked = waiting.has(task.id) || dependencyConcern(task, signals.get(task.id), today, handoffDates);
    const scopes = new Set();
    entry.ready = 0;
    for (const row of affected) {
      if (row.task.projectId) scopes.add("project:" + row.task.projectId);
      else if (row.task.workspaceId) scopes.add("ws:" + row.task.workspaceId);
      if (!row.reason && blocked) row.reason = t("前置任务尚未就绪");
      if (!row.reason) entry.ready++;
    }
    entry.projects = scopes.size;
    if (blocked) continue;
    const deadline = deadlineKind(task, today);
    entry.urgent = deadline === "overdue" ? 3 : deadline || task.pinned || task.priority === "P0" ? 2 :
      task.priority === "P1" || taskFollowUpDue(task, today) ? 1 : 0;
    ranked.push(entry);
  }
  ranked.sort((a, b) => b.urgent - a.urgent || b.ready - a.ready || b.projects - a.projects ||
    b.affected.length - a.affected.length || compareTasks(a.task, b.task));
  return { index, byTask, waiting, ranked, today };
}

function dependencyLabel(task) {
  return [task.title, taskScopeLabel(task)].filter(Boolean).join(" · ");
}

function dependencyReadyLabel(count) {
  return count === 1 ? t("1 项只差这一步") : t("{0} 项只差这一步", [count]);
}

function dependencySummary(entry) {
  const count = entry.affected.length;
  return [
    entry.projects > 1 && t("涉及 {0} 个项目", [entry.projects]),
    count === 1 ? t("影响 1 项") : t("影响 {0} 项", [count]),
    entry.ready ? dependencyReadyLabel(entry.ready) : t("都还需跟进"),
  ].filter(Boolean).join(" · ");
}

function dependencyButton(task, onInspect, reason, source = false) {
  return h("button", { key: taskChoiceKey(task), type: "button", className: source ? "sk-impact-source" : "sk-impact-target",
    "aria-haspopup": "dialog", onClick: event => {
      event.currentTarget.focus({ preventScroll: true });
      onInspect(task);
    } },
    h("span", null, dependencyLabel(task)), reason && h("small", null, reason));
}

function DependencyTargets({ entry, onInspect }) {
  const [requested, setPage] = React.useState(0);
  const { affected, task } = entry;
  const page = taskCollectionPage(affected.length, null, requested, 4);
  return h("div", { className: "sk-impact-targets" },
    affected.slice(page.start, page.end).map(row =>
      dependencyButton(row.task, onInspect, row.reason || t("只差这一步"))),
    taskCollectionPager(dependencyLabel(task), page, affected.length, setPage, false));
}

// This comparison is separate from today's focus, drafts and model ranking.
function DependencySuggestions({ impact, onInspect }) {
  const [requested, setPage] = React.useState(0);
  const { ranked, today } = impact;
  const first = ranked[0], page = taskCollectionPage(ranked.length, null, requested, 3);
  const title = t("前置任务影响");
  return h("details", { className: "sk-impact-list" },
    h("summary", null, h("strong", null, title),
      h("span", { className: "sk-impact-lead", title: dependencyLabel(first.task) }, dependencyLabel(first.task)),
      h("span", { className: "sk-impact-summary" }, dependencySummary(first)),
      h(Icon, { name: "chevronDown", size: 13 })),
    h("p", null, t("先看紧急和到期事项，再看完成后有多少任务能继续。仅统计当前范围内的直接依赖。")),
    h("ol", { start: page.start + 1 }, ranked.slice(page.start, page.end).map(entry => {
      const { task } = entry;
      const reason = [task.pinned && t("已置顶"), ["P0", "P1"].includes(task.priority) && priorityOption(task.priority),
        dueLabel(task, today), dependencySummary(entry)].filter(Boolean).join(" · ");
      return h("li", { key: taskChoiceKey(task) }, dependencyButton(task, onInspect, reason, true),
        h(DependencyTargets, { entry, onInspect }));
    })),
    taskCollectionPager(title, page, ranked.length, setPage, false));
}

function TaskDependencyImpact({ task, impact, onOpenTask }) {
  const entry = impact?.byTask.get(task.id), waiting = impact?.waiting.get(task.id);
  if ((!entry && !waiting) || !sameTaskChoice(task, impact.index.get(task.id))) return null;
  const onInspect = card => onOpenTask(card.id, null, taskChoice(card));
  return h("div", { className: "sk-overview-item sk-task-impact" },
    waiting && h("h3", null, t("等待前置任务完成")),
    waiting?.open.map(card => dependencyButton(card, onInspect)),
    waiting?.unknown && h("small", null, t("前置任务待核实")),
    entry && h("h3", null, dependencySummary(entry)),
    entry && h(DependencyTargets, { entry, onInspect }));
}
