function ProjectOverview({ name, tasks, allTasks = tasks, signals, settings, aiRoute, workspace, onOpen, onAttention, onHistory, onAiSettings, onScan, onClearScope, scanBusy }) {
  const summary = projectSnapshot(tasks, signals);
  const total = projectSnapshot(allTasks, new Map());
  const historicalOpen = total.open - summary.open;
  const dsh = Boolean(workspace || tasks.some((task) => taskTools(task).includes("dsh")));
  const attention = summary.attention;
  const aiSummaryText = [
    summary.llm ? t("AI 研判 {0} 项", [summary.llm]) : "",
    summary.rules ? t("规则整理 {0} 项", [summary.rules]) : "",
    summary.analyzedAt ? t("最近研判 {0}", [relTime(summary.analyzedAt)]) : t("暂无研判结果"),
  ].filter(Boolean).join(" · ");
  return h("section", { className: "sk-project-overview sk-overview-compact", "aria-label": t("项目概览") },
    h("div", { className: "sk-overview-row" },
      h("h2", null, name),
      h("span", { className: "sk-overview-summary" },
        [
          t("{0} 项未完成 · {1} 项完成", [total.open, total.done]),
          summary.running ? t("{0} 项运行中", [summary.running]) : "",
          dsh ? aiSummaryText : "",
        ].filter(Boolean).join(" · "),
        historicalOpen > 0 && onHistory ? h("button", { type: "button", className: "sk-text sk-link-text", onClick: onHistory },
          t("查看历史未完成任务（{0}）", [historicalOpen])) : null,
        dsh && settings.aiEnabled === false && onAiSettings ? h("button", { type: "button", className: "sk-text sk-link-text", onClick: onAiSettings }, t("配置联网研判")) : null),
      h("div", { className: "sk-inline-actions sk-overview-actions-bar" },
        onScan ? h("button", { type: "button", className: "sk-btn", disabled: scanBusy, onClick: onScan }, t("扫描此工作区")) : null,
        attention.length ? h("button", { type: "button", className: "sk-btn primary", onClick: onAttention },
          t("{0} 项待处理", [attention.length])) : null,
        onClearScope ? h("button", { type: "button", className: "sk-btn ghost", onClick: onClearScope, title: t("返回全部范围") }, t("全部范围")) : null)),
    attention.length || (dsh && (settings.aiEnabled === false || aiRoute?.ok === false))
      ? h("details", { className: "sk-overview-detail" },
          h("summary", { className: "sk-note-tiny sk-clickable-summary" },
            attention.length ? t("展开待处理摘要（{0}）", [attention.length]) : t("研判详情")),
          dsh && (settings.aiEnabled === false || aiRoute?.ok === false) ? h("div", { className: "sk-overview-ai" },
            h("strong", null, t("DSH 自动研判")),
            settings.aiEnabled === false ? h("small", null, t("本地规则模式")) : h("small", { title: aiRoute.message }, t("当前使用本地规则"))) : null,
          attention.length ? h("ul", { className: "sk-overview-items" }, attention.slice(0, 2).map(({ task, signal }) =>
            h("li", { key: task.id },
              h("button", { type: "button", className: "sk-text", onClick: () => onOpen(task.id) },
                h("span", null, task.title), h("small", null, [signal.label, signal.text].filter(Boolean).join(" · ")))))) : null) : null);
}

// One visible scope owns one in-flight read or one retry timer. The command can
// abort its fetch; retaining the generation guard also covers late host replies.
function useProjectActivity(scope, connections) {
  const key = JSON.stringify([scope, connections.map(({ tool, directory, ignored }) => [tool, directory, ignored])]);
  const [snapshot, setSnapshot] = React.useState(null);
  const feed = React.useRef(null);
  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const doc = typeof document === "undefined" ? null : document;
    const interval = 60_000;
    let timer = null, delay = interval, reading = false, forcing = false, forceNext = false;
    const clearTimer = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };
    const read = async () => {
      if (signal.aborted || doc?.hidden || reading) return;
      clearTimer();
      reading = true;
      forcing = forceNext;
      forceNext = false;
      try {
        const { data } = await command("source.activity", { scope, refresh: forcing }, signal);
        if (!signal.aborted && !forceNext) {
          setSnapshot({ key, data, error: "" });
          delay = interval;
        }
      } catch (error) {
        if (!signal.aborted && !forceNext) {
          setSnapshot((previous) => ({ key, data: previous?.key === key ? previous.data : null, error: error.message }));
          delay = Math.min(delay * 2, 300_000);
        }
      } finally {
        reading = false;
        forcing = false;
        if (!signal.aborted && !doc?.hidden) {
          if (forceNext) void read();
          else timer = setTimeout(() => { timer = null; void read(); }, delay);
        }
      }
    };
    const onVisibility = () => {
      clearTimer();
      if (!doc?.hidden) void read(); // Join an in-flight read instead of starting a second loop.
    };
    feed.current = { key, refresh() {
      if (forcing || signal.aborted) return;
      forceNext = true; // An explicit retry during a normal read needs exactly one fresh result.
      void read();
    } };
    doc?.addEventListener("visibilitychange", onVisibility);
    void read();
    return () => {
      controller.abort();
      clearTimer();
      doc?.removeEventListener("visibilitychange", onVisibility);
      feed.current = null;
    };
  }, [scope, key]);
  const current = snapshot?.key === key ? snapshot : null;
  return {
    activity: current?.data ?? null,
    unavailable: current?.error || "",
    refresh: () => { if (feed.current?.key === key) feed.current.refresh(); },
  };
}

function ProjectActivity({ scope, connections, tasks, onSource, onTask, onManage, onCreated, pushToast }) {
  const { activity, unavailable, refresh } = useProjectActivity(scope, connections);
  const [expanded, setExpanded] = React.useState(false);
  const [busy, setBusy] = React.useState("");
  const canLink = tasks.some((task) => !task.archived && (scope.startsWith("ws:")
    ? scope === "ws:" + task.workspaceId : scope === "project:" + task.projectId));
  const owners = new Map();
  for (const task of tasks) {
    for (const ref of task.externalRefs || []) owners.set(ref.tool + ":" + ref.nativeId, task);
  }
  // A connection may be removed in a different window while this panel has rows.
  const activeConnections = new Set(connections.map(({ tool, directory }) => JSON.stringify([tool, directory])));
  const rows = (activity?.rows || []).filter((r) => activeConnections.has(JSON.stringify([r.tool, r.directory])));
  const tools = [...new Set(connections.map((c) => toolNameOf(c.tool)))];
  async function create(row, key) {
    if (busy) return;
    setBusy(key);
    try {
      const { data:task } = await command("source.apply", { token: row.token, nativeId: row.nativeId, action: "create" });
      await onCreated(task);
      pushToast(t("已加入项目看板"), "info");
    } catch (error) {
      pushToast(error.message, "error");
      if (error.status === 409) refresh();
    } finally { setBusy(""); }
  }
  return h("section", { className: "sk-project-activity", "aria-label": t("其他工具动态") },
    h("div", { className: "sk-overview-heading" },
      h("div", null, h("h3", null, t("其他工具动态")), h("p", null, tools.join(" · "))),
      h("button", { type: "button", className: "sk-text", onClick: onManage }, t("查看全部会话"))),
    !activity && !unavailable ? h("p", { className: "sub", role: "status" }, t("正在读取本地会话…")) : null,
    activity && !rows.length && !activity.errors?.length ? h("p", { className: "sub" }, t("已接入的工具近 7 天没有可显示的会话。")) : null,
    rows.length ? h("ul", { className: "sk-overview-items sk-overview-session-list" }, rows.slice(0, expanded ? rows.length : 3).map((row) => {
      const key = row.tool + ":" + row.nativeId;
      const owner = owners.get(key);
      const pick = (link) => onSource({ scope, directory: row.directory, tool: row.tool, nativeId: row.nativeId, link });
      return h("li", { key },
        h("button", { type: "button", className: "sk-text", onClick: () => owner ? onTask(owner.id) : pick(false) },
          h("span", null, row.title),
          h("small", null, [toolNameOf(row.tool), relTime(row.at), owner ? t("已关联") : ""].filter(Boolean).join(" · "))),
        owner ? null : h("div", { className: "sk-inline-actions" },
          h("button", { type: "button", className: "sk-btn", disabled: Boolean(busy), onClick: () => create(row, key) }, busy === key ? t("处理中…") : t("建为待办")),
          canLink ? h("button", { type: "button", className: "sk-text", onClick: () => pick(true) }, t("关联任务")) : null));
    })) : null,
    rows.length > 3 ? h("button", { type: "button", className: "sk-text", "aria-expanded": expanded,
      onClick: () => setExpanded((value) => !value) }, expanded ? t("收起动态") : t("展开近期动态")) : null,
    unavailable || activity?.errors?.length ? h("details", null, h("summary", null, t("部分工具未能检查")),
      unavailable ? h("p", null, unavailable) : activity.errors.map((item) =>
        h("p", { key: item.tool + ":" + item.directory }, toolNameOf(item.tool), " · ", item.error)),
      h("button", { type: "button", className: "sk-btn", onClick: refresh }, t("刷新来源"))) : null);
}

