// Keep the action order and evidence consistent across the daily brief
// and the weekly portfolio. Never use a signal's free-form description.
function briefTaskAction(task, facts, today) {
  const needs = [
    facts.reply && t("等你回应"),
    facts.versions.revise > 0 && t("交付物需修改"),
    facts.overdue && t("已逾期"),
    facts.blocked && t("问题与阻碍"),
    facts.review && t("待核对的结果"),
    facts.versions.pending > 0 && t("版本待验收"),
    facts.versions.changed > 0 && t("来源有变化"),
    today && t("今天到期"),
    facts.followUp && t("跟进提醒"),
  ];
  const rank = needs.findIndex(Boolean);
  return rank < 0 ? null : { task, rank, labels: needs.filter(Boolean),
    versionAction: !!(facts.versions.revise || facts.versions.pending || facts.versions.changed) };
}

function* briefScope(tasks) {
  const seen = new Set();
  for (const task of tasks) {
    if (!task?.id || task.archived || seen.has(task.id)) continue;
    seen.add(task.id);
    yield task;
  }
}

// A closed report shows only three counters. A search changes membership
// without changing task projections. Reuse per-card facts, never a filtered
// total or content. Weak keys let a replaced board be collected.
function createBriefSummary() {
  let cache = new WeakMap(), current, previous;
  return (tasks, signals, now) => {
    const [today, yesterday] = reviewCalendar(now, 2);
    if (current !== today.start || previous !== yesterday.start) {
      cache = new WeakMap();
      current = today.start;
      previous = yesterday.start;
    }
    const counts = { yesterday: 0, due: 0, actions: 0 };
    for (const task of briefScope(tasks)) {
      const signal = signals.get(task.id);
      let row = cache.get(task);
      if (!row || row.signal !== signal) {
        const facts = reviewTaskFacts(task, signal, today.day);
        const due = facts.due === today.day;
        const active = reviewEvents(task, facts.receipt).some(({ at }) => at >= previous && at < current);
        row = { signal, due, active, action: !!briefTaskAction(task, facts, due) };
        cache.set(task, row);
      }
      if (row.active) counts.yesterday++;
      if (row.due) counts.due++;
      if (row.action) counts.actions++;
    }
    return counts;
  };
}

// Live, filtered view. Scheduled all-board snapshots are a separate opt-in section.
function dailyBrief(tasks, signals, now) {
  const days = reviewWeek(now).map(day => ({ ...day, rows: [] }));
  const actions = [], projects = new Map();
  let due = 0;
  for (const task of briefScope(tasks)) {
    if (task.projectId && !projects.get(task.projectId)) projects.set(task.projectId, task.projectDisplayName || task.projectName);
    const facts = reviewTaskFacts(task, signals.get(task.id), days[0].day);
    const today = facts.due === days[0].day;
    if (today) due++;
    const action = briefTaskAction(task, facts, today);
    if (action) actions.push(action);
    for (const [day, { kinds, move, ...row }] of reviewActivity(task, facts.receipt, days, now)) {
      row.labels = [
        kinds.has("created") && t("新建任务"),
        kinds.has("chat") ? t("会话进展") : kinds.has("source") && t("来源会话有动态"),
        move && t("移至{0}", [STATUS_META[move.status].label]),
        kinds.has("registered") && t("已登记版本"),
        kinds.has("passed") && t("版本已通过"),
        kinds.has("revise") && t("版本退修"),
        kinds.has("accepted") && t("整项已验收"),
      ].filter(Boolean);
      if (!row.labels.length) row.labels.push(kinds.has("edited") ? t("用户编辑") : t("有活动"));
      day.rows.push(row);
    }
  }
  // Number twins in the full visible scope once. Changing dates, ranking,
  // or which project has attention must not swap their local keys.
  const labels = briefProjectLabels(Array.from(projects, ([id, name]) => ({ id, name })));
  const projectLabels = new Map(Array.from(projects.keys(), (id, i) => [id, labels[i]]));
  actions.sort((a, b) => a.rank - b.rank || compareTasks(a.task, b.task) || a.task.id.localeCompare(b.task.id));
  for (const day of days) {
    day.rows.sort((a, b) => b.at - a.at || compareTasks(a.task, b.task));
    // Keep today's priorities ahead of ordinary activity without adding
    // a second active task or projecting today's problems into past days.
    const active = new Map(day.rows.map(row => [row.task.id, row]));
    const records = [];
    if (day === days[0]) for (const action of actions) {
      const activity = active.get(action.task.id);
      records.push(activity ? { ...activity, ...action, labels: [...action.labels, ...activity.labels] } : action);
      active.delete(action.task.id);
    }
    // Keep the full activity ledger for metrics. Present today's activity
    // on the corresponding action, once, in both the UI and the copy.
    day.priorities = records;
    day.otherActivity = records.length ? [...active.values()] : day.rows;
    day.projects = briefProjects(records.concat(day.otherActivity));
    day.labels = day.projects.map(group => projectLabels.get(group.id) || t("未归属项目"));
  }
  return { days, actions, due, projectLabels };
}

