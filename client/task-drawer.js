function taskDraftText(draft) {
  // Include every editable field, not only the patch. Keep multiline content verbatim.
  return Object.entries(draft).map(([field, value]) => lockedFieldLabel(field) + "\n" + (value ?? "")).join("\n\n");
}

function TaskDrawer({ task, missingSource = false, onDraftStatus, onDiscardDraft, signal, tasks, workspaces, projects = [], onOpenTask, prevTaskId, nextTaskId, initialEditing = false, ctxProps, settings, desktopFiles, onClose, onChanged, onAskChat, pushToast }) {
  const host = (ctxProps && ctxProps.host) || {};
  const goal = goalInfoOf(task);
  const session = sessionContextOf(task);
  const locked = Array.isArray(task.lockedFields) ? task.lockedFields : [];
  const issuePanel = React.useRef(null);
  const openIssues = () => {
    const panel = issuePanel.current;
    if (!panel) return;
    panel.open = true;
    panel.scrollIntoView({ block: "nearest" });
    panel.querySelector("summary")?.focus({ preventScroll: true });
  };
  const currentEditValues = () => ({
    title: task.title || "",
    goal: (goal && goal.text) || "",
    acceptanceCriteria: task.acceptanceCriteria || "",
    projectId: task.projectId || "",
    notes: task.notes || "",
    dueDate: task.dueDate || "",
    status: task.status || "backlog",
    priority: task.priority || "P2",
    progress: pct(task.progress),
  });
  const [draft, setDraft] = React.useState(currentEditValues);
  const [editing, setEditing] = React.useState(() => Boolean(initialEditing));
  const [quickBusy, setQuickBusy] = React.useState("");
  const [planningFocus, setPlanningFocus] = React.useState(null);
  const [saving, setSaving] = React.useState(false);
  const pendingSave = React.useRef(false);
  const saveOrigin = React.useRef(null);
  const editButton = React.useRef(null);
  const [factsExpanded, setFactsExpanded] = React.useState(false);
  const [subtasksExpanded, setSubtasksExpanded] = React.useState(false);
  const [evidenceOpen, setEvidenceOpen] = React.useState(false);
  const [evidenceSession, setEvidenceSession] = React.useState("");
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [expandedEvidence, setExpandedEvidence] = React.useState({});
  const [moreAnchor, setMoreAnchor] = React.useState(null);
  const [footerAnchor, setFooterAnchor] = React.useState(null);
  const continueTrigger = React.useRef(null);
  const [continueOpen, setContinueOpen] = React.useState(false);
  const [continueTarget, setContinueTarget] = React.useState("session");
  const [continuePurpose, setContinuePurpose] = React.useState("continue");
  const [acceptBusy, setAcceptBusy] = React.useState(false);
  const [newSubtask, setNewSubtask] = React.useState("");
  const [subtaskBusy, setSubtaskBusy] = React.useState("");
  const [optimisticSubtasks, setOptimisticSubtasks] = React.useState(null);
  const deletion = useTaskDeleteReview(moreAnchor ? task : null, pushToast);
  const editBase = React.useRef(null);
  const [missingId, setMissingId] = React.useState(null);
  const missing = missingSource || missingId === task.id;
  const missingRef = React.useRef(missing);
  const [confirmDiscard, setConfirmDiscard] = React.useState(false);
  const recoveryText = React.useRef(null);
  const discardTrigger = React.useRef(null);
  const cancelDiscard = React.useRef(null);
  const [analyzeBusy, setAnalyzeBusy] = React.useState(false);
  const dialogRef = React.useRef(null);
  const titleId = React.useId();

  const subtasks = optimisticSubtasks || subtasksOf(task);
  const subtaskDone = subtasks.filter((item) => item.done).length;
  const facts = keyFactsOf(task);
  const artifacts = artifactsOf(task);
  const primaryArtifact = primaryArtifactOf(artifacts);
  const otherArtifacts = artifacts.filter((item) => item !== primaryArtifact);
  const pending = task.pendingSessions || [];
  const ready = signal?.kind === "acceptance";
  const accepted = isAccepted(task);
  const canAccept = canAcceptTask(task, primaryArtifact);
  const nextSteps = Array.isArray(task.nextSteps) ? task.nextSteps : [];
  const aiInfo = aiInfoOf(task);
  // 新旧兼容：有 provider 时显示「provider 显示名 / model」；旧任务只有 model 时保持单模型名样式。
  const aiModelText =
    aiInfo && aiInfo.engine === "llm"
      ? [aiInfo.provider ? providerLabel(aiInfo.provider) : "", aiInfo.model].filter(Boolean).join(" / ")
      : "";
  // 「可能已过期」只在会话在研判之后又产生了活动时提示：没有新活动时，
  // 旧研判仍然有效；按扫描间隔判断会让所有旧任务都误报过期。
  const lastActivityAt = Number((task.sessionContext && task.sessionContext.lastActivityAt) || task.lastActivityAt) || 0;
  const aiStale = Boolean(aiInfo && aiInfo.analyzedAt && lastActivityAt > aiInfo.analyzedAt);
  const evidence = (task.evidence || []).slice(0, 8).sort((a, b) => (b.time || 0) - (a.time || 0) || (b.seq || 0) - (a.seq || 0));
  const evidenceSources = new Map(evidence.filter((item) => item.sessionId).map((item) => [item.sessionId, item.sessionTitle || item.sessionId]));
  const evidenceScope = evidenceSources.has(evidenceSession) ? evidenceSession : "";
  const visibleEvidence = evidenceScope ? evidence.filter((item) => item.sessionId === evidenceScope) : evidence;
  const history = Array.isArray(task.history) ? task.history.slice().reverse().slice(0, 20) : [];

  const resetDraft = () => {
    const values = currentEditValues();
    editBase.current = { values, updatedAt: task.updatedAt };
    setDraft(values);
  };

  const editPlanning = (field) => {
    resetDraft();
    setPlanningFocus(field);
    setEditing(true);
  };

  React.useLayoutEffect(() => {
    if (!editing || !planningFocus) return;
    dialogRef.current?.querySelector(`[data-planning-field="${planningFocus}"]`)?.focus();
    setPlanningFocus(null);
  }, [editing, planningFocus]);

  const values = currentEditValues();
  const changes = draftChanges(editBase.current?.values || values, draft, values);
  const dirty = editing && Object.keys(changes.patch).length > 0;
  React.useLayoutEffect(() => {
    missingRef.current = missing;
    onDraftStatus?.(task, dirty, missing);
  }, [task, dirty, missing, onDraftStatus]);
  React.useLayoutEffect(() => {
    if (missing) recoveryText.current?.focus({ preventScroll: true });
  }, [missing]);
  React.useLayoutEffect(() => {
    if (confirmDiscard) cancelDiscard.current?.focus({ preventScroll: true });
  }, [confirmDiscard]);
  React.useLayoutEffect(() => {
    // Disabling a fieldset can put keyboard focus on the document body. On a
    // failed write, return to the draft; on success return to its edit button.
    if (saving || !saveOrigin.current) return;
    const origin = saveOrigin.current;
    saveOrigin.current = null;
    const root = dialogRef.current;
    const doc = root?.ownerDocument;
    if (missing || !root?.isConnected || !doc ||
        (doc.activeElement !== doc.body && doc.activeElement !== root && doc.activeElement !== origin)) return;
    const fallback = () => root.querySelector(".sk-edit-conflict button, .sk-edit-fields input");
    const target = editing ? (root.contains(origin) && !origin.matches(":disabled") ? origin : fallback()) : editButton.current;
    target?.focus({ preventScroll: true });
  }, [saving, editing, missing]);
  const cancelDraftDiscard = () => {
    setConfirmDiscard(false);
    discardTrigger.current?.focus({ preventScroll: true });
  };
  const warnDirty = () => pushToast(missing ? t("原任务已移出看板，未保存的草稿仍在这里。") : t("请先保存或点击「取消」退出编辑"), "info");
  const rebaseDraft = (preserveConflicts) => {
    if (pendingSave.current) return;
    const patch = Object.fromEntries(Object.entries(changes.patch)
      .filter(([field]) => preserveConflicts || !changes.conflicts.includes(field)));
    editBase.current = { values, updatedAt: task.updatedAt };
    setDraft({ ...values, ...patch });
  };

  // 只在切换到另一张任务卡时重置编辑态与子状态；首次挂载须保留 initialEditing（如菜单「编辑任务」）。
  const prevTaskIdRef = React.useRef(task.id);
  React.useEffect(() => {
    resetDraft();
    if (prevTaskIdRef.current !== task.id) {
      prevTaskIdRef.current = task.id;
      setEditing(Boolean(initialEditing));
      setOptimisticSubtasks(null);
      deletion.clear();
      setNewSubtask("");
      setMoreAnchor(null);
      setFooterAnchor(null);
      setContinueOpen(false);
      setEvidenceSession("");
      setExpandedEvidence({});
    }
  }, [task.id]);

  React.useEffect(() => {
    setOptimisticSubtasks(null);
  }, [task.updatedAt]);
  React.useEffect(() => {
    if (!missing && editing && !saving && editBase.current?.updatedAt !== task.updatedAt && !changes.conflicts.length) rebaseDraft(true);
  }, [task.updatedAt, draft, editing, saving, missing]);

  // S10：菜单关闭 / 点别处时复位「确认删除」，避免下次打开菜单直接显示「确认删除任务」。
  const closeMore = () => {
    setMoreAnchor(null);
    deletion.clear();
  };

  // Esc 分层：先收起抽屉内浮层 / 退出编辑，最后才关闭抽屉；「继续此任务」弹窗自己处理 Esc。
  const handleEscape = () => {
    if (missing) {
      if (confirmDiscard) cancelDraftDiscard();
      else warnDirty();
      return;
    }
    if (pendingSave.current || continueOpen) return;
    if (moreAnchor) {
      closeMore();
      return;
    }
    if (footerAnchor) {
      setFooterAnchor(null);
      return;
    }
    if (editing) {
      if (dirty) return warnDirty();
      resetDraft();
      setEditing(false);
      return;
    }
    if (deletion.confirmed) {
      deletion.clear();
      return;
    }
    onClose();
  };
  const requestClose = () => {
    if (pendingSave.current) return;
    if (missing || dirty) return warnDirty();
    onClose();
  };
  useDialogFocus(dialogRef, handleEscape);
  useBodyScrollLock();

  const update = (patch) => {
    if (!pendingSave.current) setDraft((value) => ({ ...value, ...patch }));
  };

  const save = async () => {
    if (pendingSave.current || missingRef.current || changes.conflicts.length) return;
    if (Object.hasOwn(changes.patch, "title") && !String(changes.patch.title || "").trim()) {
      pushToast(t("标题不能为空"), "error");
      return;
    }
    // Lock synchronously: a queued change or second shortcut can precede
    // React committing the native disabled controls.
    pendingSave.current = true;
    const root = dialogRef.current;
    const focused = root?.ownerDocument?.activeElement;
    saveOrigin.current = focused && root.contains(focused) ? focused : null;
    setSaving(true);
    try {
      const patch = Object.fromEntries(Object.entries(changes.patch).map(([field, value]) =>
        [field, typeof value === "string" ? value.trim() : value]));
      const changed = Object.keys(patch);
      if (changed.length) await command("task.update", { id: task.id, patch,
        lockFields: changed.filter((field) => EDITABLE_FIELDS.includes(field)), expectedUpdatedAt: task.updatedAt });
      if (missingRef.current) return; // A newer board refresh already removed this card.
      pushToast(t("已保存"), "info");
      setEditing(false);
      resetDraft();
      await onChanged();
    } catch (cause) {
      if (cause.status === 404 && cause.message === "task-not-found") {
        // A deletion can win the race before the next board refresh reaches this window.
        missingRef.current = true;
        setMissingId(task.id);
        await onChanged();
      } else {
        pushToast(t("保存失败：") + cause.message, "error");
        if (cause.status === 409) await onChanged();
      }
    } finally {
      pendingSave.current = false;
      setSaving(false);
    }
  };

  if (missing) {
    const text = taskDraftText(draft);
    const copy = async () => {
      const ok = await copyToClipboard(text);
      if (!ok) {
        recoveryText.current?.focus();
        recoveryText.current?.select();
      }
      pushToast(ok ? t("{0}已复制", [t("未保存的任务草稿")]) : t("浏览器拦截了剪贴板，请手动复制"), ok ? "info" : "error");
    };
    return h(React.Fragment, null,
      h("div", { className: "sk-mask", onClick: requestClose, "aria-hidden": "true" }),
      h("aside", { className: "sk-drawer sk-drawer-v3", ref: dialogRef, role: "dialog", "aria-modal": "true", "aria-labelledby": titleId },
        h("header", { className: "sk-drawer-head" }, h("h2", { className: "sk-drawer-title-v3", id: titleId }, t("未保存的任务草稿"))),
        h("div", { className: "sk-drawer-body" }, h("div", { className: "sk-drawer-sec" },
          h("p", { role: "alert" }, t("原任务已移出看板，未保存的草稿仍在这里。")),
          h("textarea", { ref: recoveryText, className: "sk-textarea", "aria-label": t("未保存的任务草稿"), rows: 12, readOnly: true, value: text }))),
        h("footer", { className: "sk-drawer-foot" },
          h("button", { type: "button", className: "sk-btn primary", onClick: copy }, t("复制完整草稿")),
          h("button", { type: "button", className: "sk-btn ghost", ref: discardTrigger, "aria-expanded": confirmDiscard,
            onClick: () => setConfirmDiscard(!confirmDiscard) }, t("放弃草稿并关闭")),
          confirmDiscard ? h("div", { role: "group", "aria-label": t("确认放弃草稿") },
            h("button", { type: "button", className: "sk-btn ghost", ref: cancelDiscard, onClick: cancelDraftDiscard }, t("取消")),
            h("button", { type: "button", className: "sk-btn danger", onClick: onDiscardDraft || onClose }, t("确认放弃草稿"))) : null)));
  }

  const run = async (label, fn, toastText) => {
    try {
      await fn();
      if (toastText) pushToast(toastText, "info");
      await onChanged();
    } catch (cause) {
      pushToast(label + t("失败：") + cause.message, "error");
      if (cause.status === 409) await onChanged();
    }
  };

  const quickPatch = async (patch, label) => {
    if (quickBusy) return;
    const keys = Object.keys(patch);
    const lockFields = keys.filter((field) => EDITABLE_FIELDS.includes(field));
    setQuickBusy(keys[0] || "patch");
    try {
      await command("task.update", { id: task.id, patch, ...(lockFields.length ? { lockFields } : {}), expectedUpdatedAt: task.updatedAt });
      if (label) pushToast(label, "info");
      await onChanged();
    } catch (cause) {
      pushToast(t("更新失败：") + cause.message, "error");
      if (cause.status === 409) await onChanged();
    } finally {
      setQuickBusy("");
    }
  };

  const acceptTask = async () => {
    if (acceptBusy || accepted || unfinishedSubtasks(task)) return;
    setAcceptBusy(true);
    try {
      await command("task.accept", { id: task.id, expectedUpdatedAt: task.updatedAt });
      await onChanged();
      pushToast(t("已确认验收"), "info");
    } catch (cause) {
      pushToast(t("验收失败：") + cause.message, "error");
      if (cause.status === 409) await onChanged();
    } finally {
      setAcceptBusy(false);
    }
  };

  const toggleLock = () => {
    if (locked.length > 0) {
      run(t("解锁"), () => command("task.unlock", { id: task.id, expectedUpdatedAt: task.updatedAt }), t("已交还 AI 维护"));
    } else {
      run(t("锁定"), () => command("task.update", { id: task.id, patch: {}, lockFields: EDITABLE_FIELDS, expectedUpdatedAt: task.updatedAt }), t("已锁定字段"));
    }
  };

  const importTodos = async () => {
    setSubtaskBusy("import");
    try {
      await command("task.importTodos", { id: task.id, expectedUpdatedAt: task.updatedAt });
      pushToast(t("已从会话导入待办"), "info");
      await onChanged();
    } catch (cause) {
      pushToast(t("导入待办失败：") + cause.message, "error");
      if (cause.status === 409) await onChanged();
    } finally {
      setSubtaskBusy("");
    }
  };

  const toggleSubtask = async (item) => {
    if (subtaskBusy) return;
    const nextDone = !item.done;
    const before = subtasks;
    setSubtaskBusy(`toggle:${item.id}`);
    setOptimisticSubtasks(subtasks.map((entry) => (entry.id === item.id ? { ...entry, done: nextDone } : entry)));
    try {
      await command("task.toggleSubtask", { id: task.id, subtaskId: item.id, done: nextDone, expectedUpdatedAt: task.updatedAt });
      await onChanged();
    } catch (cause) {
      setOptimisticSubtasks(before);
      pushToast(t("子任务更新失败：") + cause.message, "error");
      if (cause.status === 409) await onChanged();
    } finally {
      setSubtaskBusy("");
    }
  };

  const addSubtask = async () => {
    const text = newSubtask.trim();
    if (!text) return;
    setSubtaskBusy("add");
    try {
      await command("task.addSubtask", { id: task.id, text, expectedUpdatedAt: task.updatedAt });
      setNewSubtask("");
      await onChanged();
    } catch (cause) {
      pushToast(t("新增子任务失败：") + cause.message, "error");
      if (cause.status === 409) await onChanged();
    } finally {
      setSubtaskBusy("");
    }
  };

  const removeSubtask = async (item) => {
    if (subtaskBusy) return;
    const before = subtasks;
    setSubtaskBusy(`del:${item.id}`);
    setOptimisticSubtasks(subtasks.filter((entry) => entry.id !== item.id));
    try {
      await command("task.removeSubtask", { id: task.id, subtaskId: item.id, expectedUpdatedAt: task.updatedAt });
      await onChanged();
    } catch (cause) {
      setOptimisticSubtasks(before);
      pushToast(t("删除子任务失败：") + cause.message, "error");
      if (cause.status === 409) await onChanged();
    } finally {
      setSubtaskBusy("");
    }
  };

  const openSourceSession = (id) => {
    if (dirty) return warnDirty();
    const fn = ctxProps && ctxProps.openSession;
    if (typeof fn === "function" && fn(id)) {
      onClose();
      return;
    }
    pushToast(t("当前环境不支持跳转会话"), "error");
  };
  const openSession = () => openSourceSession(session.sessionId);

  const artifactButton = (artifact) => h(ArtifactEntry, {
    key: artifact.id, artifact, task, host, desktopFiles, pushToast, onPreview: onClose,
  });

  const startContinue = (target, purpose) => {
    continueTrigger.current = document.activeElement;
    setContinueTarget(target);
    setContinuePurpose(purpose);
    setContinueOpen(true);
  };

  const openTerminal = () => {
    const ok = host.openTerminal ? host.openTerminal() : false;
    if (!ok) {
      pushToast(t("当前环境无法打开终端"), "error");
      return;
    }
    onClose();
  };

  const copySessionId = async () => {
    const ok = await copyToClipboard(session.sessionId);
    pushToast(ok ? t("会话 ID 已复制") : t("浏览器拦截了剪贴板，请手动复制"), ok ? "info" : "error");
  };

  const removeTask = async () => {
    const reviewed = deletion.begin(t("再次点击「删除任务」确认删除"));
    if (!reviewed) return;
    try {
      await command("task.delete", reviewed);
      pushToast(t("任务已移到回收站"), "info");
      onClose();
      await onChanged();
    } catch (cause) {
      pushToast(t("删除失败：") + cause.message, "error");
      if (cause.status === 409) await onChanged();
    } finally { deletion.finish(); }
  };

  // 立即对来源会话重跑一次研判（Host 在扫描中会返回冲突错误；AI 不可用时自动降级规则）。
  const analyzeNow = async () => {
    if (analyzeBusy) return;
    setAnalyzeBusy(true);
    try {
      const res = await command("task.analyze", { id: task.id });
      const data = (res && res.data) || {};
      const details = [];
      if (data.engine && !data.ignored) details.push(data.engine === "llm" ? t("AI 引擎") : t("规则引擎"));
      if (Number(data.aiCalls) > 0) details.push(t("{0} 次 AI 调用", [data.aiCalls]));
      if (Number(data.tokens) > 0) details.push(`${fmtTokens(data.tokens)} tokens`);
      const message = String(data.message || t("任务已重新研判"));
      pushToast(details.length ? `${message} · ${details.join(" · ")}` : message, "info");
      await onChanged();
    } catch (cause) {
      pushToast(analyzeErrorToast(cause), "error");
    } finally {
      setAnalyzeBusy(false);
    }
  };

  const drawerMenuItems = [
    { label: task.pinned ? t("取消置顶") : t("置顶任务"), icon: "arrow", run: () => run(t("置顶"), () => command("task.pin", { id: task.id, pinned: !task.pinned, expectedUpdatedAt: task.updatedAt }), task.pinned ? t("已取消置顶") : t("已置顶")) },
    { label: t("编辑详情"), icon: "edit", run: () => { resetDraft(); setEditing(true); } },
    { label: t("复制任务标题"), icon: "copy", run: () => copyWithToast(task.title, t("任务标题"), pushToast) },
    { label: analyzeBusy ? t("重新研判中…") : t("重新研判"), icon: "spark", disabled: analyzeBusy, run: analyzeNow },
    { label: locked.length ? t("解锁字段") : t("锁定字段"), icon: locked.length ? "unlock" : "lock", run: toggleLock },
    "divider",
    { label: task.archived ? t("恢复任务") : t("归档任务"), icon: "archive", run: () => run(task.archived ? t("恢复") : t("归档"), async () => {
      await command("task.archive", { id: task.id, archived: !task.archived, expectedUpdatedAt: task.updatedAt });
      if (!task.archived) onClose();
    }, task.archived ? t("已恢复") : t("已归档")) },
    // S10：删除二次确认在菜单内原位完成（keepOpen），菜单一关闭就复位，避免下次打开直接显示「确认删除任务」。
    { id: "delete-task", label: deletion.busy ? t("处理中…") : deletion.confirmed ? t("确认删除任务") : t("删除任务"), icon: "trash", danger: true, keepOpen: true, disabled: deletion.busy, run: removeTask },
  ];
  const footerMenuItems = [
    { label: t("新会话继续"), icon: "spark", run: () => startContinue("newSession", "continue") },
    { label: t("打开终端"), icon: "tool", run: openTerminal },
    { label: t("复制会话 ID"), icon: "copy", disabled: !session.sessionId, run: copySessionId },
  ];

  const subtaskRows = (subtasksExpanded ? subtasks : subtasks.slice(0, 8)).map((item) =>
    h(
      "div",
      { key: item.id, className: cx("sk-subtask", item.done && "done") },
      h(
        "button",
        {
          type: "button",
          className: "sk-subtask-toggle",
          "aria-pressed": item.done,
          "aria-label": item.done ? t("标记未完成：{0}", [item.text]) : t("标记完成：{0}", [item.text]),
          onClick: () => toggleSubtask(item),
        },
        h("span", { className: "sk-subtask-box" }, item.done ? h(Icon, { name: "check", size: 10 }) : null),
        h("span", { className: "sk-subtask-text" }, item.text),
      ),
      h(
        "button",
        { type: "button", className: "sk-subtask-del", title: t("删除子任务"), "aria-label": t("删除子任务：{0}", [item.text]), onClick: () => removeSubtask(item) },
        h(Icon, { name: "close", size: 11 }),
      ),
    ),
  );

  return h(
    React.Fragment,
    null,
    h("div", {
      className: "sk-mask",
      onClick: requestClose,
      "aria-hidden": "true",
    }),
    h(
      "aside",
      {
        className: "sk-drawer sk-drawer-v3",
        ref: dialogRef,
        role: "dialog",
        "aria-modal": continueOpen ? undefined : "true",
        inert: inertProp(continueOpen),
        "aria-labelledby": titleId,
        onClick: (event) => event.stopPropagation(),
        onKeyDown: (event) => {
          if (event.defaultPrevented || isComposingKey(event)) return;
          if (editing && (event.metaKey || event.ctrlKey) && event.key === "Enter" && !saving && !changes.conflicts.length) {
            event.preventDefault();
            void save();
          } else if (!editing && onOpenTask && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
              (event.key === "ArrowUp" || event.key === "ArrowDown")) {
            // Native selects/date pickers and inline editors own their arrows, even outside edit mode.
            const target = event.target;
            if (target?.isContentEditable || target?.closest?.(
              'input, textarea, select, form, [role="textbox"], [role="combobox"], [role="listbox"], [role="menu"], [role="tablist"], [role="slider"], [role="spinbutton"], .sk-pills, .sk-subtask-add'
            ) || target?.closest?.('[role="dialog"], [role="alertdialog"]') !== event.currentTarget) return;
            const id = event.key === "ArrowUp" ? prevTaskId : nextTaskId;
            if (!id) return;
            event.preventDefault();
            onOpenTask(id);
          }
        },
      },
      h(
        "header",
        { className: "sk-drawer-head" },
        h(
          "button",
          { type: "button", className: "sk-iconbtn-v3 sk-drawer-back", title: t("返回（Esc）"), "aria-label": t("关闭任务详情"), onClick: requestClose },
          h(Icon, { name: "back", size: 16 }),
        ),
        h("div", { className: "sk-drawer-head-text" }, h("div", { className: "sk-drawer-kicker" }, taskScopeLabel(task) || t("任务")), h("h2", { className: "sk-drawer-title-v3", id: titleId, title: task.title }, task.title)),
        (prevTaskId || nextTaskId) && onOpenTask ? h("div", { className: "sk-drawer-pager" },
          h("button", { type: "button", className: "sk-iconbtn-v3", disabled: editing || !prevTaskId, title: t("上一项任务（Alt+↑）"), "aria-label": t("上一项任务"),
            onClick: () => prevTaskId && onOpenTask(prevTaskId) }, h(Icon, { name: "chevronDown", size: 13, className: "sk-icon-flip" })),
          h("button", { type: "button", className: "sk-iconbtn-v3", disabled: editing || !nextTaskId, title: t("下一项任务（Alt+↓）"), "aria-label": t("下一项任务"),
            onClick: () => nextTaskId && onOpenTask(nextTaskId) }, h(Icon, { name: "chevronDown", size: 13 }))) : null,
        !editing && h(QuickMenuButton, { label: t("更多任务操作"), expanded: Boolean(moreAnchor), onOpen: (anchor) => anchor ? setMoreAnchor(anchor) : closeMore() }),
        moreAnchor ? h(QuickMenu, { anchor: moreAnchor, label: t("更多任务操作"), items: drawerMenuItems, onClose: closeMore }) : null,
      ),
      h(
        "div",
        { className: "sk-drawer-body" },
        h(
          "div",
          { className: "sk-drawer-sec" },
          h(
            "div",
            { className: "sk-drawer-sec-head" },
            h("span", { className: "sk-drawer-sec-title" }, t("任务概览")),
            locked.length > 0 && !editing ? h("button", {
              type: "button",
              className: "sk-lock-badge",
              title: t("已手动锁定：{0}，点击解锁并交还 AI 自动维护", [locked.map((field) => lockedFieldLabel(field)).join(listSeparator())]),
              onClick: toggleLock,
            }, h(Icon, { name: "lock", size: 11 }), t("已锁定 {0} 项", [locked.length])) : null,
            h("span", { className: "sk-grow" }),
            !editing ? h(
              "button",
              {
                type: "button",
                className: "sk-text", ref: editButton, disabled: saving,
                onClick: () => { resetDraft(); setEditing(true); },
              },
              t("编辑"),
            ) : null,
          ),
          editing
            ? h(
                "fieldset",
                { className: "sk-edit-fields", disabled: saving, "aria-busy": saving, "aria-label": t("编辑任务") },
                h("div", { className: "sk-edit-row" }, h("span", { className: "sk-edit-label" }, t("标题")), h("input", { className: "sk-input", "aria-label": t("标题"), value: draft.title, maxLength: TEXT_LIMITS.title, onChange: (event) => update({ title: event.target.value }) })),
                h("div", { className: "sk-edit-row" }, h("span", { className: "sk-edit-label" }, t("目标")), h("textarea", { className: "sk-textarea", "aria-label": t("目标"), value: draft.goal, maxLength: TEXT_LIMITS.goal, rows: 3, onChange: (event) => update({ goal: event.target.value }) })),
                h("label", { className: "sk-field" }, t("验收条件"),
                  h("textarea", { className: "sk-textarea", value: draft.acceptanceCriteria, maxLength: TEXT_LIMITS.acceptanceCriteria,
                    rows: 3, placeholder: t("写下可检查的结果或验证步骤"), onChange: (event) => update({ acceptanceCriteria: event.target.value }) })),
                h(TaskPlanningFields, { values: draft, update, projects }),
                h(
                  "div",
                  { className: "sk-edit-row" },
                  h("span", { className: "sk-edit-label" }, t("状态")),
                  h(OptionPills, {
                    label: t("状态"),
                    value: draft.status,
                    compact: true,
                    disabled: Boolean(task.archived),
                    onChange: (value) => update({ status: value }),
                    options: STATUS_ORDER.map((status) => ({ value: status, label: STATUS_META[status].label, dot: "is-" + status })),
                  }),
                  task.archived ? h("span", { className: "sk-note-tiny" }, t("请先恢复归档任务再更改状态")) : null,
                ),
                h(
                  "div",
                  { className: "sk-edit-row" },
                  h("span", { className: "sk-edit-label" }, t("优先级")),
                  h(OptionPills, {
                    label: t("优先级"),
                    value: draft.priority,
                    compact: true,
                    onChange: (value) => update({ priority: value }),
                    options: PRIORITY_ORDER.map((priority) => ({ value: priority, label: priority })),
                  }),
                ),
                h(
                  "div",
                  { className: "sk-edit-row" },
                  h("span", { className: "sk-edit-label" }, t("进度")),
                  h("input", {
                    className: "sk-slider",
                    type: "range",
                    min: 0,
                    max: 100,
                    step: 5,
                    "aria-label": t("进度"),
                    value: draft.progress === null ? 0 : draft.progress,
                    onChange: (event) => update({ progress: Number(event.target.value) }),
                  }),
                  h("span", { className: "sk-note-tiny" }, draft.progress === null ? "—" : draft.progress + "%"),
                ),
              )
            : h(
                React.Fragment,
                null,
                h("div", { className: "sk-drawer-inline-props" },
                  h("div", { className: "sk-drawer-prop-row" },
                    h("span", { className: "sk-drawer-prop-label" }, t("状态")),
                    h(OptionPills, {
                      label: t("状态"),
                      value: statusOf(task),
                      compact: true,
                      disabled: Boolean(quickBusy) || task.archived,
                      onChange: (nextStatus) => {
                        if (nextStatus !== statusOf(task)) void quickPatch({ status: nextStatus }, t("已移动到「{0}」", [STATUS_META[nextStatus].label]));
                      },
                      options: STATUS_ORDER.map((status) => ({ value: status, label: STATUS_META[status].label, dot: "is-" + status })),
                    })),
                  h("div", { className: "sk-drawer-prop-row" },
                    h("span", { className: "sk-drawer-prop-label" }, t("优先级")),
                    h(OptionPills, {
                      label: t("优先级"),
                      value: task.priority || "P2",
                      compact: true,
                      disabled: Boolean(quickBusy),
                      onChange: (nextPriority) => {
                        if (nextPriority !== (task.priority || "P2")) void quickPatch({ priority: nextPriority }, t("优先级已设为 {0}", [nextPriority]));
                      },
                      options: PRIORITY_ORDER.map((priority) => ({ value: priority, label: priority })),
                    }),
                    h("span", { className: "sk-note-tiny" }, taskProgressLabel(task)),
                    task.completionBasis && task.status === "done" && subtasks.length ? h("span", { className: "sk-note-tiny" }, COMPLETION_LABELS[task.completionBasis]) : null),
                  (() => {
                    const visibleProjects = projects.filter((project) => !project.archived || project.id === task.projectId);
                    const inlineProjectPills = visibleProjects.length > 0 && visibleProjects.length <= 4;
                    return h(React.Fragment, null,
                      inlineProjectPills ? h("div", { className: "sk-drawer-prop-row" },
                        h("span", { className: "sk-drawer-prop-label" }, t("项目")),
                        h(OptionPills, {
                          label: t("所属项目"),
                          value: task.projectId || "",
                          compact: true,
                          disabled: Boolean(quickBusy),
                          onChange: (nextVal) => {
                            const nextProj = nextVal || null;
                            if ((task.projectId || null) !== nextProj) void quickPatch({ projectId: nextProj }, t("已更新项目归属"));
                          },
                          options: [
                            { value: "", label: t("未归属") },
                            ...visibleProjects.map((project) => ({
                              value: project.id,
                              label: project.name + (project.archived ? t("（已归档）") : ""),
                            })),
                          ],
                        })) : null,
                      h("div", { className: "sk-drawer-prop-row" },
                        h("span", { className: "sk-drawer-prop-label" }, t("计划")),
                        h("div", { className: "sk-drawer-prop-inline" },
                          !inlineProjectPills && visibleProjects.length > 0 ? h("select", {
                            className: "sk-select sk-select-compact",
                            "aria-label": t("所属项目"),
                            value: task.projectId || "",
                            disabled: Boolean(quickBusy),
                            onChange: (event) => {
                              const nextProj = event.target.value || null;
                              if ((task.projectId || null) !== nextProj) void quickPatch({ projectId: nextProj }, t("已更新项目归属"));
                            },
                          },
                            h("option", { value: "" }, t("未归属项目")),
                            visibleProjects.map((project) => h("option", { key: project.id, value: project.id }, project.name + (project.archived ? t("（已归档）") : "")))) : null,
                          h("input", {
                            type: "date",
                            className: "sk-drawer-date",
                            "aria-label": t("到期日"),
                            title: t("设置或修改到期日"),
                            value: task.dueDate || "",
                            disabled: Boolean(quickBusy),
                            onChange: (event) => {
                              const nextDue = event.target.value || null;
                              if ((task.dueDate || null) !== nextDue) void quickPatch({ dueDate: nextDue }, nextDue ? t("到期日已设为 {0}", [nextDue]) : t("已清除到期日"));
                            },
                          }),
                          h("button", { type: "button", className: "sk-text sk-planning-action", onClick: () => editPlanning("notes") }, task.notes ? t("编辑备注") : t("添加备注")),
                          h("button", { type: "button", className: "sk-text sk-planning-action", onClick: openIssues },
                            task.issues?.length ? t("处理 {0} 个问题", [task.issues.length]) : t("记录问题")))));
                  })()),
                h("div", { className: "sk-task-overview" },
                  h("div", { className: "sk-overview-item" }, h("h3", null, t("目标")), h("p", null, goal?.text || t("待补充"))),
                  h("div", { className: "sk-overview-item" }, h("h3", null, t("验收条件")), h("p", null, task.acceptanceCriteria || t("待补充"))),
                  task.notes ? h("div", { className: "sk-overview-item" }, h("h3", null, t("备注")), h("p", { className: "sk-preserve-lines" }, task.notes)) : null,
                  pending.length ? renderPendingInteractions(pending, { openSession: openSourceSession, pushToast }) :
                    !task.writeOverlap && (signal || nextSteps[0]) ? h("div", { className: "sk-overview-item" },
                      h("h3", null, signal?.label || t("下一步")),
                      signal?.taskId && tasks.some((item) => item.id === signal.taskId)
                        ? h("div", null, h("button", { type: "button", className: "sk-text sk-link-text", onClick: () => onOpenTask(signal.taskId) }, signal.text))
                        : h("p", null, signal?.text || nextSteps[0] || t("查看任务详情")),
                      signal?.sessionId ? h("div", null, h("button", { type: "button", className: "sk-text sk-link-text", onClick: () => openSourceSession(signal.sessionId) }, t("打开失败会话"))) : null) : null,
                  task.writeOverlap ? h("div", { className: "sk-overview-item" },
                    h("h3", null, t("可能同时修改")), h("p", null, task.writeOverlap.path),
                    renderSessionActions(task.writeOverlap.sessions.map((item) => ({
                      ...item, label: t("写入 {0}{1}", [relTime(item.at), item.seq ? ` · #${item.seq}` : ""]),
                    })), openSourceSession, t("近期写入的会话"))) : null,
                  primaryArtifact ? h("div", { className: "sk-overview-item" },
                    h("h3", null, primaryArtifact.kind === "deliverable" ? t("主交付物") : t("最近修改文件")), artifactButton(primaryArtifact),
                    task.sessions?.some((item) => item.id === primaryArtifact.sessionId) ? h("span", { className: "sk-note-tiny" },
                      t("来源 · {0}", [task.sessions.find((item) => item.id === primaryArtifact.sessionId).title || t("关联会话")])) : null) : null,
                  task.needsAcceptanceReview === true && signal?.kind !== "acceptance" ? h("p", { className: "sk-note-tiny" },
                    task.archived ? t("验收条件已变更，恢复归档任务后可重新验收。") : t("验收条件已变更，需重新验收。")) : null,
                  canAccept ? h("div", { className: "sk-overview-actions" },
                    !accepted && unfinishedSubtasks(task) > 0 ? h("span", { className: "sk-note-tiny" }, t("还需完成 {0} 个子任务", [unfinishedSubtasks(task)])) : null,
                    h("button", { type: "button", className: cx("sk-btn", accepted ? "is-accepted" : "primary"), onClick: acceptTask, "aria-disabled": accepted || acceptBusy,
                      disabled: !accepted && unfinishedSubtasks(task) > 0, "aria-busy": acceptBusy || undefined },
                      accepted ? h(Icon, { name: "check", size: 13 }) : null,
                      accepted ? t("已人工验收") : acceptBusy ? t("正在确认…") : acceptanceActionLabel(task))) : null),
                aiInfo
                  ? h(
                      "details",
                      { className: cx("sk-ai-review", analyzeBusy && "is-analyzing") },
                      h(
                        "summary",
                        { className: "sk-ai-review-head" },
                        h(Icon, { name: "chevron", size: 12, className: "sk-ai-review-chevron" }),
                        h("span", { className: "sk-ai-review-title" }, analyzeBusy ? t("重新研判中…") : aiInfo.engine === "llm" ? t("AI 研判") : t("规则推断")),
                        aiModelText
                          ? h("span", { className: "sk-ai-review-meta sk-ai-review-model", title: aiModelText }, aiModelText)
                          : null,
                        aiInfo.engine === "llm" && aiInfo.confidence !== null ? h("span", { className: "sk-ai-review-meta" }, `${aiInfo.confidence}%`) : null,
                        aiInfo.analyzedAt ? h("span", { className: "sk-ai-review-meta" }, relTime(aiInfo.analyzedAt)) : null,
                        aiStale ? h("span", { className: "sk-ai-review-stale" }, t("可能已过期")) : null,
                      ),
                      h("p", { className: "sk-ai-review-reason is-open" }, aiInfo.reason || t("本次未给出研判理由")),
                    )
                  : null,
              ),
          editing && !saving && changes.conflicts.length
            ? h(DraftConflict, { fields: changes.conflicts, onResolve: rebaseDraft })
            : null,
        ),
        task.externalRefs?.length ? h("section", { className: "sk-drawer-sec" }, h("strong", { className: "sk-drawer-sec-title" }, t("本地工具")),
          task.externalRefs.map((ref) => h("article", { key: ref.tool + ref.nativeId, className: "sk-source-row" },
            h("strong", null, ref.title), h("small", null, toolNameOf(ref.tool), " · ", new Date(ref.at).toLocaleString(displayLocale())),
            h("small", null, ref.directory, " · ", ref.nativeId),
            !task.archived ? h(AttachLocalFile, { task, source: ref, onChanged, pushToast }) : null,
            h("div", { className: "sk-inline-actions" }, h("button", { type: "button", className: "sk-text",
              onClick: () => copyWithToast(ref.nativeId, t("会话 ID"), pushToast) }, t("复制会话 ID")),
            h("button", { type: "button", className: "sk-text", onClick: () => run(t("解除关联"), () =>
              command("source.unlink", { id: task.id, tool: ref.tool, nativeId: ref.nativeId, expectedUpdatedAt: task.updatedAt }), t("已解除关联")) }, t("解除关联")))))) : null,
        task.localFiles?.length ? h("section", { className: "sk-drawer-sec" }, h("strong", { className: "sk-drawer-sec-title" }, t("文件凭据")),
          task.localFiles.map((file) => h(FileSnapshot, { key: file.id, file, onRemove: () => run(t("移除凭据"), () =>
            command("source.removeFile", { id: task.id, fileId: file.id, expectedUpdatedAt: task.updatedAt }), t("已移除凭据")) }))) : null,
        h(
          "div",
          { className: "sk-drawer-sec" },
          h(
            "div",
            { className: "sk-drawer-sec-head" },
            h("span", { className: "sk-drawer-sec-title" }, t("关键事实")),
            h("span", { className: "sk-grow" }),
            facts.length > 3 ? h("button", { type: "button", className: "sk-text", onClick: () => setFactsExpanded((value) => !value) }, factsExpanded ? t("收起") : t("展开全部 {0} 条", [facts.length])) : null,
          ),
          facts.length
            ? h(
                "div",
                { className: "sk-facts" },
                (factsExpanded ? facts : facts.slice(0, 3)).map((fact) => {
                  const meta = factMeta(fact.kind);
                  const tone =
                    fact.kind === "progress"
                      ? "var(--sk-brand-accent)"
                      : fact.kind === "issue"
                        ? "var(--dsw-alias-state-warn-primary,#f59e0b)"
                        : fact.kind === "artifact"
                          ? "color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 80%,transparent)"
                          : "color-mix(in srgb,var(--sk-ink) 45%,transparent)";
                  return h(
                    "div",
                    { key: fact.id, className: "sk-fact" },
                    h("span", { className: "sk-fact-icon", style: { "--fact-tone": tone } }, h(Icon, { name: meta.icon, size: 14 })),
                    h("span", { className: "sk-fact-text" }, fact.text),
                  );
                }),
              )
            : h("div", { className: "sk-note-tiny" }, t("暂无关键事实")),
        ),
        h(TaskIssues, { task, run, openSourceSession, panelRef: issuePanel }),
        h(
          "div",
          { className: "sk-drawer-sec" },
          h(
            "div",
            { className: "sk-drawer-sec-head" },
            h("span", { className: "sk-drawer-sec-title" }, t("子任务")),
            subtasks.length ? h("span", { className: "sk-note-tiny" }, `${subtaskDone}/${subtasks.length}`) : null,
            h("span", { className: "sk-grow" }),
            h("button", { type: "button", className: "sk-text", onClick: importTodos, disabled: subtaskBusy === "import" || !session.sessionId }, subtaskBusy === "import" ? t("导入中…") : t("从会话导入待办")),
          ),
          subtasks.length
            ? h(
                "div",
                { className: "sk-subtasks" },
                subtaskRows,
                subtasks.length > 8
                  ? h("button", { type: "button", className: "sk-text sk-subtask-more", onClick: () => setSubtasksExpanded((value) => !value) }, subtasksExpanded ? t("收起") : t("展开全部 {0} 项", [subtasks.length]))
                  : null,
              )
            : h("div", { className: "sk-note-tiny" }, t("暂无子任务")),
          h(
            "div",
            { className: "sk-subtask-add" },
            h("input", {
              className: "sk-input",
              "aria-label": t("新增子任务"),
              value: newSubtask,
              maxLength: TEXT_LIMITS.subtaskText,
              placeholder: t("新增子任务…"),
              onChange: (event) => setNewSubtask(event.target.value),
              onKeyDown: (event) => {
                if (event.key === "Enter" && !isComposingKey(event) && subtaskBusy !== "add") addSubtask();
              },
            }),
            h("button", { type: "button", className: "sk-text", onClick: addSubtask, disabled: !newSubtask.trim() || subtaskBusy === "add" }, t("添加")),
          ),
        ),
        nextSteps.length
          ? h("details", { className: "sk-drawer-sec sk-relation-editor" },
              h("summary", null, t("建议下一步 · {0} 项", [nextSteps.length])),
              h("ul", { className: "sk-overview-steps" },
                nextSteps.map((step, index) => h("li", { key: index }, step))))
          : null,
        h(
          "div",
          { className: "sk-drawer-sec" },
          h(
            "div",
            { className: "sk-drawer-sec-head" },
            h("span", { className: "sk-drawer-sec-title" }, t("会话")),
            h("span", { className: "sk-grow" }),
            h("button", { type: "button", className: "sk-text sk-link-text", onClick: openSession, disabled: !session.sessionId }, t("打开")),
          ),
          h(
            "div",
            { className: "sk-session-line" },
            h(Icon, { name: "chat", size: 14, className: "sk-session-icon" }),
            h("span", { className: cx("sk-live-dot", !session.isLive && "off", session.isLive && !task.sessionContext?.estimated && "is-live") }),
            h("span", { className: "sk-session-title", title: session.title }, session.title || t("未关联会话")),
          ),
          h(
            "div",
            { className: "sk-session-meta" },
            h("span", null, pending.find((item) => item.id === session.sessionId)?.label || (session.isLive
              ? task.sessionContext?.estimated ? t("可能运行中") : t("会话运行中")
              : session.lastTurnEnd === "error" ? t("会话出错") : session.lastTurnEnd === "interrupted" ? t("会话中断") : session.sessionId ? t("会话空闲") : t("未关联"))),
            session.turnCount ? h("span", null, t("第 {0} 轮", [session.turnCount])) : null,
            session.todoTotal ? h("span", null, t("待办 {0}/{1}", [session.todoDone, session.todoTotal])) : null,
            goal && goal.text ? h("span", null, t("目标：") + clip(goal.text, 48)) : null,
          ),
        ),
        h(TaskLinks, { task, tasks, host, run, onOpenTask, pushToast }),
        otherArtifacts.length
          ? h(
              "details",
              { className: "sk-drawer-sec" },
              h("summary", { className: "sk-drawer-sec-title" }, t("{0} · {1} 项", [primaryArtifact ? t("其他文件") : t("产物记录"), otherArtifacts.length])),
              h("div", { className: "sk-artifacts" }, otherArtifacts.map(artifactButton)),
            )
          : null,
        evidence.length
          ? h(
              "div",
              { className: "sk-fold" },
              h("button", { type: "button", className: "sk-fold-head", "aria-expanded": evidenceOpen, onClick: () => setEvidenceOpen((value) => !value) }, h(Icon, { name: evidenceOpen ? "chevronDown" : "chevron", size: 12 }), t("活动与证据"), h("span", { className: "sk-fold-count" }, t("{0} 条", [evidence.length]))),
              evidenceOpen
                ? h(
                    "div",
                    { className: "sk-evidence" },
                    evidenceSources.size > 1 ? h("select", { className: "sk-select", "aria-label": t("按来源会话筛选证据"), value: evidenceScope, onChange: (event) => setEvidenceSession(event.target.value) },
                      h("option", { value: "" }, t("全部来源")),
                      [...evidenceSources].map(([id, title]) => h("option", { key: id, value: id }, title))) : null,
                    visibleEvidence.map((item, index) => {
                      const key = item.id || String(index);
                      const meta = KIND_META[item.kind] || KIND_META.assistant;
                      const text = item.quote || item.text || "";
                      const open = !!expandedEvidence[key];
                      return h(
                        "div",
                        { key, className: "sk-ev" },
                        h("div", { className: "sk-ev-icon" }, h(Icon, { name: meta.icon, size: 12 })),
                        h(
                          "div",
                          { className: "sk-ev-body" },
                          h(
                            "div",
                            { className: "sk-ev-meta" },
                            h("span", { className: "kind" }, meta.label),
                            item.time ? h("span", null, shortTime(item.time)) : null,
                            seqOf(item.seq) ? h("span", null, "#" + seqOf(item.seq)) : null,
                            item.sessionId ? h("button", { className: "sk-text", type: "button", onClick: () => openSourceSession(item.sessionId) }, t("打开来源会话")) : null,
                          ),
                          h("p", { className: cx("sk-ev-quote", open && "open") }, text),
                          text.length > 140 ? h("button", { type: "button", className: "sk-ev-more", onClick: () => setExpandedEvidence((value) => ({ ...value, [key]: !open })) }, open ? t("收起") : t("展开全文")) : null,
                        ),
                      );
                    }),
                  )
                : null,
            )
          : null,
        history.length
          ? h(
              "div",
              { className: "sk-fold" },
              h("button", { type: "button", className: "sk-fold-head", "aria-expanded": historyOpen, onClick: () => setHistoryOpen((value) => !value) }, h(Icon, { name: historyOpen ? "chevronDown" : "chevron", size: 12 }), t("历史"), h("span", { className: "sk-fold-count" }, t("{0} 条", [history.length]))),
              historyOpen
                ? h("div", { className: "sk-hist" }, history.map((entry, index) => h("div", { key: index }, h("span", null, relTimeValue(entry.at)), h("span", null, entry.by === "ai" ? "AI" : t("手动"), " · ", entry.note || entry.kind || ""))))
                : null,
            )
          : null,
      ),
      h(
        "footer",
        { className: "sk-drawer-foot" },
        editing
          ? h(
              React.Fragment,
              null,
              h("button", { type: "button", className: "sk-btn primary", onClick: save, disabled: saving || changes.conflicts.length > 0 }, saving ? t("保存中…") : t("保存")),
              h("button", { type: "button", className: "sk-btn ghost", disabled: saving, onClick: () => { if (!pendingSave.current) { resetDraft(); setEditing(false); } } }, t("取消")),
            )
          : h(
              React.Fragment,
              null,
              h("button", { type: "button", className: "sk-btn primary", onClick: () => startContinue("session", ready ? "verify" : task.status === "blocked" ? "unblock" : "continue") }, ready ? t("生成核验草稿") : t("继续此任务")),
              h("button", { type: "button", className: "sk-btn ghost", onClick: openSession, disabled: !session.sessionId }, t("打开会话")),
              onAskChat ? h("button", { type: "button", className: "sk-btn ghost", onClick: () => onAskChat(task) }, h(Icon, { name: "chat", size: 13 }), t("快聊")) : null,
              h("span", { className: "sk-grow" }),
              h(QuickMenuButton, { label: t("更多继续操作"), expanded: Boolean(footerAnchor), onOpen: setFooterAnchor }),
              footerAnchor ? h(QuickMenu, { anchor: footerAnchor, label: t("更多继续操作"), items: footerMenuItems, onClose: () => setFooterAnchor(null) }) : null,
            ),
      ),
    ),
    continueOpen
      ? h(ContinueTaskModal, {
          task,
          initialTarget: continueTarget,
          returnFocus: continueTrigger,
          initialPurpose: continuePurpose,
          initialSessionId: continuePurpose === "verify" ? primaryArtifact?.sessionId : undefined,
          ctxProps,
          workspaces,
          pushToast,
          onDone: onClose,
          onClose: () => setContinueOpen(false),
        })
      : null,
  );
}
