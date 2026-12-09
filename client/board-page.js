/** 追踪增量刷新中的任务卡变化（新增 / 跨列 / 进展更新），首屏存量卡不闪烁，仅在后续刷新时突出变化。 */
function useTaskChangeHighlights(tasks, ready) {
  const prevRef = React.useRef(null);
  const timersRef = React.useRef(new Map());
  const [highlights, setHighlights] = React.useState({});

  React.useEffect(() => () => {
    for (const timer of timersRef.current.values()) clearTimeout(timer);
    timersRef.current.clear();
  }, []);

  React.useEffect(() => {
    if (!ready) return;
    const nextMap = new Map();
    for (const task of tasks) {
      if (!task || !task.id) continue;
      nextMap.set(task.id, {
        status: statusOf(task),
        progress: progressOf(task),
        accepted: Boolean(isAccepted(task)),
        pendingCount: (task.pendingSessions || []).length,
        updatedAt: task.updatedAt || "",
      });
    }
    const prevMap = prevRef.current;
    prevRef.current = nextMap;
    if (prevMap === null) return;

    const diff = {};
    for (const [id, cur] of nextMap) {
      const prev = prevMap.get(id);
      if (!prev) {
        diff[id] = "added";
      } else if (prev.status !== cur.status) {
        diff[id] = "moved";
      } else if (
        prev.progress !== cur.progress ||
        prev.accepted !== cur.accepted ||
        prev.pendingCount !== cur.pendingCount ||
        (prev.updatedAt && cur.updatedAt && prev.updatedAt !== cur.updatedAt)
      ) {
        diff[id] = "updated";
      }
    }
    const changedIds = Object.keys(diff);
    if (!changedIds.length) return;

    setHighlights((current) => ({ ...current, ...diff }));
    for (const id of changedIds) {
      const oldTimer = timersRef.current.get(id);
      if (oldTimer) clearTimeout(oldTimer);
      const timer = setTimeout(() => {
        timersRef.current.delete(id);
        setHighlights((current) => {
          if (!Object.hasOwn(current, id)) return current;
          const next = { ...current };
          delete next[id];
          return next;
        });
      }, 1800);
      timersRef.current.set(id, timer);
    }
  }, [tasks, ready]);

  return highlights;
}

