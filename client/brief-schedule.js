function scheduledBriefText(row, zone) {
  const labels = {
    reply: t("等你回应"), revise: t("交付物需修改"), overdue: t("已逾期"), blocked: t("问题与阻碍"),
    review: t("待核对的结果"), due: t("今天到期"), followup: t("跟进提醒"), priority: t("优先处理"), activity: t("有活动"),
  };
  const lines = [t("每日简报") + " · " + row.day + " · " + t("全看板"),
    t("有活动 {0} 项 · 整项验收 {1} 项", [row.active, row.accepted]),
    t("版本通过 {0} 个 · 退修 {1} 个", [row.passed, row.revise])];
  if (row.due !== null) {
    lines.push(t("当天到期 {0} 项 · 逾期 {1} 项 · 受阻 {2} 项 · 待核对 {3} 项",
      [row.due, row.overdue, row.blocked, row.review]));
    if (row.followUps) lines.push(t("跟进提醒 {0} 项", [row.followUps]));
  } else lines.push(t("依据保留的活动记录补生成，无法还原当天的待办状态。"));
  lines.push(...briefProjectLines(row, row.due !== null, labels));
  if (row.items.length) lines.push("", ...row.items.map(item => "• " + labels[item.reason] + " · " + item.title));
  lines.push("", (row.late ? t("补生成") : t("生成于")) + " · " + boardTime(row.at, zone));
  return lines.join("\n");
}

function briefScheduleSummary(settings) {
  const time = settings.time || t("未设置时间");
  const content = !settings.includeTitles ? t("不含标题和项目名称")
    : settings.includeProjectNames ? t("含标题和项目名称") : t("仅含任务标题");
  return [settings.enabled ? t("每天 {0}", [time]) : t("未启用") + " · " + time, content].join(" · ");
}

// A draft is a settings intent, never a copy of history or the scheduler
// clock. Turning off resumes from the saved time, even after a conflict.
// It can revoke disclosure, but must never opt in to more saved content.
function briefSettingsDraft(saved, form, patch) {
  const next = { ...form, ...patch };
  const includeTitles = !!(next.includeTitles && (next.enabled || saved.includeTitles));
  return {
    revision: next.revision, enabled: next.enabled, time: next.enabled ? next.time : saved.time,
    includeTitles, includeProjectNames: !!(includeTitles && next.includeProjectNames && (next.enabled || saved.includeProjectNames)),
  };
}

