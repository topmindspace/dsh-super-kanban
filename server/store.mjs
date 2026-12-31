import { t } from "./i18n.mjs";
/**
 * Super Kanban — persistence (v2).
 *
 * Two JSON documents under $DSH_HOME/storages/super-kanban/:
 *   state.json          board state: tasks, settings, usage, ignored sessions, scan
 *   sessions-cache.json per-session parse signatures + compact metadata
 *
 * Writes are atomic (tmp file + rename). Corrupt files are moved to backups/
 * and replaced with defaults instead of crashing the plugin.
 *
 * v2 adds: state.version=2, usage counters, AI budget settings, task-v2 fields
 * (keyFacts/subtasks/artifacts/goal/sessionContext) and tighter storage caps.
 * Loading a v1 state migrates it; a failed migration backs up and rebuilds.
 */
import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import crypto from "node:crypto";
import { deliveryVersionMap, validDeliverySeries } from "./delivery-versions.mjs";
import { currentAcceptanceReceipt, encodeStandaloneScopes, mapStoredTasks, proposalKey, reconcileAcceptance, unpackStandaloneScope } from "./acceptance.mjs";
import { readSidecar } from "./private-sidecar.mjs";
import { lostPairedDeadline } from "./sync-baseline.mjs";
import { budgetStorageError, createAiBudgetLedger } from "./ai-budget-ledger.mjs";
import { nativeOwnershipConflict } from "./native-session-ownership.mjs";
import { normalizeRelations, validateRelationGraph } from "./task-relations.mjs";
import { clipText, conflict, validSessionId } from "./http.mjs";
import { dateOnly, validProjectMemories, normalizeProjects, normalizeTaskPlanning, NOTES_LIMIT, PROJECT_NAME_LIMIT } from "./projects.mjs";

import { importStart, importTarget, normalizeRefs, normalizeConnections, normalizeSourceScanIssues, normalizeExternalExclusions, validExternalExclusion, sourceKey, REF_LIMIT, SOURCE_IGNORE_LIMIT, validSourceId, localFileRecord, FILE_LIMIT } from "./source-records.mjs";

import { normalizeSessionExclusions } from "./session-exclusions.mjs";
import { pruneSessionFollows } from "./session-follow.mjs";

export const STORE_VERSION = 2;
// Only local quarantined writes use this envelope. An older v2 host sees a
// newer board and refuses edits, transfers and scheduled snapshots. Never
// project this envelope into a portable backup or a healthy installation.
const recoveryFormat = "super-kanban/local-recovery-v2";
const recoveryEnvelope = raw => raw.version === 3 && raw.recoveryFormat === recoveryFormat &&
  ["partial", "sources", "corrupt", "migration"].includes(raw.recoveryRequired);
export const WORKSPACE_EXCLUSION_LIMIT = 100;
export const IDEA_LIMIT = 200;
export const IDEA_TEXT_LIMIT = 1000;
// A successful maximum-size delete fits alongside 50 older single-card entries.
export const TASK_BATCH_LIMIT = 200;
export const RECOVERY_LIMIT = TASK_BATCH_LIMIT + 50;

/** v2 storage caps (contract §E). */
export const EVIDENCE_LIMIT = 8;
export const KEYFACT_LIMIT = 6;
export const SUBTASK_LIMIT = 12;
export const MANUAL_SUBTASK_LIMIT = 100;
export const MAX_SESSIONS_PER_TASK = 12;
// An explicit checkbox change controls this item's completion, not its source or siblings.
export const isUserSubtask = item => item?.source === "manual" || item?.doneByUser === true;
export const ARTIFACT_LIMIT = 24;
export const HISTORY_LIMIT = 20;
export const EVIDENCE_QUOTE_LIMIT = 160;
export const KEYFACT_TEXT_LIMIT = 60;

/**
 * Persisted text limits — the single source of truth for host-side truncation.
 *
 * `task.create`, `task.update` and `truncateTask` (used on load and save) all
 * read these constants, so a value can never be clipped differently depending
 * on which code path wrote it. The board UI must use the same maxima:
 *   title ≤80, goal ≤280, acceptance criteria ≤600, tags ≤4×12, subtasks ≤12×60,
 *   issues ≤5×160, nextSteps ≤5×160, milestones ≤20×120,
 *   keyFacts ≤6×60, evidence ≤8 (text ≤200, quote ≤160), artifact name ≤80.
 */
export const TITLE_TEXT_LIMIT = 80;
export const GOAL_TEXT_LIMIT = 280;
export const ACCEPTANCE_TEXT_LIMIT = 600;
export const TAG_LIMIT = 4;
export const TAG_TEXT_LIMIT = 12;
export const SUBTASK_TEXT_LIMIT = 60;
export const ISSUE_LIMIT = 5;
export const ISSUE_TEXT_LIMIT = 160;
export const NEXTSTEP_LIMIT = 5;
export const NEXTSTEP_TEXT_LIMIT = 160;
export const MILESTONE_LIMIT = 20;
export const MILESTONE_TEXT_LIMIT = 120;
export const ARTIFACT_NAME_LIMIT = 80;
export const EVIDENCE_TEXT_LIMIT = 200;

/** Frozen snapshot of the persisted maxima (exported for docs/client parity). */
export const TEXT_LIMITS = Object.freeze({
  title: TITLE_TEXT_LIMIT,
  goal: GOAL_TEXT_LIMIT,
  acceptanceCriteria: ACCEPTANCE_TEXT_LIMIT,
  notes: NOTES_LIMIT,
  projectName: PROJECT_NAME_LIMIT,
  tags: TAG_LIMIT,
  tagText: TAG_TEXT_LIMIT,
  subtasks: SUBTASK_LIMIT,
  subtaskText: SUBTASK_TEXT_LIMIT,
  issues: ISSUE_LIMIT,
  issueText: ISSUE_TEXT_LIMIT,
  nextSteps: NEXTSTEP_LIMIT,
  nextStepText: NEXTSTEP_TEXT_LIMIT,
  milestones: MILESTONE_LIMIT,
  milestoneText: MILESTONE_TEXT_LIMIT,
  keyFacts: KEYFACT_LIMIT,
  keyFactText: KEYFACT_TEXT_LIMIT,
  evidence: EVIDENCE_LIMIT,
  evidenceText: EVIDENCE_TEXT_LIMIT,
  evidenceQuote: EVIDENCE_QUOTE_LIMIT,
  artifactName: ARTIFACT_NAME_LIMIT,
});

const BACKUP_KEEP = 10;
const SYNC_POINT_HOUR = 3_600_000;

/** Turn-end kinds a queued review notice may carry (mirrors the session parser). */
export const REVIEW_KINDS = new Set(["completed", "error", "interrupted", "aborted"]);
/** Sessions remembered for the "a new turn ended since the last scan" ledger. */
export const REVIEW_SEEN_LIMIT = 500;

/**
 * v3 AI model selection. Provider ids come from the DSH model catalog and model
 * ids may contain real-world characters (`alibaba/qwen-3-14b`,
 * `amazon.nova-2-lite-v1:0`), so the charsets are permissive; the empty string
 * means "follow the DSH default model".
 */
const AI_PROVIDER_RE = /^[A-Za-z0-9._:-]{0,100}$/;
const AI_MODEL_RE = /^[A-Za-z0-9._:/@-]{0,200}$/;

/** v3: fixed per-scan AI budget bounds (`maxAiCallsPerScan`; auto is daily-bounded). */
export const AI_CALLS_PER_SCAN_MIN = 5;
export const AI_CALLS_PER_SCAN_MAX = 150;

/**
 * A model route is either fully explicit (provider + model) or "follow the DSH
 * default" (both empty). Half-set input is normalized to "follow default" so
 * the board never carries a mixed state that cannot be resolved.
 *
 * @param {object} settings mutated in place.
 * @returns {object} the same settings object.
 */
export function normalizeAiRoutePair(settings) {
  if (!settings || typeof settings !== "object") return settings;
  const provider = typeof settings.aiProvider === "string" ? settings.aiProvider.trim() : "";
  const model = typeof settings.aiModel === "string" ? settings.aiModel.trim() : "";
  if (Boolean(provider) !== Boolean(model)) {
    settings.aiProvider = "";
    settings.aiModel = "";
  } else {
    settings.aiProvider = provider;
    settings.aiModel = model;
  }
  return settings;
}

export const DEFAULT_SETTINGS = {
  autoScan: true,
  scanIntervalSeconds: 120,
  aiEnabled: false,
  /**
   * @deprecated v0.5 — the model is resolved from the DSH native LLM service
   * (`settings.aiProvider/aiModel` or the DSH default). Kept only so old states
   * and third-party clients keep loading; it is normalized but never used for
   * analysis.
   */
  model: "deepseek-flash",
  initialDays: 7,
  maxTasksPerSession: 3,
  excludeWorkspaces: [],
  lastScanAt: null,
  // v2 AI budget
  maxAiCallsPerScan: 40,
  dailyAiCallLimit: 150,
  // v3 model selection: "" = follow the DSH default model; set together.
  aiProvider: "",
  aiModel: "",
  /** "auto" = min(due sessions, daily remaining); "fixed" = maxAiCallsPerScan. */
  aiBudgetMode: "auto",
};

/**
 * The user's local calendar day as `YYYY-MM-DD`.
 * The AI daily budget and the "今日" counters must follow the user's day, not
 * the UTC day (they disagree near midnight for every non-UTC timezone).
 */
