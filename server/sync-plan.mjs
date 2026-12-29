// File exchange is peer-to-peer. The ledger maintains separate send and
// receive cursors. Only a confirmed import advances the receive cursor.
import { createHash } from "node:crypto";
import { currentAcceptanceReceipt } from "./acceptance.mjs";
import { deliveryBinding } from "./delivery-files.mjs";
import { validDeliverySeries } from "./delivery-versions.mjs";
import { badRequest, clipText } from "./http.mjs";
import { t } from "./i18n.mjs";
import { portableState, taskId } from "./portable-state.mjs";
import { portfolioActionKind } from "./portfolio-actions.mjs";
import { sameMemoryContent } from "./projects.mjs";
import { recordManualChange } from "./store.mjs";
import { progressFromSubtasks, reopenIfSubtasksUnfinished, syncGoalStatus, syncProgressFromSubtasks } from "./task-merge.mjs";
import { editRelation } from "./task-relations.mjs";

const fields = {
  project: ["name", "notes", "dueDate", "archived"],
  memory: ["text", "kind", "expiresOn", "disabledAt", "source"],
  task: ["title", "notes", "acceptanceCriteria", "status", "priority", "progress", "projectId",
    "tags", "dueDate", "followUpDate", "pinned", "nextSteps", "goal", "subtasks", "issues", "milestones",
    "archived", "relations", "reportedFiles", "deliverySeries"],
  idea: ["text", "pinned", "done"],
};
const defaults = { pinned: false, archived: false, notes: "", acceptanceCriteria: "", tags: [],
  goal: { text: "", source: "task", status: "none" }, nextSteps: [], reportedFiles: [], deliverySeries: [] };
const value = (row, key) => row[key] ?? defaults[key] ?? null;
const keyOf = (kind, row, project = "") => [kind, project, row.id].join("/");
const digest = value => createHash("sha256").update(JSON.stringify(value, (_, item) =>
  item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(k => [k, item[k]])) : item)).digest("base64url");
const invalid = () => badRequest(t("同步基线无效，请重新建立同步。"));

// Dates of local saves, history, and host-only fields never trigger a
// round-trip. Keys are typed portable IDs. No note, label or path is stored.
function snapshot(state, baseline) {
  if (baseline != null && (baseline.version !== 1 || !baseline.rows ||
      typeof baseline.rows !== "object" || Array.isArray(baseline.rows))) throw invalid();
  const rows = { ...baseline?.rows };
  const changed = { tasks: new Set(), projects: new Set(), ideas: new Set() };
  function record(kind, row, project) {
    const key = keyOf(kind, row, project);
    const hashes = Object.fromEntries(fields[kind].map(field => [field, digest(value(row, field))]));
    // Older exports omit this field. Only an explicit null clears a reminder.
    if (kind === "task" && !Object.hasOwn(row, "followUpDate")) delete hashes.followUpDate;
    if (row.createdAt) hashes.born = digest(row.createdAt);
    if (kind === "task") {
      hashes.files = (row.reportedFiles || []).map(digest);
      hashes.edges = (row.relations || []).map(digest);
    }
    if (!rows[key] || Object.keys(hashes).some(field => !["edges", "files"].includes(field) &&
        hashes[field] !== rows[key][field])) {
      if (kind === "memory") changed.projects.add(project);
      else changed[kind + "s"].add(row.id);
    }
    rows[key] = hashes;
  }
  for (const project of state.projects) {
    record("project", project);
    for (const memory of project.memories || []) record("memory", memory, project.id);
  }
  for (const row of state.tasks) record("task", row);
  for (const row of state.ideas) record("idea", row);
  return { nextBaseline: { version: 1, rows }, changed };
}

function revisions(task, visit) {
  for (const group of task.deliverySeries || []) {
    for (const v of group.versions) visit(deliveryBinding(group.key, v));
  }
}

// Portable history deliberately drops machine events. A later automatic
// transition must not be mistaken for an older human transition to that value.
// The optional index contains no native identifiers or free-form history.
export function changeAuthors(state, delta) {
  const included = new Set(delta.tasks.map(row => row.id));
  const authors = Object.create(null);
  for (const task of state.tasks) {
    const id = taskId(task.id);
    if (!included.has(id)) continue;
    const row = {};
    for (const kind of ["status", "progress", "edit"]) {
      const event = task.history?.findLast(e => kind === "edit" ? ["ai", "edit"].includes(e.kind) : e.kind === kind);
      if (event && (kind === "edit" || event.to === task[kind])) {
        if (event.by === "user") row[kind] = "user";
        else if (event.by === "ai" || event.by === "source") row[kind] = "auto";
      } else if (task.origin === "auto") row[kind] = "auto";
    }
    if (Object.keys(row).length) authors[id] = row;
  }
  return authors;
}

