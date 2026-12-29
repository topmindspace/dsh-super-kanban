// A run_code result describes the program, not each of its tools. DSH
// records sub-calls on a separate log-only channel. Never turn these into
// assistant messages, model evidence or native tool/result entries.
import path from "node:path";
import { createHash } from "node:crypto";

const validId = id => typeof id === "string" && id.length > 0 && id.length <= 200 &&
  id.trim() === id && !/[\p{Cc}\p{Cf}]/u.test(id);
const record = value => value && typeof value === "object" && !Array.isArray(value);
const unscoped = value => !Object.hasOwn(value, "host") && !Object.hasOwn(value, "hostId");
const local = root => root && !Object.hasOwn(root, "hostId") && typeof root.cwd === "string" &&
  path.isAbsolute(root.cwd) && !/^(?:[\\/]{2})|[\p{Cc}\p{Cf}]/u.test(root.cwd);

function localProgram(args) {
  if (typeof args === "string") {
    try { args = JSON.parse(args); } catch { return false; }
  }
  return record(args) && unscoped(args);
}

function signature(data) {
  // The executor logs sibling JSON copies of precisely the argument it
  // dispatched. Keep only the fingerprint after constructing a bounded preview.
  try {
    return createHash("sha256").update(JSON.stringify([data.rootCallId, data.parentCallId,
      data.subCallId, data.name, data.arguments])).digest("hex");
  } catch { return null; }
}

function localTarget(data, cwd) {
  if (data.name !== "write" && data.name !== "edit") return null;
  const args = data.arguments;
  if (["cwd", "file", "path", "filePath", "workdir"].some(key => Object.hasOwn(args, key))) return null;
  const file = args.file_path;
  if (typeof file !== "string" || !file || file.length > 400 || file !== file.trim() ||
      file.split(/[\\/]/u).includes("..") || (/^[a-z]:/iu.test(file) && !path.isAbsolute(file)) ||
      /^(?:[\\/]{2})|[\p{Cc}\p{Cf}]/u.test(file) || (path.sep === "/" && (file.includes("\\") || path.win32.isAbsolute(file) && !path.isAbsolute(file)))) return null;
  const target = path.resolve(cwd, file), rel = path.relative(cwd, target);
  return !rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel) ? null : target;
}

// One instance per turn. A duplicate start or settlement invalidates the
// whole pair, including a previously successful result. Opaque IDs are not
// split on ":ptc:" or guessed from the parent's command text.
export function createPtcTurn(detail, { live = false } = {}) {
  const programs = new Map(), children = new Map();
  let overflow = false;
  function observe(event, context) {
    const { data, seq, time, type } = event;
    if (!record(data) || overflow || event.surfaceOp?.op === "replace") return;
    if (type === "tool/result") {
      const id = data.toolCallId || data.message?.source?.callId || data.message?.toolCallId;
      if (programs.has(id)) programs.get(id).open = false;
      if (children.has(id)) children.set(id, null);
      return;
    }
    const native = type === "tool/call";
    const id = native ? data.callId : data.subCallId;
    if (!validId(id)) return;
    if (native && children.has(id)) children.set(id, null);
    if (native && data.name !== "run_code" && !programs.has(id)) return;
    if (children.size + programs.size >= 512 && !children.has(id) && !programs.has(id)) {
      overflow = true;
      children.clear();
      programs.clear();
      return;
    }
    if (native) {
      const valid = !programs.has(id) && local(context) && unscoped(data) && localProgram(data.arguments);
      programs.set(id, { open: valid, seq });
      return;
    }
    if (programs.has(id)) return;
    const program = programs.get(data.rootCallId);
    const old = children.get(id);
    children.set(id, null);
    if (!program?.open || data.rootCallId !== data.parentCallId || !unscoped(data) ||
        !validId(data.name) || !record(data.arguments) || !Number.isSafeInteger(seq) || !(seq > program.seq)) return;
    if (type === "tool/ptc-dispatch-start") {
      if (old !== undefined || !local(context) || !localProgram(data.arguments)) return;
      const hash = signature(data);
      if (!hash) return;
      const cwd = context.cwd;
      const target = localTarget(data, cwd);
      if ((data.name === "write" || data.name === "edit") && !target) return;
      const preview = detail({ callId: id, name: data.name, args: data.arguments, cwd, seq, time });
      children.set(id, { seq, program, hash, target, cwd, preview });
    } else if (!live && type === "tool/ptc-dispatch" && old && !old.write && old.target && old.program === program &&
        seq > old.seq && data.isError === false && data.error == null && Array.isArray(data.content) && signature(data) === old.hash) {
      const reportedPath = data.meta?.path;
      if (reportedPath !== undefined && typeof reportedPath !== "string") return;
      children.set(id, { write: { seq, time, absPath: old.target, cwd: old.cwd, reportedPath } });
    }
  }
  function lookup(id) {
    if (!children.has(id)) return undefined;
    const row = children.get(id);
    return row?.program?.open ? row.preview : null;
  }
  function writes() {
    return Array.from(children.values()).flatMap(item => item?.write ? [item.write] : []);
  }
  function previews() {
    const result = new Map();
    for (const id of children.keys()) result.set(id, lookup(id));
    return result;
  }
  return { observe, lookup, writes, previews };
}