export function todayKey(now = Date.now()) {
  const date = new Date(now);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function emptyUsage() {
  return {
    date: todayKey(),
    calls: 0,
    budgetUsed: 0,
    attempts: 0,
    tokens: 0,
    lastScan: { calls: 0, tokens: 0, durationMs: 0, digestBytesAvg: 0 },
  };
}

/** Roll the daily counters over at the user's local midnight. */
export function rolloverUsage(usage, now = Date.now()) {
  return usageForDate(usage, todayKey(now));
}

function usageForDate(usage, date) {
  const base = usage?.date === date ? usage : {};
  const calls = Math.max(0, Number(base.calls) || 0);
  // An older board (including a placeholder zero) has no independently
  // established dispatch counter. Seed that floor from successes once. After
  // migration, a success settled today may have reserved its unit yesterday.
  const dispatchCounter = base.budgetBasis === "dispatch" &&
    Number.isSafeInteger(base.budgetUsed) && base.budgetUsed >= 0;
  return {
    date,
    budgetBasis: "dispatch",
    calls,
    budgetUsed: dispatchCounter ? base.budgetUsed : Math.max(calls, Number(base.budgetUsed) || 0),
    attempts: Math.max(calls, Number(base.attempts) || 0),
    tokens: Math.max(0, Number(base.tokens) || 0),
    lastScan: {
      calls: Math.max(0, Number(base.lastScan?.calls) || 0),
      tokens: Math.max(0, Number(base.lastScan?.tokens) || 0),
      durationMs: Math.max(0, Number(base.lastScan?.durationMs) || 0),
      digestBytesAvg: Math.max(0, Number(base.lastScan?.digestBytesAvg) || 0),
    },
  };
}

export function emptyScanState() {
  return {
    state: "idle",
    phase: null,
    mode: null,
    first: false,
    manual: false,
    trigger: null,
    retryOf: null,
    resultKind: null,
    workspaceId: null,
    workspaceTitle: null,
    startedAt: null,
    finishedAt: null,
    processed: 0,
    total: 0,
    historicalSkipped: 0,
    conversationSkipped: 0,
    sessionReadFailures: 0,
    applyFailures: 0,
    applyTotal: 0,
    applyProcessed: 0,
    cancelling: false,
    cancelled: false,
    discoveryIncomplete: false,
    externalSourceIssues: [],
    newTasks: 0,
    updatedTasks: 0,
    aiCalls: 0,
    tokens: 0,
    // v3 additive observability fields (old clients ignore them).
    aiDue: 0,
    aiBudget: 0,
    aiBudgetUsed: 0,
    aiDailyUsed: 0,
    aiDailyLimit: 0,
    aiAttempts: 0,
    aiPending: 0,
    aiFailures: 0,
    aiFallbackReason: null,
    aiDeferredReason: null, // null | "budget" | "time" | "daily" | "settings"
    message: t("等待首次扫描"),
    error: null,
  };
}

function normalizeScanState(raw) {
  const workspaceId = typeof raw.workspaceId === "string" && raw.workspaceId.length <= 220 ? raw.workspaceId : null;
  return { ...emptyScanState(), ...raw, manual: raw.manual === true, workspaceId,
    trigger: raw.trigger === (raw.manual === true ? "manual" : "automatic") ? raw.trigger : null,
    aiFailures: Number.isSafeInteger(raw.aiFailures) && raw.aiFailures >= 0 ? raw.aiFailures : 0,
    aiFallbackReason: ["llm-unavailable", "no-default-model", "provider-unavailable", "credential", "sign-in", "quota"]
      .includes(raw.aiFallbackReason) ? raw.aiFallbackReason : null,
    externalSourceIssues: normalizeSourceScanIssues(raw.externalSourceIssues),
    workspaceTitle: workspaceId && typeof raw.workspaceTitle === "string" ? raw.workspaceTitle.slice(0, 220) : null };
}

export function createEmptyState() {
  return {
    version: STORE_VERSION,
    savedAt: new Date().toISOString(),
    tasks: [],
    ideas: [],
    projects: [],
    localSources: [],
    externalImportExclusions: [], // deleted/unlinked external sessions remain available for explicit manual linking
    settings: { ...DEFAULT_SETTINGS },
    usage: emptyUsage(),
    ignoredSessions: [],
    suppressedSessions: [], // sessions whose auto task was deleted by the user
    reviewSeen: {}, // sessionId → last turn-end seq already surfaced as a review card
    // sessionId → dismissal time (ms): a provisional (seq 0) review was dismissed.
    // The settle scan records the real seq without re-queuing that turn; a later
    // turn that ended after the dismissal still pins.
    reviewDeferred: {},
    deletedLog: [], // last N deleted task tombstones (traceability)
    recovery: [],
    workspaces: [],
    activity: [],
    scan: emptyScanState(),
    scanHistory: [],
  };
}

export function createEmptyCache() {
  return { version: STORE_VERSION, updatedAt: null, sessions: Object.create(null) };
}

/** Stable auto-task id: seeded by the primary session so rescans keep the id. */
export function stableTaskId(seed, index = 0) {
  const digest = crypto.createHash("sha1").update(`${seed}#${index}`).digest("hex");
  return `t_${digest.slice(0, 8)}`;
}

let manualCounter = 0;
export function newManualTaskId(title) {
  manualCounter = (manualCounter + 1) % 1000000;
  const digest = crypto.createHash("sha1").update(`manual:${Date.now()}:${manualCounter}:${crypto.randomUUID()}:${title}`).digest("hex");
  return `t_${digest.slice(0, 16)}`;
}

export function shortId(prefix, seed) {
  const digest = crypto.createHash("sha1").update(String(seed)).digest("hex");
  return `${prefix}_${digest.slice(0, 8)}`;
}

export function pushHistory(task, entry, limit = HISTORY_LIMIT) {
  if (!task || !entry) return;
  task.history = Array.isArray(task.history) ? task.history : [];
  task.history.push({ at: new Date().toISOString(), by: "ai", ...entry });
  if (task.history.length > limit) {
    // A percentage may outlive the edits around it. Keep its original
    // provenance within the same cap, only while it is the latest value.
    const latest = task.history.findLastIndex(event => event?.kind === "progress");
    const event = task.history[latest];
    const keep = limit > 1 && latest < task.history.length - limit && event?.by === "user" &&
      Number.isFinite(task.progress) && event.to === task.progress;
    task.history = keep ? [event, ...task.history.slice(1 - limit)] : task.history.slice(-limit);
  }
}

export function markUserEdited(task) {
  if (task?.origin === "auto") task.origin = "auto+edited";
}

// Keep ownership and activity identical for local edits and confirmed portable
// changes. A sync must never manufacture an acceptance or clear a host review.
export function recordManualChange(task, entry, duplicate = false) {
  markUserEdited(task);
  if (entry.kind === "status") task.lockedFields = [...new Set([...(task.lockedFields || []), "status"])];
  if (!duplicate) pushHistory(task, { ...entry, by: "user" });
}

/** Positive integer sequence number, or null when absent/invalid (never 0). */
export function positiveSeqOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : null;
}

/**
 * A queued "this turn ended, approve it" notice pinned to the floating entry.
 * Only the last turn matters, so a task carries at most one. Invalid records are
 * dropped instead of being partly persisted.
 */
export function normalizeTaskReview(value) {
  if (!isRecord(value)) return null;
  const sessionId = typeof value.sessionId === "string" ? value.sessionId.trim().slice(0, 200) : "";
  const at = Number(value.at);
  if (!sessionId || !Number.isFinite(at) || at <= 0) return null;
  return {
    at: Math.floor(at),
    sessionId,
    seq: positiveSeqOrNull(value.seq) || 0,
    kind: REVIEW_KINDS.has(value.kind) ? value.kind : "completed",
  };
}

/** Bounded ledger of the last turn-end seq already considered per session. */
export function normalizeReviewSeen(value) {
  const result = Object.create(null);
  if (!isRecord(value)) return result;
  // Keep the newest entries: the service deletes the oldest ones first.
  const entries = Object.entries(value);
  for (const [id, seq] of entries.slice(Math.max(0, entries.length - REVIEW_SEEN_LIMIT))) {
    if (typeof id !== "string" || !id || id.length > 200) continue;
    const number = Number(seq);
    if (Number.isFinite(number) && number > 0) result[id] = Math.floor(number);
  }
  return result;
}

/** Bounded map of sessions whose provisional review was dismissed, to a timestamp. */
export function normalizeReviewDeferred(value) {
  const result = Object.create(null);
  if (!isRecord(value)) return result;
  const entries = Object.entries(value);
  for (const [id, flag] of entries.slice(Math.max(0, entries.length - REVIEW_SEEN_LIMIT))) {
    if (typeof id !== "string" || !id || id.length > 200) continue;
    const number = Number(flag);
    if (Number.isFinite(number) && number > 0) result[id] = Math.floor(number);
  }
  return result;
}

/** Sanitize one issue entry (objects from the analyzer, strings via the API). */
export function normalizeIssueRecord(item) {
  if (typeof item === "string") {
    const text = clipText(item, ISSUE_TEXT_LIMIT);
    return text ? { text, severity: "medium", sessionId: null, seq: null } : null;
  }
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const text = clipText(typeof item.text === "string" ? item.text : "", ISSUE_TEXT_LIMIT);
  if (!text) return null;
  const record = {
    text,
    severity: ["high", "medium", "low"].includes(item.severity) ? item.severity : "medium",
    sessionId: typeof item.sessionId === "string" ? item.sessionId : null,
    seq: positiveSeqOrNull(item.seq),
  };
  if (typeof item.id === "string" && item.id) record.id = item.id;
  if (item.source === "manual") record.source = "manual";
  return record;
}

/** Sanitize one milestone entry (v1 field still surfaced by the client). */
export function normalizeMilestoneRecord(item) {
  if (typeof item === "string") {
    const text = clipText(item, MILESTONE_TEXT_LIMIT);
    return text ? { text, done: false, sessionId: null, seq: null } : null;
  }
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const text = clipText(typeof item.text === "string" ? item.text : "", MILESTONE_TEXT_LIMIT);
  if (!text) return null;
  const record = {
    text,
    done: item.done === true,
    sessionId: typeof item.sessionId === "string" ? item.sessionId : null,
    seq: positiveSeqOrNull(item.seq),
  };
  if (typeof item.id === "string" && item.id) record.id = item.id;
  return record;
}

// A shared checklist label has one visible item plus at most one lightweight
// record for each other linked session. Never retain arbitrary backup fields.
export function boundedTodoAttribution(item) {
  if (item.source !== "todo" || isUserSubtask(item)) return {};
  const raw = item.otherTodoSources;
  if (!raw && !item.todoSourcesIncomplete) return {};
  const refs = [];
  let incomplete = item.todoSourcesIncomplete === true || (raw != null &&
    (!Array.isArray(raw) || raw.length >= MAX_SESSIONS_PER_TASK));
  for (const ref of (Array.isArray(raw) ? raw.slice(0, MAX_SESSIONS_PER_TASK - 1) : [])) {
    if (!ref || typeof ref.id !== "string" || !ref.id || ref.id.length > 200 ||
        (ref.sessionId != null && (typeof ref.sessionId !== "string" || !ref.sessionId || ref.sessionId.length > 200))) {
      incomplete = true; continue;
    }
    refs.push({ id: ref.id, seq: positiveSeqOrNull(ref.seq), done: ref.done === true,
      ...(ref.sessionId ? { sessionId: ref.sessionId } : {}) });
  }
  return { ...(refs.length ? { otherTodoSources: refs } : {}), ...(incomplete ? { todoSourcesIncomplete: true } : {}) };
}