function provenance(source, field, authors) {
  const kind = ["status", "progress"].includes(field) ? field : "edit";
  const author = authors?.[source.id]?.[kind];
  if (author === "auto") return { by: "auto" };
  // Older senders provided only the portable manual activity and lock list.
  const entry = source.history?.findLast(e => e.kind === kind);
  if (entry?.by === "user" && (kind === "edit" || entry.to === source[field]) &&
      (author === "user" || (kind !== "edit" && source.lockedFields?.includes(field)))) {
    return { by: "user", kind, at: entry.at, locked: source.lockedFields?.includes(field) };
  }
  return {};
}

function applyHumanChanges(task, changes) {
  // Replays are fenced by the ledger. The same event can also arrive via
  // another peer. Keep the event's original day and count it only once.
  const seen = new Set();
  for (const { field, here, there, actor } of changes) {
    const kind = ["status", "progress"].includes(field) ? field : "edit";
    if (actor.locked && ["progress", "title", "priority", "tags", "goal", "nextSteps", "subtasks", "issues", "milestones"].includes(field))
      task.lockedFields = [...new Set([...(task.lockedFields || []), field])];
    if (seen.has(kind)) continue;
    seen.add(kind);
    const at = actor.at;
    const duplicate = at && task.history?.some(e => e.by === "user" && e.kind === kind && e.at === at &&
      (kind === "edit" || e.to === there));
    recordManualChange(task, { kind, ...(at && { at }), ...(kind !== "edit" && { from: here, to: there }),
      note: t("通过同步采用人工修改") }, duplicate);
  }
}

// A delta must itself pass portable backup validation. Include the outgoing
// relation closure and its project records, including any reviewed memories.
export function changedSince({ state, baseline, includeBindings = [] }) {
  const { backup, bindings, summary } = portableState(state);
  const data = backup.state;
  const { nextBaseline, changed } = snapshot(data, baseline);
  const requested = new Set(Array.from(includeBindings, id => bindings.get(id) || id));
  const index = new Map();
  for (const task of data.tasks) {
    index.set(task.id, task);
    if (requested.size) revisions(task, id => { if (requested.has(id)) changed.tasks.add(task.id); });
  }
  const counts = { tasks: changed.tasks.size, projects: changed.projects.size, ideas: changed.ideas.size };
  const included = new Set();
  // Set iteration visits newly added targets, including related cycles, once.
  for (const id of changed.tasks) {
    const task = index.get(id);
    for (const edge of task.relations) changed.tasks.add(edge.taskId);
    if (task.projectId) changed.projects.add(task.projectId);
    revisions(task, id => included.add(id));
  }
  for (const type of Object.keys(changed)) data[type] = data[type].filter(row => changed[type].has(row.id));
  for (const [native, portable] of bindings) if (!included.has(portable)) bindings.delete(native);
  return { state: data, nextBaseline, full: !baseline, changed: counts, bindings, summary };
}

function label(field) {
  return ({
    name: t("项目名称"), notes: t("备注"), dueDate: t("截止日期"), followUpDate: t("跟进提醒"), text: t("内容"),
    kind: t("记忆分类"), expiresOn: t("有效期至"), disabledAt: t("停用时间"),
    title: t("任务标题"), acceptanceCriteria: t("验收标准"), status: t("状态"),
    priority: t("优先级"), progress: t("进度"), projectId: t("所属项目"), tags: t("标签"),
    pinned: t("置顶"), nextSteps: t("下一步"), goal: t("目标"), subtasks: t("子任务"),
    issues: t("问题"), milestones: t("里程碑"), done: t("已完成"),
    archived: t("归档"), source: t("记忆来源"), relations: t("任务关系"), deliverySeries: t("交付版本"),
    reportedFiles: t("文件引用"), task: t("任务"), project: t("项目"), idea: t("灵感便签"), memory: t("项目记忆"),
  })[field];
}