function ProjectSuggestions({ scope, directories, connections, reload, onManage }) {
  const [open, setOpen] = React.useState(false);
  const [preferred, setDirectory] = React.useState(directories[0]);
  const directory = directories.find((dir) => dir === preferred) ||
    directories.find((dir) => sourceDirectoryKey(dir) === sourceDirectoryKey(preferred)) || directories[0];
  const directoryKey = sourceDirectoryKey(directory);
  const [auto, toggleDiscovery] = useProjectDiscovery();
  const [autoSyncOnConnect, setAutoSyncOnConnect] = React.useState(true);
  const [snapshot, setSnapshot] = React.useState(null);
  // Every visit owns its reads, writes and offers, even for A → B → A.
  // Polling the same scope/folder or adding a different folder preserves it.
  const visit = React.useMemo(() => ({ live: false, read: null, writing: false, offer: null }), [scope, directoryKey]);
  const { result = null, checked = [], busy = "", error = "" } = snapshot?.visit === visit ? snapshot : {};
  const selectorFocused = React.useRef(false), findButton = React.useRef(null);
  React.useLayoutEffect(() => {
    if (preferred !== directory) setDirectory(directory);
    if (directories.length === 1 && selectorFocused.current) {
      selectorFocused.current = false;
      const button = findButton.current;
      if (button && button.ownerDocument.activeElement === button.ownerDocument.body) button.focus();
    }
  }, [preferred, directory, directories.length]);
  React.useLayoutEffect(() => {
    visit.live = true;
    return () => {
      visit.live = false; visit.offer = null;
      visit.read?.abort(); visit.read = null;
    };
  }, [visit]);
  function update(change) {
    if (!visit.live) return;
    setSnapshot((previous) => {
      if (!visit.live) return previous;
      const current = previous?.visit === visit ? previous : { visit };
      return { ...current, ...(typeof change === "function" ? change(current) : change) };
    });
  }
  const dismissKey = JSON.stringify(["sk:dismiss-source-suggestions", scope, directory]);
  async function find(refresh) {
    if (!visit.live || visit.writing || !directory) return;
    visit.read?.abort();
    const read = visit.read = new AbortController();
    const current = () => visit.live && visit.read === read && !read.signal.aborted;
    visit.offer = null;
    update({ busy: "find", error: "", checked: [], result: null });
    try {
      const { data } = await command("source.suggest", { scope, directory, refresh }, read.signal);
      if (current() && (refresh || data.tools.length || data.errors.length)) {
        visit.offer = data;
        update({ result: data, checked: data.tools || [] });
      }
    } catch (cause) { if (current()) update({ error: cause.message }); }
    finally { if (current()) { visit.read = null; update({ busy: "" }); } }
  }
  React.useEffect(() => {
    let dismissed = false;
    try { dismissed = sessionStorage.getItem(dismissKey) === "1"; } catch { /* optional */ }
    if (auto && !dismissed && !visit.offer) void find(false);
  }, [visit, auto]);
  const available = (result?.tools || []).filter((tool) => !connections.some((c) =>
    c.scope === scope && sourceDirectoryKey(c.directory) === directoryKey && c.tool === tool));
  const selected = checked.filter((tool) => available.includes(tool));
  async function connect() {
    if (!visit.live || visit.read || visit.writing || !selected.length || !result?.token || visit.offer !== result) return;
    visit.writing = true;
    update({ busy: "connect", error: "" });
    try {
      await command("source.connectSuggested", { token: result.token, tools: selected, autoRefresh: autoSyncOnConnect });
      if (!visit.live) return;
      visit.offer = null;
      update({ result: null, checked: [] }); setOpen(false);
      await reload();
    } catch (cause) { update({ error: cause.message }); }
    finally { visit.writing = false; update({ busy: "" }); }
  }
  const connectedHere = connections.filter((c) => c.scope === scope && sourceDirectoryKey(c.directory) === directoryKey);
  async function setVisible(connection, enabled) {
    if (!visit.live || visit.read || visit.writing) return;
    visit.writing = true;
    update({ busy: "settings", error: "" });
    try {
      await command("source.pause", { scope, tool: connection.tool, directory: connection.directory, paused: !enabled });
      if (visit.live) await reload();
    } catch (cause) { update({ error: cause.message }); }
    finally { visit.writing = false; update({ busy: "" }); }
  }
  function dismiss() {
    if (!visit.live || visit.read || visit.writing) return;
    try { sessionStorage.setItem(dismissKey, "1"); } catch { /* optional */ }
    visit.offer = null;
    update({ result: null, error: "", checked: [] }); setOpen(false);
  }
  return h("details", { open, onToggle: (e) => setOpen(e.currentTarget.open),
    className: "sk-project-discovery", "aria-label": t("同目录工具") },
    h("summary", null, available.length ? t("可接入 {0}", [available.map((tool) => toolNameOf(tool)).join(" · ")]) : t("工具来源设置")),
    h("div", { className: "sk-discovery-head" },
      h("button", { type:"button", className:"sk-btn", onClick: onManage }, t("管理连接")),
      h("button", { type:"button", className:"sk-btn", ref:findButton, disabled:!!busy, onClick:() => find(true) },
        busy === "find" ? t("正在查找…") : result ? t("重新查找") : t("查找同目录工具")),
      directories.length > 1 ? h("select", { className:"sk-select", value:directory, disabled:!!busy,
        "aria-label":t("项目目录"), onFocus:() => { selectorFocused.current = true; }, onBlur:() => { selectorFocused.current = false; },
        onChange:(e) => setDirectory(e.target.value) },
        directories.map((dir) => h("option",{key:dir,value:dir},dir))) : h("small", { className:"sk-discovery-directory", title:directory },directory),
      h("label", null, h("input", { type:"checkbox", checked:auto, disabled:!!busy, onChange:(e) => {
        const enabled = e.target.checked;
        try { if (enabled) sessionStorage.removeItem(dismissKey); } catch { /* optional */ }
        toggleDiscovery(enabled);
      } }), t("自动发现同目录工具"))),
    error ? h("p", { role:"alert",className:"sk-error-detail" },error) : null,
    connectedHere.length ? h("fieldset", { className:"sk-project-source-toggles" },
      h("legend", null, t("在项目中显示")),
      connectedHere.map((connection) => h("label", { key:connection.tool },
        h("input", { type:"checkbox", disabled:!!busy, checked:!connection.paused,
          onChange:(e) => void setVisible(connection, e.target.checked) }), toolNameOf(connection.tool)))) : null,
    result ? h("div", { className:"sk-discovery-body" },
      available.length ? h("fieldset", null, h("legend", null,t("这些工具在此目录近 7 天有会话")),
        available.map((tool) => h("label", {key:tool},h("input",{type:"checkbox",disabled:!!busy,checked:selected.includes(tool),
          onChange:() => update(({ checked = [] }) => ({ checked: checked.includes(tool) ? checked.filter((k) => k !== tool) : [...checked, tool] }))}),toolNameOf(tool))),
        h("label", { className: "sk-discovery-autosync" },
          h("input", { type: "checkbox", disabled: !!busy, checked: autoSyncOnConnect,
            onChange: (e) => setAutoSyncOnConnect(e.target.checked) }), t("自动同步已关联会话（每 5 分钟）")),
        h("button",{type:"button",className:"sk-btn primary",disabled:!!busy || !selected.length,onClick:connect},
          t("接入所选工具（{0}）", [selected.length]))) : h("p",{role:"status"}, result.errors?.length ? t("已检查的工具中暂无匹配") : t("未发现可新增的近期来源")),
      result.errors?.length ? h("details",null,h("summary",null,t("部分工具未能检查")), result.errors.map((r) =>
        h("p",{key:r.tool},toolNameOf(r.tool)," · ",r.error))) : null,
      h("button",{type:"button",className:"sk-text",disabled:!!busy,onClick:dismiss},t("收起提示"))) : null);
}

