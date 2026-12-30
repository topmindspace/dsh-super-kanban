// A restore replaces board content. It cannot silently enable a reader,
// widen its scope or grant automated imports that the local owner stopped.
import { createHash } from "node:crypto";
import { t } from "./i18n.mjs";
import { WORKSPACE_EXCLUSION_LIMIT } from "./store.mjs";
import { SOURCE_IGNORE_LIMIT, importStart, importTarget, indexDirectory, normalizeExternalExclusions, sameConnection, suppressExternalRefs } from "./source-records.mjs";

export function preserveRestoreConsent(current, restored, workspaces) {
  const saved = restored.settings, local = current.settings;
  saved.initialDays = Math.min(local.initialDays, saved.initialDays);
  saved.scanIntervalSeconds = Math.max(local.scanIntervalSeconds, saved.scanIntervalSeconds);
  saved.maxTasksPerSession = Math.min(local.maxTasksPerSession, saved.maxTasksPerSession);
  if (!local.autoScan) saved.autoScan = false;
  saved.jobReceipts = local.jobReceipts === true && saved.jobReceipts === true;
  if (!local.aiEnabled || saved.aiProvider !== local.aiProvider || saved.aiModel !== local.aiModel) saved.aiEnabled = false;
  // Restoring board content is not approval to spend more on the same route.
  // Automatic mode has no per-scan ceiling besides the daily allowance.
  saved.dailyAiCallLimit = Math.min(saved.dailyAiCallLimit, local.dailyAiCallLimit);
  if (local.aiBudgetMode === "fixed") {
    saved.maxAiCallsPerScan = saved.aiBudgetMode === "fixed"
      ? Math.min(saved.maxAiCallsPerScan, local.maxAiCallsPerScan) : local.maxAiCallsPerScan;
    saved.aiBudgetMode = "fixed";
  }
  const excluded = new Set([...saved.excludeWorkspaces, ...local.excludeWorkspaces]);
  if (excluded.size > WORKSPACE_EXCLUSION_LIMIT) throw new TypeError(t("最多可排除 100 个工作区"));
  saved.excludeWorkspaces = [...excluded];
  // A restored draft may need a destination label. Only locally verified
  // rows can authorize reads, including after another restore or restart.
  const directories = workspaces && new Map(workspaces.map(w => ["ws:" + w.id, indexDirectory(w.path)]));
  const verified = (workspaces ?? current.workspaces).filter(w => !w.displayOnly);
  const known = new Set(verified.map(w => w.id));
  const labels = restored.workspaces.filter(w => w.source === "discovered" && !known.has(w.id))
    .map(w => ({ ...w, displayOnly: true }));
  restored.workspaces = [...verified, ...labels].map(w => ({ ...w, included: !excluded.has(w.id) }));
  restored.ignoredSessions = [...new Set([...restored.ignoredSessions, ...current.ignoredSessions])];
  // A board predating a deleted automatic card cannot authorize recreating
  // that card on the next scan. A backup that actually brings its linked card
  // back can resume tracking, just like restoring the card from the recycle bin.
  const suppressed = new Set(current.suppressedSessions);
  if (suppressed.size) {
    for (const task of restored.tasks) {
      suppressed.delete(task.primarySessionId);
      for (const session of task.sessions || []) suppressed.delete(session?.id);
      if (!suppressed.size) break;
    }
    restored.suppressedSessions = [...new Set([...restored.suppressedSessions, ...suppressed])];
  }
  restored.externalImportExclusions = normalizeExternalExclusions([...current.externalImportExclusions, ...restored.externalImportExclusions]);
  // Older deletes may be represented only by the local undo snapshot.
  const deleted = current.recovery.filter(row => row.kind === "delete").flatMap(row => row.task?.externalRefs || []);
  suppressExternalRefs(restored, deleted);

  const before = targets(current, directories), after = targets(restored, directories);
  for (const [id, group] of after) {
    const old = before.get(id);
    // Only an active local grant can survive the intersection. A conflict
    // here must stay blocked even if the backup omits a destination, but
    // a destination already disabled locally cannot compete on restore.
    const contested = old?.destinations > 1;
    const missing = new Set(old?.connections.flatMap(c => c.ignored));
    for (const c of group.connections) {
      const match = old?.connections.find(row => sameConnection(row, c));
      const live = c.scope.startsWith("ws:") && directories?.get(c.scope) !== c.directory ? null : match;
      if (!live?.autoRefresh) delete c.autoRefresh;
      if (!contested && importStart(live) && importStart(c)) c.autoImportSince = Math.max(importStart(live), importStart(c));
      else { delete c.autoImport; delete c.autoImportSince; }
      if (!live || live.paused || !old.active.has(live) && group.active.has(c)) c.paused = true;
      mergeIgnores(c, match?.ignored || []);
      for (const key of c.ignored) missing.delete(key);
    }
    // Preserve the owning scope where it still exists. Only orphaned decisions
    // need a new home. Duplicating them would make a single unignore ineffective.
    if (missing.size) {
      const owner = group.connections.find(c => !c.paused && importStart(c)) || group.connections[0];
      mergeIgnores(owner, missing);
    }
  }
}

function mergeIgnores(c, ids) {
  const ignored = new Set([...c.ignored, ...ids]);
  if (ignored.size > SOURCE_IGNORE_LIMIT) throw new TypeError(t("每个来源最多可忽略 500 个会话。请先核对忽略名单。"));
  c.ignored = [...ignored];
}

function targets(state, directories) {
  const groups = new Map(), excluded = new Set(state.settings.excludeWorkspaces);
  const projects = new Set(state.projects.filter(p => !p.archived && !excluded.has(p.workspaceId)).map(p => "project:" + p.id));
  for (const c of state.localSources) {
    const id = importTarget(c);
    const group = groups.get(id) || { connections: [], active: new Set(), destinations: 0 };
    group.connections.push(c);
    // An unavailable registry reserves possible conflicts but cannot verify
    // the workspace grant itself.
    if (c.scope.startsWith("ws:") ? !excluded.has(c.scope.slice(3)) &&
        (!directories || directories.get(c.scope) === c.directory) : projects.has(c.scope)) {
      group.active.add(c);
      if (!c.paused && importStart(c)) group.destinations++;
    }
    groups.set(id, group);
  }
  return groups;
}

// Board revision and file bytes do not cover the live DSH registry. Bind
// effective tool grants, including destinations and cross-scope opt-outs,
// without invalidating a preview for unrelated registry metadata.
export function restoreConsentHash(current, restored) {
  const workspaceGrant = c => c.scope.startsWith("ws:");
  if (!restored.localSources.length ||
      (!restored.localSources.some(workspaceGrant) && !current.localSources.some(workspaceGrant))) return undefined;
  return createHash("sha256").update(JSON.stringify(restored.localSources.map(c =>
    [c.scope, c.directory, c.tool, !!c.paused, !!c.autoRefresh, importStart(c), c.ignored]))).digest("hex");
}

export function restoreConsentSummary(state) {
  const { autoScan, aiEnabled, initialDays, scanIntervalSeconds, maxTasksPerSession, dailyAiCallLimit, excludeWorkspaces } = state.settings;
  return { autoScan, aiEnabled, initialDays, scanIntervalSeconds, maxTasksPerSession, dailyAiCallLimit,
    excludedWorkspaces: excludeWorkspaces.length, ignoredSessions: state.ignoredSessions.length,
    sourceIgnores: state.localSources.reduce((n, c) => n + c.ignored.length, 0),
    autoImports: state.localSources.filter(c => !c.paused && importStart(c)).length,
    paused: state.localSources.filter(c => c.paused).length };
}
