function IntakeButton({ onClick, compact }) {
  return h("button", { type: "button", className: compact ? "sk-slim-icon sk-intake-open" : "sk-btn sk-intake-open", onClick, "aria-haspopup": "dialog",
    title: t("近 7 天，按会话标题推荐，不发送给模型。") },
    h(Icon, { name: "search", size: 14 }), compact ? t("跨工具发现") : t("发现近期任务"));
}

// Keep all client-side decisions keyed by the short-lived receipt, including
// when the same title turns up in a later page or in a second tool.
function intakeCandidates(previous, page) {
  const rows = previous.concat(page.map(item => ({
    ...item, original: item.title, title: prefillTaskTitle(item.title), projectId: item.projectId || "",
  })));
  const counts = new Map(), seen = new Map();
  for (const { original } of rows) counts.set(original, (counts.get(original) || 0) + 1);
  return rows.map(row => {
    if (counts.get(row.original) === 1) return row;
    const ordinal = (seen.get(row.original) || 0) + 1;
    seen.set(row.original, ordinal);
    return { ...row, ordinal };
  });
}

function intakeView(rows, names, query, tool, category, newest) {
  const terms = query.toLowerCase().trim().split(/\s+/u).filter(Boolean);
  const matched = [], sources = new Map();
  for (const row of rows) {
    const text = [row.original, row.title, toolNameOf(row.tool), row.folder, names.get(row.projectId)].join(" ").toLowerCase();
    if (!terms.every(term => text.includes(term))) continue;
    sources.set(row.tool, (sources.get(row.tool) || 0) + 1);
    if (!tool || row.tool === tool) matched.push(row);
  }
  const categoryOf = row => row.skipped ? "other" : row.reason === "untitled" ? "other" : row.reason;
  const visible = category ? matched.filter(row => categoryOf(row) === category) : matched;
  if (newest) visible.sort((a, b) => b.at - a.at);
  return { visible, sources, count: key => key ? matched.filter(row => categoryOf(row) === key).length : matched.length };
}

