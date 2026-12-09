async function copyWithToast(value, label, pushToast) {
  const ok = await copyToClipboard(value);
  pushToast(ok ? t("{0}已复制", [label]) : t("浏览器拦截了剪贴板，请手动复制"), ok ? "info" : "error");
}

function taskHierarchy(tasks) {
  const present = new Set(tasks.map((task) => task.id));
  const children = new Map();
  const roots = [];
  for (const task of tasks) {
    const parentId = task.relations?.find((link) => link.type === "parent")?.taskId;
    if (present.has(parentId)) {
      if (!children.has(parentId)) children.set(parentId, []);
      children.get(parentId).push(task);
    } else {
      roots.push(task);
    }
  }
  const groups = new Map();
  const seen = new Set();
  for (const root of [...roots, ...tasks]) {
    if (seen.has(root.id)) continue;
    const workspaceId = root.workspaceId || "";
    if (!groups.has(workspaceId)) groups.set(workspaceId, { title: root.workspaceTitle || t("未分组"), rows: [] });
    const stack = [[root, 0]];
    while (stack.length) {
      const [task, depth] = stack.pop();
      if (seen.has(task.id)) continue;
      seen.add(task.id);
      groups.get(workspaceId).rows.push({ task, depth });
      for (const child of (children.get(task.id) || []).slice().reverse()) stack.push([child, depth + 1]);
    }
  }
  return groups;
}

function isReviewCard(task) {
  return !task.archived && task.status !== "done" && ["review", "acceptance"].includes(task.attention);
}

function taskCollectionRows(tasks, mode, preset, signals, now) {
  if (mode === "attention") {
    const rows = tasks.filter((task) => signals.has(task.id))
      .sort((a, b) => signals.get(a.id).rank - signals.get(b.id).rank || compareTasks(a, b));
    return { rows };
  }
  let matches = tasks;
  if (preset === "review") matches = tasks.filter(isReviewCard);
  if (preset === "open") matches = tasks.filter((task) => !task.archived && task.status !== "done");
  if (preset === "casual") matches = tasks.filter((task) => task.casualConversation);
  if (mode === "schedule") {
    const schedule = taskSchedule(matches, now);
    return { rows: Object.values(schedule).flat(), schedule };
  }
  const sorted = matches.slice().sort(compareTasks);
  if (mode === "hierarchy") {
    const hierarchy = taskHierarchy(sorted);
    return { rows: [...hierarchy.values()].flatMap((group) => group.rows.map(({ task }) => task)), hierarchy };
  }
  return { rows: sorted };
}