function briefProjectLabels(groups, { forNavigation = false } = {}) {
  const seen = new Map();
  // Saved digests deliberately have no IDs. Their numbers only apply to
  // that snapshot. Live projections can use stable IDs without showing them.
  const ids = groups.map((group, i) => group.id ?? i);
  const originals = [];
  const names = groups.map((group, i) => {
    const label = group.unassigned || group.id === null ? t("未归属项目") : group.name || group.rows?.[0]?.task.projectName || "";
    const clean = label.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ");
    const name = clean.trim() || t("项目组 {0}", [i + 1]);
    // Compare trimmed names even in navigation. Only a unique, safe name
    // can double as the full tooltip without numbering or sanitizing.
    if (forNavigation && clean === label && label.trim()) originals[i] = label;
    if (!seen.has(name)) seen.set(name, new Map());
    seen.get(name).set(ids[i], 0);
    return name;
  });
  const reserved = new Set(names);
  for (const [name, matches] of seen) {
    if (matches.size < 2) continue;
    let number = 0;
    for (const id of [...matches.keys()].sort()) {
      let label;
      do { label = name + " · #" + (++number); } while (reserved.has(label));
      reserved.add(label);
      matches.set(id, label);
    }
  }
  return names.map((name, i) => seen.get(name).get(ids[i]) || originals[i] || name);
}

function briefTaskScope(brief, task) {
  const name = brief.projectLabels.get(task.projectId);
  return taskScopeLabel(name && name !== task.projectName ? { ...task, projectName: name } : task);
}

function briefProjectStats(group, current) {
  return [t("活动 {0} 项", [group.active]), group.accepted && t("验收 {0} 项", [group.accepted]),
    group.passed && t("版本通过 {0} 个", [group.passed]), group.revise && t("退修 {0} 个", [group.revise]),
    current && group.attention && t("待处理 {0} 项", [group.attention])].filter(Boolean).join(" · ");
}

function briefProjectLines(day, current, reasons) {
  if (!day.projects?.length) return [];
  const lines = ["", t("按项目汇总")];
  const names = day.labels || briefProjectLabels(day.projects);
  day.projects.slice(0, 10).forEach((group, i) => {
    const reason = group.attention && (reasons ? reasons[group.reason] : group.rows[0].labels[0]);
    lines.push("• " + [names[i], briefProjectStats(group, current), reason].filter(Boolean).join(" · "));
  });
  const more = day.moreProjects || day.projects.length - 10;
  if (more > 0) lines.push(t("另有 {0} 组未列出", [more]));
  if (day.projectNames === false) lines.push(t("项目组编号仅在本份简报内有效。"));
  return lines;
}

function BriefProjectRow({ group, name, current, onOpen }) {
  const [expanded, setExpanded] = React.useState(false);
  const next = group.rows[0];
  return h("details", { className: "sk-brief-project", onToggle: e => setExpanded(e.currentTarget.open) },
    h("summary", null,
      h(Icon, { name: "chevron", size: 12 }), h("strong", null, name),
      h("span", null, briefProjectStats(group, current)),
      next.rank != null && h("small", null, next.labels[0])),
    expanded && h("div", { className: "sk-brief-project-tasks" }, group.rows.map(({ task, labels }) =>
      h("button", { className: "sk-brief-row", type: "button", key: task.id,
        onClick: () => onOpen(task.id), "aria-haspopup": "dialog" },
      h("span", null, task.title), h("small", null, labels.join(" · "))))));
}

function BriefProjects({ day, current, onOpen }) {
  const [all, setAll] = React.useState(false);
  if (!day.projects.length) return null;
  const names = day.labels;
  return h("section", { className: "sk-brief-projects" },
    h("h4", null, t("按项目汇总"), " · ", day.projects.length),
    (all ? day.projects : day.projects.slice(0, 5)).map((group, i) =>
      h(BriefProjectRow, { key: group.id || "unassigned", group, name: names[i], current, onOpen })),
    day.projects.length > 5 && h("button", { type: "button", className: "sk-text sk-link-text",
      "aria-expanded": all, onClick: () => setAll(value => !value) },
    all ? t("收起项目分组") : t("再看 {0} 组", [day.projects.length - 5])));
}

function briefMetrics(day) {
  return [[t("有活动的任务"), day.rows.length], [t("整项已验收"), day.accepted],
    [t("版本已通过"), day.passed], [t("版本退修"), day.revise]];
}

function dailyBriefText(brief, day) {
  const clean = value => String(value || "").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
  const lines = [t("每日简报") + " · " + day.day, briefMetrics(day).map(([name, n]) => name + " " + n).join(" · ")];
  lines.push(...briefProjectLines(day, day === brief.days[0]));
  const list = (title, items) => {
    if (!items.length) return;
    lines.push("", title);
    for (const { task, labels } of items.slice(0, 12)) {
      lines.push("- " + [clean(task.title), clean(briefTaskScope(brief, task)), ...labels].filter(Boolean).join(" · "));
    }
    if (items.length > 12) lines.push(t("另有 {0} 项未列出", [items.length - 12]));
  };
  list(t("今天先处理"), day.priorities);
  list(day.priorities.length ? t("其他动态") : t("当天动态"), day.otherActivity);
  return lines.join("\n");
}

