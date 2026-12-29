// Reuse the recommendation order, but rebuild explanations from categories.
// A recommendation's human-readable reason may contain a session request,
// private follow-up, filename, checklist step or another card's title.
function digestReason(item, signal, impact, risk, pick, reminder, today) {
  const { task, check, reply, due, result } = item;
  const affected = impact.byTask.get(task.id), waiting = impact.waiting.get(task.id);
  const reasons = [];
  if (reply) reasons.push(t("等你回应"));
  if (risk) reasons.push(risk.action.section === "handoff" ? t("交接跟进晚于截止日 {0}", [risk.deadline]) : risk.reason);
  if (due && due <= today) reasons.push(dueLabel(task, today));
  if (check.manualIssues && !result) reasons.push(t("未解决的手动问题 {0}", [check.manualIssues]));
  else if (!check.manualIssues && check.blocked && (check.issues || task.status === "blocked" || signal?.kind !== "dependency"))
    reasons.push(t("有阻碍"));
  if (waiting && !risk) {
    if (waiting.open.length) reasons.push(t("等待依赖"));
    if (waiting.unknown) reasons.push(t("前置任务待核实"));
  }
  if (affected) reasons.push(affected.ready ? dependencyReadyLabel(affected.ready) : dependencySummary(affected));
  if (check.status !== "done") {
    if (pick >= 0) reasons.push(t("今日重点"));
    if (reminder) reasons.push(reminder === "handoff" ? t("交接跟进") : t("跟进提醒"));
    if (task.pinned) reasons.push(t("已置顶"));
    else if (todayPriority(task) && ["P0", "P1"].includes(task.priority)) reasons.push(priorityOption(task.priority));
    if (!reasons.length && !result) {
      if (due) reasons.push(dueLabel(task, today));
      if (signal?.kind === "quiet") reasons.push(t("久未更新"));
      if (check.remaining) reasons.push(t("查看剩余 {0} 项子任务", [check.remaining]));
      if (!reasons.length) reasons.push(STATUS_META[check.status].label);
    }
  }
  return reasons.join(" · ");
}

function digestGroup(row) {
  if (row.lead) return row.decision ? t("先处理 · 等你决定") : t("先处理");
  if (row.decision) return t("等你决定");
  return row.risk ? t("风险与依赖") : row.reminder ? t("待跟进") : t("近期进展");
}

function projectDigest(items, signals = new Map(), choices = {}, today, deadline) {
  const tasks = items.map(item => item.task);
  const index = projectActionIndex(tasks, choices);
  const { early, covered } = projectEarlyRisks(index, signals, today, choices, { dueDate: deadline }, true);
  const impact = dependencyImpact(index, signals, today, choices.handoffDates);
  const next = projectRecommendation(tasks, signals, today, choices, { early, impact });
  const rows = [], titles = new Map();
  let decisions = 0;
  for (const item of items) {
    const { task, check, result, reply, due } = item;
    if (!index.has(task.id)) continue;
    const signal = signals.get(task.id), alert = early.get(task.id);
    const lead = next?.task === task;
    const { handoffDue, followDue, quiet, pick } = projectActionTiming(task, today, choices);
    const reminder = handoffDue ? "handoff" : followDue && !quiet ? "followup" : null;
    const decision = !!(reply || check.review || check.pending || result?.kind === "done");
    const waiting = impact.waiting.get(task.id);
    // If a direct prerequisite already explains a delay, don't repeat the
    // same warning under each waiting task. Unknown links still need a check.
    const explained = covered.has(task.id) || waiting?.open.some(card => card === next?.task);
    const risk = !!(alert || (due && due <= today) || check.issues || task.status === "blocked" ||
      (check.blocked && (waiting?.unknown || !explained)));
    if (!result && !lead && !decision && !risk && !reminder) continue;
    if (decision) decisions++;
    const title = result?.title || phaseTitle(task);
    const reason = digestReason(item, signal, impact, alert, pick, reminder, today);
    const text = [reason, result?.text].filter(Boolean).join(" · ");
    const action = lead ? next.action : alert?.action;
    const section = reply ? "reply" : check.scope ? "scope" : action?.section || reminder ||
      (result ? result.section : waiting ? "dependencies" : check.issues ? "issues" : due ? "deadline" : null);
    const row = { ...taskChoice(task), title, text, section, lead, decision, risk, reminder,
      kind: result?.kind, at: result?.at || 0,
      line: result && !reason ? result.line : t("「{0}」{1}", [title, text]) };
    if (lead) {
      row.heading = next.heading;
      row.label = next.action.label;
      row.early = !!alert;
    }
    if (!titles.has(title)) titles.set(title, []);
    titles.get(title).push(row);
    rows.push(row);
  }
  // Disambiguate equally named and redacted cards locally. Never put a
  // board identifier or a creation timestamp in the displayed suffix.
  for (const group of titles.values()) if (group.length > 1) {
    group.sort((a, b) => a.id.localeCompare(b.id));
    group.forEach((row, i) => {
      row.title += " · #" + (i + 1);
      row.line = t("「{0}」{1}", [row.title, row.text]);
    });
  }
  rows.sort((a, b) => Number(b.lead) - Number(a.lead) || Number(b.decision) - Number(a.decision) ||
    Number(b.risk) - Number(a.risk) || Number(!!b.reminder) - Number(!!a.reminder) ||
    PHASE_ORDER.indexOf(a.kind) - PHASE_ORDER.indexOf(b.kind) ||
    b.at - a.at || a.id.localeCompare(b.id));
  // Keep the most conclusive dated event in the collapsed summary, even
  // when pending decisions head the expanded list.
  const recent = PHASE_ORDER.map(kind => rows.find(row => row.kind === kind && row.at && !row.lead)).find(Boolean);
  return { rows, decisions, recent: recent?.line };
}
