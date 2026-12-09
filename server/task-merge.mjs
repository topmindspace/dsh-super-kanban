import fs from "node:fs";
import { t } from "./i18n.mjs";
import { badRequest, clipText } from "./http.mjs";
import {
  TEXT_LIMITS,
  EVIDENCE_LIMIT,
  KEYFACT_LIMIT,
  SUBTASK_LIMIT,
  MANUAL_SUBTASK_LIMIT,
  ARTIFACT_LIMIT,
  ISSUE_LIMIT,
  NEXTSTEP_LIMIT,
  MILESTONE_LIMIT,
  TAG_LIMIT,
  positiveSeqOrNull,
  pushHistory,
  shortId,
} from "./store.mjs";
import { issueKey } from "./task-relations.mjs";
import { normalizeRefs, REF_LIMIT, FILE_LIMIT } from "./source-records.mjs";

export {
  EVIDENCE_LIMIT,
  KEYFACT_LIMIT,
  SUBTASK_LIMIT,
  MANUAL_SUBTASK_LIMIT,
  ARTIFACT_LIMIT,
  ISSUE_LIMIT,
  NEXTSTEP_LIMIT,
  MILESTONE_LIMIT,
  TAG_LIMIT,
};
export const MAX_SESSIONS_PER_TASK = 12;

const TITLE_TEXT_LIMIT = TEXT_LIMITS.title;
const GOAL_TEXT_LIMIT = TEXT_LIMITS.goal;
const KEYFACT_TEXT_LIMIT = TEXT_LIMITS.keyFactText;
const SUBTASK_TEXT_LIMIT = TEXT_LIMITS.subtaskText;
const ACCEPTANCE_TEXT_LIMIT = TEXT_LIMITS.acceptanceCriteria;
const NOTES_LIMIT = TEXT_LIMITS.notes;

export function dedupeByText(items, limit) {
  const seen = new Set();
  const result = [];
  for (const item of items || []) {
    if (!item || typeof item.text !== "string") continue;
    const key = item.text.trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(item);
    if (result.length >= limit) break;
  }
  return result;
}

export function mergeKeyFacts(primary = [], secondary = []) {
  const merged = dedupeByText([...(primary || []), ...(secondary || [])], KEYFACT_LIMIT);
  return merged.map((fact, index) => {
    // Never invent seq 0: unresolved citations stay null (UI hides them).
    const seq = positiveSeqOrNull(fact.seq);
    return {
      id: fact.id || shortId("k", `${fact.sessionId || ""}:${seq ?? "na"}:${fact.text}:${index}`),
      text: clipText(fact.text, KEYFACT_TEXT_LIMIT),
      kind: ["status", "progress", "issue", "decision", "artifact", "goal"].includes(fact.kind) ? fact.kind : "status",
      sessionId: fact.sessionId || null,
      seq,
    };
  });
}

export function mergeSubtasks(...sources) {
  const manual = [];
  const todos = [];
  const inferred = [];
  for (const sourceList of sources) {
    for (const subtask of sourceList || []) {
      const text = typeof subtask?.text === "string" ? subtask.text.trim() : "";
      if (!text) continue;
      const item = {
        id: subtask.id || shortId("s", `${subtask.source || "ai"}:${text}`),
        text: clipText(text, SUBTASK_TEXT_LIMIT),
        done: subtask.done === true,
        source: ["ai", "todo", "manual"].includes(subtask.source) ? subtask.source : "ai",
        seq: positiveSeqOrNull(subtask.seq),
      };
      if (item.source === "manual") manual.push(item);
      else if (item.source === "todo") todos.push(item);
      else inferred.push(item);
    }
  }
  // Owner changes take precedence, followed by the latest DSH todo snapshot.
  const userItems = dedupeByText(manual, MANUAL_SUBTASK_LIMIT);
  const userTexts = new Set(userItems.map((item) => item.text));
  return [...userItems, ...dedupeByText([...todos, ...inferred].filter((item) => !userTexts.has(item.text)), SUBTASK_LIMIT)];
}

export function mergeArtifacts(primary = [], secondary = []) {
  const seen = new Set();
  const merged = [];
  const candidates = [...(primary || []), ...(secondary || [])].sort((left, right) =>
    Number(right?.kind === "deliverable") - Number(left?.kind === "deliverable") || (right?.time || 0) - (left?.time || 0),
  );
  for (const item of candidates) {
    if (!item || typeof item !== "object") continue;
    const key = item.absPath || item.path || item.name;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push({ ...item, missing: Boolean(item.absPath && !fs.existsSync(item.absPath)) });
    if (merged.length >= ARTIFACT_LIMIT) break;
  }
  return merged;
}

