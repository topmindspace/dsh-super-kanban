// The timer only checks indexes. Optional model work needs a separate grant
// and an exclusive claim for that activity. Neither enters state.json.
import fs from "node:fs";
import { dirname, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { badRequest, conflict, validSessionId } from "./http.mjs";
import { t } from "./i18n.mjs";
import { LOCAL_TOOLS } from "./source-records.mjs";
import { readSidecarBytes, writeSidecar, unavailable } from "./private-sidecar.mjs";

const MAX_ROWS = 2000, MAX_BYTES = 2 * 1024 * 1024;
const INTERVAL = 300000, WINDOW = 7 * 86400000, LEGACY_LIMIT = 12;
const dailyLimit = data => data.automation?.dailyLimit ?? LEGACY_LIMIT;
const exhausted = data => data.today >= (dailyLimit(data) || Number.MAX_SAFE_INTEGER);
const file = dir => join(dir, "intake-watch.json");
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const validAt = at => Number.isSafeInteger(at) && at > 0 && at <= 8640000000000000;
const recent = (at, now) => at >= now - WINDOW && at <= now + INTERVAL;
const fields = (value, keys) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const invalid = () => badRequest(t("请检查查询条件和工具参数。"));
const stale = () => conflict(t("来源设置已变化，请重新扫描"));
const empty = (boardId, standalone) => ({ version: 1, boardId, standalone, revision: "initial",
  tools: [], lastCheckedAt: 0, incomplete: false, rows: [] });

function validTools(tools, standalone) {
  return Array.isArray(tools) && tools.length <= LOCAL_TOOLS.length && new Set(tools).size === tools.length &&
    tools.every(tool => standalone ? tool === "dsh" || (LOCAL_TOOLS.includes(tool) && tool !== "minimax")
      : LOCAL_TOOLS.includes(tool));
}
const validDate = value => typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));
function validTarget(value, revision = false) {
  return fields(value, revision ? ["id", "createdAt", "updatedAt"] : ["id", "createdAt"]) &&
    validSessionId(value.id) && validDate(value.createdAt) && (!revision || validDate(value.updatedAt));
}
const validName = (text, limit) => typeof text === "string" && text.trim() && text.length <= limit && !/\p{Cc}/u.test(text);
function validAutomation(value, stored = false) {
  const keys = ["mode", "provider", "model"];
  if (stored) keys.push("since");
  if (value?.dailyLimit !== undefined) {
    if (!Number.isSafeInteger(value.dailyLimit) || value.dailyLimit < 0) return false;
    keys.push("dailyLimit");
  }
  if (value?.evidenceMode !== undefined) {
    if (value.evidenceMode !== "excerpts") return false;
    keys.push("evidenceMode");
  }
  return fields(value, keys) && ["suggest", "apply"].includes(value.mode) &&
    validName(value.provider, 100) && validName(value.model, 200) && (!stored || validAt(value.since));
}
function sameScope(prior, tools, config) {
  return prior.automation && tools.length === prior.tools.length && tools.every(tool => prior.tools.includes(tool)) &&
    ["mode", "provider", "model", "evidenceMode"].every(key => prior.automation[key] === config[key]);
}
function validDecision(value, stored = false) {
  if (stored && value?.kind === "processing") return fields(value, ["kind", "claimedAt"]) && validAt(value.claimedAt);
  if (!["action", "update", "skip", "duplicate", "review"].includes(value?.kind)) return false;
  const keys = ["kind"];
  if (value.version !== undefined) {
    if (!digest(value.version)) return false;
    keys.push("version");
  }
  if (value.target !== undefined) {
    if (value.kind !== "update" || !validTarget(value.target, true)) return false;
    keys.push("target");
  }
  return fields(value, keys);
}

function read(dir, boardId, standalone) {
  if (!digest(boardId) || typeof standalone !== "boolean") throw unavailable();
  for (const folder of standalone ? [dirname(dir), dir] : [dir]) {
    const stat = fs.lstatSync(folder, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw unavailable();
  }
  const bytes = readSidecarBytes(file(dir), MAX_BYTES);
  if (!bytes) return empty(boardId, standalone);
  let value;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return validate(value, boardId, standalone);
  } catch {
    const error = unavailable();
    // An explicit repair may discard this exact malformed receipt only.
    // Never offer it for a newer format, another board, an unreadable
    // file or a redirect. File and directory checks happen above.
    if ((value?.version === undefined || [1, 2].includes(value.version)) &&
        (value?.boardId === undefined || value.boardId === boardId) &&
        (value?.standalone === undefined || value.standalone === standalone)) {
      error.repairRevision = createHash("sha256").update(bytes).digest("hex");
    }
    throw error;
  }
}

