// One-off, user-reviewed imports. The worker receives the same title-only
// queries as the folder picker. No connection, transcript or model call.
import { createHash, randomUUID } from "node:crypto";
import { createTitleReader, clean, folderRow, identity, importReceipts, invalid, only, sourceLabel, stale } from "./external-import.mjs";
import { indexDirectory, sourceKey, SOURCE_LIMIT } from "./source-records.mjs";
import { normalizeTitleKey, titleMergeScore } from "./titles.mjs";
import { projectPlanTitleKey } from "./project-plan.mjs";
import { clipText } from "./http.mjs";
import { TITLE_TEXT_LIMIT } from "./store.mjs";

const recent = at => at >= Date.now() - 7 * 86400000 && at <= Date.now() + 300000;
const page = { filter: "all", offset: 0, query: "", allTime: false, titlesOnly: true };
function titleOf(row) {
  const title = clean(row.title);
  return row.titleFallback || title === row.nativeId || title === row.directory ? "" : title;
}
const fingerprint = task => createHash("sha256").update(JSON.stringify(task)).digest("hex");
const sameTitle = (projectId, title) => JSON.stringify([projectId || "", projectPlanTitleKey(title) || title]);
// A title is a hint, never evidence of a new request. Questions, reports,
// vetoes and clipped titles stay available for deliberate manual selection.
function actionable(title) {
  if (title.length > TITLE_TEXT_LIMIT || normalizeTitleKey(title).length < 4) return false;
  // A second host sees only the conversation title, not native tool events.
  // Keep likely board commands in manual review, not in “Select suggestions”.
  const command = title.replace(/^(?:请\s*)?(?:帮我|please\b)\s*/i, "");
  if (/^(?:open\s+|打开\s*)(?:super\s*kanban|kanban|看板)/i.test(command)) return false;
  if (/(?:kanban|看板)/i.test(command) && /^(?:(?:在|用|通过)?\s*(?:super\s*kanban|kanban|看板).{0,18})?(?:创建|添加|新建|建一?[张个]|查询|查找|create\b|add\b|search\b).*(?:任务|待办|卡片|\btasks?\b|\bcards?\b|\bto-?dos?\b)/i.test(command)) return false;
  if (/[？?]|如何|为何|为什么|怎么|是否|能否|哪些|什么|[吗么呢][。！!]*$|^(?:how|why|what|when|where|which|should|could|can|would)\b/i.test(title)) return false;
  if (/不要|不用|无需|不必|暂不|先不|禁止|暂缓|取消|\b(?:do not|don['’]t|never|must not|no need|cancel(?:led|ed)?)\b/i.test(title)) return false;
  if (/已(?:经)?(?:完成|修复|解决|实现|更新|部署|提交|通过|支持|处理)|(?:完成|修复|解决|通过|结束)了?[。！!]*$|\b(?:done|completed|resolved|fixed|passed)\b/i.test(title)) return false;
  return /修复|解决|优化|实现|完善|增加|添加|新增|整理|准备|更新|(?<!未)完成|改进|调整|重构|设计|编写|排查|检查|测试|跟进|开发|创建|迁移|部署|提交|补充|集成|支持|\b(?:fix|resolve|improve|implement|build|add|create|prepare|update|write|review|test|debug|investigate|migrate|refactor|design|deploy)\b/i.test(title);
}

// Score plausible matches only. Exact title and source checks on write
// always cover the whole board, independently of this ranking hint.
function similarTitles(tasks) {
  const entry = ({ title, projectId }) => ({ title, projectId: projectId || "", key: normalizeTitleKey(title) });
  const previous = tasks.map(entry);
  const keyOf = item => JSON.stringify([item.projectId, item.key || item.title]);
  const exact = new Map(previous.map(item => [keyOf(item), item]));
  return (title, projectId) => {
    const current = entry({ title, projectId }), { key } = current;
    const name = keyOf(current);
    if (exact.has(name)) return exact.get(name);
    const first = key.slice(0, 3), last = key.slice(-3);
    const hit = key && previous.find(other => other.projectId === projectId &&
      (other.key.includes(first) || other.key.includes(last)) && titleMergeScore(other.title, title) >= 0.75);
    exact.set(name, hit || current);
    if (!hit) previous.push(current);
    return hit;
  };
}

// Consult the DSH workspace registry both before opening title pages and
// after I/O. A paused connection is scoped to its own tool and directory.
function sourceScope(state, workspaces) {
  const hidden = new Set(state.settings.excludeWorkspaces);
  const paths = new Set(), work = new Map(), projects = new Map();
  for (const workspace of [...state.workspaces, ...(workspaces || [])]) {
    if (workspace.included === false || hidden.has(workspace.id)) paths.add(indexDirectory(workspace.path));
  }
  for (const workspace of workspaces || []) work.set(workspace.id, indexDirectory(workspace.path));
  for (const project of state.projects) if (!project.archived && !hidden.has(project.workspaceId)) {
    projects.set(project.id, project.updatedAt);
  }
  function allowed({ tool, directory }) {
    if ((!workspaces && hidden.size) || paths.has(directory)) return false;
    return !state.localSources.some(source => source.tool === tool && source.directory === directory &&
      (source.paused || (source.scope.startsWith("project:") ? !projects.has(source.scope.slice(8)) : hidden.has(source.scope.slice(3)))));
  }
  return { allowed, work, projects };
}

function boardIndex(state, workspaces) {
  const { allowed, work, projects } = sourceScope(state, workspaces);
  const receipts = importReceipts(state), linked = new Set(state.externalImportExclusions);
  const names = new Set(), destinations = new Map();
  for (const task of [...state.tasks, ...state.recovery.map(item => item.task)]) {
    if (!task) continue;
    for (const ref of task.externalRefs || []) linked.add(sourceKey(ref));
    names.add(sameTitle(task.projectId, task.title));
  }
  // Match exact directory bindings, never project names or folder basenames.
  function bind(directory, id) {
    if (!directory || !projects.has(id)) return;
    const previous = destinations.get(directory);
    destinations.set(directory, previous === undefined || previous === id ? id : "");
  }
  for (const project of state.projects) bind(work.get(project.workspaceId), project.id);
  for (const source of state.localSources) {
    if (!source.paused && source.scope.startsWith("project:")) bind(indexDirectory(source.directory), source.scope.slice(8));
  }
  function excluded(input, row, digest) {
    if (!allowed(input) || state.localSources.some(source => source.tool === input.tool &&
      source.directory === input.directory && source.ignored?.includes(row.nativeId))) return "changed";
    if (receipts.has(digest) || linked.has(sourceKey(row))) return "source";
  }
  return { receipts, names, projects, destinations, excluded };
}

export function createRecentIntake({ standalone, preview, resolveDshHome, getState, workspaces, commit, create, remove, blocked,
  isCurrent, handoff }) {
  const reader = createTitleReader({ preview, resolveDshHome, standalone });
  const choices = new Map(), batches = new Map();
  function check(signal) {
    if (signal.aborted || blocked() || (isCurrent && !isCurrent())) throw stale();
  }
  async function discover(payload, signal) {
    only(payload, ["tools"]);
    const { tools } = payload;
    if (!Array.isArray(tools) || !tools.length || tools.length > 8 || new Set(tools).size !== tools.length ||
        tools.some(tool => !sourceLabel(tool) || tool === (standalone ? "minimax" : "dsh"))) throw invalid();
    check(signal);
    const registry = workspaces(), scope = sourceScope(getState(), registry);
    const group = reader.discovery(tools, signal), found = [];
    // Pin the page filter for the subsequent review. The live index below
    // still catches another window claiming a source while we were reading.
    const receipts = importReceipts(getState());
    const titlePage = receipts.size ? { ...page, receipts } : page;
    let more = false, skipped = 0;
    await group.each(async tool => {
      check(signal);
      const catalog = await group.one(tool, abort => reader.read({ tool, discover: true, page }, abort), tools.length > 1);
      if (!catalog) return;
      const folders = catalog.directories.map(folderRow).filter(item => item && recent(item.at) && scope.allowed({ tool, directory: item.directory }))
        .sort((a, b) => b.at - a.at);
      // Bound repeated index scans even if a tool has thousands of folders.
      more ||= !!catalog.more || folders.length > 3;
      for (const { directory, leaf } of folders.slice(0, 3)) {
        check(signal);
        const input = { tool, directory, page: titlePage };
        if (!sourceScope(getState(), registry).allowed(input)) continue;
        const result = await group.one(tool, abort => reader.page(input, abort));
        if (!result) continue;
        skipped += result.skipped || 0;
        more ||= !!result.more;
        for (const row of result.rows) if (recent(row.at)) {
          const title = titleOf(row);
          found.push({ input, row, title, folder: leaf, recommended: actionable(title) });
        }
      }
    });
    check(signal);
    const state = getState(), index = boardIndex(state, workspaces());
    const seen = new Map(), duplicates = new Set(), findSimilar = similarTitles(state.tasks);
    for (const candidate of found) {
      const { input, row } = candidate, digest = identity(row);
      if (index.excluded(input, row, digest)) { skipped++; continue; }
      // A session may appear in multiple directories. Do not silently
      // recommend a destination based on which tool answered first.
      if (seen.has(digest)) {
        if (seen.get(digest).input.directory !== input.directory) duplicates.add(digest);
        skipped++;
      } else seen.set(digest, candidate);
    }
    const ranked = [...seen].sort(([, a], [, b]) => b.recommended - a.recommended || b.row.at - a.row.at ||
      tools.indexOf(a.input.tool) - tools.indexOf(b.input.tool));
    // Apply the display limit after duplicate detection. A page of repeats
    // from one busy tool must not push every other tool out of suggestions.
    const suggestions = [], review = [];
    for (const [digest, { row, input, folder, title: sourceTitle, recommended }] of ranked) {
      if (suggestions.length === SOURCE_LIMIT || (!recommended && suggestions.length + review.length >= SOURCE_LIMIT)) break;
      const projectId = duplicates.has(digest) ? "" : index.destinations.get(input.directory) || "";
      const title = clipText(sourceTitle, TITLE_TEXT_LIMIT);
      const similar = title && findSimilar(title, projectId);
      const reason = !title ? "untitled" : similar || index.names.has(sameTitle(projectId, title)) ? "similar"
        : recommended ? "recommended" : "other";
      const target = reason === "recommended" ? suggestions : review;
      if (target.length < SOURCE_LIMIT) target.push({ title, tool: input.tool, folder, at: row.at, projectId, reason,
        ...(similar && { similarTitle: similar.title }), saved: { input, digest, at: row.at, sourceTitle, projects: index.projects } });
    }
    const rows = suggestions.concat(review).slice(0, SOURCE_LIMIT).map(({ saved, ...item }) =>
      ({ ...item, token: reader.remember(choices, saved) }));
    return { rows, skipped, more: more || ranked.length > SOURCE_LIMIT, ...group.status(),
      expiresAt: rows.length ? reader.lookup(choices, rows[0].token).until : 0 };
  }

  async function createBatch(payload, signal) {
    only(payload, ["items"]);
    if (!Array.isArray(payload.items) || !payload.items.length || payload.items.length > SOURCE_LIMIT) throw invalid();
    check(signal);
    const pages = new Map();
    const items = payload.items.map(item => {
      only(item, ["token", "title", "projectId"]);
      const { token, projectId = "" } = item, title = clean(item.title);
      if (typeof token !== "string" || typeof projectId !== "string" || !title || title.length > TITLE_TEXT_LIMIT) throw invalid();
      const saved = reader.lookup(choices, token);
      pages.set(saved.input, null);
      return { saved, token, title, projectId };
    });
    // Only revisit pages that were checked. Never hold a board write lock
    // during I/O, or use the title supplied by the client as source proof.
    const group = reader.discovery([...pages.keys()], signal);
    const registry = workspaces();
    await group.each(async input => {
      check(signal);
      if (!sourceScope(getState(), registry).allowed(input)) return;
      const result = await group.one(input.tool, abort => reader.page(input, abort));
      pages.set(input, result?.rows);
    });
    check(signal);
    const index = boardIndex(getState(), workspaces());
    const skippedItems = [];
    const ready = items.filter(({ saved, token, title, projectId }) => {
      const skip = reason => { skippedItems.push({ token, reason }); return false; };
      const { input, digest, at, sourceTitle, projects } = saved;
      if (reader.lookup(choices, token) !== saved || !recent(at)) return skip("changed");
      if (projectId && (!projects.has(projectId) || !index.projects.has(projectId) ||
          projects.get(projectId) !== index.projects.get(projectId))) return skip("project");
      const pageRows = pages.get(input);
      if (pageRows === undefined) return skip("unavailable");
      const row = pageRows?.find(row => identity(row) === digest && row.at === at && titleOf(row) === sourceTitle);
      if (!row) return skip("changed");
      const excluded = index.excluded(input, row, digest);
      if (excluded) return skip(excluded);
      const key = sameTitle(projectId, title);
      if (index.names.has(key)) return skip("title");
      index.receipts.add(digest);
      index.names.add(key);
      return true;
    });
    const tasks = ready.length ? commit(() => ready.map(({ title, projectId, saved }) =>
      create({ title, projectId, status: "backlog", tags: [sourceLabel(saved.input.tool)] },
        { id: "t_" + randomUUID(), digest: saved.digest }))) : [];
    const records = tasks.map((task, i) => ({ id: task.id, token: ready[i].token, stamp: fingerprint(task) }));
    const undoToken = records.length ? reader.remember(batches, { records }) : "";
    return { created: records.length, skipped: skippedItems.length, skippedItems, ids: records.map(row => row.id),
      createdTokens: records.map(row => row.token), undoToken, undoExpiresAt: undoToken ? reader.lookup(batches, undoToken).until : 0 };
  }

  function undo(payload, signal) {
    only(payload, ["token"]);
    check(signal);
    const { records } = reader.lookup(batches, payload.token);
    const state = getState(), current = new Map(state.tasks.map(task => [task.id, task]));
    // Private waits live outside the task and cannot be checked by fingerprint.
    const local = handoff?.(state.tasks);
    if (local?.handoffWaitUnavailable) throw stale();
    const used = new Set(local?.handoffWaits.map(item => item.id));
    // Deletion also detaches incoming relations. Leave their owners and
    // project memories intact, even if the new card itself was not edited.
    for (const task of state.tasks) for (const link of task.relations || []) used.add(link.taskId);
    for (const entry of state.recovery) for (const link of entry.task?.relations || []) used.add(link.taskId);
    for (const project of state.projects) for (const note of project.memories || []) used.add(note.source?.taskId);
    const targets = records.filter(({ id, stamp }) => !used.has(id) && current.has(id) && fingerprint(current.get(id)) === stamp);
    if (targets.length) commit(() => remove({ delete: true, ids: targets.map(item => item.id),
      revisions: Object.fromEntries(targets.map(({ id }) => [id, current.get(id).updatedAt])),
      expectedCreatedAts: Object.fromEntries(targets.map(({ id }) => [id, current.get(id).createdAt])) }));
    batches.delete(payload.token);
    return { undone: targets.length, skipped: records.length - targets.length, undoneTokens: targets.map(item => item.token) };
  }

  return { commands: { "intake.discover": discover, "intake.create": createBatch, "intake.undo": undo },
    clear() { reader.clear(); choices.clear(); batches.clear(); } };
}
