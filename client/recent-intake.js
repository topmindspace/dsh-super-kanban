// This control only drafts a grant. Changing a selection never submits it.
function intakeEvidenceLabel(standalone, excerpts) {
  return excerpts ? t("关键问答和匹配任务") : standalone ? t("仅匹配分数和标记") : t("最多 4 轮问答和匹配任务（原授权）");
}

function intakePauseMessage(watch) {
  // The host may still be running a request after tracking was turned off.
  if (watch?.pauseReason === "outcome-unknown") {
    return t("MiniMax Code 尚未确认上次请求结束，自动研判和看板 MCP 工具已暂停。请等待请求结束，若仍未恢复，请重启轻应用。");
  }
  if (!watch?.automation || !watch.paused) return "";
  if (watch.pauseReason === "model-unavailable") {
    return t("自动研判暂停。请在 MiniMax Code 核对模型和智能体权限，再展开「本机工具」点「重新检查模型」。");
  }
  if (watch.stats.limit > 0 && watch.stats.today >= watch.stats.limit) return t("今日自动处理已达上限，明天继续。");
  if (watch.aiRemaining === 0) return t("今日分析额度已用完");
  return t("自动研判暂停，请核对模型、权限和额度。");
}

function IntakeRecovery({ recoverable, disabled, reset }) {
  const [confirm, setConfirm] = React.useState(false);
  return h("div", { className: "sk-intake-status" },
    h("strong", { role: "alert" }, t("本机跟踪记录无法读取，跟踪已暂停。")),
    !recoverable ? h("p", null, t("请核对看板版本、数据目录和文件读写权限。原跟踪记录已保留。")) :
      !confirm ? h("div", { className: "sk-intake-line" },
        h("button", { type: "button", className: "sk-btn", disabled, onClick: () => setConfirm(true) }, t("重置跟踪记录"))) :
      h(React.Fragment, null,
        h("p", { role: "alert" }, t("将清除本机跟踪记录和授权，关闭自动跟踪与研判。已保存的任务和备注会保留。")),
        h("div", { className: "sk-intake-line" },
          h("button", { type: "button", className: "sk-btn", disabled, onClick: () => setConfirm(false) }, t("取消")),
          h("button", { type: "button", className: "sk-btn danger", disabled,
            onClick: () => { setConfirm(false); reset(); } }, t("确认清除并关闭跟踪")))));
}

