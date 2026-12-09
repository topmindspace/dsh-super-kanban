import { createHash } from "node:crypto";
import { badRequest, readBody } from "./http.mjs";
import { t } from "./i18n.mjs";

// This is a file limit, not a command-envelope limit. The exact bytes downloaded
// from /export can be POSTed unchanged. Large native directories can still be
// copied offline without weakening the board's ordinary request budget.
export const BACKUP_FILE_LIMIT = 64 * 1024 * 1024;
export const FILE_DIGEST = Symbol("verified-upload-digest");

function tooLarge() {
  return Object.assign(new Error(t("备份超过 {0} MiB，无法通过网页导入或导出。请退出 DSH 后复制原机的整个看板存储目录。", [BACKUP_FILE_LIMIT / 1024 ** 2])), { code: "backup-too-large" });
}

export async function readBackupFile(req, limit = BACKUP_FILE_LIMIT) {
  if (Number(req.headers?.["content-length"]) > limit) {
    req.resume?.(); // do not buffer the body or reset before the 413 reaches the caller
    throw tooLarge();
  }
  const hash = createHash("sha256");
  try {
    const file = await readBody(req, {
      limit, timeoutMs: 120_000, allowBom: true, keepSocketOnLimit: true,
      onBytes: (chunk) => hash.update(chunk),
    });
    return { backup: file, [FILE_DIGEST]: hash.digest("hex") };
  } catch (error) {
    if (error.message === "request-too-large") throw tooLarge();
    if (error.message === "invalid-json") throw badRequest(t("备份文件不是有效的 JSON"));
    throw error;
  }
}

// Avoid materializing a gigantic whole-board string just to discover it will
// not fit. The collections in the envelope/state are measured one record at a
// time. Nothing is sent to the browser until the complete file has passed.
function* jsonFields(object, envelope) {
  yield "{";
  let separator = "";
  for (const [key, value] of Object.entries(object)) {
    if (value === undefined) continue;
    yield separator + JSON.stringify(key) + ":";
    separator = ",";
    if (envelope && key === "state") {
      yield* jsonFields(value, false);
    } else if (Array.isArray(value)) {
      yield "[";
      for (let index = 0; index < value.length; index++) {
        if (index) yield ",";
        yield JSON.stringify(value[index]) ?? "null";
      }
      yield "]";
    } else {
      yield JSON.stringify(value);
    }
  }
  yield "}";
}

export function encodeBackupFile(envelope, limit = BACKUP_FILE_LIMIT) {
  const parts = [];
  let bytes = 0;
  for (const token of jsonFields(envelope, true)) {
    bytes += Buffer.byteLength(token);
    if (bytes > limit) throw tooLarge();
    parts.push(token);
  }
  return { text: parts.join(""), bytes };
}
