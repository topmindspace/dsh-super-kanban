/* ================================ cards =============================== */

function TaskCard({ task, signal, onOpen, onApprove, onAccept, taskActions, onDragStart, onDragEnd, dragging, freshKind = "", enterIndex = 0 }) {
  const progress = progressOf(task);
  const subtasks = subtasksOf(task);
  const issueList = Array.isArray(task.issues) ? task.issues : [];
  const issues = issueList.length;
  const artifacts = artifactsOf(task);
  const primaryArtifact = primaryArtifactOf(artifacts);
  const priority = task.priority || "P2";
  const taskStatus = statusOf(task);
  const done = taskStatus === "done";
  const highIssue = issueList.some((issue) => issue && issue.severity === "high");
  const subtaskDone = subtasks.filter((item) => item.done).length;
  const allSubtasksDone = subtasks.length > 0 && subtaskDone === subtasks.length;
  const lockedCount = Array.isArray(task.lockedFields) ? task.lockedFields.length : 0;
  const prioClass = priority === "P0" ? "is-p0" : priority === "P1" ? "is-p1" : "is-rest";
  const summary = signal && signal.kind !== "due"
    ? [signal.label, signal.text].filter(Boolean).join(" · ")
    : (!done ? task.nextSteps?.[0] : null);
  const running = taskRunningLabel(task);
  const actionablePending = (task.pendingSessions || []).filter((item) => item?.canAct && item.canAnswer?.());
  const firstApproval = actionablePending[0] || null;
  const readyToAccept = !firstApproval && awaitsAcceptance(task, signal, primaryArtifact);
  const remainingSubtasks = unfinishedSubtasks(task);
  const externalTools = task.externalRefs?.length || task.localFiles?.length
    ? taskTools(task).filter((k) => k !== "dsh").map((k) => toolNameOf(k)).join(" · ")
    : "";
  return h(
    "article",
    {
      className: cx(
        "sk-card",
        "sk-card-v3",
        "is-" + taskStatus,
        done && "is-done",
        dragging && "dragging",
        Boolean(running) && "is-running",
        Boolean(firstApproval && onApprove) && "has-approval",
        Boolean(readyToAccept && onAccept) && "has-accept",
        freshKind && "is-fresh-" + freshKind,
      ),
      style: freshKind === "added" ? { "--sk-enter-i": Math.min(enterIndex, 6) } : undefined,
      "data-task-id": task.id,
      "data-fresh": freshKind || undefined,
      draggable: true,
      onDragStart: (event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(TASK_DRAG_TYPE, task.id);
        onDragStart(task.id);
      },
      onDragEnd: () => onDragEnd(),
      onClick: (event) => {
        if (event?.target?.closest?.(".sk-card-approval,.sk-card-accept")) return;
        event.currentTarget.querySelector(".sk-card-open")?.focus({ preventScroll: true });
        onOpen(task.id);
      },
      ...taskActions.handlers(task),
      title: task.title,
    },
    h(
      "div",
      { className: "sk-card-v3-head" },
      h("span", { className: cx("sk-dot", "is-" + taskStatus), title: STATUS_META[taskStatus].label }),
      h("h3", { className: "sk-card-title-v3" }, h("button", {
        type: "button", className: "sk-card-open", "aria-haspopup": "dialog",
        "aria-label": t("{0}（{1}）", [task.title, [STATUS_META[taskStatus].label, running, signal?.label].filter(Boolean).join(" · ")]),
      }, task.title)),
      task.pinned ? h("span", { className: "sk-archived-mark" }, t("置顶")) : null,
      task.archived ? h("span", { className: "sk-archived-mark", title: t("已归档任务（筛选「含归档」时显示）") }, t("已归档")) : null,
      lockedCount > 0 ? h("span", { className: "sk-card-lock", title: t("已手动锁定 {0} 个字段", [lockedCount]), "aria-label": t("已手动锁定 {0} 个字段", [lockedCount]) }, h(Icon, { name: "lock", size: 11 })) : null,
      taskActions.button(task),
    ),
    h(
      "div",
      { className: "sk-card-meta-v3" },
      h("span", { className: "sk-card-origin" },
        h("span", { className: "sk-card-ws", title: [taskScopeLabel(task), task.workspacePath].filter(Boolean).join(" · ") }, taskScopeLabel(task) || t("未分组")),
        externalTools ? h(React.Fragment, null, h("span", { className: "sk-card-ws-sep" }, "·"), h("span", { className: "sk-source-label", title: externalTools }, externalTools)) : null,
        h("span", { className: "sk-card-ws-sep" }, "·"),
        h("span", { className: "sk-card-time" }, relTime(task.lastActivityAt))),
      h(
        "span",
        { className: "sk-card-metrics" },
        h("span", { className: cx("sk-prio-text", prioClass), title: t("优先级") }, priority),
        issues > 0
          ? h("span", { className: cx("sk-card-metric", "is-warn", highIssue && "is-error"), title: t("{0} 个问题{1}", [issues, highIssue ? t("（含高优先级）") : ""]) }, h(Icon, { name: "alert", size: 10 }), issues)
          : null,
        artifacts.length > 0
          ? h("span", { className: "sk-card-metric", title: t("{0} 个产物", [artifacts.length]) }, h(Icon, { name: "file", size: 10 }), artifacts.length)
          : null,
        subtasks.length > 0
          ? h("span", { className: cx("sk-card-metric", allSubtasksDone && "is-done"), title: t("{0}/{1} 子任务", [subtaskDone, subtasks.length]) }, h(Icon, { name: "check", size: 10 }), `${subtaskDone}/${subtasks.length}`)
          : null,
      ),
    ),
    h("div", { className: "sk-card-focus" },
      firstApproval && onApprove
        ? h("div", { className: "sk-card-approval" },
            h("span", { className: "sk-approval-dot", "aria-hidden": "true" }),
            h("span", { className: "sk-card-approval-text", title: firstApproval.headline || firstApproval.label },
              actionablePending.length > 1
                ? t("{0} 项待审批", [actionablePending.length])
                : [firstApproval.label, firstApproval.toolName || firstApproval.subject?.name].filter(Boolean).join(" · ")),
            h("button", {
              type: "button",
              className: "sk-btn primary",
              "aria-label": t("审批：{0}", [task.title]),
              onClick: (event) => {
                event.stopPropagation();
                onApprove(firstApproval.key);
              },
            }, t("审批")))
        : readyToAccept && onAccept
          ? h("div", { className: "sk-card-accept" },
              h("span", { className: "sk-card-accept-text", title: primaryArtifact?.name || t("待验收") },
                remainingSubtasks > 0 ? t("待验收 · 剩 {0} 项子任务", [remainingSubtasks]) : primaryArtifact?.name ? t("待验收 · {0}", [primaryArtifact.name]) : t("已交付，待验收")),
              h("button", {
                type: "button",
                className: "sk-btn primary",
                disabled: remainingSubtasks > 0,
                "aria-label": t("确认验收：{0}", [task.title]),
                onClick: (event) => {
                  event.stopPropagation();
                  onAccept(task);
                },
              }, t("确认验收")))
          : (running || task.dueDate)
            ? h("div", { className: "sk-card-planning" },
                running && h("span", { className: cx("sk-run-label", task.sessionContext?.estimated && "is-estimated") }, running),
                task.dueDate && h("span", { title: task.dueDate }, dueLabel(task)))
            : summary
              ? h("div", { className: "sk-card-summary", title: summary }, summary)
              : null),
    h("div", {
      className: cx("sk-card-progress-v3", !(task.progress != null || subtasks.length || done) && "is-placeholder"),
      title: task.progress != null || subtasks.length ? taskProgressLabel(task) : undefined,
    }, h("i", { style: { width: `${done ? 100 : (task.progress != null || subtasks.length ? progress : 0)}%` } })),
  );
}

