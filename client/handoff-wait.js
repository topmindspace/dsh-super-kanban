// Waiting details stay outside the card, including its copyable drafts.
function handoffWaitFor(board, task) {
  if (!task?.createdAt || board?.handoffWaitUnavailable || !Array.isArray(board?.handoffWaits)) return null;
  return board.handoffWaits.find(row => sameTaskChoice(row, task)) || null;
}

function handoffWaitReview(board, task) {
  const boardId = board?.storage?.boardId;
  if (board?.capabilities?.handoffWait !== true || board.handoffWaitUnavailable ||
      !boardId || !task?.id || !task.createdAt || !task.updatedAt) return null;
  const record = handoffWaitFor(board, task);
  const ended = board.handoffWaitRevisions;
  return { boardId, ...taskChoice(task), updatedAt: task.updatedAt, title: task.title, scope: taskScopeLabel(task),
    inactive: !!task.archived || task.status === "done", record,
    revision: record?.revision || (ended && Object.hasOwn(ended, task.id) && ended[task.id]) || null };
}

function sameHandoffWaitReview(review, current) {
  return sameTaskChoice(review, current) && review.boardId === current.boardId &&
    review.updatedAt === current.updatedAt && review.title === current.title && review.scope === current.scope &&
    review.inactive === current.inactive && review.revision === current.revision && !!review.record === !!current.record;
}

function sameHandoffWaitFields(a, b) {
  return a.who === b.who && a.what === b.what && a.followUpDate === b.followUpDate;
}

function handoffWaitPayload(review, board, task, draft, today) {
  if (!sameHandoffWaitReview(review, handoffWaitReview(board, task)) || boardWriteBlock(board)) return null;
  const { boardId, id, createdAt, updatedAt, revision, record } = review;
  const target = { boardId, id, expectedCreatedAt: createdAt, expectedUpdatedAt: updatedAt, expectedRevision: revision };
  if (draft === null) return record ? { ...target, wait: null } : null;
  if (review.inactive || typeof draft?.who !== "string" || typeof draft.what !== "string" ||
      typeof draft.followUpDate !== "string") return null;
  const who = draft.who.trim(), what = draft.what.trim(), date = draft.followUpDate;
  const wait = { who, what, followUpDate: date };
  if ((!who && !what && !date) || who.length > HANDOFF_WAIT_LIMITS.who || what.length > HANDOFF_WAIT_LIMITS.what ||
      (date && (!reviewDate(date) || (date < today && date !== record?.followUpDate))) ||
      (record && sameHandoffWaitFields(record, wait))) return null;
  return { ...target, wait };
}

function useHandoffWait({ board, task, original, disabled, beforeOpen, onReply, onChanged, onSaved, pushToast }) {
  const [review, setReview] = React.useState(null);
  const heading = React.useRef(null), trigger = React.useRef(null);
  const current = handoffWaitReview(board, task);
  const record = current?.record;
  const stale = original !== undefined && !sameHandoffWaitReview(original, current);
  const blocked = disabled || stale || !!boardWriteBlock(board);
  const button = current && (record || !current.inactive) && h("button", {
    type: "button", ref: trigger, className: "sk-text sk-handoff-edit", disabled: blocked, "aria-haspopup": "dialog",
    onClick: () => {
      if (blocked || (beforeOpen && !beforeOpen())) return;
      setReview(original || current);
    },
  }, !record ? t("记下交接") : current.inactive ? t("结束等待") : t("修改或改期"));
  const section = board?.handoffWaitUnavailable
    ? h("p", { className: "sk-note-tiny", role: "status" }, t("本机交接记录不可用，无法查看或修改等待。"))
    : !record ? button : h("section", { className: "sk-handoff-wait", "aria-label": t("交接等待") },
      h("strong", { ref: heading, tabIndex: -1 }, t("交接等待")),
      record.who && h("span", null, t("交给谁"), " · ", record.who),
      record.what && h("span", null, t("在等什么"), " · ", record.what),
      record.followUpDate && h("span", null, t("何时跟进"), " · ", record.followUpDate),
      current.inactive && h("small", null, t("任务已完成或归档，等待不再提醒。")),
      h("div", { className: "sk-inline-actions" },
        onReply && !current.inactive && h("button", { type: "button", className: "sk-text", disabled: blocked,
          onClick: onReply }, t("核对回复")), button));
  const dialog = review && h(HandoffWaitDialog, { board, task, review, disabled, trigger, onChanged,
    onClose: () => setReview(null), onSaved: (next, fresh) => {
      setReview(null);
      onSaved?.(next, fresh);
      pushToast(next ? t("已记录交接等待") : t("已结束等待"), "info");
    } });
  return { heading, section, dialog, record };
}