function display(item, field, projects) {
  if (item == null || item === "") return "—";
  if (typeof item === "boolean") return item ? t("是") : t("否");
  if (field === "projectId") return projects.get(item)?.name || "—";
  if (field === "progress") return item + "%";
  if (field === "status") return ({ backlog: t("待办"), in_progress: t("进行中"), blocked: t("阻塞"), done: t("已完成") })[item] || item;
  if (field === "source") return item.updatedAt;
  if (field === "kind") return ({ decision: t("决定"), constraint: t("约束"),
    lesson: t("经验"), context: t("背景") })[item] || item;
  if (Array.isArray(item)) return item.map(entry => display(entry)).join(" · ") || "—";
  if (typeof item === "object") return (item.done || item.status === "done" ? "✓ " : "") + item.text +
    (item.severity ? " (" + item.severity + ")" : "");
  return String(item);
}

// Both complete values belong to this exact preview. A short excerpt alone
// cannot authorize replacing the rest of a long note.
function comparison(here, there, field, projects) {
  let left = display(here, field, projects), right = display(there, field, projects);
  if (left === right) {
    left = JSON.stringify(here);
    right = JSON.stringify(there);
  }
  return { local: left, incoming: right };
}

// A local review belongs to that precise revision. Append only a verified
// extension of a reported series, never a divergent fork or a host alias.
function appendDeliveries(target, local, remote, base, files, outcome) {
  for (const file of remote.reportedFiles || []) {
    if (local.reportedFiles?.includes(file) || base?.files?.includes(digest(file))) continue;
    if (target.reportedFiles?.length >= 24) { files.skipped = true; continue; }
    (target.reportedFiles ||= []).push(file);
    files.updated = true;
  }
  for (const group of remote.deliverySeries || []) {
    const index = local.deliverySeries?.findIndex(row => row.key === group.key) ?? -1;
    const prior = local.deliverySeries?.[index];
    const count = prior?.versions.length || 0;
    const common = group.versions.slice(0, count);
    if (common.some((v, i) => deliveryBinding(group.key, v) !== deliveryBinding(group.key, prior.versions[i]))) {
      outcome.skipped = true;
      continue;
    }
    if (common.some((v, i) => v.decision && digest(v) !== digest(prior.versions[i]))) outcome.skipped = true;
    if (group.versions.length <= count) continue;
    const series = [...target.deliverySeries || []];
    if (!prior) series.push(group);
    else if (series[index].key === group.key) {
      series[index] = { ...series[index], versions: [...series[index].versions, ...group.versions.slice(count)] };
    } else { outcome.skipped = true; continue; }
    if (!validDeliverySeries(series)) { outcome.skipped = true; continue; }
    target.deliverySeries = series;
    outcome.updated = true;
  }
}

function touch(row, remote) {
  row.updatedAt = new Date(Math.max(Date.now(), (Date.parse(row.updatedAt) || 0) + 1,
    Date.parse(remote.updatedAt) || 0)).toISOString();
}

