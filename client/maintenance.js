function IgnoredSessionList({ maintenance, revision, busy, run }) {
  const remote = Number.isSafeInteger(maintenance.ignoredSessionCount);
  const legacy = maintenance.ignoredSessions;
  const count = remote ? maintenance.ignoredSessionCount : (legacy || []).length;
  const [query, setQuery] = React.useState("");
  const [page, setPage] = React.useState(1);
  const [attempt, setAttempt] = React.useState(0);
  const [loaded, setLoaded] = React.useState(null);
  const input = React.useRef(null);
  const term = query.trim().toLowerCase();
  const key = JSON.stringify([term, page, count, revision]);
  const search = value => { setQuery(value); setPage(1); };
  React.useEffect(() => {
    if (!remote || !count) return;
    const controller = new AbortController();
    let active = true;
    const read = async () => {
      try {
        const params = new URLSearchParams({ page: String(page), q: term });
        const result = await apiRequest("/maintenance/ignored-sessions?" + params, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
        });
        if (!active) return;
        setLoaded({ key: JSON.stringify([term, result.page, count, revision]), term, result });
        if (page !== result.page) setPage(result.page); // last result was restored on another surface
      } catch (error) {
        if (active) setLoaded({ key, error: error.message });
      }
    };
    const timer = setTimeout(read, term ? 160 : 0);
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [remote, count, revision, term, page, attempt]);
  // A newer bundle may briefly coexist with an older host during an upgrade.
  const local = React.useMemo(() => {
    if (remote || !Array.isArray(legacy)) return null;
    const rows = legacy.filter(({ id, title }) => !term || id.toLowerCase().includes(term) || (title || id).toLowerCase().includes(term)).reverse();
    const actual = Math.min(page, Math.max(1, Math.ceil(rows.length / 50)));
    return { sessions: rows.slice((actual - 1) * 50, actual * 50), total: rows.length, page: actual, pageSize: 50 };
  }, [remote, legacy, term, page]);
  const current = loaded?.key === key ? loaded : null;
  // Keep the pager mounted between pages so keyboard focus isn't discarded.
  // Rows from an earlier query are never actionable while a new page loads.
  const result = remote ? current?.result || (loaded?.term === term ? loaded.result : null) : local;
  const pagePending = remote && !current && Boolean(result);
  const start = result ? (result.page - 1) * result.pageSize : 0;
  return h("section", { className: "sk-management-card sk-ignored-sessions", "aria-label": t("忽略的会话"), "aria-busy": pagePending },
    h("h3", null, t("忽略的会话"), count ? " (" + count + ")" : ""),
    count ? h("div", { className: "sk-inline-actions" },
      h("input", { ref: input, className: "sk-input", type: "search", maxLength: 200, value: query,
        "aria-label": t("搜索会话"), placeholder: t("搜索会话"), onChange: event => search(event.target.value) }),
      query ? h("button", { type: "button", className: "sk-text", onClick: () => { search(""); input.current?.focus(); } }, t("清除搜索")) : null) : null,
    !count ? h("p", null, t("暂无忽略会话")) : current?.error && remote
      ? h("div", { role: "alert" }, h("p", null, current.error),
        h("button", { type: "button", className: "sk-btn", onClick: () => { setLoaded(null); setAttempt(n => n + 1); } }, t("重试")))
      : !result ? h("p", { role: "status" }, t("正在加载…")) : !result.total
        ? h("p", { role: "status" }, t("没有匹配的会话"))
        : h(React.Fragment, null, result.sessions.map(entry =>
          h("div", { className: "sk-management-row", key: entry.id },
            h("div", null, h("span", null, entry.title), entry.title !== entry.id ? h("small", { className: "sub" }, " · ", entry.id) : null),
            h("button", { className: "sk-btn", type: "button", disabled: busy || pagePending,
              onClick: () => run(() => command("session.unignore", { sessionId: entry.id }), t("已恢复扫描")),
            }, t("恢复扫描")))),
          taskCollectionPager(t("忽略的会话"), { page: result.page - 1, count: Math.ceil(result.total / result.pageSize),
            start, end: start + result.sessions.length, slots: result.total }, result.total, n => setPage(n + 1), false)));
}