function BoardPage(props) {
  const ctxProps = props || {};
  const surface = ctxProps.surface === "side" ? "side" : "page";
  const host = ctxProps.host || {};
  const prefs = useUiPrefs();
  const rootRef = React.useRef(null);
  const observerRef = React.useRef(null);
  const [rootWidth, setRootWidth] = React.useState(0);
  const [columnChoice, setColumnChoice] = React.useState(() => null);

  // Measure the pane itself, including sidebar drags that do not resize the window.
  React.useEffect(() => {
    if (typeof ResizeObserver === "function") return undefined;
    const measure = () => {
      const node = rootRef.current;
      if (!node) return;
      const width = node.clientWidth || 0;
      setRootWidth((current) => (current === width ? current : width));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("resize", measure);
    };
  }, []);

  const attachRoot = React.useCallback((node) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    rootRef.current = node;
    if (!node) return;
    const measure = () => setRootWidth(node.clientWidth || 0);
    measure();
    if (typeof ResizeObserver === "function") {
      observerRef.current = new ResizeObserver(measure);
      observerRef.current.observe(node);
    }
  }, []);

  const tier = surface === "side" ? (rootWidth >= 980 ? "wide" : rootWidth >= 620 ? "medium" : "narrow")
    : rootWidth > 0 && rootWidth < 700 ? "narrow" : "wide";
  const isNarrow = tier === "narrow";
  const compactHeader = isNarrow || (rootWidth > 0 && rootWidth < 850);
  const tightHeader = !compactHeader && rootWidth > 0 && rootWidth < 1180;
  const pageClass = cx("sk-page", surface === "side" && "is-side", "sk-tier-" + tier, compactHeader && "sk-compact-header", tightHeader && "sk-tight-header");

  const [toasts, pushToast] = useToasts();
  const { data, error, loading, reload, setData } = useBoardData();
  const sessionId = surface === "side" ? ctxProps.sessionId : null;
  const [currentOnly, setCurrentOnly] = React.useState(true);
  const [listPreset, setListPreset] = React.useState("");
  const [scanTaskIds, setScanTaskIds] = React.useState(null);
  const [scanDetailsAt, setScanDetailsAt] = React.useState(null);
  const [mode, setMode] = React.useState(() => {
    try {
      const saved = localStorage.getItem(`dsh-super-kanban:view:${surface}`);
      if (saved !== "maintenance" && Object.hasOwn(VIEW_MODES, saved)) return saved;
    } catch { /* optional preference */ }
    return "board";
  });
  const previousView = React.useRef(mode);
  const taskView = mode !== "projects" && mode !== "maintenance";
  const [listGroup, setListGroup] = React.useState(() => {
    if (mode === "hierarchy") return "hierarchy";
    if (mode === "schedule") return "schedule";
    return "flat";
  });
  React.useEffect(() => {
    if (mode !== "list" && mode !== "maintenance" && listPreset) setListPreset("");
    if (mode !== "list" && mode !== "maintenance" && scanTaskIds) setScanTaskIds(null);
  }, [mode, listPreset, scanTaskIds]);
  const [filters, setFilters] = React.useState(() => readFilters(surface));
  const selectedProject = data?.projects?.find((project) => project.id === filters.project);
  const collapseKey = `dsh-super-kanban:done-collapsed:${surface}`;
  const [doneCollapsed, setDoneCollapsed] = React.useState(() => {
    try { return localStorage.getItem(collapseKey) === "true"; } catch { return false; }
  });
  const pageKey = JSON.stringify([filters, sessionId, currentOnly]);
  const [, setHandoffTick] = React.useState(0);
  const searchRef = React.useRef(null);
  const filterPanelId = React.useId();
  const [drawerId, setDrawerId] = React.useState(null);
  const [drawerInitialEdit, setDrawerInitialEdit] = React.useState(false);
  const [quickContinue, setQuickContinue] = React.useState(null);
  const [confirmMenuDeleteId, setConfirmMenuDeleteId] = React.useState("");
  const [newTaskDraft, setNewTaskDraft] = React.useState(null);
  const openNewTask = (status, title = "", afterCreate) => setNewTaskDraft({ status, title, afterCreate });
  const [ideasOpen, setIdeasOpen] = React.useState(false);
  const [ideaDraft, setIdeaDraft] = React.useState("");
  const [promotionIdea, setPromotionIdea] = React.useState(null);
  const ideaTrigger = React.useRef(null);
  const [localScope, setLocalScope] = React.useState(null);
  const [projectEditor, setProjectEditor] = React.useState(null);
  const [chatOpen, setChatOpen] = React.useState(false);
  const [chatSeed, setChatSeed] = React.useState(() => null);
  const [chatToken, setChatToken] = React.useState(0);
  const [projectHomeExpanded, setProjectHomeExpanded] = React.useState(null);
  const [modelOpen, setModelOpen] = React.useState(false);
  const modelTriggerRef = React.useRef(null);
  const openModel = (event) => {
    modelTriggerRef.current = event?.currentTarget || moreAnchor?.trigger;
    setModelOpen(true);
  };
  // 快聊优先由浮层承载（三种形态共用同一个全窗口弹窗）；旧版 DSH 没有浮层插槽时退回本面板内的弹窗。
  const openChat = (seed) => {
    if (overlayHosts > 0 && host.openChat) host.openChat({ ...(seed || {}), sessionId });
    else {
      setChatSeed(seed || null);
      setChatToken((n) => n + 1);
      setChatOpen(true);
    }
  };
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [approvalKey, setApprovalKey] = React.useState(null);
  const [draggingId, setDraggingId] = React.useState(null);
  const [scanBusy, setScanBusy] = React.useState(false);
  const [dismissedScan, setDismissedScan] = React.useState(null);
  const [nowTick, setNowTick] = React.useState(Date.now);
  const [filterOpen, setFilterOpen] = React.useState(false);
  const [moreAnchor, setMoreAnchor] = React.useState(null);
  const [quickTask, setQuickTask] = React.useState(null);
  const [desktopFiles, setDesktopFiles] = React.useState(false);
  const filterRef = React.useRef(null);
  const movingTasks = React.useRef(new Set());
  const busyTaskOps = React.useRef(new Set());

  React.useEffect(() => {
    let current = true;
    host.canOpenNativeFile?.().then((available) => { if (current) setDesktopFiles(available); });
    return () => { current = false; };
  }, [host]);

  // 右侧看板登记自己的关闭动作：切到悬浮形态时由 host.closeSide() 调用，两种形态不同时出现。
  const closeTab = React.useRef(ctxProps.closeTab);
  closeTab.current = ctxProps.closeTab;
  // DSH 收起右侧栏时标签页内容仍然挂载，所以按「是否可见」而不是「是否挂载」登记。
  const sideVisible = surface === "side" && ctxProps.visible !== false;
  React.useEffect(() => {
    if (!sideVisible) return undefined;
    const close = () => {
      if (typeof closeTab.current !== "function") return false;
      closeTab.current();
      return true;
    };
    sideClosers.add(close);
    sideCountStore.set(sideClosers.size);
    // 右侧看板出现（包括从 DSH 右栏直接打开）时收起悬浮面板。
    setFloatingOpen(false);
    return () => {
      sideClosers.delete(close);
      sideCountStore.set(sideClosers.size);
    };
  }, [sideVisible]);

  React.useEffect(() => {
    if (mode === "maintenance") return;
    previousView.current = mode;
    try { localStorage.setItem(`dsh-super-kanban:view:${surface}`, mode); } catch { /* optional preference */ }
  }, [mode, surface]);

  React.useEffect(() => {
    try { localStorage.setItem(collapseKey, String(doneCollapsed)); } catch { /* optional preference */ }
  }, [collapseKey, doneCollapsed]);

  React.useEffect(() => { setQuickTask(null); }, [mode, columnChoice, filters, currentOnly]);
  React.useEffect(() => { setProjectHomeExpanded(null); }, [filters.project, filters.workspace]);

  React.useEffect(() => {
    const tick = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      setNowTick(Date.now());
    };
    const timer = setInterval(tick, 30_000);
    const onVis = () => { if (typeof document !== "undefined" && !document.hidden) setNowTick(Date.now()); };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(timer);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  React.useEffect(() => {
    const onKey = (event) => {
      if (event.defaultPrevented || isComposingKey(event)) return;
      const target = event.target;
      if (target?.closest?.(".sk-floating,.sk-overlay-host,.sk-quick-menu")) return;
      const root = rootRef.current;
      const activeSurface = target?.closest?.(".sk-page");
      if (!root || (activeSurface && activeSurface !== root) || (!activeSurface && (surface === "side" || !root.getClientRects().length))) return;
      const typing = Boolean(
        target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable),
      );
      if (event.key === "Escape") {
        // 模态对话框的 Esc 交由各自的 useDialogFocus 焦点栈处理，此处只收起非模态弹层。
        if (hasOpenDialog()) return;
        if (moreAnchor) setMoreAnchor(null);
        else if (filterOpen) {
          filterRef.current?.querySelector("button")?.focus({ preventScroll: true });
          setFilterOpen(false);
        }
        return;
      }
      if (typing || hasOpenDialog() || (!activeSurface && target?.closest?.("button,a,[role=dialog]"))) return;
      if (event.key === "/" && taskView && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        if (searchRef.current) searchRef.current.focus();
        else if (isNarrow) {
          setFilterOpen(true);
          requestAnimationFrame(() => searchRef.current?.focus());
        }
      } else if (event.key.toLowerCase() === "i" && !event.repeat && !event.metaKey && !event.ctrlKey && !event.altKey && ideaTrigger.current) {
        event.preventDefault();
        setIdeasOpen(true);
      } else if ((event.key === "n" || event.key === "N") && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        if (mode === "projects") setProjectEditor("new");
        else if (taskView && !selectedProject?.archived) openNewTask("backlog");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [moreAnchor, filterOpen, surface, isNarrow, mode, selectedProject?.archived]);

  React.useEffect(() => {
    writeFilters(filters, surface);
  }, [filters, surface]);
  React.useEffect(() => {
    if (!filterOpen) return undefined;
    const onMouseDown = (event) => {
      if (filterRef.current?.contains(event.target)) return;
      setFilterOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [filterOpen]);

  React.useEffect(() => { setFilterOpen(false); }, [mode]);
  React.useEffect(() => {
    if (filterOpen && isNarrow) searchRef.current?.focus({ preventScroll: true });
  }, [filterOpen, isNarrow]);

  const projects = React.useMemo(() => data?.projects || [], [data?.projects]);
  const tasks = React.useMemo(() => {
    const list = data?.tasks || [];
    const statuses = ctxProps.sessionStatuses;
    const bySession = new Map();
    const byProject = new Map(projects.map((project) => [project.id, project]));
    const now = Date.now();
    if (typeof statuses?.get === "function" && data?.writeOverlaps?.length) {
      const titles = new Map(list.flatMap((task) => (task.sessions || []).map((session) => [session.id, session.title])));
      for (const group of data.writeOverlaps) {
        const running = group.sessions.filter(({ id }) => {
          const status = statuses.get(id);
          return status?.running === true && !status.pendingInteraction;
        });
        if (running.length < 2) continue;
        const overlap = { path: group.path, sessions: running.map((item) => ({ ...item, title: titles.get(item.id) || t("来源会话") })) };
        for (const { id } of running) if (!bySession.has(id)) bySession.set(id, overlap);
      }
    }
    return list.map((task) => {
      const project = byProject.get(task.projectId);
      const projected = withSessionStatus(project ? { ...task, projectName: project.name } : task, statuses, now);
      const overlap = bySession.get(task.primarySessionId) || task.sessions?.map((session) => bySession.get(session.id)).find(Boolean);
      return overlap && !task.archived ? { ...projected, writeOverlap: overlap } : projected;
    });
  }, [data?.tasks, data?.writeOverlaps, ctxProps.sessionStatuses, projects, nowTick]);
  const settings = (data && data.settings) || {};
  const aiRoute = data?.aiRoute;
  const scan = (data && data.scan) || { state: "idle" };
  const workspaces = (data && data.workspaces) || [];
  const selectedWorkspace = workspaces.find((workspace) => workspace.id === filters.workspace);
  const stats = (data && data.stats) || { byStatus: {}, doneRate: 0, total: 0 };
  const usage = usageOf(data);
  const toolOptions = React.useMemo(() => availableTaskTools(tasks, filters.project, filters.workspace),
    [tasks, filters.project, filters.workspace]);
  const activeFilterCount = [filters.priority, filters.source, filters.tag, filters.showArchived, filters.running, filters.tools.length > 0, filters.project && filters.workspace, isNarrow && filters.query.trim()].filter(Boolean).length;
  const hasTaskFilters = Boolean(filters.query.trim() || filters.running || filters.priority ||
    filters.source || filters.tools.length || filters.tag || filters.showArchived || (filters.project && filters.workspace));
  const clearFilters = () => setFilters(({ project, workspace, activity }) => ({ ...EMPTY_FILTERS, project, workspace: project ? "" : workspace, activity }));
  const tags = React.useMemo(() => allTags(filters.showArchived ? tasks : tasks.filter((task) => !task.archived)),
    [tasks, filters.showArchived]);
  // I5：筛选下拉的「有效值」范围（与渲染的选项一致）：工作区按「未排除」、标签按当前任务集合。
  const workspaceFilterIds = React.useMemo(
    () => new Set(workspaces.filter((workspace) => workspace.included !== false).map((workspace) => workspace.id)),
    [workspaces],
  );
  // I5：持久化的筛选值可能因工作区被排除 / 工作区或标签消失而失效；数据到达后自愈回退，
  // 避免出现「下拉显示全部工作区、看板却 0 条」且用户无法直接点回全量的状态。
  React.useEffect(() => {
    if (!data) return;
    const workspaceKnown = Array.isArray(data.workspaces);
    const tagsKnown = Array.isArray(data.tasks);
    setFilters((current) => {
      const workspaceGone = Boolean(current.workspace) && workspaceKnown && !workspaceFilterIds.has(current.workspace);
      const sameScope = current.workspace === filters.workspace && current.project === filters.project;
      const tools = sameScope ? current.tools.filter((key) => toolOptions.length > 1 && toolOptions.includes(key)) : current.tools;
      const toolGone = tools.length !== current.tools.length;
      const tagGone = Boolean(current.tag) && tagsKnown && !tags.includes(current.tag);
      const projectGone = current.project && current.project !== "__none" && !projects.some((project) => project.id === current.project);
      if (!workspaceGone && !tagGone && !projectGone && !toolGone) return current;
      return { ...current, tools, workspace: workspaceGone ? "" : current.workspace, tag: tagGone ? "" : current.tag, project: projectGone ? "" : current.project };
    });
  }, [data, workspaceFilterIds, tags, projects, toolOptions, filters.workspace, filters.project]);

  const cutoff = activityCutoff(settings.initialDays, nowTick);
  const matchesSearch = React.useMemo(createTaskSearch, [data?.tasks, projects]);
  const historicalIds = React.useMemo(() => new Set(tasks.filter((task) => isHistoricalTask(task, cutoff)).map((task) => task.id)), [tasks, cutoff]);
  const filteredTasks = React.useMemo(() => {
    const terms = filters.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return tasks.filter((task) => {
      if (mode === "list" && scanTaskIds && !scanTaskIds.has(task.id)) return false;
      if (!filters.showArchived && task.archived) return false;
      if (sessionId && currentOnly && task.primarySessionId !== sessionId && !task.sessions?.some((item) => item.id === sessionId)) return false;
      if (filters.workspace && task.workspaceId !== filters.workspace) return false;
      if (filters.project && (task.projectId || "__none") !== filters.project) return false;
      if (filters.running && !taskRunningLabel(task)) return false;
      if (filters.tools.length && !taskTools(task).some((key) => filters.tools.includes(key))) return false;
      if (filters.priority && task.priority !== filters.priority) return false;
      if (filters.tag && !(task.tags || []).includes(filters.tag)) return false;
      if (filters.source === "ai" && task.origin === "manual") return false;
      if (filters.source === "manual" && task.origin !== "manual") return false;
      return matchesSearch(task, terms);
    });
  }, [tasks, filters, sessionId, currentOnly, mode, scanTaskIds, matchesSearch]);
  const visible = React.useMemo(() => filteredTasks.filter((task) => filters.activity === "all" ||
    historicalIds.has(task.id) === (filters.activity === "history")), [filteredTasks, filters.activity, historicalIds]);

  const byStatus = React.useMemo(() => {
    const map = { backlog: [], in_progress: [], blocked: [], done: [] };
    if (mode !== "board") return map;
    for (const task of visible) {
      const status = statusOf(task);
      (map[status] || map.backlog).push(task);
    }
    for (const key of STATUS_ORDER) map[key].sort(compareTasks);
    return map;
  }, [visible, mode]);

  const sideStatus = columnChoice?.key === pageKey ? columnChoice.status
    : byStatus.in_progress.length ? "in_progress" : STATUS_ORDER.find((status) => byStatus[status].length) || "backlog";
  const setSideStatus = (status) => setColumnChoice({ key: pageKey, status });

  const taskIndex = React.useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);
  const taskHighlights = useTaskChangeHighlights(tasks, Boolean(data));
  const liveApprovals = React.useMemo(() => collectLiveApprovals(tasks, ctxProps.sessionStatuses, host), [tasks, ctxProps.sessionStatuses, host]);
  React.useEffect(() => {
    if (approvalKey !== null && !liveApprovals.actionable.length) setApprovalKey(null);
  }, [approvalKey, liveApprovals.actionable.length]);
  const signals = React.useMemo(() => {
    const result = new Map();
    const now = Date.now();
    for (const task of tasks) {
      const signal = taskSignal(task, taskIndex, now);
      if (signal) result.set(task.id, signal);
    }
    return result;
  }, [tasks, taskIndex, nowTick]);
  const hasDrawer = Boolean(drawerId);
  const collectionMode = mode === "list" && listGroup !== "flat" ? listGroup : mode;
  const collection = React.useMemo(() => {
    if (!["list", "hierarchy", "schedule", "attention"].includes(collectionMode)) return null;
    return taskCollectionRows(visible, collectionMode, mode === "list" ? listPreset : "", signals, nowTick);
  }, [visible, collectionMode, mode, listPreset, signals, nowTick]);
  const orderedDrawerIds = React.useMemo(() => {
    if (!hasDrawer) return [];
    if (mode === "board") {
      const columns = isNarrow ? [sideStatus] : STATUS_ORDER;
      return columns.flatMap((status) => byStatus[status].map((task) => task.id));
    }
    if (collection) return collection.rows.map((task) => task.id);
    return visible.slice().sort(compareTasks).map((task) => task.id);
  }, [hasDrawer, mode, byStatus, visible, collection, isNarrow, sideStatus]);
  const hasNarrowingTaskFilter = Boolean(
    filters.workspace || filters.project || filters.query.trim() || (filters.tools.length && !filters.tools.includes("dsh")) || filters.priority || filters.source || filters.tag || filters.running || filters.showArchived,
  );
  const scopedUnlinkedPending = React.useMemo(
    () => (hasNarrowingTaskFilter
      ? []
      : liveApprovals.actionable.filter((item) => !item.taskId && !item.archivedTask && (!currentOnly || !sessionId || item.id === sessionId))),
    [hasNarrowingTaskFilter, liveApprovals.actionable, currentOnly, sessionId],
  );
  const attentionCount = visible.filter((task) => signals.has(task.id)).length + scopedUnlinkedPending.length;
  const runningCount = visible.filter(taskRunningLabel).length;
  const emptyProject = selectedProject && !selectedProject.archived &&
    !tasks.some((task) => task.projectId === selectedProject.id && !task.archived);
  const openScope = (scope, nextMode, activity) => {
    setScanTaskIds(null);
    setFilters({ ...EMPTY_FILTERS, ...scope, activity });
    setCurrentOnly(false);
    setColumnChoice(null);
    setMode(nextMode);
  };
  const openProject = (id, mode = "board", activity = "recent") => {
    if (mode === "schedule" || mode === "hierarchy") {
      setListGroup(mode);
      openScope({ project: id }, "list", activity);
      return;
    }
    openScope({ project: id }, mode, activity);
  };
  const openWorkspaceProject = (id, mode = "board", activity = "recent") => {
    if (mode === "schedule" || mode === "hierarchy") {
      setListGroup(mode);
      openScope({ workspace: id }, "list", activity);
      return;
    }
    openScope({ workspace: id }, mode, activity);
  };
  const clearScope = () => setFilters((value) => ({ ...value, workspace: "", project: "" }));
  const openTaskDrawer = (id, edit = false) => {
    setDrawerInitialEdit(Boolean(edit));
    setDrawerId(id);
  };
  const closeTaskDrawer = () => {
    setDrawerInitialEdit(false);
    setDrawerId(null);
  };
  const openAttentionSession = (id) => {
    if (!host.openSession?.(id)) pushToast(t("无法打开来源会话"), "error");
  };
  const drawerTask = drawerId ? taskIndex.get(drawerId) : null;
  React.useEffect(() => {
    if (surface !== "page" || !data) return undefined;
    const open = () => {
      if (!requestedPageTask) return;
      setDrawerId(requestedPageTask);
      requestedPageTask = null;
    };
    pageTaskListeners.add(open);
    open();
    return () => pageTaskListeners.delete(open);
  }, [surface, Boolean(data)]);
  const liveHandoff = pendingHandoff?.expires > Date.now() ? pendingHandoff : null;
  const attachHandoff = async () => {
    if (!liveHandoff || !sessionId) return;
    try {
      await command("task.linkSession", { id: liveHandoff.id, sessionId, continuation: true });
      pendingHandoff = null;
      setHandoffTick((value) => value + 1);
      pushToast(t("已关联续做会话"), "info");
      await reload(true);
    } catch (cause) {
      pushToast(cause.message, "error");
    }
  };
  // S9：任务被删除后 drawerId 残留在 state 里；清理掉，避免后续意外重开或状态陈旧。
  React.useEffect(() => {
    if (data && drawerId && !drawerTask) closeTaskDrawer();
  }, [data, drawerId, drawerTask]);
  const quickContinueTask = quickContinue ? taskIndex.get(quickContinue.id) || null : null;
  React.useEffect(() => {
    if (data && quickContinue && (!quickContinueTask || quickContinueTask.archived)) setQuickContinue(null);
  }, [data, quickContinue, quickContinueTask]);

  const scanRunning = scan.state === "running";
  // 运行中 AI 进度：Host 已把 aiBudgetMode 解析成 scan.aiBudget；旧 Host 无该字段时只显示已用次数。
  const scanProgress = scanRunning ? scanProgressInfo(scan, data?.usage, settings) : null;
  const scanHeading = scan.retryOf ? t("重试失败会话") : scan.mode === "full" ? t("扫描全部历史") : scan.first ? t("首次扫描") : t("扫描会话");
  // 完成播报补「剩余 N 个下次继续」：scan.aiPending 含失败待重试（Host 可选字段）。
  const scanPending = Number(scan.aiPending) > 0 ? Math.round(Number(scan.aiPending)) : 0;
  // 读屏播报扫描状态（可见区已有文字，这里不重复显示）。
  const scanAnnounce = scanRunning
    ? scanProgress.label
    : scan.state === "error"
      ? t("扫描失败：{0}", [scan.error || scan.message || t("未知错误")])
      : scan.cancelled ? t("扫描已取消（已完成部分保留）") : scan.state === "done"
        ? t("扫描完成：新增 {0}，更新 {1}{2}", [scan.newTasks || 0, scan.updatedTasks || 0, scanPending > 0 ? t("，剩余 {0} 个会话下次扫描继续", [scanPending]) : ""])
        : "";

  // Manual scans with changes have an inline result; zero-change manual scans use a quiet toast.
  const prevScan = React.useRef(null);
  React.useEffect(() => {
    if (!data) return;
    const previous = prevScan.current;
    prevScan.current = { finishedAt: scan.finishedAt };
    if (!previous || previous.finishedAt === scan.finishedAt) return;
    if (scan.state === "done" && !scan.cancelled) {
      if (scan.manual && !(scan.newTasks > 0) && !(scan.updatedTasks > 0) && !scan.first && scan.mode !== "full") {
        pushToast(t("扫描完成，暂无新增或更新"), "info");
      } else if (!scan.manual && scan.newTasks > 0) {
        pushToast(t("扫描完成：新增 {0} · 更新 {1}", [scan.newTasks, scan.updatedTasks || 0]), "info");
      }
    }
  }, [Boolean(data), scan.state, scan.finishedAt]);

  const startScan = async (mode, workspaceId) => {
    setScanBusy(true);
    try {
      await command("scan.start", { mode: mode || "incremental", ...(workspaceId ? { workspaceId } : {}) });
      await reload(true);
    } catch (cause) {
      pushToast(t("扫描失败：{0}", [cause.message]), "error");
    } finally {
      setScanBusy(false);
    }
  };

  const cancelScan = async () => {
    setScanBusy(true);
    try {
      await command("scan.cancel", {});
      await reload(true);
    } catch (cause) {
      pushToast(t("取消失败：{0}", [cause.message]), "error");
    } finally {
      setScanBusy(false);
    }
  };

  const patchTaskLocal = (before, patch) => {
    setData((current) =>
      current
        ? { ...current, tasks: current.tasks.map((task) =>
          task.id === before.id && task.updatedAt === before.updatedAt ? { ...task, ...patch } : task) }
        : current,
    );
  };

  const moveTask = async (id, status) => {
    const before = tasks.find((task) => task.id === id);
    if (!before || before.status === status || movingTasks.current.has(id)) return;
    movingTasks.current.add(id);
    // 乐观更新：先落到本地，失败再回滚，避免"松手后卡片跳回去再刷新"的闪烁。
    patchTaskLocal(before, { status });
    try {
      await command("task.move", { id, status, expectedUpdatedAt: before.updatedAt });
      pushToast(t("已移动到「{0}」", [STATUS_META[status].label]), "info");
      await reload(true);
    } catch (cause) {
      patchTaskLocal(before, { status: before.status });
      if (cause.status === 409) await reload(true);
      pushToast(t("移动失败：{0}", [cause.message]), "error");
    } finally {
      movingTasks.current.delete(id);
    }
  };

  const acceptTaskQuick = async (task) => {
    if (!task || isAccepted(task) || unfinishedSubtasks(task) > 0) return;
    const key = `accept:${task.id}`;
    if (busyTaskOps.current.has(key)) return;
    busyTaskOps.current.add(key);
    try {
      await command("task.accept", { id: task.id, expectedUpdatedAt: task.updatedAt });
      pushToast(t("已确认验收「{0}」", [clip(task.title, 24)]), "info");
      await reload(true);
    } catch (cause) {
      pushToast(t("验收失败：") + cause.message, "error");
      if (cause.status === 409) await reload(true);
    } finally {
      busyTaskOps.current.delete(key);
    }
  };

  const setTaskDueDate = async (id, dueDate) => {
    const key = `due:${id}`;
    if (busyTaskOps.current.has(key)) return;
    busyTaskOps.current.add(key);
    const current = taskIndex.get(id);
    try {
      await command("task.update", { id, patch: { dueDate }, ...(current?.updatedAt ? { expectedUpdatedAt: current.updatedAt } : {}) });
      pushToast(t("到期日已设为 {0}", [dueDate]), "info");
      await reload(true);
    } catch (cause) {
      pushToast(t("更新失败：") + cause.message, "error");
      if (cause.status === 409) await reload(true);
    } finally {
      busyTaskOps.current.delete(key);
    }
  };

  const previewTaskArtifact = async (task, artifact) => {
    const sid = artifact?.sessionId || task.primarySessionId || sessionContextOf(task).sessionId;
    if (sid && artifact?.path && await host.openResource?.(sid, artifact.path)) return;
    pushToast(t("无法预览交付物，请打开来源会话"), "error");
  };

  const openTaskMenu = (id, anchor) => {
    setMoreAnchor(null);
    setFilterOpen(false);
    setConfirmMenuDeleteId("");
    setQuickTask(anchor ? { id, anchor } : null);
  };
  const taskActions = {
    handlers: (task) => quickMenuHandlers((anchor) => openTaskMenu(task.id, anchor), (event) =>
      event.target.closest?.(".sk-card-open,.sk-task-row-main,.sk-quick-trigger") || event.currentTarget.querySelector(".sk-quick-trigger")),
    button: (task) => h(QuickMenuButton, {
      label: t("任务操作：{0}", [task.title]), expanded: quickTask?.id === task.id, onOpen: (anchor) => openTaskMenu(task.id, anchor),
    }),
  };
  React.useEffect(() => {
    if (quickTask && !visible.some((task) => task.id === quickTask.id)) setQuickTask(null);
  }, [quickTask, visible]);
  const menuTask = quickTask && visible.find((task) => task.id === quickTask.id);
  const taskMenuItems = (task) => {
    const source = sessionContextOf(task).sessionId;
    const actionable = (task.pendingSessions || []).filter((item) => item?.canAct && item.canAnswer?.());
    const signal = signals.get(task.id);
    const primaryArtifact = primaryArtifactOf(artifactsOf(task));
    const ready = awaitsAcceptance(task, signal, primaryArtifact) && unfinishedSubtasks(task) === 0;
    const changeFlag = async (flag, message) => {
      try {
        await command(flag === "pinned" ? "task.pin" : "task.archive", { id: task.id, [flag]: !task[flag], expectedUpdatedAt: task.updatedAt });
        pushToast(message, "info");
        await reload(true);
      } catch (cause) {
        pushToast(cause.message, "error");
        if (cause.status === 409) await reload(true);
      }
    };
    const deleteFromMenu = async () => {
      if (confirmMenuDeleteId !== task.id) {
        setConfirmMenuDeleteId(task.id);
        pushToast(t("再次点击「删除任务」确认移入回收站"), "info");
        return;
      }
      try {
        await command("task.delete", { id: task.id, expectedUpdatedAt: task.updatedAt });
        setQuickTask(null);
        setConfirmMenuDeleteId("");
        pushToast(t("任务已移到回收站"), "info");
        await reload(true);
      } catch (cause) {
        setConfirmMenuDeleteId("");
        pushToast(t("删除失败：") + cause.message, "error");
        if (cause.status === 409) await reload(true);
      }
    };
    return [
      actionable.length > 0 && { label: t("处理待审批请求"), icon: "alert", run: () => setApprovalKey(actionable[0].key) },
      ready && { label: t("确认验收"), icon: "check", run: () => acceptTaskQuick(task) },
      { label: t("查看任务详情"), icon: "board", run: () => openTaskDrawer(task.id, false) },
      !task.archived && statusOf(task) !== "done" && { label: t("继续此任务"), icon: "play", run: () => setQuickContinue({ id: task.id, purpose: ready ? "verify" : statusOf(task) === "blocked" ? "unblock" : "continue" }) },
      source && { label: t("打开来源会话"), icon: "chat", run: () => openAttentionSession(source) },
      { label: t("编辑任务"), icon: "edit", run: () => openTaskDrawer(task.id, true) },
      { label: t("复制任务标题"), icon: "copy", run: () => copyWithToast(task.title, t("任务标题"), pushToast) },
      "divider",
      ...(!task.archived ? STATUS_ORDER.filter((status) => status !== statusOf(task)).map((status) => ({
        label: t("移至{0}", [STATUS_META[status].label]), icon: "arrow", run: () => moveTask(task.id, status),
      })) : []),
      "divider",
      { label: task.pinned ? t("取消置顶") : t("置顶任务"), icon: "arrow", run: () => changeFlag("pinned", task.pinned ? t("已取消置顶") : t("已置顶")) },
      { label: task.archived ? t("恢复任务") : t("归档任务"), icon: "archive", run: () => changeFlag("archived", task.archived ? t("已恢复") : t("已归档")) },
      { id: "delete-task", label: confirmMenuDeleteId === task.id ? t("确认删除任务") : t("删除任务"), icon: "trash", danger: true, keepOpen: true, run: deleteFromMenu },
    ];
  };

  if (loading && !data) {
    return h(
      "div",
      {
        className: cx("sk-page", surface === "side" && "is-side", "sk-tier-" + tier),
        "data-super-kanban": "page",
        "data-surface": surface,
        "aria-busy": "true",
      },
      h(
        "header",
        { className: "sk-header-v3" },
        h("div", { className: "sk-header-main" }, h("h1", { className: "sk-title-v3" }, t("任务看板")), h("p", { className: "sk-stats-v3", role: "status", "aria-live": "polite" }, t("正在加载…"))),
      ),
      h(BoardSkeleton, { narrow: isNarrow, scanning: false }),
    );
  }

  if (error && !data) {
    return h(
      "div",
      { className: cx("sk-page", surface === "side" && "is-side", "sk-tier-" + tier), "data-super-kanban": "page", "data-surface": surface },
      h(
        "header",
        { className: "sk-header-v3" },
        h("div", { className: "sk-header-main" }, h("h1", { className: "sk-title-v3" }, t("任务看板"))),
      ),
      h(
        "div",
        { className: "sk-empty-v3", role: "alert" },
        h("p", { className: "sk-error-title" }, h(Icon, { name: "alert", size: 14 }), t("看板加载失败")),
        h("p", { className: "sk-error-detail" }, error),
        h(
          "div",
          { className: "sk-inline-actions" },
          h("button", { type: "button", className: "sk-btn", onClick: () => reload(false) }, h(Icon, { name: "refresh", size: 12 }), t("重试")),
        ),
        h("p", { className: "sk-note-tiny" }, t("后台会自动重连，也可以稍等几秒。")),
      ),
    );
  }

  const scopedStats = taskView;
  const summaryTasks = mode === "schedule" ? visible.filter((task) => !task.archived && task.status !== "done") : visible;
  const statusCounts = scopedStats
    ? summaryTasks.reduce((counts, task) => {
        const status = statusOf(task);
        counts[status] = (counts[status] || 0) + 1;
        return counts;
      }, {})
    : stats.byStatus || {};
  const scanLastAt = Date.parse(scan.finishedAt || settings.lastScanAt || "") || null;
  // Host 的 scan.message 已是完整结论（含 AI 调用 / 跳过 / 合并等信息），客户端不再拼接。
  const scanOutcomeText =
    scan.state === "done" ? String(scan.message || t("扫描完成：{0}/{1} 个会话", [scan.processed || 0, scan.total || 0])) : "";
  const scanErrorText = scan.state === "error" ? String(scan.error || scan.message || t("未知错误")) : "";
  const scanTitleText =
    scan.state === "done" && Number(scan.aiCalls) > 0 && !/tokens/.test(scanOutcomeText)
      ? `${scanOutcomeText} · ${fmtTokens(scan.tokens)} tokens`
      : scanOutcomeText || scanErrorText;
  const statusSummary = [...STATUS_ORDER.map((status) => [status, STATUS_META[status].label, Number(statusCounts[status]) || 0]),
    ["total", t("已归档"), scopedStats ? summaryTasks.filter((task) => task.archived).length : Number(stats.archived) || 0]].filter(([, , count]) => count > 0);
  const totalLabel = t("{0} 项", [scopedStats ? summaryTasks.length : stats.total || tasks.length]);
  // 宽屏展开全部分布；中宽（<1180px）只保留进行中与受阻关键项，避免硬裁剪把「4 已完成」切成「4 已完」。
  const visibleStatusSummary = compactHeader
    ? []
    : tightHeader
      ? statusSummary.filter(([status]) => status === "in_progress" || status === "blocked")
      : statusSummary;
  const statsLine = h("p", { className: "sk-stats-v3", title: [totalLabel, ...statusSummary.map(([, label, count]) => `${count} ${label}`)].join(" · ") },
    h("span", { className: "sk-stats-total" }, totalLabel),
    visibleStatusSummary.map(([status, label, count]) => h("span", { className: "sk-stats-group", key: status },
      h("span", { className: cx("sk-dot", "is-" + status) }), `${count} ${label}`)));

  const exportJson = async () => {
    try {
      await downloadExport();
      pushToast(t("已导出 JSON"), "info");
    } catch (cause) {
      pushToast(t("导出失败：") + cause.message, "error");
    }
  };

  const switchSurface = (next) => {
    if (!host.openSurface?.(next, sessionId, surface)) {
      pushToast(t("当前环境无法打开此看板形态"), "error");
    }
  };
  const boardMenuItems = [
    compactHeader && { label: t("选择模型"), icon: "spark", run: openModel },
    ...(isNarrow ? Object.entries(SURFACES).filter(([id]) => id !== surface).map(([id, label]) => ({
      label: t("打开{0}", [label]), icon: SURFACE_ICONS[id], run: () => switchSurface(id),
    })) : []),
    compactHeader && { label: t("设置"), icon: "settings", run: () => setSettingsOpen(true) },
    mode !== "maintenance" && { label: t("维护与备份"), icon: "refresh", run: () => setMode("maintenance") },
    { label: t("导出 JSON"), icon: "file", run: exportJson },
  ];

  const scanFailed = scan.state === "error";
  const scanInterrupted = scan.state === "idle" && Boolean(scan.startedAt);
  const retryScan = scanFailed || scanInterrupted || scan.cancelled || scan.discoveryIncomplete;
  const previousManual = data.lastManualScan;
  const manualStillVisible = Date.parse(previousManual?.finishedAt || "") >= nowTick - 180000;
  const outcome = !scan.manual && scan.state === "done" && !retryScan && manualStillVisible ? previousManual : scan;
  const retryOutcome = outcome.state === "error" || outcome.cancelled || outcome.discoveryIncomplete ||
    (outcome.state === "idle" && Boolean(outcome.startedAt));
  const scanScope = scan.workspaceTitle || t("全部工作区");
  const scanLabel = retryScan ? t("重试扫描") : settings.aiEnabled === false ? t("扫描（仅规则）") : t("扫描会话");
  const retry = (selection) => startScan(selection.mode === "full" ? "full" : "incremental", selection.workspaceId);
  const scanTooltip = scanFailed ? t("上次扫描失败：{0} · 点击重试", [scanErrorText])
    : [settings.aiEnabled === false ? scanLabel : t("AI 扫描"), scanLastAt ? t("上次扫描 {0}", [relTime(scanLastAt)]) : "", scanTitleText].filter(Boolean).join(" · ");
  const manualHasChanges = Boolean((outcome.newTasks || 0) > 0 || (outcome.updatedTasks || 0) > 0 || outcome.first || outcome.mode === "full");
  const scanResultVisible = mode !== "maintenance" && outcome.startedAt !== dismissedScan &&
    (retryOutcome || (outcome.state === "done" && manualHasChanges &&
      (outcome.first || outcome.mode === "full" || (outcome.manual && Date.parse(outcome.finishedAt || "") >= nowTick - 180000))));
  const scanButton = h(
    "button",
    {
      type: "button",
      className: cx("sk-iconbtn-v3", "sk-scan-button", scanFailed && "is-failed"),
      title: scanTooltip,
      "aria-label": scanLabel,
      onClick: retryScan ? () => retry(scan) : () => startScan("incremental"),
      disabled: scanBusy,
    },
    h(Icon, { name: scanFailed ? "alert" : "refresh", size: 15 }),
    retryScan ? h("span", null, t("重试")) : !tightHeader && !compactHeader ? h("span", null, t("扫描会话")) : null,
  );
  const actionIcon = (name, title, onClick, extraClass) =>
    h(
      "button",
      { type: "button", className: cx("sk-iconbtn-v3", extraClass), title, "aria-label": title, onClick },
      h(Icon, { name, size: 15 }),
    );
  const settingsButton = actionIcon("settings", t("设置"), () => setSettingsOpen(true));
  const currentModel = selectedModelLabel(aiRoute);
  const modelButton = h("button", { type: "button", className: cx("sk-iconbtn-v3 sk-model-trigger", aiRoute?.ok === false && "is-warn"),
    "aria-label": t("选择模型"), title: aiRoute?.message || modelLabel(aiRoute?.provider, aiRoute?.model) || currentModel, onClick: openModel },
    h(Icon, { name: "spark", size: 15 }), compactHeader ? null : h("span", null, currentModel));
  const chatButton = compactHeader || tightHeader ? actionIcon("chat", t("快聊"), () => openChat()) :
    h("button", { type: "button", className: "sk-iconbtn-v3 sk-chat-trigger", "aria-label": t("快聊"), onClick: () => openChat() },
      h(Icon, { name: "chat", size: 15 }), t("快聊"));
  const ideas = data.ideas || [];
  const ideaCount = ideas.filter((idea) => !idea.done).length;
  const ideaLabel = t("灵感便签（I）");
  const ideaButton = h("button", { ref: ideaTrigger, type: "button", title: ideaLabel,
    className: cx("sk-iconbtn-v3", "sk-idea-trigger", ideaCount > 0 && "is-populated"), "aria-haspopup": "dialog",
    "aria-label": ideaCount ? t("灵感便签（{0} 条待处理）", [ideaCount]) : t("灵感便签"),
    "aria-keyshortcuts": "I", "aria-expanded": ideasOpen, onClick: () => setIdeasOpen(true) },
    h(Icon, { name: "bulb", size: 16 }), !(compactHeader || tightHeader) && h("span", null, t("记灵感")), ideaCount > 0 ? h("span", { className: "sk-idea-dot", "aria-hidden": "true" }) : null);
  const newTextButton = h(
    "button",
    { type: "button", className: "sk-btn-primary-v3", onClick: () => openNewTask("backlog"), title: t("新建任务（n）"), "aria-label": t("新建任务") },
    t("新建"),
  );

  const closeFilters = () => {
    setFilterOpen(false);
    filterRef.current?.querySelector("button")?.focus({ preventScroll: true });
  };
  const searchField = h("div", { className: "sk-search-v3" },
    h(Icon, { name: "search", size: 14 }),
    h("input", { ref: searchRef, "aria-label": t("搜索任务、会话或标签"), value: filters.query,
      placeholder: t("搜索任务 / 会话 / 标签"),
      onKeyDown: (event) => {
        if (isNarrow && event.key === "Enter" && !isComposingKey(event)) closeFilters();
      }, onChange: (event) => setFilters((value) => ({ ...value, query: event.target.value })) }),
    filters.query ? h("button", { className: "sk-search-clear", type: "button", "aria-label": t("清除搜索"), onClick: () => {
      setFilters((value) => ({ ...value, query: "" }));
      searchRef.current?.focus();
    } }, h(Icon, { name: "close", size: 13 })) : null);
  const headerNode = h("header", { className: "sk-header-v3" },
    h("div", { className: "sk-header-main" },
      surface === "page" ? h("h1", { className: "sk-title-v3", title: scopedStats ? selectedProject?.name || selectedWorkspace?.title : undefined },
        scopedStats && (selectedProject?.name || selectedWorkspace?.title) || t("任务看板")) : null,
      mode !== "maintenance" && statsLine),
    h("div", { className: "sk-header-actions" },
      !isNarrow && taskView ? searchField : null,
      scanRunning ? null : scanButton, !compactHeader && modelButton, chatButton, ideaButton, !compactHeader && settingsButton,
      !isNarrow && h(SurfaceSwitch, { value: surface, onChange: switchSurface }),
      !taskView || selectedProject?.archived ? null : surface === "side" || isNarrow
        ? actionIcon("plus", t("新建任务"), () => openNewTask("backlog"), "is-primary")
        : newTextButton,
      h(QuickMenuButton, { label: t("更多看板操作"), expanded: Boolean(moreAnchor), onOpen: setMoreAnchor }),
      moreAnchor ? h(QuickMenu, { anchor: moreAnchor, items: boardMenuItems, label: t("更多看板操作"), onClose: () => setMoreAnchor(null) }) : null));

  const activeNavMode = mode === "hierarchy" || mode === "schedule" ? "list" : mode;
  const narrowSecondaryViews = ["list", "timeline", "artifacts", "projects"];
  const viewSwitch = compactHeader
    ? h("div", { className: "sk-narrow-views", role: "group", "aria-label": t("任务视图") },
        h("button", {
          type: "button",
          className: "sk-view-btn",
          "aria-pressed": activeNavMode === "board",
          onClick: () => setMode("board"),
        }, t("看板")),
        h("button", {
          type: "button",
          className: cx("sk-view-btn", attentionCount > 0 && "has-badge"),
          "aria-pressed": activeNavMode === "attention",
          onClick: () => setMode("attention"),
        }, t("待处理"), attentionCount > 0 ? h("span", { className: "sk-view-count" }, attentionCount) : null),
        h("span", { className: "sk-ws-picker sk-view-picker" },
          h("select", {
            className: "sk-select sk-ws-select",
            "aria-label": t("更多视图"),
            value: narrowSecondaryViews.includes(activeNavMode) ? activeNavMode : "",
            onChange: (event) => { if (event.target.value) setMode(event.target.value); },
          },
            h("option", { value: "", disabled: true }, t("更多")),
            narrowSecondaryViews.map((key) => h("option", { key, value: key }, VIEW_MODES[key]))),
          h(Icon, { name: "chevronDown", size: 12, className: "sk-ws-caret" })))
    : h("div", { className: "sk-view-switch", role: "group", "aria-label": t("任务视图") },
        PRIMARY_VIEW_KEYS.map((key) => h("button", {
          key, type: "button", "aria-pressed": activeNavMode === key, onClick: () => setMode(key),
        }, VIEW_MODES[key], key === "attention" && attentionCount > 0 ? h("span", { className: "sk-view-count" }, " " + attentionCount) : null)));
  const includedWorkspaces = workspaces.filter((workspace) => workspace.included !== false);
  const activeCustomProjects = projects.filter((project) => !project.archived);
  const workspaceSelect = (className) => h("select", {
    className, "aria-label": t("按工作区筛选"), value: filters.workspace,
    title: workspaces.find((workspace) => workspace.id === filters.workspace)?.title || t("全部工作区"),
    onChange: (event) => setFilters((value) => ({ ...value, workspace: event.target.value })),
  }, h("option", { value: "" }, t("全部工作区")),
  includedWorkspaces.map((workspace) => h("option", { key: workspace.id, value: workspace.id }, workspace.title)));
  const showProjectFilter = projects.length > 0 || filters.project === "__none";
  const scopeValue = filters.project || (filters.workspace ? `ws:${filters.workspace}` : "");
  const inlineScopeOptions = [
    { value: "", label: t("全部范围") },
    ...includedWorkspaces.map((workspace) => ({ value: `ws:${workspace.id}`, label: workspace.title })),
    ...activeCustomProjects.map((project) => ({ value: project.id, label: project.name })),
    ...(projects.length && tasks.some((task) => !task.projectId) ? [{ value: "__none", label: t("未归入自建项目") }] : []),
  ];
  const useInlineScopePills = !compactHeader && !["projects", "maintenance"].includes(mode) &&
    inlineScopeOptions.length > 1 && inlineScopeOptions.length <= 6 && inlineScopeOptions.some((item) => item.value === scopeValue) && !projects.some((project) => project.archived);
  const selectScopeValue = (scope) => {
    if (!scope) {
      clearScope();
      return;
    }
    setFilters((value) => ({ ...value, workspace: scope.startsWith("ws:") ? scope.slice(3) : "",
      project: scope.startsWith("ws:") ? "" : scope }));
  };
  const discoveryScope = selectedProject ? "project:" + selectedProject.id :
    !filters.project && selectedWorkspace && selectedWorkspace.included !== false ? "ws:" + selectedWorkspace.id : "";
  const boundWorkspace = selectedProject ? workspaces.find((w) => w.id === selectedProject.workspaceId) : selectedWorkspace;
  const knownConnections = data?.localSources || [];
  const scopedConnections = knownConnections.filter((c) => c.scope === discoveryScope);
  const visibleConnections = scopedConnections.filter((c) => !c.paused);
  const directory = boundWorkspace?.included !== false ? boundWorkspace?.path : "";
  const discoveryDirectories = [...new Set([directory, ...scopedConnections.map((c) => c.directory)].filter(Boolean))];
  const openLocalSessions = surface !== "side" && discoveryScope && !selectedProject?.archived ? () => setLocalScope({
    scope: discoveryScope, name: selectedProject?.name || selectedWorkspace?.title, directory: directory || "",
  }) : null;
  const hiddenByTime = !visible.length && filteredTasks.length > 0 && filters.activity !== "all";
  const historyCount = hiddenByTime && filters.activity === "recent" ? filteredTasks.length : 0;
  const emptyText = hiddenByTime ? (historyCount ? t("当前范围没有近期任务") : t("当前范围没有历史任务"))
    : sessionId && currentOnly && !hasTaskFilters ? t("当前会话还没有关联任务") : t("没有匹配的任务");
  const emptyAction = hiddenByTime ? {
    label: historyCount ? t("查看历史任务（{0}）", [historyCount]) : t("查看近期任务（{0}）", [filteredTasks.length]),
    run: () => setFilters((value) => ({ ...value, activity: historyCount ? "history" : "recent" })),
  } : hasTaskFilters ? { label: t("清空筛选"), run: clearFilters }
    : sessionId && currentOnly ? { label: t("查看全部会话"), run: () => setCurrentOnly(false) } : null;
  const scanFoundNothing = scan.state === "done" && !scan.cancelled && !retryScan &&
    !scan.newTasks && !scan.updatedTasks && !scanPending && (scan.workspaceId || null) === (filters.workspace || null);
  const showProjectOverview = surface === "page" && mode === "board" && openLocalSessions;
  const scanWorkspace = boundWorkspace?.included !== false ? boundWorkspace?.id : null;
  const quickCreateTask = async (status, title) => {
    try {
      const { data: task } = await command("task.create", {
        title,
        status,
        priority: "P2",
        workspaceId: filters.workspace || scanWorkspace || undefined,
        projectId: selectedProject && !selectedProject.archived ? selectedProject.id : "",
        sessionId: currentOnly ? sessionId : undefined,
      });
      if (isNarrow && task) setSideStatus(statusOf(task));
      pushToast(t("任务已创建"), "info");
      await reload(true);
      return true;
    } catch (cause) {
      pushToast(t("创建失败：{0}", [cause.message]), "error");
      return false;
    }
  };
  const activeFilterPills = [];
  if (filters.project && filters.workspace) activeFilterPills.push({ key: "workspace", label: t("工作区：{0}", [selectedWorkspace?.title || filters.workspace]), clear: () => setFilters((v) => ({ ...v, workspace: "" })) });
  if (filters.priority) activeFilterPills.push({ key: "priority", label: t("优先级：{0}", [filters.priority]), clear: () => setFilters((v) => ({ ...v, priority: "" })) });
  if (filters.source) activeFilterPills.push({ key: "source", label: filters.source === "ai" ? t("自动建卡") : t("手动建卡"), clear: () => setFilters((v) => ({ ...v, source: "" })) });
  if (filters.tag) activeFilterPills.push({ key: "tag", label: t("标签：{0}", [filters.tag]), clear: () => setFilters((v) => ({ ...v, tag: "" })) });
  if (filters.tools.length) activeFilterPills.push({ key: "tools", label: t("工具：{0}", [filters.tools.map((id) => toolNameOf(id)).join(" · ")]), clear: () => setFilters((v) => ({ ...v, tools: [] })) });
  if (filters.running) activeFilterPills.push({ key: "running", label: t("仅运行中"), clear: () => setFilters((v) => ({ ...v, running: false })) });
  if (filters.showArchived) activeFilterPills.push({ key: "archived", label: t("含归档"), clear: () => setFilters((v) => ({ ...v, showArchived: false })) });
  if (isNarrow && filters.query.trim()) activeFilterPills.push({ key: "query", label: t("搜索：{0}", [clip(filters.query.trim(), 16)]), clear: () => setFilters((v) => ({ ...v, query: "" })) });
  const drawerIndex = drawerId ? orderedDrawerIds.indexOf(drawerId) : -1;
  const prevDrawerTaskId = drawerIndex > 0 ? orderedDrawerIds[drawerIndex - 1] : null;
  const nextDrawerTaskId = drawerIndex >= 0 && drawerIndex < orderedDrawerIds.length - 1 ? orderedDrawerIds[drawerIndex + 1] : null;
  const hasNonEmptyCol = STATUS_ORDER.some((status) => (byStatus[status] || []).length > 0);
  const mediumCols = tier === "medium" || (rootWidth > 0 && rootWidth < 980);
  const boardColTemplate = hasNonEmptyCol
    ? STATUS_ORDER.map((status) => {
        if (status === "done" && doneCollapsed) return "max-content";
        if (mediumCols) return (byStatus[status] || []).length > 0 ? "minmax(188px,1.2fr)" : "minmax(144px,0.6fr)";
        return (byStatus[status] || []).length > 0 ? "minmax(220px,1.25fr)" : "minmax(172px,0.6fr)";
      }).join(" ")
    : undefined;
  const viewScanTasks = () => {
    setScanDetailsAt(outcome.startedAt);
  };
  const retryFailedSessions = async (startedAt, id) => {
    try {
      await command("scan.retry", { startedAt, id });
      setScanDetailsAt(null);
      await reload(true);
    } catch (cause) {
      pushToast(cause.message, "error");
    }
  };
  const widenTimeRange = () => setFilters((value) => ({ ...value, activity: "all" }));
  const projectAllTasks = showProjectOverview ? tasks.filter((task) => !task.archived &&
    (selectedProject ? task.projectId === selectedProject.id : task.workspaceId === selectedWorkspace.id)) : [];
  const projectTasks = projectAllTasks.filter((task) => !historicalIds.has(task.id));
  const projectStripSummary = showProjectOverview ? projectSnapshot(projectTasks, signals) : null;
  const projectStripTotal = showProjectOverview ? projectSnapshot(projectAllTasks, new Map()) : null;
  const projectHomeOpen = projectHomeExpanded !== null
    ? projectHomeExpanded
    : Boolean(!isNarrow && projectTasks.length === 0 && visibleConnections.length > 0);
  const projectStripTools = showProjectOverview ? [...new Set(visibleConnections.map((c) => toolNameOf(c.tool)))] : [];


  return h(
    "div",
    { ref: attachRoot, className: pageClass, "data-super-kanban": "page", "data-surface": surface, "data-tier": tier, "data-root-width": rootWidth, "data-tick": nowTick },
    headerNode,
    mode === "list" && scanTaskIds ? h("div", { className: "sk-board-notice" }, t("仅显示本轮变更的任务"),
      h("button", { className: "sk-text", type: "button", onClick: () => setScanTaskIds(null) }, t("清除扫描筛选"))) : null,
    h("div", { className: "sk-sr-only", role: "status", "aria-live": "polite", "aria-atomic": "true" }, scanAnnounce),
    scanProgress ? h("div", { className: "sk-board-notice sk-scan-banner is-scanning" },
      h("span", { className: "sk-scan-spinner", "aria-hidden": "true" }),
      h("strong", null, scan.workspaceTitle ? t("扫描 {0}", [scanScope]) : scanHeading),
      h("span", { className: "sk-scan-label" }, scanProgress.label),
      h("progress", { className: cx("sk-scan-progress", !scanProgress.total && "is-indeterminate"), "aria-label": scanProgress.label,
        max: scanProgress.total || 1, value: scanProgress.total ? scanProgress.value : undefined }),
      h("button", { className: "sk-btn", type: "button", disabled: scanBusy || scan.cancelling, onClick: cancelScan }, t("取消扫描")))
      : scanResultVisible
        ? h("div", {
            className: "sk-board-notice sk-scan-result",
            "data-tone": outcome.state === "error" ? "error" : (retryOutcome || outcome.cancelled) ? "warn" : "done",
            role: outcome.state === "error" ? "alert" : undefined,
          },
          h("div", { className: "sk-scan-result-copy" },
            h("span", { className: "sk-scan-result-icon", "aria-hidden": "true" }, h(Icon, { name: outcome.state === "error" || retryOutcome ? "alert" : "check", size: 13 })),
            h("strong", null, outcome.workspaceTitle || t("全部工作区")), h("span", null, outcome.message || scanAnnounce),
            outcome.state === "done" && !outcome.cancelled ? h("small", null, t("新增 {0} · 更新 {1}", [outcome.newTasks || 0, outcome.updatedTasks || 0])) : null),
          h("div", { className: "sk-inline-actions" },
            retryOutcome && !outcome.retryOf ? h("button", { className: "sk-btn", type: "button", onClick: () => retry(outcome), disabled: scanBusy }, t("重试扫描")) : null,
            outcome.finishedAt && outcome.resultKind ? h("button", { className: "sk-btn", type: "button", onClick: viewScanTasks }, t("查看明细")) : null,
            h("button", { className: "sk-text", type: "button", onClick: () => setDismissedScan(outcome.startedAt) }, t("收起提示")))) : null,
    error
      ? h(
          "div",
          { className: "sk-banner", role: "alert" },
          h(Icon, { name: "alert", size: 13 }),
          h("span", { className: "grow" }, t("连接异常：{0}（看板显示上一次数据）", [error])),
          h("button", { type: "button", className: "sk-btn ghost sk-btn-tight", onClick: () => reload(false) }, t("重试")),
        )
      : null,
    h(
      "div",
      { className: cx("sk-slimbar", mode === "projects" && "is-project-view") },
      viewSwitch,
      taskView && !useInlineScopePills ? h(
            "span",
            { className: "sk-ws-picker" },
            h("select", { className: "sk-select sk-ws-select", "aria-label": t("按项目筛选"), title: t("按工作区或自建项目筛选"), value: scopeValue,
              onChange: (event) => selectScopeValue(event.target.value) },
              h("option", { value: "" }, t("全部范围")),
              workspaces.length ? h("optgroup", { label: t("工作区") }, includedWorkspaces
                .map((workspace) => h("option", { key: workspace.id, value: `ws:${workspace.id}` }, workspace.title))) : null,
              showProjectFilter ? h("optgroup", { label: t("自建项目") },
                projects.map((project) => h("option", { key: project.id, value: project.id }, project.name + (project.archived ? t("（已归档）") : ""))),
                h("option", { value: "__none" }, t("未归入自建项目"))) : null),
            h(Icon, { name: "chevronDown", size: 12, className: "sk-ws-caret" }),
          ) : null,
      openLocalSessions && !["projects", "maintenance"].includes(mode)
        ? h("button", { type: "button", className: "sk-slim-icon", onClick: openLocalSessions },
            scopedConnections.length ? t("查看本地会话") : t("本地工具")) : null,
      !["projects", "maintenance"].includes(mode) ? (!compactHeader
        ? h(OptionPills, {
            label: t("任务时间范围"),
            value: filters.activity,
            segmented: true,
            onChange: (activity) => setFilters((value) => ({ ...value, activity })),
            options: Object.entries(ACTIVITY_RANGES).map(([id, label]) => ({
              value: id,
              label,
              title: id === "recent" ? t("近期：最近 {0} 天", [settings.initialDays || DEFAULT_INITIAL_DAYS]) : undefined,
            })),
          })
        : h("select", { className: "sk-select sk-activity-picker", "aria-label": t("任务时间范围"),
            value: filters.activity, title: t("近期：最近 {0} 天", [settings.initialDays || DEFAULT_INITIAL_DAYS]),
            onChange: (event) => setFilters((value) => ({ ...value, activity: event.target.value })) },
            Object.entries(ACTIVITY_RANGES).map(([id, label]) => h("option", { key: id, value: id }, label)))) : null,
      taskView && sessionId ? h("button", { type: "button", className: "sk-slim-icon sk-session-scope", "aria-pressed": currentOnly,
        title: currentOnly ? t("当前会话，点击查看全部会话") : t("全部会话，点击仅看当前会话"),
        onClick: () => setCurrentOnly((value) => !value),
      }, currentOnly ? t("当前会话") : t("全部会话")) : null,
      taskView && visible.length !== tasks.length
        ? h("span", { className: "sk-count", title: t("筛选范围内 {0} 项，共 {1} 项", [visible.length, tasks.length]) }, `${visible.length} / ${tasks.length}`)
        : null,
      taskView && (runningCount || filters.running) ? h("button", { type: "button", className: cx("sk-slim-icon", "sk-running-filter", filters.running && "is-on"),
        "aria-pressed": filters.running, "aria-label": t("仅看运行中的任务（{0} 项）", [runningCount]),
        onClick: () => setFilters((value) => ({ ...value, running: !value.running })) }, h("span", { className: "sk-run-label" }, t("{0} 运行中", [runningCount]))) : null,
      taskView && h(
        "div",
        { className: "sk-filter-wrap", ref: filterRef },
        h(
          "button",
          {
            type: "button",
            className: cx("sk-slim-icon", activeFilterCount > 0 && "is-on"),
            "aria-expanded": filterOpen,
            "aria-controls": filterOpen ? filterPanelId : undefined,
            "aria-label": isNarrow ? t("搜索与筛选任务") : t("筛选任务"),
            onClick: () => setFilterOpen((value) => !value),
            title: isNarrow ? t("搜索与筛选任务") : t("筛选任务"),
          },
          h(Icon, { name: "filter", size: 14 }),
          isNarrow ? t("搜索与筛选") : t("筛选"),
          activeFilterCount > 0 ? h("span", { className: "sk-filter-count" }, activeFilterCount) : null,
        ),
        filterOpen
          ? h(
              "div",
              { className: "sk-filter-popover", id: filterPanelId, role: "group", "aria-label": t("筛选条件") },
              isNarrow ? searchField : null,
              filters.project && includedWorkspaces.length > 0 ? h("label", { className: "sk-field" }, t("工作区"), workspaceSelect("sk-select")) : null,
              h(
                "div",
                { className: "sk-filter-row" },
                h("div", { className: "sk-filter-label" }, t("优先级")),
                h(
                  "div",
                  { className: "sk-filter-chips" },
                  h("button", { type: "button", "aria-pressed": !filters.priority, className: cx("sk-chip", !filters.priority && "on"), onClick: () => setFilters((value) => ({ ...value, priority: "" })) }, t("全部")),
                  PRIORITY_ORDER.map((priority) =>
                    h(
                      "button",
                      { key: priority, type: "button", "aria-pressed": filters.priority === priority, className: cx("sk-chip", filters.priority === priority && "on"), onClick: () => setFilters((value) => ({ ...value, priority: value.priority === priority ? "" : priority })) },
                      priority,
                    ),
                  ),
                ),
              ),
              h(
                "div",
                { className: "sk-filter-row" },
                h("div", { className: "sk-filter-label" }, t("建卡方式")),
                h(
                  "div",
                  { className: "sk-filter-chips" },
                  h("button", { type: "button", "aria-pressed": !filters.source, className: cx("sk-chip", !filters.source && "on"), onClick: () => setFilters((value) => ({ ...value, source: "" })) }, t("全部")),
                  h("button", { type: "button", "aria-pressed": filters.source === "ai", className: cx("sk-chip", filters.source === "ai" && "on"), onClick: () => setFilters((value) => ({ ...value, source: value.source === "ai" ? "" : "ai" })) }, t("自动建卡")),
                  h("button", { type: "button", "aria-pressed": filters.source === "manual", className: cx("sk-chip", filters.source === "manual" && "on"), onClick: () => setFilters((value) => ({ ...value, source: value.source === "manual" ? "" : "manual" })) }, t("手动")),
                ),
              ),
              tags.length
                ? h(
                    "div",
                    { className: "sk-filter-row" },
                    h("div", { className: "sk-filter-label" }, t("标签")),
                    tags.length <= 10
                      ? h(OptionPills, {
                          label: t("按标签筛选"),
                          value: filters.tag,
                          compact: true,
                          onChange: (tag) => setFilters((value) => ({ ...value, tag: value.tag === tag ? "" : tag })),
                          options: [{ value: "", label: t("全部") }, ...tags.map((tag) => ({ value: tag, label: tag }))],
                        })
                      : h(
                          "select",
                          { className: "sk-select sk-select-full", "aria-label": t("按标签筛选"), value: filters.tag, onChange: (event) => setFilters((value) => ({ ...value, tag: event.target.value })) },
                          h("option", { value: "" }, t("全部标签")),
                          tags.map((tag) => h("option", { key: tag, value: tag }, tag)),
                        ),
                  )
                : null,
              h(
                "div",
                { className: "sk-filter-foot" },
                h(
                  "button",
                  { type: "button", "aria-pressed": filters.showArchived, className: cx("sk-chip", filters.showArchived && "on"), onClick: () => setFilters((value) => ({ ...value, showArchived: !value.showArchived })) },
                  t("含归档"),
                ),
                hasTaskFilters ? h("button", { type: "button", className: "sk-clear", onClick: clearFilters }, t("清空筛选")) : null,
                h("button", { type: "button", className: "sk-btn", onClick: closeFilters }, t("完成")),
              ),
            )
          : null,
      ),
    ),
    useInlineScopePills ? h("div", { className: "sk-scope-bar" },
      h("span", { className: "sk-scope-bar-label" }, t("范围")),
      h(OptionPills, {
        label: t("按项目筛选"),
        value: scopeValue,
        compact: true,
        onChange: selectScopeValue,
        options: inlineScopeOptions,
      })) : null,
    activeFilterPills.length > 0 && !["projects", "maintenance"].includes(mode) ? h("div", { className: "sk-active-filters", role: "region", "aria-label": t("已启用筛选") },
      activeFilterPills.map((pill) => h("button", { key: pill.key, type: "button", className: "sk-filter-pill", onClick: pill.clear, title: t("移除筛选：{0}", [pill.label]) },
        pill.label, h(Icon, { name: "close", size: 11 }))),
      h("button", { type: "button", className: "sk-clear", onClick: clearFilters }, t("清空筛选"))) : null,
    showProjectOverview ? h("details", {
      className: "sk-project-fold",
      open: projectHomeOpen,
      onToggle: (event) => {
        const nextOpen = Boolean(event.currentTarget.open);
        if (nextOpen !== projectHomeOpen) setProjectHomeExpanded(nextOpen);
      },
    },
      h("summary", { className: "sk-project-strip" },
        h(Icon, { name: "chevron", size: 12, className: "sk-project-strip-chevron" }),
        h("span", { className: "sk-project-strip-meta" },
          h("strong", null, t("{0} 项未完成 · {1} 项完成", [projectStripTotal.open, projectStripTotal.done])),
          projectStripSummary.running ? h("span", { className: "sk-run-label" }, t("{0} 项运行中", [projectStripSummary.running])) : null,
          projectStripTools.length ? h("span", { className: "sk-project-strip-tools" },
            projectStripTools.map((label) => h("span", { key: label, className: "sk-project-tool-tag" }, label))) : null),
        h("span", { className: "sk-project-strip-actions", onClick: (event) => event.stopPropagation() },
          scanWorkspace ? h("button", { type: "button", className: "sk-btn", disabled: scanBusy || scanRunning, title: t("扫描 DSH 并刷新外部工具"),
            onClick: () => startScan("incremental", scanWorkspace) }, t("扫描此工作区")) : null,
          projectStripSummary.attention.length ? h("button", { type: "button", className: "sk-btn primary",
            onClick: () => openScope(selectedProject ? { project: selectedProject.id } : { workspace: selectedWorkspace.id }, "attention", "recent") },
            t("{0} 项待处理", [projectStripSummary.attention.length])) : null,
          !useInlineScopePills ? h("button", { type: "button", className: "sk-btn ghost", onClick: clearScope, title: t("返回全部范围") }, t("全部范围")) : null),
        h("span", { className: "sk-project-strip-toggle" }, projectHomeOpen ? t("收起") : t("展开项目概览"))),
      h("div", { className: cx("sk-project-home", visibleConnections.length && "has-activity") },
        h(ProjectOverview, { name: selectedProject?.name || selectedWorkspace?.title, tasks: projectTasks, allTasks: projectAllTasks, signals, settings, aiRoute,
          workspace: boundWorkspace, onOpen: (id) => openTaskDrawer(id, false), onScan: scanWorkspace ? () => startScan("incremental", scanWorkspace) : null, scanBusy: scanBusy || scanRunning,
          onClearScope: useInlineScopePills ? null : clearScope,
          onAiSettings: () => setSettingsOpen(true), onHistory: () => {
            openScope(selectedProject ? { project: selectedProject.id } : { workspace: selectedWorkspace.id }, "list", "history");
            setListPreset("open");
          },
          onAttention: () => openScope(selectedProject ? { project:selectedProject.id } : { workspace:selectedWorkspace.id }, "attention", "recent") }),
        visibleConnections.length ? h(ProjectActivity, { key:discoveryScope, scope:discoveryScope, connections:visibleConnections,
          tasks, onSource:setLocalScope, onTask:setDrawerId, onManage:openLocalSessions, pushToast,
          onCreated: async (task) => {
            await reload(true);
            setFilters((value) => {
              const { project, workspace, activity } = value;
              if (project !== filters.project || workspace !== filters.workspace) return value;
              return { ...EMPTY_FILTERS, project, workspace, activity: activity === "history" ? "recent" : activity };
            });
            setSideStatus(statusOf(task));
          } }) : null,
        discoveryDirectories.length ? h(ProjectSuggestions, { key: discoveryScope,
          scope:discoveryScope, directories:discoveryDirectories, connections:knownConnections, reload:() => reload(true), onManage:openLocalSessions }) : null)) : null,
    toolOptions.length > 1 && !["projects", "maintenance"].includes(mode) ? h("div", {
      className: "sk-tools-row", role: "group", "aria-label": t("按工具筛选"),
    }, h("span", { className: "sk-tool-caption" }, t("工具 · 可多选")),
    h("button", { type: "button", "aria-pressed": !filters.tools.length,
      onClick: () => setFilters((value) => ({ ...value, tools: [] })) }, t("全部工具")),
    toolOptions.map((key) => h("button", { key, type: "button", "aria-pressed": filters.tools.includes(key),
      onClick: () => setFilters((value) => ({ ...value, tools: value.tools.includes(key)
        ? value.tools.filter((id) => id !== key) : [...value.tools, key] })) }, toolNameOf(key)))) : null,
    liveApprovals.actionable.length > 0
      ? h("div", { className: "sk-approval-banner", role: "region", "aria-label": t("待审批权限请求") },
          h("span", { className: "sk-approval-dot", "aria-hidden": "true" }),
          h("div", { className: "sk-approval-banner-text" },
            h("strong", null, t("{0} 项待审批", [liveApprovals.actionable.length])),
            h("span", { className: "sk-approval-banner-preview", title: liveApprovals.actionable[0].headline || liveApprovals.actionable[0].title },
              [liveApprovals.actionable[0].taskTitle || liveApprovals.actionable[0].title,
                liveApprovals.actionable[0].toolName || liveApprovals.actionable[0].subject?.name,
                liveApprovals.actionable[0].headline].filter(Boolean).join(" · "))),
          h("div", { className: "sk-approval-banner-actions" },
            liveApprovals.actionable.length === 1
              ? h("button", { type: "button", className: "sk-btn ghost", onClick: () => openAttentionSession(liveApprovals.actionable[0].id) }, t("打开会话"))
              : null,
            h("button", { type: "button", className: "sk-btn primary", onClick: () => setApprovalKey(liveApprovals.actionable[0].key) }, t("立即审批"))))
      : null,
    data.storage?.writable === false
      ? h("div", { className: "sk-board-notice", role: "alert" }, data.storage.requiresRestart
        ? t("无法读取看板存储，请检查后重启 DSH") : t("看板存储暂不可写"),
          h("button", { type: "button", className: "sk-btn", onClick: () => setMode("maintenance") }, t("查看维护")))
      : null,
    selectedProject?.archived && mode !== "projects"
      ? h("div", { className: "sk-board-notice" }, t("此项目已归档"),
          h("button", { type: "button", className: "sk-btn", onClick: () => setProjectEditor(selectedProject.id) }, t("编辑项目")))
      : null,
    sessionId && liveHandoff?.targetId === sessionId
      ? h("div", { className: "sk-board-notice" }, t("继续任务 · {0}", [liveHandoff.title]),
          h("button", { type: "button", className: "sk-btn", onClick: attachHandoff }, t("关联当前会话")),
          h("button", { type: "button", className: "sk-text", onClick: () => { pendingHandoff = null; setHandoffTick((value) => value + 1); } }, t("关闭")))
      : null,
    mode === "projects"
      ? h(ProjectsView, { onScan: !tasks.length ? () => startScan("incremental") : null, scanBusy:scanBusy || scanRunning, onSources: surface === "side" ? null : setLocalScope, connections: data?.localSources, projects, workspaces, tasks, historicalIds, signals, onOpen: openProject, onWorkspace: openWorkspaceProject, onNew: () => setProjectEditor("new"),
          onEdit: setProjectEditor, today: localDateKey(Date.now()) })
      : mode === "maintenance"
      ? h(MaintenanceView, { data, reload, pushToast, startScan, onScanDetails: setScanDetailsAt, onBack: () => setMode(previousView.current), backLabel: t("返回{0}", [VIEW_MODES[previousView.current]]) })
      : mode === "timeline"
        ? h(TimelineView, { key: `${scopeValue}:${filters.activity}`, tasks: filteredTasks, range: filters.activity, tools: filters.tools, cutoff,
            title: selectedProject?.name || selectedWorkspace?.title, onAllTime: filters.activity === "all" ? null : widenTimeRange, onClearFilters: hasTaskFilters ? clearFilters : null, onOpen: (id) => openTaskDrawer(id, false), onSession: openAttentionSession })
      : mode === "artifacts"
        ? h(ArtifactsView, { tasks: visible, emptyAction: hasTaskFilters || hiddenByTime ? emptyAction : null, tools: filters.tools, host, desktopFiles, pushToast, onOpen: (id) => openTaskDrawer(id, false) })
        : mode !== "board"
          ? h(TaskCollection, { key: mode, mode, listGroup, onListGroup: setListGroup, tasks: visible, collection, projects, signals, unlinkedPending: scopedUnlinkedPending,
              onOpen: (id) => openTaskDrawer(id, false), onAccept: acceptTaskQuick, onContinue: (task, purpose) => setQuickContinue({ id: task.id, purpose }), onPreviewArtifact: previewTaskArtifact, onSetDueDate: setTaskDueDate,
              taskActions, openSession: openAttentionSession, reload, pushToast,
              preset: mode === "list" ? listPreset : "", onPreset: setListPreset,
              onOrganizeReview: () => { setListGroup("flat"); setListPreset("review"); setMode("list"); },
              emptyText, onClear: emptyAction?.run, clearLabel: emptyAction?.label })
    : !visible.length && openLocalSessions && !(sessionId && currentOnly) && (scopedConnections.length || historyCount)
      ? h("div", { className: "sk-board-v3" }, h("div", { className: "sk-empty-v3 sk-project-empty" },
          h("strong", null, filters.activity === "recent" ? t("此项目近期没有匹配的任务") : t("没有匹配的任务")),
          visibleConnections.length ? h("p", null, t("需要跟踪的会话可以从上方动态建为待办。")) : null,
          h("div", { className: "sk-inline-actions" },
            visibleConnections.length ? h("button", { type: "button", className: "sk-btn", onClick: () => openNewTask("backlog") }, t("新建项目任务")) :
              scopedConnections.length ? h("button", { type: "button", className: "sk-btn", onClick: openLocalSessions }, t("查看本地会话")) : null,
            hasTaskFilters ? h("button", { type: "button", className: "sk-text", onClick: clearFilters }, t("清空筛选")) : null,
            hiddenByTime ? h("button", { type: "button", className: "sk-btn", onClick: emptyAction.run }, emptyAction.label) : null)))
    : emptyProject && visible.length === 0 && !hasTaskFilters && !(sessionId && currentOnly)
      ? h("div", { className: "sk-empty-v3" }, t("项目还没有任务。"),
          h("button", { type: "button", className: "sk-btn", onClick: () => openNewTask("backlog") }, t("新建项目任务")),
          tasks.some((task) => !task.projectId && !task.archived) ?
            h("button", { type: "button", className: "sk-text", onClick: () => openProject("__none", "list") }, t("查看未归属任务")) : null)
    : visible.length === 0 && (tasks.length > 0 || hasTaskFilters || (sessionId && currentOnly))
      ? h(
          "div",
          { className: "sk-board-v3" },
          h(
            "div",
            { className: "sk-empty-v3" },
            emptyText,
            emptyAction ? h("button", { type: "button", className: "sk-text", onClick: emptyAction.run }, emptyAction.label) : null,
          ),
        )
      : tasks.length === 0
        ? scanRunning ? h(BoardSkeleton, { narrow: isNarrow, scanning: true }) : h(
            "div", { className: "sk-start" },
            h("section", { className: "sk-start-card" },
              h("span", { className: "sk-start-icon", "aria-hidden": "true" }, h(Icon, { name: "board", size: 20 })),
              h("h2", null, t("看板还没有任务")),
              h("p", null, scanFoundNothing ? t("本次扫描没有找到可建卡的会话。") :
                t("扫描近期 DSH 会话来整理任务，也可以手动建卡。")),
              h("div", { className: "sk-start-actions" },
                data.storage?.writable !== false && !retryScan
                  ? h("button", { type: "button", className: "sk-btn primary", disabled: scanBusy, onClick: () => startScan("incremental", scanWorkspace) },
                      h(Icon, { name: "refresh", size: 14 }), t("扫描近期会话")) : null,
                data.storage?.writable !== false && !selectedProject?.archived
                  ? h("button", { type: "button", className: cx("sk-btn", retryScan && "primary"), onClick: () => openNewTask("backlog") },
                      h(Icon, { name: "plus", size: 14 }), t("新建任务")) : null),
              surface === "page" && !scopeValue
                ? h("button", { type: "button", className: "sk-text sk-start-projects", onClick: () => setMode("projects") }, t("从项目连接本地工具")) : null))
        : isNarrow
          ? h(NarrowBoard, {
              status: sideStatus,
              setStatus: setSideStatus,
              byStatus,
              signals,
              highlights: taskHighlights,
              pageKey,
              onOpen: (id) => openTaskDrawer(id, false),
              onApprove: setApprovalKey,
              onAccept: acceptTaskQuick,
              taskActions,
              onAdd: selectedProject?.archived ? null : openNewTask,
              draggingId,
              onDragStart: setDraggingId,
              onDragEnd: () => setDraggingId(null),
            })
          : h(
              "div",
              { className: cx("sk-board-v3", doneCollapsed && "is-done-collapsed"), style: boardColTemplate ? { "--sk-col-tpl": boardColTemplate } : undefined },
              STATUS_ORDER.map((status) =>
                h(Column, {
                  key: `${scopeValue}:${filters.workspace}:${sessionId || ""}:${currentOnly}:${status}`,
                  status,
                  tasks: byStatus[status] || [],
                  signals,
                  highlights: taskHighlights,
                  onOpen: (id) => openTaskDrawer(id, false),
                  onApprove: setApprovalKey,
                  onAccept: acceptTaskQuick,
                  taskActions,
                  pageKey,
                  collapsed: status === "done" && doneCollapsed,
                  onToggle: status === "done" ? () => setDoneCollapsed((value) => !value) : null,
                  onAdd: selectedProject?.archived ? null : openNewTask,
                  onQuickCreate: selectedProject?.archived ? null : quickCreateTask,
                  onDropTask: (id, targetStatus) => moveTask(id, targetStatus),
                  draggingId,
                  onDragStart: setDraggingId,
                  onDragEnd: () => setDraggingId(null),
                }),
              ),
            ),
    menuTask ? h(QuickMenu, { anchor: quickTask.anchor, items: taskMenuItems(menuTask), label: t("任务操作：{0}", [menuTask.title]), onClose: () => { setQuickTask(null); setConfirmMenuDeleteId(""); } }) : null,
    quickContinueTask ? h(ContinueTaskModal, {
      task: quickContinueTask,
      initialTarget: "session",
      initialPurpose: quickContinue.purpose || "continue",
      ctxProps,
      workspaces,
      pushToast,
      onDone: () => { setQuickContinue(null); void reload(true); },
      onClose: () => setQuickContinue(null),
    }) : null,
    approvalKey !== null && liveApprovals.actionable.length > 0
      ? h(ApprovalModal, {
          items: liveApprovals.actionable,
          initialKey: approvalKey,
          openSession: openAttentionSession,
          pushToast,
          onClose: () => setApprovalKey(null),
        })
      : null,
    scanDetailsAt ? h(ScanDetails, { key: scanDetailsAt, startedAt: scanDetailsAt, tasks: taskIndex, busy: scan.state === "running",
      onClose: () => setScanDetailsAt(null), onRetry: retryFailedSessions, openSession: openAttentionSession,
      onTask: (id) => { setScanDetailsAt(null); openTaskDrawer(id, false); },
      onList: (ids) => { openScope({}, "list", "all"); setFilters((value) => ({ ...value, showArchived: true }));
        setListPreset(""); setScanTaskIds(new Set(ids)); setScanDetailsAt(null); },
    }) : null,
    drawerTask
      ? h(TaskDrawer, { key: `${drawerTask.id}:${drawerInitialEdit ? "edit" : "view"}`, task: drawerTask, signal: signals.get(drawerTask.id), tasks, workspaces, projects,
          onOpenTask: (id) => openTaskDrawer(id, false), prevTaskId: prevDrawerTaskId, nextTaskId: nextDrawerTaskId, initialEditing: drawerInitialEdit,
          ctxProps, settings, desktopFiles,
          onClose: closeTaskDrawer, onChanged: () => reload(true),
          onAskChat: (task) => openChat({ reference: taskChatReference(task) }), pushToast })
      : null,
    ideasOpen ? h(IdeaPad, { ideas, draft: ideaDraft, setDraft: setIdeaDraft, returnFocus: ideaTrigger, blocked: Boolean(promotionIdea),
      onClose: () => setIdeasOpen(false), onPromote: setPromotionIdea, reload, pushToast }) : null,
    newTaskDraft || promotionIdea
      ? h(NewTaskModal, { defaultStatus: newTaskDraft?.status, defaultTitle: newTaskDraft?.title, workspaces, projects, idea: promotionIdea,
          defaultProjectId: selectedProject && !selectedProject.archived ? selectedProject.id : "",
          defaultWorkspaceId: filters.workspace || scanWorkspace || "",
          sessionId: currentOnly ? sessionId : null,
          onClose: () => { setNewTaskDraft(null); setPromotionIdea(null); }, onCreate: async (task) => {
            newTaskDraft?.afterCreate?.();
            if (isNarrow && task) setSideStatus(statusOf(task));
            setNewTaskDraft(null);
            setPromotionIdea(null);
            await reload(true);
          }, pushToast })
      : null,
    localScope ? h(LocalSourcesDialog, { initial: localScope, connections: data?.localSources || [], projects, workspaces, tasks, onChanged: () => reload(true),
      onBoard: (scope) => { setLocalScope(null); if (scope.startsWith("ws:")) openWorkspaceProject(scope.slice(3), "board"); else openProject(scope.slice(8), "board"); },
      onClose: () => setLocalScope(null), onOpen: (id) => { setLocalScope(null); setDrawerId(id); } }) : null,
    projectEditor && (projectEditor === "new" || projects.some((project) => project.id === projectEditor))
      ? h(ProjectModal, { key: projectEditor, project: projects.find((project) => project.id === projectEditor), workspaces,
          onClose: () => setProjectEditor(null),
          onChanged: () => reload(true),
          onSave: async () => { setProjectEditor(null); pushToast(t("项目已保存"), "info"); await reload(true); } })
      : null,
    chatOpen ? h(QuickChat, { key: chatToken, route: aiRoute, modelOpen, onModel: openModel, host, sessionId, seed: chatSeed, pushToast,
      workspaceId: quickCapturePayload("", tasks, sessionId).workspaceId || filters.workspace || undefined,
      onClose: () => { setChatOpen(false); setChatSeed(null); } }) : null,
    settingsOpen
      ? h(SettingsModal, {
          settings,
          route: aiRoute,
          modelOpen,
          onModel: openModel,
          workspaces,
          prefs,
          usage,
          onPrefsChange: updatePrefs,
          onClose: () => setSettingsOpen(false),
          onSave: async () => { setSettingsOpen(false); await reload(true); },
          onMaintenance: () => { setSettingsOpen(false); setMode("maintenance"); },
          pushToast,
        })
      : null,
    modelOpen ? h(ModelModal, { settings, returnFocus: modelTriggerRef, onClose: () => setModelOpen(false),
      onSave: ({ settings, aiRoute }) => {
        setData((current) => current ? { ...current, settings, aiRoute } : current);
        setModelOpen(false);
        pushToast(t("已切换模型"), "info");
        void reload(true);
      } }) : null,
    h(
      "div",
      { className: "sk-toasts", role: "status", "aria-live": "polite", "aria-atomic": "false" },
      toasts.map((toast) => h("div", { key: toast.id, className: cx("sk-toast", toast.tone === "error" && "error") }, toast.text)),
    ),
  );
}