function LocalSourcesDialog({ initial, connections, projects, workspaces, tasks, onChanged, onOpen, onBoard, onClose }) {
  const [scope, setScope] = React.useState(initial.scope);
  const importing = scope === "new";
  const saved = connections.filter((item) => item.scope === scope);
  const [setupOpen, setSetupOpen] = React.useState(Boolean(initial.tools) || !saved.length);
  const [autoSyncNew, setAutoSyncNew] = React.useState(true);
  const first = saved.find((c) => c.tool === initial.tool && sourceDirectoryKey(c.directory) === sourceDirectoryKey(initial.directory)) || saved[0];
  const [tool, setTool] = React.useState(first?.tool || "codex");
  const [checkedTools, setCheckedTools] = React.useState(initial.tools || (first ? [first.tool] : []));
  const [directory, setDirectory] = React.useState(initial.tools ? initial.directory : first?.directory || initial.directory || "");
  const [preview, setPreview] = React.useState(null);
  const [directories, setDirectories] = React.useState(null);
  // null follows suggestions; "" requires an explicit replacement for a lost target.
  const [destinationChoice, setDestinationChoice] = React.useState(null);
  const [nameOverride, setNameOverride] = React.useState(null);
  const [query, setQuery] = React.useState("");
  const [filter, setFilter] = React.useState("all");
  const [allTime, setAllTime] = React.useState(false);
  const [submittedQuery, setSubmittedQuery] = React.useState("");
  // A view owns one read and one set of row actions. Never expose a previous
  // token under a new search, filter or page after a read fails.
  const [readRequest, setReadRequest] = React.useState(null);
  const livePreview = React.useRef(null);
  const searchInput = React.useRef(null);
  const retryButton = React.useRef(null);
  const requestId = React.useRef(null);
  const pending = React.useRef(false);
  const [linkId, setLinkId] = React.useState("");
  const [target, setTarget] = React.useState("");
  const [targetQuery, setTargetQuery] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const dialog = React.useRef(null);
  const mask = React.useRef(null);
  const selectedRow = React.useRef(null);
  const linkInput = React.useRef(null);
  const linkOrigin = React.useRef(null);
  const focusPending = React.useRef(false);
  const titleId = React.useId();
  const [review, setReview] = React.useState(null);
  const reviewRef = React.useRef(null), keepConnection = React.useRef(null), disconnectTrigger = React.useRef(null);
  const liveSaved = React.useRef(saved), returnTo = React.useRef(null);
  liveSaved.current = saved;
  const sameSource = (a, b) => Boolean(a && b && a.scope === b.scope && a.tool === b.tool && a.directory === b.directory);
  const matchesReview = (r, c) => sameSource(r, c) && r.expectedIgnored.length === (c.ignored || []).length &&
    r.expectedIgnored.every((id, index) => id === c.ignored[index]);
  const reviewedSource = review && saved.find(c => sameSource(review, c));
  const canDisconnect = Boolean(review && !review.rejected && matchesReview(review, reviewedSource));
  const showReview = (c) => {
    const next = { scope: c.scope, tool: c.tool, directory: c.directory, expectedIgnored: [...(c.ignored || [])] };
    returnTo.current = next;
    reviewRef.current = next; setReview(next); setError(""); setNotice("");
  };
  const endReview = () => { reviewRef.current = null; setReview(null); setError(""); };
  const close = () => {
    if (pending.current) return;
    if (reviewRef.current) endReview();
    else onClose();
  };
  React.useLayoutEffect(() => {
    if (busy) return;
    if (review) keepConnection.current?.focus();
    else if (returnTo.current) {
      (disconnectTrigger.current || dialog.current?.querySelector("button:not(:disabled), input:not(:disabled)"))?.focus();
      returnTo.current = null;
    }
  }, [review, canDisconnect, busy]);
  const topLayer = useTopLayerPopover(mask, true);
  useDialogFocus(dialog, close);
  useBodyScrollLock();
  const connection = saved.find((c) => c.tool === tool && sourceDirectoryKey(c.directory) === sourceDirectoryKey(directory));
  const activeConnection = React.useRef(null);
  activeConnection.current = connection;
  const eligible = tasks.filter((task) => !task.archived && (scope.startsWith("ws:") ?
    task.workspaceId === scope.slice(3) : task.projectId === scope.slice(8)));
  const importDirectory = directory.trim();
  const projectName = nameOverride ?? (importDirectory.split(/[\\/]/).filter(Boolean).pop()?.slice(0, TEXT_LIMITS.projectName) || "");
  const projectLabel = projects.find((p) => scope === "project:" + p.id)?.name ||
    workspaces.find((w) => scope === "ws:" + w.id)?.title || initial.name || projectName;
  const destinations = importing ? [
    { value: "new", label: t("新建独立项目") },
    ...matchingSourceWorkspaces(importDirectory, workspaces).map(w => ({ value: "ws:" + w.id, label: w.title + " · DSH" })),
    ...projects.filter(p => !p.archived).map(p => ({ value: "project:" + p.id, label: p.name })),
  ] : [];
  const suggested = importing && importDirectory ? suggestedSourceScope(importDirectory, checkedTools, connections, projects, workspaces) : "";
  const suggestion = suggested ? destinations.find(d => d.value === suggested) : null;
  const chosen = destinationChoice === null ? suggestion : destinations.find(d => d.value === destinationChoice);
  const destination = chosen?.value || "";
  const selectValue = destinationChoice === null && suggestion ? "__suggested" : destination;
  React.useLayoutEffect(() => {
    if (importing && destinationChoice && !destination) {
      // A different folder or board update made the reviewed workspace/project ineligible.
      // Even if it later returns, do not silently revive it or switch to another project.
      setDestinationChoice(""); requestId.current = null;
    }
  }, [importing, destinationChoice, destination]);
  const chooseDirectory = (value) => { setDirectory(value); requestId.current = null; };
  const eligibleIds = new Set(eligible.map((task) => task.id));
  const selectedTask = eligible.find((task) => task.id === target);
  const targetOptions = linkId && taskPickerOptions(eligible, null, targetQuery, selectedTask);
  const owners = new Map();
  for (const task of tasks) for (const ref of task.externalRefs || []) if (ref.tool === tool) owners.set(ref.nativeId, task);
  const reset = () => { livePreview.current = null; setPreview(null); setReadRequest(null); setLinkId(""); setTarget(""); setFilter("all"); setQuery(""); setSubmittedQuery(""); setAllTime(false); setNotice(""); setError(""); };
  const run = async (fn) => {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError(""); setNotice("");
    try { await fn(); } catch (cause) { setError(cause.message); }
    finally { pending.current = false; setBusy(false); }
  };
  const discover = () => run(async () => {
    const response = await command("source.directories", { tools: checkedTools });
    setDirectories(response.data);
  });
  const currentView = () => ({ nextFilter: filter, nextAllTime: allTime, nextQuery: submittedQuery,
    offset: preview?.offset ?? readRequest?.view?.offset ?? 0, nextScope: scope, nextTool: tool, nextDirectory: directory });
  const beginRead = (request) => {
    const active = dialog.current?.ownerDocument?.activeElement;
    if (active && (active === retryButton.current || active.closest?.(".sk-source-row, .sk-source-results nav"))) {
      focusPending.current = true;
      linkOrigin.current = null;
    }
    livePreview.current = null;
    setPreview(null); setReadRequest(request); setLinkId(""); setTarget("");
  };
  const acceptRead = (data) => {
    livePreview.current = data;
    setReadRequest(null); setPreview(data);
  };
  const loadPage = async (overrides = {}) => {
    const view = { ...currentView(), offset: 0, ...overrides };
    const { nextScope, nextTool, nextDirectory, nextFilter, nextAllTime, nextQuery, offset } = view;
    const params = { scope: nextScope, tool: nextTool, directory: nextDirectory, filter: nextFilter, allTime: nextAllTime, query: nextQuery };
    beginRead({ kind: "list", view });
    setFilter(nextFilter); setAllTime(nextAllTime); setSubmittedQuery(nextQuery); setQuery(nextQuery);
    let { data } = await command("source.list", { ...params, offset });
    // Another window (or the last action) can remove the final row on this page.
    if (offset > 0 && !data.rows.length) ({ data } = await command("source.list", { ...params, offset: 0 }));
    acceptRead(data);
  };
  const readPreview = async (request) => {
    const { payload, view, firstLoad } = request;
    beginRead(request);
    const result = await command("source.preview", payload);
    const nextTool = payload.tools[0];
    setTool(nextTool); setCheckedTools([nextTool]); setScope(result.data.scope); setDirectory(result.data.directory); setDirectories(null); setSetupOpen(false);
    if (view) {
      await loadPage({ ...view, nextScope: result.data.scope, nextTool, nextDirectory: result.data.directory });
    } else {
      acceptRead(result.data); setQuery(""); setSubmittedQuery(""); setFilter("all"); setAllTime(false);
    }
    if (firstLoad && initial.link) focusPending.current = true;
    setLinkId(firstLoad && initial.link ? initial.nativeId : "");
    setTargetQuery("");
    setTarget("");
    await onChanged();
  };
  const scan = (selected = null, firstLoad = false) => run(async () => {
    const selection = setupOpen || importing ? checkedTools : [tool];
    const nextTools = selected ? [selected.tool] : selection;
    const nextTool = nextTools[0];
    const nextDirectory = selected?.directory || directory.trim();
    const dest = importing ? destination : scope;
    if (importing && (!dest || !nextDirectory || !nextTools.length || (dest === "new" && !projectName.trim()))) return;
    if (dest === "new" && !requestId.current) requestId.current = newProjectIntentId();
    const existingOnly = Boolean(selected || (connection && nextTools.length === 1 && nextTool === connection.tool));
    const view = currentView();
    await readPreview({ kind: "preview", firstLoad,
      view: !selected && !setupOpen && (submittedQuery || filter !== "all" || allTime || view.offset) ? view : null,
      payload: { scope: dest, tools: nextTools, directory: nextDirectory, existingOnly,
        ...(!existingOnly ? { autoRefresh: autoSyncNew } : {}),
        ...(dest === "new" ? { name: projectName.trim(), requestId: requestId.current } : {}) } });
  });
  React.useEffect(() => {
    if (preview) selectedRow.current?.scrollIntoView({ block: "nearest" });
  }, [preview]);
  React.useLayoutEffect(() => {
    if (busy || !focusPending.current) return;
    focusPending.current = false;
    const linkTarget = linkId ? linkInput.current : linkOrigin.current?.querySelector("[data-sk-link-trigger]");
    const target = linkTarget?.isConnected === false ? null : linkTarget;
    (target || retryButton.current || searchInput.current)?.focus();
  }, [busy, linkId, error]);
  const switchConnection = (selected) => {
    if (!selected || selected === connection || pending.current) return;
    reset(); setTool(selected.tool); setDirectory(selected.directory); void scan(selected);
  };
  const opened = React.useRef(false);
  React.useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    if (first && !initial.tools) void scan(first, true);
  }, []);
  const apply = (row, action) => {
    const current = activeConnection.current;
    if (!current || current.scope !== scope || current.tool !== tool ||
        sourceDirectoryKey(current.directory) !== sourceDirectoryKey(directory) || !preview || preview !== livePreview.current) return;
    if (action === "unignore" && (filter !== "ignored" || !current.ignored?.includes(row.nativeId))) return;
    return run(async () => {
      try {
        if (action === "unignore") {
          await command("source.restoreIgnored", { scope, tool, directory, nativeId: row.nativeId });
        } else {
          if (filter === "ignored" || !preview.token) return;
          await command("source.apply", { token: preview.token, nativeId: row.nativeId, action,
            id: action === "link" ? target : undefined,
            ...(action === "link" && selectedTask?.updatedAt ? { expectedUpdatedAt: selectedTask.updatedAt } : {}) });
        }
      } catch (cause) {
        // A stale token or changed ownership requires a new read, never a replay of a write.
        if (cause.status === 409) beginRead({ kind: "list", view: currentView() });
        throw cause;
      }
      setLinkId(""); setTarget("");
      setNotice(action === "ignore" ? t("已忽略") : action === "unignore" ? t("已恢复") : t("已加入项目看板"));
      await onChanged();
      if (action === "ignore" || action === "unignore" || filter === "new") {
        await loadPage({ offset: preview.offset || 0 });
      }
    });
  };
  const confirmDisconnect = () => {
    const current = liveSaved.current.find(c => sameSource(c, review));
    if (!review || reviewRef.current !== review || review.rejected || !matchesReview(review, current)) return;
    return run(async () => {
      try {
        const { scope, tool, directory, expectedIgnored } = review;
        await command("source.disconnect", { scope, tool, directory, expectedIgnored });
      } catch (cause) {
        if (cause.code !== "revision-conflict") throw cause;
        const rejected = { ...review, rejected: true };
        reviewRef.current = rejected; setReview(rejected);
        await onChanged(); // Read only. A conflict must never replay the removal.
        return;
      }
      if (sameSource(activeConnection.current, review)) reset();
      endReview();
      setNotice(t("已断开，已关联的任务仍可查看"));
      await onChanged();
    });
  };
  const recheck = () => run(async () => {
    if (reviewRef.current !== review) return;
    const seen = liveSaved.current.find(c => sameSource(c, review));
    if (seen && !matchesReview(review, seen)) { showReview(seen); return; }
    // The write raced ahead of the last board poll, or the list changed back.
    // An unsuccessful read cannot count as reviewing the same old snapshot.
    const fresh = await onChanged();
    const next = fresh?.localSources?.find(c => sameSource(c, review));
    if (next) showReview(next);
    else setError(t("未能重新核对连接，请刷新后重试。"));
  });
  const ignored = new Set(connection?.ignored || []);
  const statusOf = (row) => ignored.has(row.nativeId) ? "ignored" : owners.has(row.nativeId) ? "linked" : "new";
  const rows = (preview?.rows || []).filter((r) => filter === "all" ? statusOf(r) !== "ignored" : statusOf(r) === filter);
  const selectTool = (value) => {
    const selection = checkedTools.includes(value) ? checkedTools.filter((name) => name !== value) : [...checkedTools, value];
    setNotice(""); setError(""); setDirectories(null); setCheckedTools(selection);
    if (importing) requestId.current = null;
  };
  const maskProps = { ref: mask, popover: topLayer ? "manual" : undefined, className: "sk-modal-mask sk-source-mask",
    onMouseDown: (event) => { if (event.target === event.currentTarget) { event.preventDefault(); close(); } } };
  const dialogProps = { className: "sk-modal sk-source-modal", role: "dialog", "aria-modal": "true", "aria-labelledby": titleId, ref: dialog };
  if (review) return h("div", maskProps, h("section", dialogProps,
    h("h3", { id: titleId }, t("断开此来源连接？")),
    h("div", { className: "sk-modal-body" },
      h("strong", null, [toolNameOf(review.tool), projectLabel].filter(Boolean).join(" · ")),
      h("p", { className: "sk-note-tiny", dir: "auto", style: { overflowWrap: "anywhere" } }, review.directory),
      h("p", { role: "status" }, !reviewedSource ? t("来源连接已断开") : !canDisconnect
        ? t("此连接的忽略记录已变化，尚未断开。请重新核对。")
        : t("将清除此连接的 {0} 条忽略记录，重新接入不会恢复。已关联的任务和会话快照会保留。", [review.expectedIgnored.length])),
      reviewedSource ? h("p", { className: "sub" }, t("要暂时停用并保留忽略记录，请返回取消勾选「在项目中显示」。")) : null,
      error ? h("p", { role: "alert", className: "sk-error-detail" }, error) : null),
    h("div", { className: "sk-modal-foot" },
      h("button", { type: "button", className: "sk-btn", ref: keepConnection, disabled: busy, onClick: close },
        reviewedSource ? t("保留连接") : t("返回连接管理")),
      canDisconnect ? h("button", { type: "button", className: "sk-btn danger", disabled: busy, onClick: confirmDisconnect }, t("确认断开连接"))
        : reviewedSource ? h("button", { type: "button", className: "sk-btn", disabled: busy, onClick: recheck }, t("重新核对忽略记录")) : null)));
  return h("div", maskProps,
    h("section", dialogProps,
      h("header", { className: "sk-source-heading" },
        h("span", { className: "sk-source-icon", "aria-hidden": true }, h(Icon, { name: "folder", size: 21 })),
        h("div", null, h("h3", { id: titleId }, importing ? t("从工具导入项目") : t("本地工具")),
          h("p", { className: "sub" }, importing ? t("选择近期工作的目录，再决定归入哪个项目。") : projectLabel)),
        !importing && saved.length > 0 ? h("div", { className: "sk-source-mode-tabs", role: "group", "aria-label": t("本地工具") },
          h("button", { type: "button", className: "sk-pill", "aria-pressed": !setupOpen, disabled: busy || !connection,
            onClick: () => { setSetupOpen(false); if (!preview && connection) void scan(connection); } }, t("近期会话")),
          h("button", { type: "button", className: "sk-pill", "aria-pressed": setupOpen, disabled: busy,
            onClick: () => { setCheckedTools(tool ? [tool] : []); setSetupOpen(true); } }, t("连接与同步（{0}）", [saved.length]))) : null),
      h("div", { className: "sk-modal-body" },
        !importing && !setupOpen && connection ? h("div", { className: "sk-connected-strip" },
          h("div", null, saved.length > 1 && saved.length <= 4 ? h("div", { className: "sk-tools-row sk-connection-tabs", role: "group", "aria-label": t("切换来源连接") },
            saved.map((c) => {
              const title = toolNameOf(c.tool) + " · " + c.directory;
              const duplicateTool = saved.some((other) => other !== c && other.tool === c.tool);
              return h("button", { type: "button", key: title, title, "aria-label": title, disabled: busy,
                "aria-pressed": c === connection, onClick: () => switchConnection(c) }, duplicateTool ? title : toolNameOf(c.tool));
            })) : saved.length > 4 ? h("select", { className: "sk-select", "aria-label": t("切换来源连接"),
            disabled: busy, value: saved.indexOf(connection), onChange: (e) => switchConnection(saved[Number(e.target.value)]) },
            saved.map((c,i) => h("option", { key: i, value:i }, toolNameOf(c.tool) + " · " + c.directory)))
            : h("strong", null, toolNameOf(tool)), h("small", { title: directory }, directory)),
          h("div", { className: "sk-inline-actions" },
            h("button", { type: "button", className: "sk-btn", disabled: busy, onClick: () => scan() }, busy ? t("处理中…") : t("刷新来源")),
            h("button", { type: "button", className: "sk-text", disabled: busy, onClick: () => { setCheckedTools([tool]); setSetupOpen(true); } }, t("管理连接")))) : null,
        setupOpen || importing || !connection ? h("div", { className: "sk-source-setup" },
        !importing && saved.length > 0 ? h("div", { className: "sk-source-conn-list", "aria-label": t("已连接的目录") },
          saved.map((c) => h("div", { key: c.tool + ":" + c.directory, className: cx("sk-source-conn-card", c.paused && "is-paused") },
            h("div", { className: "sk-source-conn-main" },
              h("div", { className: "sk-source-conn-head" },
                h("strong", null, toolNameOf(c.tool)),
                h("span", { className: cx("sk-source-conn-badge", c.paused ? "is-paused" : "is-live") }, c.paused ? t("已暂停显示") : t("已连接")),
                c.sync?.error ? h("span", { className: "sk-source-conn-err", title: c.sync.error }, t("上次刷新失败：{0}", [c.sync.error])) :
                  c.sync?.at ? h("span", { className: "sk-note-tiny" }, t("上次更新 {0}", [new Date(c.sync.at).toLocaleTimeString(displayLocale(), { hour: "2-digit", minute: "2-digit" })])) : null),
              h("small", { className: "sk-source-conn-dir", title: c.directory }, c.directory)),
            h("div", { className: "sk-source-conn-controls" },
              h("label", { className: "sk-settings-check" },
                h("input", { type: "checkbox", checked: !c.paused, disabled: busy,
                  onChange: (e) => run(async () => { await command("source.pause", { ...c, paused: !e.target.checked }); await onChanged(); }) }),
                t("在项目中显示")),
              h("label", { className: "sk-settings-check" },
                h("input", { type: "checkbox", checked: c.autoRefresh === true, disabled: busy || c.paused,
                  onChange: (e) => run(async () => { await command("source.autoRefresh", { ...c, enabled: e.target.checked }); await onChanged(); }) }),
                t("自动同步")),
              h("button", { type: "button", className: "sk-btn ghost", disabled: busy, onClick: () => {
                setSetupOpen(false);
                if (c === connection) void scan(c);
                else switchConnection(c);
              } }, t("近期会话")),
              h("button", { type: "button", className: "sk-text", disabled: busy,
                ref: sameSource(returnTo.current, c) ? disconnectTrigger : undefined,
                onClick: () => { if (!pending.current) showReview(c); } }, t("断开连接")))))) : null,
        h("fieldset", { className: "sk-tool-picker", disabled: busy },
          h("legend", null, !importing && saved.length > 0 ? t("添加其他工具") : t("工具 · 可多选")),
          Object.entries(TOOL_NAMES).filter(([key]) => key !== "dsh").map(([key, name]) =>
            h("label", { key },
              h("input", { type: "checkbox", value: key, checked: checkedTools.includes(key), "data-sk-initial-focus": key === "codex" ? true : undefined,
                onChange: () => selectTool(key) }),
              name, ["claude", "workbuddy", "antigravity"].includes(key) ? h("small", null, t("实验")) : null))),
        h("label", { className: "sk-field" }, t("项目目录"), h("input", { className: "sk-input", value: directory, disabled: busy,
          readOnly: scope.startsWith("ws:"), title: directory, placeholder: t("输入本机绝对路径"),
          onChange: (event) => { reset(); chooseDirectory(event.target.value); } })),
        !scope.startsWith("ws:") ? h("div", { className: "sk-directory-picker" },
          h("button", { type: "button", className: "sk-btn", disabled: busy || !checkedTools.length, onClick: discover }, t("查找近期目录")),
          !checkedTools.length ? h("small", { className: "sk-note-tiny" }, t("请先勾选至少一个工具")) : null,
          directories ? h("div", { className: "sk-directory-list", "aria-label": t("近期目录") },
            !directories.directories.length && !directories.errors?.length ? h("p", { className: "sub" }, t("最近 7 天没有可选目录，也可以直接输入路径。")) : null,
            directories.directories.map((d) => h("button", { key: d.directory, type: "button", className: "sk-directory",
              disabled: busy, onClick: () => { reset(); chooseDirectory(d.directory); setDirectories(null); } },
              h("strong", null, d.directory.split(/[\\/]/).filter(Boolean).pop() || d.directory),
              h("small", null, d.directory), h("small", null, d.tools.map((key) => toolNameOf(key)).join(" · ")))),
            directories.errors?.map((item) => h("p", { key:item.tool, role:"status" }, toolNameOf(item.tool), " · ", item.error)),
            directories.more ? h("small", null, t("仅显示最近 50 条")) : null) : null) : null,
        importing && directory.trim() ? h("div", { className: "sk-source-fields" },
          h("label", { className: "sk-field" }, t("归入项目"), h("select", { className: "sk-select", disabled: busy,
            value: selectValue, onChange: (e) => {
              setDestinationChoice(e.target.value === "__suggested" ? null : e.target.value); requestId.current = null;
            } },
            !selectValue ? h("option", { value: "", disabled: true }, t("请选择归入的项目")) : null,
            suggestion ? h("option", { value: "__suggested" }, t("自动建议：{0}", [suggestion.label])) : null,
            destinations.map(d => h("option", { key: d.value, value: d.value }, d.label)))),
          destinationChoice === "" ? h("small", { className: "sk-note-tiny", role: "status" }, t("原先的归属已不可用，请重新选择项目。")) : null,
          destination === "new" ? h("label", { className: "sk-field" }, t("项目名称"), h("input", { className: "sk-input",
            disabled: busy, maxLength: TEXT_LIMITS.projectName, value: projectName, onChange: (e) => {
              setNameOverride(e.target.value); setDestinationChoice("new"); requestId.current = null;
            } })) : null) : null,
        h("label", { className: "sk-source-auto" },
          h("input", { type: "checkbox", checked: autoSyncNew, disabled: busy, onChange: (e) => setAutoSyncNew(e.target.checked) }),
          h("span", null, t("自动同步已关联会话（每 5 分钟）"), h("small", null, t("只读查看此目录最近 7 天的会话标题与活动时间。由你选择加入看板的记录。")))),
        h("div", { className: "sk-inline-actions" },
          h("button", { type: "button", className: preview ? "sk-btn" : "sk-btn primary", disabled: busy || !checkedTools.length || !directory.trim() || (importing && (!destination || (destination === "new" && !projectName.trim()))), onClick: () => scan() }, busy ? t("处理中…") : importing && destination === "new" ? t("创建项目并预览") : connection && checkedTools.length === 1 && checkedTools[0] === tool ? t("刷新来源") : t("连接并预览")),
          connection && !importing ? h("button", { type: "button", className: "sk-text", disabled: busy, onClick: () => setSetupOpen(false) }, t("收起设置")) : null)) : null,
        connection && !setupOpen ? h("label", { className: "sk-source-auto" },
          h("input", { type: "checkbox", checked: connection.autoRefresh === true, disabled: busy,
            onChange: (e) => { const enabled = e.target.checked; run(async () => { await command("source.autoRefresh", { ...connection, enabled }); await onChanged(); }); } }),
          h("span", null, t("自动刷新已关联会话"), h("small", null, connection.autoRefresh && connection.sync?.error
            ? t("上次刷新失败：{0}", [connection.sync.error]) : connection.sync?.at
            ? t("上次更新 {0}", [new Date(connection.sync.at).toLocaleTimeString(displayLocale(), { hour: "2-digit", minute:"2-digit" })])
            : t("约每 5 分钟更新标题和活动时间")))) : null,
        error ? h("div", { className: "sk-inline-actions" },
          h("p", { role: "alert", className: "sk-error-detail" }, error),
          connection && !setupOpen && readRequest && (readRequest.kind === "list" || readRequest.payload.existingOnly) ?
            h("button", { ref: retryButton, type: "button", className: "sk-btn", disabled: busy,
              onClick: () => void run(() => readRequest.kind === "list" ? loadPage(readRequest.view) : readPreview(readRequest)) }, t("重试读取")) : null) : null,
        notice ? h("p", { role: "status", className: "sub" }, notice) : null,
        busy && !preview && !setupOpen ? h("p", { role: "status", className: "sub" }, t("正在读取本地会话…")) : null,
        connection && !setupOpen ? h("section", { className: "sk-source-results", "aria-busy": busy, "aria-label": t("本地会话") },
          h("div", { className: "sk-source-results-head" }, h("h4", null, filter === "ignored" ? t("已忽略") : allTime ? t("全部历史") : t("近期会话"))),
          h("form", { className: "sk-source-search", onSubmit: (event) => { event.preventDefault(); void run(() => loadPage({ nextQuery: query.trim() })); } },
            h("input", { ref: searchInput, type: "search", className: "sk-input", value: query, placeholder: t("搜索标题或会话 ID"), maxLength: 160,
              "aria-label": t("搜索会话"), onChange: (e) => setQuery(e.target.value) }),
            h(OptionPills, {
              label: t("本地会话时间范围"),
              value: allTime ? "all" : "recent",
              segmented: true,
              disabled: busy || filter === "ignored",
              onChange: (value) => void run(() => loadPage({ nextAllTime: value === "all", nextQuery: query.trim() })),
              options: [{ value: "recent", label: t("最近 7 天") }, { value: "all", label: t("全部历史") }],
            }),
            h("button", { type: "submit", className: "sk-btn", disabled: busy }, t("搜索"))),
          h("div", { className: "sk-source-tabs", role: "group", "aria-label": t("会话范围") },
            [["all",t("未忽略")],["new",t("可加入")],["linked",t("已关联")],["ignored",t("已忽略")]].map(([key,label]) =>
              h("button", { key, type: "button", "aria-pressed": filter === key, disabled: busy,
                onClick: () => void run(() => loadPage({ nextFilter: key, nextQuery: query.trim() })) }, label, key === "ignored" ? ` ${ignored.size}` : ""))),
          rows.some((row) => statusOf(row) === "new") && ["all", "new"].includes(filter) ? h("p", { className: "sub" }, t("建为待办或关联已有任务后，会话才会出现在看板。")) : null,
          !rows.length && preview ? h("div", { className: "sk-inline-actions" },
            h("p", { className: "sub", role: "status" }, busy ? t("正在读取会话…") :
              submittedQuery ? t("没有匹配的会话") : t("此范围内暂无可显示的会话")),
            !busy && submittedQuery ? h("button", { type: "button", className: "sk-text",
              onClick: () => { setQuery(""); void run(() => loadPage({ nextQuery: "" })); } }, t("清除搜索")) : null,
            !busy && !allTime && filter !== "ignored" ? h("button", { type: "button", className: "sk-text",
              onClick: () => void run(() => loadPage({ nextAllTime: true })) }, t("搜索全部历史")) : null) : null,
          rows.map((row) => {
            const owner = owners.get(row.nativeId);
            return h("article", { className: "sk-source-row", key: row.nativeId, ref: row.nativeId === initial.nativeId ? selectedRow : null },
              h("strong", null, row.title || row.nativeId), h("small", null, row.at ? `${toolNameOf(tool)} · ${new Date(row.at).toLocaleString(displayLocale())}` : t("索引中已找不到这条会话")),
              filter === "ignored" ? h("button", { type: "button", className: "sk-text", disabled: busy, onClick: () => apply(row,"unignore") }, t("恢复")) :
                owner ? h("button", { type: "button", className: "sk-text", onClick: () => onOpen(owner.id) }, owner.archived ? t("已归档：{0}", [owner.title]) : eligibleIds.has(owner.id) ? t("查看任务：{0}", [owner.title]) : t("已在其他范围：{0}", [owner.title])) :
                !preview.token ? null : linkId === row.nativeId ? h("div", { className: "sk-source-link" },
                  eligible.length > 50 ? h("input", { ref: linkInput, className: "sk-input", type: "search", value: targetQuery,
                    "aria-label": t("搜索可关联的任务"), placeholder: t("搜索可关联的任务"), maxLength: 160,
                    disabled: busy, onChange: (e) => setTargetQuery(e.target.value) }) : null,
                  h("select", { ref: eligible.length > 50 ? undefined : linkInput, className: "sk-select", value: selectedTask?.id || "", disabled: busy,
                    "aria-label": t("选择已有任务"), onChange: (e) => setTarget(e.target.value) },
                    h("option", { value: "" }, t("选择已有任务")),
                    targetOptions.options.map((task) => h("option", { key: task.id, value: task.id },
                      [task.title, task.workspaceTitle].filter(Boolean).join(" · ")))),
                  targetOptions.empty && targetQuery ? h("small", { role: "status" }, t("没有匹配的任务")) :
                    targetOptions.more ? h("small", { role: "status" }, t("仅显示前 50 项，请缩小搜索范围")) : null,
                  h("div", { className: "sk-inline-actions" },
                    h("button", { type: "button", className: "sk-btn primary", disabled: busy || !selectedTask, onClick: () => apply(row,"link") }, t("确认关联")),
                    h("button", { type: "button", className: "sk-text", disabled: busy, onClick: () => { focusPending.current = true; setLinkId(""); } }, t("取消")))) :
                h("div", { className: "sk-inline-actions" },
                  h("button", { type: "button", className: "sk-btn", disabled: busy, onClick: () => apply(row,"create") }, t("建为待办")),
                  eligible.length ? h("button", { type: "button", className: "sk-text", disabled: busy, "data-sk-link-trigger": true,
                    onClick: (event) => {
                      linkOrigin.current = event.currentTarget.closest(".sk-source-row");
                      focusPending.current = true;
                      setLinkId(row.nativeId); setTarget(""); setTargetQuery("");
                    } }, t("关联已有任务")) : null,
                  h("button", { type: "button", className: "sk-text", disabled: busy, onClick: () => apply(row,"ignore") }, t("忽略"))));
          }),
          !preview && readRequest?.view?.offset ? h("p", { className: "sk-note-tiny" }, t("第 {0} 页", [Math.floor(readRequest.view.offset / 50) + 1])) : null,
          preview?.more || preview?.offset ? h("nav", { className: "sk-inline-actions", "aria-label": t("本地会话分页") },
            h("button", { className: "sk-btn", type: "button", disabled: busy || !preview.offset,
              onClick: () => void run(() => loadPage({ offset: preview.offset - 50 })) }, t("上一页")),
            h("span", { className: "sk-note-tiny", "aria-live": "polite" }, t("第 {0} 页", [Math.floor((preview.offset || 0) / 50) + 1])),
            h("button", { className: "sk-btn", type: "button", disabled: busy || !preview.more,
              onClick: () => void run(() => loadPage({ offset: (preview.offset || 0) + 50 })) }, t("下一页"))) : null) : null),
      h("div", { className: "sk-modal-foot" }, h("button", { type: "button", className: "sk-btn", disabled: busy, onClick: close }, t("关闭")),
        !importing && connection ? h("button", { type: "button", className: "sk-btn primary", disabled: busy,
          onClick: () => onBoard(scope) }, t("打开项目看板")) : null)));
}