function HandoffWaitDialog({ board, task, review, disabled, trigger, onClose, onChanged, onSaved, suggestion, outcome, current }) {
  const { record, inactive } = review;
  const move = outcome?.kind === "moved";
  const [base] = React.useState(() => move ? { ...record,
    followUpDate: outcome.date >= relativeDueDate(0) ? outcome.date : "" } : record || { who: suggestion?.who || "", what: suggestion?.what || "",
    followUpDate: suggestion?.date >= relativeDueDate(0) ? suggestion.date : "" });
  const [draft, setDraft] = React.useState(base);
  const [mode, setMode] = React.useState(inactive || outcome && !move ? "end" : "edit");
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState("");
  const dialog = React.useRef(null), date = React.useRef(null), focus = React.useRef(null);
  const pending = React.useRef(null), armed = React.useRef(null);
  const titleId = React.useId(), targetId = React.useId();
  const dirty = !sameHandoffWaitFields(base, draft);
  const ending = mode === "end", discard = mode === "discard";
  const stale = !sameHandoffWaitReview(review, handoffWaitReview(board, task));
  const warning = failure || (stale ? t("任务或等待已变化，请返回原卡重新核对。") :
    current && !current() ? t("来源或日期已变化，请返回重新核对。") :
    disabled || boardWriteBlock(board) ? t("暂时无法核对看板，请刷新后再保存。") : "");
  const today = relativeDueDate(0);
  const payload = !discard && !busy && !warning && (!move || draft.followUpDate) &&
    handoffWaitPayload(review, board, task, ending ? null : draft, today);
  React.useLayoutEffect(() => {
    armed.current = payload;
    return () => { armed.current = null; };
  });
  React.useLayoutEffect(() => () => { pending.current = null; }, []);
  React.useLayoutEffect(() => { if (!busy) (move && !discard ? date : focus).current?.focus(); }, [mode, busy]);
  const back = () => {
    if (pending.current) return;
    if (discard || (ending && !inactive && !outcome)) setMode("edit");
    else if (dirty) setMode("discard");
    else onClose();
  };
  useDialogFocus(dialog, back, trigger);
  useBodyScrollLock(dialog);

  const submit = async event => {
    if (event.detail > 1 || !payload || pending.current || armed.current !== payload) return;
    if (current && !current()) return setFailure(t("来源或日期已变化，请返回重新核对。"));
    if (!ending && !date.current?.reportValidity()) return;
    if (!handoffWaitPayload(review, board, task, ending ? null : draft, relativeDueDate(0))) return;
    armed.current = null;
    pending.current = payload;
    setBusy(true);
    try {
      const { data } = await command("handoff.wait", payload);
      if (ending ? data !== null : !sameTaskChoice(review, data) || !data.revision ||
          data.revision === review.revision || !sameHandoffWaitFields(payload.wait, data)) throw new Error();
      const fresh = await onChanged();
      if (pending.current === payload) onSaved(data, fresh);
    } catch (cause) {
      if (pending.current !== payload) return;
      setFailure(cause.status === 409 ? t("任务或等待已变化，请返回原卡重新核对。") : t("未能确认操作结果，请刷新任务核对。"));
      await onChanged();
    } finally {
      if (pending.current === payload) { pending.current = null; setBusy(false); }
    }
  };

  const button = (label, handler, style, blocked, ref) => h("button", {
    type: "button", className: cx("sk-btn", style), disabled: busy || blocked, onClick: handler, ref,
  }, label);
  const field = (key, name) => h("label", { className: "sk-field" }, name, h("input", {
    ref: key === "who" ? focus : null, type: "text", className: "sk-input", disabled: busy,
    value: draft[key], maxLength: HANDOFF_WAIT_LIMITS[key], onChange: event => setDraft({ ...draft, [key]: event.target.value }),
  }));
  return h("div", { className: "sk-modal-mask", "data-window-drag-exclude": "",
    onMouseDown: event => { if (event.target === event.currentTarget && !discard) back(); } },
    h("section", { className: "sk-modal sk-handoff-dialog", role: "dialog", "aria-modal": "true",
      ref: dialog, "aria-labelledby": titleId, "aria-describedby": targetId },
      h("h3", { id: titleId }, ending ? t("结束等待") : move ? t("核对改期") : t("交接等待")),
      h("div", { className: "sk-modal-body" },
        h("div", { id: targetId, className: "sk-progress-target" },
          review.scope && h("small", null, review.scope), h("strong", null, review.title)),
        outcome && !discard && h(WaitQuotes, { outcome }),
        discard ? h("strong", { role: "alert" }, t("放弃未保存的等待信息？")) :
        ending ? h(React.Fragment, null, h("span", null, [record.who, record.what, record.followUpDate].filter(Boolean).join(" · ")),
          h("p", { className: "sub" }, t("仅清除这条等待，普通跟进和任务内容不变。"))) :
        h(React.Fragment, null,
          move ? h(React.Fragment, null,
            h("span", null, [record.who, record.what, record.followUpDate].filter(Boolean).join(" · ")),
            h("p", { className: "sub" }, t("只调整这条等待的跟进日。")),
            !base.followUpDate && h("small", null, outcome.date ?
              t("原定日期 {0} 已过，请另选跟进日。", [outcome.date]) : t("原话中的日期无法确定，请自行选择跟进日。"))) :
            h("p", { className: "sub" }, t("任选一项，保存在本机。不会发送消息或修改任务。选了日期才会在「今日」提醒。")),
          suggestion && h("div", { className: "sk-commitment-quote" },
            h("span", { dir: "auto" }, suggestion.quote),
            suggestion.spokenAt && h("small", null, t("原话时间") + " · " + boardTime(suggestion.spokenAt)),
            !base.followUpDate && suggestion.when && h("small", null, suggestion.date ?
              t("原定日期 {0} 已过，请另选跟进日。", [suggestion.date]) : t("原话中的日期无法确定，请自行选择跟进日。"))),
          !move && field("who", t("交给谁")), !move && field("what", t("在等什么")),
          h("label", { className: "sk-field" }, t("何时跟进"), h("input", {
            type: "date", className: "sk-input", ref: date, disabled: busy, value: draft.followUpDate,
            min: !move && record?.followUpDate && record.followUpDate < today ? record.followUpDate : today, max: "9999-12-31",
            onChange: event => setDraft({ ...draft, followUpDate: event.target.value }),
          })),
          task?.followUpDate && h("p", { className: "sub" }, t("普通跟进仍为 {0}。", [task.followUpDate])),
          record && !move && button(t("结束等待"), () => setMode("end"), "ghost", dirty || !!warning)),
        !discard && !busy && warning && h("div", { role: "alert" }, warning, " ",
          h("button", { type: "button", className: "sk-text", onClick: onChanged }, t("刷新看板")))),
      h("div", { className: "sk-modal-foot" },
        discard ? h(React.Fragment, null, button(t("继续编辑"), back, "primary", false, focus),
          button(t("确认放弃草稿"), onClose, "danger")) :
        h(React.Fragment, null, button(t("取消"), back, "ghost", false, ending ? focus : null),
          button(busy ? t("保存中…") : ending ? t("确认结束等待") : move ? t("确认改期") : t("保存跟进"), submit, ending ? "danger" : "primary", !payload)))));
}
