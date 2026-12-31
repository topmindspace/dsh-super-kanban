import fs from "node:fs";
import { randomUUID } from "node:crypto";

export const unavailable = () => Object.assign(new Error("private-store-unavailable"), { code: "storage-unavailable" });

export function regular(file, limit) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (info && (!info.isFile() || info.nlink !== 1 || info.size > limit)) throw unavailable();
  return info;
}

export function readSidecarBytes(file, limit) {
  if (!regular(file, limit)) return null;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size > limit) throw unavailable();
    return fs.readFileSync(fd);
  } catch { throw unavailable(); }
  finally { fs.closeSync(fd); }
}

export function readSidecar(file, limit) {
  const bytes = readSidecarBytes(file, limit);
  if (!bytes) return null;
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw unavailable(); }
}

// Call only under the board lease, with a fixed service-owned destination.
export function atomicPrivate(file, write) {
  const temp = file + "." + randomUUID() + ".tmp";
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    try { write(fd); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch { /* best effort */ }
    throw error;
  }
}

export function writeSidecar(file, data, limit) {
  const bytes = Buffer.from(JSON.stringify(data));
  if (bytes.length > limit) throw unavailable();
  regular(file, limit);
  atomicPrivate(file, fd => fs.writeFileSync(fd, bytes));
}