function ProjectsView({ onSources, connections = [], projects, workspaces, tasks, historicalIds, signals, onOpen, onWorkspace, onEdit, onNew, today, onScan, scanBusy }) {
  const [query, setQuery] = React.useState("");
  const projectSearch = React.useRef(null);
  const byWorkspace = new Map();
  const byProject = new Map();
  const add = (groups, id, task) => {
    if (!id) return;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(task);
  };
  for (const task of tasks) {
    if (task.archived) continue;
    add(byWorkspace, task.workspaceId, task);
    add(byProject, task.projectId, task);
  }
  const [auto, toggleDiscovery] = useProjectDiscovery();
  const [lookup, setLookup] = React.useState(null);
  const liveLookup = React.useRef(null);
  const [cardMenu, setCardMenu] = React.useState(null);
  const targets = [];
  function addDirectories(scope, workspace) {
    const directories = new Set(connections.filter((c) => c.scope === scope).map((c) => c.directory));
    if (workspace?.included !== false && workspace?.path) directories.add(workspace.path);
    for (const directory of directories) targets.push({ scope, directory });
  }
  for (const ws of workspaces.filter((w) => w.included !== false)) addDirectories("ws:" + ws.id, ws);
  for (const p of projects.filter((p) => !p.archived)) addDirectories("project:" + p.id, workspaces.find((w) => w.id === p.workspaceId));
  // State polling replaces arrays. Recheck only when the project directories or connections change.
  const discoveryKey = JSON.stringify([targets, connections.map(({ scope, directory, tool }) => [scope, directory, tool])]);
  React.useEffect(() => {
    let active = true;
    if (!auto || !onSources) { setLookup(null); return; }
    void (async () => {
      const grouped = new Map(), errors = new Set();
      for (let i = 0; active && i < targets.length; i += 50) {
        try {
          const { data } = await command("source.matches", { targets: targets.slice(i, i + 50) });
          for (const match of data.matches) {
            if (!grouped.has(match.scope)) grouped.set(match.scope, new Map());
            grouped.get(match.scope).set(match.directory, match);
          }
          for (const issue of data.errors) errors.add(toolNameOf(issue.tool) + " · " + issue.error);
        } catch (error) { errors.add(error.message); }
      }
      if (active) setLookup({ key: discoveryKey, errors: [...errors],
        matches: new Map([...grouped].map(([scope, folders]) => [scope, [...folders.values()]])) });
    })();
    return () => { active = false; };
  }, [auto, Boolean(onSources), discoveryKey]);
  // Never open setup with a folder/tool pair from an old project snapshot.
  const discovery = auto && onSources && lookup?.key === discoveryKey ? lookup : null;
  const lookupErrors = discovery?.errors || [];
  React.useLayoutEffect(() => {
    liveLookup.current = discovery;
    return () => { liveLookup.current = null; };
  }, [discovery]);
  function openMatch(scope, name, match) {
    if (!liveLookup.current?.matches.get(scope)?.includes(match)) return;
    onSources({ scope, name, directory: match.directory, tools: [...match.tools] });
  }
  const folderMenu = cardMenu?.kind === "folders";
  const folderChoices = folderMenu && cardMenu.discovery === discovery ? discovery?.matches.get(cardMenu.id) : null;
  React.useLayoutEffect(() => {
    if (!folderMenu || (folderChoices?.length > 1 && cardMenu.anchor.trigger.isConnected)) return;
    setCardMenu(null);
    const { trigger } = cardMenu.anchor;
    if (trigger.ownerDocument.activeElement === trigger.ownerDocument.body) {
      (trigger.isConnected ? trigger : cardMenu.fallback)?.focus({ preventScroll: true });
    }
  }, [cardMenu, folderChoices, query]);
  const card = (project, isWorkspace = false) => {
    const group = (isWorkspace ? byWorkspace : byProject).get(project.id) || [];
    const members = group.filter((task) => !historicalIds.has(task.id));
    const historical = group.length - members.length;
    const done = group.filter((task) => task.status === "done").length;
    const progressPct = group.length > 0 ? Math.round((done / group.length) * 100) : 0;
    const snapshot = projectSnapshot(members, signals);
    const waiting = snapshot.attention.length;
    const overdue = members.filter((task) => task.status !== "done" && task.dueDate && task.dueDate < today).length;
    const open = (mode, activity) => (isWorkspace ? onWorkspace : onOpen)(project.id, mode, activity);
    const scope = (isWorkspace ? "ws:" : "project:") + project.id;
    const saved = connections.filter((c) => c.scope === scope);
    const connectedTools = [...new Set(saved.filter((c) => !c.paused).map((c) => toolNameOf(c.tool)))];
    const detectedList = !project.archived && discovery?.matches.get(scope);
    const single = detectedList?.length === 1 ? detectedList[0] : null;
    const detectedToolsText = single?.tools.map(toolNameOf).join(" · ");
    const aiTooltip = [
      snapshot.llm ? t("AI 研判 {0} 项", [snapshot.llm]) : "",
      snapshot.rules ? t("规则整理 {0} 项", [snapshot.rules]) : "",
      historical ? t("历史 {0}", [historical]) : "",
    ].filter(Boolean).join(" · ");
    const coreMetrics = [
      members.length ? t("近期 {0} 项", [members.length]) : group.length ? t("暂无近期任务") : t("暂无任务"),
      snapshot.running ? t("{0} 项运行中", [snapshot.running]) : "",
      overdue ? t("{0} 项逾期", [overdue]) : "",
    ].filter(Boolean).join(" · ");
    const focusLine = snapshot.attention.length
      ? { tone: "warn", text: snapshot.attention[0].signal.label + " · " + snapshot.attention[0].task.title }
      : project.dueDate
        ? { tone: "meta", text: dueLabel({ ...project, status: group.length > 0 && done === group.length ? "done" : "backlog" }, today) }
        : project.notes
          ? { tone: "note", text: project.notes.replace(/\s+/g, " ").trim() }
          : null;
    const menuItems = [
      { label: t("时间线"), icon: "clock", run: () => open("timeline") },
      { label: t("日程"), icon: "calendar", run: () => open("schedule") },
      onSources && !project.archived && {
        label: saved.length ? t("查看本地会话") : t("本地工具"),
        icon: "folder",
        run: () => {
          const ws = workspaces.find((w) => w.id === (isWorkspace ? project.id : project.workspaceId));
          onSources({ scope, directory: ws?.path || "", name: project.name });
        },
      },
      historical > 0 && { label: t("历史 {0}", [historical]), icon: "archive", run: () => open("list", "history") },
      !isWorkspace && { label: t("编辑"), icon: "edit", run: () => onEdit(project.id) },
    ];
    return h("article", {
      key: project.id,
      className: cx("sk-project-card", group.length === 0 && "is-empty-project", waiting > 0 && "has-waiting"),
      onClick: (event) => {
        if (event.target?.closest?.("button,a,input,details,.sk-quick-trigger")) return;
        open("board");
      },
    },
      h("div", { className: "sk-project-title" },
        h(Icon, { name: "folder", size: 16 }),
        h("h4", { title: project.name }, project.name),
        h("span", {
          className: cx("sk-project-ratio", group.length > 0 && done === group.length && "is-complete"),
          title: group.length ? t("全部任务 {0}/{1} 已完成", [done, group.length]) : t("暂无任务"),
        }, group.length ? `${done}/${group.length}` : "0")),
      h("div", { className: cx("sk-project-progress", group.length === 0 && "is-empty"), "aria-hidden": "true" },
        h("i", { style: { width: `${progressPct}%` } })),
      h("div", { className: "sk-project-body" },
        h("p", { className: "sk-project-metrics", title: aiTooltip || coreMetrics }, coreMetrics),
        h("p", {
          className: cx("sk-project-focus", focusLine ? "is-" + focusLine.tone : "is-blank"),
          title: focusLine?.text || undefined,
        }, focusLine ? focusLine.text : "\u00a0"),
        h("div", { className: "sk-project-tools-slot" },
          connectedTools.slice(0, 3).map((label) => h("span", { key: label, className: "sk-project-tool-tag" }, label)),
          connectedTools.length > 3 ? h("span", { className: "sk-project-tool-tag is-more", title: connectedTools.join(" · ") }, `+${connectedTools.length - 3}`) : null,
          detectedList?.length ? h("button", {
            type: "button", className: "sk-detected-pill",
            title: single ? t("可接入 {0}", [detectedToolsText]) + " · " + single.directory : t("选择工具来源目录：{0}", [project.name]),
            "aria-haspopup": single ? undefined : "menu",
            "aria-expanded": single ? undefined : Boolean(folderMenu && cardMenu.id === scope && folderChoices?.length),
            onClick: (event) => {
              if (single) { event.stopPropagation(); openMatch(scope, project.name, single); return; }
              const anchor = quickMenuAnchor(event, "button");
              setCardMenu(folderMenu && cardMenu.id === scope ? null : { kind: "folders", id: scope, name: project.name, anchor, discovery,
                fallback: anchor.trigger.closest(".sk-project-card")?.querySelector(".sk-project-foot button") });
            },
          }, "+ " + (single ? t("接入 {0}", [detectedToolsText]) : t("接入工具（{0} 个目录）", [detectedList.length]))) : null)),
      h("div", { className: "sk-inline-actions sk-project-foot" },
        h("button", { type: "button", className: "sk-btn primary", "aria-label": t("查看项目看板 {0}", [project.name]), onClick: () => open("board") }, t("打开项目")),
        waiting ? h("button", { type: "button", className: "sk-btn", onClick: () => open("attention") }, t("{0} 项待处理", [waiting])) : null,
        h("span", { className: "sk-grow" }),
        h(QuickMenuButton, {
          label: t("更多项目操作：{0}", [project.name]),
          expanded: !folderMenu && cardMenu?.id === scope,
          onOpen: (anchor) => setCardMenu(anchor ? { id: scope, name: project.name, anchor, items: menuItems } : null),
        })));
  };
  const term = query.trim().toLowerCase();
  const matches = (name) => !term || String(name || "").toLowerCase().includes(term);
  const workspacesInBoard = workspaces.filter((workspace) => workspace.included !== false);
  const defaults = workspacesInBoard.filter((workspace) => matches(workspace.title));
  const custom = projects.filter((project) => !project.archived && matches(project.name));
  const archived = projects.filter((project) => project.archived && matches(project.name));
  const emptyBoard = !tasks.length && !projects.some((project) => !project.archived);
  const firstAction = emptyBoard && defaults.length && onScan ? "scan" : emptyBoard && onSources ? "import" : "new";
  return h("section", { className: "sk-collection sk-projects", "aria-label": t("项目管理") },
    h("div", { className: "sk-projects-head" },
      h("h2", null, t("项目")),
      (workspacesInBoard.length + projects.length > 1 || query) ? h("div", { className: "sk-search-v3" },
        h(Icon, { name: "search", size: 14 }),
        h("input", { ref: projectSearch, value: query, placeholder: t("搜索项目或工作区"), "aria-label": t("搜索项目或工作区"), onChange: (event) => setQuery(event.target.value) }),
        query ? h("button", { type: "button", className: "sk-search-clear", "aria-label": t("清除搜索"), onClick: () => { setQuery(""); projectSearch.current?.focus(); } }, h(Icon, { name: "close", size: 13 })) : null) : null,
      onScan ? h("button", { type: "button", className: cx("sk-btn", firstAction === "scan" && "primary"), disabled: scanBusy, onClick: onScan }, t("扫描 DSH 会话")) : null,
      onSources ? h("button", { type: "button", className: cx("sk-btn", firstAction === "import" && "primary"), onClick: () => onSources({ scope: "new" }) }, t("从工具导入项目")) : null,
      h("button", { type: "button", className: cx("sk-btn", firstAction === "new" && "primary"), onClick: onNew }, t("新建项目"))),
    onSources ? h("label", { className: "sk-projects-guide" }, h("input", { type:"checkbox", checked:auto,
      onChange:(e) => toggleDiscovery(e.target.checked) }), " ", t("自动发现同目录工具")) : null,
    auto && onSources && lookupErrors.length ? h("details", { className:"sk-projects-guide" }, h("summary", null, t("部分工具未能检查")),
      lookupErrors.map((message) => h("p", { key:message }, message))) : null,
    defaults.length ? h("section", { className: "sk-project-section" }, h("h3", null, t("工作区项目"), h("span", null, t("按 DSH 工作区自动生成"))),
      h("div", { className: "sk-project-grid" }, defaults.map((workspace) => card({ id: workspace.id, name: workspace.title }, true)))) : null,
    (!term || custom.length > 0) && h("section", { className: "sk-project-section" }, h("h3", null, t("自建项目"), h("span", null, t("手动创建，可跨工作区"))),
      custom.length ? h("div", { className: "sk-project-grid" }, custom.map((project) => card(project)))
        : h("p", { className: "sk-project-metrics" }, t("需要跨工作区归组时，再新建项目。"))),
    archived.length ? h("details", { className: "sk-project-archive", open: term ? true : undefined },
      h("summary", null, t("已归档项目（{0}）", [archived.length])), h("div", { className: "sk-project-grid" }, archived.map((project) => card(project)))) : null,
    term && !defaults.length && !custom.length && !archived.length ? h("div", { className: "sk-empty-v3" },
      t("没有匹配的项目或工作区"), h("button", { type: "button", className: "sk-text", onClick: () => { setQuery(""); projectSearch.current?.focus(); } }, t("清除搜索"))) : null,
    cardMenu && (!folderMenu || folderChoices?.length > 1) ? h(QuickMenu, {
      anchor: cardMenu.anchor,
      label: t(folderMenu ? "选择工具来源目录：{0}" : "更多项目操作：{0}", [cardMenu.name]),
      items: folderMenu ? folderChoices.map((match) => ({
        id: match.directory,
        label: h("span", { className: "sk-source-match-row" },
          h("strong", null, match.tools.map(toolNameOf).join(" · ")), h("small", { dir: "auto" }, match.directory)),
        run: () => openMatch(cardMenu.id, cardMenu.name, match),
      })) : cardMenu.items,
      onClose: () => setCardMenu(null),
    }) : null);
}
