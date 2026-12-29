// Resolution history is bilingual and can be truncated. A note alone, an
// undated resolved key or a later re-open cannot establish a resolution.
function phaseResolvedAt(task, history, now) {
  if (!task.resolvedIssues?.length) return 0;
  const resolved = new Set(task.resolvedIssues);
  const key = text => typeof text === "string" && text.trim().replace(/\s+/g, " ");
  for (const issue of task.issues || []) resolved.delete(key(issue?.text));
  let latest = 0;
  for (const item of history) {
    if (item?.kind !== "edit" || item.by !== "user" || typeof item.note !== "string") continue;
    const match = /^(?:解决问题：|Resolve issue: )([\s\S]+)$/.exec(item.note);
    const at = timeValue(item.at);
    if (match && at <= now && resolved.has(key(match[1]))) latest = Math.max(latest, at);
  }
  return latest;
}

// The only free text in a local report is a checked board title. In
// particular, never quote an acceptance condition, issue, filename or note.
function phaseTitle(task) {
  const title = task.title;
  if (typeof title !== "string" || !projectContextTitle(task) || !lessonFieldSafe(title, handoffLineGuard(task)) ||
      /[\r\n/]|(?:\d[\s().+-]*){7}|\.[a-z]{2,10}\b|(?:手机|电话|住址|地址|\b(?:phone|address)\b)\s*[:：]|\d+号(?:楼|院|室)?|\b\d+\s+\w+\s+(?:st|ave|rd|street|avenue|road)\b/i.test(title.normalize("NFKC")))
    return t("已隐藏任务标题");
  return title.trim();
}

const PHASE_ORDER = ["accepted", "passed", "delivered", "resolved", "done", "review"];

function phaseTaskResult(task, check, receipt, files, start, now) {
  const history = task.history || [];
  const reopened = history.findLast(item => item?.kind === "status" && item.from === "done" && item.to !== "done");
  const after = reopened ? timeValue(reopened.at) || Infinity : 0;
  const recent = at => at >= start && at > after && at <= now;
  const events = [], outstanding = [];
  const add = (at, kind, label, section) => {
    if (recent(at)) events.push({ at, kind, label, section });
  };
  if (receipt) add(timeValue(receipt.at), "accepted", check.scope ? t("原范围已验收") : t("已人工验收"), "trace");
  else if (check.unaccepted && !check.revised) {
    const move = history.findLast(item => item?.kind === "status");
    if (move?.to === "done" && move.from !== "done" && STATUS_ORDER.includes(move.from) && move.action !== "accept")
      add(timeValue(move.at), "done", check.sessionCompletion || t("完成未验收"), "acceptance");
    else if (!move && task.completionBasis === "user" && history[0]?.kind === "create" && history[0].by === "user")
      add(timeValue(history[0].at), "done", t("完成未验收"), "acceptance");
  }

  // A newer scope invalidates old evidence. Keep its pending checks
  // visible but do not award an earlier file or issue to the new work.
  if (!check.revised) {
    let passed = 0, delivered = 0;
    for (const file of files) if (file.kind === "deliverable" && !file.versions.length && recent(file.artifact.time))
      delivered = Math.max(delivered, file.artifact.time);
    if (check.versions.accepted) {
      const series = new Map(task.deliverySeries.map(row => [row.key, row.versions.at(-1)]));
      for (const row of deliveryActions(task, true)) {
        const at = timeValue(series.get(row.key)?.reviewedAt);
        if (row.state === "accepted" && recent(at)) passed = Math.max(passed, at);
      }
    }
    add(passed, "passed", t("版本已通过"), "trace");
    add(delivered, "delivered", t("发现交付物"), "delivery");
    add(phaseResolvedAt(task, history, now), "resolved", t("问题已解决"), "issues");
  }
  if (check.scope) outstanding.push(t("新范围待核对"));
  if (check.revised) outstanding.push(t("待重新验收"));
  if (check.verification) outstanding.push(t("待验证"));
  if (check.versions.revise) outstanding.push(t("版本退修"));
  if (check.versions.changed) outstanding.push(t("来源有变化"));
  if (check.versions.pending) outstanding.push(t("版本待验收"));
  if (check.review && !outstanding.length) outstanding.push(t("待核对的结果"));
  if (!events.length && !outstanding.length) return null;

  // Keep one entry per task with independent, dated decisions. Present
  // undated work explicitly as current, never as progress this week.
  events.sort((a, b) => PHASE_ORDER.indexOf(a.kind) - PHASE_ORDER.indexOf(b.kind));
  const { at = 0, kind = "review", section } = events[0] || {};
  if (check.manualIssues) outstanding.push(t("未解决的手动问题 {0}", [check.manualIssues]));
  const labels = events.map(event => localDateKey(event.at) + " " + event.label);
  if (outstanding.length) labels.push(t("当前待核对") + " · " + outstanding.join(" · "));
  const target = check.scope ? "scope" : check.pending ? "versions" : section || "acceptance";
  const title = phaseTitle(task);
  const lead = phaseSentence(kind, title, check);
  const sentence = [lead, ...outstanding].join(" · ");
  const line = at ? [localDateKey(at) + " " + lead, ...labels.slice(1)].join(" · ") :
    t("「{0}」{1}", [title, outstanding.join(" · ")]);
  return { ...taskChoice(task), at, kind, title, sentence, line, text: labels.join(" · "),
    section: task.reviewTools?.length && ["versions", "delivery"].includes(target) ? null : target };
}

