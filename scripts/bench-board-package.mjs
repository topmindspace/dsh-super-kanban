// Opt-in only. node scripts/bench-board-package.mjs [--quick] [--existing [--wal]]
// The full run uses 32 x 16 MiB synthetic BLOBs and several GiB of temporary
// storage. Uses the service's real request handlers, streams and SQLite files.
// No network, real board or external session access. One process per run.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as wait } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { ARCHIVE_LIMITS, deliveryBinding, installArchiveRows, withArchiveReader } from "../server/delivery-files.mjs";
import { request } from "../tests/helpers/card-write-fixture.mjs";

const quick = process.argv.includes("--quick");
const wal = process.argv.includes("--wal");
const existing = wal || process.argv.includes("--existing");
const MiB = 1024 ** 2;
const count = quick ? 2 : 32, size = quick ? 3 * MiB : 16 * MiB;
assert.equal(ARCHIVE_LIMITS.maxFileBytes, 16 * MiB);
assert.equal(ARCHIVE_LIMITS.limitBytes, 512 * MiB);
const home = fs.mkdtempSync(join(tmpdir(), "sk-package-bench-"));
const services = new Set();
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const at = "2026-01-02T12:00:00.000Z";

// Sampling on a separate thread captures RSS even during a blocked main loop.
const peak = new Int32Array(new SharedArrayBuffer(4));
const monitor = new Worker(`
  const { workerData } = require("node:worker_threads");
  setInterval(() => {
    const rss = Math.round(process.memoryUsage.rss() / 1024);
    if (rss > Atomics.load(workerData, 0)) Atomics.store(workerData, 0, rss);
  }, 5);
`, { eval: true, execArgv: [], workerData: peak });
async function measure(name, run) {
  await wait(20);
  let last = performance.now(), gap = 0;
  function tick() {
    const now = performance.now();
    gap = Math.max(gap, now - last);
    last = now;
  }
  const timer = setInterval(tick, 5);
  Atomics.store(peak, 0, Math.round(process.memoryUsage.rss() / 1024));
  const start = performance.now();
  try { return await run(); }
  finally {
    clearInterval(timer);
    tick();
    console.log(JSON.stringify({ name, elapsedMs: Math.round(performance.now() - start),
      longestTickMs: Math.round(gap), peakRssMiB: Math.round(Atomics.load(peak, 0) / 1024) }));
  }
}

function board(name, standalone) {
  const root = join(home, name);
  fs.mkdirSync(root, { mode: 0o700 });
  const store = createStore(standalone ? { dataDir: root } : { dshHome: root });
  const state = createEmptyState();
  state.settings.autoScan = state.settings.aiEnabled = false;
  store.saveState(state);
  let service;
  function restart() {
    if (service) { service.stop(); services.delete(service); }
    process.env.DSH_HOME = root;
    service = createKanbanService({ syncHome: home,
      ...(standalone ? { runtime: { kind: "standalone", dataDir: root } } : { ctx: {} }) });
    services.add(service);
  }
  restart();
  async function post(route, body, status = 200) {
    const result = await request(service, route, body);
    assert.equal(result.status, status, route + " " + (result.data.error || ""));
    return result.data.data ?? result.data;
  }
  const command = (op, payload) => post("/command", { op, payload });
  async function pack(mode, file, options = {}) {
    const req = Readable.from([Buffer.from(JSON.stringify({ mode, ...options }))]);
    req.headers = { "content-type": "application/json" };
    const res = fs.createWriteStream(file, { flags: "wx", mode: 0o600 });
    res.writeHead = (status, headers) => { res.status = status; res.headersSent = true; res.headers = headers; };
    await service.handle(req, res, { method: "POST", route: "/package/export" });
    assert.equal(res.status, 200);
    const bytes = fs.statSync(file).size;
    assert.equal(Number(res.headers["Content-Length"]), bytes);
    assert.ok(bytes > size * count);
  }
  async function ingest(file, ticket, status = 200, length = fs.statSync(file).size) {
    const route = ticket ? "/package/restore" : "/package/preview";
    const req = fs.createReadStream(file, { highWaterMark: 256 * 1024 });
    req.headers = { "content-type": "application/octet-stream", "content-length": String(length),
      "x-super-kanban-expected-saved-at": ticket?.expectedSavedAt,
      "x-super-kanban-backup-hash": ticket?.backupHash };
    const res = { writeHead(code) { this.status = code; }, end(body) { this.body = JSON.parse(body); } };
    try { await service.handle(req, res, { method: "POST", route }); }
    finally { req.destroy(); }
    assert.equal(res.status, status, route + " " + (res.body?.error || ""));
    return res.body?.data;
  }
  return { store, post, command, pack, ingest, restart };
}

async function seed(host) {
  const name = "synthetic.bin", key = JSON.stringify(["reported", name]);
  let task = await host.command("task.create", { title: "Synthetic", reportedFiles: [name] });
  const ref = () => ({ id: task.id, expectedCreatedAt: task.createdAt, expectedUpdatedAt: task.updatedAt,
    key, versionId: task.deliverySeries?.[0]?.versions.at(-1).id || null });
  const rows = [], data = Buffer.alloc(size);
  for (let i = 0; i <= count; i++) {
    task = await host.command("task.delivery", { ...ref(), action: "register", note: "Revision " + i });
    if (i === count) break;
    const version = task.deliverySeries[0].versions.at(-1);
    rows.push({ archiveId: randomUUID(), versionId: version.id, name, size, at,
      binding: deliveryBinding(key, version), sha256: sha(data.fill(i + 1)) });
  }
  let index = 0;
  host.store.withBoardLease(() => installArchiveRows(host.store.dir, rows, () => data.fill(++index)));
  if (!quick) await host.post("/delivery-files", { action: "attach", ...ref(), name, base64: "AQ==" }, 409);
  return rows;
}

