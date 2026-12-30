import { randomUUID } from "node:crypto";
import { badRequest, clipText } from "./http.mjs";
import { t } from "./i18n.mjs";
import { currentAcceptanceReceipt } from "./acceptance.mjs";
import { deliveryActions } from "./delivery-versions.mjs";
import { handoffLineGuard } from "./portable-handoff.mjs";
import { createSessionInsights } from "./session-insights.mjs";

export const PROJECT_NAME_LIMIT = 60;
export const NOTES_LIMIT = 4000;
export const PROJECT_MEMORY_LIMIT = 60;
export const PROJECT_MEMORY_TEXT_LIMIT = 600;

const { INSIGHT_SECRET, INSIGHT_UNSAFE } = createSessionInsights(t);

export function safeMemoryText(text) {
  if (typeof text !== "string" || !text.trim() || text.length > 600) return false;
  const value = text.normalize("NFKC");
  return !INSIGHT_SECRET.some(rule => rule.test(value)) && !INSIGHT_UNSAFE.some(rule => rule.test(value)) &&
    !/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\\]|\b(?:https?|file):|[\w.+-]+@[\w.-]+\.\w+|(?:^|[\s:("'=])(?:\.{0,2}|~|[a-z]:)\/\S|[\w.-]+\/[\w.-]+\.[a-z]{1,12}\b|\x60{3}|~{3}/i.test(value);
}

export function lessonFieldSafe(value, allowed) {
  return safeMemoryText(value) && allowed(value.trim()) &&
    value.normalize("NFKC").split("\n").every(line => allowed(line.trim()));
}

// A lesson is drawn only from the scope the owner accepted. An individual
// version decision, a pending replacement or a retired source can't stand in.
export function lessonReceipt(task) {
  const receipt = currentAcceptanceReceipt(task);
  if (!receipt?.at || !task.projectId || task.archived || task.scopeProposal || task.review ||
      task.issues?.some(issue => issue.source === "manual") || task.subtasks?.some(step => !step.done)) return null;
  if (task.deliverySeries?.length) {
    const versions = deliveryActions(task, true);
    if (versions.length !== task.deliverySeries.length || versions.some(row => row.state !== "accepted")) return null;
  }
  const allowed = handoffLineGuard(task);
  const safe = text => lessonFieldSafe(text, allowed);
  const evidence = safe(task.acceptanceCriteria) ||
    task.subtasks?.some(step => step.source === "manual" && step.done && safe(step.text));
  return evidence ? receipt : null;
}

export function lessonFingerprint(text) {
  return text.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]+/gu, "");
}

function reviewedLesson(project, action, tasks) {
  const invalid = () => badRequest(t("请检查项目记忆的内容和分类。"));
  if (!record(action, ["action", "kind", "text", "expiresOn", "source", "acceptedAt"]) ||
      action.kind !== "lesson" || !validMemorySource(action.source) || !safeMemoryText(action.text)) throw invalid();
  const { taskId, createdAt, updatedAt } = action.source;
  const task = tasks.find(row => row.id === taskId);
  if (!task || task.projectId !== project.id || task.createdAt !== createdAt || task.updatedAt !== updatedAt ||
      !action.acceptedAt || lessonReceipt(task)?.at !== action.acceptedAt) throw memoryConflict();
  const key = lessonFingerprint(action.text);
  if (!key || !lessonFieldSafe(action.text, handoffLineGuard(task))) throw invalid();
  if (project.memories?.some(row => lessonFingerprint(row.text) === key))
    throw badRequest(t("已有相同记忆，请核对后再保存。"));
  if (action.expiresOn != null) {
    const now = new Date();
    const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    if (!dateOnly(action.expiresOn) || action.expiresOn < today) throw invalid();
  }
  // Drop the transient receipt. Keep the established strict memory format.
  return { action: "add", kind: "lesson", source: action.source, text: action.text, expiresOn: action.expiresOn ?? null };
}