function MaintenanceView({ data, reload, pushToast, startScan, onScanDetails, onBack, backLabel }) {
  const maintenance = data.maintenance || {};
  const pending = React.useRef(false);
  const [busy, setBusy] = React.useState(false);
  const [backup, setBackup] = React.useState(null);
  const [preview, setPreview] = React.useState(null);
  const [backupError, setBackupError] = React.useState("");
  const restoreBlocked = data.storage?.writable === false ? t("看板无法写入，恢复操作暂不可用。")
    : data.scan?.state === "running" ? t("请等待扫描结束后再恢复备份。") : "";
  const [points, setPoints] = React.useState(null);
  const [scanHistory, setScanHistory] = React.useState(null);
  const [pointsError, setPointsError] = React.useState("");
  const [historyError, setHistoryError] = React.useState("");
  const mountedRef = React.useRef(true);
  const pointsSeq = React.useRef(0);
  const historyOpen = React.useRef(false);
  const historyRequest = React.useRef(null);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; historyRequest.current?.abort(); };
  }, []);
  const [resetDays, setResetDays] = React.useState(() => Number(data.settings?.initialDays) || DEFAULT_INITIAL_DAYS);
  const [resetPlan, setResetPlan] = React.useState(null);
  React.useEffect(() => {
    const next = Number(data.settings?.initialDays);
    if (!resetPlan && Number.isFinite(next) && next >= 1) setResetDays(next);
  }, [data.settings?.initialDays]);
  const resetOptions = [...new Set([3, 7, 14, 30, resetDays])].sort((a, b) => a - b);
  const run = async (action, message, refresh = true) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      await action();
      if (message) pushToast(message, "info");
      if (refresh) await reload(true);
    } catch (cause) {
      pushToast(cause.message, "error");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const readPoints = async () => {
    const seq = ++pointsSeq.current;
    setPointsError("");
    try {
      const result = (await command("backup.points")).data;
      if (mountedRef.current && seq === pointsSeq.current) setPoints(result);
    } catch (error) {
      if (mountedRef.current && seq === pointsSeq.current) setPointsError(error.message);
    }
  };
  const readHistory = React.useCallback(async () => {
    historyRequest.current?.abort();
    const request = new AbortController();
    historyRequest.current = request;
    const current = () => mountedRef.current && historyOpen.current &&
      historyRequest.current === request && !request.signal.aborted;
    setHistoryError("");
    try {
      const result = (await command("scan.history", {}, request.signal)).data;
      if (current()) setScanHistory(result);
    } catch (error) {
      if (current()) setHistoryError(error.message);
    }
  }, []);
  const scanFinishedAt = data.scan?.finishedAt;
  React.useEffect(() => {
    if (scanFinishedAt && historyOpen.current) void readHistory();
  }, [scanFinishedAt, readHistory]);
  const clearPreview = () => {
    setBackup(null);
    setPreview(null);
    setBackupError("");
  };
  const uploadBackupFile = async (file, confirmation) => {
    const headers = { "Content-Type": "application/json" };
    if (confirmation) {
      headers["X-Super-Kanban-Expected-Saved-At"] = confirmation.expectedSavedAt;
      headers["X-Super-Kanban-Backup-Hash"] = confirmation.backupHash;
    }
    try {
      // Use the original bytes twice: preview is read-only and confirmation
      // checks those exact bytes, without holding a parsed board in the browser.
      return await apiRequest(confirmation ? "/backup/restore" : "/backup/preview", { method: "POST", headers, body: file });
    } finally {
      if (confirmation) invalidateBoardState();
    }
  };
  const showBackup = async (input, label) => {
    const result = input.file ? await uploadBackupFile(input.file) : await command("backup.preview", input);
    setBackup(input);
    setPreview({ ...result.data, filename: label });
  };
  const prepareBackup = (label, read) => run(async () => {
    clearPreview();
    try {
      await showBackup(await read(), label);
    } catch (error) {
      setBackupError(error.message);
    }
  }, null, false);
  const previewBackup = (file) => {
    if (!file) return;
    void prepareBackup(file.name, () => {
      const limit = maintenance.backupFileMaxBytes;
      if (limit > 0 && file.size > limit) throw new Error(t("备份超过 {0} MiB，无法通过网页导入或导出。请退出 DSH 后复制原机的整个看板存储目录。", [limit / 1024 ** 2]));
      return { file };
    });
  };

  return h("div", { className: "sk-collection sk-maintenance" },
    onBack ? h("div", { className: "sk-maint-bar" },
      h("button", { type: "button", className: "sk-btn ghost", onClick: onBack }, h(Icon, { name: "back", size: 14 }), backLabel || t("返回看板")),
      h("h2", null, t("维护与备份"))) : null,
    h("section", { className: "sk-management-card" },
      h("h3", null, t("扫描与存储")),
      data.scan?.state !== "running" ? h("p", null,
        data.scan?.startedAt ? h("strong", null, data.scan.workspaceTitle || t("全部工作区"), " · ") : null,
        data.scan?.message || t("尚未扫描")) : null,
      maintenance.parseFailures ? h("p", null, t("索引中有 {0} 个会话需要重新读取", [maintenance.parseFailures])) : null,
      h("details", { onToggle: (event) => {
        historyOpen.current = event.currentTarget.open;
        if (historyOpen.current) void readHistory();
        else historyRequest.current?.abort();
      } }, h("summary", null, t("最近扫描记录")),
        historyError ? h("div", { className: "sk-inline-actions" },
          h("p", { role: "alert" }, historyError),
          h("button", { className: "sk-btn", type: "button", onClick: readHistory }, t("重试"))) : scanHistory?.length ? scanHistory.map((entry) => h("div", { className: "sk-management-row", key: entry.startedAt },
          h("span", null, [scanTriggerLabel(entry), entry.workspaceTitle || t("全部工作区"), relTimeValue(entry.finishedAt)].filter(Boolean).join(" · "), h("small", { className: "sk-note-tiny" }, " · ", entry.message)),
          h("button", { className: "sk-btn", type: "button", onClick: () => onScanDetails(entry.startedAt) }, t("查看明细")))) :
          h("p", null, scanHistory ? t("暂无扫描记录") : t("正在读取扫描明细…"))),
      h("p", null, data.storage?.conflict === "state" ? t("其他 DSH 实例或本地工具已更新看板。本实例不会覆盖它；请关闭共用此目录的实例，再重启一个以载入最新数据。") : data.storage?.conflict === "cache" ? t("其他实例已更新会话缓存，本实例已暂停扫描。请关闭共用此目录的实例，再重启一个；任务仍可编辑。") : data.storage?.requiresRestart ? t("无法读取看板存储，请检查后重启 DSH")
        : data.storage?.writable === false ? t("存储暂不可写") : t("存储可用"),
        data.storage?.savedAt ? t(" · 最近保存 {0}", [relTimeValue(data.storage.savedAt)]) : ""),
      h("div", { className: "sk-batchbar" },
        h("button", { className: "sk-btn", type: "button", onClick: () => startScan("full"), disabled: data.scan?.state === "running" || busy }, t("扫描全部历史")),
        data.storage?.writable === false && !data.storage?.requiresRestart ? h("button", { className: "sk-btn", type: "button", disabled: busy, onClick: () => run(() => command("storage.retry"), t("看板已保存")) }, t("重试保存")) : null,
        h("button", { className: "sk-btn", type: "button", disabled: busy, onClick: () => run(downloadExport, t("已导出看板备份")) }, t("导出备份"))),
      h("div", { className: "sk-batchbar" },
        h("span", { className: "sk-batch-label" }, t("重置并重扫范围")),
        h(OptionPills, {
          label: t("重置并重扫范围"),
          value: resetDays,
          compact: true,
          disabled: busy || data.scan?.state === "running",
          onChange: (value) => {
            setResetDays(Number(value));
            setResetPlan(null);
          },
          options: resetOptions.map((days) => ({ value: days, label: t("最近 {0} 天", [days]) })),
        }),
        h("button", { className: "sk-btn", type: "button", disabled: busy || data.scan?.state === "running",
          onClick: () => run(async () => setResetPlan((await command("board.resetPreview")).data), null, false) }, t("重置自动任务并重扫"))),
      resetPlan ? h("div", { className: "sk-board-notice sk-maintenance-plan" },
        h("div", { className: "grow" },
          h("strong", null, t("将重建 {0} 项未手动整理的任务，并扫描最近 {1} 天", [resetPlan.count, resetDays])),
          h("p", null, t("人工编辑、人工验收、关联与文件凭据会保留。操作前会保存恢复点。")),
          resetPlan.titles.length ? h("details", null, h("summary", null, t("查看将重建的任务")),
            h("ul", null, resetPlan.titles.map((title, i) => h("li", { key: i }, title)),
              resetPlan.count > resetPlan.titles.length ? h("li", null, t("还有 {0} 项", [resetPlan.count - resetPlan.titles.length])) : null)) : null),
        h("button", { className: "sk-btn", type: "button", disabled: busy || data.scan?.state === "running", onClick: () => run(async () => {
          try {
            await command("board.reset", { days: resetDays, rescan: true, expectedSavedAt: resetPlan.expectedSavedAt });
          } catch (cause) {
            if (cause.code !== "revision-conflict") throw cause;
            setResetPlan((await command("board.resetPreview")).data);
            pushToast(t("看板已变化，已刷新预览，请再次确认"), "info");
            return;
          }
          setResetPlan(null);
          if (points) await readPoints();
          pushToast(t("已重置自动任务并开始按最近 {0} 天重扫", [resetDays]), "info");
        }) }, t("确认重置并重扫")),
        h("button", { className: "sk-btn", type: "button", disabled: busy, onClick: () => setResetPlan(null) }, t("取消"))) : null,
      h("details", { onToggle: (event) => {
        if (event.currentTarget.open) void readPoints();
      } }, h("summary", null, t("本机恢复点")),
        pointsError ? h("p", { role: "alert" }, pointsError) : points?.length ? points.map((point) => {
          const label = point.at ? `${point.reason === "reset" ? t("重置前") : t("恢复前")} · ${new Date(point.at).toLocaleString(displayLocale())}` : t("旧版恢复点");
          return h("div", { className: "sk-management-row", key: point.id }, h("span", null, label),
            h("button", { className: "sk-btn", type: "button", disabled: busy || data.scan?.state === "running",
              onClick: () => prepareBackup(label, () => ({ restorePointId: point.id })) }, t("预览恢复")));
        }) : h("p", null, points ? t("暂无恢复点") : t("正在读取恢复点…")),
        h("button", { className: "sk-btn", type: "button", disabled: busy, onClick: readPoints }, t("刷新"))),
      h("label", { className: "sk-field" }, t("选择备份以预览"),
        h("input", { type: "file", accept: ".json,application/json", disabled: busy,
          onChange: (event) => { const file = event.target.files?.[0]; event.target.value = ""; previewBackup(file); } })),
      backupError ? h("p", { role: "alert", className: "sk-error-detail" }, backupError) : null,
      preview ? h("div", { className: "sk-board-notice sk-restore-preview" },
        h("div", null,
          h("strong", null, preview.filename),
          h("p", null, t("任务 {0} → {1}", [preview.current, preview.incoming]),
            Number.isInteger(preview.incomingProjects) ? t(" · 项目 {0} → {1}", [preview.currentProjects, preview.incomingProjects]) : null,
            Number.isInteger(preview.incomingIdeas) ? t(" · 灵感便签 {0} → {1}", [preview.currentIdeas, preview.incomingIdeas]) : null),
          h("p", { className: "sub" }, restoreBlocked || t("恢复后将替换当前看板数据。系统会先保存本机恢复点。"))),
        h("div", { className: "sk-inline-actions" },
          h("button", { className: "sk-btn", type: "button", disabled: busy, onClick: clearPreview }, t("取消")),
          h("button", { className: "sk-btn danger", type: "button", disabled: busy || Boolean(restoreBlocked), onClick: () => run(async () => {
            try {
              if (backup.file) await uploadBackupFile(backup.file, preview);
              else await command("backup.restore", { ...backup, expectedSavedAt: preview.expectedSavedAt, backupHash: preview.backupHash });
            } catch (cause) {
              if (cause.code !== "revision-conflict") throw cause;
              clearPreview();
              try {
                await showBackup(backup, preview.filename);
                pushToast(t("看板已变化，已刷新预览，请再次确认"), "info");
              } catch (error) { setBackupError(error.message); }
              return;
            }
            clearPreview();
            if (points) await readPoints();
            pushToast(t("备份已恢复，已保留恢复前的快照"), "info");
          }) }, t("确认恢复")))) : null),
    h("section", { className: "sk-management-card" },
      h("h3", null, t("回收站与合并记录")),
      (maintenance.recovery || []).length ? maintenance.recovery.slice().reverse().map((entry) =>
        h("div", { className: "sk-management-row", key: entry.receipt || entry.id },
          h("span", null, entry.title),
          h("button", { type: "button", className: "sk-btn", disabled: busy,
            onClick: () => run(async () => {
              if (!entry.receipt) throw new Error(t("当前版本不能核对这条回收记录。请重启并更新看板后重试。"));
              let restored;
              try { ({data: restored} = await command("task.restoreReviewed", {id: entry.id, receipt: entry.receipt})); }
              catch (cause) {
                if (cause.code === "revision-conflict") await reload(true);
                if (cause.code === "unknown-op") throw new Error(t("当前版本不能核对这条回收记录。请重启并更新看板后重试。"));
                throw cause;
              }
              const skipped = restored?.skippedRelations || 0;
              const deferred = restored?.deferredRelations || 0;
              const outcome = skipped ? t("已恢复任务，{0} 条关系因冲突或目标不存在而跳过。", [skipped]) : t("任务已恢复");
              pushToast(deferred ? outcome + " " + t("还有 {0} 条关系将在同批任务恢复后重新核对。", [deferred]) : outcome, "info");
            }, null),
          }, entry.kind === "merge" ? t("撤销合并") : t("恢复")))) : h("p", null, t("暂无可恢复任务"))),
    h(IgnoredSessionList, { maintenance, revision: data.storage?.savedAt, busy, run }));
}