/** Keep task payloads bounded before persisting/serving them (v2 caps). */
export function truncateTask(task, projectIds) {
  if (!task) return task;
  // A display projection is never a trusted copy of writable task fields.
  delete task.editText;
  normalizeTaskPlanning(task, projectIds);
  if (!["manual","local-tool","rules","llm"].includes(task.creationSource)) delete task.creationSource;
  if (task.creationSource !== "local-tool" || task.creationTrigger !== "manual") delete task.creationTrigger;
  if (typeof task.createIntent !== "string" || !/^[0-9a-f]{64}$/.test(task.createIntent)) delete task.createIntent;
  if (task.localFiles != null) task.localFiles = Array.isArray(task.localFiles) ? task.localFiles.map(localFileRecord).filter(Boolean).slice(0, FILE_LIMIT) : [];
  if (task.externalRefs != null) task.externalRefs = normalizeRefs(task.externalRefs).slice(0, REF_LIMIT);
  const firstRef = task.externalRefs?.[0];
  if (task.creationSource !== "local-tool" || firstRef?.titleFallback !== true || task.sourceTitleKey !== sourceKey(firstRef)) {
    delete task.sourceTitleKey;
  }
  if (Array.isArray(task.evidence)) {
    const valid = task.evidence.filter((item) => item && typeof item === "object");
    const head = Math.min(2, Math.max(0, EVIDENCE_LIMIT - 2));
    const bounded = valid.length <= EVIDENCE_LIMIT
      ? valid
      : [...valid.slice(0, head), ...valid.slice(-(EVIDENCE_LIMIT - head))];
    task.evidence = bounded.map((item) => ({
      ...item,
      text: clipText(item.text, EVIDENCE_TEXT_LIMIT),
      quote: clipText(item.quote, EVIDENCE_QUOTE_LIMIT),
    }));
  } else {
    task.evidence = [];
  }
  if (Array.isArray(task.keyFacts)) {
    task.keyFacts = task.keyFacts
      .filter((item) => item && typeof item === "object")
      .slice(0, KEYFACT_LIMIT)
      .map((item) => ({ ...item, text: clipText(item.text, KEYFACT_TEXT_LIMIT) }));
  } else {
    task.keyFacts = [];
  }
  if (Array.isArray(task.subtasks)) {
    const items = task.subtasks.filter((item) => item && typeof item === "object");
    task.subtasks = [
      ...items.filter(isUserSubtask).slice(0, MANUAL_SUBTASK_LIMIT),
      ...items.filter((item) => !isUserSubtask(item)).slice(0, SUBTASK_LIMIT),
    ]
      .map((item) => {
        const { otherTodoSources, todoSourcesIncomplete, ...row } = item;
        return { ...row, text: clipText(item.text, SUBTASK_TEXT_LIMIT),
          ...(otherTodoSources != null || todoSourcesIncomplete ? boundedTodoAttribution(item) : {}) };
      });
  } else {
    task.subtasks = [];
  }
  if (Object.hasOwn(task, "deliverySeries") && !validDeliverySeries(task.deliverySeries)) delete task.deliverySeries;
  if (Array.isArray(task.artifacts)) {
    task.artifacts = task.artifacts
      .filter((item) => item && typeof item === "object")
      .slice(0, ARTIFACT_LIMIT)
      .map((item) => ({ ...item, name: clipText(item.name, ARTIFACT_NAME_LIMIT) }));
  } else {
    task.artifacts = [];
  }
  // Migrate a real legacy acceptance before its limited history rolls off.
  // Ordinary status edits, revisions to criteria and reopenings invalidate it.
  const accepted = currentAcceptanceReceipt(task);
  task.history = Array.isArray(task.history) ? task.history.filter(isRecord).slice(-HISTORY_LIMIT).map(entry => {
    if (!Object.hasOwn(entry,"engine") || (entry.by === "ai" && ["rules","llm"].includes(entry.engine))) return entry;
    const {engine, ...rest} = entry;
    return rest;
  }) : [];
  if (!Array.isArray(task.lockedFields)) task.lockedFields = [];
  else if (task.lockedFields.some(field => typeof field !== "string" || !field))
    task.lockedFields = task.lockedFields.filter(field => typeof field === "string" && field);
  if (Array.isArray(task.tags)) {
    task.tags = task.tags
      .filter((tag) => typeof tag === "string")
      .slice(0, TAG_LIMIT)
      .map((tag) => clipText(tag, TAG_TEXT_LIMIT));
  } else {
    task.tags = [];
  }
  if (Array.isArray(task.issues)) {
    // Filter invalid entries before applying the cap, so junk cannot push real
    // entries out of the persisted list.
    task.issues = task.issues.map(normalizeIssueRecord).filter(Boolean).slice(0, ISSUE_LIMIT);
  } else {
    task.issues = [];
  }
  if (Array.isArray(task.nextSteps)) {
    task.nextSteps = task.nextSteps
      .map((step) => clipText(typeof step === "string" ? step : step?.text, NEXTSTEP_TEXT_LIMIT))
      .filter(Boolean)
      .slice(0, NEXTSTEP_LIMIT);
  } else {
    task.nextSteps = [];
  }
  if (Array.isArray(task.milestones)) {
    task.milestones = task.milestones.map(normalizeMilestoneRecord).filter(Boolean).slice(0, MILESTONE_LIMIT);
  } else {
    task.milestones = [];
  }
  task.sessions = Array.isArray(task.sessions)
    ? task.sessions.filter((session) => isRecord(session) && typeof session.id === "string" && session.id)
    : [];
  task.relations = normalizeRelations(task.relations, task.id);
  task.resolvedIssues = Array.isArray(task.resolvedIssues) ? task.resolvedIssues.filter((item) => typeof item === "string").slice(-50) : [];
  if (typeof task.title === "string") task.title = clipText(task.title, TITLE_TEXT_LIMIT);
  task.acceptanceCriteria = clipText(typeof task.acceptanceCriteria === "string" ? task.acceptanceCriteria.trim() : "", ACCEPTANCE_TEXT_LIMIT);
  if (isRecord(task.goal)) {
    task.goal.text = clipText(task.goal.text, GOAL_TEXT_LIMIT);
    if (!["active", "done", "none"].includes(task.goal.status)) task.goal.status = task.goal.text ? "active" : "none";
    if (!["session", "task"].includes(task.goal.source)) task.goal.source = "task";
  } else {
    const text = typeof task.goal === "string" ? task.goal : "";
    task.goal = { text: clipText(text, GOAL_TEXT_LIMIT), status: text ? "active" : "none", source: "task" };
  }
  if (!isRecord(task.sessionContext) || (task.primarySessionId && task.sessionContext.sessionId &&
      task.primarySessionId !== task.sessionContext.sessionId)) task.sessionContext = null;
  reconcileAcceptance(task, accepted);
  if (!task.acceptedScope || task.lockedFields.includes("status") || task.acceptedStatusReleased !== true)
    delete task.acceptedStatusReleased;
  const proposal = task.scopeProposal;
  if (proposal && validSessionId(proposal.sessionId) && ["llm", "rules"].includes(proposal.engine) &&
      typeof proposal.title === "string" && typeof proposal.goal === "string" &&
      Array.isArray(proposal.nextSteps) && Array.isArray(proposal.subtasks)) {
    const texts = (values, max, length) => values.slice(0, max).filter(value => typeof value === "string")
      .map(value => clipText(value.trim(), length)).filter(Boolean);
    const row = { sessionId: proposal.sessionId, seq: positiveSeqOrNull(proposal.seq), engine: proposal.engine,
      title: clipText(proposal.title.trim(), TITLE_TEXT_LIMIT), goal: clipText(proposal.goal.trim(), GOAL_TEXT_LIMIT),
      nextSteps: texts(proposal.nextSteps, NEXTSTEP_LIMIT, NEXTSTEP_TEXT_LIMIT),
      subtasks: texts(proposal.subtasks, SUBTASK_LIMIT, SUBTASK_TEXT_LIMIT) };
    if (row.title && proposal.id === proposalKey(row)) task.scopeProposal = { id: proposal.id, ...row };
    else delete task.scopeProposal;
  } else delete task.scopeProposal;
  if (typeof task.ignoredScope !== "string" || !/^[0-9a-f]{64}$/.test(task.ignoredScope)) delete task.ignoredScope;
  if (Array.isArray(task.handledScopes)) {
    const through = new Map();
    for (const entry of task.handledScopes.slice(-MAX_SESSIONS_PER_TASK)) {
      if (!validSessionId(entry?.sessionId) || !Number.isSafeInteger(entry.seq) || entry.seq <= 0) continue;
      through.set(entry.sessionId, Math.max(entry.seq, through.get(entry.sessionId) || 0));
    }
    task.handledScopes = [...through].map(([sessionId, seq]) => ({ sessionId, seq }));
  }
  if (!Array.isArray(task.handledScopes) || !task.handledScopes.length) delete task.handledScopes;
  task.review = normalizeTaskReview(task.review);
  if (task.maintenanceRetained === true) task.maintenanceRetained = true;
  else delete task.maintenanceRetained;
  return task;
}

/* ------------------------------------------------------------------ */
/* v1 → v2 migration                                                   */
/* ------------------------------------------------------------------ */

function migrateTaskV1V2(task) {
  if (!task || typeof task !== "object") return task;
  const sessions = Array.isArray(task.sessions) ? task.sessions : [];
  const firstSession = sessions[0] || null;
  const evidence = (Array.isArray(task.evidence) ? task.evidence : []).slice(0, EVIDENCE_LIMIT).map((item) => ({
    ...item,
    quote: clipText(item?.quote || item?.text, EVIDENCE_QUOTE_LIMIT),
  }));
  const keyFacts = evidence.slice(0, 3).map((item, index) => ({
    id: shortId("k", `mig:${task.id}:${index}`),
    text: clipText(item?.text || item?.quote, KEYFACT_TEXT_LIMIT),
    kind: item?.kind === "error" ? "issue" : item?.kind === "deliverable" || item?.kind === "artifact" ? "artifact" : "status",
    sessionId: item?.sessionId || firstSession?.id || null,
    seq: Number(item?.seq) || 0,
  }));
  const subtasks = (Array.isArray(task.milestones) ? task.milestones : []).slice(0, SUBTASK_LIMIT).map((milestone, index) => ({
    id: shortId("s", `mig:${task.id}:${index}`),
    text: clipText(milestone?.text, SUBTASK_TEXT_LIMIT),
    done: milestone?.done === true,
    source: "manual",
    seq: Number(milestone?.seq) || 0,
  }));
  const goalText = clipText(typeof task.goal === "string" ? task.goal : task.goal?.text || "", GOAL_TEXT_LIMIT);
  return {
    ...task,
    title: clipText(task.title, TITLE_TEXT_LIMIT),
    goal: {
      text: goalText,
      status: goalText ? (task.status === "done" ? "done" : "active") : "none",
      source: "task",
    },
    keyFacts,
    subtasks,
    artifacts: [],
    sessionContext: firstSession
      ? {
          sessionId: firstSession.id,
          title: firstSession.title || "",
          isLive: false,
          turnCount: 0,
          lastTurnEnd: null,
          lastActivityAt: Number(task.lastActivityAt) || 0,
          todoTotal: 0,
          todoDone: 0,
        }
      : null,
    evidence,
    history: (Array.isArray(task.history) ? task.history : []).slice(-HISTORY_LIMIT),
    lockedFields: Array.isArray(task.lockedFields) ? task.lockedFields : [],
  };
}

/** True for JSON objects (arrays/null excluded). */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Recovery and portable backups must agree on which task snapshots can be read. */
export function canRecoverTask(task) {
  return isRecord(task) && typeof task.id === "string" && Boolean(task.id) &&
    typeof task.title === "string" && Boolean(task.title.trim());
}

const batchIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
function recoveryBatchId(entry) {
  return entry?.kind === "delete" && typeof entry.batchId === "string" && batchIdPattern.test(entry.batchId)
    ? entry.batchId : null;
}

// Batch members are appended together in one transaction. Keep a chronological
// suffix but never cut through such a group. Legacy entries and merges age out
// individually. A partial manual restore leaves the remaining members together.
function retainRecovery(entries) {
  let start = entries.length - RECOVERY_LIMIT;
  if (start <= 0) return entries;
  const previous = recoveryBatchId(entries[start - 1]);
  if (previous) while (start < entries.length && recoveryBatchId(entries[start]) === previous) start++;
  return entries.slice(start);
}

function normalizeIdeas(value) {
  const ideas = [];
  const ids = new Set();
  if (!Array.isArray(value)) return ideas;
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== "string" || !item.id || item.id.length > 200 || ids.has(item.id) ||
        typeof item.text !== "string" || !item.text.trim() || item.text.length > IDEA_TEXT_LIMIT ||
        typeof item.pinned !== "boolean" || typeof item.done !== "boolean" ||
        typeof item.createdAt !== "string" || !Number.isFinite(Date.parse(item.createdAt)) ||
        typeof item.updatedAt !== "string" || !Number.isFinite(Date.parse(item.updatedAt))) continue;
    const { id, text, pinned, done, createdAt, updatedAt } = item;
    ids.add(id);
    ideas.push({ id, text: text.trim(), pinned, done, createdAt, updatedAt,
      ...(typeof item.createIntent === "string" && /^[0-9a-f]{64}$/.test(item.createIntent) ? { createIntent: item.createIntent } : {}) });
    if (ideas.length >= IDEA_LIMIT) break;
  }
  return ideas;
}

/** Task records from untrusted JSON; non-objects are dropped, not crashed on. */
function taskList(value) {
  return (Array.isArray(value) ? value : []).filter(isRecord);
}