function validate(value, boardId, standalone) {
  // A v1 grant is always metadata-only. Never infer consent from a stored
  // tool list or accept a partially upgraded file.
  const keys = Object.keys(empty(boardId, standalone));
  if (value?.epoch !== undefined) {
    if (typeof value.epoch !== "string" || !/^[a-f0-9-]{36}$/.test(value.epoch)) throw unavailable();
    keys.push("epoch");
  }
  // Switching to tracking alone may retain today's aggregate usage, never
  // the model, permission or decisions. Clearing tracking removes both.
  if (value?.version === 2 || value?.today !== undefined) keys.push("lastClaim", "today");
  if (value?.version === 2) keys.push("automation", "created", "updated", "through");
  if (value?.version === 2 && value.recent !== undefined) {
    keys.push("recent");
    if (!Array.isArray(value.recent) || value.recent.length > 12 ||
        value.recent.some(entry => !fields(entry, ["task", "at", "applied"]) || !validTarget(entry.task) ||
          !validAt(entry.at) || !["created", "updated"].includes(entry.applied))) throw unavailable();
  }
  if (!fields(value, keys) || ![1, 2].includes(value.version) || value.boardId !== boardId ||
      value.standalone !== standalone || typeof value.revision !== "string" ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value.revision) ||
      !validTools(value.tools, standalone) || (value.lastCheckedAt !== 0 && !validAt(value.lastCheckedAt)) ||
      typeof value.incomplete !== "boolean" || !Array.isArray(value.rows) || value.rows.length > MAX_ROWS) throw unavailable();
  if (value.today !== undefined && (!value.tools.length || !Number.isSafeInteger(value.today) || value.today < 0 ||
      (value.today ? !validAt(value.lastClaim) : value.lastClaim !== 0))) throw unavailable();
  if (value.version === 2 && (!validAutomation(value.automation, true) ||
      !validAt(value.through) || value.through < value.automation.since ||
      (value.automation.dailyLimit === undefined && value.today > LEGACY_LIMIT) ||
      ![value.created, value.updated].every(n => Number.isSafeInteger(n) && n >= 0))) throw unavailable();
  const seen = new Set();
  for (const row of value.rows) {
    const keys = ["tool", "digest", "at", "pending"];
    if (row?.target !== undefined) keys.push("target");
    if (row?.decision !== undefined) {
      if (!value.automation || !row.pending || row.at <= value.automation.since || !validDecision(row.decision, true)) throw unavailable();
      keys.push("decision");
    }
    if (!fields(row, keys) || !value.tools.includes(row.tool) || !validAt(row.at) || !digest(row.digest) ||
        seen.has(row.digest) || typeof row.pending !== "boolean" ||
        (row.target !== undefined && !validTarget(row.target))) throw unavailable();
    seen.add(row.digest);
  }
  return value;
}

// The Mini App's Node service may start before any page asks for the board.
export function hasIntakeWatch(dataDir) {
  try {
    const dir = join(dataDir, "super-kanban");
    const boardId = createHash("sha256").update(JSON.stringify(["board/v1", true, dir])).digest("hex");
    return read(dir, boardId, true).tools.length > 0;
  } catch { return false; }
}

