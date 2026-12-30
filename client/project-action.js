// Read the same choices as Today, including when browser storage is unavailable.
// Other views do not need to subscribe, read or prune the saved plan.
function noProjectSubscription() { return () => {}; }
function noProjectSelection() { return null; }

function useProjectChoices(standalone, storage, cache, index, now, handoffDates, projects, active) {
  const store = useTodayStore(standalone, storage?.boardId, cache);
  const raw = React.useSyncExternalStore(active ? store.subscribe : noProjectSubscription, active ? store.get : noProjectSelection);
  const later = React.useSyncExternalStore(active ? store.later.subscribe : noProjectSubscription, active ? store.later.get : noProjectSelection);
  return React.useMemo(() => active ? {
    store, now, handoffDates, activeProjects: new Set(projects.filter(p => !p.archived).map(p => p.id)),
    picks: readTodayFocus(raw, now, index, storage?.savedAt).picks,
    deferred: readTodayLater(later, localDateKey(now)),
  } : { store }, [store, active, raw, later, now, index, storage?.savedAt, handoffDates, projects]);
}

// User choices and time-sensitive checks take precedence over impact.
// A blocked task may still have a reply or a result to inspect.
const PROJECT_ACTION_ORDER = [
  "request", "reply", "overdue", "today", "critical", "focus", "followup", "urgent", "risk", "soon", "priority",
  "issue", "review", "prerequisite", "doing", "partial", "check", "waiting", "completed",
];

// Use the same check-in rules for every row in the brief and the lead.
// A new private handoff has its own reminder, independent of a deferral
// of a routine Today suggestion on the same card.
function projectActionTiming(task, today, choices) {
  const { handoff, follow, next, paused } = projectTiming(task, choices);
  const handoffDue = handoff && handoff <= today;
  const followDue = follow && follow <= today;
  const pick = choices.picks?.findIndex(item => sameTaskChoice(item, task)) ?? -1;
  const running = taskRunningLabel(task) || (hasPendingSessionTurn(task) && t("等待会话回复"));
  const future = !handoffDue && !followDue && next;
  const quiet = !handoffDue && (running || future || (pick < 0 && paused && !task.pinned && task.priority !== "P0"));
  return { handoff, handoffDue, followDue, pick, running, future, quiet };
}

// Compare only the tasks in this project. A broad board signal may contain
// the title of a prerequisite outside the search or even a retired project.
// Always resolve those links again against this view before naming a card.
function projectRecommendation(tasks, signals, today, choices = {}, { week, early: alerts, project, impact: scopedImpact } = {}) {
  const index = projectActionIndex(tasks, choices);
  const early = alerts || projectEarlyRisks(index, signals, today, choices, project).early;
  const impact = scopedImpact || dependencyImpact(index, signals, today, choices.handoffDates);
  const near = new Set(week || taskSchedule(tasks.filter(task => reviewDate(task.dueDate)), today + "T12:00:00").week);
  let lead, pause;
  for (const task of index.values()) {
    const signal = signals.get(task.id);
    const done = task.status === "done";
    const section = signal && attentionSection(signal);
    const reply = section === "reply";
    const review = section === "review" || signal?.versions?.length;
    const issue = section === "unblock" && signal.kind !== "dependency";
    if (done && !reply && !review && !issue) continue;
    const date = reviewDate(task.dueDate) && deadlineKind(task, today);
    const critical = todayCriticalIssue(task, signal) || signal?.versions?.some(v => v.state === "revise");
    const { handoff, handoffDue, followDue, pick, running, future, quiet } = projectActionTiming(task, today, choices);
    const risk = early.get(task.id);
    const entry = impact.byTask.get(task.id);
    const waiting = impact.waiting.get(task.id);
    // A future check-in, a running session and a deferral are not new
    // assignments. Keep real replies, deadlines and serious issues visible.
    if (!reply && !date && !critical && !done && !risk && quiet) {
      const reason = running || (future ? (future === handoff ? t("交接跟进 · {0}", [handoff]) : t("{0} 跟进", [future])) : t("今天已暂缓"));
      if (!pause || (future && (!pause.date || future < pause.date))) pause = { date: future, quiet: task.title + " · " + reason };
      continue;
    }
    // A dependency alone is a reason to inspect, never to execute. Its
    // readiness can only be credited to its own direct prerequisite.
    const blocked = !risk && !handoffDue && !followDue && (
      (waiting && !reply && !issue && !review) ||
      (signal?.kind === "blocked" && !date && pick < 0 && !todayPriority(task) && !critical && !review));
    const lane = reply ? (signal.rank === 0 ? "request" : "reply") : done ? "completed" : blocked ? "waiting" :
      date || (critical ? "critical" : pick >= 0 ? "focus" : handoffDue || followDue ? "followup" :
      early.size && (task.pinned || task.priority === "P0") ? "urgent" : risk ? "risk" :
      near.has(task) ? "soon" : todayPriority(task) ? "priority" : issue ? "issue" : review ? "review" :
      entry?.ready && !task.dueDate ? "prerequisite" : task.status === "in_progress" ? "doing" :
      entry && !task.dueDate ? "partial" : signal ? "check" : null);
    if (!lane) continue;
    const item = { task, signal, risk, entry, waiting, reply, issue, review, running, pick, lane, handoff, handoffDue, followDue, future };
    if (!lead || compareProjectActions(item, lead) < 0) lead = item;
  }
  if (lead?.risk) return lead.risk;
  return lead ? projectActionDetail(lead, today) : pause;
}

