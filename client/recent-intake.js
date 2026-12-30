function IntakeButton({ onClick }) {
  return h("button", { type: "button", className: "sk-btn sk-intake-open", onClick, "aria-haspopup": "dialog",
    title: t("近 7 天，按会话标题推荐，不发送给模型。") },
    h(Icon, { name: "search", size: 14 }), t("发现近期任务"));
}

function RecentIntake({ standalone, projects, writeBlock, expired, onRefresh, onBrowse, onClose }) {
  const ref = React.useRef(null), request = React.useRef(null);
  const native = standalone ? "minimax" : "dsh";
  const [tools, setTools] = React.useState(() => availableLocalTools(native, true));
  const [result, setResult] = React.useState(null);
  const [rows, setRows] = React.useState([]);
  const [query, setQuery] = React.useState("");
  const [busy, setBusy] = React.useState("");
  const [error, setError] = React.useState("");
  const [uncertain, setUncertain] = React.useState(false);
  const [receipt, setReceipt] = React.useState(null);
  const [leaving, setLeaving] = React.useState(null);
  const disabled = !!busy || expired;
  const writing = !!busy && busy !== "intake.discover";
  const toolsChanged = result && (result.tools.length !== tools.length || tools.some(tool => !result.tools.includes(tool)));
  const available = projects.filter(project => !project.archived);
  const names = React.useMemo(() => reviewNameMap(projects), [projects]);
  const missing = id => id && !available.some(project => project.id === id);
  const selected = rows.filter(row => row.selected);
  const term = query.trim().toLowerCase();
  const visible = rows.filter(row => !term ||
    [row.original, row.title, toolNameOf(row.tool), row.folder].join(" ").toLowerCase().includes(term));
  const hidden = selected.filter(row => !visible.includes(row)).length;
  const recommended = visible.filter(row => row.reason === "recommended" && row.title.trim() && !row.skipped && !missing(row.projectId));
  const invalid = selected.some(row => !row.title.trim()) ? t("请先填写任务标题。") :
    selected.some(row => missing(row.projectId)) ? t("原项目已不可用。请选择其他项目，或选择“未归属”。") : "";
  const change = (targets, patch) => setRows(previous =>
    previous.map(row => targets.includes(row) ? { ...row, ...patch } : row));
  function leave(next) {
    if (writing) return;
    if (leaving) setLeaving(null);
    else if (rows.some(row => row.dirty || row.selected)) setLeaving(() => next);
    else next();
  }
  useDialogFocus(ref, () => leave(onClose));
  useBodyScrollLock(ref);

  // Tokens identify one review, never a title or folder. A new search retires
  // the old choices. Editing or filtering alone never starts a request.
  async function run(op, payload) {
    if (request.current || expired) return;
    const reading = op === "intake.discover";
    const controller = request.current = new AbortController();
    setBusy(op);
    setError("");
    try {
      const { data } = await inboxRequest(signal => command(op, payload, signal), controller.signal, 20000);
      if (controller.signal.aborted) return;
      if (reading) {
        const titles = data.rows.map(item => item.title);
        setRows(data.rows.map((item, index) => ({
          ...item, original: item.title, title: prefillTaskTitle(item.title), projectId: item.projectId || "",
          ordinal: titles.indexOf(item.title) === titles.lastIndexOf(item.title) ? 0 :
            titles.slice(0, index + 1).filter(title => title === item.title).length,
        })));
        setQuery("");
        setResult({ ...data, tools });
        setUncertain(false);
        return;
      }
      if (op === "intake.create") {
        const added = new Set(data.createdTokens);
        setRows(rows.filter(row => !added.has(row.token)).map(row =>
          row.selected ? { ...row, selected: false, skipped: true } : row));
        setReceipt({ message: t("已创建 {0} 个待办，跳过 {1} 个。", [data.created, data.skipped]),
          token: data.undoToken });
      } else {
        setReceipt({ message: t("已移入回收站 {0} 个，保留 {1} 个。", [data.undone, data.skipped]) });
      }
      onRefresh();
    } catch (err) {
      if (controller.signal.aborted) return;
      if (!reading && (!err.status || err.status >= 500)) {
        // A missing acknowledgement is not proof of failure. Never replay
        // the batch or allow a blind resubmission with these tokens.
        setUncertain(true);
        setReceipt(null);
        onRefresh();
      } else setError(err.message || t("读取超时（{0} 秒）", [20]));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy("");
      }
    }
  }
  const discover = () => run("intake.discover", { tools });
  React.useEffect(() => {
    discover();
    return () => { request.current?.abort(); request.current = null; };
  }, []);
  const create = () => run("intake.create", { items: selected.map(({ token, title, projectId }) =>
    ({ token, title: title.trim(), projectId })) });
  const action = (text, onClick, blocked = disabled, primary = false) =>
    h("button", { type: "button", className: cx("sk-btn", primary && "primary"), disabled: blocked, onClick }, text);
  const titleOf = row => [row.title || t("未命名会话"), row.ordinal && t("同名会话 {0}", [row.ordinal])].filter(Boolean).join(" · ");
  const project = row => h("select", { className: "sk-select", disabled: disabled || (!row && !selected.length),
    "aria-label": row ? t("归入项目 · {0}", [titleOf(row)]) : t("批量归入项目"), value: row ? row.projectId : "*",
    onChange: event => change(row ? [row] : selected, { projectId: event.target.value, dirty: true }) },
    !row && h("option", { value: "*", disabled: true }, t("批量归入项目")),
    row && missing(row.projectId) && h("option", { value: row.projectId, disabled: true }, t("项目不可用")),
    h("option", { value: "" }, t("未归属")),
    available.map(item => h("option", { key: item.id, value: item.id }, names.get(item.id))));
  const candidate = row => h("div", { key: row.token, className: "sk-intake-row", "data-selected": row.selected || undefined },
    h("input", { type: "checkbox", checked: !!row.selected, disabled, "aria-label": titleOf(row),
      onChange: event => change([row], { selected: event.target.checked }) }),
    h("div", null,
      h("input", { className: "sk-input", value: row.title, disabled, maxLength: TEXT_LIMITS.title, autoComplete: "off",
        placeholder: t("请补充标题"), "aria-label": t("任务标题") + " · " + titleOf(row),
        onChange: event => change([row], { title: event.target.value, dirty: true }) }),
      h("small", { title: boardTime(row.at) }, [toolNameOf(row.tool), row.folder, shortTime(row.at),
        row.ordinal && t("同名会话 {0}", [row.ordinal])].filter(Boolean).join(" · ")),
      row.similarTitle && h("small", null, t("相似任务 · {0}", [row.similarTitle])),
      row.skipped && h("small", null, t("已跳过。请检查同名任务或重新查找。"))),
    h("span", { className: "sk-intake-tag", "data-recommended": recommended.includes(row) || undefined },
      !row.title.trim() ? t("请补充标题") : row.skipped ? t("已跳过") : row.reason === "similar" ? t("疑似重复") :
        recommended.includes(row) ? t("推荐") : t("待确认")),
    project(row));
  const search = t("搜索标题、工具或目录");
  return h("div", { className: "sk-modal-mask", "data-window-drag-exclude": "",
    onMouseDown: event => { if (event.target === event.currentTarget) leave(onClose); } },
    h("section", { ref, className: "sk-modal sk-recent-intake", role: "dialog", "aria-modal": "true",
      "aria-label": t("发现近期任务"), "aria-busy": !!busy },
      h("div", { className: "sk-intake-line" },
        h("h3", null, t("发现近期任务")),
        action(busy === "intake.discover" ? t("取消读取") : t("关闭"), () => leave(onClose), writing)),
      leaving ? h("p", { role: "alert" }, t("放弃尚未保存的编辑和选择？")) :
      h("div", { className: "sk-modal-body" },
        h("details", { className: "sk-intake-tools" },
          h("summary", null, t("本机工具（{0}）", [tools.length]), " · ", t("近 7 天，按会话标题推荐，不发送给模型。")),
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
          result.errors.map(({ tool, error }) => h("p", { key: tool }, toolNameOf(tool), " · ", error))),
        result?.warning && h("p", { className: "sub" }, t("有些记录无法读取，结果可能不完整。")),
        result && h("p", { className: "sub" }, t("候选 {0} · 推荐 {1} · 已过滤 {2}", [visible.length, recommended.length, result.skipped]),
          result.more && " " + t("仅显示部分记录。")),
        result && (result.more || !rows.length) && h("div", null,
          h("button", { className: "sk-text", type: "button", disabled, onClick: () => leave(onBrowse) }, t("按目录查找"))),
        rows.length > 0 && h("div", { className: "sk-intake-line" },
          h("input", { className: "sk-input", type: "search", placeholder: search, "aria-label": search, value: query,
            disabled, autoComplete: "off", onChange: event => setQuery(event.target.value) }),
          action(t("勾选推荐"), () => change(recommended, { selected: true }), disabled || !recommended.length),
          action(t("清空选择"), () => change(selected, { selected: false }), disabled || !selected.length)),
        visible.length ? h("div", null, visible.map(candidate)) :
          result && !busy && h("p", { className: "sub" }, term ? t("没有匹配的会话") : t("没有新的候选任务。"))),
      !leaving && receipt && h("div", { className: "sk-intake-line sk-intake-receipt", role: "status" },
        h("span", null, receipt.message, receipt.token && " " + t("5 分钟内可在此撤销，只有未改动的新卡会移入回收站。")), receipt.token &&
          action(t("撤销本次"), () => run("intake.undo", { token: receipt.token }), disabled || !!writeBlock)),
      !leaving && (error || busy || writeBlock || invalid || uncertain) && h("div", { className: "sk-inbox-note", role: "status" },
        busy === "intake.create" ? t("创建中…") : busy === "intake.undo" ? t("撤销中…") : busy ? t("读取中…") :
          uncertain ? t("没能确认写入结果，请先核对看板，再重新查找。") : error || writeBlock || invalid),
      h("div", { className: "sk-modal-foot" }, leaving ? h(React.Fragment, null,
        action(t("继续编辑"), () => setLeaving(null), false, true), action(t("放弃编辑"), () => {
          setLeaving(null); leaving();
        }, false)) : uncertain || error ? action(t("重新查找"), () => leave(discover), disabled || !tools.length) :
        h(React.Fragment, null,
          h("span", { role: "status" }, t("已选 {0}", [selected.length]), hidden > 0 && " · " + t("含筛选外 {0} 个", [hidden])),
          available.length > 0 && project(null),
          action(t("确认创建 {0} 个待办", [selected.length]), create,
            disabled || !!writeBlock || !!invalid || !selected.length, true)))));
}