// A memory is a reviewed local note, not a model transcript or a live task
// reference. Its source identifies one specific task incarnation and revision.
const memoryKinds = new Set(["decision", "constraint", "lesson", "context"]);
const record = (value, keys) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).every(key => keys.includes(key));
const stamp = value => typeof value === "string" && value.length === 24 && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const validMemoryText = text => typeof text === "string" && text.length > 0 &&
  text.length <= PROJECT_MEMORY_TEXT_LIMIT && text === text.trim() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text);
const validMemorySource = value => record(value, ["taskId", "createdAt", "updatedAt"]) &&
  typeof value.taskId === "string" && /^[a-zA-Z0-9_-]{1,200}$/.test(value.taskId) &&
  stamp(value.createdAt) && stamp(value.updatedAt);
const validMemory = item => record(item, ["id", "kind", "text", "source", "createdAt", "updatedAt", "expiresOn", "disabledAt"]) &&
  typeof item.id === "string" && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(item.id) &&
  memoryKinds.has(item.kind) && validMemoryText(item.text) && stamp(item.createdAt) &&
  (!Object.hasOwn(item, "expiresOn") || !!dateOnly(item.expiresOn)) &&
  (!Object.hasOwn(item, "disabledAt") || (stamp(item.disabledAt) && item.createdAt <= item.disabledAt && item.disabledAt <= item.updatedAt)) &&
  stamp(item.updatedAt) && item.createdAt <= item.updatedAt && (!Object.hasOwn(item, "source") || validMemorySource(item.source));

export function validProjectMemories(items) {
  return Array.isArray(items) && items.length <= PROJECT_MEMORY_LIMIT && items.every(validMemory) &&
    new Set(items.map(item => item.id)).size === items.length;
}

export function sameMemoryContent(a, b) {
  return a.kind === b.kind && a.text === b.text;
}

function normalizedMemories(items) {
  if (!Array.isArray(items)) return [];
  const unique = new Map();
  for (const item of items) {
    if (validMemory(item) && !unique.has(item.id)) unique.set(item.id, item);
    if (unique.size === PROJECT_MEMORY_LIMIT) break;
  }
  // Preserve explicit newest-first insertion order across clock changes.
  return [...unique.values()];
}

function memoryConflict() {
  return Object.assign(new Error(t("项目或来源任务已变化，请核对后再保存。")), { code: "revision-conflict" });
}

