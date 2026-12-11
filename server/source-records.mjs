import path from "node:path";

export function sameConnection(a, b) {
  return a.scope === b.scope && a.directory === b.directory && a.tool === b.tool;
}

export const LOCAL_TOOLS = ["codex", "opencode", "claude", "workbuddy", "antigravity"];
export const SOURCE_LIMIT = 50;
export const SOURCE_IGNORE_LIMIT = 500;
// Scan history is portable: keep coarse per-tool diagnostics, never a directory,
// session ID, native error, or editable source label. Bound it by the connection limit.
const sourceScanReasons = {
  failed: new Set(["missing", "accounts", "permission", "entry-permission", "locked", "timeout", "unreadable", "update-failed"]),
  deferred: new Set(["busy", "changed", "unavailable", "intake-limit"]),
};
export function normalizeSourceScanIssues(value) {
  if (!Array.isArray(value)) return [];
  const groups = new Map();
  let remaining = 100;
  for (const item of value.slice(0, remaining)) {
    if (typeof item?.status !== "string" || !Object.hasOwn(sourceScanReasons, item.status)) continue;
    const status = item.status;
    const tool = LOCAL_TOOLS.includes(item.tool) ? item.tool : null;
    const reason = sourceScanReasons[status].has(item.reason) ? item.reason :
      (status === "deferred" ? "unavailable" : "unreadable");
    const count = Math.min(remaining, Number.isSafeInteger(item.count) && item.count > 0 ? item.count : 1);
    const key = [tool, status, reason].join(":");
    const existing = groups.get(key);
    if (existing) existing.count += count;
    else groups.set(key, { tool, status, reason, count });
    remaining -= count;
    if (!remaining) break;
  }
  return [...groups.values()];
}
export const REF_LIMIT = 32;
export const validDirectory = (value) => typeof value === "string" && value.length <= 4096 &&
  !value.includes("\0") && path.isAbsolute(value) &&
  // On Windows "/work" depends on the current drive. Keep imported POSIX
  // paths as historical identities without reading from an unrelated drive.
  (process.platform !== "win32" || path.parse(value).root.length > 1);
// Historical snapshots from a different desktop OS are still readable in backups.
const storedDirectory = (v) => validDirectory(v) || (typeof v === "string" && v.length <= 4096 &&
  !v.includes("\0") && (path.win32.isAbsolute(v) || path.posix.isAbsolute(v)));
export const validSourceId = (id) => typeof id === "string" && /^[\w.-]{1,160}$/.test(id);
export const sourceKey = (ref) => ref.tool + ":" + ref.nativeId;
// A saved refresh grant is deliberately not an intake grant. Require the
// timestamp as well as the positive flag; damaged/older grants fail closed.
export const importStart = c => c?.autoImport === true && Number.isSafeInteger(c.autoImportSince) &&
  c.autoImportSince > 0 && c.autoImportSince <= 8640000000000000 ? c.autoImportSince : 0;
export const importGrant = (enable, since = Date.now()) => enable === true ? { autoImport: true, autoImportSince: since } : {};
export function normalizeExternalExclusions(value) {
  return [...new Set((Array.isArray(value) ? value : []).filter(k => {
    if (typeof k !== "string") return false;
    const i = k.indexOf(":");
    return i > 0 && LOCAL_TOOLS.includes(k.slice(0, i)) && validSourceId(k.slice(i + 1));
  }))];
}
export function suppressExternalRefs(state, refs) {
  if (refs?.length) state.externalImportExclusions = normalizeExternalExclusions(
    [...(state.externalImportExclusions || []), ...refs.map(sourceKey)]);
}
export function normalizeRefs(value) {
  const refs = new Map();
  for (const ref of Array.isArray(value) ? value : []) {
    if (!ref || !LOCAL_TOOLS.includes(ref.tool) || !validSourceId(ref.nativeId) ||
        !storedDirectory(ref.directory) || typeof ref.title !== "string" ||
        !Number.isSafeInteger(ref.at) || ref.at <= 0 || ref.at > 8640000000000000) continue;
    const title = ref.title.trim().slice(0, 160) || ref.nativeId;
    // Only an ID-shaped label needs its provenance. A genuine title may be
    // identical to a generated fallback. Old snapshots deliberately lack this bit.
    const placeholder = ref.tool === "claude" ? "Claude Code · " + ref.nativeId.slice(0, 8) : ref.nativeId;
    refs.set(sourceKey(ref), { tool: ref.tool, nativeId: ref.nativeId, directory: ref.directory, title, at: ref.at,
      ...(title === placeholder && typeof ref.titleFallback === "boolean" ? { titleFallback: ref.titleFallback } : {}) });
  }
  return [...refs.values()];
}
export function normalizeConnections(value) {
  const result = new Map();
  for (const item of Array.isArray(value) ? value : []) {
    if (!item || !LOCAL_TOOLS.includes(item.tool) || !storedDirectory(item.directory) ||
        typeof item.scope !== "string" || !/^(ws|project):[^\x00-\x1f]{1,220}$/.test(item.scope)) continue;
    const { tool, scope, directory } = item;
    const key = JSON.stringify([scope, tool, directory]);
    if (result.has(key)) continue;
    result.set(key, { tool, scope, directory, ...(item.autoRefresh === true ? { autoRefresh: true } : {}),
      ...importGrant(Boolean(importStart(item)), item.autoImportSince), ...(item.paused === true ? { paused: true } : {}),
      ignored: Array.isArray(item.ignored) ? [...new Set(item.ignored.filter(validSourceId))].slice(-SOURCE_IGNORE_LIMIT) : [] });
    if (result.size === 100) break;
  }
  return [...result.values()];
}

export const FILE_LIMIT = 12;
export function localFileRecord(file) {
  if (!file || !validSourceId(file.id) || !validSourceId(file.nativeId) || !LOCAL_TOOLS.includes(file.tool) ||
      typeof file.name !== "string" || !file.name.trim() || file.name.length > 255 || /[\/\\\x00-\x1f]/.test(file.name) ||
      !Number.isSafeInteger(file.size) || file.size < 0 || !Number.isSafeInteger(file.modified) ||
      file.modified < 0 || file.modified > 8640000000000000 || typeof file.excerpt !== "string" ||
      file.excerpt.length > 1200 || file.excerpt.includes("\0") || typeof file.sessionTitle !== "string") return null;
  return { id: file.id, tool: file.tool, nativeId: file.nativeId, sessionTitle: file.sessionTitle.slice(0,160),
    name: file.name, size: file.size, modified: file.modified, excerpt: file.excerpt };
}