function compareProjectActions(a, b) {
  const focusOrder = item => item.pick >= 0 ? item.pick : Number.MAX_SAFE_INTEGER;
  return PROJECT_ACTION_ORDER.indexOf(a.lane) - PROJECT_ACTION_ORDER.indexOf(b.lane) ||
    focusOrder(a) - focusOrder(b) ||
    (a.lane === "risk" && a.risk.deadline.localeCompare(b.risk.deadline)) ||
    (["priority", "urgent"].includes(a.lane) && compareTasks(a.task, b.task)) ||
    (reviewDate(a.task.dueDate) || "9999-12-31").localeCompare(reviewDate(b.task.dueDate) || "9999-12-31") ||
    (b.entry?.ready || 0) - (a.entry?.ready || 0) ||
    Number(b.task.status === "in_progress") - Number(a.task.status === "in_progress") ||
    compareTasks(a.task, b.task) || a.task.id.localeCompare(b.task.id);
}

function projectActionDetail(item, today) {
  const { task, signal, entry, waiting, reply, issue, review, running, pick, handoff, handoffDue, followDue, future } = item;
  const approval = reply && task.pendingSessions?.find(p => p?.canAct && p.canAnswer?.());
  const done = task.status === "done";
  const reasons = [!done && reviewDate(task.dueDate) && dueLabel(task, today), pick >= 0 && t("今日重点"),
    !done && (task.pinned ? t("已置顶") : todayPriority(task) && priorityOption(task.priority))];
  let action = projectTaskAction(task, signal, task.reviewTools);
  let heading, detail;
  if (reply) {
    heading = approval || signal.kind === "waiting_user" || task.pendingSessions?.some(p => p.kind === "question")
      ? t("等你回应") : t("核对会话请求");
    action = { section: "reply", label: t("核对会话请求") };
    reasons.push(signal.label);
    detail = signal.text;
  } else if (issue && !(signal.kind === "blocked" && (handoffDue || followDue))) {
    heading = t("先查明受阻原因");
    reasons.push(signal.kind === "blocked" ? t("受阻") : signal.label);
    if (signal.kind === "issue" || signal.kind === "failed") detail = signal.text;
    if (task.issues?.length) action = { section: "issues", label: t("查看问题") };
  } else if (handoffDue) {
    heading = t("交接跟进");
    reasons.push(t("原定 {0} 跟进", [handoff]));
    action = { section: "handoff", label: t("核对交接回复") };
  } else if (review) {
    heading = signal.kind === "scope" ? t("核对新范围") : t("核对结果");
    const version = signal.versions?.find(v => v.state === "revise") || signal.versions?.[0];
    if (version && !task.reviewTools?.length && signal.kind !== "scope") {
      action = { section: "versions", label: deliveryActionLabel(version) };
      reasons.push(deliveryActionText(version));
    } else {
      reasons.push(signal.kind === "dependency" ? t("待核对的结果") : signal.label);
      if (action.section === "remaining" && !waiting && !done) detail = projectNextStep(task)?.text;
      if (action.section === "remaining" && (waiting || done)) action = { section: "acceptance", label: t("核对结果") };
    }
  } else if (followDue || future) {
    heading = t("跟进提醒");
    const checkHandoff = future && future === handoff;
    reasons.push(checkHandoff ? t("交接跟进 · {0}", [handoff]) : t("{0} 跟进", [task.followUpDate]));
    action = { section: checkHandoff ? "handoff" : "followup", label: t("核对进展，更新跟进日期") };
  } else if (waiting) {
    heading = t("检查任务依赖");
    reasons.push(t("等待依赖"), waiting.open[0]?.title, waiting.unknown && t("前置任务待核实"));
    action = { section: "dependencies", label: t("检查任务依赖") };
  } else if (running || signal && !["due", "quiet"].includes(signal.kind)) {
    heading = t("核对任务进展");
    reasons.push(running || signal.label);
  } else {
    const step = projectNextStep(task);
    heading = entry ? t("先做前置任务") : !step && task.status === "in_progress" ? t("核对任务进展") : t("建议先做");
    if (entry) reasons.push(entry.ready ? dependencyReadyLabel(entry.ready) : dependencySummary(entry),
      entry.affected.length === 1 && t("影响「{0}」的进度", [entry.affected[0].task.title]));
    if (signal?.kind === "quiet") reasons.push(signal.label);
    else if (task.status === "in_progress") reasons.push(t("进行中"));
    detail = step?.text;
    if (step?.section) action = { section: step.section, label: t("查看剩余 {0} 项子任务", [unfinishedSubtasks(task)]) };
    else if (step) action = { section: "next", label: t("查看下一步") };
    else if (entry) action = { section: "dependencies", label: t("查看前置任务") };
  }
  if (detail && detail !== task.title && !reasons.includes(detail)) reasons.push(detail);
  return { task, heading, reason: reasons.filter(Boolean).join(" · "), action, approval };
}

