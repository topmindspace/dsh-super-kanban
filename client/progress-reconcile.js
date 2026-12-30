// Compare only proposals already available to the current view. No lookup,
// remote analysis, or persistence. A receipt is per link, never per title.
function compareProgress(task, sources) {
  const notes = task.editText?.notes ?? task.notes ?? "";
  const goal = task.editText?.goal ?? task.goal?.text ?? (typeof task.goal === "string" ? task.goal : "");
  const claim = ({ insight, native }) => (insight.namedGoal || insight.explicitGoal || native) && insight.goal;
  const known = new Map(), seen = new Map(), checks = [], rows = [];
  const saved = (text, kind) => { if (text) known.set(stepKey(text), kind); };
  for (const line of notes.split(/\r?\n/)) saved(line, "notes");
  for (const text of task.editText?.nextSteps || task.nextSteps || []) saved(text, "next");
  for (const step of task.subtasks || []) saved(step.text, step.done ? "checked" : "checklist");
  for (const ref of task.reportedFiles || []) saved(ref, "file");
  const check = text => {
    if (!/(?:验证|测试|复测|回归|核验|tests?|checks?|verification|verified)/i.test(text) ||
        /^(?:下一步|目标|验收条件|next|goal|acceptance criteria)\s*[:：]/i.test(text)) return;
    const signal = replySignals(text);
    if (!signal.text) return;
    const result = signal.verification ?? (/\b(?:tests?|checks?|verification) (?:have |has |all )?(?:passed|succeeded|green)\b/i.test(signal.text)
      ? true : null);
    if (result == null) return;
    const subject = signal.text.toLowerCase().match(/\b(?:windows|macos|linux|ios|android|webkit|chromium|firefox|e2e|unit|integration)\b|安卓|真机|单元|集成/);
    return { result, subject: subject?.[0] || "", text };
  };
  for (const text of notes.split(/\r?\n/)) {
    const finding = check(text);
    if (finding) checks.push(finding);
  }
  const cardStamp = Math.max(0, ...(task.sessions || []).map(link => link.inboxStamp || 0),
    ...captureLinks(task).map(link => link.stamp || 0));
  let newest = cardStamp;
  const percentages = [];
  for (const source of sources) {
    const { insight, stamp } = source;
    const claimed = claim(source);
    const otherGoal = !goal && claimed && sources.find(other => claim(other) && stepKey(claim(other)) !== stepKey(claimed));
    const mismatch = insight.ambiguousHandoff || otherGoal || (claimed && goal && stepKey(claimed) !== stepKey(goal));
    const old = source.earlier || (stamp > 0 && stamp < newest);
    const push = (text, kind, issue = "", reference) => {
      const key = stepKey(text);
      if (!key) return;
      const knownAs = known.get(key);
      const other = seen.get(key);
      const conflict = mismatch ? "goal" : issue;
      const state = conflict ? "conflict" : knownAs ? "recorded" : other ? "repeat" : old ? "earlier" : "new";
      const row = { source, kind, state, text, knownAs, conflict,
        reference: otherGoal ? claim(otherGoal) : mismatch ? goal : reference,
        peer: otherGoal || (!mismatch && other?.source), olderThan: old && newest };
      if (!conflict && !other) seen.set(key, row);
      rows.push(row);
      return row;
    };
    if (mismatch) push(claimed || insight.title || t("目标变化"), "goal");
    const summary = insight.summary || "";
    const progress = Number.isInteger(insight.progress) ? insight.progress :
      Number(/^(?:(?:当前|整体|总体|任务|overall\s+)?(?:进度|progress)\s*[:：]?\s*)?(\d{1,3})\s*[%％][。.!！]?$/im.exec(summary)?.[1]);
    if (Number.isInteger(progress) && progress >= 0 && progress <= 100) {
      const prior = percentages.find(item => item.value > progress && (!old || item.source.stamp === stamp));
      const base = Number.isInteger(task.progress) && progress < task.progress ? task.progress : prior?.value;
      const row = push(progress + "%", "progress", base != null ? "decrease" : "", base);
      if (row && !row.conflict && !mismatch) {
        if (progress === task.progress) { row.state = "recorded"; row.knownAs = "progress"; }
        for (const prior of percentages) {
          if (prior.value < progress && !prior.source.earlier && (source.earlier || prior.source.stamp > stamp)) {
            Object.assign(prior.row, { conflict: "decrease", state: "conflict", reference: progress, peer: source });
          }
        }
        percentages.push({ value: progress, source, row });
      }
    }
    for (const text of summary.split(/\r?\n/)) {
      if (!text.trim() || Number.isInteger(progress) && /^(?:.*(?:进度|progress)\s*[:：]?\s*)?\d{1,3}\s*[%％][。.!！]?$/i.test(text)) continue;
      const row = push(text.trim(), "summary");
      if (!row || mismatch) continue;
      const finding = check(text);
      if (finding) {
        // Do not call two disjoint platforms contradictory. Never promote a
        // success claim to an acceptance, even if every source agrees.
        const contrary = checks.find(item => item.result !== finding.result &&
          (!item.subject || !finding.subject || item.subject === finding.subject));
        if (contrary) {
          Object.assign(row, { state: "conflict", conflict: "verification", reference: contrary.text, peer: contrary.row?.source });
          if (contrary.row && !contrary.row.knownAs) Object.assign(contrary.row,
            { state: "conflict", conflict: "verification", reference: text, peer: source });
        }
        checks.push({ ...finding, row });
      }
    }
    for (const text of insight.nextSteps || []) push(text, "step");
    for (const file of insight.artifacts || []) push(file.ref, "file");
    if (!mismatch && stamp > newest) newest = stamp;
  }
  return rows;
}