// Choices are applied only to the exact fields shown by this plan. The
// caller verifies completeness and board/file revisions before committing.
export function planSync({ state, incoming, baseline, choices = {}, uncertain = false, reset = false, authors }) {
  const merged = structuredClone(state);
  const local = portableState(state).backup.state;
  const remote = portableState(incoming).backup.state;
  const { nextBaseline } = snapshot(remote, baseline);
  // Acknowledging a local send advances the three-way base, but is not a
  // decision to move a version or to reassign a task. Keep only fingerprints
  // of the precise pairs already reviewed on this receiving installation.
  const reviewed = !uncertain && !reset ? baseline?.reviewed : null;
  const decisions = { ...reviewed };
  const assignment = (row, here, there) => digest([row.createdAt, here, there,
    !!projects.get(here)?.archived, !!projects.get(there)?.archived]);
  const summary = { added: 0, updated: 0, unchanged: 0, kept: 0, skipped: 0 };
  const conflicts = [], touched = new Set();
  const automatic = [], retained = [];
  function detail(kind, row, field, reason, values) {
    return { kind, title: clipText(row.title || row.name || row.text, 80), field: label(field),
      ...(kind === "task" && { taskId: row.id, createdAt: row.createdAt }), reason, ...values };
  }
  function skipped(kind, row, reason = t("本机已移除或来源不再可用")) {
    retained.push(detail(kind, row, kind, reason));
    summary.skipped++;
  }
  const addedRow = (kind, row) => automatic.push(detail(kind, row, kind, t("新增记录")));
  const projects = new Map(merged.projects.map(row => [row.id, row]));
  const tasks = new Map(local.tasks.map((row, i) => [row.id, merged.tasks[i]]));
  const unavailable = new Set([...(state.recovery || []).map(row => row.task?.id),
    ...(state.deletedLog || []).map(row => row.id)].filter(Boolean).map(taskId));
  const original = id => tasks.get(id)?.id || id;
  const native = new Map(merged.tasks.map(row => [row.id, row]));
  const previous = (kind, row, project) => baseline?.rows[keyOf(kind, row, project)];
  const permitted = new Set();
  const remapSource = row => { if (row.source) row.source.taskId = original(row.source.taskId); };
  const mismatched = new Set();
  const rejected = new Set();
  // A peer can merge two cards without deleting either card here. Compare
  // portable bindings (including converted host aliases) before appending a
  // series. Moving it would take a reviewed version away from its local owner.
  const owners = new Map();
  for (const task of local.tasks) revisions(task, id => owners.set(id, task));
  const heldDeliveries = new Set();
  const deliveryReason = () => t("该交付版本已关联本机其他任务，保留原归属");
  const archiveReason = () => t("本机项目已归档，请确认是否沿用来源归属");
  const archivedPeers = new Set(remote.projects.filter(row => row.archived).map(row => row.id));
  for (const row of remote.projects) {
    delete decisions["archive/" + row.id];
    if (!projects.has(row.id) && previous("project", row)) rejected.add(row.id);
  }
  // Reserve all new IDs before resolving links, independently of source order.
  const inserted = new Set();
  for (const row of remote.tasks) {
    const deliveryKey = "delivery/" + row.id;
    delete decisions[deliveryKey];
    delete decisions["project/" + row.id];
    const current = tasks.get(row.id);
    const prior = previous("task", row);
    if (current && (current.createdAt !== row.createdAt || (prior?.born && prior.born !== digest(row.createdAt)))) {
      mismatched.add(row.id);
      continue;
    }
    if (!current && (prior || unavailable.has(row.id) || rejected.has(row.projectId))) continue;
    if (row.deliverySeries?.length) {
      // Keep a series intact. A suffix cannot safely stand in for a missing
      // prefix. The ledger still records the actual, unfiltered peer snapshot.
      const otherOwners = new Set();
      const allowed = row.deliverySeries.filter(group => {
        let available = true;
        for (const version of group.versions) {
          const owner = owners.get(deliveryBinding(group.key, version));
          if (!owner || owner.id === row.id) continue;
          otherOwners.add(owner);
          available = false;
        }
        return available;
      });
      if (allowed.length !== row.deliverySeries.length) {
        const fingerprint = digest([row.createdAt, row.deliverySeries,
          Array.from(otherOwners, task => [task.id, task.createdAt, task.deliverySeries])]);
        decisions[deliveryKey] = fingerprint;
        if (reviewed?.[deliveryKey] !== fingerprint) heldDeliveries.add(row.id);
        if (allowed.length) row.deliverySeries = allowed;
        else delete row.deliverySeries;
      }
    }
    if (current) continue;
    const task = { ...row, relations: [] };
    // Projects imported together with their history are not yet in this
    // index. Only a project already archived on this installation is gated.
    if (projects.get(task.projectId)?.archived) {
      const id = digest([keyOf("task", row), "projectId", digest(null), digest(task.projectId)]);
      conflicts.push({ id, ...detail("task", row, "projectId", archiveReason(),
        comparison(null, task.projectId, "projectId", projects)) });
      if (choices[id] === "local") decisions["project/" + row.id] = assignment(row, null, task.projectId);
      if (choices[id] !== "incoming") task.projectId = null;
    }
    tasks.set(row.id, task);
    native.set(row.id, task);
    inserted.add(row.id);
    merged.tasks.push(task);
  }

  function update(kind, target, before, source, project) {
    const id = keyOf(kind, source, project);
    const base = baseline?.rows[id], hashes = nextBaseline.rows[id];
    const result = {};
    if (target.createdAt !== source.createdAt || (base?.born && base.born !== hashes.born)) {
      skipped(kind, target, t("本机与来源记录的创建时间不同"));
      return false;
    }
    const task = kind === "task";
    const changed = [];
    let progressChange, progressChoice, checklistDiffers = false, checklistChange = false;
    const describe = (field, reason, here, there) =>
      detail(kind, before, field, reason, { ...(task && { taskId: target.id }), ...comparison(here, there, field, projects) });
    if (task) permitted.add(source.id);
    const closed = task && (target.status === "done" || source.status === "done");
    const accepted = task && (currentAcceptanceReceipt(target) || target.needsAcceptanceReview === true);
    let adoptedScope = false;
    for (const field of fields[kind]) {
      if (field === "followUpDate" && !Object.hasOwn(source, field)) continue;
      const here = value(before, field), there = value(source, field);
      if (["relations", "reportedFiles", "deliverySeries"].includes(field)) continue;
      const current = digest(here);
      if (current === hashes[field]) continue;
      if (field === "subtasks") checklistDiffers = true;
      const archive = kind === "project" && field === "archived";
      const reviewKey = archive ? "archive/" + source.id : field === "projectId" ? "project/" + source.id : null;
      const decision = archive ? digest([here, there]) : reviewKey ? assignment(source, here, there) : null;
      if (reviewKey && reviewed?.[reviewKey] === decision) {
        decisions[reviewKey] = decision;
        result.kept = true;
        continue;
      }
      if (!uncertain && hashes[field] === base?.[field]) {
        retained.push(describe(field, t("只有本机改过此项"), here, there));
        result.kept = true;
        continue;
      }
      if (field === "source") {
        // Detaches, reassignments and stale sources remain local decisions.
        const linked = there && tasks.get(there.taskId);
        if (!uncertain && here && linked && current === base?.source && here.taskId === there.taskId &&
            here.createdAt === there.createdAt && !linked.archived && !mismatched.has(there.taskId) &&
            linked.projectId === project && linked.createdAt === there.createdAt && linked.updatedAt === there.updatedAt &&
            target.text === source.text && target.kind === source.kind) {
          target.source.updatedAt = there.updatedAt;
          automatic.push(describe(field, t("来源与本机任务一致"), here, there));
          result.updated = true;
        } else {
          retained.push(describe(field, t("需要在本机重新核对来源"), here, there));
          result.skipped = true;
        }
        continue;
      }
      // Compare the scope that was actually accepted. A goal's derived
      // status is not a new goal. Portable checklist IDs are positional,
      // so their only varying fields here are the text and completion bit.
      const scope = accepted && (field === "acceptanceCriteria" || field === "nextSteps" || field === "subtasks" ||
        (field === "goal" && here.text !== there.text) || (field === "title" && !before.goal?.text));
      const protectedField = (closed && !["pinned", "tags", "notes", "priority", "dueDate"].includes(field)) ||
        (field === "projectId" && (rejected.has(there) || target.workspaceId || target.externalRefs?.length)) ||
        (field === "goal" && target.goal?.source === "session") ||
        (["issues", "milestones", "subtasks"].includes(field) && target[field]?.some(entry =>
          entry.sessionId || entry.seq != null || (entry.source && entry.source !== "manual")));
      if (target.archived || field === "archived" || (!scope && protectedField)) {
        const review = closed && field === "status" && source.status === "done" && target.status !== "done" && !target.archived;
        if (archive) decisions[reviewKey] = decision;
        retained.push({ ...describe(field, target.archived || field === "archived" ? t("归档状态由本机管理") :
          closed ? t("完成和验收需在本机独立确认") : t("保留本机关联与原始依据"), here, there), review });
        result.skipped = true;
        continue;
      }
      const actor = task ? provenance(source, field, authors) : {};
      // A portable card loses machine history, and the last manual edit may
      // have aged out. Ask before discarding a non-checklist percentage.
      const unverified = task && !actor.by && (target.origin === "auto" ||
        (field === "progress" && Number.isFinite(there) && there !== progressFromSubtasks(source.subtasks) &&
          digest(value(before, "subtasks")) !== hashes.subtasks));
      const original = field === "followUpDate" && base && !base[field] ? digest(null) : base?.[field];
      // A peer that kept an archived project unassigned must not silently
      // erase the original assignment on the return trip.
      const archivedAssignment = field === "projectId" && projects.get(there)?.archived;
      const confirm = scope || archivedAssignment || (field === "projectId" && here && (!there || archivedPeers.has(here))) ||
        uncertain || unverified || current !== original || target.lockedFields?.includes(field) ||
        (kind === "memory" && (field === "disabledAt" && !there || field === "expiresOn" && here && (!there || there > here)));
      if (confirm) {
        const choice = digest([id, field, current, hashes[field]]);
        conflicts.push({ id: choice, ...describe(field, scope ? t("采用此项会使本机原验收失效，请重新核对。") :
          archivedAssignment ? archiveReason() : unverified ? t("改动来源不明，请核对后选择") :
          target.lockedFields?.includes(field) ? t("本机已固定此项") : t("两端内容不同，请选择保留哪一份"), here, there) });
        if (choices[choice] !== "incoming") {
          if (field === "progress") progressChoice = choices[choice] ?? "pending";
          // A confirmed local choice is itself a change, even when we
          // already sent exactly this value. Send it once on the next turn.
          // Automatic skips (e.g. local-only acceptance) must not undo the
          // peer's independent decision or start an endless reply loop.
          if (choices[choice] === "local") {
            if (reviewKey) decisions[reviewKey] = decision;
            // Keeping an acceptance local is not an instruction to
            // overwrite the peer's new scope on the return trip.
            if (!scope) touched.add(id);
          }
          result.kept = true;
          continue;
        }
      } else if (field !== "progress") automatic.push(describe(field, t("只有来源端改过此项"), here, there));
      if (field === "progress") progressChange = { field, here, there, actor, confirm };
      else if (task && (actor.by === "user" || confirm)) changed.push({ field, here, there, actor });
      if (source[field] === undefined) delete target[field];
      else target[field] = source[field];
      if (scope) adoptedScope = true;
      if (field === "subtasks") checklistChange = true;
      if (field !== "progress") result.updated = true;
    }
    // A progress decision is independent of the checklist decision. The
    // same percentage can come back with a changed (even empty) checklist
    // and no scalar delta. Check authorship before treating it as derived.
    if (progressChange || checklistChange) {
      const actor = progressChange?.actor ?? provenance(source, "progress", authors);
      const incomingManual = target.progress === source.progress && actor.by === "user" &&
        (actor.locked || source.progress !== progressFromSubtasks(source.subtasks));
      const local = target.history?.findLast(entry => entry.kind === "progress");
      const recorded = local?.by === "user" && local.to === target.progress;
      const localManual = !progressChange && recorded && target.progress !== progressFromSubtasks(before.subtasks);
      const independent = Number.isFinite(target.progress) &&
        (progressChoice || progressChange?.confirm || incomingManual || localManual);
      let derived = false;
      if (checklistDiffers && !independent) {
        if (!checklistChange && !target.subtasks?.length) {
          // Rejecting the peer's only item also rejects its automatic 100%.
          target.progress = before.progress;
          derived = true;
        } else {
          derived = syncProgressFromSubtasks(target, {
            clearWhenEmpty: checklistChange && !progressChange && !!before.subtasks?.length,
          });
        }
      }
      if (derived) {
        const kept = target.progress === before.progress;
        (kept ? retained : automatic).push(detail(kind, target, "progress", t("按最终清单计算进度")));
        result.kept = true;
      } else if (progressChange) {
        const { here, there, actor, confirm } = progressChange;
        if (!confirm) automatic.push(describe("progress", t("只有来源端改过此项"), here, there));
        if (actor.by === "user" || confirm) changed.push(progressChange);
      } else if (progressChoice === "local" && checklistChange && !recorded && Number.isFinite(target.progress) &&
          target.progress !== progressFromSubtasks(target.subtasks)) {
        // Keeping a formerly derived value against another checklist is a
        // new manual decision. Carry its provenance back without adding a lock.
        changed.push({ field: "progress", here: before.progress, there: target.progress, actor: {} });
      }
      if (target.progress !== before.progress) result.updated = true;
    }
    if (task && heldDeliveries.has(source.id)) {
      retained.push(detail(kind, target, "deliverySeries", deliveryReason()));
      result.skipped = true;
    }
    if (task && !target.archived && target.status !== "done") {
      const files = {}, versions = {}, links = {};
      appendDeliveries(target, before, source, base, files, versions);
      addLinks(target, source, base, links);
      for (const [field, outcome] of [["reportedFiles", files], ["deliverySeries", versions], ["relations", links]]) {
        if (outcome.skipped) retained.push(detail(kind, target, field, t("与本机已有版本或关系冲突")));
        if (outcome.updated) automatic.push(detail(kind, target, field, t("仅追加新增内容")));
        result.skipped ||= outcome.skipped;
        result.updated ||= outcome.updated;
      }
    } else if (task) {
      // These additive fields skip the scalar loop. A closed card may not
      // take new links or files, but its peer must see what was declined.
      for (const field of ["reportedFiles", "deliverySeries", "relations"]) {
        if (field === "deliverySeries" && decisions["delivery/" + source.id]) continue;
        if (digest(value(before, field)) === hashes[field] || (!uncertain && base?.[field] === hashes[field])) continue;
        retained.push(detail(kind, target, field, target.archived ? t("归档状态由本机管理") : t("完成和验收需在本机独立确认")));
        result.skipped = true;
      }
    }
    if (result.updated) {
      if (adoptedScope) {
        // Do not copy a peer receipt or settle any native proposal. A new
        // open item reopens work exactly like a local checklist edit.
        delete target.acceptedAt;
        delete target.acceptedScope;
        target.completionBasis = null;
        target.needsAcceptanceReview = true;
        reopenIfSubtasksUnfinished(target, before.subtasks);
        syncGoalStatus(target);
      }
      if (task) applyHumanChanges(target, changed);
      touched.add(id);
      // Preserve a later peer revision only on a clean fast-forward. A
      // divergent result always gets its own revision and requires re-review.
      if (task && !result.kept && !result.skipped && source.updatedAt > target.updatedAt &&
          ["relations", "reportedFiles", "deliverySeries"].every(key => digest(value(before, key)) === hashes[key])) {
        target.updatedAt = source.updatedAt;
      }
      else touch(target, source);
    }
    // A single row may include an editable note and a protected decision.
    // The latter still requires review even though the record was updated.
    if (result.updated && result.skipped) summary.partial = (summary.partial || 0) + 1;
    summary[result.updated ? "updated" : result.skipped ? "skipped" : result.kept ? "kept" : "unchanged"]++;
    return !!result.updated;
  }

  function addLinks(target, source, base, result) {
    for (const edge of source.relations) {
      if (base?.edges?.includes(digest(edge))) continue;
      const taskId = original(edge.taskId);
      if (target.relations?.some(row => row.taskId === taskId && row.type === edge.type)) continue;
      if (mismatched.has(edge.taskId) || !native.has(taskId) ||
          (edge.type === "parent" && target.relations?.some(row => row.type === "parent"))) {
        result.skipped = true;
        continue;
      }
      try {
        target.relations = editRelation(merged.tasks, target, { ...edge, taskId }, native);
        result.updated = true;
      } catch (error) {
        if (error.code !== "invalid-input") throw error;
        result.skipped = true;
      }
    }
  }

  const priorProjects = new Map(local.projects.map(row => [row.id, row]));
  for (const row of remote.projects) {
    if (rejected.has(row.id)) { skipped("project", row); continue; }
    let target = projects.get(row.id);
    const before = priorProjects.get(row.id);
    if (!target) {
      target = { ...row, memories: [] };
      merged.projects.push(target);
      projects.set(row.id, target);
      addedRow("project", row);
      summary.added++;
    } else update("project", target, before, row);
  }
  const priorTasks = new Map(local.tasks.map(row => [row.id, row]));
  for (const row of remote.tasks) {
    const target = tasks.get(row.id);
    if (!target) { skipped("task", row); continue; }
    if (inserted.has(row.id)) {
      permitted.add(row.id);
      const links = {};
      addLinks(target, row, null, links);
      if (links.skipped) retained.push(detail("task", row, "relations", t("与本机已有版本或关系冲突")));
      if (heldDeliveries.has(row.id)) retained.push(detail("task", row, "deliverySeries", deliveryReason()));
      const partial = links.skipped || heldDeliveries.has(row.id);
      if (partial) summary.partial = (summary.partial || 0) + 1;
      if (partial || target.projectId !== row.projectId) touch(target, row);
      addedRow("task", row);
      summary.added++;
    } else update("task", target, priorTasks.get(row.id), row);
  }
  // Resolve memory sources only after task field choices are known.
  for (const row of remote.projects) {
    if (rejected.has(row.id)) continue;
    const target = projects.get(row.id), before = priorProjects.get(row.id);
    const added = [];
    let changed = false;
    for (const memory of row.memories || []) {
      const old = target.memories?.find(item => item.id === memory.id);
      if (before && target.archived) { skipped("memory", memory, t("归档状态由本机管理")); continue; }
      // Text and kind are unique within a project, even when the two
      // independently created memories have distinct IDs. Do not combine
      // the two owners' citations, approval state or expiry.
      const duplicate = candidate => target.memories?.find(item => item !== old && sameMemoryContent(item, candidate)) ||
        added.find(item => sameMemoryContent(item, candidate));
      const match = duplicate(memory);
      const base = previous("memory", memory, row.id);
      const hashes = nextBaseline.rows[keyOf("memory", memory, row.id)];
      const held = base?.duplicate && base.born === hashes.born;
      // A local change to one field can combine with a peer edit to the
      // other. If such a split could create a duplicate, retain the entire
      // memory rather than presenting field choices we cannot honour.
      const mayKeep = field => old && (uncertain || digest(old[field]) !== base?.[field]);
      if ((!old || !sameMemoryContent(old, memory)) && (match ||
          (mayKeep("text") && duplicate({ text: old.text, kind: memory.kind })) ||
          (mayKeep("kind") && duplicate({ text: memory.text, kind: old.kind })))) {
        // Linked tasks carry the whole project. Remember a reviewed pair
        // only as a digest in the ordinary inbound baseline. Never mark a
        // previously deleted row, or re-use approval after either side edits.
        if (!old && match && (!base || held)) {
          hashes.duplicate = digest([match, memory]);
          if (!uncertain && !reset && hashes.duplicate === base?.duplicate) {
            summary.unchanged++;
            continue;
          }
        }
        skipped("memory", memory, t("本机已有同分类、同内容的记忆，请核对来源和有效期"));
        continue;
      }
      if (old) {
        const prior = before.memories.find(item => item.id === memory.id);
        if (update("memory", old, prior, memory, row.id)) changed = true;
      } else if (base && !(held && (base.text !== hashes.text || base.kind !== hashes.kind))) skipped("memory", memory);
      else {
        remapSource(memory);
        added.push(memory);
        addedRow("memory", memory);
        summary.added++;
      }
    }
    if (added.length) target.memories = added.concat(target.memories || []);
    if (before && (added.length || changed)) touch(target, row);
  }
  const priorIdeas = new Map(local.ideas.map(row => [row.id, row]));
  const ideas = new Map(merged.ideas.map(row => [row.id, row]));
  for (const row of remote.ideas) {
    const target = ideas.get(row.id);
    if (target) update("idea", target, priorIdeas.get(row.id), row);
    else if (previous("idea", row)) skipped("idea", row);
    else { merged.ideas.push(row); addedRow("idea", row); summary.added++; }
  }

  // Concurrent follow-ups have distinct identities. Show both, ask before
  // importing and preserve each task rather than coalescing their histories.
  const followUps = new Map();
  for (const task of merged.tasks) {
    if (task.archived || !portfolioActionKind(task)) continue;
    const parent = task.relations?.find(edge => edge.type === "parent")?.taskId;
    if (!parent) continue;
    const group = followUps.get(parent) || { count: 0, added: false };
    group.count++;
    group.added ||= inserted.has(task.id);
    followUps.set(parent, group);
  }
  for (const group of followUps.values()) {
    if (group.added && group.count > 1) summary.parallelActions = (summary.parallelActions || 0) + 1;
  }

  // Reproject the final state to verify limits, links and alias uniqueness.
  // Scope each binding to the same task as well as the precise revision.
  const final = portableState(merged);
  owners.clear();
  const bindings = new Map();
  for (const task of remote.tasks) if (permitted.has(task.id)) revisions(task, id => owners.set(id, task.id));
  const inverse = new Map(Array.from(final.bindings, ([native, portable]) => [portable, native]));
  for (const task of final.backup.state.tasks) revisions(task, id => {
    if (owners.get(id) === task.id) bindings.set(id, inverse.get(id));
  });
  if (Object.keys(decisions).length) nextBaseline.reviewed = decisions;
  return { merged, nextBaseline, summary, conflicts, automatic, retained, bindings, touched };
}