// Only project.update accepts a single reviewed operation. Never trust a
// caller-provided array, attribution, timestamp or replacement identifier.
export function changeProjectMemories(project, payload, tasks) {
  let action = payload.patch?.memory;
  const current = project.memories || [];
  const invalid = () => badRequest(t("请检查项目记忆的内容和分类。"));
  if (project.archived || typeof payload.expectedUpdatedAt !== "string" ||
      payload.expectedUpdatedAt !== project.updatedAt) throw memoryConflict();
  if (action?.action === "fromAcceptance") action = reviewedLesson(project, action, tasks);
  if (!record(payload.patch, ["memory"]) || !["add", "edit", "remove", "disable", "review", "detach"].includes(action?.action)) throw invalid();
  const adding = action.action === "add";
  const reviewing = action.action === "review", detaching = action.action === "detach";
  const prior = adding ? null : current.find(row => row.id === action.id);
  if (!adding && !prior) throw memoryConflict();
  // Keep imported dates from influencing other records. The project revision
  // guards writes even when this timestamp cannot advance.
  const at = new Date(Math.max(Date.now(), prior ? Date.parse(prior.updatedAt) : 0)).toISOString();
  if (action.action === "remove" || action.action === "disable") {
    if (!record(action, ["action", "id"])) throw invalid();
    if (action.action === "remove") return current.filter(row => row !== prior);
    if (prior.disabledAt) throw memoryConflict();
    return current.map(row => row === prior ? { ...row, updatedAt: at, disabledAt: at } : row);
  }
  const fields = ["action", "kind", "text", "expiresOn", adding ? "source" : "id"];
  if (reviewing && prior.source) fields.push("source");
  if (!record(action, fields) || (Object.hasOwn(action, "expiresOn") && action.expiresOn !== null && !dateOnly(action.expiresOn)) ||
      !memoryKinds.has(action.kind) || !validMemoryText(action.text)) throw invalid();
  if (adding && current.length >= PROJECT_MEMORY_LIMIT) throw badRequest(t("项目记忆已满，请先整理已有记录。"));
  // Older sync packages could introduce duplicates. Still permit updating
  // their expiry or attribution without creating another duplicate.
  if ((!prior || !sameMemoryContent(prior, action)) &&
      current.some(row => row !== prior && sameMemoryContent(row, action))) {
    throw badRequest(t("该分类中已有相同记忆。"));
  }
  // Rechecking may advance a revision, never silently switch to another task
  // or to a replacement that reuses the old ID. Detaching is a separate choice.
  let source = prior?.source;
  if (detaching) {
    if (!source) throw invalid();
    // Archived and reassigned originals can still return. Never turn a
    // temporarily unavailable source into a free-standing citation.
    if (tasks.some(task => task.id === source.taskId && task.createdAt === source.createdAt)) throw memoryConflict();
    source = null;
  } else if ((adding && Object.hasOwn(action, "source")) || (reviewing && prior.source)) {
    source = action.source;
    if (!validMemorySource(source)) throw invalid();
    if (prior && (source.taskId !== prior.source.taskId || source.createdAt !== prior.source.createdAt)) throw memoryConflict();
    if (!tasks.some(task => !task.archived && task.projectId === project.id && task.id === source.taskId &&
        task.createdAt === source.createdAt && task.updatedAt === source.updatedAt)) throw memoryConflict();
  }
  const expiresOn = Object.hasOwn(action, "expiresOn") ? action.expiresOn : prior?.expiresOn;
  return [{ id: prior?.id || randomUUID(), kind: action.kind, text: action.text, createdAt: prior?.createdAt || at,
    updatedAt: at, ...(source && { source }), ...(expiresOn && { expiresOn }),
    ...(prior?.disabledAt && !reviewing && !detaching && { disabledAt: prior.disabledAt }) },
    ...current.filter(row => row !== prior)];
}

export function dateOnly(value) {
  if (typeof value !== "string" || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? value : null;
}

export function notesText(value) {
  return typeof value === "string" ? clipText(value.trim(), NOTES_LIMIT) : "";
}

export function normalizeProjects(value) {
  if (!Array.isArray(value)) return [];
  const projects = new Map();
  const activeWorkspaces = new Set();
  for (const project of value) {
    const name = typeof project?.name === "string" ? clipText(project.name.trim(), PROJECT_NAME_LIMIT) : "";
    if (!name || typeof project.id !== "string" || !/^p_[a-f0-9-]{36}$/.test(project.id) || projects.has(project.id)) continue;
    const workspaceId = typeof project.workspaceId === "string" && project.workspaceId ? project.workspaceId : null;
    const archived = project.archived === true;
    const duplicateBinding = !archived && activeWorkspaces.has(workspaceId);
    projects.set(project.id, {
      id: project.id,
      name,
      ...(typeof project.createIntent === "string" && /^[0-9a-f]{64}$/.test(project.createIntent) ? { createIntent: project.createIntent } : {}),
      notes: notesText(project.notes),
      ...(Array.isArray(project.memories) && { memories: normalizedMemories(project.memories) }),
      dueDate: dateOnly(project.dueDate),
      workspaceId: duplicateBinding ? null : workspaceId,
      archived,
      updatedAt: typeof project.updatedAt === "string" ? project.updatedAt : "",
    });
    if (!archived && workspaceId) activeWorkspaces.add(workspaceId);
  }
  return [...projects.values()];
}

export function normalizeTaskPlanning(task, projectIds) {
  task.projectId = typeof task.projectId === "string" && (!projectIds || projectIds.has(task.projectId)) ? task.projectId : null;
  task.notes = notesText(task.notes);
  task.dueDate = dateOnly(task.dueDate);
  if (Object.hasOwn(task, "followUpDate")) task.followUpDate = dateOnly(task.followUpDate);
}