function nativeProgressSources(items, task) {
  const bound = items.filter(item => !item.hidden && sameTaskChoice(task, item.task) &&
    !item.shared && sameTaskChoice(task, item.extractedFor) && item.proposal && item.last &&
    item.extractedFor.projectId === task.projectId && item.extractedFor.workspaceId === task.workspaceId &&
    (item.status === "idle" || item.status === "completed") && Number.isSafeInteger(item.stamp) && item.stamp > 0 && !item.event &&
    (item.key ? captureLinks(task).some(link => link.key === item.key && link.stamp <= item.stamp) :
      item.version && task.sessions?.some(link => link.id === item.id && !(link.inboxStamp > item.stamp))));
  const sources = [], prior = [];
  for (const [index, item] of bound.entries()) {
    const name = item.title || t("未命名会话");
    const number = bound.filter(row => row.title === item.title).length > 1 ? t("同名会话 {0}", [index + 1]) : "";
    const label = [item.key ? "MiniMax" : "DSH", name, number, item.workspaceTitle].filter(Boolean).join(" · ");
    const source = { native: true, item, label, stamp: item.stamp, insight: item.proposal };
    sources.push(source);
    if (item.prior) prior.push({ ...source, label: label + " · " + t("此前进展"), stamp: item.prior.stamp, earlier: true,
      insight: { ...item.prior, artifacts: item.prior.refs.map(ref => ({ ref })) } });
  }
  return [...sources.sort((a, b) => b.stamp - a.stamp), ...prior];
}

// A turn number orders one transcript only. Never compare sequence numbers
// across tools. Keep earlier goals visible in the original history panel.
function transcriptProgressSources(insight, label, stamp) {
  const rounds = insight.timeline;
  if (!rounds) return [{ insight, label, stamp }];
  return rounds.slice(insight.start - 1).reverse().map((item, index) => ({
    label: [insight.speakers?.[item.round - 1] || label, t("第 {0} 轮", [item.round])].join(" · "),
    stamp: index ? 0 : stamp, earlier: !!index, round: item.round,
    insight: { ...item, namedGoal: !!item.goal, artifacts: item.files.map(ref => ({ ref })),
      ...(!item.ambiguousHandoff && insight.explicitGoal && { goal: insight.goal, explicitGoal: true }) },
  }));
}

function comparisonTitle(rows) {
  const count = key => rows.filter(item => item.state === key).length;
  return [t("进展对账"), t("新增 {0} 条", [count("new")]),
    count("recorded") && t("已记 {0} 条", [count("recorded")]),
    count("repeat") && t("重复 {0} 条", [count("repeat")]),
    count("earlier") && t("更早 {0} 条", [count("earlier")]),
    count("conflict") && t("冲突 {0} 条", [count("conflict")])].filter(Boolean).join(" · ");
}

