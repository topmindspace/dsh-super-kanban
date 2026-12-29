// Only use complete, reviewed acceptance fields. Never extract a fragment
// from unsafe text or fall back to notes, file reviews or conversations.
function acceptanceLessonDraft(project, task, tasks, boardId) {
  if (!boardId || !project?.id || !project.updatedAt || project.archived || task?.projectId !== project.id ||
      !task.id || !task.createdAt || !task.updatedAt || task.archived || !Array.isArray(tasks)) return null;
  const receipt = lessonReceipt(task);
  if (!receipt?.at) return null;
  const visible = tasks.filter(item => item.id === task.id);
  const current = visible[0];
  if (visible.length !== 1 || current.archived || current.projectId !== project.id || current.createdAt !== task.createdAt ||
      current.updatedAt !== task.updatedAt || lessonReceipt(current)?.at !== receipt.at) return null;

  const seen = new Set(), allowed = handoffLineGuard(current);
  const take = value => {
    if (!lessonFieldSafe(value, allowed)) return "";
    const key = lessonFingerprint(value);
    if (!key || seen.has(key)) return "";
    seen.add(key);
    return value.trim();
  };
  const criteria = take(current.acceptanceCriteria);
  let text = criteria && t("下次验收时核对「{0}」。", [criteria.replace(/[。.]+$/, "").trimEnd()]);
  if (text && !safeMemoryText(text)) text = criteria;
  let steps = 0;
  for (const item of current.subtasks || []) {
    if (item?.source !== "manual" || item.done !== true) continue;
    const step = take(item.text);
    if (!step) continue;
    const next = [text, !steps && t("交付前按以下步骤核对"), "• " + step].filter(Boolean).join("\n");
    if (!safeMemoryText(next)) continue;
    text = next;
    if (++steps === 3) break;
  }
  if (!text) return null;
  return { action: "fromAcceptance", kind: "lesson", boardId, projectId: project.id, revision: project.updatedAt,
    source: { taskId: current.id, createdAt: current.createdAt, updatedAt: current.updatedAt }, acceptedAt: receipt.at,
    criteria: !!criteria, steps, candidate: text, text, dirty: false };
}

function sameLessonCard(draft, current) {
  return !!current && current.boardId === draft.boardId && current.projectId === draft.projectId &&
    current.source.taskId === draft.source.taskId && current.source.createdAt === draft.source.createdAt;
}

function currentLessonDraft(draft, current) {
  return sameLessonCard(draft, current) && current.revision === draft.revision &&
    current.source.updatedAt === draft.source.updatedAt && current.acceptedAt === draft.acceptedAt &&
    current.candidate === draft.candidate;
}

// Pass only the edited text and concurrency guards. The local explanation
// and original suggestion are never part of the write or a handoff.
function acceptanceLessonPayload(project, draft, current, task) {
  if (!currentLessonDraft(draft, current) || project?.id !== draft.projectId || project.archived ||
      project.updatedAt !== draft.revision || task?.id !== current.source.taskId ||
      !lessonFieldSafe(draft.text, handoffLineGuard(task)) || !lessonFingerprint(draft.text) ||
      (draft.expiresOn && (!reviewDate(draft.expiresOn) || draft.expiresOn < localDateKey(Date.now()))) ||
      project.memories?.length >= 60 || project.memories?.some(row => lessonFingerprint(row.text) === lessonFingerprint(draft.text))) return null;
  return { id: project.id, boardId: draft.boardId, expectedUpdatedAt: draft.revision, patch: { memory: {
    action: "fromAcceptance", kind: "lesson", source: current.source, acceptedAt: current.acceptedAt,
    text: draft.text.trim(), expiresOn: draft.expiresOn || null,
  } } };
}

function LessonSource({ draft, current, task, stale, blocked, full, onReview }) {
  const allowed = task && handoffLineGuard(task);
  const fields = [draft.criteria && t("验收条件"), draft.steps && t("已勾选的手动步骤 {0} 项", [draft.steps])];
  const receipt = date => t("整项人工验收 · {0}", [
    new Date(date).toLocaleString(displayLocale(), { dateStyle: "medium", timeStyle: "short" }),
  ]);
  return h("div", { className: "sk-memory-check" },
    h("strong", null, t("经验"), " · ", !task ? t("来源任务已不可见") :
      lessonFieldSafe(task.title, allowed) ? task.title : t("来源任务")),
    h("small", null, receipt(draft.acceptedAt)),
    h("small", null, fields.filter(Boolean).join(" · ")),
    full && h("p", { role: "alert" }, t("项目记忆已满，请先整理已有记录。")),
    task && draft.text.trim() && (!lessonFieldSafe(draft.text, allowed) || !lessonFingerprint(draft.text)) &&
      h("p", { role: "alert" }, t("请用普通文字写下经验，移除敏感信息、路径、链接和指令。")),
    stale && sameLessonCard(draft, current) && h("div", null,
      h("strong", null, t("最新依据")), h("small", null, receipt(current.acceptedAt)),
      h("p", null, current.candidate),
      h("button", { type: "button", className: "sk-btn", disabled: blocked,
        onClick: () => onReview({ ...current, text: draft.text === draft.candidate ? current.text : draft.text,
          dirty: draft.dirty, expiresOn: draft.expiresOn }) }, t("按最新依据重新核对"))));
}

function useAcceptanceLesson({ project, task, tasks, boardId, disabled, initialFocus, onSaved, pushToast }) {
  const trigger = React.useRef(null);
  const [initial, setInitial] = React.useState(null);
  const current = acceptanceLessonDraft(project, task, tasks, boardId);
  React.useEffect(() => {
    if (!initialFocus || !trigger.current) return;
    const frame = requestAnimationFrame(() => {
      trigger.current?.focus({ preventScroll: true });
      trigger.current?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [initialFocus, task.id, task.createdAt]);
  return {
    button: current && h("button", { type: "button", ref: trigger, className: "sk-btn sk-lesson-open",
      "aria-haspopup": "dialog", disabled, onClick: () => setInitial(current) }, t("提炼验收经验")),
    dialog: initial && h(ProjectMemoryModal, {
      project: initial.projectId === project?.id && initial.boardId === boardId ? project : null,
      tasks: tasks || [], lesson: { initial, current, trigger }, disabled, onSaved, pushToast, onClose: () => setInitial(null),
    }),
  };
}