function projectDecision(next, onOpen, onApproval, resume) {
  const approval = next.approval && onApproval;
  return h("div", { className: "sk-overview-decision" },
    h("h3", null, next.heading),
    h("button", { type: "button", className: "sk-overview-next", "aria-haspopup": "dialog",
      "data-early-risk": next.early || undefined, "data-sk-initial-focus": resume ? "" : undefined,
      onClick: event => {
        event?.currentTarget?.focus?.({ preventScroll: true });
        if (approval && next.approval.canAnswer?.()) onApproval(next.approval.key);
        else onOpen(next.task.id, next.action.section, taskChoice(next.task));
      } },
      h("strong", { title: next.task.title }, next.task.title),
      h("small", { title: next.reason }, next.reason),
      h("span", { className: "sk-overview-next-action" }, approval ? t("查看请求") : next.action.label, " ›")));
}

function ProjectReviewAction({ tasks, checks, signals, project, today, projectChoices, resume, onInspect }) {
  const included = new Map(checks.map(row => [row.id, row]));
  const rows = tasks.filter(task => sameTaskChoice(included.get(task.id), task));
  const next = projectRecommendation(rows, signals, today, projectChoices, { project });
  const back = resume?.action;
  if (!next?.task) return h("p", { className: "sub", tabIndex: -1, "data-sk-initial-focus": back ? "" : undefined },
    next?.quiet || t("当前范围没有待处理事项"));
  return projectDecision(next, (id, section, choice) => onInspect(next.task, section, { ...choice, action: true }), null, back);
}