function ProgressFacts({ rows, selection, toggle, disabled }) {
  const known = { next: t("已有下一步"), notes: t("原备注"), progress: t("进度"), checked: t("已完成子任务"),
    checklist: t("已在清单中"), file: t("已有引用") };
  const explain = row => {
    const other = row.peer?.label || t("原卡");
    switch (row.state) {
      case "recorded": return t("已记") + " · " + known[row.knownAs];
      case "repeat": return t("重复") + " · " + other;
      case "earlier": return t("更早") + " · " + (row.source.earlier ? t("此前进展") : t("已有更新的会话记录"));
      case "conflict": {
        if (row.conflict === "decrease") return t("进度回退") + " · " + other + " " + row.reference + "%";
        if (row.conflict === "goal") return t("目标冲突") + (row.reference ? " · " + other + " " + row.reference : "");
        return t("验证结论冲突") + " · " + other + " · " + row.reference;
      }
      default: return t("新增");
    }
  };
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.source)) groups.set(row.source, []);
    groups.get(row.source).push(row);
  }
  return [...groups].map(([source, items], i) => h("section", { key: i },
    h("strong", null, [source.label, source.stamp > 0 && boardTime(source.stamp)].filter(Boolean).join(" · ")),
    items.map((row, index) => {
      const choose = !!toggle && progressSelectable(row);
      return h(choose ? "label" : "div", { key: index, className: "sk-progress-fact", "data-state": row.state },
        choose && h("input", { type: "checkbox", disabled, checked: selection.includes(row),
          onChange: e => toggle(row, e.target.checked) }),
        h("span", null, h("small", null, explain(row)),
          row.kind === "step" ? t("下一步") + " · " : row.kind === "file" ? t("会话提到，未核实") + " · " : "", row.text));
    })));
}

function ProgressComparison({ rows, children }) {
  if (!rows?.length) return null;
  return h("details", { className: "sk-review-diff sk-progress-compare" },
    h("summary", null, comparisonTitle(rows)),
    h(ProgressFacts, { rows }), children);
}

function progressSelectable(row) {
  return !row.knownAs && (row.kind === "summary" || row.kind === "step") &&
    (row.state === "new" || row.state === "earlier" && row.kind === "summary") &&
    ![...INSIGHT_SECRET, ...INSIGHT_UNSAFE].some(rule => rule.test(row.text));
}

function newProgressRows(rows) {
  return rows.filter(row => row.state === "new" && row.kind === "summary" && progressSelectable(row) &&
    !/(?:\d\s*[%％]|^(?:进度|下一步|文件|交付物|progress|next steps?|files?|deliverables?)\s*[:：])/i.test(row.text) &&
    !row.source.insight.artifacts?.some(file => file.ref && row.text.includes(file.ref)) &&
    !row.source.insight.nextSteps?.some(step => stepKey(step) === stepKey(row.text)));
}

// Start only from the results of a deliberate linked-chat check. Exclude
// watches, previous lists, and chats outside the user's current filter.
function listedProgressGroups(items, check, uniqueOwner, projects, boardId) {
  const groups = new Map();
  for (const item of items) {
    const task = item.task;
    if (!item.catchup || item.hidden || item.event || !item.title || !item.stamp || item.order !== check.order ||
        !check.ids.has(item.id) || !task || item.shared || uniqueOwner(item) !== task ||
        isActiveSession(item.status) || item.status === "pending" || item.stamp <= sessionWatermark(task, item) ||
        (!item.key && !task.sessions?.some(link => link.id === item.id))) continue;
    if (!groups.has(task)) groups.set(task, []);
    groups.get(task).push(item);
  }
  return [...groups.values()].filter(rows => {
    if (rows.length < 2 || rows.length > 10) return false;
    const task = rows[0].task;
    return progressGroup(task, [], projects.find(row => row.id === task.projectId), boardId).valid;
  });
}

