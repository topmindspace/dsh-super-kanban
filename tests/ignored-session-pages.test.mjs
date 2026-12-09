import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createEmptyCache, createStore } from "../server/store.mjs";
import { pageSessionExclusions } from "../server/session-exclusions.mjs";
import { request } from "./helpers/card-write-fixture.mjs";

const mk = i => "9a8b7c6d-0000-4000-8000-" + String(i).padStart(12, "0");

test("summary and legacy representations keep their own ETags; search and restore use one exact native ID", async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kanban-ignored-page-")), previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  let svc;
  t.after(() => { try { svc?.stop(); } finally {
    if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous;
    fs.rmSync(home, { recursive: true, force: true });
  } });
  const store = createStore({ dshHome: home }), state = createEmptyState(), cache = createEmptyCache();
  state.settings.autoScan = false; state.settings.aiEnabled = false;
  state.ignoredSessions = Array.from({ length: 12_000 }, (_, i) => mk(i));
  for (const id of [mk(14), mk(19)]) cache.sessions[id] = { meta: { id, title: "Duplicate Demo Title" } };
  cache.sessions[mk(77)] = { meta: { id: mk(77), title: {} } }; // malformed old cache safely falls back to the ID
  store.saveState(state); store.saveCache(cache); svc = createKanbanService({ ctx: { logger: { info() {}, warn() {} } } });
  async function read(raw, tag) {
    const url = new URL(raw, "http://board.invalid"), res = {
      writeHead(status, headers) { this.status = status; this.headers = headers; },
      end(body) { this.body = body; },
    };
    await svc.handle({ headers: tag ? { "if-none-match": tag } : {} }, res, { url, route: url.pathname, method: "GET" });
    return { status: res.status, bytes: Buffer.byteLength(res.body || ""), data: res.body ? JSON.parse(res.body) : null, etag: res.headers.ETag };
  }
  const full = "/state", compact = "/state?maintenance=summary", list = "/maintenance/ignored-sessions";
  const a = await read(full), b = await read(compact);
  assert.equal(a.data.maintenance.ignoredSessions.length, 12_000); assert.ok(a.bytes > 1_000_000);
  assert.equal(b.data.maintenance.ignoredSessionCount, 12_000); assert.ok(!("ignoredSessions" in b.data.maintenance));
  assert.ok(b.bytes < 12_000); assert.notEqual(a.etag, b.etag); assert.equal((await read(compact, a.etag)).status, 200);
  assert.equal((await read(full, a.etag)).status, 304); assert.equal((await read(compact, b.etag)).status, 304);
  const first = (await read(list)).data, last = (await read(list + "?page=999999")).data;
  assert.deepEqual([first.page, first.pageSize, first.sessions.length, first.sessions[0].id], [1, 50, 50, mk(11999)]);
  assert.deepEqual([last.page, last.total, last.sessions.at(-1).id], [240, 12_000, mk(0)]);
  const find = () => read(list + "?q=dEmO");
  assert.deepEqual((await find()).data.sessions.map(s => s.id), [mk(19), mk(14)]);
  assert.deepEqual((await read(list + "?q=" + mk(77))).data.sessions, [{ id: mk(77), title: mk(77) }]);
  assert.equal((await request(svc, "/command", { op: "session.unignore", payload: { sessionId: mk(19) } })).status, 200);
  assert.deepEqual((await find()).data.sessions.map(s => s.id), [mk(14)]);
  assert.equal((await read(compact)).data.maintenance.ignoredSessionCount, 11999);
  const exported = (await read("/export")).data.state.ignoredSessions;
  assert.equal(exported.length, 11999); assert.ok(exported.includes(mk(14)) && !exported.includes(mk(19)));
});

test("all 12,000 exclusions remain reachable; unfiltered paging resolves only visible titles and bounds stale search pages", () => {
  const ids = Array.from({ length: 12_000 }, (_, i) => mk(i)); let reads = 0;
  const visible = [];
  for (let page = 1; page <= 240; page++) {
    const result = pageSessionExclusions(ids, () => { reads++; }, "", page);
    assert.equal(result.sessions.length, 50); visible.push(...result.sessions.map(s => s.id));
  }
  assert.deepEqual(visible, ids.slice().reverse()); assert.equal(reads, ids.length, "one title read per visible row, not per board");
  const titles = id => Number(id.slice(-5)) < 51 ? "Shared Title" : null;
  const past = pageSessionExclusions(ids, titles, " SHARED ", 35);
  assert.deepEqual([past.page, past.total, past.sessions.length, past.sessions[0].id], [2, 51, 1, mk(0)]);
  const empty = pageSessionExclusions(ids, titles, "not included", 35);
  assert.deepEqual([empty.page, empty.total, empty.sessions], [1, 0, []]);
});