function TaskCollection({ mode, listGroup = "flat", onListGroup, tasks, projects = [], signals, unlinkedPending = [], onOpen, onAccept, onContinue, onPreviewArtifact, onSetDueDate, taskActions, openSession, reload, pushToast, emptyText, onClear, clearLabel, preset = "", onPreset, onOrganizeReview,
  collection = taskCollectionRows(tasks, mode === "list" ? listGroup : mode, preset, signals, Date.now()) }) {
  const [checked, setChecked] = React.useState([]);
  const [busy, setBusy] = React.useState(false);
  const [confirmBatchDelete, setConfirmBatchDelete] = React.useState(false);
  const lastSelectedId = React.useRef("");
  const effectiveMode = mode === "list" && listGroup !== "flat" ? listGroup : mode;
  const isListMode = mode === "list";
  const sorted = collection.rows;
  const casualCount = isListMode ? tasks.filter((task) => task.casualConversation).length : 0;
  const reviewCount = isListMode || mode === "attention" ? tasks.filter(isReviewCard).length : 0;
  const togglePreset = (name, enabled) => {
    onPreset(enabled ? name : "");
    setChecked([]);
    setConfirmBatchDelete(false);
  };
  const casualFilter = casualCount || preset === "casual" ? h("label", { className: "sk-inline-actions" },
    h("input", { type: "checkbox", checked: preset === "casual", disabled: busy,
      onChange: (event) => togglePreset("casual", event.target.checked) }), t("仅显示闲聊任务（{0}）", [casualCount])) : null;
  const reviewFilter = reviewCount || preset === "review" ? h("label", { className: "sk-inline-actions" },
    h("input", { type: "checkbox", checked: preset === "review", disabled: busy,
      onChange: (event) => togglePreset("review", event.target.checked) }), t("仅显示待确认（{0}）", [reviewCount])) : null;
  const openFilter = preset === "open" ? h("label", { className: "sk-inline-actions" },
    h("input", { type: "checkbox", checked: true, onChange: () => togglePreset("open", false) }), t("仅显示未完成")) : null;
  const checkedIds = new Set(checked);
  const selected = sorted.filter((task) => checkedIds.has(task.id));
  const active = selected.map((task) => task.id);
  const hasIncompleteSelection = selected.some((task) => unfinishedSubtasks(task) > 0);
  const canBatchAccept = selected.length > 0 && selected.every((task) => !task.archived) && !hasIncompleteSelection && selected.some((task) => !isAccepted(task));
  const activeProjects = projects.filter((item) => !item.archived);
  const toggleRowCheck = (task, isChecked, shiftKey) => {
    setConfirmBatchDelete(false);
    if (shiftKey && lastSelectedId.current && lastSelectedId.current !== task.id) {
      const from = sorted.findIndex((item) => item.id === lastSelectedId.current);
      const to = sorted.findIndex((item) => item.id === task.id);
      if (from >= 0 && to >= 0) {
        const [start, end] = from < to ? [from, to] : [to, from];
        const slice = sorted.slice(start, end + 1).map((item) => item.id);
        const next = isChecked
          ? [...new Set([...active, ...slice])].slice(0, 200)
          : active.filter((id) => !slice.includes(id));
        setChecked(next);
        lastSelectedId.current = task.id;
        return;
      }
    }
    lastSelectedId.current = task.id;
    setChecked(isChecked ? [...active, task.id] : active.filter((id) => id !== task.id));
  };
  const batch = async (patch) => {
    if (!active.length || busy) return;
    setBusy(true);
    try {
      const result = await command("task.batch", { ids: active, ...patch,
        ...(patch.accept ? { revisions: Object.fromEntries(selected.map((task) => [task.id, task.updatedAt])) } : {}) });
      pushToast(patch.delete ? t("已将 {0} 项任务移入回收站", [result.data.count]) : t("已更新 {0} 项任务", [result.data.count]), "info");
      setChecked([]);
      setConfirmBatchDelete(false);
      await reload(true);
    } catch (cause) {
      pushToast(cause.message, "error");
      if (cause.status === 409) await reload(true);
    } finally {
      setBusy(false);
    }
  };

  const todayKey = localDateKey(Date.now());
  const tomorrowKey = localDateKey(Date.now() + 86_400_000);

  const listHeaderBar = isListMode ? h("div", { className: "sk-list-controls" },
    onListGroup ? h("div", { className: "sk-batch-group" },
      h("span", { className: "sk-batch-label" }, t("分组")),
      h(OptionPills, {
        label: t("列表分组"),
        value: listGroup,
        segmented: true,
        onChange: (next) => { setChecked([]); setConfirmBatchDelete(false); onListGroup(next); },
        options: Object.entries(LIST_GROUP_LABELS).map(([value, label]) => ({ value, label })),
      })) : null,
    h("div", { className: "sk-batchbar", style: { margin: 0 } },
      reviewFilter,
      openFilter,
      casualFilter,
      effectiveMode === "list" && sorted.length > 0 ? h("button", { className: "sk-btn", type: "button", disabled: busy || active.length >= Math.min(sorted.length, 200),
        onClick: () => { setConfirmBatchDelete(false); setChecked(sorted.slice(0, 200).map((task) => task.id)); } },
        sorted.length > 200 ? t("选择前 200 项") : t("全选")) : null)) : null;

  const batchActionBar = isListMode && effectiveMode === "list" && active.length > 0 ? h("div", { className: "sk-batchbar is-active", role: "region", "aria-label": t("批量操作") },
    h("button", { className: "sk-text", type: "button", disabled: busy, onClick: () => { setChecked([]); setConfirmBatchDelete(false); } }, t("取消选择 {0} 项", [active.length])),
    canBatchAccept ? h("button", { className: "sk-btn primary", type: "button", disabled: busy, onClick: () => batch({ accept: true }) }, t("批量验收")) : null,
    hasIncompleteSelection ? h("span", { className: "sk-note-tiny" }, t("所选任务还有未完成的子任务")) : null,
    h("div", { className: "sk-batch-group" },
      h("span", { className: "sk-batch-label" }, t("状态")),
      h(OptionPills, {
        label: t("批量状态"),
        value: "",
        compact: true,
        disabled: busy,
        onChange: (nextStatus) => { if (nextStatus) void batch({ status: nextStatus }); },
        options: STATUS_ORDER.map((value) => ({ value, label: STATUS_META[value].label, dot: "is-" + value })),
      })),
    h("div", { className: "sk-batch-group" },
      h("span", { className: "sk-batch-label" }, t("优先级")),
      h(OptionPills, {
        label: t("批量优先级"),
        value: "",
        compact: true,
        disabled: busy,
        onChange: (nextPrio) => { if (nextPrio) void batch({ priority: nextPrio }); },
        options: PRIORITY_ORDER.map((value) => ({ value, label: value })),
      })),
    activeProjects.length > 0 ? h("div", { className: "sk-batch-group" },
      h("span", { className: "sk-batch-label" }, t("项目")),
      activeProjects.length <= 4
        ? h(OptionPills, {
            label: t("批量归属项目"),
            value: "",
            compact: true,
            disabled: busy,
            onChange: (nextProj) => { if (nextProj) void batch({ projectId: nextProj === "__none" ? null : nextProj }); },
            options: [
              ...activeProjects.map((item) => ({ value: item.id, label: item.name })),
              { value: "__none", label: t("移出项目") },
            ],
          })
        : h("select", {
            className: "sk-select", "aria-label": t("批量归属项目"), value: "", disabled: busy,
            onChange: (event) => { if (event.target.value) void batch({ projectId: event.target.value === "__none" ? null : event.target.value }); },
          },
            h("option", { value: "" }, t("归属项目…")),
            h("option", { value: "__none" }, t("移出项目")),
            activeProjects.map((item) => h("option", { key: item.id, value: item.id }, item.name)))) : null,
    selected.some((task) => !task.archived) ? h("button", { className: "sk-btn", type: "button", disabled: busy, onClick: () => batch({ archived: true }) }, t("归档")) : null,
    selected.some((task) => task.archived) ? h("button", { className: "sk-btn", type: "button", disabled: busy, onClick: () => batch({ archived: false }) }, t("恢复")) : null,
    h("button", {
      className: cx("sk-btn", confirmBatchDelete ? "danger" : "danger-ghost"),
      type: "button",
      disabled: busy,
      onClick: () => {
        if (!confirmBatchDelete) { setConfirmBatchDelete(true); return; }
        void batch({ delete: true });
      },
    }, confirmBatchDelete ? t("确认删除 {0} 项", [active.length]) : t("删除"))) : null;

  const row = (task, depth = 0, { allowQuickDate = false } = {}) => {
    const signal = signals.get(task.id);
    const pending = mode === "attention" ? task.pendingSessions || [] : [];
    const summary = pending.length ? null : signal
      ? [signal.label, signal.text].filter(Boolean).join(" · ")
      : task.nextSteps?.[0] || goalInfoOf(task)?.text;
    const primaryArtifact = primaryArtifactOf(artifactsOf(task));
    const mainSession = task.primarySessionId || sessionContextOf(task).sessionId;
    const sourceSession = signal?.sessionId || primaryArtifact?.sessionId || mainSession;
    const ready = mode === "attention" && awaitsAcceptance(task, signal, primaryArtifact);
    const remainingSubtasks = unfinishedSubtasks(task);
    const showAttentionInline = mode === "attention" && pending.length === 0 && (sourceSession || onContinue || ready || (primaryArtifact?.path && onPreviewArtifact));
    return h("li", { key: task.id, className: cx("sk-task-row", (pending.length > 0 || showAttentionInline) && "has-session-actions"),
      style: { "--sk-depth": Math.min(depth, 5) }, ...taskActions.handlers(task) },
      effectiveMode === "list" ? h("input", {
        type: "checkbox", "aria-label": t("选择 {0}", [task.title]), checked: checkedIds.has(task.id),
        disabled: busy || (active.length >= 200 && !checkedIds.has(task.id)),
        onChange: (event) => toggleRowCheck(task, event.target.checked, Boolean(event.nativeEvent?.shiftKey || event.shiftKey)),
      }) : null,
      h("button", { className: "sk-task-row-main", type: "button", "aria-haspopup": "dialog", onClick: () => onOpen(task.id) },
        h("span", { className: "sk-task-row-title" }, h("span", { className: cx("sk-dot", "is-" + statusOf(task)) }), task.title),
        summary ? h("span", { className: "sk-task-row-summary" }, summary) : null,
        h("span", { className: "sk-task-row-meta" },
          taskRunningLabel(task) ? h("span", { className: cx("sk-run-label", task.sessionContext?.estimated && "is-estimated") }, taskRunningLabel(task)) : null,
          [effectiveMode === "hierarchy" ? task.projectName : taskScopeLabel(task), task.archived ? t("已归档") : STATUS_META[statusOf(task)].label,
            taskProgressLabel(task), task.priority, signal?.kind === "due" ? "" : dueLabel(task),
            artifactsOf(task).length ? t("{0} 项产出", [artifactsOf(task).length]) : ""].filter(Boolean).join(" · "))),
      allowQuickDate && onSetDueDate && !task.dueDate && statusOf(task) !== "done" ? h("span", { className: "sk-row-due-quick" },
        h("button", { type: "button", className: "sk-text", onClick: () => onSetDueDate(task.id, todayKey) }, t("设今天")),
        h("button", { type: "button", className: "sk-text", onClick: () => onSetDueDate(task.id, tomorrowKey) }, t("设明天"))) : null,
      taskActions.button(task),
      showAttentionInline ? h("div", { className: "sk-attention-actions", style: { gridColumn: "1 / -1", paddingLeft: "6px" } },
        sourceSession && openSession ? h("button", { type: "button", className: "sk-btn ghost", onClick: () => openSession(sourceSession) }, t("打开来源")) : null,
        primaryArtifact?.path && onPreviewArtifact ? h("button", { type: "button", className: "sk-btn ghost", onClick: () => onPreviewArtifact(task, primaryArtifact) }, t("查看交付物")) : null,
        onContinue && statusOf(task) !== "done" ? h("button", { type: "button", className: "sk-btn ghost", onClick: () => onContinue(task, ready ? "verify" : statusOf(task) === "blocked" ? "unblock" : "continue") }, t("继续")) : null,
        ready && onAccept ? h("button", { type: "button", className: "sk-btn primary", disabled: remainingSubtasks > 0, onClick: () => onAccept(task) }, t("确认验收")) : null,
        ready && remainingSubtasks > 0 ? h("span", { className: "sk-note-tiny" }, t("还需完成 {0} 个子任务", [remainingSubtasks])) : null) : null,
      renderPendingInteractions(pending, { openSession, pushToast }));
  };

  if (effectiveMode === "schedule") {
    const groups = collection.schedule;
    const labels = { overdue: t("已逾期"), today: t("今天"), week: t("未来 7 天"), later: t("更晚"), undated: t("未设到期日") };
    const sections = Object.entries(groups).filter(([, list]) => list.length);
    const onlyUndated = sections.length === 1 && sections[0][0] === "undated";
    if (!sections.length) return h("div", { className: "sk-collection" }, listHeaderBar,
      h("div", { className: "sk-empty-v3" }, tasks.length ? t("当前范围没有未完成的任务") : emptyText,
        !tasks.length && onClear ? h("button", { className: "sk-text", type: "button", onClick: onClear }, clearLabel) : null));
    return h("div", { className: "sk-collection", "aria-label": t("任务日程") }, listHeaderBar, sections.map(([group, list]) => {
      const rows = h("ul", { className: "sk-task-list" }, list.map((task) => row(task, 0, { allowQuickDate: group === "undated" })));
      return group === "undated"
        ? h("details", { key: group, className: "sk-workspace-group", open: onlyUndated && mode === "list" ? true : undefined }, h("summary", null, labels[group], h("span", null, list.length)), rows)
        : h("section", { key: group, className: "sk-schedule-group" }, h("h2", null, labels[group], h("span", null, list.length)), rows);
    }));
  }

  const attentionUnlinked = mode === "attention" ? unlinkedPending : [];
  if (!sorted.length && !attentionUnlinked.length) return h("div", { className: "sk-collection" }, listHeaderBar, h("div", { className: "sk-empty-v3" },
    !isListMode ? reviewFilter : null,
    !isListMode ? openFilter : null,
    !isListMode ? casualFilter : null,
    preset === "casual" ? t("当前范围没有闲聊任务") :
    preset === "review" ? t("当前范围没有待确认任务") :
    mode === "attention" && tasks.length ? t("当前没有待处理事项") : emptyText,
    onClear && !preset && (mode !== "attention" || !tasks.length) ? h("button", { className: "sk-text", type: "button", onClick: onClear }, clearLabel) : null));
  if (effectiveMode === "hierarchy") {
    return h("div", { className: "sk-collection" }, listHeaderBar, [...collection.hierarchy].map(([workspaceId, { title, rows }]) =>
      h("details", { key: workspaceId, className: "sk-workspace-group", open: true },
        h("summary", null, title, h("span", null, rows.length)),
        h("ul", { className: "sk-task-list" }, rows.map(({ task, depth }) => row(task, depth))))));
  }
  return h("div", { className: "sk-collection" },
    attentionUnlinked.length > 0 ? h("div", { className: "sk-attention-unlinked" },
      h("div", { className: "sk-attention-unlinked-head" }, t("活跃会话待处理（{0}）", [attentionUnlinked.length])),
      renderPendingInteractions(attentionUnlinked, { openSession, pushToast })) : null,
    mode === "attention" && reviewCount >= 2 && onOrganizeReview ? h("div", { className: "sk-batchbar" },
      h("span", null, t("{0} 项待确认进度或待验收", [reviewCount])),
      h("button", { className: "sk-btn", type: "button", onClick: onOrganizeReview }, t("批量整理"))) : null,
    listHeaderBar,
    batchActionBar,
    h("ul", { className: "sk-task-list" }, sorted.map((task) => row(task))));
}