function progressGroup(task, sources, project, boardId) {
  const rows = compareProgress(task, sources);
  const target = { id: task.id, expectedCreatedAt: task.createdAt, expectedUpdatedAt: task.updatedAt,
    boardId, projectId: task.projectId || "", workspaceId: task.workspaceId || "", expectedProjectUpdatedAt: project?.updatedAt || "" };
  const scoped = !task.projectId || (project?.id === task.projectId && !project.archived);
  const valid = !!(scoped && boardId && task.createdAt && task.updatedAt && !task.archived && task.status !== "done" &&
    !task.scopeProposal && !task.lockedFields?.includes("notes") && (!task.projectId || project.updatedAt));
  const revision = JSON.stringify([target, valid, sources.map(({ item }) => [item.id, item.key, item.order, item.stamp, item.version])]);
  return { task, sources, rows, target, revision, valid };
}

function selectedProgress(group, selected) {
  const choices = group.rows.filter(row => selected.includes(row) && progressSelectable(row));
  const items = [...new Set(choices.map(row => row.source.item))];
  const sources = items.map(item => item.key ? { captureKey: item.key, captureStamp: item.stamp }
    : { sessionId: item.id, inboxStamp: item.stamp, inboxVersion: item.version });
  const paragraphs = [...group.sources].reverse().flatMap(source =>
    choices.filter(row => row.source === source && row.kind === "summary").map(row => row.text));
  const steps = choices.filter(row => row.kind === "step").map(row => row.text);
  if (steps.length) paragraphs.push([t("下一步"), ...steps].join("\n"));
  const addition = paragraphs.join("\n\n");
  const before = group.task.editText?.notes ?? group.task.notes ?? "";
  const notes = [before, addition].filter(Boolean).join("\n\n");
  const extra = notes.length - TEXT_LIMITS.notes;
  const warning = extra > 0 ? t("追加后超出备注上限 {0} 个字符，请精简进展。", [extra]) :
    sources.length > 10 ? t("一次最多核对 10 个会话。") : "";
  return { notes, warning, payload: { ...group.target, sources, addition } };
}

