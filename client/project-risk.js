// Signals may come from the whole board. Only resolve links, dates and
// titles against the cards that can actually be opened in this view.
function projectActionIndex(tasks, choices) {
  const index = new Map();
  for (const task of tasks) {
    if (task.archived || (task.projectId && choices.activeProjects && !choices.activeProjects.has(task.projectId))) continue;
    index.set(task.id, task);
  }
  return index;
}

function projectTiming(task, choices) {
  const handoff = task.status !== "done" && reviewDate(choices.handoffDates?.get(task.id));
  const follow = task.status !== "done" && reviewDate(task.followUpDate);
  const next = follow && (!handoff || follow < handoff) ? follow : handoff;
  const saved = choices.deferred?.get(task.id);
  const paused = sameTaskChoice(saved, task) && (!saved.priority || saved.priority === task.priority) &&
    saved.at === taskActivityAt(task, choices.now);
  return { handoff, follow, next, paused };
}

// Attribute a direct conflict to the card whose date or blocker needs
// attention. Several deliveries may share it. Show its earliest constraint
// once, without turning every dependency into a scheduling conflict.
function projectEarlyRisks(index, signals, today, choices, project, anonymous = false) {
  const early = new Map(), covered = new Set(), timings = new Map();
  const projectDate = reviewDate(project?.dueDate);
  if (!projectDate && !Array.from(index.values()).some(task => task.dueDate)) return { early, covered };
  const boundary = new Date(today + "T12:00:00");
  boundary.setDate(boundary.getDate() + 7);
  const week = localDateKey(boundary);
  for (const card of index.values()) {
    if (card.status === "done") continue;
    const signal = signals.get(card.id);
    if (taskRunningLabel(card) || hasPendingSessionTurn(card) || todayCriticalIssue(card, signal) ||
        signal?.versions?.some(v => v.state === "revise") || (signal && attentionSection(signal) === "reply")) continue;
    const timing = projectTiming(card, choices);
    if (timing.paused && !card.pinned && card.priority !== "P0" && !choices.picks?.some(pick => sameTaskChoice(pick, card))) continue;
    timings.set(card.id, { ...timing, due: reviewDate(card.dueDate) });
  }
  for (const delivery of index.values()) {
    const schedule = timings.get(delivery.id);
    if (!schedule) continue;
    const projectFirst = projectDate && (!schedule.due || projectDate < schedule.due);
    const deadline = projectFirst ? projectDate : schedule.due;
    if (!deadline || deadline < today || (schedule.next && schedule.next <= deadline)) continue;
    const limit = projectFirst ? t("项目截止 {0}", [deadline]) : t("任务截止 {0}", [deadline]);
    const consider = task => {
      const timing = timings.get(task.id);
      if (!timing || (timing.due && timing.due < today) || (timing.next && timing.next <= deadline)) return;
      const prerequisite = task !== delivery;
      const target = prerequisite && !projectFirst && !anonymous ? t("「{0}」截止 {1}", [clip(delivery.title, 28), deadline]) : limit;
      let reason, action;
      if (timing.next) {
        const handoff = timing.next === timing.handoff;
        reason = handoff ? t("交接跟进 {0}，晚于{1}", [timing.next, target]) : t("跟进 {0}，晚于{1}", [timing.next, target]);
        action = handoff ? { section: "handoff", label: t("核对交接回复") } : { section: "followup", label: t("核对跟进日期") };
      } else if (prerequisite && timing.due > deadline) {
        reason = t("前置到期 {0}，晚于{1}", [timing.due, target]);
        action = { section: "deadline", label: t("核对前置日期") };
      } else if (deadline <= week) {
        const signal = signals.get(task.id);
        if (task.status === "blocked" || task.issues?.length || signal?.kind === "interrupted") {
          reason = target + " · " + (prerequisite ? t("前置任务受阻") : t("受阻"));
          action = task.issues?.length ? { section: "issues", label: t("查看问题") } : { section: "progress", label: t("核对任务进展") };
        } else if (signal?.kind === "quiet") {
          reason = target + " · " + t("上次活动 {0}", [localDateKey(taskActivityAt(task, choices.now))]);
          action = { section: "progress", label: t("补充进展") };
        } else if (prerequisite && !timing.due && !taskDependencies(task, index)) {
          reason = target + " · " + t("前置任务未完成，未设到期日");
          action = projectNextStep(task)?.section === "remaining"
            ? { section: "remaining", label: t("查看剩余 {0} 项子任务", [unfinishedSubtasks(task)]) }
            : { section: "progress", label: t("核对任务进展") };
        }
      }
      if (!action) return;
      if (prerequisite) covered.add(delivery.id);
      const prior = early.get(task.id);
      if (prior && (prior.deadline < deadline ||
          (prior.deadline === deadline && prior.action.section !== "progress"))) return;
      early.set(task.id, { task, deadline, reason, action, heading: t("交付风险"), early: true });
    };
    consider(delivery);
    for (const card of taskDependencies(delivery, index)?.open || []) consider(card);
  }
  return { early, covered };
}
