// Only the time on the actual utterance anchors a relative day. Session
// activity, file dates, event delivery and the time of a paste are unrelated.
function commitmentDate(when, spokenAt) {
  const absolute = /^(\d{4})(?:-(\d{1,2})-(\d{1,2})|年(\d{1,2})月(\d{1,2})日)/.exec(when);
  if (absolute) return reviewDate([absolute[1], (absolute[2] || absolute[4]).padStart(2, "0"),
    (absolute[3] || absolute[5]).padStart(2, "0")].join("-"));
  if (!Number.isSafeInteger(spokenAt) || spokenAt <= 0 || !when) return "";
  const day = new Date(spokenAt);
  if (!reviewDate(localDateKey(day))) return "";
  const days = /^(?:今天|今晚|today|tonight)/i.test(when) ? 0 :
    /^(?:明天|明早|明晚|tomorrow)/i.test(when) ? 1 : /^(?:后天|day after tomorrow)/i.test(when) ? 2 : null;
  const weekday = /^([本这下])(?:周|星期)([一二三四五六日天])/.exec(when);
  if (days == null && !weekday) return "";
  const offset = days ?? ("一二三四五六日".indexOf(weekday[2].replace("天", "日")) -
    (day.getDay() + 6) % 7 + (weekday[1] === "下" ? 7 : 0));
  day.setDate(day.getDate() + offset);
  return reviewDate(localDateKey(day));
}

function datedCommitments(items, spokenAt) {
  const zone = spokenAt && Intl.DateTimeFormat().resolvedOptions().timeZone;
  return items.map(item => ({ ...item, zone, date: commitmentDate(item.when, spokenAt), spokenAt,
    who: /^(?:我|我们|I|we)$/i.test(item.who) ? t("回复者") : item.who }));
}

function replyCommitments(text, { spokenAt } = {}) {
  if (typeof text !== "string" || !text.trim() || text.length > 65536 || text.trim().endsWith("…")) return [];
  return datedCommitments(commitmentFacts(text), spokenAt);
}

function pastedCommitments(text) {
  const input = parsePasted(text);
  if (!input || input.excerpt) return [];
  if (!input.pairs) return replyCommitments(input.reply);
  const insight = historyInsight(input.pairs);
  return datedCommitments(insight?.commitments || []);
}

function availableCommitments(items, task) {
  if (!items.length || !task || task.archived || task.status === "done" || task.scopeProposal) return [];
  const allowed = handoffLineGuard(task);
  const notes = task.editText?.notes ?? task.notes ?? "";
  const remaining = notes ? commitmentFacts(notes, undefined, items, 0, true) : items;
  const recorded = new Set([
    ...notes.split(/\r?\n/),
    ...(task.subtasks || []).filter(item => item.done).map(item => item.text),
  ].map(stepKey));
  return remaining.filter(item => safeMemoryText(item.quote) && allowed(item.quote) &&
    !recorded.has(stepKey(item.quote)) && !recorded.has(stepKey(item.what)));
}

// Respect the comparison's source boundaries. A stale or contradictory
// round cannot become actionable through a second entry point.
function progressCommitments(rows, task, id) {
  const items = new Map();
  for (const source of new Set(rows.map(row => row.source))) {
    const item = source.item;
    if (source.earlier || !item?.commitments?.length || (id && item.id !== id)) continue;
    const facts = rows.filter(row => row.source === source);
    if (facts.some(row => row.conflict)) continue;
    for (const candidate of item.commitments) {
      if (!facts.some(row => row.state === "new" && row.text.includes(candidate.quote))) continue;
      const key = stepKey(candidate.what);
      const previous = items.get(key);
      if (previous && (previous.who !== candidate.who || previous.when !== candidate.when)) return [];
      if (!previous) items.set(key, { ...candidate, label: source.label });
    }
  }
  return availableCommitments([...items.values()], task);
}

function commitmentProject(board, task) {
  if (!task?.projectId) return "";
  return board?.projects?.find(item => item.id === task.projectId && !item.archived)?.updatedAt || null;
}

// Suggestions are ephemeral. Opening one snapshots both the original card
// and the absence of a wait, never borrowing a newer wait's revision.
function CommitmentList({ board, task, items, disabled, onPick, check }) {
  const [ignored, ignore] = React.useState([]);
  const focus = React.useRef(null);
  React.useLayoutEffect(() => { if (ignored.length) focus.current?.focus(); }, [ignored]);
  const review = handoffWaitReview(board, task);
  const project = commitmentProject(board, task);
  if (!items.length || !review || review.record || review.inactive || project === null || boardWriteBlock(board)) return null;
  const active = items.filter(item => !ignored.includes(item.quote));
  if (!active.length) return h("small", { tabIndex: -1, ref: focus, role: "status" }, t("本次已忽略"));
  return h("section", { className: "sk-handoff-wait sk-commitments", "aria-label": t("可能还有承诺未兑现") },
    h("strong", { ref: focus, tabIndex: -1 }, t("可能还有承诺未兑现")),
    active.map(item => h("div", { key: item.quote },
      item.label && h("small", null, item.label),
      h("span", { dir: "auto" }, item.quote),
      h("div", { className: "sk-inline-actions" },
        h("button", { type: "button", className: "sk-text", disabled, "aria-haspopup": "dialog", onClick: event => {
          if (disabled || !event.currentTarget.isConnected || (check && !check())) return;
          onPick({ review, item, project, check, today: relativeDueDate(0), trigger: { current: event.currentTarget } });
        } }, t("核对跟进")),
        h("button", { type: "button", className: "sk-text", disabled,
          onClick: () => ignore([...ignored, item.quote]) }, t("本次忽略"))))));
}

function CommitmentDialog({ board, choice, disabled, onRefresh, onClose, pushToast }) {
  const { review, item, project, check, trigger } = choice;
  const task = board?.tasks?.find(row => sameTaskChoice(review, row));
  const current = () => !disabled && choice.today === relativeDueDate(0) && !task?.scopeProposal && project === commitmentProject(board, task) &&
    (!check || check()) && (!item.spokenAt || (item.zone === Intl.DateTimeFormat().resolvedOptions().timeZone &&
      commitmentDate(item.when, item.spokenAt) === item.date));
  return h(HandoffWaitDialog, { board, task, review, trigger, suggestion: item, current, onChanged: onRefresh, onClose,
    onSaved: () => { onClose(); pushToast(t("已记录交接等待"), "info"); } });
}