// The feed owns the frozen selection. A refresh, a different project or a
// later host event can invalidate it, never redirect it or add new content.
function ReconcileProgress({ feed, boardId, projects, target, disabled, onRefresh, handoffBoard, onCommitment }) {
  const { reconciliation: draft, setReconciliation: change } = feed;
  const tasks = new Map();
  for (const item of feed.items) {
    if (item.task && item.proposal && (!target || sameTaskChoice(item.task, target))) tasks.set(taskChoiceKey(item.task), item.task);
  }
  const groups = [];
  for (const task of tasks.values()) {
    const scope = draft?.batch && sameTaskChoice(task, draft.group.task) ? draft.batch : null;
    const sources = nativeProgressSources(scope ? feed.items.filter(row => scope.includes(row.id)) : feed.items, task);
    if (!sources.length || (!target && sources.length < 2)) continue;
    const project = projects.find(row => row.id === task.projectId);
    const group = progressGroup(task, sources, project, boardId);
    if (group.rows.length) groups.push(group);
  }
  const names = reviewNameMap(projects);
  const controls = React.useRef(null);
  const show = draft && (!target || sameTaskChoice(target, draft.group.task));
  const active = show && groups.find(group => sameTaskChoice(group.task, draft.group.task));
  const stale = show && (!active?.valid || active.revision !== draft.group.revision);
  const pending = React.useRef(false);
  const freeze = group => change({ group, selected: [], batch: draft?.batch });
  React.useLayoutEffect(() => {
    if (show) controls.current?.focus();
  }, [show, draft?.group]);
  if (!show) return groups.map(group => h("button", { type: "button", key: taskChoiceKey(group.task),
    className: "sk-btn sk-reconcile-open", disabled: !!disabled || !!draft || !group.valid,
    onClick: () => freeze(group) },
    h("b", null, t("核对会话进展") + " · " + [names.get(group.task.projectId), group.task.title].filter(Boolean).join(" · ")),
    h("small", null, comparisonTitle(group.rows))));
  const { group, selected, pending: busy, saved, failed } = draft;
  const invalidSource = !active || active.target.boardId !== group.target.boardId ||
    active.task.archived || active.task.status === "done" || projects.some(p => p.id === active.task.projectId && p.archived) ||
    group.sources.some(source => !active.sources.some(live => source.item.id === live.item.id));
  if (invalidSource) return h("div", { className: "sk-inbox-line" },
    h("span", { role: "alert" }, t("会话归属已变化，请重新提取。")),
    h("button", { type: "button", className: "sk-btn", disabled: !!busy, onClick: () => change(null) }, t("关闭对账")));
  const plan = selectedProgress(group, selected);
  const blocked = !!(busy || disabled || stale || failed || saved);
  const fresh = newProgressRows(group.rows);
  const allNew = fresh.every(row => selected.includes(row));
  const toggleFresh = () => change({ ...draft, selected: allNew ? selected.filter(row => !fresh.includes(row)) :
    [...new Set([...selected, ...fresh])] });
  const apply = async event => {
    if (pending.current || event.detail > 1 || blocked || !plan.payload.addition || plan.warning) return;
    if (!feed.canReconcile(group.sources)) return change(current => current?.group === group ?
      { ...current, failed: t("会话归属已变化，请重新提取。") } : current);
    pending.current = true;
    change({ ...draft, pending: true });
    let result;
    try {
      const { data } = await inboxRequest(signal => command("task.reconcileProgress", plan.payload, signal), null, 20000);
      if (!sameTaskChoice(group.task, data) || !data?.updatedAt || data.updatedAt === group.task.updatedAt ||
          (data.editText?.notes ?? data.notes) !== plan.notes) throw new Error();
      result = { saved: true };
    } catch (err) {
      if (feed.denied(err)) return;
      result = { failed: err.status === 409 ? t("会话或任务已变化，请返回列表重新核对。") :
        t("未能确认保存，请刷新看板后核对。") };
    } finally {
      await onRefresh().catch(() => null);
      pending.current = false;
    }
    change(current => current?.group === group ? { ...draft, ...result } : current);
  };
  return h("section", { className: "sk-progress-compare sk-progress-merge" },
    h("strong", { ref: controls, tabIndex: -1 },
      [names.get(group.task.projectId), group.task.title, group.task.workspaceTitle].filter(Boolean).join(" · ")),
    saved ? h("p", { role: "status" }, t("进展已追加到备注")) :
      h(React.Fragment, null, h("p", null, comparisonTitle(group.rows)),
        h("p", { className: "sub" }, t("只列出已提取的关联会话。勾选要追加到原卡备注的内容，冲突项留给你核对。")),
        !stale && onCommitment && h(WaitReconciliation, { board: handoffBoard, task: group.task,
          match: progressWaitEvidence(group.rows), disabled: blocked, onPick: onCommitment,
          check: () => feed.canUseWait(group.sources) }),
        !stale && onCommitment && h(CommitmentList, { board: handoffBoard, task: group.task,
          items: progressCommitments(group.rows, group.task), disabled: blocked, onPick: onCommitment,
          check: () => feed.canReconcile(group.sources) }),
        fresh.length > 1 && h("button", { type: "button", className: "sk-btn", disabled: blocked, onClick: toggleFresh },
          allNew ? t("取消选择新增进展") : t("选中新增进展（{0}）", [fresh.length])),
        h(ProgressFacts, { rows: group.rows, selection: selected, disabled: blocked,
          toggle: (row, add) => change({ ...draft, selected: add ? [...selected, row] : selected.filter(item => item !== row) }) }),
        plan.payload.addition && h("div", { className: "sk-progress-addition" }, h("strong", null, t("将追加到备注末尾")),
          h("p", { className: "sk-preserve-lines" }, plan.payload.addition)),
        !busy && (stale || failed || plan.warning) && h("p", { role: "alert" },
          failed || (stale ? t("会话或任务已变化，请返回列表重新核对。") : plan.warning))),
    h("div", { className: "sk-inbox-line" },
      h("button", { type: "button", className: "sk-btn", disabled: !!busy, onClick: () => change(null) },
        saved ? t("关闭对账") : t("取消对账")),
      !saved && active?.valid && stale && h("button", { type: "button", className: "sk-btn", disabled: !!busy || !!disabled,
        onClick: () => freeze(active) }, t("重新核对任务")),
      !saved && h("button", { type: "button", className: "sk-btn primary", disabled: blocked || !plan.payload.addition || !!plan.warning,
        onClick: apply }, busy ? t("保存中…") : t("确认追加所选进展"))));
}