function IntakePermissions({ watch, route, enabled, standalone, disabled, tools, same, save, search, stop }) {
  const grant = watch.automation;
  const [mode, setMode] = React.useState(grant?.mode || "track");
  const [excerpts, setExcerpts] = React.useState(!grant || grant.evidenceMode === "excerpts");
  const [limit, setLimit] = React.useState(String(watch.stats.limit || 12));
  const [unlimited, setUnlimited] = React.useState(watch.stats.limit === 0);
  const [hostRoute, setHostRoute] = React.useState(grant || null);
  const [checking, setChecking] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  const automatic = mode !== "track";
  const unsettled = watch.pauseReason === "outcome-unknown";
  const receiver = standalone ? (watch.pauseReason ? null : hostRoute) : route?.ok && chatRouteSnapshot(route);
  const dailyLimit = unlimited ? 0 : Number(limit);
  const validLimit = unlimited || /^[1-9]\d*$/.test(limit) && Number.isSafeInteger(dailyLimit);
  const allowed = !automatic || validLimit && !!receiver && !checking && (standalone || enabled);
  const scopeChanged = !watch.enabled || !same || mode !== (grant?.mode || "track") ||
    automatic && (excerpts !== (grant?.evidenceMode === "excerpts") || !sameChatRoute(receiver, grant));
  const changed = scopeChanged || automatic && (!validLimit || dailyLimit !== watch.stats.limit);
  React.useEffect(() => {
    if (!standalone || !attempt || !automatic || unsettled) return;
    const controller = new AbortController();
    setChecking(true);
    inboxRequest(signal => command("intake.route", {}, signal), controller.signal, 10000)
      .then(({ data }) => { if (!controller.signal.aborted) setHostRoute(chatRouteSnapshot(data)); })
      .catch(() => { if (!controller.signal.aborted) setHostRoute(null); })
      .finally(() => { if (!controller.signal.aborted) setChecking(false); });
    return () => controller.abort();
  }, [attempt, automatic, standalone]);
  const choose = event => {
    const next = event.target.value;
    setMode(next);
    if (standalone && next !== "track" && !unsettled) { setHostRoute(null); setAttempt(n => n + 1); }
  };
  const confirm = !scopeChanged ? t("保存每日额度") :
    standalone && automatic && excerpts ? mode === "apply" ? t("授权发送摘录并自动写卡") : t("授权发送摘录并给出建议") :
    mode === "apply" ? t("授权自动研判和写卡") : mode === "suggest" ? t("授权自动研判") :
    grant ? t("关闭 AI，仅保留跟踪") : watch.enabled ? t("更新跟踪范围") : t("授权并自动跟踪所选工具");
  return h(React.Fragment, null,
    h("div", { className: "sk-intake-line" },
      h("label", null, t("发现新动态后"), " ",
        h("select", { value: mode, disabled, className: "sk-select", onChange: choose },
          h("option", { value: "track" }, t("只跟踪，自己处理")),
          h("option", { value: "suggest" }, t("AI 自动研判，给我建议")),
          h("option", { value: "apply" }, t("AI 自动研判，高把握时写卡")))),
      standalone && automatic && h("button", { type: "button", className: "sk-text", disabled: disabled || checking || unsettled,
        onClick: () => setAttempt(n => n + 1) }, t("重新检查模型"))),
    automatic ? h("div", { className: "sk-intake-consent" },
      h("strong", null, unsettled ? t("正在等待上次请求结束…") : checking ? t("正在检查模型…") : !standalone && !enabled ?
        t("请先在设置中开启「使用 AI 分析会话」。") : !receiver ? t("未找到可用的研判模型。") :
        t("自动发送给 {0}", [receiver.provider + " / " + receiver.model])),
      h("div", { className: "sk-intake-line sk-intake-limits" },
        h("label", null, t("AI 可见内容"), " ",
          standalone || grant && !grant.evidenceMode ?
            h("select", { className: "sk-select", disabled, value: excerpts ? "excerpts" : "original",
              onChange: event => setExcerpts(event.target.value === "excerpts") },
              h("option", { value: "excerpts" }, intakeEvidenceLabel(standalone, true)),
              h("option", { value: "original" }, intakeEvidenceLabel(standalone, false))) :
            h("b", null, intakeEvidenceLabel(standalone, true))),
        h("label", null, t("每天最多处理"), " ",
          h("input", { type: "number", inputMode: "numeric", min: 1, step: 1, className: "sk-input",
            value: unlimited ? "" : limit, disabled: disabled || unlimited, "aria-invalid": !validLimit,
            onChange: event => setLimit(event.target.value) })),
        h("label", { className: "sk-inbox-check" }, h("input", { type: "checkbox", checked: unlimited, disabled,
          onChange: event => setUnlimited(event.target.checked) }), t("不限制条数"))),
      !validLimit && h("p", { role: "alert" }, t("请填写正整数，或勾选「不限制条数」。")),
      h("p", null, t("仅处理授权后有新动态的会话，可能回看之前的问答。"),
        standalone && !excerpts ? t("正文在本机比对。模型只收到数字和标记，无法直接理解原文。") :
          t("会发送标题、过滤后的问答摘录、关联标记和至多 2 张匹配卡的标题、目标摘录、状态、进度及重复标记。")),
      standalone && h("p", null, t("MiniMax 可能保留研判会话。主智能体可能已有文件和工具权限，看板无法保证阻止已开始的操作。")),
      h("p", null, t("开始处理即计入用量，失败也计数。模型可能收费。"),
        !standalone && Number.isSafeInteger(watch.aiRemaining) && t("DSH 今日共享 AI 额度还剩 {0} 次。", [watch.aiRemaining])),
      h("p", null, mode === "apply" ? t("模型与本机证据一致时，自动新建待办或向原卡追加备注。不会改状态、进度或验收。有疑问的留在待看动态。") :
        t("仅生成建议，任务不会自动改变。"))) :
      h("p", { className: "sub" }, t("在本机记录待看动态和已确认的任务对应关系。后台不提取问答、不调用模型、不改卡。关闭跟踪会清除这些记录。")),
    h("div", { className: "sk-intake-line" }, search,
      changed && h("button", { type: "button", className: "sk-btn" + (automatic ? " primary" : ""),
        disabled: disabled || !tools.length || !allowed,
        onClick: () => save(automatic ? { mode, provider: receiver.provider, model: receiver.model,
          dailyLimit, ...(excerpts && { evidenceMode: "excerpts" }) } : null) }, confirm), stop));
}

