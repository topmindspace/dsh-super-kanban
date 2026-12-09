import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { t } from "./i18n.mjs";
import { badRequest, conflict, notFound } from "./http.mjs";
import { TEXT_LIMITS } from "./store.mjs";
import {
  SOURCE_LIMIT,
  LOCAL_TOOLS,
  validDirectory,
  validSourceId,
  sourceKey,
  REF_LIMIT,
  FILE_LIMIT,
  localFileRecord,
  normalizeSourceScanIssues,
} from "./source-records.mjs";

const PROJECT_NAME_LIMIT = TEXT_LIMITS.projectName;

export function sameConnection(a, b) {
  return a.scope === b.scope && a.directory === b.directory && a.tool === b.tool;
}

export function connectionId(key) {
  return JSON.stringify([key.scope, key.tool, key.directory]);
}

/**
 * Own local-tool source connections, discovery, preview/pagination caches,
 * background auto-refresh and the `source.*` command handlers.
 */
export function createLocalSourceController({
  getState,
  isStopped,
  isStateWriteBlocked,
  localPreview,
  boardWorkspaces,
  workspaceFromPayload,
  projectAssignment,
  defaultProjectForWorkspace,
  updateProject,
  requireTask,
  checkRevision,
  touchTask,
  commitState,
  createTask,
}) {
  const previews = new Map();
  const activityTokens = new Map();
  let previewBusy = false;
  let sourceGeneration = 0;
  let pendingManualSource = null;
  let pendingAutoSource = null;
  const refreshStatus = new Map();
  let backgroundBusy = false;
  const suggestions = new Map();
  const pendingSuggestions = new Map();
  const matchCache = new Map();
  const pendingMatches = new Map();
  const activityIndex = new Map();
  const activityJobs = new Map();
  let activeActivityReads = 0;

  function validateSourceDirectory(scope, input) {
    if (!validDirectory(input)) throw badRequest(t("请选择工具并填写绝对目录"));
    const directory = path.resolve(input);
    if (typeof scope !== "string") throw badRequest(t("请选择可用项目"));
    if (scope.startsWith("project:") && scope.length > 8) projectAssignment(scope.slice(8));
    else {
      const workspace = scope.startsWith("ws:") && workspaceFromPayload({ workspaceId: scope.slice(3) });
      if (!workspace || workspace.included === false || !validDirectory(workspace.path) || path.resolve(workspace.path) !== directory) {
        throw badRequest(t("目录与工作区不匹配"));
      }
    }
    return directory;
  }

  function localScope({ scope, tool, directory }) {
    if (!LOCAL_TOOLS.includes(tool)) throw badRequest(t("请选择工具并填写绝对目录"));
    return { scope, tool, directory: validateSourceDirectory(scope, directory) };
  }

  function withinScope(task, scope) {
    return scope.startsWith("ws:") ? task.workspaceId === scope.slice(3) : task.projectId === scope.slice(8);
  }

  function getConnection(key) {
    const connection = getState().localSources.find((c) => sameConnection(c, key));
    if (!connection) throw conflict(t("来源连接已断开"));
    return connection;
  }

  const sourceReadReasons = new WeakMap();
  function sourceError(error) {
    let reason = error?.message;
    let safe;
    switch (reason) {
      case "missing": safe = notFound(t("未找到此工具的本机会话索引")); break;
      case "accounts": safe = badRequest(t("此索引含多个账号，无法确认当前账号的会话范围")); break;
      case "permission": safe = badRequest(t("无法读取索引，请检查 DSH 对工具数据目录的读取权限")); break;
      case "locked": safe = conflict(t("工具正在写入索引，请稍后刷新")); break;
      case "timeout": safe = conflict(t("读取超过 8 秒，请重试或直接选择项目目录")); break;
      default: reason = "unreadable"; safe = badRequest(t("无法读取此版本的本地索引，请检查版本或访问权限"));
    }
    sourceReadReasons.set(safe, reason);
    return safe;
  }

  async function readSource(input) {
    try { return await localPreview(input); }
    catch (error) { throw sourceError(error); }
  }

  function sourceUpdates(key, rows, activeOnly = false) {
    const byId = new Map(rows.map((row) => [sourceKey(row), row]));
    const updates = new Map();
    for (const task of getState().tasks) {
      if (!withinScope(task, key.scope) || (activeOnly && task.archived)) continue;
      for (const ref of task.externalRefs || []) {
        const next = byId.get(sourceKey(ref));
        if (ref.directory !== key.directory || !next || next.at < ref.at ||
            (ref.title === next.title && ref.at === next.at)) continue;
        if (!updates.has(task.id)) updates.set(task.id, new Map());
        updates.get(task.id).set(sourceKey(ref), next);
      }
    }
    return updates;
  }

  function applySourceUpdates(updates) {
    for (const task of getState().tasks) {
      const changes = updates.get(task.id);
      if (!changes) continue;
      const lockedTitle = Array.isArray(task.lockedFields) && task.lockedFields.includes("title");
      for (const ref of task.externalRefs) {
        const next = changes.get(sourceKey(ref));
        if (!next) continue;
        const oldTitle = ref.title;
        ref.title = next.title;
        ref.at = next.at;
        task.lastActivityAt = Math.max(task.lastActivityAt || 0, next.at);
        // Only upgrade machine-generated placeholder titles (e.g. "Claude Code · a1b2c3d4"); never overwrite real task titles.
        if (!lockedTitle && next.title && next.title !== oldTitle) {
          const isPlaceholder = /^(?:Codex|OpenCode|Claude Code|WorkBuddy|Antigravity)\s*·\s*[a-f0-9]{6,}$/i.test(task.title || "");
          if (isPlaceholder) {
            task.title = next.title.slice(0, TEXT_LIMITS.title);
          }
        }
      }
      touchTask(task);
    }
  }

  // An automatic board scan and the standalone timer share both consent and
  // cooldown. Explicit, user-requested scans may refresh unpaused sources now.
  const nextRefreshAt = (key) => refreshStatus.get(connectionId(key))?.next || 0;
  const dueForAutoRefresh = (connection, now = Date.now()) =>
    connection?.autoRefresh === true && !connection.paused && nextRefreshAt(connection) <= now;

  // Timer and board scans read the same linked IDs and recheck ownership after I/O.
  async function refreshConnection(key, { generation, signal, automatic }) {
    const job = pendingAutoSource = { key, automatic, cancelled: false };
    const id = connectionId(key);
    const halt = () => {
      const connection = getState().localSources.find((c) => sameConnection(c, key));
      // Consent may be revoked, or a manual refresh may have completed while
      // this read was in flight. This is an intentional skip, not a scan error.
      if (automatic && !dueForAutoRefresh(connection)) return { status: "skipped", updated: [] };
      if (isStopped() || isStateWriteBlocked() || signal?.aborted) return { status: "deferred", reason: "unavailable", updated: [] };
      if (job.cancelled || generation !== sourceGeneration || !connection || connection.paused) {
        return { status: "deferred", reason: "changed", updated: [] };
      }
      return null;
    };
    try {
      let halted = halt();
      if (halted) return halted;
      localScope(key);
      const ids = new Set();
      for (const task of getState().tasks) {
        if (task.archived || !withinScope(task, key.scope)) continue;
        for (const ref of task.externalRefs || []) {
          if (ref.tool === key.tool && ref.directory === key.directory) ids.add(ref.nativeId);
        }
      }
      const rows = ids.size ? (await readSource({ tool: key.tool, directory: key.directory, ids: [...ids] })).rows : [];
      halted = halt();
      if (halted) return halted;
      localScope(key);
      const updates = sourceUpdates(key, rows, true);
      if (updates.size) commitState(() => applySourceUpdates(updates), "task");
      refreshStatus.set(id, { at: Date.now(), next: Date.now() + 300000 });
      return { status: "complete", updated: [...updates.keys()] };
    } catch (error) {
      const halted = halt();
      if (halted) return halted;
      // Only readSource's localized, whitelisted errors may reach source metadata.
      const readReason = sourceReadReasons.get(error);
      refreshStatus.set(id, { at: refreshStatus.get(id)?.at, error: readReason ? error.message : t("任务更新未应用"),
        next: Date.now() + 900000 });
      return { status: "failed", reason: readReason || "update-failed", updated: [] };
    } finally { pendingAutoSource = null; }
  }

  async function refreshConnectedForScan(workspaceId = null, signal, { automatic = false } = {}) {
    matchCache.clear();
    const state = getState();
    const projects = new Set(state.projects.filter((p) => !p.archived && (!workspaceId || p.workspaceId === workspaceId))
      .map((p) => "project:" + p.id));
    const now = Date.now();
    const targets = state.localSources.filter((c) => (automatic ? dueForAutoRefresh(c, now) : !c.paused) &&
      (c.scope.startsWith("project:") ? projects.has(c.scope) : !workspaceId || c.scope === "ws:" + workspaceId));
    if (!targets.length) return { updated: [], issues: [] };
    for (const key of targets) invalidateActivity(key);
    const unavailable = isStopped() || isStateWriteBlocked() || signal?.aborted;
    if (unavailable || backgroundBusy || previewBusy) {
      const reason = unavailable ? "unavailable" : "busy";
      return { updated: [], issues: normalizeSourceScanIssues(targets.map(({ tool }) => ({ tool, status: "deferred", reason }))) };
    }
    const generation = sourceGeneration;
    const updated = new Set();
    const issues = [];
    backgroundBusy = true;
    try {
      for (const key of targets) {
        const result = await refreshConnection(key, { generation, signal, automatic });
        for (const id of result.updated) updated.add(id);
        if (result.status === "failed" || result.status === "deferred") {
          issues.push({ tool: key.tool, status: result.status, reason: result.reason });
        }
      }
    } finally { backgroundBusy = false; }
    return { updated: [...updated], issues: normalizeSourceScanIssues(issues) };
  }

  async function refreshNextSource() {
    if (backgroundBusy || previewBusy || isStopped() || isStateWriteBlocked()) return;
    const now = Date.now();
    const eligible = getState().localSources.filter((c) => dueForAutoRefresh(c, now));
    const key = eligible.sort((a, b) => nextRefreshAt(a) - nextRefreshAt(b))[0];
    if (!key) return;
    backgroundBusy = true;
    try { await refreshConnection(key, { generation: sourceGeneration, automatic: true }); }
    finally { backgroundBusy = false; }
  }

  function verifyProjectDirectory(scope, directory) {
    const projectDirectory = validateSourceDirectory(scope, directory);
    if (scope.startsWith("project:")) {
      const state = getState();
      const project = state.projects.find((item) => "project:" + item.id === scope);
      const workspace = project.workspaceId && workspaceFromPayload({ workspaceId: project.workspaceId });
      const bound = workspace?.included !== false && validDirectory(workspace?.path) && path.resolve(workspace.path) === projectDirectory;
      if (!bound && !state.localSources.some((c) => c.scope === scope && c.directory === projectDirectory)) {
        throw badRequest(t("目录与工作区不匹配"));
      }
    }
    return projectDirectory;
  }

  async function suggestSources(scope, directory, job) {
    const candidates = LOCAL_TOOLS.filter((tool) => !getState().localSources.some((c) => sameConnection(c, { scope, tool, directory })));
    const results = await Promise.all(candidates.map(async (tool) => {
      try {
        const result = await localPreview({ tool, directory, matchOnly: true });
        return { tool, matched: result.matched === true };
      } catch (error) {
        return { tool, error: error.message === "missing" ? null : sourceError(error).message };
      }
    }));
    if (isStopped() || job.cancelled) throw conflict(t("项目已变化，请重新选择目标"));
    verifyProjectDirectory(scope, directory);
    const tools = results.filter((r) => r.matched).map((r) => r.tool);
    const errors = results.filter((r) => r.error);
    const token = randomUUID();
    const record = { scope, directory, tools, errors, token, expires: Date.now() + 300000 };
    if (suggestions.size >= 64) suggestions.delete(suggestions.keys().next().value);
    suggestions.set(token, record);
    return record;
  }

  async function matchDirectories(directories, refresh = false) {
    const key = JSON.stringify(directories);
    if (refresh) matchCache.delete(key);
    const cached = matchCache.get(key);
    if (cached?.expires > Date.now()) return cached.results;
    if (pendingMatches.has(key)) return pendingMatches.get(key);
    if (pendingMatches.size >= 2) throw conflict(t("正在读取本地会话，请稍后重试"));
    const generation = sourceGeneration;
    const job = Promise.all(LOCAL_TOOLS.map(async (tool) => {
      try {
        const result = await localPreview({ tool, matchDirectories: directories });
        return { tool, directories: new Set(result.directories) };
      } catch (error) {
        return { tool, error: error.message === "missing" ? null : sourceError(error).message };
      }
    }));
    pendingMatches.set(key, job);
    try {
      const results = await job;
      if (generation !== sourceGeneration || isStopped()) throw conflict(t("项目已变化，请重新选择目标"));
      if (matchCache.size >= 16) matchCache.delete(matchCache.keys().next().value);
      matchCache.set(key, { results, expires: Date.now() + 300000 });
      return results;
    } finally { if (pendingMatches.get(key) === job) pendingMatches.delete(key); }
  }

  function requestedTools(payload) {
    const tools = payload.tools === undefined ? [payload.tool] : payload.tools;
    if (!Array.isArray(tools) || !tools.length || tools.length > LOCAL_TOOLS.length ||
        !tools.every((tool) => LOCAL_TOOLS.includes(tool))) throw badRequest(t("请选择工具并填写绝对目录"));
    return [...new Set(tools)];
  }

  function storeSourcePreview(key, rows, activity = false) {
    const token = randomUUID();
    const now = Date.now();
    const pool = activity ? activityTokens : previews;
    for (const [id, entry] of pool) if (entry.expires <= now) pool.delete(id);
    if (pool.size >= 64) pool.delete(pool.keys().next().value);
    pool.set(token, { ...key, expires: now + 10 * 60000, rows, activity });
    return token;
  }

  function invalidateActivity(key) {
    const id = connectionId(key);
    activityIndex.delete(id);
    activityJobs.delete(id);
  }

  function recentSourceActivity(key) {
    const id = connectionId(key);
    const cached = activityIndex.get(id);
    if (cached?.until > Date.now()) return cached.result;
    if (activityJobs.has(id)) return activityJobs.get(id);
    if (activeActivityReads >= 10) return { error: t("正在读取本地会话，请稍后重试") };
    const generation = sourceGeneration;
    const { ignored } = getConnection(key);
    const input = ignored.length ? { ...key, page: { filter: "all", offset: 0, ignored } } : key;
    activeActivityReads++;
    const read = readSource(input).then(({ rows, more }) => {
      if (isStopped() || generation !== sourceGeneration || activityJobs.get(id) !== read) return { cancelled: true };
      const result = { rows, more };
      if (activityIndex.size >= 100) activityIndex.delete(activityIndex.keys().next().value);
      activityIndex.set(id, { result, until: Date.now() + 60000 });
      return result;
    }, (error) => ({ error: error.message })).finally(() => {
      activeActivityReads--;
      if (activityJobs.get(id) === read) activityJobs.delete(id);
    });
    activityJobs.set(id, read);
    return read;
  }

  const commands = {
    async "source.activity"({ scope, refresh }) {
      if (typeof scope !== "string") throw badRequest(t("请选择可用项目"));
      if (scope.startsWith("project:") && scope.length > 8) projectAssignment(scope.slice(8));
      else if (!scope.startsWith("ws:") || scope.length <= 3 || !boardWorkspaces().some((w) => w.id === scope.slice(3) && w.included !== false)) {
        throw badRequest(t("请选择可用项目"));
      }
      const connections = getState().localSources.filter((c) => c.scope === scope && !c.paused);
      const generation = sourceGeneration;
      const keys = connections.slice(0, 10).map(({ tool, directory }) => ({ scope, tool, directory }));
      if (refresh === true) for (const key of keys) invalidateActivity(key);
      const results = await Promise.all(keys.map(async (key) => {
        try { return { key, result: await recentSourceActivity(localScope(key)) }; }
        catch (error) { return { key, result: { error: error.message } }; }
      }));
      if (isStopped() || generation !== sourceGeneration) throw conflict(t("项目已变化，请重新选择目标"));

      const rows = new Map();
      const errors = [];
      let truncated = connections.length > keys.length;
      for (const { key, result } of results) {
        const current = getState().localSources.find((c) => sameConnection(c, key));
        if (!current || current.paused || result.cancelled) continue;
        if (result.error) { errors.push({ tool: key.tool, directory: key.directory, error: result.error }); continue; }
        try { localScope(current); } catch { continue; }
        const ignored = new Set(current.ignored);
        for (const row of result.rows) {
          if (ignored.has(row.nativeId)) continue;
          const id = sourceKey(row);
          if (!rows.has(id) || rows.get(id).row.at < row.at) rows.set(id, { key, row });
        }
        truncated ||= result.more;
      }
      const ordered = [...rows.values()].sort((a, b) => b.row.at - a.row.at || sourceKey(a.row).localeCompare(sourceKey(b.row)));
      const visible = ordered.slice(0, 6);
      const tokens = new Map();
      for (const key of new Set(visible.map((entry) => entry.key))) {
        tokens.set(key, storeSourcePreview(key, visible.filter((r) => r.key === key).map((r) => r.row), true));
      }
      return {
        rows: visible.map(({ key, row }) => ({ ...row, token: tokens.get(key) })),
        more: truncated || ordered.length > visible.length,
        errors,
      };
    },

    async "source.matches"({ targets, refresh }) {
      if (!Array.isArray(targets) || !targets.length || targets.length > SOURCE_LIMIT) {
        throw badRequest(t("请选择可用项目"));
      }
      const entries = targets.map((item) => ({
        scope: item?.scope,
        directory: verifyProjectDirectory(item?.scope, item?.directory),
      }));
      const results = await matchDirectories([...new Set(entries.map((item) => item.directory))].sort(), refresh === true);
      const matches = [];
      for (const { scope, directory } of entries) {
        verifyProjectDirectory(scope, directory);
        const tools = results.filter((r) => r.directories?.has(directory) &&
          !getState().localSources.some((c) => sameConnection(c, { scope, directory, tool: r.tool }))).map((r) => r.tool);
        if (tools.length) matches.push({ scope, directory, tools });
      }
      return { matches, errors: results.filter((r) => r.error) };
    },

    async "source.suggest"(payload) {
      const scope = payload.scope;
      const directory = verifyProjectDirectory(scope, payload.directory);
      const key = JSON.stringify([scope, directory]);
      const cached = [...suggestions.values()].findLast((r) => r.scope === scope && r.directory === directory && r.expires > Date.now());
      if (cached && !payload.refresh) {
        const available = cached.tools.filter((tool) => !getState().localSources.some((c) => sameConnection(c, { scope, directory, tool })));
        return { ...cached, tools: available };
      }
      if (pendingSuggestions.has(key)) return pendingSuggestions.get(key).promise;
      if (pendingSuggestions.size >= 2) throw conflict(t("正在读取本地会话，请稍后重试"));
      const job = { scope, directory, cancelled: false };
      job.promise = suggestSources(scope, directory, job);
      pendingSuggestions.set(key, job);
      try { return await job.promise; }
      finally { pendingSuggestions.delete(key); }
    },

    "source.connectSuggested"(payload) {
      const state = getState();
      const record = suggestions.get(payload.token);
      if (!record || record.expires <= Date.now()) throw conflict(t("预览已过期，请刷新来源"));
      const { scope, directory } = record;
      verifyProjectDirectory(scope, directory);
      if (!Array.isArray(payload.tools) || !payload.tools.length || payload.tools.length > LOCAL_TOOLS.length ||
          !payload.tools.every((tool) => record.tools.includes(tool))) throw badRequest(t("请选择有效操作"));
      const selected = [...new Set(payload.tools)].map((tool) => ({ scope, tool, directory }));
      const added = selected.filter((key) => !state.localSources.some((c) => sameConnection(c, key)));
      if (state.localSources.length + added.length > 100) throw badRequest(t("本地来源连接已达上限"));
      const enableAuto = payload.autoRefresh === true;
      for (const key of added) state.localSources.push({ ...key, ignored: [], ...(enableAuto ? { autoRefresh: true } : {}) });
      return { scope, directory, tools: selected.map((c) => c.tool) };
    },

    async "source.directories"(payload) {
      const tools = requestedTools(payload);
      if (previewBusy) throw conflict(t("正在读取本地会话，请稍后重试"));
      previewBusy = true;
      try {
        if (!payload.tools) return await readSource({ tool: tools[0], discover: true });
        const results = await Promise.allSettled(tools.map((tool) => readSource({ tool, discover: true })));
        const merged = new Map();
        const errors = [];
        let more = false;
        for (const [i, result] of results.entries()) {
          const tool = tools[i];
          if (result.status === "rejected") { errors.push({ tool, error: result.reason.message }); continue; }
          more ||= result.value.more;
          for (const { directory, at } of result.value.directories) {
            const row = merged.get(directory) || { directory, at, tools: [] };
            row.at = Math.max(row.at, at);
            row.tools.push(tool);
            merged.set(directory, row);
          }
        }
        const rows = [...merged.values()].sort((a, b) => b.at - a.at || a.directory.localeCompare(b.directory));
        return { directories: rows.slice(0, SOURCE_LIMIT), more: more || rows.length > SOURCE_LIMIT, errors };
      } finally { previewBusy = false; }
    },

    async "source.preview"(payload) {
      const tools = requestedTools(payload);
      payload = { ...payload, tool: tools[0] };
      const importing = payload.scope === "new";
      let key;
      if (importing) {
        if (!validDirectory(payload.directory) ||
            typeof payload.requestId !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(payload.requestId) ||
            typeof payload.name !== "string" || !payload.name.trim() || payload.name.trim().length > PROJECT_NAME_LIMIT) {
          throw badRequest(t("请填写有效的项目名称和绝对目录"));
        }
        key = { scope: "project:p_" + payload.requestId.toLowerCase(), tool: payload.tool, directory: path.resolve(payload.directory) };
      } else key = localScope(payload);
      const keys = tools.map((tool) => ({ ...key, tool }));
      if (payload.existingOnly === true) keys.forEach(getConnection);
      if (previewBusy) throw conflict(t("正在读取本地会话，请稍后重试"));
      previewBusy = true;
      const generation = sourceGeneration;
      const job = pendingManualSource = { keys, cancelled: false };
      try {
        const ignoredFor = () => getState().localSources.find((item) => sameConnection(item, key))?.ignored || [];
        const ignored = ignoredFor();
        const firstPage = ignored.length ? { ...key, page: { filter: "all", ignored } } : key;
        const reads = await Promise.allSettled(keys.map((item, index) =>
          readSource(index === 0 ? firstPage : { ...item, matchOnly: true })));
        for (const [index, read] of reads.entries()) {
          if (read.status === "rejected") {
            if (keys.length > 1) read.reason.message = keys[index].tool + " · " + read.reason.message;
            throw read.reason;
          }
        }
        const result = reads[0].value;
        if (isStopped() || job.cancelled || generation !== sourceGeneration) throw conflict(t("连接未生效，请重新预览"));
        if (JSON.stringify(ignored) !== JSON.stringify(ignoredFor())) throw conflict(t("会话列表已变化，请重新查看此页"));
        const state = getState();
        const added = keys.filter((item) => !state.localSources.some((c) => sameConnection(c, item)));
        const project = importing && state.projects.find((p) => key.scope === "project:" + p.id);
        if (!importing || project) localScope(key);
        if (project && added.length) throw conflict(t("项目已变化，请重新选择目标"));
        if (state.localSources.length + added.length > 100) throw badRequest(t("本地来源连接已达上限"));
        const updates = sourceUpdates(key, result.rows);
        const enableAuto = payload.autoRefresh === true;
        if (added.length || updates.size) commitState(() => {
          const currentState = getState();
          if (importing && !project) {
            currentState.projects.push(updateProject({
              id: key.scope.slice(8), name: "", notes: "", dueDate: null,
              workspaceId: null, archived: false,
            }, { name: payload.name.trim() }));
          }
          for (const item of added) currentState.localSources.push({ ...item, ignored: [], ...(enableAuto ? { autoRefresh: true } : {}) });
          applySourceUpdates(updates);
        }, updates.size ? "task" : "settings");
        for (const item of keys) {
          if (pendingAutoSource && sameConnection(pendingAutoSource.key, item)) pendingAutoSource.cancelled = true;
          refreshStatus.set(connectionId(item), { at: Date.now(), next: Date.now() + 300000 });
          invalidateActivity(item);
        }
        const token = storeSourcePreview(key, result.rows);
        return { ...result, tools, scope: key.scope, directory: key.directory, token };
      } finally { previewBusy = false; pendingManualSource = null; }
    },

    async "source.list"(payload) {
      const key = localScope(payload);
      const { ignored } = getConnection(key);
      const { filter = "all", allTime = false, offset = 0, query = "" } = payload;
      if (!["all", "new", "linked", "ignored"].includes(filter) || typeof allTime !== "boolean" ||
          !Number.isSafeInteger(offset) || offset < 0 || offset > 10_000 || offset % SOURCE_LIMIT !== 0 || typeof query !== "string" || query.length > 160) {
        throw badRequest(t("本地会话筛选无效"));
      }
      if (previewBusy) throw conflict(t("正在读取本地会话，请稍后重试"));
      const ownedIds = () => filter === "linked" || filter === "new"
        ? [...new Set(getState().tasks.flatMap((task) => (task.externalRefs || []).filter((ref) => ref.tool === key.tool).map((ref) => ref.nativeId)))].sort()
        : [];
      const owned = ownedIds();
      previewBusy = true;
      const generation = sourceGeneration;
      const job = pendingManualSource = { keys: [key], cancelled: false };
      try {
        let result;
        if (filter === "ignored") {
          const found = ignored.length ? await readSource({ ...key, ids: ignored }).catch(() => ({ rows: [] })) : { rows: [] };
          const byId = new Map(found.rows.map((row) => [row.nativeId, row]));
          const term = query.trim().toLowerCase();
          const rows = ignored.slice().reverse().map((nativeId) => byId.get(nativeId) || { nativeId });
          const matching = rows.filter((row) => `${row.title || ""} ${row.nativeId}`.toLowerCase().includes(term));
          result = { rows: matching.slice(offset, offset + SOURCE_LIMIT), more: matching.length > offset + SOURCE_LIMIT };
        } else {
          result = await readSource({ ...key, page: { allTime, offset, query: query.trim(), filter, owned, ignored } });
        }
        if (isStopped() || job.cancelled || generation !== sourceGeneration) throw conflict(t("连接未生效，请重新预览"));
        if (JSON.stringify(ignored) !== JSON.stringify(getConnection(key).ignored) ||
            JSON.stringify(owned) !== JSON.stringify(ownedIds())) {
          throw conflict(t("会话列表已变化，请重新查看此页"));
        }
        return { ...result, offset, filter, token: filter === "ignored" ? null : storeSourcePreview(key, result.rows) };
      } finally { previewBusy = false; pendingManualSource = null; }
    },

    "source.restoreIgnored"(payload) {
      const connection = getConnection(localScope(payload));
      connection.ignored = connection.ignored.filter((id) => id !== payload.nativeId);
      invalidateActivity(connection);
      return { ignored: false };
    },

    "source.pause"(payload) {
      if (typeof payload.paused !== "boolean") throw badRequest(t("请选择有效操作"));
      const key = localScope(payload);
      const connection = getConnection(key);
      if (payload.paused) connection.paused = true;
      else delete connection.paused;
      return { paused: connection.paused === true, _key: key };
    },

    "source.autoRefresh"(payload) {
      if (typeof payload.enabled !== "boolean") throw badRequest(t("请选择有效操作"));
      const key = localScope(payload);
      const connection = getConnection(key);
      if (payload.enabled) connection.autoRefresh = true;
      else delete connection.autoRefresh;
      return { enabled: connection.autoRefresh === true, _key: key };
    },

    "source.disconnect"(payload) {
      const normalized = validDirectory(payload.directory)
        ? { ...payload, directory: path.resolve(payload.directory) }
        : payload;
      const connection = getConnection(normalized);
      if (Object.hasOwn(payload, "expectedIgnored")) {
        const seen = payload.expectedIgnored, current = connection.ignored;
        if (!Array.isArray(seen) || seen.length > 500 || !seen.every(validSourceId)) {
          throw badRequest(t("忽略记录无效，请重新核对。"));
        }
        if (seen.length !== current.length || seen.some((id, index) => id !== current[index])) {
          throw Object.assign(new Error(t("此连接的忽略记录已变化，尚未断开。请重新核对。")), { code: "revision-conflict" });
        }
      }
      const state = getState();
      state.localSources = state.localSources.filter((c) => c !== connection);
      return { disconnected: true, _key: { scope: connection.scope, tool: connection.tool, directory: connection.directory } };
    },

    "source.apply"(payload) {
      const state = getState();
      const preview = previews.get(payload.token) || activityTokens.get(payload.token);
      if (!preview || preview.expires < Date.now()) throw conflict(t("预览已过期，请刷新来源"));
      localScope(preview);
      const connection = getConnection(preview);
      const ref = preview.rows.find((row) => row.nativeId === payload.nativeId);
      if (!ref) throw badRequest(t("请选择预览中的会话"));
      const linked = state.tasks.find((task) => task.externalRefs?.some((r) => sourceKey(r) === sourceKey(ref)));
      if (payload.action === "ignore" || payload.action === "unignore") {
        if (linked && payload.action === "ignore") throw conflict(t("该会话已关联任务，请刷新来源"));
        connection.ignored = connection.ignored.filter((id) => id !== ref.nativeId);
        if (payload.action === "ignore") connection.ignored = [...connection.ignored, ref.nativeId].slice(-500);
        invalidateActivity(connection);
        return { ignored: payload.action === "ignore" };
      }
      if (!["create", "link"].includes(payload.action)) throw badRequest(t("请选择有效操作"));
      if ((preview.activity && connection.paused) || connection.ignored.includes(ref.nativeId)) {
        throw conflict(t("来源已变化，请刷新来源"));
      }
      if (linked) {
        if (linked.archived) throw conflict(t("该会话已关联归档任务「{0}」，请先恢复或解除关联", [linked.title]));
        if ((payload.action === "create" || payload.id === linked.id) && withinScope(linked, preview.scope)) return linked;
        throw conflict(t("该会话已关联其他任务"));
      }
      let task;
      if (payload.action === "link") {
        task = requireTask(payload);
        checkRevision(task, payload.expectedUpdatedAt);
        if (task.archived || !withinScope(task, preview.scope)) throw badRequest(t("请选择当前项目的活动任务"));
      } else {
        const project = state.projects.find((item) => "project:" + item.id === preview.scope);
        const boundWorkspace = project?.workspaceId && workspaceFromPayload({ workspaceId: project.workspaceId });
        const workspaceId = preview.scope.startsWith("ws:") ? preview.scope.slice(3)
          : boundWorkspace?.included !== false && validDirectory(boundWorkspace?.path) && path.resolve(boundWorkspace.path) === ref.directory ? boundWorkspace.id : null;
        const projectId = preview.scope.startsWith("project:") ? preview.scope.slice(8) : defaultProjectForWorkspace(workspaceId)?.id;
        task = createTask({ title: ref.title, workspaceId, projectId });
        task.lastActivityAt = ref.at;
      }
      if (payload.action === "link" && !task.externalRefs?.length && !task.localFiles?.length) task.hasDshSource = true;
      if ((task.externalRefs?.length || 0) >= REF_LIMIT) throw badRequest(t("此任务的本地会话已达上限"));
      task.externalRefs = [...(task.externalRefs || []), ref];
      if (task.origin === "auto") task.origin = "auto+edited";
      task.lastActivityAt = Math.max(task.lastActivityAt || 0, ref.at);
      connection.ignored = connection.ignored.filter((id) => id !== ref.nativeId);
      touchTask(task);
      return task;
    },

    "source.attachFile"(payload) {
      const task = requireTask(payload);
      const ref = task.externalRefs?.find((r) => r.nativeId === payload.nativeId && r.tool === payload.tool);
      if (!ref || task.archived) throw badRequest(t("请先关联此会话并恢复任务"));
      const file = localFileRecord({
        id: "file", tool: ref.tool, nativeId: ref.nativeId, sessionTitle: ref.title,
        name: payload.name, size: payload.size, modified: payload.modified, excerpt: payload.excerpt,
      });
      if (!file) throw badRequest(t("文件凭据无效或重复"));
      file.id = "lf_" + createHash("sha256").update(JSON.stringify([ref.tool, ref.nativeId, file.name, file.size, file.modified, file.excerpt])).digest("hex").slice(0, 32);
      if (task.localFiles?.some((f) => f.id === file.id)) return { id: file.id };
      checkRevision(task, payload.expectedUpdatedAt);
      if ((task.localFiles?.length || 0) >= FILE_LIMIT) throw badRequest(t("每项任务最多保存 12 份文件凭据"));
      task.localFiles = [...(task.localFiles || []), file];
      touchTask(task);
      return { id: file.id };
    },

    "source.removeFile"(payload) {
      const task = requireTask(payload);
      if (task.localFiles?.some((f) => f.id === payload.fileId)) {
        checkRevision(task, payload.expectedUpdatedAt);
        task.localFiles = task.localFiles.filter((f) => f.id !== payload.fileId);
        touchTask(task);
      }
      return { removed: true };
    },

    "source.unlink"(payload) {
      const task = requireTask(payload);
      const refs = (task.externalRefs || []).filter((ref) => ref.tool !== payload.tool || ref.nativeId !== payload.nativeId);
      if (refs.length === (task.externalRefs?.length || 0)) return task;
      checkRevision(task, payload.expectedUpdatedAt);
      task.externalRefs = refs;
      touchTask(task);
      return task;
    },
  };

  function onCommandSettled(op, payload, connKey) {
    if (op === "source.autoRefresh" || op === "source.pause" || op === "source.disconnect") {
      if (pendingAutoSource && sameConnection(pendingAutoSource.key, connKey) &&
          (op !== "source.autoRefresh" || pendingAutoSource.automatic)) pendingAutoSource.cancelled = true;
      refreshStatus.delete(connectionId(connKey));
    }
    if (op === "source.pause") {
      invalidateActivity(connKey);
      if (payload.paused) {
        for (const [token, preview] of activityTokens) {
          if (sameConnection(preview, connKey)) activityTokens.delete(token);
        }
      }
    }
    if (op === "source.disconnect" || op === "board.reset" || op === "backup.restore") {
      const affects = (record) => op !== "source.disconnect" || (record.scope === connKey.scope && record.directory === connKey.directory);
      for (const [token, record] of suggestions) if (affects(record)) suggestions.delete(token);
      for (const job of pendingSuggestions.values()) if (affects(job)) job.cancelled = true;
      if (op === "source.disconnect") {
        if (pendingManualSource && pendingManualSource.keys.some((key) => sameConnection(key, connKey))) pendingManualSource.cancelled = true;
        invalidateActivity(connKey);
      } else {
        sourceGeneration++;
        pendingMatches.clear();
        matchCache.clear();
        refreshStatus.clear();
        activityIndex.clear();
        activityJobs.clear();
      }
      for (const [token, key] of previews) {
        if (op !== "source.disconnect" || sameConnection(key, connKey)) previews.delete(token);
      }
      for (const [token, key] of activityTokens) {
        if (op !== "source.disconnect" || sameConnection(key, connKey)) activityTokens.delete(token);
      }
    }
  }

  function clearCaches() {
    sourceGeneration++;
    pendingMatches.clear();
    previews.clear();
    activityTokens.clear();
    suggestions.clear();
    matchCache.clear();
    refreshStatus.clear();
    activityIndex.clear();
    activityJobs.clear();
    if (pendingManualSource) pendingManualSource.cancelled = true;
    if (pendingAutoSource) pendingAutoSource.cancelled = true;
    for (const job of pendingSuggestions.values()) job.cancelled = true;
    pendingSuggestions.clear();
  }

  function metadataSources() {
    return getState().localSources.map((c) => ({ ...c, sync: refreshStatus.get(connectionId(c)) || null }));
  }

  return {
    commands,
    refreshNextSource,
    refreshConnectedForScan,
    onCommandSettled,
    clearCaches,
    metadataSources,
  };
}