export function createIntakeWatch({ dataDir, withCurrentBoard, standalone, boardId, epoch = () => undefined, blocked, scan, onChange,
  validateAutomation, onActivity,
  now = Date.now, repeat = setInterval, cancel = clearInterval }) {
  let timer, active, stopped = false, delayed = false, suspended = false;
  function permitted(config) {
    if (!config) return false;
    const { since, ...grant } = config;
    try { return validateAutomation?.(grant) === true; }
    catch { return false; }
  }
  const eligible = (data, row, at) => data.automation && row.pending && !row.decision &&
    row.at > data.through && row.at <= at;
  function retire(row) {
    row.pending = false;
    delete row.decision;
  }
  const load = () => {
    if (suspended) throw unavailable();
    const data = read(dataDir, boardId(), standalone);
    // Board replacement commits a new epoch atomically with state.json.
    // A crash before clearing this file cannot revive the previous grant.
    // Before the first replacement both the legacy board and grant omit it.
    if (data.epoch !== epoch()) return empty(data.boardId, standalone);
    const at = now();
    if (data.today && at > data.lastClaim && new Date(at).toDateString() !== new Date(data.lastClaim).toDateString()) {
      data.today = data.lastClaim = 0;
    }
    // Activity ages out of the inbox. A user-approved match must survive a
    // quiet project resuming later, until the grant is withdrawn or pruned.
    data.rows = data.rows.filter(row => {
      if (recent(row.at, at) || (data.automation && row.at > at)) {
        // A previous process may have dispatched before disappearing. Leave
        // that item for a person instead of silently charging a second time.
        if (row.decision?.kind === "processing" && at - row.decision.claimedAt >= INTERVAL) {
          row.decision = { kind: "review" };
        }
        return true;
      }
      retire(row);
      return !!row.target;
    });
    return data;
  };
  function project(internal) {
    let data, failed = false;
    try { data = load(); }
    catch (error) {
      data = empty(null, standalone);
      failed = true;
      if (error.repairRevision) data.revision = error.repairRevision;
    }
    const { revision, tools, lastCheckedAt } = data;
    const pending = new Map(), bindings = new Map();
    const stats = { queued: 0, processing: 0, action: 0, update: 0, skip: 0, duplicate: 0, review: 0,
      created: data.created ?? 0, updated: data.updated ?? 0, today: data.today ?? 0, limit: dailyLimit(data) };
    const at = now();
    for (const item of data.rows) {
      const { pending: unread, ...row } = item;
      if (row.decision) stats[row.decision.kind]++;
      else if (eligible(data, item, at)) {
        stats.queued++;
        if (internal) row.queued = true;
      }
      if (unread) pending.set(row.digest, row);
      if (row.target) bindings.set(row.digest, row.target);
    }
    return { revision, tools, enabled: tools.length > 0, lastCheckedAt, incomplete: data.incomplete || delayed,
      automation: data.automation ?? null, stats,
      paused: !!data.automation && (stopped || blocked() || exhausted(data) || !permitted(data.automation)),
      running: active?.revision === revision, unavailable: failed, recoverable: failed && digest(revision),
      ...(internal ? { pending, bindings } : { pending: pending.size, ...(data.recent && { recent: data.recent }) }) };
  }
  const snapshot = () => project(false);
  const view = () => project(true);
  function save(data) {
    if (data.rows.length > MAX_ROWS) {
      // Keep explicit append targets ahead of unbound suggestions, then
      // take each tool's newest first so busy indexes cannot starve others.
      const counts = new Map();
      data.rows.sort((a, b) => b.at - a.at);
      const ranked = data.rows.map(row => {
        const rank = row.target ? -2 : row.decision ? -1 : counts.get(row.tool) || 0;
        if (rank >= 0) counts.set(row.tool, rank + 1);
        return { rank, row };
      }).sort((a, b) => a.rank - b.rank);
      data.rows = ranked.slice(0, MAX_ROWS).map(item => item.row);
      // If a receipt must be pruned, never let its rediscovery turn into
      // a second paid dispatch. Older activity stays available manually.
      if (data.automation) for (const { row } of ranked.slice(MAX_ROWS)) {
        if (row.decision || !row.pending) data.through = Math.max(data.through, row.at);
      }
      data.incomplete = true;
    }
    writeSidecar(file(dataDir), { ...data, epoch: epoch() }, MAX_BYTES);
  }
  function abort() {
    const previous = active;
    active = null;
    previous?.controller.abort();
  }
  function arm(enabled) {
    if (!enabled || stopped) {
      if (timer != null) cancel(timer);
      timer = null;
      abort();
    } else if (timer == null) {
      timer = repeat(tick, INTERVAL);
      timer.unref?.();
    }
  }
  function check(data, revision) {
    if (stopped || blocked() || data.revision !== revision) throw stale();
  }

  // The revision protects grants, not the read cursor. Merge fresh results
  // into the *latest* cursor under the board lease after all index I/O.
  async function collect(job, initial) {
    let result, schedule = false;
    const { tools } = initial;
    try {
      result = await scan(tools, job.controller.signal);
      if (!Array.isArray(result?.rows) || typeof result.incomplete !== "boolean" ||
          result.rows.some(row => !tools.includes(row?.tool) || !digest(row.digest) || !validAt(row.at))) {
        throw unavailable();
      }
    } catch { result = { rows: [], incomplete: true }; }
    if (job !== active) return;
    try {
      withCurrentBoard(() => {
        const data = load(), at = now();
        check(data, job.revision);
        const latest = new Map(data.rows.map(row => [row.digest, row]));
        const found = new Set();
        for (const row of result.rows) {
          if (!recent(row.at, at)) continue;
          const prior = latest.get(row.digest);
          if (prior && prior.tool !== row.tool) throw unavailable();
          found.add(row.digest);
          if (!prior || row.at > prior.at) {
            const entry = { tool: row.tool, digest: row.digest, at: row.at, pending: true };
            if (prior?.target) entry.target = prior.target;
            if (data.automation && row.at > at && row.at > data.automation.since) entry.decision = { kind: "review" };
            latest.set(row.digest, entry);
          }
        }
        // A slower service can finish after another has reported new activity.
        // Retire only the original unread stamp, never a later turn or binding.
        if (!result.incomplete) for (const row of initial.rows) {
          const current = latest.get(row.digest);
          if (row.pending && !found.has(row.digest) && current?.at === row.at) retire(current);
        }
        data.rows = [...latest.values()];
        data.lastCheckedAt = at;
        data.incomplete = result.incomplete;
        save(data);
        schedule = !!data.automation && !exhausted(data) &&
          data.rows.some(row => eligible(data, row, at)) && permitted(data.automation);
      });
      delayed = false;
    } catch { delayed = true; }
    active = null;
    onChange();
    // No async I/O under the board lease. The consumer claims each current
    // activity separately before reading any transcript or calling a model.
    if (schedule && !stopped && onActivity) {
      const failed = () => { if (!stopped && snapshot().revision === job.revision) delayed = true; };
      try { Promise.resolve(onActivity(job.revision)).catch(failed); }
      catch { failed(); }
    }
  }
  function run(data) {
    arm(data.tools.length);
    if (!data.tools.length) return;
    if (active?.revision === data.revision) return active.done;
    abort();
    const job = active = { controller: new AbortController(), revision: data.revision };
    job.done = collect(job, data);
    return job.done;
  }
  async function tick() {
    if (stopped) return;
    try {
      const data = load();
      if (blocked()) {
        // Keep an existing local grant dormant until the board recovers.
        delayed = !!data.tools.length;
        abort();
        arm(data.tools.length);
        return;
      }
      await run(data);
    } catch { delayed = true; abort(); }
  }
  function configure(payload) {
    const keys = ["tools", "expectedRevision"];
    if (payload?.recover === true) keys.push("recover");
    if (payload?.automation !== undefined) keys.push("automation");
    if (!fields(payload, keys) || !validTools(payload.tools, standalone)) throw invalid();
    const config = payload.automation;
    if (payload.recover && (payload.tools.length || Object.hasOwn(payload, "automation"))) throw invalid();
    if (config != null && (!payload.tools.length || !validAutomation(config))) throw invalid();
    const data = withCurrentBoard(() => {
      if (payload.recover) {
        let revision;
        try { read(dataDir, boardId(), standalone); }
        catch (error) { revision = error.repairRevision; }
        if (!revision) throw stale();
        check({ revision }, payload.expectedRevision);
        const cleared = { ...empty(boardId(), standalone), revision: randomUUID() };
        save(cleared);
        suspended = false;
        return cleared;
      }
      const prior = load();
      check(prior, payload.expectedRevision);
      if (config && !permitted(config)) throw stale();
      const revision = randomUUID(), tools = [...payload.tools];
      // A quota edit can resume already authorized work. Pending requests
      // from the old revision may have reached a model: never replay them.
      const automation = config && { ...config };
      // Only an explicit limit can carry more claims than a legacy grant
      // could have made, including when reverting to its daily allowance.
      if (automation && automation.dailyLimit === undefined && prior.today > LEGACY_LIMIT) {
        automation.dailyLimit = LEGACY_LIMIT;
      }
      if (automation && sameScope(prior, tools, automation)) {
        const next = { ...prior, revision, tools, automation: { ...automation, since: prior.automation.since } };
        for (const row of next.rows) {
          if (row.decision?.kind === "processing") row.decision = { kind: "review" };
        }
        save(next);
        return next;
      }
      const since = now();
      const next = { ...empty(prior.boardId, standalone), revision, tools,
        rows: prior.rows.filter(row => tools.includes(row.tool)) };
      if (automation) Object.assign(next, { version: 2, automation: { ...automation, since },
        through: since, created: 0, updated: 0 });
      if (tools.length && (automation || prior.today)) {
        next.today = prior.today ?? 0;
        next.lastClaim = prior.lastClaim ?? 0;
      }
      for (const row of next.rows) {
        delete row.decision;
        if (config && row.pending && row.at > since) row.decision = { kind: "review" };
      }
      save(next);
      return next;
    });
    delayed = false;
    void run(data);
    onChange();
    return snapshot();
  }
  // Claim before any model work, durably and under the same lock as
  // acknowledgements. Even timeout, process exit or an unparseable result
  // consumes this claim and one local daily slot.
  function decide(revision, activity, decision) {
    let changed;
    try {
      changed = withCurrentBoard(() => {
        const data = load(), at = now();
        check(data, revision);
        if (!permitted(data.automation)) return false;
        const row = data.rows.find(item => item.digest === activity?.digest);
        if (!row?.pending || row.tool !== activity.tool || row.at !== activity.at) return false;
        if (decision) {
          if (row.decision?.kind !== "processing") return false;
          row.decision = decision;
        } else {
          if (exhausted(data) || !eligible(data, row, at)) return false;
          data.lastClaim = at;
          data.today++;
          row.decision = { kind: "processing", claimedAt: at };
        }
        save(data);
        return true;
      });
    } catch { return false; }
    if (changed) onChange();
    return changed;
  }
  const claim = (revision, activity) => decide(revision, activity);
  const finish = (revision, activity, decision) => validDecision(decision) && decide(revision, activity, decision);
  async function refresh(payload) {
    if (!fields(payload, ["expectedRevision"])) throw invalid();
    const data = load();
    check(data, payload.expectedRevision);
    if (!data.tools.length) throw stale();
    await run(data);
    check(load(), payload.expectedRevision);
    return snapshot();
  }
  // Only trusted, revalidated selection receipts can reach this function.
  // Marking an old preview seen must not consume a newer turn.
  function ack(rows, expectedRevision) {
    const changed = withCurrentBoard(() => {
      const data = load(), at = now();
      check(data, expectedRevision === undefined ? data.revision : expectedRevision);
      const latest = new Map(data.rows.map(row => [row.digest, row]));
      let updated = false;
      for (const { tool, digest: key, at: stamp, target, applied, savedTask } of rows) {
        if (!data.tools.includes(tool)) continue;
        if (!digest(key) || !validAt(stamp) || (target !== undefined && !validTarget(target))) throw invalid();
        const prior = latest.get(key);
        if ((!target && !recent(stamp, at)) || stamp > at + INTERVAL ||
            (prior && (stamp < prior.at || tool !== prior.tool))) continue;
        if (applied !== undefined) {
          if (!["created", "updated"].includes(applied)) throw invalid();
          if (data.automation?.mode !== "apply" || expectedRevision === undefined || !permitted(data.automation) ||
              !prior?.pending || stamp !== prior.at ||
              !["processing", applied === "created" ? "action" : "update"].includes(prior.decision?.kind)) continue;
          data[applied]++;
          if (validTarget(savedTask)) {
            // Keep references only. Resolve the current title from the board
            // at display time, and never open a replacement with a reused ID.
            data.recent = [{ task: savedTask, applied, at }, ...(data.recent || [])].slice(0, 12);
          }
        }
        const entry = { ...prior, tool, digest: key, at: stamp, ...(target && { target }) };
        retire(entry);
        latest.set(key, entry);
        updated = true;
      }
      if (updated) {
        data.rows = [...latest.values()];
        save(data);
      }
      return updated;
    });
    if (changed) onChange();
    return snapshot();
  }
  function reset() {
    arm(false);
    // When no durable epoch is available, stay suspended on write failure.
    suspended = !epoch();
    try {
      withCurrentBoard(() => {
        const data = read(dataDir, boardId(), standalone);
        if (data.tools.length && (!epoch() || data.epoch !== epoch())) {
          save({ ...empty(data.boardId, standalone), revision: randomUUID() });
        }
      });
      suspended = delayed = false;
    } catch { /* do not roll back a committed restore */ }
  }
  return { start: tick, stop() { stopped = true; arm(false); }, reset, snapshot, view,
    pending: () => view().pending, ack, claim, finish, commands: { "intake.watch": configure, "intake.check": refresh } };
}