function IntakeButton({ onClick, compact, pending }) {
  return h("button", { type: "button", className: compact ? "sk-slim-icon sk-intake-open" : "sk-btn sk-intake-open", onClick, "aria-haspopup": "dialog",
    title: t("查看近 7 天的本机会话，管理自动跟踪和 AI 研判。") },
    h(Icon, { name: "search", size: 14 }), compact ? t("跨工具发现") : t("发现近期任务"),
    pending > 0 && h("span", { className: "sk-intake-count", title: t("待看动态") }, pending));
}

// Keep all client-side decisions keyed by the short-lived receipt, including
// when the same title turns up in a later page or in a second tool.
function intakeCandidates(previous, page) {
  const rows = previous.concat(page.map(item => ({
    ...item, ...(item.automatic && { advice: item.automatic }), original: item.title, title: prefillTaskTitle(item.title), projectId: item.projectId || "",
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

// Filters, badges and bulk selection share a verdict. A matched card is
// never a new draft, and a title conflict still needs a person's review.
function intakeCategory(row) {
  if (row.skipped) return "other";
  if (row.owner || row.advice?.target) return "update";
  if (row.advice?.kind === "duplicate" || row.reason === "similar") return "similar";
  if (row.advice) return row.advice.kind === "action" && row.title.trim() ? "recommended" : "other";
  return row.reason === "recommended" ? "recommended" : "other";
}

function intakeFlagged(row) {
  return row.advice?.kind === "skip" || row.advice?.kind === "duplicate";
}

function applyIntakeAdvice(row, advice) {
  if (!advice) return row;
  const next = { ...row, advice };
  // The original check requested an analysis. A conflicting recommendation
  // needs a fresh, deliberate check before that item joins a create batch.
  if (intakeFlagged(next)) next.selected = false;
  return next;
}

function intakeView(rows, names, query, tool, category, newest, editing) {
  const terms = query.toLowerCase().trim().split(/\s+/u).filter(Boolean);
  const matched = [], sources = new Map();
  // Editing may invalidate a suggestion or a search term. Keep just that
  // row in its original filter until editing ends or the filter changes.
  const pinned = editing && editing.query === query && editing.tool === tool && editing.category === category
    ? editing.token : null;
  const group = row => pinned && row.token === pinned && category || intakeCategory(row);
  for (const row of rows) {
    const text = [row.original, row.title, row.owner?.title, row.advice?.target?.title,
      toolNameOf(row.tool), row.folder, names.get(row.projectId)].join(" ").toLowerCase();
    if (row.token !== pinned && !terms.every(term => text.includes(term))) continue;
    sources.set(row.tool, (sources.get(row.tool) || 0) + 1);
    if (!tool || row.tool === tool) matched.push(row);
  }
  const visible = category ? matched.filter(row => group(row) === category) : matched;
  if (newest) visible.sort((a, b) => b.at - a.at);
  return { visible, sources, count: key => key ? matched.filter(row => group(row) === key).length : matched.length };
}

function RecentIntake({ host, route, aiEnabled, active, projects, tasks, watch, writeBlock, expired, scope, undoRef, onRefresh, onBrowse, onNative, onOpen, onClose }) {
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
  const [tools, setTools] = React.useState(() => watch?.enabled ? watch.tools : availableLocalTools(native, true));
  const [watchError, setWatchError] = React.useState("");
  const [watchNote, setWatchNote] = React.useState("");
  const [openAfterCheck, setOpenAfterCheck] = React.useState(null);
  const toolOptions = React.useRef(null);
  const activityKey = watch?.automation ? [watch.pending, watch.stats.processing, watch.stats.today,
    watch.stats.review, watch.stats.skip, watch.stats.action, watch.stats.update].join("/") : "";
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
  const editRow = token => setEditing({ token, query, tool: toolFilter, category });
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
  const sameTools = list => list?.length === tools.length && tools.every(tool => list.includes(tool));
  const watching = !!result?.watch;
  const watchChanged = watching && result.watch !== watch?.revision;
  const toolsChanged = result && !sameTools(result.tools);
  const available = projects.filter(project => !project.archived);
  const names = React.useMemo(() => reviewNameMap(projects), [projects]);
  const missing = id => id && !available.some(project => project.id === id);
  const { visible, sources, count } = intakeView(rows, names, query, toolFilter, category, newest, editing);
  const filtered = !!(query.trim() || toolFilter || category);
  const days = result?.days || 7;
  const stale = !!(outdated || toolsChanged || uncertain || watchChanged);
  // Filtering preserves earlier choices but never writes them out of sight.
  const selected = visible.filter(row => row.selected);
  // Matched updates always open a comparison. Never turn them into a title
  // creation merely because they were checked for AI or marking as seen.
  const isUpdate = row => !!(row.owner || row.advice?.target);
  const drafts = selected.filter(row => !isUpdate(row));
  const hidden = rows.filter(row => row.selected).length - selected.length;
  const eligible = visible.filter(row => row.advice?.kind !== "processing" && (isUpdate(row) || row.title.trim()) && !row.skipped && !missing(row.projectId));
  const recommended = eligible.filter(row => intakeCategory(row) === "recommended");
  const invalid = drafts.length > 50 ? t("每次最多创建 50 个待办，请减少选择。") :
    drafts.some(row => !row.title.trim()) ? t("请先填写任务标题。") :
    drafts.some(row => missing(row.projectId)) ? t("原项目已不可用。请选择其他项目，或选择“未归属”。") : "";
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
        setResult({ ...summary, tools: next ? result.tools : payload.tools, days: next ? days : payload.days || 7,
          watch: next ? result.watch : payload.watch ? watch.revision : null });
        setUncertain(false);
        return;
      }
      if (op === "intake.create") {
        const added = new Set(data.createdTokens);
        const skipped = new Map(data.skippedItems?.map(item => [item.token, item.reason]));
        setRows(rows.filter(row => !added.has(row.token)).map(row =>
          drafts.includes(row) ? { ...row, selected: false, skipped: skipped.get(row.token) || "unknown" } : row));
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
  function showUpdates() {
    if (!watch?.enabled) return discover();
    setTools(watch.tools);
    return run("intake.discover", { tools: watch.tools, watch: true });
  }
  const reloadList = () => watching && watch?.enabled && !toolsChanged ? showUpdates() : discover();
  async function manageWatch(op, options = {}) {
    const recover = op === "intake.watch" && options.recover === true;
    if (request.current || expired || writeBlock ||
        (recover ? !watch.unavailable || !watch.recoverable : watch.unavailable)) return;
    const controller = request.current = new AbortController();
    setBusy(op);
    setWatchError("");
    setWatchNote("");
    try {
      const { data } = await inboxRequest(signal => command(op, { expectedRevision: watch.revision, ...options }, signal),
        controller.signal, 60000);
      if (controller.signal.aborted) return;
      if (op === "intake.seen") {
        const ids = new Set(options.tokens);
        setRows(current => current.filter(row => !ids.has(row.token)));
        setWatchNote(t("已标记看过，再有新进展时仍会提醒。"));
      } else if (op === "intake.watch") {
        if (toolOptions.current) toolOptions.current.open = recover;
        if (watching) { setRows([]); setResult(null); clearFilters(); }
        if (recover) setWatchNote(t("已重置跟踪记录。若要继续跟踪，请重新授权。"));
        else if (!data.enabled) setWatchNote(t("已关闭跟踪并清除本机跟踪记录。"));
      }
      if (op !== "intake.seen" && data.enabled && (watching || !rows.some(row => row.selected || row.dirty))) {
        setOpenAfterCheck(data.revision);
      }
      await onRefresh();
    } catch (err) {
      if (!controller.signal.aborted) {
        setWatchError(err.message || t("未能确认跟踪状态，请刷新后核对。"));
        onRefresh();
      }
    } finally {
      if (request.current === controller) { request.current = null; setBusy(""); }
    }
  }
  React.useEffect(() => {
    if (watch?.enabled && (watch.pending > 0 || watch.automation)) showUpdates();
    else discover();
    return () => { request.current?.abort(); request.current = null; };
  }, []);
  React.useEffect(() => {
    if (!openAfterCheck || busy || !watch || watch.running) return;
    setOpenAfterCheck(null);
    if (watch.revision !== openAfterCheck || !watch.enabled || !sameTools(watch.tools) || !active || expired || advising || picker.choice ||
        leaving || rows.some(row => row.selected || row.dirty)) return;
    showUpdates();
  }, [openAfterCheck, watch, busy]);
  // Refresh model results without losing any manual choices, filters or open previews.
  const activityRef = React.useRef(activityKey);
  React.useEffect(() => {
    if (!activityKey || activityRef.current === activityKey) return;
    if (watch?.running || busy || watch?.stats.processing || !watching || !active || expired ||
        stale || advising || picker.choice || leaving || editing || filtered || selected.length ||
        rows.some(row => row.selected || row.dirty)) return;
    activityRef.current = activityKey;
    showUpdates();
  }, [activityKey, watch?.running, busy, watching, active, expired, stale, advising, picker.choice, leaving, editing, filtered, selected.length]);
  const create = () => {
    if (stale || writeBlock || invalid || !drafts.length) return;
    if (result.expiresAt <= Date.now()) return setOutdated(true);
    run("intake.create", { items: drafts.map(({ token, title, projectId }) =>
      ({ token, title: title.trim(), projectId })) });
  };
  const action = (text, onClick, blocked = disabled, primary = false) =>
    h("button", { type: "button", className: cx("sk-btn", primary && "primary"), disabled: blocked, onClick }, text);
  const titleOf = row => [row.title || t("未命名会话"), row.ordinal && t("同名会话 {0}", [row.ordinal])].filter(Boolean).join(" · ");
  const project = row => h("select", { className: "sk-select", disabled: disabled || (!row && !selected.length),
    "aria-label": row ? t("归入项目 · {0}", [titleOf(row)]) : t("批量归入项目"), value: row ? row.projectId : "*",
    onChange: event => change(row ? [row] : drafts, { projectId: event.target.value, dirty: true, advice: null, skipped: false }) },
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
  const advice = { processing: t("正在研判…"), action: t("建议建卡"), update: t("建议更新"), review: t("待确认"), skip: t("建议跳过"), duplicate: t("疑似重复") };
  const canReview = !disabled && !stale && !writeBlock && active;
  const canAdvise = intakeAdvisorReady(host, route);
  function closeAdvisor(results) {
    if (results) {
      // If a selected chat changes groups, keep it visible without ever
      // bringing a hidden selection into this batch. Omitted rows stay put.
      if (category && !hidden && selected.some(row => results.has(row.token) &&
          intakeCategory({ ...row, advice: results.get(row.token) }) !== category)) setCategory("");
      setRows(current => current.map(row => selected.includes(row) ? applyIntakeAdvice(row, results.get(row.token)) : row));
    }
    setAdvising(false);
    requestAnimationFrame(() => (advisorTrigger.current || ref.current?.querySelector(".sk-intake-tabs [aria-pressed=true]"))?.focus({ preventScroll: true }));
  }
  function reviewTurn(event, row) {
    if (!canReview) return;
    if (result.expiresAt <= Date.now()) return setOutdated(true);
    const target = row.advice?.target || row.owner;
    const matched = target && tasks.find(task => sameTaskChoice(target, task));
    if (target && (!matched || matched.archived || matched.status === "done" || matched.updatedAt !== target.updatedAt ||
        (matched.projectId || "") !== row.projectId)) {
      setError(t("会话或任务已变化，请返回列表重新核对。"));
      return;
    }
    picker.start(event, { key: { intake: true, token: row.token }, title: row.original, tool: row.tool,
      owner: row.owner, suggested: !row.owner && matched, adviceTicket: row.advice?.ticket,
      autoAdvice: !!row.automatic && ["action", "update"].includes(row.automatic.kind) && !row.advice?.ticket,
      watched: watch?.tools?.includes(row.tool),
      editedTitle: row.edited && row.title, projectId: row.projectId, at: row.at, pasteOnly: row.pasteOnly,
      useTitle: () => editRow(row.token) });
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
    const expanded = editing?.token === row.token;
    const suggested = recommended.includes(row);
    const locked = row.advice?.kind === "processing" || row.skipped && row.skipped !== "title";
    const projectName = row.projectId ? names.get(row.projectId) || t("项目不可用") : t("未归属");
    const edit = expanded ? t("收起编辑") : t("编辑");
    const toggle = () => expanded ? setEditing(null) : editRow(row.token);
    const extract = row.pasteOnly ? t("粘贴回复提取") : isUpdate(row) ? t("核对更新") : t("从正文提取");
    return h("div", { key: row.token, className: "sk-intake-row", "data-selected": row.selected || undefined },
      h("label", { className: "sk-intake-choice" },
        h("input", { type: "checkbox", checked: !!row.selected, disabled: disabled || !!locked, "aria-label": titleOf(row),
          onChange: event => {
            change([row], { selected: event.target.checked });
            if (event.target.checked && !row.owner && !row.title.trim()) editRow(row.token);
          } }),
        h("span", null,
          h("span", { className: "sk-intake-title" }, row.title.trim() || (row.owner ? t("未命名会话") : t("请补充标题"))),
          h("small", { title: boardTime(row.at) }, [toolNameOf(row.tool), row.folder, shortTime(row.at),
            row.ordinal && t("同名会话 {0}", [row.ordinal])].filter(Boolean).join(" · ")),
          row.skipped ? h("small", { className: "sk-intake-hint" }, skipHint[row.skipped]) :
            hint[row.hint] && h("small", null, hint[row.hint]),
          !row.skipped && isUpdate(row) && h("small", { className: "sk-intake-advice" },
            t("更新目标 · {0}", [row.owner?.title || row.advice.target.title])),
          !row.skipped && !isUpdate(row) && row.similarTitle && row.similarTitle !== row.title && h("small", null, t("相似任务 · {0}", [row.similarTitle])),
          !row.skipped && row.advice && h("small", { className: "sk-intake-advice" },
            "AI · ", advice[row.advice.kind], row.advice.reason && " · " + row.advice.reason))),
      h("span", { className: "sk-intake-tag", "data-recommended": suggested || undefined },
        row.skipped ? t("已跳过") : isUpdate(row) ? t("更新进展") : intakeCategory(row) === "similar" ? t("疑似重复") : suggested ? t("推荐") : t("待确认")),
      row.owner && h("span", { className: "sk-intake-edit" }, h("span", null, projectName)),
      !locked && !row.owner && h("button", { type: "button", className: "sk-intake-edit", onClick: toggle, disabled,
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
  if (count("update") || category === "update") categories.push(["update", t("更新进展")]);
  const manual = (text, onClick) => h("button", { type: "button", className: "sk-text sk-link-text", disabled, onClick }, text);
  const recent = watch?.recent?.map(entry => ({ ...entry, task: tasks.find(task =>
    !task.archived && sameTaskChoice(entry.task, task)) })).filter(entry => entry.task);
  const pause = intakePauseMessage(watch);
  const room = Math.max(0, 50 - selected.length);
  const group = category === "other" || category === "similar" || category === "update";
  const reconsider = selected.filter(intakeFlagged);
  const excluded = visible.filter(row => !row.selected && row.advice?.reason && intakeFlagged(row));
  const choices = (group ? eligible : recommended).filter(row => !row.selected && !intakeFlagged(row));
  const selectLabel = choices.length > room && room ? t("勾选前 {0} 项", [room]) : group ? t("勾选本组") : t("勾选推荐");
  return h("div", { className: "sk-modal-mask", "data-window-drag-exclude": "",
    onMouseDown: event => { if (event.target === event.currentTarget) escape(); } },
    h("section", { ref, className: picker.choice ? "sk-modal sk-session-inbox sk-turn-review" : "sk-modal sk-recent-intake",
      role: "dialog", "aria-modal": "true", "aria-labelledby": picker.choice ? headingId : undefined,
      "aria-label": picker.choice ? undefined : advising ? t("AI 研判") : t("发现近期任务"), "aria-busy": !!busy },
      picker.choice && h(TurnReview, { picker, headingId, host, standalone: host.standalone, tasks, projects,
        onRefresh, onOpen: finishTurn, expired: expired || !!writeBlock || (!!picker.choice.key.intake && (outdated || watchChanged)) }),
      advising && h(IntakeAdvisor, { host, route, selected, tasks, projects, active: canReview, expiresAt: result.expiresAt, dismissRef: advisorExit,
        onResult: closeAdvisor, onClose: () => closeAdvisor(null) }),
      h("div", { className: "sk-intake-stack", hidden: !!picker.choice || advising },
      h("div", { className: "sk-intake-line" },
        h("h3", null, watching ? t("待看动态") : t("发现近期任务")),
        !watching && h("select", { className: "sk-select sk-intake-range", "aria-label": t("查找时间范围"),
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
        watch?.enabled && h("div", { className: "sk-intake-line sk-intake-monitor" },
          h("span", { role: "status" }, watch.running ? t("正在检查动态…") :
            t("跟踪 {0} 个工具 · 待看 {1}", [watch.tools.length, watch.pending]),
            !watch.running && !!watch.lastCheckedAt && " · " + shortTime(watch.lastCheckedAt)),
          watching && manual(t("查找其他会话"), () => leave(() => discover(7))),
          action(t("查看动态"), () => leave(showUpdates), disabled || !!watch.running),
          manual(t("立即检查"), () => manageWatch("intake.check"))),
        watch?.automation && h("div", { className: "sk-intake-status", role: "status" },
          h("strong", null, watch.automation.mode === "apply" ? t("高把握自动写卡") : t("自动研判，仅建议")),
          " · ", intakeEvidenceLabel(host.standalone, watch.automation.evidenceMode === "excerpts"),
          " · ", watch.stats.limit === 0 ? t("今日处理 {0} 条，不限条数", [watch.stats.today]) :
            t("今日处理 {0}/{1}", [watch.stats.today, watch.stats.limit]),
          !!watch.stats.processing && " · " + t("正在研判…"),
          !!watch.stats.queued && " · " + t("排队 {0}", [watch.stats.queued]),
          watch.automation.mode === "apply" && " · " + t("本次授权已建 {0} 张，已更新 {1} 次", [watch.stats.created, watch.stats.updated])),
        pause && h("p", { className: "sk-intake-status", role: "status" }, pause),
        !!recent?.length && h("details", { className: "sk-intake-log" },
          h("summary", null, t("最近自动处理（{0}）", [recent.length])),
          recent.map(({ task, at, applied }, i) => h("div", { key: i, className: "sk-intake-line" },
            h("small", { title: boardTime(at) }, shortTime(at)),
            manual(t(applied === "created" ? "已新建「{0}」" : "已更新「{0}」", [task.title]),
              () => leave(() => onOpen(taskChoice(task))))))),
        watch?.incomplete && watch.enabled && h("p", { className: "sub" }, t("本次未能检查所有记录。已保留先前动态。")),
        watch?.unavailable && h(IntakeRecovery, { key: watch.revision, recoverable: watch.recoverable,
          disabled: disabled || !!writeBlock,
          reset: () => manageWatch("intake.watch", { tools: [], instanceId: scope.epoch, recover: true }) }),
        watchError && h("p", { role: "alert" }, watchError),
        watchNote && h("p", { role: "status", className: "sub" }, watchNote),
        h("details", { className: "sk-intake-tools", ref: toolOptions },
          h("summary", null, t("本机工具（{0}）", [tools.length]), " · ", watch?.enabled ? t("管理自动跟踪") : t("选择工具与自动跟踪")),
          h("div", { className: "sk-intake-line" }, availableLocalTools(native).map(id =>
            h("label", { key: id, className: "sk-inbox-check" },
              h("input", { type: "checkbox", checked: tools.includes(id), disabled, onChange: event =>
                setTools(event.target.checked ? tools.concat(id) : tools.filter(tool => tool !== id)) }), toolNameOf(id)))),
          h(SourceReadNotice, { tools }),
          tools.includes("minimax") && h("p", { className: "sub" }, t("只读 MiniMax Code 本机索引。共用数据目录的账号无法区分，请确认目录后连接。")),
          watch && !watch.unavailable && h("p", { className: "sub" },
            t("范围包括所选工具当前和新增的可访问本机目录。"),
            t("开启后每 5 分钟检查所选工具近 7 天的会话标题和活动时间。关掉看板后服务仍运行就会继续，服务重启会补查。"),
            host.standalone && t("MiniMax Code 可能在看板关闭后暂停服务。")),
          watch?.enabled && h("p", { className: "sub" }, t("正在跟踪 · {0}", [watch.tools.map(toolNameOf).join(" · ")])),
          !watch || watch.unavailable ? action(t("查找所选工具"), () => leave(discover), disabled || !tools.length) :
            h(IntakePermissions, { key: watch.revision, watch, route, enabled: aiEnabled, standalone: host.standalone,
              disabled: disabled || !!writeBlock, tools, same: sameTools(watch.tools),
              search: action(t("查找所选工具"), () => leave(discover), disabled || !tools.length),
              save: automation => {
                const save = () => manageWatch("intake.watch", { tools, instanceId: scope.epoch, ...(automation && { automation }) });
                if (watching) leave(save); else save();
              },
              stop: watch.enabled && action(t("关闭并清除跟踪记录"), () => {
                const stop = () => manageWatch("intake.watch", { tools: [], instanceId: scope.epoch });
                if (watching) leave(stop); else stop();
              }, disabled || !!writeBlock) })),
        toolsChanged && !busy && h("p", { className: "sub", role: "status" }, t("工具选择已变化。点击「查找所选工具」更新候选。")),
        result?.errors?.length > 0 && h("details", { className: "sk-source-warnings" },
          h("summary", null, t("部分工具未能检查")),
          result.errors.map(({ tool, error }) => h("p", { key: tool }, toolNameOf(tool), " · ", error)),
          action(t("重试"), () => leave(reloadList), disabled || !tools.length)),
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
          excluded.length > 0 && h("span", { className: "sub", role: "status" },
            t("AI 建议跳过或重复的 {0} 项未勾选，可逐项重新勾选。", [excluded.length])),
          reconsider.length > 0 && manual(t("取消勾选 AI 建议跳过或重复的 {0} 项", [reconsider.length]),
            () => change(reconsider, { selected: false })),
          selected.length > 0 && manual(t("清空选择"), () => change(selected, { selected: false }))),
        visible.length ? h("div", { className: "sk-intake-results" }, visible.map(candidate)) :
          result && !busy && h("div", { className: "sk-intake-line" },
            h("p", { className: "sub" }, filtered ? t("没有匹配的会话") : watching ?
              (result.next ? t("这一页没有待看动态，可继续加载。") : t("当前没有可显示的待看动态。")) : result.errors?.length || result.warning
              ? t("可读取的会话中没有新候选。") : t("没有新的候选任务。")),
            filtered ? manual(t("查看全部"), clearFilters) : !watching && days === 7 &&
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
      !leaving && (error || busy || writeBlock || invalid || uncertain || outdated || watchChanged) && h("div", { className: "sk-inbox-note", role: "status" },
        busy === "intake.create" ? t("创建中…") : busy === "intake.undo" ? t("撤销中…") : busy ? t("读取中…") :
          uncertain ? t("没能确认写入结果，请先核对看板，再重新查找。") : error || writeBlock ||
          (outdated || watchChanged ? t("候选已过期，请重新查找。") : invalid)),
      h("div", { className: "sk-modal-foot" }, leaving ? h(React.Fragment, null,
        action(t("继续编辑"), () => setLeaving(null), false, true), action(t("放弃编辑"), () => {
          setLeaving(null); leaving();
        }, false)) : uncertain || error || outdated || toolsChanged || watchChanged ? action(t("重新查找"), () => leave(reloadList), disabled || !tools.length) :
        rows.length > 0 && h(React.Fragment, null,
          h("span", { role: "status" }, t("已选 {0}", [selected.length]), hidden > 0 && h("button", {
            type: "button", className: "sk-text", disabled, onClick: clearFilters,
          }, t("另有 {0} 项不在本次，查看全部", [hidden]))),
          retry && action(t("重新查找"), () => leave(reloadList), disabled || !tools.length),
          watching && selected.length > 0 && action(t("标为看过"), () => manageWatch("intake.seen", { tokens: selected.map(row => row.token) }), disabled || !!writeBlock),
          drafts.length > 0 && available.length > 0 && project(null),
          selected.length > 0 && canAdvise && h("button", { type: "button", className: "sk-btn", ref: advisorTrigger,
            disabled: !canReview, onClick: () => setAdvising(true),
            title: t("先核对问答摘录和相关任务，每次最多 {0} 个会话。", [intakeAdvisorLimit]) },
            h(Icon, { name: "spark", size: 14 }), t("AI 研判")),
          selected.length > drafts.length && action(t("核对更新") + " · " + (selected.length - drafts.length),
            event => reviewTurn(event, selected.find(isUpdate)), !canReview, true),
          (drafts.length > 0 || !selected.length) && action(t("确认创建 {0} 个待办", [drafts.length]), create,
            disabled || !!writeBlock || !!invalid || !drafts.length, true))))));
}
