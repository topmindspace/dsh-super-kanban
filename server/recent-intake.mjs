// One-off, user-reviewed imports. The worker receives the same title-only
// queries as the folder picker. No connection, transcript or model call.
import { createHash, randomUUID } from "node:crypto";
import { createTitleReader, clean, folderRow, identity, importReceipts, invalid, only, sourceLabel, stale } from "./external-import.mjs";
import { indexDirectory, sourceKey, SOURCE_LIMIT } from "./source-records.mjs";
import { normalizeTitleKey, titleMergeScore } from "./titles.mjs";
import { projectPlanTitleKey } from "./project-plan.mjs";
import { clipText } from "./http.mjs";
import { TITLE_TEXT_LIMIT } from "./store.mjs";

const recent = (at, days = 7) => at >= Date.now() - days * 86400000 && at <= Date.now() + 300000;
const MAX_RESULTS = 4 * SOURCE_LIMIT, MAX_ROUNDS = 8;
const page = { filter: "all", offset: 0, query: "", allTime: false, titlesOnly: true };
const sharedSession = (result, row) => row.tool === "antigravity" && !!result.shared?.includes(row.nativeId);
function titleOf(row) {
  const title = clean(row.title);
  return row.titleFallback || title === row.nativeId || title === row.directory ? "" : title;
}
const fingerprint = task => createHash("sha256").update(JSON.stringify(task)).digest("hex");
const sameTitle = (projectId, title) => JSON.stringify([projectId || "", projectPlanTitleKey(title) || title]);
// A title is a hint, never evidence of a new request. Questions, reports,
// vetoes and clipped titles stay available for deliberate manual selection.
function reviewHint(title) {
  if (title.length > TITLE_TEXT_LIMIT || /(?:…|\.\.\.)$/.test(title)) return "clipped";
  // A second host sees only the conversation title, not native tool events.
  // Keep likely board commands in manual review, not in “Select suggestions”.
  const command = title.replace(/^(?:(?:请|帮我|please\b)\s*)+/i, "");
  if (/^(?:open\s+|打开\s*)(?:super\s*kanban|kanban|看板)/i.test(command)) return "command";
  if (/(?:kanban|看板)/i.test(command) && /^(?:(?:在|用|通过)?\s*(?:super\s*kanban|kanban|看板).{0,18})?(?:创建|添加|新建|建一?[张个]|查询|查找|create\b|add\b|search\b).*(?:任务|待办|卡片|\btasks?\b|\bcards?\b|\bto-?dos?\b)/i.test(command)) return "command";
  if (/[？?]|如何|为何|为什么|怎么|是否|能否|哪些|什么|[吗么呢][。！!]*$|^(?:how|why|what|when|where|which|should|could|can|would)\b/i.test(title)) return "question";
  if (/不要|不用|无需|不必|暂(?:时)?不|先不|禁止|暂缓|取消|暂停|别再|\b(?:do not|don['’]t|never|must not|no need|cancel(?:led|ed)?|defer(?:red)?|on hold)\b/i.test(title)) return "declined";
  if (/已(?:经)?(?:完成|修复|解决|实现|更新|部署|提交|通过|支持|处理|发布|验证|合并|上线|交付|验收)|(?:完成|修复|解决|通过|结束)了?[。！!]*$|\b(?:done|completed|resolved|fixed|passed|deployed|shipped|merged|released)\b/i.test(title)) return "report";
  if (normalizeTitleKey(title).length < 4) return "other";
  return /修复|解决|优化|实现|完善|增加|添加|新增|整理|准备|更新|(?<!未)完成|改进|调整|重构|设计|编写|排查|检查|测试|跟进|开发|创建|迁移|部署|提交|补充|集成|支持|\b(?:fix|resolve|improve|implement|build|add|create|prepare|update|write|review|test|debug|investigate|migrate|refactor|design|deploy)\b/i.test(title) ? "" : "other";
}

// Score plausible matches only. Exact title and source checks on write
// always cover the whole board, independently of this ranking hint.
function similarTitles(tasks, earlier) {
  const exact = new Map(), groups = new Map();
  function compare({ title, projectId }, known = false) {
    const text = projectPlanTitleKey(title), key = normalizeTitleKey(text);
    // Similar phrasing with a different issue, date or version number is
    // common across projects. Keep those requests separate.
    const scope = JSON.stringify([projectId || "", text.match(/\d+/g)]);
    const name = JSON.stringify([scope, key || text]);
    if (exact.has(name)) return exact.get(name);
    const previous = groups.get(scope) || [];
    const first = key.slice(0, 3), last = key.slice(-3);
    const hit = !known && key && previous.find(other =>
      (other.key.includes(first) || other.key.includes(last)) && titleMergeScore(other.title, title) >= 0.75);
    const current = { title, key, known };
    exact.set(name, hit || current);
    if (!hit) {
      previous.push(current);
      groups.set(scope, previous);
    }
    return hit;
  }
  for (const task of tasks) compare(task, true);
  for (const task of earlier) if (task.title) compare(task);
  return compare;
}

// Allocate places across tools, then folders, with newer signals first at
// equal priority. A quiet tool still gets a row when it has only questions.
function shortlist(candidates, tools, index, earlier, limit) {
  const compare = similarTitles(index.tasks, earlier);
  const newest = (a, b) => b.row.at - a.row.at || tools.indexOf(a.input.tool) - tools.indexOf(b.input.tool);
  const turns = key => {
    const counts = new Map();
    for (const item of candidates) {
      const group = JSON.stringify([!!item.hint, key(item)]);
      item.turn = counts.get(group) || 0;
      counts.set(group, item.turn + 1);
    }
    // Stable sort preserves the preceding directory rotation within a tool.
    candidates.sort((a, b) => Number(!!a.hint) - Number(!!b.hint) || a.turn - b.turn);
  };
  candidates.sort(newest);
  turns(item => [item.input.tool, item.input.directory]);
  turns(item => item.input.tool);
  const suggestions = [], review = [], represented = new Set();
  for (const item of candidates) {
    const { title, projectId, input } = item;
    if (represented.has(input.tool) && (suggestions.length >= limit ||
        (item.hint && suggestions.length + review.length >= limit))) continue;
    const match = title && compare(item);
    const known = title && (match?.known || index.names.has(sameTitle(projectId, title)));
    item.reason = !title ? "untitled" : match || known ? "similar" : item.hint ? "other" : "recommended";
    if (item.reason === "similar") {
      item.hint = known ? "known" : "repeated";
      if (match) item.similarTitle = match.title;
    }
    const queue = item.reason === "recommended" ? suggestions : review;
    queue.push(item);
    represented.add(input.tool);
  }
  const sorted = suggestions.concat(review);
  const chosen = new Set(), seen = new Set();
  for (const item of sorted) if (!seen.has(item.input.tool) && chosen.size < limit) {
    chosen.add(item);
    seen.add(item.input.tool);
  }
  for (const item of sorted) {
    if (chosen.size === limit) break;
    chosen.add(item);
  }
  return sorted.filter(item => chosen.has(item));
}

// Consult the DSH workspace registry both before opening title pages and
// after I/O. A paused connection is scoped to its own tool and directory.
function sourceScope(state, workspaces) {
  const hidden = new Set(state.settings.excludeWorkspaces);
  const paths = new Set(), work = new Map(), projects = new Map();
  const sources = state.localSources.map(source => ({ ...source, directory: indexDirectory(source.directory) }));
  for (const workspace of [...state.workspaces, ...(workspaces || [])]) {
    if (workspace.included === false) hidden.add(workspace.id);
    if (workspace.included === false || hidden.has(workspace.id)) paths.add(indexDirectory(workspace.path));
  }
  for (const workspace of workspaces || []) work.set(workspace.id, indexDirectory(workspace.path));
  for (const project of state.projects) if (!project.archived && !hidden.has(project.workspaceId)) {
    projects.set(project.id, project.updatedAt);
  }
  function allowed({ tool, directory }) {
    if ((!workspaces && hidden.size) || paths.has(directory)) return false;
    return !sources.some(source => source.tool === tool && source.directory === directory &&
      (source.paused || (source.scope.startsWith("project:") ? !projects.has(source.scope.slice(8)) : hidden.has(source.scope.slice(3)))));
  }
  return { allowed, work, projects, sources };
}

function boardIndex(state, workspaces) {
  const { allowed, work, projects, sources } = sourceScope(state, workspaces);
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
  for (const source of sources) {
    if (!source.paused && source.scope.startsWith("project:")) bind(source.directory, source.scope.slice(8));
  }
  function excluded(input, row, digest) {
    if (!allowed(input) || sources.some(source => source.tool === input.tool &&
      source.directory === input.directory && source.ignored?.includes(row.nativeId))) return "changed";
    if (receipts.has(digest) || linked.has(sourceKey(row))) return "source";
  }
  return { receipts, names, projects, destinations, excluded, tasks: state.tasks };
}

export function createRecentIntake({ standalone, preview, resolveDshHome, getState, workspaces, commit, create, remove, blocked,
  isCurrent, handoff }) {
  const reader = createTitleReader({ preview, resolveDshHome, standalone });
  const choices = new Map(), batches = new Map(), cursors = new Map();
  function check(signal) {
    if (signal.aborted || blocked() || (isCurrent && !isCurrent())) throw stale();
  }
  // Keep offsets, membership and title filters on the server. The caller
  // can only continue an existing search, never supply a path or an offset.
  function start({ tools, days = 7 }) {
    if (!Array.isArray(tools) || !tools.length || tools.length > 8 || new Set(tools).size !== tools.length ||
        tools.some(tool => !sourceLabel(tool) || tool === (standalone ? "minimax" : "dsh")) ||
        ![7, 30].includes(days)) throw invalid();
    const receipts = importReceipts(getState());
    const query = days === 7 ? page : { ...page, days };
    const titles = receipts.size ? { ...query, receipts } : query;
    return { tools, days, query, titles, shown: new Map(), pending: [], skipped: 0, round: 0,
      streams: tools.map(tool => ({ tool, jobs: [], offset: 0, done: false })) };
  }
  function remember(pool, value, until) {
    const token = reader.remember(pool, value);
    if (until) pool.get(token).until = until;
    return token;
  }
  async function discover(payload, signal) {
    only(payload, payload?.next === undefined ? ["tools", "days"] : ["next"]);
    check(signal);
    const previous = payload.next === undefined ? null : reader.lookup(cursors, payload.next);
    // Work on a copy. An aborted or failed read leaves the previous page
    // usable, with exactly the same lifetime as the original selection.
    const scan = previous ? { ...previous, shown: new Map(previous.shown), pending: [...previous.pending],
      streams: previous.streams.map(stream => ({ ...stream, jobs: [...stream.jobs] })) } : start(payload);
    const { tools, query, days, shown } = scan;
    const group = reader.discovery(tools, signal), registry = workspaces();
    const retried = new Set();
    await group.each(async tool => {
      const stream = scan.streams.find(entry => entry.tool === tool);
      const { jobs } = stream;
      // Drain overflow before fetching more titles from the same busy tool.
      if (scan.pending.filter(entry => entry.input.tool === tool).length >= Math.ceil(SOURCE_LIMIT / tools.length)) return;
      if (!jobs.length && !stream.done) {
        check(signal);
        const catalog = await group.one(tool, abort => reader.read({ tool, discover: true,
          page: stream.offset ? { ...query, offset: stream.offset } : query }, abort), tools.length > 1 && !stream.offset);
        if (!catalog) { stream.done = !stream.offset; return; }
        if (stream.offset) retried.add(tool);
        stream.done = !catalog.more || !catalog.directories.length;
        stream.offset += SOURCE_LIMIT;
        const scope = sourceScope(getState(), registry);
        const folders = catalog.directories.map(folderRow).filter(item =>
          item && recent(item.at, days) && scope.allowed({ tool, directory: item.directory }));
        for (const item of folders.sort((a, b) => b.at - a.at)) jobs.push({ ...item, offset: 0 });
      }
      // Bound each click, even with thousands of directories. Put deeper
      // pages behind unvisited folders and never inspect a body here.
      for (let i = Math.min(3, jobs.length); i > 0; i--) {
        check(signal);
        const { directory, leaf, offset, failed } = jobs.shift();
        if (failed) retried.add(tool);
        const input = { tool, directory, page: offset ? { ...scan.titles, offset } : scan.titles };
        if (!sourceScope(getState(), registry).allowed(input)) continue;
        const result = await group.one(tool, abort => reader.page(input, abort));
        if (!result) {
          // A transiently locked index must not silently discard this page.
          jobs.push({ directory, leaf, offset, failed: true });
          continue;
        }
        if (result.more) jobs.push({ directory, leaf, offset: offset + SOURCE_LIMIT });
        if (!offset) scan.skipped += result.skipped || 0;
        for (const original of result.rows) if (recent(original.at, days)) {
          // Do not retain adapter-specific payloads or any transcript text.
          const { nativeId, title, titleFallback, at, incarnation, pasteOnly } = original;
          const row = { tool, directory, nativeId, title, at, ...(titleFallback && { titleFallback: true }),
            ...(tool === "dsh" && { incarnation }), ...(tool === "grok" && pasteOnly && { pasteOnly: true }) };
          scan.pending.push({ input, row, folder: leaf, digest: identity(row), shared: sharedSession(result, row) });
        }
      }
    });
    check(signal);
    if (previous && reader.lookup(cursors, payload.next) !== previous) throw stale();
    const index = boardIndex(getState(), workspaces());
    const seen = new Map();
    for (const candidate of scan.pending) {
      const { input, row, digest } = candidate;
      if (!recent(row.at, days) || index.excluded(input, row, digest) || shown.has(digest)) { scan.skipped++; continue; }
      if (seen.has(digest)) {
        const first = seen.get(digest);
        if (first.input.directory !== input.directory) first.ambiguous = true;
        scan.skipped++;
      } else seen.set(digest, { ...candidate });
    }
    const candidates = [...seen.values()].map(candidate => {
      const { row, input } = candidate, sourceTitle = titleOf(row);
      const dest = index.destinations.get(input.directory);
      const ambiguous = candidate.ambiguous || candidate.shared;
      const hint = ambiguous || dest === "" ? "ambiguous" : reviewHint(sourceTitle);
      return { ...candidate, title: clipText(sourceTitle, TITLE_TEXT_LIMIT), hint,
        projectId: ambiguous ? "" : dest || "" };
    });
    const earlier = [...shown.values()].filter(item => !index.excluded(item.input, item.row, item.digest));
    const items = shortlist(candidates, tools, index, earlier, Math.min(SOURCE_LIMIT, MAX_RESULTS - shown.size));
    const rows = items.map(item => {
      const { row, digest, input, folder, title, projectId, reason, hint, similarTitle } = item;
      const saved = { row, input, digest, at: row.at, sourceTitle: titleOf(row), projects: index.projects, shared: item.shared };
      const token = remember(choices, saved, scan.until);
      scan.until ??= choices.get(token).until;
      shown.set(digest, { title, projectId, input, row, digest });
      seen.delete(digest);
      return { title, tool: input.tool, folder, at: row.at, projectId, reason, token,
        ...(hint && hint !== "other" && { hint }), ...(similarTitle && { similarTitle }),
        ...(row.pasteOnly && { pasteOnly: true }) };
    });
    scan.pending = [...seen.values()];
    const more = !!scan.pending.length || scan.streams.some(stream => stream.jobs.length || !stream.done);
    const status = group.status();
    scan.warning ||= status.warning;
    const prior = (scan.errors || []).filter(item => !retried.has(item.tool) ||
      scan.streams.find(stream => stream.tool === item.tool).jobs.some(job => job.failed));
    scan.errors = [...new Map([...prior, ...status.errors].map(item => [item.tool, item])).values()];
    let next = "";
    if (previous) cursors.delete(payload.next);
    if (more && shown.size < MAX_RESULTS && ++scan.round < MAX_ROUNDS) {
      // Do not allow unbounded queues of unreviewed local metadata.
      if (cursors.size >= 5) cursors.delete(cursors.keys().next().value);
      next = remember(cursors, scan, scan.until);
      scan.until = cursors.get(next).until;
    }
    return { rows, skipped: scan.skipped, more, next, warning: scan.warning, errors: scan.errors, expiresAt: scan.until || 0 };
  }

  function transcriptSelection({ token }) {
    const saved = reader.lookup(choices, token);
    const { row, input, digest } = saved;
    function current() {
      check(reader.signal);
      if (reader.lookup(choices, token) !== saved || !recent(row.at, input.page.days)) throw stale();
      const index = boardIndex(getState(), workspaces());
      if (index.excluded(input, row, digest)) throw stale();
      return index;
    }
    const owner = () => { current(); };
    function validateCreate(title, projectId = "") {
      const index = current();
      if (!validProject(index, saved, projectId) || index.names.has(sameTitle(projectId, title))) throw stale();
    }
    return { row, input, owner, digest, tag: sourceLabel(input.tool), intake: true, signal: reader.signal, validateCreate };
  }

  function validProject(index, saved, projectId) {
    return !projectId || (saved.projects.has(projectId) && index.projects.has(projectId) &&
      saved.projects.get(projectId) === index.projects.get(projectId));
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
      pages.set(input, result);
    });
    check(signal);
    const index = boardIndex(getState(), workspaces());
    const skippedItems = [];
    const ready = items.filter(({ saved, token, title, projectId }) => {
      const skip = reason => { skippedItems.push({ token, reason }); return false; };
      const { input, digest, at, sourceTitle } = saved;
      if (reader.lookup(choices, token) !== saved || !recent(at, input.page.days)) return skip("changed");
      if (!validProject(index, saved, projectId)) return skip("project");
      const result = pages.get(input);
      if (result === undefined) return skip("unavailable");
      const row = result?.rows.find(row => identity(row) === digest && row.at === at && titleOf(row) === sourceTitle);
      if (!row || sharedSession(result, row) !== saved.shared) return skip("changed");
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
    transcriptSelection,
    clear() { reader.clear(); choices.clear(); batches.clear(); cursors.clear(); } };
}
