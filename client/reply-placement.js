// A reviewed question is independent of the text to save on the card.
// Only the host can resolve a composer, and neither path submits its draft.
function ReplyPlacement({ host, choice, value, field, blocked, busy, setBusy, receipt }) {
  const { target, boardId, projectUpdatedAt } = choice;
  const mini = host.standalone;
  const sessions = target.sessions || [];
  const [selected, select] = React.useState(sessions.length === 1 ? sessions[0].id : "");
  const session = sessions.find(row => row.id === selected);
  const [result, setResult] = React.useState(null);
  const show = message => setResult(message ? { value, selected, message } : null);
  const [bridge] = React.useState(() => mini ? host.appendDraft : host.placeDraft);
  const active = React.useRef(false);
  React.useLayoutEffect(() => {
    active.current = !blocked;
    return () => { active.current = false; };
  }, [blocked, value, selected, host]);
  if (!bridge || !boardId || (!mini && !sessions.length)) return null;
  const labels = reviewNameMap(sessions, row => row.title || t("未命名会话"));
  const placed = receipt.current;
  const matches = row => row?.value === value && row.selected === selected;
  const locked = placed?.unknown || matches(placed);
  const status = locked ? placed.message : matches(result) ? result.message : "";
  const place = async event => {
    if (busy || blocked || locked || receipt.current?.pending || event.detail > 1 || !value.trim() || (!mini && !session)) return;
    const node = field.current;
    const current = () => active.current && boardLifetime.active && !boardLifetime.connectionExpired &&
      !!node && field.current === node && node.value === value && bridge === (mini ? host.appendDraft : host.placeDraft);
    const changed = t("原目标已不可用，请重新选择。");
    if (!current()) { show(changed); return; }
    const attempt = { pending: true, selected, value };
    receipt.current = attempt;
    setBusy(true);
    show("");
    let message = changed, applied = false, unknown = false;
    try {
      if (mini) {
        // Keep the user's gesture and the host's own target confirmation.
        // Never request session access just to identify a Mini App tab.
        const outcome = await appendReviewedDraft(host, value);
        applied = outcome === "applied";
        unknown = outcome === "unknown";
        message = applied ? t("已追加到对话草稿，尚未发送。") : draftResultMessage(outcome, host);
      } else {
        const before = host.currentSession?.();
        const state = await inboxRequest(signal => apiRequest("/state?maintenance=summary", { signal }), null, 5000);
        const card = state?.tasks?.find(task => sameTaskChoice(target, task));
        const project = state?.projects?.find(row => row.id === target.projectId);
        if (!current() || before !== host.currentSession?.() || state?.storage?.boardId !== boardId ||
            !state.storage.writable || state.storage.recoveryRequired || !card || card.archived || card.status === "done" ||
            card.updatedAt !== target.updatedAt || card.projectId !== target.projectId ||
            (target.projectId && (!project || project.archived || project.updatedAt !== projectUpdatedAt)) ||
            !card.sessions?.some(row => row.id === selected && row.title === session.title)) return;
        const outcome = await host.placeDraft(selected, value, current);
        if (outcome?.reason === "superseded") return;
        applied = outcome?.ok && outcome.result === "applied";
        message = applied ? t("已放入会话输入框，确认后发送") : outcome?.result === "preserved"
          ? t("输入框已有草稿，已保留原草稿") : t("会话输入框未就绪");
      }
    } catch {
      unknown = true;
      message = t("未能确认草稿放置");
    } finally {
      receipt.current = applied || unknown ? { value, selected, unknown, message } : null;
      if (active.current && !receipt.current) show(message);
      setBusy(false);
    }
  };
  return h("div", { className: "sk-reply-place" },
    !mini && h("label", null, t("目标会话"),
      h("select", { className: "sk-select", "aria-label": t("目标会话"), disabled: busy || blocked, value: selected,
        onChange: event => { select(event.target.value); show(""); } },
        !selected && h("option", { value: "", disabled: true }, t("请选择目标会话")),
        sessions.map(row => h("option", { key: row.id, value: row.id }, labels.get(row.id))))),
    h("button", { type: "button", className: "sk-btn", disabled: busy || blocked || !!locked || !value.trim() || (!mini && !session),
      onClick: place }, busy ? t("放入中…") : mini ? t("追加到对话") : t("放入会话")),
    h("small", { role: "status" }, status || (mini ? host.chatHelp?.draft : t("草稿会放入会话输入框，由你检查后发送。"))));
}