function RecentIntake({ host, route, active, projects, tasks, writeBlock, expired, scope, undoRef, onRefresh, onBrowse, onNative, onOpen, onClose }) {
  const ref = React.useRef(null), request = React.useRef(null);
  const native = host.standalone ? "minimax" : "dsh";
  const picker = useTurnPicker(), headingId = React.useId();
  const advisorExit = React.useRef(null), advisorTrigger = React.useRef(null);
  const [advising, setAdvising] = React.useState(false);
  const [reviewed, setReviewed] = React.useState(null);
  const [toolFilter, setToolFilter] = React.useState("");
  const [category, setCategory] = React.useState("");
  const [newest, setNewest] = React.useState(false);
  const [pageError, setPageError] = React.useState("");
  function clearFilters() { setToolFilter(""); setCategory(""); setQuery(""); }
  const [tools, setTools] = React.useState(() => availableLocalTools(native, true));
  const [result, setResult] = React.useState(null);
  const [rows, setRows] = React.useState([]);
  const [query, setQuery] = React.useState("");
  const [busy, setBusy] = React.useState("");
  const [error, setError] = React.useState("");
  const [uncertain, setUncertain] = React.useState(false);
  // Keep one short-lived receipt in the board view, never chat titles or drafts.
  const [receipt, setReceipt] = React.useState(() => {
    const previous = undoRef.current;
    return previous?.until > Date.now() && previous.boardId === scope.boardId && previous.epoch === scope.epoch ? previous : null;
  });
  function report(value) {
    undoRef.current = value?.token ? { ...scope, ...value } : null;
    setReceipt(value);
  }
  const [editing, setEditing] = React.useState(null);
  const [outdated, setOutdated] = React.useState(false);
  React.useEffect(() => {
    if (!result?.expiresAt) return;
    const timer = setTimeout(() => setOutdated(true), Math.max(0, result.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [result]);
  React.useEffect(() => {
    if (!receipt?.until) return;
    const timer = setTimeout(() => report(null), Math.max(0, receipt.until - Date.now()));
    return () => clearTimeout(timer);
  }, [receipt]);
  const [leaving, setLeaving] = React.useState(null);
  const disabled = !!busy || expired;
  const writing = !!busy && busy !== "intake.discover";
  const toolsChanged = result && (result.tools.length !== tools.length || tools.some(tool => !result.tools.includes(tool)));
  const available = projects.filter(project => !project.archived);
  const names = React.useMemo(() => reviewNameMap(projects), [projects]);
  const missing = id => id && !available.some(project => project.id === id);
  const { visible, sources, count } = intakeView(rows, names, query, toolFilter, category, newest);
  const filtered = !!(query.trim() || toolFilter || category);
  const days = result?.days || 7;
  const stale = !!(outdated || toolsChanged || uncertain);
  // Filtering preserves earlier choices but never writes them out of sight.
  const selected = visible.filter(row => row.selected);
  const hidden = rows.filter(row => row.selected).length - selected.length;
  const eligible = visible.filter(row => row.title.trim() && !row.skipped && !missing(row.projectId));
  const recommended = eligible.filter(row => row.reason === "recommended");
  const invalid = selected.length > 50 ? t("每次最多创建 50 个待办，请减少选择。") :
    selected.some(row => !row.title.trim()) ? t("请先填写任务标题。") :
    selected.some(row => missing(row.projectId)) ? t("原项目已不可用。请选择其他项目，或选择“未归属”。") : "";
  const change = (targets, patch) => setRows(previous =>
    previous.map(row => targets.includes(row) ? { ...row, ...patch } :
      patch.edited && row.advice?.kind === "duplicate" ? { ...row, advice: null } : row));
  function leave(next) {
    if (writing) return;
    if (leaving) setLeaving(null);
    else if (rows.some(row => row.dirty || row.selected)) setLeaving(() => next);
    else next();
  }
  const escape = () => picker.choice ? picker.dismiss() : advising ? advisorExit.current?.() : leave(onClose);
  useDialogFocus(ref, escape);
  useBodyScrollLock(ref);

  // Tokens identify one review, never a title or folder. A new search retires
  // the old choices. Editing or filtering alone never starts a request.
  async function run(op, payload) {
    if (request.current || expired) return;
    const reading = op === "intake.discover";
    const next = reading && !!payload.next;
    const controller = request.current = new AbortController();
    setBusy(op);
    setError("");
    setPageError("");
    try {
      const { data } = await inboxRequest(signal => command(op, payload, signal), controller.signal, 20000);
      if (controller.signal.aborted) return;
      if (reading) {
        const { rows: page, ...summary } = data;
        setRows(intakeCandidates(next ? rows : [], page));
        if (!next) {
          clearFilters();
          setEditing(null);
          setOutdated(false);
          setReviewed(null);
        }
        setResult({ ...summary, tools, days: next ? days : payload.days || 7 });
        setUncertain(false);
        return;
      }
      if (op === "intake.create") {
        const added = new Set(data.createdTokens);
        const skipped = new Map(data.skippedItems?.map(item => [item.token, item.reason]));
        setRows(rows.filter(row => !added.has(row.token)).map(row =>
          selected.includes(row) ? { ...row, selected: false, skipped: skipped.get(row.token) || "unknown" } : row));
        setEditing(null);
        report({ message: t("已创建 {0} 个待办，跳过 {1} 个。", [data.created, data.skipped]),
          token: data.undoToken, until: data.undoExpiresAt });
      } else {
        report({ message: t("已移入回收站 {0} 个，保留 {1} 个。", [data.undone, data.skipped]) });
      }
      onRefresh();
    } catch (err) {
      if (controller.signal.aborted) return;
      if (next) {
        if (err.status === 409) setOutdated(true);
        else setPageError(t("未能载入更多会话。已保留当前选择，可重试。"));
      } else if (!reading && (!err.status || err.status >= 500)) {
        // A missing acknowledgement is not proof of failure. Never replay
        // the batch or allow a blind resubmission with these tokens.
        setUncertain(true);
        report(null);
        onRefresh();
      } else setError(err.message || t("读取超时（{0} 秒）", [20]));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy("");
      }
    }
  }
  const discover = (range = days) => run("intake.discover", { tools, ...(range === 30 && { days: 30 }) });
  React.useEffect(() => {
    discover();
    return () => { request.current?.abort(); request.current = null; };
  }, []);
  const create = () => {
    if (stale || writeBlock || invalid || !selected.length) return;
    if (result.expiresAt <= Date.now()) return setOutdated(true);
    run("intake.create", { items: selected.map(({ token, title, projectId }) =>
      ({ token, title: title.trim(), projectId })) });
  };
  const action = (text, onClick, blocked = disabled, primary = false) =>
    h("button", { type: "button", className: cx("sk-btn", primary && "primary"), disabled: blocked, onClick }, text);
  const titleOf = row => [row.title || t("未命名会话"), row.ordinal && t("同名会话 {0}", [row.ordinal])].filter(Boolean).join(" · ");
  const project = row => h("select", { className: "sk-select", disabled: disabled || (!row && !selected.length),
    "aria-label": row ? t("归入项目 · {0}", [titleOf(row)]) : t("批量归入项目"), value: row ? row.projectId : "*",
    onChange: event => change(row ? [row] : selected, { projectId: event.target.value, dirty: true, skipped: false }) },
    !row && h("option", { value: "*", disabled: true }, t("批量归入项目")),
    row && missing(row.projectId) && h("option", { value: row.projectId, disabled: true }, t("项目不可用")),
    h("option", { value: "" }, t("未归属")),
    available.map(item => h("option", { key: item.id, value: item.id }, names.get(item.id))));
  const skipHint = {
    title: t("同一项目已有同名任务，可修改标题或项目。"),
    source: t("此会话已建卡，请查看看板或回收站。"),
    changed: t("会话来源已变化，请重新查找。"),
    project: t("项目有变化，请重新查找。"),
    unavailable: t("未能读取会话，请重新查找。"),
    unknown: t("已跳过。请检查同名任务或重新查找。"),
  };
  const hint = {
    question: t("像是在提问，先核对回复"), report: t("可能已经处理"),
    declined: t("提到取消或暂缓"), command: t("可能是看板操作"),
    clipped: t("标题不完整"), ambiguous: t("项目归属不明确"),
    known: t("看板或回收站中有相似任务"), repeated: t("与本次其他候选相似"),
  };
  const advice = { action: t("建议建卡"), review: t("待确认"), skip: t("建议跳过"), duplicate: t("疑似重复") };
  const canReview = !disabled && !stale && !writeBlock && active;
  const canAdvise = intakeAdvisorReady(host, route);
  function closeAdvisor(results) {
    if (results) setRows(current => current.map(row => results.has(row.token) ? { ...row, advice: results.get(row.token) } : row));
    setAdvising(false);
    requestAnimationFrame(() => advisorTrigger.current?.focus({ preventScroll: true }));
  }
  function reviewTurn(event, row) {
    if (!canReview) return;
    if (result.expiresAt <= Date.now()) return setOutdated(true);
    picker.start(event, { key: { intake: true, token: row.token }, title: row.original, tool: row.tool,
      editedTitle: row.edited && row.title, projectId: row.projectId, at: row.at, pasteOnly: row.pasteOnly,
      useTitle: () => setEditing(row.token) });
  }
  function finishTurn(task, outcome) {
    const token = picker.choice.key.token;
    if (outcome?.saved) {
      // No other edits or selections leave the list when reviewing one row.
      if (token) setRows(current => current.filter(row => row.token !== token));
      setReviewed({ ...taskChoice(task), title: task.title, appended: outcome.appended });
      setEditing(null);
    }
    picker.back();
    if (!outcome?.saved) leave(() => onOpen(task));
    else requestAnimationFrame(() => ref.current?.querySelector(".sk-intake-reviewed button")?.focus());
  }
  const candidate = row => {
    const expanded = editing === row.token;
    const suggested = recommended.includes(row);
    const locked = row.skipped && row.skipped !== "title";
    const projectName = row.projectId ? names.get(row.projectId) || t("项目不可用") : t("未归属");
    const edit = expanded ? t("收起编辑") : t("编辑");
    const toggle = () => setEditing(expanded ? null : row.token);
    const extract = row.pasteOnly ? t("粘贴回复提取") : t("从正文提取");
    return h("div", { key: row.token, className: "sk-intake-row", "data-selected": row.selected || undefined },
      h("label", { className: "sk-intake-choice" },
        h("input", { type: "checkbox", checked: !!row.selected, disabled: disabled || !!locked, "aria-label": titleOf(row),
          onChange: event => {
            change([row], { selected: event.target.checked });
            if (event.target.checked && !row.title.trim()) setEditing(row.token);
          } }),
        h("span", null,
          h("span", { className: "sk-intake-title" }, row.title.trim() || t("请补充标题")),
          h("small", { title: boardTime(row.at) }, [toolNameOf(row.tool), row.folder, shortTime(row.at),
            row.ordinal && t("同名会话 {0}", [row.ordinal])].filter(Boolean).join(" · ")),
          row.skipped ? h("small", { className: "sk-intake-hint" }, skipHint[row.skipped]) :
            hint[row.hint] && h("small", null, hint[row.hint]),
          !row.skipped && row.similarTitle && row.similarTitle !== row.title && h("small", null, t("相似任务 · {0}", [row.similarTitle])),
          !row.skipped && row.advice && h("small", { className: "sk-intake-advice" },
            "AI · ", advice[row.advice.kind], " · ", row.advice.reason))),
      h("span", { className: "sk-intake-tag", "data-recommended": suggested || undefined },
        row.skipped ? t("已跳过") : row.reason === "similar" ? t("疑似重复") : suggested ? t("推荐") : t("待确认")),
      !locked && h("button", { type: "button", className: "sk-intake-edit", onClick: toggle, disabled,
        title: edit, "aria-label": edit + " · " + titleOf(row), "aria-expanded": expanded },
        h("span", null, expanded ? edit : row.projectId || available.length ? projectName : t("编辑")),
        h(Icon, { name: expanded ? "check" : "edit", size: 13 })),
      !locked && h("button", { type: "button", className: "sk-text sk-link-text sk-intake-extract",
        "aria-label": extract + " · " + titleOf(row), disabled: !canReview,
        onClick: event => reviewTurn(event, row) }, extract),
      expanded && !locked && h("div", { className: "sk-intake-editor" },
        h("input", { className: "sk-input", value: row.title, disabled, maxLength: TEXT_LIMITS.title,
          autoFocus: true, autoComplete: "off", placeholder: t("请补充标题"), "aria-label": t("任务标题") + " · " + titleOf(row),
          onKeyDown: e => { if (e.key === "Enter" && !isComposingKey(e)) toggle(); },
          onChange: e => change([row], { title: e.target.value, dirty: true, edited: true, advice: null, skipped: false }) }),
        (available.length > 0 || row.projectId) && project(row)));
  };
  const search = t("搜索标题、工具、项目或目录");
  const retry = rows.some(row => row.skipped && row.skipped !== "title");
  const categories = [["", t("全部")], ["recommended", t("推荐")], ["other", t("待确认")], ["similar", t("疑似重复")]];
  const manual = (text, onClick) => h("button", { type: "button", className: "sk-text sk-link-text", disabled, onClick }, text);
  const room = Math.max(0, 50 - selected.length);
  const group = category === "other" || category === "similar";
  const flagged = row => ["skip", "duplicate"].includes(row.advice?.kind);
  const reconsider = selected.filter(flagged);
  const choices = (group ? eligible : recommended).filter(row => !row.selected && !flagged(row));
  const selectLabel = choices.length > room && room ? t("勾选前 {0} 项", [room]) : group ? t("勾选本组") : t("勾选推荐");
  return h("div", { className: "sk-modal-mask", "data-window-drag-exclude": "",
    onMouseDown: event => { if (event.target === event.currentTarget) escape(); } },
    h("section", { ref, className: picker.choice ? "sk-modal sk-session-inbox sk-turn-review" : "sk-modal sk-recent-intake",
      role: "dialog", "aria-modal": "true", "aria-labelledby": picker.choice ? headingId : undefined,
      "aria-label": picker.choice ? undefined : advising ? t("AI 研判") : t("发现近期任务"), "aria-busy": !!busy },
      picker.choice && h(TurnReview, { picker, headingId, host, standalone: host.standalone, tasks, projects,
        onRefresh, onOpen: finishTurn, expired: expired || !!writeBlock || (!!picker.choice.key.intake && outdated) }),
      advising && h(IntakeAdvisor, { host, route, selected, active: canReview, expiresAt: result.expiresAt, dismissRef: advisorExit,
        onResult: closeAdvisor, onClose: () => closeAdvisor(null) }),
      h("div", { className: "sk-intake-stack", hidden: !!picker.choice || advising },
      h("div", { className: "sk-intake-line" },
        h("h3", null, t("发现近期任务")),
        h("select", { className: "sk-select sk-intake-range", "aria-label": t("查找时间范围"),
          disabled: disabled || !tools.length, value: days, onChange: event => {
            const range = Number(event.target.value);
            leave(() => discover(range));
          } }, h("option", { value: 7 }, t("最近 7 天")), h("option", { value: 30 }, t("最近 30 天"))),
        action(busy === "intake.discover" ? t("取消读取") : t("关闭"), () => leave(onClose), writing)),
      leaving ? h("p", { role: "alert" }, t("放弃尚未保存的编辑和选择？")) :
      h("div", { className: "sk-modal-body" },
        h("div", { className: "sk-intake-line sk-intake-links" },
          onNative && manual(t("查看 {0} 会话", [toolNameOf(native)]), () => leave(onNative)),
          manual(t("按目录查找"), () => leave(onBrowse)),
          manual(t("粘贴回复建卡"), event => picker.start(event, { key: { detached: true }, projectId: scope.projectId }))),
        h("details", { className: "sk-intake-tools" },
          h("summary", null, t("本机工具（{0}）", [tools.length]), " · ", t("本机按标题推荐。点「从正文提取」再读回复。")),
          h("div", { className: "sk-intake-line" }, availableLocalTools(native).map(id =>
            h("label", { key: id, className: "sk-inbox-check" },
              h("input", { type: "checkbox", checked: tools.includes(id), disabled, onChange: event =>
                setTools(event.target.checked ? tools.concat(id) : tools.filter(tool => tool !== id)) }), toolNameOf(id)))),
          h(SourceReadNotice, { tools }),
          tools.includes("minimax") && h("p", { className: "sub" }, t("只读 MiniMax Code 本机索引。共用数据目录的账号无法区分，请确认目录后连接。")),
          action(t("查找所选工具"), () => leave(discover), disabled || !tools.length)),
        toolsChanged && !busy && h("p", { className: "sub", role: "status" }, t("工具选择已变化。点击「查找所选工具」更新候选。")),
        result?.errors?.length > 0 && h("details", { className: "sk-source-warnings" },
          h("summary", null, t("部分工具未能检查")),
          result.errors.map(({ tool, error }) => h("p", { key: tool }, toolNameOf(tool), " · ", error)),
          action(t("重试"), () => leave(discover), disabled || !tools.length)),
        result?.warning && h("p", { className: "sub" }, t("有些记录无法读取，结果可能不完整。")),
        rows.length > 0 && h("div", { className: "sk-intake-line sk-intake-search" },
          h("input", { className: "sk-input", type: "search", placeholder: search, "aria-label": search, value: query,
            disabled, autoComplete: "off", onChange: event => setQuery(event.target.value) }),
          h("select", { className: "sk-select", value: toolFilter, "aria-label": t("按工具筛选"), disabled,
            onChange: event => setToolFilter(event.target.value) },
            h("option", { value: "" }, t("全部工具")),
            result.tools.filter(id => sources.has(id) || toolFilter === id).map(id =>
              h("option", { key: id, value: id }, toolNameOf(id), " · ", sources.get(id) || 0))),
          h("button", { type: "button", className: "sk-btn sk-intake-order", "aria-pressed": newest, disabled,
            title: t("最新优先"), "aria-label": t("最新优先"), onClick: () => setNewest(!newest) },
            h(Icon, { name: "clock", size: 14 }), h("span", null, t("最新优先")))),
        rows.length > 0 && h("div", { className: "sk-intake-line sk-intake-filters" },
          h("div", { className: "sk-intake-tabs", role: "group", "aria-label": t("候选分类") },
            categories.map(([key, name]) => h("button", { type: "button", key, disabled, "aria-pressed": key === category,
              onClick: () => setCategory(key) }, name, " ", count(key)))),
          choices.length > 0 && room > 0 && action(selectLabel, () => change(choices.slice(0, room), { selected: true }), disabled || stale),
          reconsider.length > 0 && manual(t("取消勾选 AI 建议跳过或重复的 {0} 项", [reconsider.length]),
            () => change(reconsider, { selected: false })),
          selected.length > 0 && manual(t("清空选择"), () => change(selected, { selected: false }))),
        visible.length ? h("div", { className: "sk-intake-results" }, visible.map(candidate)) :
          result && !busy && h("div", { className: "sk-intake-line" },
            h("p", { className: "sub" }, filtered ? t("没有匹配的会话") : result.errors?.length || result.warning
              ? t("可读取的会话中没有新候选。") : t("没有新的候选任务。")),
            filtered ? manual(t("查看全部"), clearFilters) : days === 7 &&
              action(t("查找最近 30 天"), () => leave(() => discover(30)), disabled || !tools.length)),
        pageError && h("p", { role: "alert" }, pageError),
        result && h("div", { className: "sk-intake-line sk-intake-more" },
          h("span", { className: "sub", role: "status" },
            t("候选 {0} · 推荐 {1} · 已过滤 {2}", [visible.length, recommended.length, result.skipped]),
            result.more && !result.next && " " + t("仅显示部分记录。")),
          result.next && !stale && action(t("加载更多会话"), () => run("intake.discover", { next: result.next })))),
      !leaving && reviewed && h("div", { className: "sk-intake-line sk-intake-receipt sk-intake-reviewed", role: "status" },
        h("span", null, reviewed.appended ? t("已更新「{0}」", [reviewed.title]) : t("已新建「{0}」", [reviewed.title])),
        action(t("打开任务"), () => leave(() => onOpen(reviewed))),
        manual(t("关闭创建提示"), () => setReviewed(null))),
      !leaving && receipt && h("div", { className: "sk-intake-line sk-intake-receipt", role: "status" },
        h("span", null, receipt.message, receipt.token && " " + t("可撤销至 {0}，仅移走未改动的新卡。", [shortTime(receipt.until)])), receipt.token &&
          action(t("撤销本次"), () => run("intake.undo", { token: receipt.token }), disabled || !!writeBlock)),
      !leaving && (error || busy || writeBlock || invalid || uncertain || outdated) && h("div", { className: "sk-inbox-note", role: "status" },
        busy === "intake.create" ? t("创建中…") : busy === "intake.undo" ? t("撤销中…") : busy ? t("读取中…") :
          uncertain ? t("没能确认写入结果，请先核对看板，再重新查找。") : error || writeBlock ||
          (outdated ? t("候选已过期，请重新查找。") : invalid)),
      h("div", { className: "sk-modal-foot" }, leaving ? h(React.Fragment, null,
        action(t("继续编辑"), () => setLeaving(null), false, true), action(t("放弃编辑"), () => {
          setLeaving(null); leaving();
        }, false)) : uncertain || error || outdated || toolsChanged ? action(t("重新查找"), () => leave(discover), disabled || !tools.length) :
        rows.length > 0 && h(React.Fragment, null,
          h("span", { role: "status" }, t("已选 {0}", [selected.length]), hidden > 0 && h("button", {
            type: "button", className: "sk-text", disabled, onClick: clearFilters,
          }, t("另有 {0} 项不在本次，查看全部", [hidden]))),
          retry && action(t("重新查找"), () => leave(discover), disabled || !tools.length),
          selected.length > 0 && available.length > 0 && project(null),
          selected.length > 0 && canAdvise && h("button", { type: "button", className: "sk-btn", ref: advisorTrigger,
            disabled: !canReview, onClick: () => setAdvising(true),
            title: t("预览后只发送勾选的标题，每次最多 {0} 个。", [intakeAdvisorLimit]) },
            h(Icon, { name: "spark", size: 14 }), t("AI 研判")),
          action(t("确认创建 {0} 个待办", [selected.length]), create,
            disabled || !!writeBlock || !!invalid || !selected.length, true))))));
}