function ColumnCards({ id, labelledBy, label, className, tasks, signals, highlights, onOpen, onApprove, onAccept, taskActions, draggingId, onDragStart, onDragEnd, emptyText }) {
  const [page, setPage] = React.useState(0);
  const scrollRef = React.useRef(null);
  const pageCount = Math.max(1, Math.ceil(tasks.length / COLUMN_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const start = currentPage * COLUMN_PAGE_SIZE;
  React.useLayoutEffect(() => { if (scrollRef.current) scrollRef.current.scrollTop = 0; }, [currentPage]);
  React.useEffect(() => { if (page !== currentPage) setPage(currentPage); }, [page, currentPage]);
  return h(React.Fragment, null,
    h("div", { id, ref: scrollRef, className, role: labelledBy ? "tabpanel" : "region", "aria-labelledby": labelledBy, "aria-label": labelledBy ? undefined : label },
      tasks.length ? tasks.slice(start, start + COLUMN_PAGE_SIZE).map((task, idx) => h(TaskCard, {
        key: task.id, task, signal: signals.get(task.id), freshKind: highlights?.[task.id] || "", enterIndex: idx,
        onOpen, onApprove, onAccept, taskActions, onDragStart, onDragEnd, dragging: draggingId === task.id,
      })) : h("div", { className: labelledBy ? "sk-narrow-empty" : "sk-col-empty" }, emptyText)),
    pageCount > 1 ? h("nav", { className: "sk-column-pager", "aria-label": t("{0}分页", [label]) },
      h("button", { type: "button", disabled: currentPage === 0, onClick: () => setPage(currentPage - 1), "aria-label": t("{0}上一页", [label]) },
        h(Icon, { name: "back", size: 13 })),
      h("span", { "aria-live": "polite", title: t("第 {0} / {1} 页", [currentPage + 1, pageCount]) }, `${start + 1}–${Math.min(start + COLUMN_PAGE_SIZE, tasks.length)} / ${tasks.length}`),
      h("button", { type: "button", disabled: currentPage === pageCount - 1, onClick: () => setPage(currentPage + 1), "aria-label": t("{0}下一页", [label]) },
        h(Icon, { name: "back", size: 13 }))) : null);
}

function Column({ status, tasks, signals, highlights, onOpen, onApprove, onAccept, taskActions, onAdd, onQuickCreate, onDropTask, draggingId, onDragStart, onDragEnd, pageKey, collapsed, onToggle }) {
  const meta = STATUS_META[status];
  const [dragOver, setDragOver] = React.useState(false);
  const [quickOpen, setQuickOpen] = React.useState(false);
  const [quickTitle, setQuickTitle] = React.useState("");
  const [quickBusy, setQuickBusy] = React.useState(false);
  const quickInputRef = React.useRef(null);
  const addRef = React.useRef(null);
  const closeQuick = () => {
    setQuickOpen(false);
    addRef.current?.focus({ preventScroll: true });
  };
  const contentId = React.useId();
  React.useEffect(() => {
    if (quickOpen) quickInputRef.current?.focus();
  }, [quickOpen]);
  const submitQuick = async () => {
    const text = quickTitle.trim();
    if (!text || quickBusy || !onQuickCreate) return;
    setQuickBusy(true);
    try {
      const ok = await onQuickCreate(status, text);
      if (ok !== false) {
        setQuickTitle("");
      }
    } finally {
      setQuickBusy(false);
      if (document.activeElement === document.body) quickInputRef.current?.focus({ preventScroll: true });
    }
  };
  const heading = h(React.Fragment, null,
    h("span", { className: cx("sk-dot", "is-" + status) }),
    h("span", { className: "sk-col-title" }, meta.label),
    h("span", { className: "sk-col-count" }, tasks.length));
  return h(
    "section",
    {
      className: cx("sk-col", dragOver && "dragover", collapsed && "is-collapsed", !collapsed && tasks.length === 0 && !quickOpen && "is-empty-col"),
      onDragOver: (event) => {
        if (!draggingId || !event.dataTransfer.types.includes(TASK_DRAG_TYPE)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setDragOver(true);
      },
      onDragLeave: (event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setDragOver(false);
      },
      onDrop: (event) => {
        setDragOver(false);
        const id = event.dataTransfer.getData(TASK_DRAG_TYPE);
        if (!id || id !== draggingId) return;
        event.preventDefault();
        onDropTask(id, status);
      },
    },
    h(
      "header",
      { className: "sk-col-head" },
      onToggle ? h("button", { type: "button", className: "sk-col-toggle", "aria-expanded": !collapsed, "aria-controls": contentId,
        "aria-label": t("{0}已完成列，{1} 项", [collapsed ? t("展开") : t("折叠"), tasks.length]), onClick: onToggle },
        heading, h(Icon, { name: "chevronDown", size: 13 })) : heading,
      !collapsed ? h("span", { className: "sk-col-head-spacer" }) : null,
      !collapsed && (onQuickCreate || onAdd) ? h(
        "button",
        {
          type: "button",
          className: "sk-col-add", ref: addRef, "aria-expanded": onQuickCreate ? quickOpen : undefined, disabled: quickBusy,
          title: t("在「{0}」快速新建", [meta.label]),
          "aria-label": t("在「{0}」新建任务", [meta.label]),
          onClick: () => (onQuickCreate ? setQuickOpen((v) => !v) : onAdd(status)),
        },
        h(Icon, { name: "plus", size: 14 }),
      ) : null,
    ),
    !collapsed && quickOpen ? h("div", { className: "sk-col-quickadd" },
      h("input", {
        ref: quickInputRef,
        value: quickTitle, readOnly: quickBusy,
        maxLength: TEXT_LIMITS.title,
        placeholder: t("输入任务标题，回车保存…"),
        "aria-label": t("在「{0}」快速新建任务", [meta.label]),
        onChange: (event) => setQuickTitle(event.target.value),
        onKeyDown: (event) => {
          if (quickBusy || isComposingKey(event)) return;
          if (event.key === "Enter") { event.preventDefault(); void submitQuick(); }
          else if (event.key === "Escape") { event.stopPropagation(); closeQuick(); }
        },
      }),
      h("div", { className: "sk-col-quickadd-foot" },
        onAdd ? h("button", { type: "button", className: "sk-text", disabled: quickBusy, onClick: () => onAdd(status, quickTitle, () => { setQuickTitle(""); closeQuick(); }) }, t("完整表单")) : null,
        h("button", { type: "button", className: "sk-btn ghost", disabled: quickBusy, onClick: () => { setQuickTitle(""); closeQuick(); } }, t("取消")),
        h("button", { type: "button", className: "sk-btn primary", disabled: !quickTitle.trim() || quickBusy, onClick: submitQuick }, quickBusy ? t("保存中…") : t("添加")),
      ),
    ) : null,
    collapsed ? h("div", { id: contentId, hidden: true }) : h(ColumnCards, {
      key: pageKey, id: contentId, label: meta.label, className: "sk-col-body", tasks, signals, highlights, onOpen, onApprove, onAccept, taskActions, draggingId, onDragStart, onDragEnd,
      emptyText: status === "blocked" ? t("暂无受阻任务") : t("暂无任务，拖拽卡片到这里"),
    }),
  );
}

/** 窄屏（右侧栏 <620px）：文字状态 tab + 单列卡片。 */
function NarrowBoard({ status, setStatus, byStatus, signals, highlights, onOpen, onApprove, onAccept, taskActions, onAdd, draggingId, onDragStart, onDragEnd, pageKey }) {
  const list = byStatus[status] || [];
  // Each mounted surface owns its own tab and panel ids.
  const panelId = React.useId();
  const tabId = (item) => `${panelId}-${item}`;
  const changeTabByKey = (event) => {
    const current = STATUS_ORDER.indexOf(status);
    const last = STATUS_ORDER.length - 1;
    const index = { ArrowLeft: current === 0 ? last : current - 1, ArrowRight: current === last ? 0 : current + 1, Home: 0, End: last }[event.key];
    if (index === undefined) return;
    event.preventDefault();
    const next = STATUS_ORDER[index];
    setStatus(next);
    document.getElementById(tabId(next))?.focus();
  };
  return h(
    React.Fragment,
    null,
    h(
      "div",
      { className: "sk-status-tabs", role: "tablist", "aria-label": t("任务状态"), onKeyDown: changeTabByKey },
      STATUS_ORDER.map((item) =>
        h(
          "button",
          {
            key: item,
            id: tabId(item),
            type: "button",
            role: "tab",
            tabIndex: status === item ? 0 : -1,
            "aria-selected": status === item,
            "aria-controls": panelId,
            className: cx("sk-status-tab", status === item && "is-on"),
            onClick: () => setStatus(item),
          },
          STATUS_META[item].label,
          h("span", { className: "sk-status-tab-count" }, (byStatus[item] || []).length),
        ),
      ),
    ),
    h(ColumnCards, { key: `${status}:${pageKey}`, id: panelId, labelledBy: tabId(status), label: STATUS_META[status].label,
      className: "sk-narrow-list", tasks: list, signals, highlights, onOpen, onApprove, onAccept, taskActions, draggingId, onDragStart, onDragEnd,
      emptyText: t("「{0}」暂无任务", [STATUS_META[status].label]) }),
    onAdd ? h(
      "button",
      { type: "button", className: "sk-narrow-add", onClick: () => onAdd(status) },
      h(Icon, { name: "plus", size: 13 }),
      t("新建任务"),
    ) : null,
  );
}

/** 首屏加载与空板首次自动扫描时的 DSH 原生四列/单列流光骨架，避免出现空白等待。 */
function BoardSkeleton({ narrow = false, scanning = false }) {
  const skeletonCard = (key, widths, showProgress = true) =>
    h(
      "div",
      { key, className: "sk-skel-card" },
      h("div", { className: "sk-skel-head" },
        h("span", { className: "sk-skel-dot" }),
        h("span", { className: "sk-skel-line is-title", style: { width: widths[0] } })),
      h("span", { className: "sk-skel-line is-meta", style: { width: widths[1] } }),
      showProgress ? h("span", { className: "sk-skel-bar" }) : null,
    );

  if (narrow) {
    return h(
      "div",
      { className: cx("sk-loading-v3", "sk-skeleton-narrow", scanning && "is-scanning"), "aria-hidden": "true" },
      h("div", { className: "sk-skeleton-tabs" },
        STATUS_ORDER.map((status) => h("span", { key: status, className: "sk-skeleton-tab" }, STATUS_META[status].label))),
      h("div", { className: "sk-skeleton-list" },
        skeletonCard("n1", ["78%", "52%"]),
        skeletonCard("n2", ["66%", "46%"]),
        skeletonCard("n3", ["84%", "58%"], false)),
    );
  }

  const colPlan = {
    backlog: [["76%", "48%"], ["62%", "42%"]],
    in_progress: [["84%", "56%"], ["72%", "50%"]],
    blocked: [["68%", "44%"]],
    done: [["74%", "40%"]],
  };
  return h(
    "div",
    { className: cx("sk-board-v3", "sk-loading-v3", "sk-skeleton-board", scanning && "is-scanning"), "aria-hidden": "true" },
    STATUS_ORDER.map((status) =>
      h(
        "div",
        { key: status, className: "sk-col sk-skel-col" },
        h("div", { className: "sk-col-head" },
          h("span", { className: cx("sk-dot", "is-" + status) }),
          h("span", { className: "sk-col-title" }, STATUS_META[status].label),
          h("span", { className: "sk-skel-count" })),
        h("div", { className: "sk-col-body" },
          (colPlan[status] || []).map((widths, idx) => skeletonCard(`${status}-${idx}`, widths, status !== "done"))),
      ),
    ),
  );
}