function verify(host, expected) {
  withArchiveReader(host.store.dir, (rows, get) => {
    assert.equal(rows.length, expected.length);
    assert.equal(rows.reduce((n, row) => n + row.size, 0), expected.length * size);
    const originals = new Map(expected.map(row => [row.archiveId, row]));
    for (const row of rows) {
      assert.equal(row.sha256, originals.get(row.archiveId)?.sha256);
      assert.equal(get(row).byteLength, size); // includes a fresh hash of the SQLite BLOB
    }
  });
}
function flip(file) {
  const fd = fs.openSync(file, "r+"), byte = Buffer.alloc(1);
  const offset = fs.fstatSync(fd).size - 33;
  try {
    assert.equal(fs.readSync(fd, byte, 0, 1, offset), 1);
    byte[0] ^= 1;
    assert.equal(fs.writeSync(fd, byte, 0, 1, offset), 1);
  } finally { fs.closeSync(fd); }
}

const pair = (host, op, extra) => host.post("/paired-sync", { op, ...extra });
async function run(host) {
  const result = await pair(host, "run", { revision: (await pair(host, "read")).revision });
  assert.ok(result.issue == null, result.issue);
  return result;
}

async function append(full, rows) {
  const host = board("existing", true);
  host.store.withBoardLease(() => installArchiveRows(host.store.dir, rows.slice(0, 1), () => Buffer.alloc(size, 1)));
  const db = join(host.store.dir, "delivery-files.sqlite");
  if (wal) {
    const connection = new (process.getBuiltinModule("node:sqlite").DatabaseSync)(db);
    try { assert.equal(connection.prepare("PRAGMA journal_mode=WAL").get().journal_mode, "wal"); }
    finally { connection.close(); }
  }
  const inode = fs.statSync(db).ino;
  const before = fs.readFileSync(host.store.stateFile);
  const ticket = await host.ingest(full);
  assert.equal(ticket.newFiles, count - 1);
  const rename = fs.renameSync;
  let failed = false;
  try {
    fs.renameSync = (from, to) => {
      if (to === host.store.stateFile) {
        failed = true;
        throw Object.assign(new Error("synthetic storage failure"), { code: "ENOSPC" });
      }
      return rename(from, to);
    };
    await measure("existing-rollback", () => host.ingest(full, ticket, 503));
  } finally { fs.renameSync = rename; }
  assert.ok(failed);
  assert.equal(fs.statSync(db).ino, inode);
  assert.deepEqual(fs.readFileSync(host.store.stateFile), before);
  verify(host, rows.slice(0, 1));
  host.restart();
  const retry = await host.ingest(full);
  await measure("existing-append", () => host.ingest(full, retry));
  assert.equal(fs.statSync(db).ino, inode);
  verify(host, rows);
}

async function exercise() {
  const source = board("mini", true);
  const rows = await seed(source);
  const full = join(home, "full.skpack"), packet = join(home, "sync.skpack");
  await measure("full-export", () => source.pack("full", full));
  if (existing) return append(full, rows);
  const destination = board("dsh", false), other = board("other", true);
  await measure("full-reuse-preview", async () => {
    const preview = await source.ingest(full);
    assert.equal(preview.bytes, size * count);
    assert.equal(preview.newFiles, 0);
  });
  await measure("sync-export", () => source.pack("sync", packet));
  await destination.ingest(packet, null, 413, 600 * MiB + 1);
  flip(packet);
  await measure("corrupt-tail", () => destination.ingest(packet, null, 400));
  flip(packet);
  verify(destination, []);
  const stale = await measure("sync-preview", () => destination.ingest(packet));
  assert.equal(stale.newFiles, count);
  await destination.command("task.create", { title: "Concurrent edit" });
  await measure("revision-conflict", () => destination.ingest(packet, stale, 409));
  verify(destination, []);
  const before = fs.readFileSync(destination.store.stateFile);
  const fresh = await destination.ingest(packet);
  const rename = fs.renameSync;
  let faulted = false;
  try {
    fs.renameSync = (from, to) => {
      if (to === destination.store.stateFile) {
        faulted = true;
        throw Object.assign(new Error("synthetic storage failure"), { code: "ENOSPC" });
      }
      return rename(from, to);
    };
    await measure("rollback", () => destination.ingest(packet, fresh, 503));
  } finally { fs.renameSync = rename; }
  assert.ok(faulted);
  assert.deepEqual(fs.readFileSync(destination.store.stateFile), before);
  assert.equal(fs.existsSync(join(destination.store.dir, "sync-ledger.json")), false);
  verify(destination, []);
  destination.restart();
  const ticket = await destination.ingest(packet);
  await measure("sync-import", () => destination.ingest(packet, ticket));
  verify(destination, rows);
  const { code } = await pair(destination, "invite", { consent: true });
  await pair(other, "setExchange", { enabled: true });
  await pair(other, "join", { consent: true, code });
  await measure("paired-encrypted-export", () => run(destination));
  await measure("paired-encrypted-import", () => run(other));
  verify(other, rows);
  assert.equal((await pair(destination, "read")).pending, undefined);
}

const originalHome = process.env.DSH_HOME;
try {
  console.log(JSON.stringify({ node: process.version, attachments: count, MiB: count * size / MiB, existing, wal }));
  await exercise();
  console.log(JSON.stringify({ ok: true, maxRssMiB: Math.round(process.resourceUsage().maxRSS / 1024) }));
} finally {
  for (const service of services) service.stop();
  await monitor.terminate();
  if (originalHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = originalHome;
  fs.rmSync(home, { recursive: true, force: true });
}