function damagedScanScope(raw) {
  const invalid = value => value !== undefined &&
    (!Array.isArray(value) || value.some(id => typeof id !== "string" || !id));
  const excluded = raw.settings?.excludeWorkspaces;
  return invalid(raw.ignoredSessions) || invalid(raw.suppressedSessions) || invalid(excluded) ||
    (Array.isArray(excluded) && new Set(excluded).size > WORKSPACE_EXCLUSION_LIMIT);
}

function hasModernMarker(raw) {
  return ["externalImportExclusions", "pairEpoch", "syncEpoch"].some(key => Object.hasOwn(raw, key));
}

// Automatic intake and the global unlink/delete list shipped together.
// Any project's grant dates the entire board, including native exclusions.
function hasImportGrant(raw) {
  return Array.isArray(raw.localSources) && raw.localSources.some(importStart);
}

function modernBoard(raw) {
  return hasModernMarker(raw) || hasImportGrant(raw);
}

// An empty installation can use the defaults. Existing data has to carry
// its own authorization. Older boards may predate the separate AI switch.
function missingConsent(raw) {
  const settings = raw.settings;
  if (!isRecord(settings) || typeof settings.autoScan !== "boolean" ||
      (settings.aiEnabled !== undefined && typeof settings.aiEnabled !== "boolean")) return true;
  // The v2 schema predates several fields. Only require their presence
  // when later fields prove that this writer already knew about them.
  const modern = modernBoard(raw);
  if (modern && (!Array.isArray(raw.ignoredSessions) || !Array.isArray(raw.suppressedSessions) ||
      !Array.isArray(settings.excludeWorkspaces))) return true;
  const normalized = normalizeSettingsPatch(settings);
  for (const key of ["initialDays", "scanIntervalSeconds", "maxTasksPerSession", "maxAiCallsPerScan", "dailyAiCallLimit"]) {
    if (settings[key] === undefined && !modern) continue;
    if (normalized[key] === undefined || normalized[key] !== Number(settings[key])) return true;
  }
  return ["aiBudgetMode", "aiProvider", "aiModel"].some(key =>
    (settings[key] !== undefined || (modern && settings.aiEnabled)) && normalized[key] === undefined) ||
    Boolean(normalized.aiProvider) !== Boolean(normalized.aiModel);
}

export function recoveryConflict() {
  return conflict(t("看板恢复不完整，请先在「维护与备份」恢复正常备份或核对并确认当前看板。"));
}

export function suspendReaders(state) {
  state.settings.autoScan = false;
  state.settings.aiEnabled = false;
  if (Object.hasOwn(state.settings, "jobReceipts")) state.settings.jobReceipts = false;
  for (const source of state.localSources) {
    source.paused = true;
    delete source.autoRefresh;
    delete source.autoImport;
    delete source.autoImportSince;
  }
}

function damagedLocks(raw) {
  return Array.isArray(raw.tasks) && raw.tasks.some(task => task?.lockedFields !== undefined &&
    (!Array.isArray(task.lockedFields) || task.lockedFields.some(field => typeof field !== "string" || !field)));
}

// Intake shares opt-outs across projects for the same tool and directory.
// Missing keys are normal on older boards. A malformed value must never
// silently re-enable a paused reader or admit an excluded session.
function damagedSourceScope(raw) {
  const excluded = raw.externalImportExclusions;
  const missingGlobal = excluded === undefined && hasImportGrant(raw);
  const invalidGlobal = excluded !== undefined && (!Array.isArray(excluded) || !excluded.every(validExternalExclusion));
  const marked = hasModernMarker(raw);
  let invalid = invalidGlobal;
  const targets = new Set();
  // Projects written with these planning fields also persist both reader
  // guards. Missing guards would normalize to an active, unbound project.
  // Sparse legacy rows and projects without a reader need no new grant.
  const unsafeProjects = new Set();
  for (const p of Array.isArray(raw.projects) ? raw.projects : []) {
    if (typeof p?.id !== "string" || !["notes", "dueDate", "updatedAt"].every(key => Object.hasOwn(p, key))) continue;
    if (!Object.hasOwn(p, "archived") || (p.workspaceId !== null && (typeof p.workspaceId !== "string" || !p.workspaceId)))
      unsafeProjects.add("project:" + p.id);
  }
  for (const c of Array.isArray(raw.localSources) ? raw.localSources : []) {
    if (typeof c?.tool !== "string" || typeof c.directory !== "string") continue;
    if ((!c.paused && unsafeProjects.has(c.scope)) || (c.paused !== undefined && typeof c.paused !== "boolean") ||
        ((marked || c.ignored !== undefined) && (!Array.isArray(c.ignored) || !c.ignored.every(validSourceId) ||
          new Set(c.ignored).size > SOURCE_IGNORE_LIMIT))) {
      invalid = true;
      targets.add(importTarget(c));
    } else if (missingGlobal && c.ignored === undefined) targets.add(importTarget(c));
  }
  const all = missingGlobal || invalidGlobal;
  return all || targets.size ? { all, targets, invalid } : null;
}

function restrictSourceScope(state, damage) {
  for (const c of state.localSources) {
    const affected = damage.targets.has(importTarget(c));
    if (affected) c.paused = true;
    // Global unlink/delete exclusions govern intake only. Preserve
    // separately authorized refreshes of already linked sessions.
    if (affected || damage.all) { delete c.autoImport; delete c.autoImportSince; }
  }
}

function damagedHistory(raw) {
  // truncateTask mutates valid rows in place. Inspect unsupported version
  // histories before normalization can erase them.
  const unsupported = task => isRecord(task) && Object.hasOwn(task, "deliverySeries") &&
    !validDeliverySeries(task.deliverySeries);
  return (Array.isArray(raw.tasks) && raw.tasks.some(unsupported)) ||
    (raw.recovery !== undefined && (!Array.isArray(raw.recovery) || raw.recovery.some(entry =>
      !recoverableEntry(entry) || unsupported(entry.task) || unsupported(entry.beforeTarget))));
}

function recoverableEntry(entry) {
  return isRecord(entry) && canRecoverTask(entry.task) &&
    (entry.kind !== "merge" || (canRecoverTask(entry.beforeTarget) && typeof entry.targetUpdatedAt === "string"));
}

// Missing legacy fields have safe defaults. A malformed archive flag can
// reactivate a source, and a malformed date would sync as an intentional clear.
function damagedDate(value) {
  return value != null && value !== "" && !dateOnly(value);
}

function damagedProject(project) {
  // Both hosts persist notes (including an explicit "") alongside these
  // fields. Don't publish the fallback "" for a damaged row as a user edit.
  const complete = ["workspaceId", "archived", "dueDate", "updatedAt"].every(key => Object.hasOwn(project, key));
  return damagedDate(project.dueDate) ||
    ((complete || Object.hasOwn(project, "notes")) && typeof project.notes !== "string") ||
    (Object.hasOwn(project, "archived") && typeof project.archived !== "boolean") ||
    (Object.hasOwn(project, "memories") && !validProjectMemories(project.memories));
}

function damagedPlanning(task) {
  return damagedDate(task.dueDate) || damagedDate(task.followUpDate);
}

function lostCollectionRows(raw, state) {
  const lost = key => !Array.isArray(raw[key]) || raw[key].length !== state[key].length;
  return lost("tasks") || ["projects", "ideas", "localSources"].some(key => Object.hasOwn(raw, key) && lost(key)) ||
    raw.projects?.some((project, i) =>
      damagedProject(project) ||
      (project.workspaceId && state.projects[i].workspaceId !== project.workspaceId));
}

// Keep references only until this row is normalized. truncateTask replaces
// these arrays, so length comparisons need no second copy of the board.
const savedCollections = ["sessions", "relations", "subtasks", "tags",
  "lockedFields", "nextSteps", "issues", "resolvedIssues", "milestones"];
const reviewedCollections = [...savedCollections, "externalRefs", "localFiles"];
function readableSubtask(row, complete) {
  return isRecord(row) && typeof row.text === "string" && Boolean(row.text.trim()) &&
    ((!complete && row.done === undefined) || typeof row.done === "boolean") &&
    ((!complete && row.source === undefined) || (typeof row.source === "string" && row.source)) &&
    ((!complete && row.id === undefined) || (typeof row.id === "string" && row.id)) &&
    (row.doneByUser === undefined || typeof row.doneByUser === "boolean");
}

// Older DSH releases respect field locks but do not understand pending
// proposals. Give them an ordinary lock on each reviewed field. This is a
// local state.json projection only, never a user edit or a transfer.
const proposalFields = ["title", "goal", "nextSteps", "subtasks", "keyFacts", "status", "progress"];
function protectPendingScope(task) {
  if (!task.scopeProposal) return task;
  const locks = task.lockedFields;
  const extra = proposalFields.filter(key => !locks.includes(key));
  if (!extra.length) return task;
  return { ...task, lockedFields: [...locks, ...extra],
    scopeProposal: { ...task.scopeProposal, legacyGuard: { at: task.updatedAt, base: locks.length } } };
}

function readPendingScope(task) {
  const proposal = task?.scopeProposal, guard = proposal?.legacyGuard;
  const locks = task?.lockedFields;
  // A down-level edit may have added locks of its own. If in doubt, keep
  // them. Only peel off the exact suffix we wrote for this revision.
  if (!guard || !Array.isArray(locks) || typeof guard.at !== "string" || proposal.id !== proposalKey(proposal) ||
      guard.at !== task.updatedAt || !Number.isSafeInteger(guard.base) || guard.base < 0 || guard.base >= locks.length) return;
  const original = locks.slice(0, guard.base);
  const extra = proposalFields.filter(key => !original.includes(key));
  if (extra.length === locks.length - guard.base && extra.every((key, i) => key === locks[guard.base + i]))
    task.lockedFields = original;
}

function normalizeLoadedTask(task, projectIds, modern, standalone) {
  if (standalone) unpackStandaloneScope(task);
  else readPendingScope(task);
  const project = task.projectId;
  const before = reviewedCollections.map(key => task[key]);
  // Persisted tasks have these local fields even without session evidence.
  // MiniMax full backups strip board metadata but keep creationSource.
  // Older sparse rows and portable projections can omit the local fields.
  const complete = (modern || Object.hasOwn(task, "creationSource")) &&
    Object.hasOwn(task, "sessionContext") && Object.hasOwn(task, "keyFacts");
  const damaged = damagedPlanning(task) || (complete && savedCollections.some(key => !Object.hasOwn(task, key))) ||
    ["notes", "acceptanceCriteria"].some(key => (complete || Object.hasOwn(task, key)) && typeof task[key] !== "string") ||
    ((complete || task.goal !== undefined) && typeof task.goal !== "string" && typeof task.goal?.text !== "string");
  if (Array.isArray(task.subtasks)) {
    // Keep salvage exportable, especially in the strict standalone format.
    // The pre-normalization length below still detects every removed row.
    task.subtasks = task.subtasks.filter(row => readableSubtask(row, complete && Boolean(task.creationSource)));
  }
  truncateTask(task, projectIds);
  return damaged || (project && project !== task.projectId) || before.some((rows, index) => rows !== undefined &&
    (!Array.isArray(rows) || rows.length !== task[reviewedCollections[index]]?.length));
}

/** String list from untrusted JSON (ids are opaque strings). */
function stringList(value) {
  return (Array.isArray(value) ? value : []).filter((item) => typeof item === "string");
}

