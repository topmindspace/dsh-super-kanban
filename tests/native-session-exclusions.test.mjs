import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { createSessionExclusionIndex, normalizeSessionExclusions } from "../server/session-exclusions.mjs";
import { request } from "./helpers/card-write-fixture.mjs";

const oldest = "first-excluded-session", next = "new-exclusion";
function fixture(t, field) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kanban-exclusion-")), oldHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  let service;
  t.after(() => {
    try { service?.stop(); } finally {
      if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
  const store = createStore({ dshHome: home }), state = createEmptyState();
  Object.assign(state.settings, { aiEnabled: false, autoScan: false });
  state[field] = [oldest, ...Array.from({ length: 499 }, (_, i) => "earlier-" + i)];
  store.saveState(state);
  const ids = [oldest, next], ts = Date.now() - 60_000;
  fs.writeFileSync(path.join(home, "storages", "workspace.json"), JSON.stringify({
    global: { workspaceIds: ["ws"] }, tables: { workspaces: { ws: { path: home, title: "Demo", sessionIds: ids } } },
  }));
  for (const id of ids) {
    const file = path.join(home, "sessions", "ws", id, SESSION_FILE_NAME);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const ev = (type, seq, data) => ({ type, seq, time: ts + seq, data });
    const rows = [ev("session", 1, { id, createdAt: ts, cwd: home }),
      ev("session/title", 2, { title: id }), ev("user/message", 3, { content: [{ type: "text", text: "Prepare the release plan" }] }),
      ev("deliverables/presented", 4, { files: [{ path: "plan.md", description: "Release plan" }] }),
      ev("turn/end", 5, { turn: 1, reason: { kind: "completed" } })];
    fs.writeFileSync(file, zstdCompressSync(Buffer.from(rows.map(JSON.stringify).join("\n") + "\n")));
  }
  const start = () => createKanbanService({ ctx: { logger: { info() {}, warn() {} } } });
  service = start();
  const raw = (op, payload = {}) => request(service, "/command", { op, payload });
  async function cmd(op, payload) {
    const response = await raw(op, payload);
    assert.equal(response.status, 200, JSON.stringify(response.data)); return response.data.data;
  }
  return { raw, cmd, store, disk: () => JSON.parse(fs.readFileSync(store.stateFile)), export: async () => (await request(service, "/export")).data,
    restart() { service.stop(); service = start(); },
    async scan() {
      await cmd("scan.start", { mode: "incremental" });
      for (let i = 0; i < 1000; i++) {
        const board = (await request(service, "/state")).data;
        if (board.scan.state !== "running") { assert.equal(board.scan.resultKind, "complete"); return board; }
        await new Promise(r => setTimeout(r, 4));
      }
      assert.fail("synthetic scan did not settle");
    },
  };
}

for (const field of ["ignoredSessions", "suppressedSessions"]) {
  const ignore = field === "ignoredSessions";
  test(field + ": decision 501 cannot resurrect earlier work, including after a backup round-trip and restart", async t => {
    const f = fixture(t, field), first = await f.scan();
    assert.deepEqual(first.tasks.map(t => t.primarySessionId), [next]);
    const cardId = first.tasks[0].id;
    if (ignore) await f.cmd("session.ignore", { sessionId: next });
    else await f.cmd("task.delete", { id: cardId });
    assert.equal(f.disk()[field].length, 501); assert.equal(f.disk()[field][0], oldest);
    const stayed = await f.scan();
    assert.equal(stayed.scan.newTasks, 0); assert.ok(!stayed.tasks.some(t => t.primarySessionId === oldest));
    const backup = await f.export(); const expected = [...backup.state[field]];
    assert.equal(expected.length, 501); assert.equal(expected.at(-1), next);
    // Older human-edited backups can contain duplicate choices, but restore
    // keeps the order and all distinct IDs, never just the most recent subset.
    backup.state[field].push(oldest, next);
    const preview = await f.cmd("backup.preview", { backup });
    await f.cmd("backup.restore", { backup, ...preview });
    f.restart(); assert.deepEqual(f.disk()[field], expected);
    const after = await f.scan();
    assert.equal(after.scan.newTasks, 0); assert.ok(!after.tasks.some(t => t.primarySessionId === oldest));
    if (ignore) {
      await f.cmd("session.unignore", { sessionId: oldest });
      const visible = await f.scan();
      assert.equal(visible.scan.newTasks, 1); assert.ok(visible.tasks.some(t => t.primarySessionId === oldest));
      assert.ok(f.disk()[field].includes(next));
    } else {
      await f.cmd("task.restore", { id: cardId });
      assert.ok(f.disk()[field].includes(oldest)); assert.ok(!f.disk()[field].includes(next));
      assert.deepEqual((await f.scan()).tasks.map(t => t.primarySessionId), [next]);
      await f.cmd("task.create", { title: "Explicitly track the old source again", sessionId: oldest });
      assert.ok(!f.disk()[field].includes(oldest)); assert.equal((await f.scan()).scan.newTasks, 0);
    }
  });
}

test("failed persistence rolls back a new ignore and its index before the next scan", async t => {
  const f = fixture(t, "ignoredSessions");
  let fail = true;
  const original = fs.renameSync;
  t.mock.method(fs, "renameSync", function(from, to, ...rest) {
    if (fail && to === f.store.stateFile) { fail = false; throw Object.assign(new Error("fixture"), { code: "EIO" }); }
    return original.call(this, from, to, ...rest);
  });
  assert.equal((await f.raw("session.ignore", { sessionId: next })).status, 503);
  assert.deepEqual([f.disk().ignoredSessions.length, f.disk().ignoredSessions.includes(next)], [500, false]);
  await f.cmd("storage.retry");
  assert.deepEqual((await f.scan()).tasks.map(t => t.primarySessionId), [next]);
});

test("native exclusion lookups index once per list; explicit adds, removals and transaction drafts stay isolated", () => {
  const list = normalizeSessionExclusions([null, "", ...Array.from({ length: 12_000 }, (_, i) => "decision-" + i), "decision-5"]);
  assert.equal(list.length, 12_000);
  let visits = 0;
  Object.defineProperty(list, Symbol.iterator, { value() { visits++; return Array.prototype[Symbol.iterator].call(this); } });
  const index = createSessionExclusionIndex();
  for (let i = 0; i < list.length; i++) assert.ok(index.entries(list).has("decision-" + i));
  assert.equal(visits, 1);
  index.remember(list, ["one-more", "one-more", "decision-5"]);
  assert.equal(list.length, 12_001); assert.ok(index.entries(list).has("one-more"));
  const lift = list.filter(id => id !== "decision-5"); assert.ok(!index.entries(lift).has("decision-5"));
  index.remember(lift, ["draft-only"]);
  assert.ok(!index.entries(list).has("draft-only")); assert.ok(index.entries(list).has("decision-5"));
  assert.equal(visits, 1);
});