function BriefSchedule({ scheduleDraft, scheduleCache, panelActive = true, expanded, pushToast, onUnread }) {
  const [disclosed, setOpen] = React.useState(false);
  const open = expanded && disclosed;
  // An open nested <details> stays open in the DOM when its parent folds.
  // Only request history while the user can see it. Keep the shared summary.
  const [saved, setSaved] = React.useState(scheduleCache?.current?.summary || null);
  const [draft, edit] = React.useState(scheduleDraft?.current || null);
  const setDraft = value => {
    if (scheduleDraft) scheduleDraft.current = value;
    edit(value);
  };
  const [selected, setSelected] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [clear, setClear] = React.useState(null);
  const clearTrigger = React.useRef(null);
  const cancelButton = React.useRef(null);
  const restoreClearFocus = React.useRef(false);
  const cancelClear = () => {
    restoreClearFocus.current = true;
    setClear(null);
  };
  React.useLayoutEffect(() => {
    if (clear && open) cancelButton.current?.focus();
    else if (restoreClearFocus.current) clearTrigger.current?.focus();
    restoreClearFocus.current = false;
  }, [clear, open]);
  const [error, setError] = React.useState("");
  const pending = React.useRef(null);
  const paused = React.useRef(!panelActive);
  const controls = React.useRef(null);
  const keepDraft = keep => {
    setDraft(keep ? briefSettingsDraft(saved, draft, { revision: saved.revision }) : null);
    // The choice disappears. Return keyboard users to the next relevant control.
    requestAnimationFrame(() => controls.current?.querySelector(keep ? "button.primary:enabled" : "input")?.focus());
  };
  const saveResult = data => {
    // The board instance shares only non-content metadata across view changes.
    const { history, ...summary } = data;
    if (scheduleCache) scheduleCache.current = { minute: Math.floor(Date.now() / 60000), summary };
    setSaved(data);
    onUnread(data.unread);
    setError("");
  };
  const load = async (op, withHistory = open) => {
    if (pending.current?.writing || (op === "set" && (error || conflict || !draft))) return;
    if (op === "clear" && (!clear || error || draft || clear !== saved?.revision)) return;
    pending.current?.abort();
    const run = new AbortController();
    run.writing = !!op;
    pending.current = run;
    if (op || error) setBusy(true);
    const timeout = setTimeout(() => run.abort(), 12000);
    try {
      const body = op === "set" ? { op, expectedRevision: draft.revision, enabled: draft.enabled,
        time: draft.time, includeTitles: draft.includeTitles,
        includeProjectNames: !!(draft.includeTitles && draft.includeProjectNames) } : op ? { op, expectedRevision: op === "clear" ? clear : saved.revision } : null;
      const { data } = await apiRequest("/brief-schedule" + (op || withHistory ? "" : "?summary=1"), {
        signal: run.signal, ...(body ? { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body) } : {}),
      });
      if (pending.current !== run) return;
      if (!data?.revision || ((op || withHistory) && !Array.isArray(data.history))) throw new Error();
      saveResult(data);
      if (op) {
        setDraft(null);
        setClear(null);
        if (op !== "seen") setSelected("");
        pushToast(op === "clear" ? t("简报历史已清除") : op === "seen" ? t("已全部标为已读") :
          data.enabled ? t("已保存定时设置") : t("定时简报已停用"), "info");
      }
    } catch (cause) {
      if (pending.current !== run) return;
      if (op === "set" && cause.status === 409 && cause.code === "revision-conflict") {
        // Only refresh. Never repeat the write or advance the draft's revision here.
        pending.current = null;
        return load(null, true);
      }
      if (op === "clear") setClear(null);
      setError(op === "set" ? t("无法确认保存结果，请重新读取。") :
        !op && draft ? t("未读到最新设置，已保留你的修改。") :
        cause.status === 409 ? t("简报在其他窗口有更新，重新载入后再操作。") :
        t("无法确认定时简报状态，请重新载入。"));
    } finally {
      clearTimeout(timeout);
      if (pending.current === run) {
        pending.current = null;
        setBusy(false);
      }
    }
  };
  React.useEffect(() => () => {
    pending.current?.abort();
    pending.current = null;
  }, []);
  // Use the board clock, including when another window enabled the schedule.
  // Reopening Today in the same minute reuses the summary, not a title list.
  const minute = Math.floor(Date.now() / 60000);
  React.useEffect(() => {
    if (!panelActive) {
      paused.current = true;
      if (pending.current && !pending.current.writing) {
        pending.current.abort();
        pending.current = null;
        setBusy(false);
      }
      return;
    }
    const resume = paused.current;
    paused.current = false;
    if (!open && clear) setClear(null);
    if ((open && clear) || draft || error) return;
    const cache = scheduleCache?.current;
    if (!resume && !open && cache?.minute === minute) {
      if (pending.current && !pending.current.writing) {
        pending.current.abort();
        pending.current = null;
      }
      setSaved(cache.summary);
      return;
    }
    void load(null, open);
  }, [open, minute, panelActive]);
  // A read already in flight when confirmation opened may replace history.
  React.useLayoutEffect(() => {
    if (clear && (clear !== saved?.revision || !panelActive)) setClear(null);
  }, [saved?.revision, clear, panelActive]);
  const form = draft || saved;
  // Keep both versions visible after a read conflict. Retrying a read must
  // never discard the unsaved time, nor give it permission to overwrite.
  const conflict = draft && saved && draft.revision !== saved.revision;
  const issue = React.useRef(null);
  React.useLayoutEffect(() => {
    if (open && panelActive && !busy && (error || conflict)) issue.current?.focus();
  }, [open, panelActive, busy, error, !!conflict]);
  const update = patch => {
    setDraft(briefSettingsDraft(saved, form, patch));
    setClear(null);
  };
  const row = saved?.history?.find(item => item.day === selected) || saved?.history?.[0];
  const text = row && scheduledBriefText(row, saved.clock?.zone);
  const action = (label, handler, disabled = false, kind = "", ref = null) => h("button", { type: "button", ref,
    className: "sk-btn " + kind, disabled: busy || disabled, onClick: handler }, label);
  return h("details", { className: "sk-brief-schedule", onToggle: e => {
    setOpen(e.currentTarget.open);
    if (!e.currentTarget.open) setClear(null);
  } },
    h("summary", null, h(Icon, { name: "chevron", size: 12 }), h("strong", null, t("定时简报")),
      h("span", null, t("全看板")),
      draft ? h("span", null, t("有未保存的设置")) : saved && h("span", null, saved.enabled ? t("每天 {0}", [saved.time]) : t("未启用"))),
    open && h("div", { className: "sk-schedule-body" },
      h("p", { className: "sub" }, t("按看板服务所在设备的时间汇总全看板未归档任务，不受筛选影响。服务运行时每天生成一份，重启后最多补近 14 天。")),
      saved && h("p", { className: "sub" }, scheduleTimeLabel(draft ? { zone: saved.clock?.zone } : saved.clock)),
      error && h("div", { className: "sk-brief-bar", role: "alert", ref: issue, tabIndex: -1 }, error,
        action(draft ? t("重新读取") : t("重新载入"), () => { setClear(null); void load(null, true); })),
      !error && conflict && h("div", { className: "sk-schedule-body sk-schedule-conflict", role: "alert", ref: issue, tabIndex: -1 },
        h("strong", null, t("简报设置已更新，请核对")),
        h("div", null, h("b", null, t("已保存")), " · ", briefScheduleSummary(saved)),
        h("div", null, h("b", null, t("我的草稿")), " · ", briefScheduleSummary(draft)),
        h("div", { className: "sk-brief-bar" },
          action(t("采用已保存设置"), () => keepDraft(false)),
          action(t("保留我的修改"), () => keepDraft(true))),
        h("span", { className: "sub" }, t("保留修改后，还需点“保存定时设置”。"))),
      saved?.delayed && h("p", { role: "status" }, t("本次生成暂未完成，服务将自动重试。")),
      form && h("div", { className: "sk-schedule-controls", ref: controls },
        h("label", null, h("input", { type: "checkbox", checked: form.enabled, disabled: busy,
          onChange: e => update({ enabled: e.target.checked }) }), t("每天自动生成")),
        h("input", { type: "time", className: "sk-input", "aria-label": t("生成时间"), value: form.time,
          "aria-invalid": form.enabled && !form.time, disabled: busy || !form.enabled, onChange: e => update({ time: e.target.value }) }),
        h("label", null, h("input", { type: "checkbox", checked: form.includeTitles, disabled: busy || !form.enabled,
          onChange: e => update({ includeTitles: e.target.checked, includeProjectNames: false }) }), t("包含任务标题")),
        form.includeTitles && h("label", null, h("input", { type: "checkbox", checked: !!form.includeProjectNames,
          disabled: busy || !form.enabled, onChange: e => update({ includeProjectNames: e.target.checked }) }), t("包含项目名称")),
        action(t("保存定时设置"), () => load("set"), !draft || !form.time || !!error || conflict, "primary"),
        draft && !error && !conflict && action(t("放弃定时设置修改"), () => { setDraft(null); void load(null, true); })),
      draft && !error && !conflict && saved?.enabled && !draft.enabled &&
        h("p", { className: "sk-schedule-notice", role: "status" }, t("停用尚未保存。当前仍每天 {0} 自动生成。", [saved.time])),
      draft?.enabled && !draft.time && h("p", { className: "sk-schedule-notice", role: "status" },
        t("请填写生成时间，或取消勾选“每天自动生成”后保存。")),
      form && h("p", { className: "sub" }, t("看板服务保留最近 14 份，不随备份导出。勾选标题后每份最多保留 5 项，停用或取消勾选不删除已有标题。")),
      form && h("p", { className: "sub" }, t("最多列出 10 个有活动或待处理的分组。勾选任务标题后可另选项目名称，取消勾选不清除历史。")),
      draft?.enabled && h("p", { className: "sub" }, t("若今天已到生成时间，保存后立即补一份。当天已生成则从明天生效。")),
      !row && saved?.history && h("p", { className: "sub" }, t("暂无已保存的简报。")),
      row && h(React.Fragment, null,
        h("div", { className: "sk-brief-bar" },
          h("select", { className: "sk-select", "aria-label": t("简报历史"), value: row.day, disabled: busy,
            onChange: e => setSelected(e.target.value) },
          saved.history.map((item, i) => h("option", { key: item.day, value: item.day },
            item.day + (i < saved.unread ? " · " + t("未读") : "") + (item.late ? " · " + t("补生成") : "")))),
          saved.unread > 0 && action(t("全部标为已读"), () => load("seen"), !!draft || !!error)),
        h("pre", { className: "sk-scheduled-report" }, text),
        h("div", { className: "sk-brief-bar" },
          action(t("复制这份简报"), () => copyWithToast(text, t("每日简报"), pushToast)),
          !clear && action(t("清除简报历史"), () => setClear(saved.revision), !!draft || !!error, "ghost", clearTrigger)),
        clear && h("div", { className: "sk-brief-bar sk-brief-clear", role: "alert",
          onKeyDown: event => {
            if (event.key !== "Escape" || isComposingKey(event) || busy) return;
            event.preventDefault();
            event.stopPropagation();
            cancelClear();
          } },
          h("span", null, t("清除全部 {0} 份本机简报？此操作无法撤销，不影响后续定时。", [saved.history.length])),
          action(t("取消"), cancelClear, false, "", cancelButton), action(t("确认清除历史"), () => load("clear"), !!error, "danger")))));
}