function DailyBrief({ hasHiddenVersions, scheduleDraft, scheduleCache, panelActive, tasks, signals, now, onOpen, pushToast, onMemory, onVersions, onPortfolio }) {
  const [selected, setSelected] = React.useState("");
  const [expanded, setExpanded] = React.useState(false);
  const [unread, setUnread] = React.useState(scheduleCache?.current?.summary.unread || 0);
  const summarize = React.useMemo(createBriefSummary, []);
  const report = React.useMemo(() => {
    const at = Math.max(now, Date.now());
    if (!expanded) return summarize(tasks, signals, at);
    const brief = dailyBrief(tasks, signals, at);
    return { brief, yesterday: brief.days[1].rows.length, due: brief.due, actions: brief.actions.length };
  }, [tasks, signals, now, activeLanguage(), expanded, summarize]);
  const { brief } = report;
  const today = brief?.days[0];
  const day = brief?.days.find(item => item.day === selected) || today;
  const current = day === today;
  const follow = React.useMemo(() => expanded ? portfolioFollowUps(tasks) : [], [tasks, expanded]);
  const intro = tasks.length ? t("昨日 {0} 项有活动 · 今日到期 {1} · 待处理 {2}",
    [report.yesterday, report.due, report.actions]) : t("当前范围还没有任务");
  const text = expanded ? dailyBriefText(brief, day) : "";
  function list(title, items) {
    if (!items.length) return null;
    return h("section", { className: "sk-brief-section" },
      h("h4", null, title, " · ", items.length),
      items.slice(0, 5).map(({ task, labels }) => h("button", {
        type: "button", className: "sk-brief-row", key: task.id, onClick: () => onOpen(task.id), "aria-haspopup": "dialog",
      }, h("span", null, task.title), h("small", null, [briefTaskScope(brief, task), ...labels].filter(Boolean).join(" · ")))),
      items.length > 5 && h("span", { className: "sub" }, t("另有 {0} 项未列出", [items.length - 5])));
  }
  return h("details", { className: "sk-brief", onToggle: e => {
    if (e.target === e.currentTarget) setExpanded(e.currentTarget.open);
  } },
    h("summary", null, h(Icon, { name: "chevron", size: 13 }),
      h("strong", null, t("每日简报")), h("span", null, intro,
        unread > 0 && h("b", { className: "sk-brief-unread" }, t("{0} 份定时简报未读", [unread])))),
    h("div", { className: "sk-brief-body" },
      h(BriefSchedule, { scheduleDraft, scheduleCache, panelActive, expanded, pushToast, onUnread: setUnread }),
      expanded && h(React.Fragment, null,
        h("div", { className: "sk-brief-bar" },
          h("select", { className: "sk-select", value: day.day, "aria-label": t("简报日期"),
            onChange: event => setSelected(event.target.value === today.day ? "" : event.target.value) },
            brief.days.map((item, i) => h("option", { value: item.day, key: item.day },
              (i === 0 ? t("今天") + " · " : i === 1 ? t("昨天") + " · " : "") + item.day))),
          current && onPortfolio && h("button", { className: "sk-text sk-link-text sk-portfolio-open",
            type: "button", "aria-haspopup": "dialog", onClick: onPortfolio }, t("跨项目复盘")),
          current && onVersions && (hasHiddenVersions || brief.actions.some(row => row.versionAction)) &&
            h("button", { className: "sk-text sk-link-text", type: "button", "aria-haspopup": "dialog", onClick: onVersions }, t("查看待处理版本")),
          onMemory && h("button", { className: "sk-text sk-link-text", type: "button", onClick: onMemory,
            "aria-haspopup": "dialog" }, t("项目记忆"))),
        h("dl", { className: "sk-brief-stats" }, briefMetrics(day).map(([name, n]) =>
          h("div", { key: name }, h("dt", null, name), h("dd", null, n)))),
        current && follow.length > 0 && h(PortfolioTracker, { follow, onOpen }),
        h(BriefProjects, { day, current, onOpen, key: "groups-" + day.day }),
        h("div", { className: "sk-brief-lists" }, list(t("今天先处理"), day.priorities),
          list(day.priorities.length ? t("其他动态") : t("当天动态"), day.otherActivity)),
        !day.rows.length && h("p", { className: "sub" }, t("当前范围没有这一天的活动记录。")),
        h("p", { className: "sub" }, t("按当前筛选和保留的记录自动汇总近七天。整项验收只计仍有效的记录。")),
        (day.rows.length > 0 || (current && brief.actions.length > 0)) && h("details", { className: "sk-brief-copy", key: day.day },
          h("summary", null, t("预览并复制简报")),
          h("pre", null, text),
          h("button", { type: "button", className: "sk-btn", onClick: () => copyWithToast(text, t("每日简报"), pushToast) }, t("复制简报"))))));
}