function phaseSentence(kind, title, check) {
  if (kind === "accepted") return check.scope ?
    t("「{0}」的原范围已验收。", [title]) : t("已验收「{0}」。", [title]);
  if (kind === "passed") return t("「{0}」有交付版本通过审核。", [title]);
  if (kind === "delivered") return t("「{0}」有新的交付物记录。", [title]);
  if (kind === "resolved") return t("「{0}」有问题已解决。", [title]);
  if (kind === "done") return check.sessionCompletion ?
    t("会话显示「{0}」已完成，尚未验收。", [title]) : t("「{0}」已标为完成，尚未验收。", [title]);
  return t("「{0}」仍需核对。", [title]);
}

function phaseReport(rows, since, today) {
  if (!rows.length) return "";
  const lines = [t("项目简报 · {0} 至 {1}（当前筛选）", [since, today]),
    t("按本地日期汇总。交付物和版本通过不代表整项验收。")];
  // Keep a separate risk and each kind of evidence visible even with
  // more pending decisions than fit in the short report.
  const selected = new Set([rows[0], rows.find(row => row.decision), rows.find(row => row.risk && !row.decision),
    rows.find(row => row.reminder === "handoff"), rows.find(row => row.reminder === "followup"),
    ...PHASE_ORDER.map(kind => rows.find(row => row.kind === kind))].filter(Boolean));
  for (const row of rows) {
    if (selected.size >= 12) break;
    selected.add(row);
  }
  let group;
  for (const row of rows) if (selected.has(row)) {
    const heading = digestGroup(row);
    if (group !== heading) lines.push(heading);
    group = heading;
    lines.push("• " + row.line);
  }
  if (rows.length > selected.size) lines.push(t("另有 {0} 项未列出", [rows.length - selected.size]));
  return lines.join("\n");
}

function ProjectPhaseResults({ snapshot, onInspect, resume, onCopy, approval, onApproval }) {
  const [expanded, setExpanded] = React.useState(!!resume?.phaseResults);
  const { digest, since, today } = snapshot;
  const { rows: results, decisions, recent } = digest;
  const [requested, setPage] = React.useState(() => {
    const index = resume?.phaseResults ? results.findIndex(row => sameTaskChoice(row, resume)) : -1;
    return index < 0 ? resume?.page || 0 : Math.floor(index / 6);
  });
  const label = t("项目简报");
  const page = taskCollectionPage(results.length, null, requested, 6);
  const rows = expanded ? results.slice(page.start, page.end) : [];
  const focused = resume && (rows.find(row => sameTaskChoice(row, resume)) || rows[0]);
  if (!results.length && !resume) return null;
  const lead = results[0]?.lead && results[0];
  const next = lead && { task: lead, heading: lead.heading, reason: lead.text,
    action: { section: lead.section, label: lead.label }, early: lead.early, approval };
  // Moving the lead into its group on expansion keeps one shortcut per card.
  return h(React.Fragment, null,
    !expanded && next && projectDecision(next,
      (id, section, choice) => onInspect(lead, section, { ...choice, action: true }), onApproval, resume?.action),
    h("details", { className: "sk-retro-index sk-phase-results", open: expanded,
      onToggle: event => { if (event.target === event.currentTarget) setExpanded(event.currentTarget.open); } },
      h("summary", { "data-sk-initial-focus": resume && !focused && !next ? "" : undefined },
        label, decisions ? " · " + t("等你决定 {0} 项", [decisions]) : " · " + t("最近 7 天"),
        !expanded && recent && h("span", null, recent)),
      expanded && h(React.Fragment, null,
        h("p", { className: "sub" }, t("项目简报 · {0} 至 {1}（当前筛选）", [since, today]), " ",
          t("按本地日期汇总。交付物和版本通过不代表整项验收。")),
        taskCollectionPager(label, page, results.length, setPage, false),
        !results.length && h("p", { role: "status" }, t("当前没有匹配的任务。")),
        rows.map((row, i) => h(React.Fragment, { key: taskChoiceKey(row) },
          (!i || digestGroup(row) !== digestGroup(rows[i - 1])) &&
            h("h4", { className: "sk-digest-group", "data-first": row.lead || undefined }, digestGroup(row)),
          h("button", { type: "button", className: "sk-retro-check",
            "aria-haspopup": "dialog", "data-sk-initial-focus": row === focused ? "" : undefined,
            onClick: event => {
              event.currentTarget.focus({ preventScroll: true });
              onInspect(row, row.section, { ...taskChoice(row), phaseResults: true, page: page.page });
            } },
            h("strong", null, row.title), h("small", null, row.text), h(Icon, { name: "chevron", size: 14 })))),
        onCopy && snapshot.report && h("details", { className: "sk-phase-copy" },
          h("summary", null, t("预览并复制阶段汇报")),
          h("pre", null, snapshot.report),
          h("button", { type: "button", className: "sk-btn", onClick: onCopy }, t("复制阶段汇报"))))));
}
