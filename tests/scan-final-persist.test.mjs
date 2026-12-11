import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import { createKanbanService } from "../server/service.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { request } from "./helpers/card-write-fixture.mjs";

function fixture(t, failOnce) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kanban-last-save-"));
  const previous = process.env.DSH_HOME, id = "synthetic-session", now = Date.now() - 60_000;
  process.env.DSH_HOME = home;
  let service;
  t.after(() => {
    try { service?.stop(); } finally {
      if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
  const store = createStore({ dshHome: home }), state = createEmptyState();
  Object.assign(state.settings, { aiEnabled: false, autoScan: false });
  store.saveState(state);
  const registry = { global: { workspaceIds: ["ws"] }, tables: { workspaces: { ws: { path: home, title: "Demo", sessionIds: [id] } } } };
  fs.writeFileSync(path.join(home, "storages", "workspace.json"), JSON.stringify(registry));
  const log = path.join(home, "sessions", "ws", id, SESSION_FILE_NAME);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const ev = (type, seq, data) => ({ type, seq, time: now + seq, data });
  const rows = [ev("session", 1, { id, createdAt: now, cwd: home }),
    ev("user/message", 2, { content: [{ type: "text", text: "Write and check the release plan" }] }),
    ev("deliverables/presented", 3, { files: [{ path: "plan.md", description: "Plan" }] }),
    ev("turn/end", 4, { turn: 1, reason: { kind: "completed" } })];
  fs.writeFileSync(log, zstdCompressSync(Buffer.from(rows.map(JSON.stringify).join("\n") + "\n")));
  const writes = { state: 0, cache: 0 };
  const original = fs.renameSync;
  t.mock.method(fs, "renameSync", function(from, to, ...rest) {
    const key = to === store.stateFile ? "state" : to === store.cacheFile ? "cache" : null;
    if (key) {
      writes[key]++;
      if (failOnce === key) {
        failOnce = null;
        throw Object.assign(new Error("synthetic one-time write failure"), { code: "EIO" });
      }
    }
    return original.call(this, from, to, ...rest);
  });
  let observe;
  service = createKanbanService({ ctx: { logger: { info() {}, warn() {} },
    on(name, listener) { if (name === "session/event") observe = listener; return () => {}; },
  } });
  const board = async () => (await request(service, "/state")).data;
  const cmd = (op, payload = {}) => request(service, "/command", { op, payload });
  async function settled() {
    for (;;) {
      const data = await board();
      if (data.scan.state !== "running") return data;
      await new Promise(setImmediate);
    }
  }
  return { cmd, board, settled, writes, store, stop: () => service.stop(), download: () => request(service, "/export"),
    endTurn(seq) { observe({ id }, { type: "turn/end", seq, data: { reason: { kind: "completed" } } }); },
    async scan() {
      assert.equal((await cmd("scan.start", { mode: "incremental" })).status, 200);
      return settled();
    },
  };
}

for (const kind of ["backup", "reset"]) {
  test(kind + " preview survives an idle debounce window after a short scan; a real edit still conflicts", { timeout: 10_000 }, async t => {
    const f = fixture(t), initial = await f.scan();
    assert.equal(initial.scan.resultKind, "complete"); assert.equal(initial.tasks.length, 1);
    const backup = (await f.download()).data;
    async function preview() {
      const result = await f.cmd(kind === "backup" ? "backup.preview" : "board.resetPreview", { backup });
      assert.equal(result.status, 200); return result.data.data;
    }
    const apply = (p) => f.cmd(kind === "backup" ? "backup.restore" : "board.reset", { ...p, backup });
    const original = await preview();
    assert.deepEqual({ ...f.writes }, { state: 1, cache: 1 }, "finalized both files");
    t.mock.timers.tick(2100);
    assert.deepEqual({ ...f.writes }, { state: 1, cache: 1 }, "no duplicate full-state/cache write while idle");
    assert.equal((await f.board()).storage.savedAt, original.expectedSavedAt);
    assert.equal((await apply(original)).status, 200);
    await f.settled(); // a confirmed reset launches its own new scan
    const fresh = await preview();
    assert.equal((await f.cmd("idea.add", { text: "A real board change" })).status, 200);
    const stale = await apply(fresh);
    assert.equal(stale.status, 409); assert.equal(stale.data.error, "revision-conflict");
  });
}

for (const file of ["state", "cache"]) {
  test("a final " + file + " write failure retains the queued checkpoint for recovery", { timeout: 10_000 }, async t => {
    const f = fixture(t, file), result = await f.scan();
    assert.equal(result.tasks.length, 1);
    if (file === "state") {
      assert.equal(result.scan.resultKind, "failed");
      assert.equal(JSON.parse(fs.readFileSync(f.store.stateFile)).tasks.length, 0);
    }
    assert.equal(fs.existsSync(f.store.cacheFile), false);
    t.mock.timers.tick(2100);
    assert.equal(f.writes[file], 2, "failed write was retried");
    if (file === "cache") {
      assert.equal(f.writes.state, 1, "only the cache needed a retry");
      assert.equal((await f.board()).storage.savedAt, result.storage.savedAt);
    }
    assert.equal(JSON.parse(fs.readFileSync(f.store.stateFile)).tasks.length, 1);
    assert.ok(JSON.parse(fs.readFileSync(f.store.cacheFile)).sessions["synthetic-session"]);
  });
}


test("a new live turn promotes a pending cache-only retry back to a full checkpoint", { timeout: 10_000 }, async t => {
  const f = fixture(t, "cache"), first = await f.scan();
  assert.equal(f.writes.state, 1);
  f.endTurn(99);
  assert.equal((await f.board()).tasks[0].review.seq, 99);
  t.mock.timers.tick(2100);
  assert.deepEqual({ ...f.writes }, { state: 2, cache: 2 });
  const disk = JSON.parse(fs.readFileSync(f.store.stateFile));
  assert.equal(disk.tasks[0].review.seq, 99);
  assert.notEqual(disk.savedAt, first.storage.savedAt);
});

test("stopping after a cache-only failure retries that file without replacing the saved board", { timeout: 10_000 }, async t => {
  const f = fixture(t, "cache"), completed = await f.scan();
  assert.deepEqual({ ...f.writes }, { state: 1, cache: 1 });
  f.stop();
  assert.deepEqual({ ...f.writes }, { state: 1, cache: 2 });
  assert.equal(JSON.parse(fs.readFileSync(f.store.stateFile)).savedAt, completed.storage.savedAt);
  assert.ok(JSON.parse(fs.readFileSync(f.store.cacheFile)).sessions["synthetic-session"]);
});

test("stopping before the live-turn debounce persists the owner's unread result", { timeout: 10_000 }, async t => {
  const f = fixture(t); await f.scan();
  f.endTurn(99);
  assert.equal((await f.board()).tasks[0].review.seq, 99);
  f.stop();
  assert.deepEqual({ ...f.writes }, { state: 2, cache: 2 });
  assert.equal(JSON.parse(fs.readFileSync(f.store.stateFile)).tasks[0].review.seq, 99);
});