const TOOL_NAMES = { dsh: "DSH", codex: "Codex", opencode: "OpenCode", claude: "Claude Code", workbuddy: "WorkBuddy", antigravity: "Antigravity" };
function taskTools(task) {
  const ids = new Set([...(task.externalRefs || []), ...(task.localFiles || [])].map((ref) => ref.tool));
  if (!ids.size || task.hasDshSource === true || task.sessions?.length || task.primarySessionId) return ["dsh", ...ids];
  return [...ids];
}

function availableTaskTools(tasks, project, workspace) {
  const tools = new Set(["dsh"]);
  for (const task of tasks) {
    if (project && (task.projectId || "__none") !== project) continue;
    if (workspace && task.workspaceId !== workspace) continue;
    for (const tool of taskTools(task)) tools.add(tool);
  }
  return Object.keys(TOOL_NAMES).filter((tool) => tools.has(tool));
}

function sourceDirectoryKey(directory) {
  if (!directory) return "";
  if (/^(?:[a-z]:[\\/]|\\\\)/i.test(directory)) {
    const value = directory.replace(/\\/g, "/");
    return /^[a-z]:\/+$/i.test(value) ? value.slice(0, 3) : value.replace(/\/+$/, "");
  }
  return directory.replace(/\/+$/, "") || "/";
}