function migrateStateV1V2(raw) {
  const state = createEmptyState();
  state.tasks = taskList(raw.tasks).map((task) => truncateTask(migrateTaskV1V2(task)));
  if (isRecord(raw.settings)) {
    state.settings = normalizeAiRoutePair({
      ...DEFAULT_SETTINGS,
      ...normalizeSettingsPatch(raw.settings),
      lastScanAt: raw.settings.lastScanAt || null,
    });
  }
  if (Array.isArray(raw.ignoredSessions)) state.ignoredSessions = normalizeSessionExclusions(raw.ignoredSessions);
  if (Array.isArray(raw.suppressedSessions)) state.suppressedSessions = normalizeSessionExclusions(raw.suppressedSessions);
  if (Array.isArray(raw.deletedLog)) state.deletedLog = raw.deletedLog.filter(isRecord);
  if (Array.isArray(raw.workspaces)) state.workspaces = raw.workspaces.filter(isRecord);
  if (Array.isArray(raw.activity)) state.activity = raw.activity.filter(isRecord);
  if (isRecord(raw.scan)) state.scan = normalizeScanState(raw.scan);
  state.usage = rolloverUsage(raw.usage);
  return state;
}

/** Coerce arbitrary settings patches into the contract shape + valid ranges. */
export function normalizeSettingsPatch(patch) {
  const result = {};
  if (!patch || typeof patch !== "object") return result;
  const hasNumber = (value) => (typeof value === "number" || (typeof value === "string" && value.trim())) &&
    Number.isFinite(Number(value));
  if (typeof patch.autoScan === "boolean") result.autoScan = patch.autoScan;
  if (typeof patch.jobReceipts === "boolean") result.jobReceipts = patch.jobReceipts;
  if (hasNumber(patch.scanIntervalSeconds)) {
    result.scanIntervalSeconds = Math.min(3600, Math.max(30, Math.round(Number(patch.scanIntervalSeconds))));
  }
  if (typeof patch.aiEnabled === "boolean") result.aiEnabled = patch.aiEnabled;
  if (typeof patch.model === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(patch.model.trim())) {
    result.model = patch.model.trim();
  }
  if (hasNumber(patch.initialDays)) {
    result.initialDays = Math.min(365, Math.max(1, Math.round(Number(patch.initialDays))));
  }
  if (hasNumber(patch.maxTasksPerSession)) {
    result.maxTasksPerSession = Math.min(10, Math.max(1, Math.round(Number(patch.maxTasksPerSession))));
  }
  if (Array.isArray(patch.excludeWorkspaces)) {
    result.excludeWorkspaces = [...new Set(patch.excludeWorkspaces.filter((id) => typeof id === "string"))].slice(0, WORKSPACE_EXCLUSION_LIMIT);
  }
  if (hasNumber(patch.maxAiCallsPerScan)) {
    result.maxAiCallsPerScan = Math.min(
      AI_CALLS_PER_SCAN_MAX,
      Math.max(AI_CALLS_PER_SCAN_MIN, Math.round(Number(patch.maxAiCallsPerScan))),
    );
  }
  if (typeof patch.aiProvider === "string") {
    const value = patch.aiProvider.trim();
    if (AI_PROVIDER_RE.test(value)) result.aiProvider = value;
  }
  if (typeof patch.aiModel === "string") {
    const value = patch.aiModel.trim();
    if (AI_MODEL_RE.test(value)) result.aiModel = value;
  }
  if (patch.aiBudgetMode === "auto" || patch.aiBudgetMode === "fixed") {
    result.aiBudgetMode = patch.aiBudgetMode;
  }
  if (hasNumber(patch.dailyAiCallLimit)) {
    result.dailyAiCallLimit = Math.min(500, Math.max(10, Math.round(Number(patch.dailyAiCallLimit))));
  }
  return result;
}

