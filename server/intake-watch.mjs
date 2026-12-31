// Local, owner-approved monitoring of index activity. The timer has no model,
// transcript reader or task writer. The grant and cursors never enter state.json.
import fs from "node:fs";
import { dirname, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { badRequest, conflict, validSessionId } from "./http.mjs";
import { t } from "./i18n.mjs";
import { LOCAL_TOOLS } from "./source-records.mjs";
import { regular, readSidecar, writeSidecar, unavailable } from "./private-sidecar.mjs";

const MAX_ROWS = 2000, MAX_BYTES = 2 * 1024 * 1024;
const INTERVAL = 300000, WINDOW = 7 * 86400000;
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
function validTarget(value) {
  return fields(value, ["id", "createdAt"]) && validSessionId(value.id) && typeof value.createdAt === "string" &&
    value.createdAt.length <= 40 && Number.isFinite(Date.parse(value.createdAt));
}

function read(dir, boardId, standalone) {
  if (!digest(boardId) || typeof standalone !== "boolean") throw unavailable();
  for (const folder of standalone ? [dirname(dir), dir] : [dir]) {
    const stat = fs.lstatSync(folder, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw unavailable();
  }
  const initial = empty(boardId, standalone);
  if (!regular(file(dir), MAX_BYTES)) return initial;
  const value = readSidecar(file(dir), MAX_BYTES);
  if (!fields(value, Object.keys(initial)) || value.version !== 1 || value.boardId !== boardId ||
      value.standalone !== standalone || typeof value.revision !== "string" ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value.revision) ||
      !validTools(value.tools, standalone) || (value.lastCheckedAt !== 0 && !validAt(value.lastCheckedAt)) ||
      typeof value.incomplete !== "boolean" || !Array.isArray(value.rows) || value.rows.length > MAX_ROWS) throw unavailable();
  const seen = new Set();
  for (const row of value.rows) {
    const keys = ["tool", "digest", "at", "pending"];
    if (row?.target !== undefined) keys.push("target");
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

export function createIntakeWatch({ dataDir, withCurrentBoard, standalone, boardId, blocked, scan, onChange,
  now = Date.now, repeat = setInterval, cancel = clearInterval }) {
  let timer, active, stopped = false, delayed = false, suspended = false;
  const load = () => {
    if (suspended) throw unavailable();
    const data = read(dataDir, boardId(), standalone);
    const at = now();
    // Activity ages out of the inbox. A user-approved match must survive a
    // quiet project resuming later, until the grant is withdrawn or pruned.
    data.rows = data.rows.filter(row => {
      if (recent(row.at, at)) return true;
      row.pending = false;
      return !!row.target;
    });
    return data;
  };
  function project(internal) {
    let data, failed = false;
    try { data = load(); }
    catch { data = empty(null, standalone); failed = true; }
    const { revision, tools, lastCheckedAt } = data;
    const pending = new Map(), bindings = new Map();
    for (const { pending: unread, ...row } of data.rows) {
      if (unread) pending.set(row.digest, row);
      if (row.target) bindings.set(row.digest, row.target);
    }
    return { revision, tools, enabled: tools.length > 0, lastCheckedAt, incomplete: data.incomplete || delayed,
      running: active?.revision === revision, unavailable: failed,
      ...(internal ? { pending, bindings } : { pending: pending.size }) };
  }
  const snapshot = () => project(false);
  const view = () => project(true);
  function save(data) {
    if (data.rows.length > MAX_ROWS) {
      // Keep explicit append targets ahead of unbound suggestions, then
      // take each tool's newest first so busy indexes cannot starve others.
      const counts = new Map();
      data.rows.sort((a, b) => b.at - a.at);
      data.rows = data.rows.map(row => {
        const rank = row.target ? -1 : counts.get(row.tool) || 0;
        if (!row.target) counts.set(row.tool, rank + 1);
        return { rank, row };
      }).sort((a, b) => a.rank - b.rank).slice(0, MAX_ROWS).map(item => item.row);
      data.incomplete = true;
    }
    writeSidecar(file(dataDir), data, MAX_BYTES);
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
    let result;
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
          if (!prior || row.at > prior.at) latest.set(row.digest, {
            ...prior, tool: row.tool, digest: row.digest, at: row.at, pending: true,
          });
        }
        // A slower service can finish after another has reported new activity.
        // Retire only the original unread stamp, never a later turn or binding.
        if (!result.incomplete) for (const row of initial.rows) {
          const current = latest.get(row.digest);
          if (row.pending && !found.has(row.digest) && current?.at === row.at) current.pending = false;
        }
        data.rows = [...latest.values()];
        data.lastCheckedAt = at;
        data.incomplete = result.incomplete;
        save(data);
      });
      delayed = false;
    } catch { delayed = true; }
    active = null;
    onChange();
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
    if (!fields(payload, ["tools", "expectedRevision"]) || !validTools(payload.tools, standalone)) throw invalid();
    const data = withCurrentBoard(() => {
      const prior = load();
      check(prior, payload.expectedRevision);
      const next = { ...empty(prior.boardId, standalone), revision: randomUUID(), tools: [...payload.tools],
        rows: prior.rows.filter(row => payload.tools.includes(row.tool)) };
      save(next);
      return next;
    });
    delayed = false;
    void run(data);
    onChange();
    return snapshot();
  }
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
      for (const { tool, digest: key, at: stamp, target } of rows) {
        if (!data.tools.includes(tool)) continue;
        if (!digest(key) || !validAt(stamp) || (target !== undefined && !validTarget(target))) throw invalid();
        const prior = latest.get(key);
        if ((!target && !recent(stamp, at)) || stamp > at + INTERVAL ||
            (prior && (stamp < prior.at || tool !== prior.tool))) continue;
        latest.set(key, { ...prior, tool, digest: key, at: stamp, pending: false, ...(target && { target }) });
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
    // A failed revocation must never restart a reader in this service.
    suspended = true;
    try {
      withCurrentBoard(() => {
        const data = read(dataDir, boardId(), standalone);
        if (data.tools.length) save({ ...empty(data.boardId, standalone), revision: randomUUID() });
      });
      suspended = delayed = false;
    } catch { /* do not roll back a committed restore */ }
  }
  return { start: tick, stop() { stopped = true; arm(false); }, reset, snapshot, view,
    pending: () => view().pending, ack, commands: { "intake.watch": configure, "intake.check": refresh } };
}