function matchingSourceWorkspaces(directory, workspaces) {
  const key = sourceDirectoryKey(directory);
  return workspaces.filter((w) => w.included !== false && w.path && sourceDirectoryKey(w.path) === key);
}

function suggestedSourceScope(directory, tool, connections, projects, workspaces) {
  const matches = matchingSourceWorkspaces(directory, workspaces);
  const scopes = new Set(projects.filter((p) => !p.archived).map((p) => "project:" + p.id));
  for (const workspace of matches) scopes.add("ws:" + workspace.id);
  const key = sourceDirectoryKey(directory);
  const known = connections.filter((c) => sourceDirectoryKey(c.directory) === key && scopes.has(c.scope));
  const selected = Array.isArray(tool) ? tool : [tool];
  const previous = new Set(known.filter((c) => selected.includes(c.tool)).map((c) => c.scope));
  if (previous.size === 1) return [...previous][0];
  if (previous.size > 1 || matches.length > 1) return "";
  if (matches.length) return "ws:" + matches[0].id;
  const alternatives = new Set(known.map((c) => c.scope));
  if (alternatives.size > 1) return "";
  return alternatives.size ? [...alternatives][0] : "new";
}

function useProjectDiscovery() {
  const [auto, setAuto] = React.useState(() => {
    try { return localStorage.getItem("sk:project-discovery") !== "off"; } catch { return false; }
  });
  return [auto, (enabled) => {
    try { localStorage.setItem("sk:project-discovery", enabled ? "on" : "off"); } catch { /* optional */ }
    setAuto(enabled);
  }];
}

function projectSnapshot(tasks, signals) {
  const counts = { running: 0, open: 0, done: 0, llm: 0, rules: 0, analyzedAt: 0 };
  const attention = [];
  for (const task of tasks) {
    if (task.archived) continue;
    if (statusOf(task) === "done") counts.done++;
    else counts.open++;
    if (taskRunningLabel(task)) counts.running++;
    const ai = aiInfoOf(task);
    if (ai?.analyzedAt) {
      counts[ai.engine]++;
      counts.analyzedAt = Math.max(counts.analyzedAt, ai.analyzedAt);
    }
    const signal = signals.get(task.id);
    if (signal) attention.push({ task, signal });
  }
  attention.sort((a, b) => a.signal.rank - b.signal.rank || compareTasks(a.task, b.task));
  return { ...counts, attention };
}