export function createStore({ dshHome, dataDir, logger } = {}) {
  const standalone = dataDir !== undefined;
  if (standalone && (dshHome !== undefined || typeof dataDir !== "string" || !path.isAbsolute(dataDir))) {
    throw new TypeError("invalid-standalone-storage");
  }
  if (!standalone && !dshHome) throw new Error("createStore requires dshHome");
  const dir = path.join(standalone ? dataDir : path.join(dshHome, "storages"), "super-kanban");
  const backupsDir = path.join(dir, "backups");
  const stateFile = path.join(dir, "state.json");
  const initializedFile = path.join(dir, ".board-initialized");
  const recoveryFile = path.join(dir, ".board-recovery");
  const pairingFile = path.join(dir, "paired-sync.json");
  const parkedPairing = path.join(dir, "paired-recovery.json");
  let recoveryStamp = null;
  let quarantined = false;
  let quarantinedEpoch;
  const cacheFile = path.join(dir, "sessions-cache.json");
  const budgetFile = path.join(dir, "ai-budget.json");
  const budgetLedger = standalone ? null : createAiBudgetLedger({ file: budgetFile, write: record => writeJson(budgetFile, record, true) });
  const log = logger || console;
  let stateWriteBlocked = false;
  let cacheWriteBlocked = false;
  let stateConflict = false, cacheConflict = false;
  const stamps = new Map();
  const lockFile = path.join(dir, "write-lock.sqlite");
  function assertPrivateDirs() {
    // DSH owns its home and may relocate it. The board, backup folder and
    // Mini App storage grant themselves must always be real directories.
    for (const folder of standalone ? [dataDir, dir, backupsDir] : [dir, backupsDir]) {
      const stat = fs.lstatSync(folder, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) throw new Error(standalone ? "invalid-standalone-storage" : "invalid-board-storage");
    }
  }
  assertPrivateDirs();
  // Every supported runtime includes node:sqlite. The empty DB supplies an
  // OS-released mutex, not a data store. No PID file to steal or clear after a crash.
  function writeLease(work, recovery) {
    ensureDirs();
    try { fs.closeSync(fs.openSync(lockFile, "wx", 0o600)); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    const lockStat = fs.lstatSync(lockFile);
    if (!lockStat.isFile() || lockStat.nlink !== 1) throw new Error("invalid-board-write-lock");
    {
      // SQLite can open existing sidecars on its own, even for a write lease.
      for (const suffix of ["-journal", "-wal", "-shm"]) {
        const stat = fs.lstatSync(lockFile + suffix, { throwIfNoEntry: false });
        if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error("invalid-board-write-lock");
      }
    }
    const Sqlite = process.getBuiltinModule("node:sqlite")?.DatabaseSync;
    if (typeof Sqlite !== "function") throw new Error("board-write-lock-unavailable");
    const lock = new Sqlite(lockFile);
    try {
      try { lock.exec("PRAGMA busy_timeout=40; BEGIN IMMEDIATE"); }
      catch (error) {
        if (error.errcode === 5 || error.errcode === 6) throw Object.assign(new Error("board-writer-busy"), { code: "storage-busy" });
        throw error;
      }
      return work();
    } finally {
      // Only failed large imports may defer release, until their precise
      // compensation finishes. Ordinary callbacks (including relay setup)
      // always lose their lease on return, even when they return a Promise.
      if (recovery?.pending) {
        const close = () => lock.close();
        recovery.pending.then(close, close);
      } else lock.close();
    }
  }
  // Cooperating hosts replace files atomically. Ignore ctime: moving an
  // obstructed file aside and restoring that same inode changes only its ctime.
  function stamp(file) {
    try {
      const s = fs.lstatSync(file, { bigint: true });
      if (!s.isFile() || s.nlink !== 1n) throw Object.assign(new Error("storage-path-unavailable"), { code: "storage-unavailable" });
      return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}`;
    } catch (error) { if (error.code === "ENOENT") return null; throw error; }
  }
  for (const file of standalone ? [stateFile] : [stateFile, cacheFile]) {
    // Direct initialization helpers may save before load; pin their starting version too.
    try { stamps.set(file, stamp(file)); } catch { /* a later load can establish a readable baseline */ }
  }
  function conflict(file) {
    if (file === stateFile) { stateConflict = true; stateWriteBlocked = true; }
    else { cacheConflict = true; cacheWriteBlocked = true; }
    return Object.assign(new Error("another-host-changed-storage"), { code: "storage-conflict" });
  }
  function assertCurrent(file) {
    if (!stamps.has(file)) throw Object.assign(new Error("storage-baseline-unavailable"), { code: "storage-unavailable" });
    const current = stamp(file), previous = stamps.get(file);
    // A missing formerly-present target may also be a temporary obstruction.
    // Never recreate it from memory; retry only once the verified file is back.
    if (previous !== null && current === null) throw Object.assign(new Error("storage-path-unavailable"), { code: "storage-unavailable" });
    if (previous !== current) throw conflict(file);
  }
  function assertBoardCurrent() {
    assertCurrent(stateFile);
    // A second host can quarantine an unchanged document. A one-shot
    // scheduler never loads a draft, so it must also stop at this boundary.
    if (stamp(recoveryFile) !== recoveryStamp) throw conflict(stateFile);
  }
  function guardedBackup(file, backup) {
    try { return writeLease(() => {
      assertCurrent(file);
      const done = backup();
      if (done) stamps.set(file, stamp(file));
      return done;
    }); } catch { return false; }
  }


  function ensureDirs() {
    assertPrivateDirs();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(backupsDir, { recursive: true, mode: 0o700 });
  }

  function backupCorrupt(file, label = "corrupt") {
    try {
      ensureDirs();
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const target = path.join(backupsDir, `${path.basename(file)}.${stamp}.${crypto.randomUUID()}.${label}`);
      fs.renameSync(file, target);
      // JSON parser errors can quote the damaged document. Log only the
      // recovery location, and keep logger failures out of backup decisions.
      try { log.warn?.(`[super-kanban] store file moved to backups/${path.basename(target)}`); }
      catch { /* optional host logger */ }
      const backups = fs
        .readdirSync(backupsDir)
        .filter((name) => name !== path.basename(target) && /\.(corrupt|v1|migrate-failed)$/.test(name))
        .sort();
      for (const name of backups.slice(0, Math.max(0, backups.length + 1 - BACKUP_KEEP))) {
        try {
          fs.unlinkSync(path.join(backupsDir, name));
        } catch {
          /* ignore */
        }
      }
      return true;
    } catch {
      try { log.warn?.(`[super-kanban] could not back up ${path.basename(file)}`); }
      catch { /* optional host logger */ }
      return false;
    }
  }

  function copyToBackup(file, label = "v1") {
    try {
      ensureDirs();
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const target = path.join(backupsDir, `${path.basename(file)}.${stamp}.${crypto.randomUUID()}.${label}`);
      fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(target, 0o600);
      const fd = fs.openSync(target, "r+");
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      if (label === "partial") {
        const prior = fs.readdirSync(backupsDir)
          .filter(name => name.startsWith("state.json.") && name.endsWith(".partial") && name !== path.basename(target))
          .sort();
        for (const name of prior.slice(0, Math.max(0, prior.length + 1 - BACKUP_KEEP))) {
          try { fs.unlinkSync(path.join(backupsDir, name)); } catch { /* best effort */ }
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  function readJson(file, fallback) {
    let bytes;
    try {
      // A stamp taken only AFTER readFile can label old bytes with a newer
      // writer's version. Bracket the read; detect races, never accept that pairing.
      stamps.set(file, stamp(file));
      bytes = fs.readFileSync(file);
      assertCurrent(file);
    } catch (error) {
      if (error?.code === "ENOENT" && stamps.get(file) === null) return { data: fallback, error: null };
      return { data: fallback, error, blocked: true };
    }
    try {
      const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      if (!isRecord(data)) throw new Error("not-an-object");
      return { data, error: null };
    } catch (error) {
      return { data: fallback, error, blocked: !guardedBackup(file, () => backupCorrupt(file)) };
    }
  }

  // Called under the board lease. A second reader may have upgraded the
  // same board while we waited, so check again before publishing a marker.
  function markInitialized() {
    if (stamp(initializedFile) !== null) return false;
    writeJson(initializedFile, null, true, "");
    return true;
  }

  let writeSeq = 0;
  /** Atomic write: JSON.stringify → tmp file → rename over the target. */
  function writeJson(file, data, durable = false, json = JSON.stringify(data), flush = durable) {
    ensureDirs();
    writeSeq = (writeSeq + 1) % 1000000;
    const tmp = `${file}.${process.pid}.${Date.now()}.${writeSeq}.tmp`;
    let firstWrite = false;
    try {
      fs.writeFileSync(tmp, json, { encoding: "utf8", mode: 0o600, flush, flag: "wx" });
      // DSH grants scan permission by default only on first installation.
      // A lease or a cache lookup alone does not count. Persist an empty
      // marker under the same lease before publishing any board content.
      if (file === stateFile && !standalone && markInitialized()) firstWrite = stamps.get(stateFile) === null;
      fs.renameSync(tmp, file);
      firstWrite = false; // a later directory flush failure must not erase the published board's marker
      if (durable && process.platform !== "win32") {
        // Persist the directory entry too before a model call or board replacement.
        const fd = fs.openSync(path.dirname(file), "r");
        try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      }
    } catch (error) {
      if (firstWrite) {
        try { fs.unlinkSync(initializedFile); } catch { /* fail closed if rollback fails */ }
      }
      if (error.code === "EEXIST") throw error;
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
      throw error;
    }
  }

  function restorePointFingerprint(json) {
    return crypto.createHash("sha256").update(json).digest("hex").slice(0, 32)
      .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  }

  // An older host rebuilds the board from known fields. Keep the fence
  // outside that document and never touch its original bytes on discovery.
  function recordRecovery(transition) {
    writeJson(recoveryFile, { version: 1, ...transition }, true);
    recoveryStamp = stamp(recoveryFile);
  }

  function parkPairing() {
    // Local config only, even when MiniMax exchange access is disabled.
    // Old ticks use this exact path. The new host can still inspect and
    // unlink the original pairing. Never overwrite a previous secret.
    const info = fs.lstatSync(pairingFile, { throwIfNoEntry: false });
    if (!info?.isFile() || info.nlink !== 1) return;
    if (stamp(parkedPairing) !== null) throw conflict(stateFile);
    fs.renameSync(pairingFile, parkedPairing);
  }

  function clearRecovery() {
    // If cleanup is interrupted, a matching release epoch on the committed
    // board is enough to finish the same operation at the next startup.
    try { fs.unlinkSync(recoveryFile); recoveryStamp = null; } catch { /* retry on load */ }
    quarantined = false;
  }

  function protectRecovery(state, reason) {
    recoveryStamp = stamp(recoveryFile);
    quarantined = false;
    if (!reason && recoveryStamp === null) return null;
    return writeLease(() => {
      assertBoardCurrent();
      const prior = recoveryStamp && readSidecar(recoveryFile, 512);
      // Either a release reached its new epoch, or an interrupted import
      // never replaced the exact healthy file pinned before it began.
      if (!reason && prior?.version === 1 && ((state.pairEpoch && prior.release === state.pairEpoch) ||
          (Object.hasOwn(prior, "before") && prior.before === stamps.get(stateFile)))) {
        clearRecovery();
        return null;
      }
      try { parkPairing(); }
      finally {
        if (!prior || prior.release || Object.hasOwn(prior, "before")) recordRecovery();
      }
      quarantined = true;
      quarantinedEpoch = state.pairEpoch;
      return reason || "partial";
    });
  }

  function boardDocument(data, pending) {
    // Local only, like the journal. Do not copy pending floors into exports,
    // sync payloads, restore points or the in-memory task model.
    // Older DSH readers can restore a deleted task or undo a merge before
    // scanning, so their field locks must cover those snapshots as well.
    const local = standalone ? encodeStandaloneScopes(data) : mapStoredTasks(data, protectPendingScope);
    const disk = data.recoveryRequired ? { ...local, version: 3, recoveryFormat } : local;
    return pending?.length ? { ...disk, pendingAiBudget: pending } : disk;
  }

  // Only after checking the pinned revision under the lease. A restore
  // point or receive cursor can outlive a failed first publication. Give
  // it a real preimage, retaining the revision that the owner reviewed.
  function initializeBoard(state) {
    if (stamps.get(stateFile) !== null || quarantined || state.recoveryRequired) return;
    const pending = budgetLedger?.pendingFor(state.usage.date);
    writeJson(stateFile, boardDocument(state, pending), true);
    stamps.set(stateFile, stamp(stateFile));
  }

  function writeChecked(file, data, restorePoint, installCopies, releaseRecovery, checkGrant) {
    const pending = file === stateFile && budgetLedger?.pendingFor(data.usage.date);
    const json = JSON.stringify(file === stateFile ? boardDocument(data, pending) : data);
    const before = restorePoint && JSON.stringify({
      state: standalone ? encodeStandaloneScopes(restorePoint.state) : restorePoint.state,
    });
    const fingerprint = before && restorePointFingerprint(before);
    const recovery = {};
    return writeLease(() => {
      assertBoardCurrent();
      // A different window can revoke automatic writes without changing
      // state.json. Check the grant under the lease used by that window.
      checkGrant?.();
      const releasing = file === stateFile && quarantined && !data.recoveryRequired;
      if (releasing && (releaseRecovery !== true || !data.pairEpoch || data.pairEpoch === quarantinedEpoch))
        throw recoveryConflict();
      let pointId, publishId;
      if (before) {
        initializeBoard(restorePoint.state);
        // Pin the preimage under the very same cross-host lease as the
        // destructive replacement. A stale writer must not touch history.
        try {
          if (!["reset", "restore", "merge", "sync"].includes(restorePoint.reason)) throw new Error("unknown-restore-point");
          const suffix = "-" + restorePoint.reason + "-" + fingerprint + ".json";
          publishId = "point-" + Date.now() + suffix;
          pointId = listRestorePoints().find(point => point.id.endsWith(suffix))?.id ?? publishId;
          writeJson(path.join(backupsDir, pointId), null, true, before);
        } catch (cause) {
          throw Object.assign(new Error("restore-point-unavailable", { cause }), { code: "restore-point-unavailable" });
        }
      }
      if (file !== stateFile) assertCurrent(file);
      // Copy bytes first under the same lease. Publication is a single rename.
      // No imported card can become visible before its file has committed.
      const undo = installCopies?.(pending => { recovery.pending = pending; });
      const entering = file === stateFile && !quarantined && data.recoveryRequired;
      try {
        // A release is valid only for the new random epoch minted by the
        // reviewed replacement or explicit adoption. A failed rename leaves
        // the old board and its independent fence in place.
        if (releasing) recordRecovery({ release: data.pairEpoch });
        if (entering) recordRecovery({ before: stamps.get(stateFile) });
        if (standalone && file === stateFile) pruneSessionFollows(dir, data);
        writeJson(file, data, false, json, file === stateFile);
      } catch (error) {
        if (entering && recoveryStamp) clearRecovery();
        undo?.();
        throw error;
      }
      stamps.set(file, stamp(file));
      if (releasing) clearRecovery();
      if (file === stateFile && data.recoveryRequired) quarantinedEpoch = data.pairEpoch;
      if (entering) {
        quarantined = true;
        // The v3 gate already protects this committed rescue import.
        try { parkPairing(); } catch { /* retry under the next startup lease */ }
      }
      if (file === stateFile) budgetLedger?.observeBoard(data.usage, pending);
      // A failed attempt can be retried hours later. Keep one durable
      // preimage while failing, but rotate it in the successful write's hour.
      if (pointId && pointId !== publishId) {
        try {
          fs.renameSync(path.join(backupsDir, pointId), path.join(backupsDir, publishId));
          pointId = publishId;
        } catch {
          // The board is already committed. Keep the original undo point.
          return;
        }
      }
      if (pointId) pruneRestorePoints(pointId, restorePoint.reason); // prune only after successful publication
    }, recovery);
  }

  function load() {
    assertPrivateDirs();
    stateConflict = cacheConflict = false;
    const diagnostics = [];
    const stateRead = readJson(stateFile, null);
    stateWriteBlocked = stateRead.blocked === true;
    let recovery = stateRead.error ? "corrupt" : null;
    if (!stateRead.data && !stateRead.error) {
      // A process may exit between moving corrupt bytes and checkpointing
      // their replacement. Even a second loader must not see a fresh install.
      try {
        const entries = fs.readdirSync(dir);
        const names = entries.includes("backups") ? fs.readdirSync(backupsDir) : [];
        const prior = [path.basename(initializedFile), "paired-ledger.json", "paired-sync.json", "sync-ledger.json",
          "scheduled", "delivery-files.sqlite"];
        if (names.some(name => name.startsWith("state.json.") || name.startsWith("point-") ||
            name === "before-restore.json") || prior.some(name => entries.includes(name))) recovery = "corrupt";
      } catch (error) {
        if (error.code !== "ENOENT") stateWriteBlocked = true;
      }
    }
    const cacheRead = standalone ? {} : readJson(cacheFile, null);
    // A previously checkpointed cache also proves this isn't a fresh profile.
    // A bare, older cache without a checkpoint is still just a derived index.
    if (!stateRead.data && !recovery && (cacheRead.data?.updatedAt || cacheRead.error)) recovery = "corrupt";
    // Filesystem errors can include local paths and JSON errors can quote
    // user content. Report the recovery outcome without retaining either.
    for (const [kind, result] of [["state", stateRead], ["cache", cacheRead]]) {
      if (result.error) diagnostics.push({ kind, message: result.blocked
        ? t("无法安全读取或备份文件，已暂停写入。") : t("损坏文件已备份，已载入默认值。") });
    }

    let repairedState = Boolean(stateRead.error && !stateRead.blocked);
    let partialBackup = repairedState;
    let state = createEmptyState();
    if (stateRead.data) {
      const raw = stateRead.data;
      const version = recoveryEnvelope(raw) ? STORE_VERSION :
        typeof raw.version === "number" || typeof raw.version === "string" ? Number(raw.version) :
        raw.version === undefined ? 1 : NaN;
      const unsafeScope = !standalone && (missingConsent(raw) || damagedScanScope(raw) || damagedLocks(raw));
      if (Object.hasOwn(raw, "recoveryRequired")) {
        recovery = ["corrupt", "migration", "sources"].includes(raw.recoveryRequired) ? raw.recoveryRequired : "partial";
      }
      try {
        if (!Number.isSafeInteger(version) || version < 1) throw new Error("invalid-board-version");
        // A missing or reverted version alone must never let the v1 migration
        // replace an existing checklist with the (possibly empty) milestones.
        const lostVersion = version === 1 && (modernBoard(raw) || taskList(raw.tasks).some(task => Object.hasOwn(task, "subtasks")));
        if (version >= STORE_VERSION || lostVersion) {
          state = createEmptyState();
          const losesHistory = damagedHistory(raw);
          // copyFields normalizes an omitted deadline to null in place.
          const lostDeadline = lostPairedDeadline(dir, raw);
          const lostTaskData = copyFields(state, raw);
          const unsafeSources = !standalone && damagedSourceScope(raw);
          if (unsafeSources) restrictSourceScope(state, unsafeSources);
          // Local only. Importing a backup must not revive a previous sync cursor.
          if (typeof stateRead.data.syncEpoch === "string" && /^[a-f0-9-]{36}$/.test(stateRead.data.syncEpoch))
            state.syncEpoch = stateRead.data.syncEpoch;
          if (typeof stateRead.data.pairEpoch === "string" && /^[a-f0-9-]{36}$/.test(stateRead.data.pairEpoch))
            state.pairEpoch = stateRead.data.pairEpoch;
          const lost = lostVersion || unsafeScope || losesHistory || lostDeadline || lostTaskData || lostCollectionRows(raw, state);
          if (version > STORE_VERSION) stateWriteBlocked = true;
          else if (lost || unsafeSources) {
            // The tolerant loader can salvage valid rows, but those rows are
            // not a safe replacement for the only copy of a damaged board.
            // Compare collections before any checkpoint can publish the draft.
            partialBackup = guardedBackup(stateFile, () => copyToBackup(stateFile, "partial"));
            stateWriteBlocked = !partialBackup;
            recovery = lost ? "partial" : recovery || "sources";
            diagnostics.push({ kind: "state", message: partialBackup
              ? t("看板中有无法载入的记录，原文件已保存在 backups 目录。请核对后再同步。")
              : t("无法安全读取或备份文件，已暂停写入。") });
          }
        } else {
          // Keep a pristine copy of the v1 document before rewriting it.
          if (!guardedBackup(stateFile, () => copyToBackup(stateFile, "v1"))) stateWriteBlocked = true;
          const lostDates = taskList(raw.tasks).some(damagedPlanning);
          state = migrateStateV1V2(stateRead.data);
          if (unsafeScope || lostDates || lostCollectionRows(raw, state)) {
            recovery = "partial";
            partialBackup = !stateWriteBlocked;
          }
          diagnostics.push({ kind: "migrate", message: t("state v{0} → v{1}（任务 {2} 个）", [version, STORE_VERSION, state.tasks.length]) });
        }
      } catch {
        // Only a successful backup allows replacement of an older board.
        recovery = "migration";
        stateWriteBlocked ||= version > STORE_VERSION || !guardedBackup(stateFile, () => backupCorrupt(stateFile, "migrate-failed"));
        state = createEmptyState();
        repairedState ||= !stateWriteBlocked;
        partialBackup = !stateWriteBlocked;
        diagnostics.push({ kind: "migrate", message: stateWriteBlocked
          ? t("无法安全迁移看板，已暂停写入。") : t("迁移失败，原文件已备份，已载入默认值。") });
      }
      // A scan that was "running" when the process died can never finish.
      repairedState ||= version < STORE_VERSION;
      if (state.scan && state.scan.state === "running") {
        repairedState = true;
        state.scan.state = "idle";
        state.scan.phase = null;
        state.scan.cancelling = false;
        state.scan.finishedAt = new Date().toISOString();
        state.scan.message = t("上次扫描未完成（进程重启）");
      }
    }
    if (!stateWriteBlocked || (recovery && stateRead.data?.version === STORE_VERSION)) {
      try { recovery = protectRecovery(state, recovery); }
      catch {
        stateWriteBlocked = true;
        diagnostics.push({ kind: "state", message: t("无法安全读取或备份文件，已暂停写入。") });
      }
    }
    // Older DSH installations have no marker. Opening a valid board may be
    // the only action before the file disappears. Pin that fact without
    // checkpointing the board or changing its revision and savedAt.
    if (stateRead.data && !standalone && !recovery && !stateWriteBlocked) {
      try {
        if (stamp(initializedFile) === null) writeLease(() => {
          assertCurrent(stateFile);
          markInitialized();
        });
      } catch {
        stateWriteBlocked = true;
        diagnostics.push({ kind: "state", message: t("无法安全读取或备份文件，已暂停写入。") });
      }
    }
    if (stateWriteBlocked) recovery = "unavailable";
    if (recovery) {
      state.recoveryRequired = recovery;
      // For a known damaged connection, retain the unaffected connections
      // for explicit scans only. The service still fences all background work.
      if (recovery === "sources") Object.assign(state.settings, { autoScan: false, aiEnabled: false, jobReceipts: false });
      else suspendReaders(state);
    }
    state.usage = rolloverUsage(state.usage);
    if (!standalone) {
      const saved = stateRead.data?.usage;
      budgetLedger.observeBoard(saved && usageForDate(saved, saved.date), stateRead.data?.pendingAiBudget);
      try { state.usage = budgetLedger.reconcile(state.usage); } catch {
        diagnostics.push({ kind: "ai-budget", message: t("无法保存或读取 AI 额度记录，本次未调用模型。请检查本地存储后重试。") });
      }
    }
    for (const task of state.tasks) truncateTask(task);

    const cache = createEmptyCache();
    const cacheVersion = Number(cacheRead.data?.version) || 1;
    // A derived cache may have a newer independent schema even when the
    // board itself is fully writable. Never consume or downgrade that file.
    cacheWriteBlocked = cacheRead.blocked === true || cacheVersion > STORE_VERSION;
    if (cacheVersion > STORE_VERSION) diagnostics.push({ kind: "cache", message: `sessions-cache v${cacheVersion} > v${STORE_VERSION}; cache preserved` });
    if (cacheRead.data && !cacheWriteBlocked) {
      if (isRecord(cacheRead.data.sessions)) {
        for (const [id, entry] of Object.entries(cacheRead.data.sessions)) {
          // Only entries the scanner can actually consume: a corrupt cache must
          // degrade to "scan this session again", never crash the scan.
          if (validSessionId(id) && isRecord(entry) && isRecord(entry.meta)) cache.sessions[id] = entry;
        }
      }
      if (typeof cacheRead.data.updatedAt === "string") cache.updatedAt = cacheRead.data.updatedAt;
      if (cacheVersion < STORE_VERSION) {
        // v2 gate markers did not exist in v1: clear them so the first v2 scan
        // re-judges each session once (necessary to populate v2 fields).
        for (const entry of Object.values(cache.sessions)) {
          const meta = entry?.meta;
          if (!meta || typeof meta !== "object") continue;
          delete meta.aiAt;
          delete meta.aiLastSeq;
          delete meta.aiUserCount;
          delete meta.aiTurnEndKind;
          delete meta.aiDigestBytes;
          delete meta.aiIgnored;
          delete meta.llmError;
        }
        diagnostics.push({ kind: "migrate", message: t("sessions-cache v{0} → v{1}（AI 门控标记已重置，首扫将重新研判）", [cacheVersion, STORE_VERSION]) });
      }
    }
    return { state, cache, diagnostics, repairedState, partialBackup,
      repairedCache: Boolean((cacheRead.error || (cacheRead.data && cacheVersion < STORE_VERSION)) && !cacheWriteBlocked),
      get stateWriteBlocked() { return stateWriteBlocked; }, get cacheWriteBlocked() { return cacheWriteBlocked; },
      get sharedStateChanged() { return stateConflict; }, get sharedCacheChanged() { return cacheConflict; },
    };
  }

  function copyFields(target, raw, projects = normalizeProjects(raw.projects), mini = standalone) {
    // Hand-edited/partially corrupted JSON must never crash the board later:
    // keep only records with the shape the rest of the service assumes.
    target.tasks = taskList(raw.tasks);
    target.ideas = normalizeIdeas(raw.ideas);
    target.projects = projects;
    const projectIds = new Set(target.projects.map((project) => project.id));
    target.externalImportExclusions = normalizeExternalExclusions(raw.externalImportExclusions);
    target.localSources = normalizeConnections(raw.localSources)
      .filter((c) => !c.scope.startsWith("project:") || projectIds.has(c.scope.slice(8)));
    if (isRecord(raw.settings)) {
      target.settings = normalizeAiRoutePair({
        ...DEFAULT_SETTINGS,
        ...normalizeSettingsPatch(raw.settings),
        lastScanAt: raw.settings.lastScanAt || null,
      });
    }
    if (Array.isArray(raw.ignoredSessions)) target.ignoredSessions = normalizeSessionExclusions(raw.ignoredSessions);
    if (Array.isArray(raw.suppressedSessions)) target.suppressedSessions = normalizeSessionExclusions(raw.suppressedSessions);
    if (isRecord(raw.reviewSeen)) target.reviewSeen = normalizeReviewSeen(raw.reviewSeen);
    if (isRecord(raw.reviewDeferred)) target.reviewDeferred = normalizeReviewDeferred(raw.reviewDeferred);
    if (Array.isArray(raw.deletedLog)) target.deletedLog = raw.deletedLog.filter(isRecord);
    if (Array.isArray(raw.workspaces)) target.workspaces = raw.workspaces.filter(isRecord);
    if (Array.isArray(raw.activity)) target.activity = raw.activity.filter(isRecord);
    if (isRecord(raw.scan)) target.scan = normalizeScanState(raw.scan);
    if (Array.isArray(raw.scanHistory)) target.scanHistory = raw.scanHistory.filter((entry) => isRecord(entry) &&
      isRecord(entry.scan) && typeof entry.scan.startedAt === "string").slice(0, 10).map((entry) => ({
      scan: normalizeScanState(entry.scan), createdIds: stringList(entry.createdIds), updatedIds: stringList(entry.updatedIds),
      failures: Array.isArray(entry.failures) ? entry.failures.filter((item) => isRecord(item) && typeof item.id === "string") : [],
    }));
    if (typeof raw.savedAt === "string" && Number.isFinite(Date.parse(raw.savedAt))) target.savedAt = raw.savedAt;
    target.usage = rolloverUsage(raw.usage);
    let lostTaskData = false;
    const modern = modernBoard(raw);
    for (const task of target.tasks) {
      if (normalizeLoadedTask(task, projectIds, modern, mini)) lostTaskData = true;
    }
    if (Array.isArray(raw.recovery)) {
      target.recovery = retainRecovery(raw.recovery.filter(recoverableEntry));
      for (const entry of target.recovery) {
        if (Object.hasOwn(entry, "batchId") && !recoveryBatchId(entry)) delete entry.batchId;
        if (normalizeLoadedTask(entry.task, projectIds, modern, mini)) lostTaskData = true;
        // Missing or malformed provenance on older/portable recovery entries
        // never grants permission to share a source. Preserve only exact peers.
        if (entry.splitSiblings !== undefined) {
          entry.splitSiblings = entry.kind === "delete" && Array.isArray(entry.splitSiblings)
            ? entry.splitSiblings.filter((peer) => isRecord(peer) && typeof peer.id === "string" &&
                peer.id.length > 0 && peer.id.length <= 200 && peer.id !== entry.task.id &&
                typeof peer.createdAt === "string" && Number.isFinite(Date.parse(peer.createdAt)))
                .slice(0, RECOVERY_LIMIT).map(({ id, createdAt }) => ({ id, createdAt }))
            : [];
        }
        if (entry.kind === "merge" && normalizeLoadedTask(entry.beforeTarget, projectIds, modern, mini)) lostTaskData = true;
      }
    }
    return lostTaskData;
  }

  function todayUsage(usage) {
    const current = rolloverUsage(usage);
    return budgetLedger ? budgetLedger.applyFloor(current) : current;
  }

  function saveState(state, { dirtyTasks, dirtyTaskIds, restorePoint, installCopies, releaseRecovery, checkGrant } = {}) {
    if (stateConflict) throw conflict(stateFile);
    if (stateWriteBlocked) throw Object.assign(new Error("state-file-unavailable"), { code: "storage-unavailable" });
    const lastSavedAt = state.savedAt;
    state.version = STORE_VERSION;
    state.savedAt = new Date(Math.max(Date.now(), (Date.parse(state.savedAt) || 0) + 1)).toISOString();
    state.usage = todayUsage(state.usage);
    if (dirtyTasks !== undefined) {
      // These are the detached draft records themselves (safe even for a
      // malformed legacy board with duplicate IDs). The disk snapshot stays complete.
      for (const task of dirtyTasks) truncateTask(task);
    } else if (dirtyTaskIds === undefined) {
      for (const task of state.tasks) truncateTask(task);
    } else if (dirtyTaskIds.size > 0) {
      for (const task of state.tasks) if (dirtyTaskIds.has(task.id)) truncateTask(task);
    }
    // Limit recovery history, never the owner’s durable native session exclusions.
    if (state.deletedLog.length > 50) state.deletedLog = state.deletedLog.slice(-50);
    state.recovery = retainRecovery(state.recovery || []);
    try { writeChecked(stateFile, state, restorePoint, installCopies, releaseRecovery, checkGrant); }
    catch (error) { state.savedAt = lastSavedAt; throw error; }
  }

  function reserveAiBudget(usage, limit, now = Date.now()) {
    if (standalone || stateWriteBlocked) throw budgetStorageError();
    try {
      return writeLease(() => {
        assertBoardCurrent(); // do not spend against another host's edited routing/limits
        return budgetLedger.reserve(rolloverUsage(usage, now), limit);
      });
    } catch (error) { throw budgetStorageError(error); }
  }

  function saveCache(cache) {
    if (standalone) throw new Error("session-cache-disabled");
    if (stateConflict) throw conflict(stateFile);
    if (cacheConflict) throw conflict(cacheFile);
    if (cacheWriteBlocked) throw Object.assign(new Error("cache-file-unavailable"), { code: "cache-unavailable" });
    const lastUpdatedAt = cache.updatedAt;
    cache.version = STORE_VERSION;
    cache.updatedAt = new Date().toISOString();
    try { writeChecked(cacheFile, cache); } catch (error) { cache.updatedAt = lastUpdatedAt; throw error; }
  }

  function readBackup(raw, { native = !standalone, scheduled = false } = {}) {
    if (!isRecord(raw) || raw.version !== STORE_VERSION || !Array.isArray(raw.tasks) || !isRecord(raw.settings)) {
      throw new TypeError(t("请选择当前看板导出的备份文件"));
    }
    // A cold scheduled snapshot reads our own disk. A user-selected backup
    // has no relationship to this installation's pairing ledger.
    if (scheduled && lostPairedDeadline(dir, raw)) throw recoveryConflict();
    // Normal startup tolerates damaged legacy rows. A reviewed replacement
    // must reject them before truncateTask can discard a whole version group.
    function checkDeliveries(task) {
      if (isRecord(task) && Object.hasOwn(task, "deliverySeries") && !validDeliverySeries(task.deliverySeries)) {
        throw new TypeError(t("备份中的交付版本记录无效，请核对原看板后重新导出。"));
      }
    }
    if (raw.recovery !== undefined && (!Array.isArray(raw.recovery) || !raw.recovery.every(recoverableEntry)))
      throw new TypeError(t("备份中的回收站记录无效，请先核对原看板。"));
    for (const entry of raw.recovery || []) {
      checkDeliveries(entry?.task);
      if (entry?.kind === "merge") checkDeliveries(entry.beforeTarget);
    }
    const projects = normalizeProjects(raw.projects);
    if (Object.hasOwn(raw, "ideas") && (!Array.isArray(raw.ideas) || normalizeIdeas(raw.ideas).length !== raw.ideas.length)) {
      throw new TypeError(t("备份中有无效或重复的灵感便签"));
    }
    if (Object.hasOwn(raw, "projects") && (!Array.isArray(raw.projects) || projects.length !== raw.projects.length ||
        raw.projects.some(damagedProject) ||
        projects.some((project, index) => project.workspaceId !== (raw.projects[index].workspaceId || null)))) {
      throw new TypeError(t("备份中有无效项目、重复项目或重复的工作区绑定"));
    }
    const projectIds = new Set(projects.map((project) => project.id));
    if (raw.localSources !== undefined && (!Array.isArray(raw.localSources) ||
        normalizeConnections(raw.localSources).length !== raw.localSources.length ||
        raw.localSources.some((c) => c.scope.startsWith("project:") && !projectIds.has(c.scope.slice(8)))))
      throw new TypeError(t("备份中有无效或重复的本地工具连接"));
    // Normal load tolerates legacy shapes. A confirmed replacement must not
    // silently drop opt-outs just to fit the current format.
    if (Array.isArray(raw.settings.excludeWorkspaces) &&
        new Set(raw.settings.excludeWorkspaces.filter(id => typeof id === "string")).size > WORKSPACE_EXCLUSION_LIMIT) {
      throw new TypeError(t("最多可排除 100 个工作区"));
    }
    if (native && damagedScanScope(raw)) throw new TypeError(t("备份中的会话忽略或工作区排除记录无效，请先核对原看板。"));
    if (raw.localSources?.some(c => Array.isArray(c.ignored) &&
        new Set(c.ignored.filter(validSourceId)).size > SOURCE_IGNORE_LIMIT)) {
      throw new TypeError(t("每个来源最多可忽略 500 个会话。请先核对忽略名单。"));
    }
    const unsafeSources = native && damagedSourceScope(raw);
    // A reviewed restore may salvage previously readable omissions with
    // intake disabled. Never rotate a healthy snapshot out for that salvage.
    if (unsafeSources && (scheduled || unsafeSources.invalid))
      throw new TypeError(t("备份中的本地工具暂停或忽略记录无效，请先核对原看板。"));
    const ids = new Set();
    const linkedRefs = new Set();
    for (const task of raw.tasks) {
      checkDeliveries(task);
      if (!canRecoverTask(task) || ids.has(task.id)) {
        throw new TypeError(t("备份中有无效或重复的任务"));
      }
      if (task.projectId != null && task.projectId !== "" && !projectIds.has(task.projectId)) {
        throw new TypeError(t("备份中的任务关联了缺失的项目"));
      }
      if (task.localFiles !== undefined && (!Array.isArray(task.localFiles) || task.localFiles.length > FILE_LIMIT ||
          !task.localFiles.every(localFileRecord) || new Set(task.localFiles.map((f) => f.id)).size !== task.localFiles.length))
        throw new TypeError(t("文件信息无效或重复"));
      if (task.externalRefs !== undefined) {
        const refs = normalizeRefs(task.externalRefs);
        if (!Array.isArray(task.externalRefs) || refs.length > REF_LIMIT || refs.length !== task.externalRefs.length ||
            refs.some((ref) => linkedRefs.has(sourceKey(ref)))) throw new TypeError(t("备份中有无效或重复的本地会话"));
        for (const ref of refs) linkedRefs.add(sourceKey(ref));
      }
      ids.add(task.id);
    }
    deliveryVersionMap(raw.tasks);
    if (nativeOwnershipConflict(raw.tasks)) {
      throw new TypeError(t("备份中同一 DSH 会话被多张任务卡显式或辅助关联。请在原看板核对并解除重复关联，再重新导出。"));
    }
    const relationCheck = validateRelationGraph(raw.tasks);
    if (!relationCheck.ok) throw new TypeError(relationCheck.error);
    const restored = createEmptyState();
    if (damagedLocks(raw) || copyFields(restored, raw, projects, !native))
      throw new TypeError(t("备份中的任务清单、关联或保护字段无效，请先核对原看板。"));
    if (unsafeSources) restrictSourceScope(restored, unsafeSources);
    if (Object.hasOwn(raw, "recoveryRequired") || (native && missingConsent(raw))) {
      restored.recoveryRequired = "partial";
      suspendReaders(restored);
    }
    restored.scan = emptyScanState();
    return restored;
  }

  function listRestorePoints() {
    try {
      assertPrivateDirs();
      return fs.readdirSync(backupsDir, { withFileTypes: true }).flatMap((entry) => {
        if (!entry.isFile()) return [];
        if (!standalone && entry.name === "before-restore.json") return [{ id: entry.name, at: null, reason: "restore" }];
        const match = /^point-(\d{13})-(reset|restore|merge|sync)-[a-f\d-]{36}\.json$/.exec(entry.name);
        if (standalone && match && (match[2] === "reset" ||
            fs.lstatSync(path.join(backupsDir, entry.name), { throwIfNoEntry: false })?.nlink !== 1)) return [];
        return match ? [{ id: entry.name, at: Number(match[1]), reason: match[2] }] : [];
      }).sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  }

  function inspectRestorePoint(id) {
    if (!listRestorePoints().some((point) => point.id === id)) throw new TypeError(t("找不到该恢复点"));
    const file = path.join(backupsDir, id);
    stamp(file);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1) throw new Error("invalid-restore-point");
      const json = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(fd));
      const state = JSON.parse(json).state;
      const verified = id.endsWith("-" + restorePointFingerprint(json) + ".json");
      // Earlier DSH releases used random UUIDs for reset/restore. Never use
      // that fallback for a modern state just because its digest looks like v4.
      const legacy = !standalone && (id === "before-restore.json" ||
        (/^point-\d{13}-(reset|restore)-[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}\.json$/.test(id) &&
          !modernBoard(state)));
      if (!verified && !legacy) throw new Error("invalid-restore-point");
      return { state, verified };
    } finally { fs.closeSync(fd); }
  }

  function pruneRestorePoints(id, reason) {
    let pruneFailed = false;
    try {
      // Never evict a manual preimage for an unattended transfer. For automatic
      // merges preserve the latest undo point per hour, including this write.
      const automatic = reason === "sync";
      const hours = new Set([Math.floor(Number(id.split("-")[1]) / SYNC_POINT_HOUR)]);
      let kept = 1;
      for (const point of listRestorePoints()) {
        if (point.id === id || !point.at || (point.reason === "sync") !== automatic) continue;
        const hour = Math.floor(point.at / SYNC_POINT_HOUR);
        if (kept < BACKUP_KEEP && (!automatic || !hours.has(hour))) {
          hours.add(hour);
          kept++;
          continue;
        }
        try {
          fs.unlinkSync(path.join(backupsDir, point.id));
        } catch {
          pruneFailed = true;
        }
      }
    } catch {
      pruneFailed = true;
    }
    if (pruneFailed) {
      try { log.warn?.("[super-kanban] could not prune old board restore points"); }
      catch { /* a completed write cannot be rolled back */ }
    }
  }

  return {
    dir,
    stateFile,
    cacheFile,
    budgetFile,
    backupsDir,
    todayUsage,
    reserveAiBudget,
    load,
    // Imports can arrive before the first board write. Recheck the Mini App
    // grant before each allocation, including the decrypted working copy.
    createTransferDir() {
      if (standalone) ensureDirs();
      return fs.mkdtempSync(path.join(standalone ? dir : tmpdir(), "sk-transfer-"));
    },
    assertStateCurrent: assertBoardCurrent,
    assertPrivateDirs,
    // A sidecar operation must see the same board revision as its caller.
    // Only synchronous callbacks can finish before the OS-backed lease closes.
    withBoardLease: writeLease,
    withCurrentBoard: (work, { initialize } = {}) => writeLease(() => {
      assertBoardCurrent();
      if (stateWriteBlocked) throw Object.assign(new Error("state-file-unavailable"), { code: "storage-unavailable" });
      if (initialize) initializeBoard(initialize);
      return work();
    }),
    saveState,
    saveCache,
    readBackup,
    listRestorePoints,
    inspectRestorePoint,
    readRestorePoint: id => inspectRestorePoint(id).state,
    ensureDirs,
    backupCorrupt,
  };
}