/**
 * Merge LLM-picked evidence with rules-extracted evidence (dedupe by
 * session+kind+seq).
 */
export function mergeTaskEvidence(primary, secondary = [], limit = EVIDENCE_LIMIT) {
  const merged = [];
  const seen = new Set();
  for (const source of [primary || [], secondary || []]) {
    for (const item of source) {
      if (!item || typeof item !== "object") continue;
      // Unresolved citations (seq null) must dedupe by identity/content, not by
      // a shared "null" slot, otherwise distinct quoted evidence disappears.
      const key =
        item.seq === null || item.seq === undefined
          ? `${item.sessionId || ""}:${item.kind || ""}:t:${item.id || item.quote || item.text || ""}`
          : `${item.sessionId || ""}:${item.kind || ""}:s:${item.seq}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
  }
  merged.sort((left, right) => (left.time || 0) - (right.time || 0) || (left.seq || 0) - (right.seq || 0));
  if (merged.length <= limit) return merged;
  // Keep opening context plus the most recent evidence (aligned with store.truncateTask).
  const head = Math.min(2, Math.max(0, limit - 2));
  return [...merged.slice(0, head), ...merged.slice(-(limit - head))];
}

/** Keep sessions[].evidenceCount truthful after evidence merges/refreshes. */
export function refreshSessionEvidenceCounts(task) {
  if (!task || !Array.isArray(task.evidence) || !Array.isArray(task.sessions)) return;
  const counts = new Map();
  for (const item of task.evidence) {
    if (!item || !item.sessionId) continue;
    counts.set(item.sessionId, (counts.get(item.sessionId) || 0) + 1);
  }
  for (const session of task.sessions) session.evidenceCount = counts.get(session.id) || 0;
}

export function progressFromSubtasks(subtasks) {
  if (!Array.isArray(subtasks) || subtasks.length === 0) return null;
  const done = subtasks.filter((subtask) => subtask.done).length;
  return Math.round((done / subtasks.length) * 100);
}

export function trustedUnfinishedSubtasks(task) {
  if (!task || !Array.isArray(task.subtasks)) return [];
  const subtasksLocked = (task.lockedFields || []).includes("subtasks");
  return task.subtasks.filter((subtask) => !subtask.done && (subtask.source === "manual" || subtasksLocked));
}

export function keepInProgressForUnfinishedUserWork(task, engine) {
  if (!task || task.status !== "done") return false;
  if ((task.lockedFields || []).includes("status")) return false;
  const unfinished = trustedUnfinishedSubtasks(task);
  if (unfinished.length === 0) return false;
  const manual = unfinished.filter((subtask) => subtask.source === "manual").length;
  const reason = manual > 0 ? t("{0} 个手动子任务", [manual]) : t("{0} 个锁定的子任务", [unfinished.length]);
  const label = engine === "llm" ? "AI" : t("规则引擎");
  task.status = "in_progress";
  pushHistory(task, {
    kind: "status",
    from: "done",
    to: "in_progress",
    by: "ai",
    note: t("{0}建议完成，但仍有 {1}未完成；保持进行中，请手动确认后归档", [label, reason]),
  });
  return true;
}

export function closeSubtasksForDoneTask(task) {
  if (!task || task.status !== "done" || !Array.isArray(task.subtasks) || task.subtasks.length === 0) return false;
  if ((task.lockedFields || []).includes("subtasks")) return false;
  const closable = task.subtasks.filter((subtask) => !subtask.done && subtask.source !== "manual");
  if (closable.length === 0) return false;
  task.subtasks = task.subtasks.map((subtask) =>
    !subtask.done && subtask.source !== "manual" ? { ...subtask, done: true } : subtask,
  );
  return true;
}

export function goalObjectFor(analysis, context, status) {
  const sessionGoal = context?.sessionGoal;
  const text = clipText(sessionGoal?.text || analysis?.goalText || analysis?.goal || "", GOAL_TEXT_LIMIT);
  const doneStatus = status === "done" ? "done" : null;
  if (sessionGoal?.text) {
    return { text, status: sessionGoal.status === "done" || doneStatus === "done" ? "done" : "active", source: "session" };
  }
  return { text, status: doneStatus === "done" ? "done" : text ? "active" : "none", source: "task" };
}

/** goal.status must follow task.status (active/done; none when no goal text). */
export function syncGoalStatus(task) {
  if (!task || !task.goal || typeof task.goal !== "object") return false;
  const next = task.goal.text ? (task.status === "done" ? "done" : "active") : "none";
  if (task.goal.status === next) return false;
  task.goal = { ...task.goal, status: next };
  return true;
}

/** User unchecked/added unfinished work on a done card → move it back to in_progress. */
export function reopenIfSubtasksUnfinished(task) {
  if (!task || task.status !== "done" || !Array.isArray(task.subtasks) || task.subtasks.length === 0) return false;
  if (!task.subtasks.some((subtask) => !subtask.done)) return false;
  task.status = "in_progress";
  task.completionBasis = null;
  task.attention = null;
  syncGoalStatus(task);
  pushHistory(task, { kind: "status", from: "done", to: "in_progress", by: "user", note: t("子任务未完成，任务回到进行中") });
  return true;
}

/** v2 contract: progress follows subtask completion when subtasks exist. */
export function syncProgressFromSubtasks(task, { clearWhenEmpty = false } = {}) {
  if (!task || (task.lockedFields || []).includes("progress")) return false;
  const next = progressFromSubtasks(task.subtasks);
  if (next === null) {
    if (!clearWhenEmpty || task.status === "done" || task.progress === null) return false;
    task.progress = null;
    return true;
  }
  if (task.progress === next) return false;
  task.progress = next;
  return true;
}

export function sessionPlaceholderTitle(sessionId) {
  return t("会话 {0}", [String(sessionId || "").slice(-6)]);
}

export function clippedTitleVariants(title) {
  const raw = typeof title === "string" ? title.trim() : "";
  if (!raw) return [];
  return [...new Set([raw, clipText(raw, 40), clipText(raw, 48), clipText(raw, TITLE_TEXT_LIMIT)])];
}

export function titlesAlign(left, right) {
  if (!left || !right) return false;
  const rightSet = new Set(clippedTitleVariants(right));
  return clippedTitleVariants(left).some((item) => rightSet.has(item));
}

export function isSourceSessionForTask(task, sessionId) {
  if (!task || !sessionId) return false;
  if (task.primarySessionId) return task.primarySessionId === sessionId;
  return task.sessions?.[0]?.id === sessionId;
}

export function lastAppliedSessionTitle(task, sessionId) {
  const entry = (task.sessions || []).find((session) => session.id === sessionId);
  return typeof entry?.title === "string" ? entry.title.trim() : "";
}

export function isAutoTrackedTitle(task, sessionId) {
  const current = typeof task.title === "string" ? task.title.trim() : "";
  if (!current) return true;
  if (current === sessionPlaceholderTitle(sessionId)) return true;
  const last = lastAppliedSessionTitle(task, sessionId);
  return Boolean(last) && titlesAlign(current, last);
}

export function canFollowSessionTitle(task, sessionId) {
  if (!task || task.origin === "manual") return false;
  if ((task.lockedFields || []).includes("title")) return false;
  if (!isSourceSessionForTask(task, sessionId)) return false;
  return isAutoTrackedTitle(task, sessionId);
}

export function canAnalysisUpdateTitle(task, meta, options = {}) {
  if (!task) return false;
  if ((task.lockedFields || []).includes("title")) return false;
  if (!isSourceSessionForTask(task, meta?.id)) return false;
  if (options.explicit) return true;
  if (task.origin === "manual") return false;
  if (task.origin === "auto") return true;
  return isAutoTrackedTitle(task, meta.id);
}

export function syncTaskTitleFromSession(task, meta) {
  if (!task || !meta) return false;
  const next = clipText(meta.title || "", TITLE_TEXT_LIMIT);
  if (!next || task.title === next) return false;
  if (!canFollowSessionTitle(task, meta.id)) return false;
  task.title = next;
  return true;
}

export function mergeTaskInto(target, source, { state, touchTask }) {
  const beforeTarget = structuredClone(target);
  const sessions = new Map((target.sessions || []).map((session) => [session.id, session]));
  for (const session of source.sessions || []) {
    if (!sessions.has(session.id)) sessions.set(session.id, session);
  }
  if (sessions.size > MAX_SESSIONS_PER_TASK) throw badRequest(t("合并后关联会话过多"));
  const subtasks = mergeSubtasks(target.subtasks || [], source.subtasks || []);
  const manualTexts = new Set([...(target.subtasks || []), ...(source.subtasks || [])].filter((item) => item.source === "manual").map((item) => item.text));
  if (manualTexts.size > MANUAL_SUBTASK_LIMIT) throw badRequest(t("合并后手动子任务过多"));
  const acceptanceCriteria = [...new Set([target.acceptanceCriteria, source.acceptanceCriteria].filter(Boolean))].join("\n\n");
  if (acceptanceCriteria.length > ACCEPTANCE_TEXT_LIMIT) throw badRequest(t("合并后验收条件过长，请先精简验收条件"));
  if (target.projectId && source.projectId && target.projectId !== source.projectId) {
    throw badRequest(t("两张任务属于不同项目，请先调整项目归属"));
  }
  const notes = [...new Set([target.notes, source.notes].filter(Boolean))].join("\n\n");
  if (notes.length > NOTES_LIMIT) throw badRequest(t("合并后备注过长，请先精简备注"));
  target.projectId ||= source.projectId;
  const refs = normalizeRefs([...(target.externalRefs || []), ...(source.externalRefs || [])]);
  if (refs.length > REF_LIMIT) throw badRequest(t("此任务的本地会话已达上限"));
  if (refs.length) target.externalRefs = refs;
  const files = new Map([...(target.localFiles || []), ...(source.localFiles || [])].map((f) => [f.id, f]));
  if (files.size > FILE_LIMIT) throw badRequest(t("每项任务最多保存 12 份文件凭据"));
  if (files.size) target.localFiles = [...files.values()];
  if (refs.length || files.size) {
    const hasDshSource = (task) => task.hasDshSource === true || (!task.externalRefs?.length && !task.localFiles?.length);
    if (hasDshSource(source) || hasDshSource(beforeTarget)) target.hasDshSource = true;
  }
  target.notes = notes;
  target.dueDate = [target.dueDate, source.dueDate].filter(Boolean).sort()[0] || null;
  target.acceptanceCriteria = acceptanceCriteria;
  target.sessions = [...sessions.values()].map((entry) => ({ ...entry, linkedByUser: true }));
  target.primarySessionId ||= source.primarySessionId;
  target.sessionContext ||= source.sessionContext;
  target.goal = target.goal?.text ? target.goal : source.goal;
  target.evidence = mergeTaskEvidence(target.evidence, source.evidence);
  target.keyFacts = mergeKeyFacts(target.keyFacts, source.keyFacts);
  target.subtasks = subtasks;
  target.artifacts = mergeArtifacts(target.artifacts, source.artifacts);
  target.resolvedIssues = [...new Set([...(target.resolvedIssues || []), ...(source.resolvedIssues || [])])].slice(-50);
  const resolved = new Set(target.resolvedIssues);
  target.tags = [...new Set([...(target.tags || []), ...(source.tags || [])])].slice(0, TAG_LIMIT);
  target.lockedFields = [...new Set([...(target.lockedFields || []), ...(source.lockedFields || [])])];
  target.issues = dedupeByText([...(target.issues || []), ...(source.issues || [])].filter((issue) =>
    issue.source === "manual" || !resolved.has(issueKey(issue))), ISSUE_LIMIT);
  target.nextSteps = [...new Set([...(target.nextSteps || []), ...(source.nextSteps || [])])].slice(0, NEXTSTEP_LIMIT);
  target.milestones = dedupeByText([...(target.milestones || []), ...(source.milestones || [])], MILESTONE_LIMIT);
  target.lastActivityAt = Math.max(target.lastActivityAt || 0, source.lastActivityAt || 0);
  target.origin = target.origin === "auto" ? "auto+edited" : target.origin;
  reopenIfSubtasksUnfinished(target);
  syncProgressFromSubtasks(target);
  syncGoalStatus(target);
  refreshSessionEvidenceCounts(target);
  touchTask(target);
  pushHistory(target, { kind: "merge", by: "user", note: t("合并任务：{0}", [source.title]) });
  state.recovery.push({
    task: source,
    kind: "merge",
    at: new Date().toISOString(),
    beforeTarget,
    targetUpdatedAt: target.updatedAt,
  });
  state.tasks = state.tasks.filter((task) => task.id !== source.id);
  return target;
}
