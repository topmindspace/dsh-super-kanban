import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createEmptyState, createStore, STORE_VERSION } from "../server/store.mjs";
import { createKanbanService } from "../server/service.mjs";
import { request } from "./helpers/card-write-fixture.mjs";

for (const transient of [false, true]) {
  const scenario = transient ? "temporarily unreadable cache" : "future cache schema";
  test(`${scenario} survives startup, manual edits, timers and shutdown`, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-cache-version-"));
    const previousHome = process.env.DSH_HOME;
    process.env.DSH_HOME = home;
    let service;
    t.after(() => {
      try { service?.stop(); } finally {
        if (previousHome === undefined) delete process.env.DSH_HOME;
        else process.env.DSH_HOME = previousHome;
        fs.rmSync(home, { recursive: true, force: true });
      }
    });
    const store = createStore({ dshHome: home });
    const state = createEmptyState();
    state.settings.autoScan = true;
    store.saveState(state);
    const raw = JSON.stringify({
      version: transient ? STORE_VERSION : STORE_VERSION + 1, reservedByNextVersion: "must survive",
      sessions: { sentinel: { sigKey: "abc", meta: { id: "sentinel", title: "never consume" } } },
    });
    fs.writeFileSync(store.cacheFile, raw);
    const realRead = fs.readFileSync;
    const read = transient && t.mock.method(fs, "readFileSync", function (file, ...args) {
      if (file === store.cacheFile) throw Object.assign(new Error("unavailable"), { code: "EACCES" });
      return realRead.call(this, file, ...args);
    });
    const loaded = store.load();
    const logs = [];
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    service = createKanbanService({ ctx: { logger: { info() {}, warn(v) { logs.push(v); } } } });
    if (read) read.mock.restore();
    assert.equal(loaded.stateWriteBlocked, false);
    assert.equal(loaded.cacheWriteBlocked, true);
    assert.deepEqual(loaded.cache.sessions, Object.create(null));
    assert.ok(loaded.diagnostics.some(d => d.kind === "cache"));
    assert.throws(() => store.saveCache(loaded.cache), { code: "cache-unavailable" });
    // Covers both the initial auto-scan and the idle interval, before any API call.
    t.mock.timers.tick(15_000);
    const board = (await request(service, "/state")).data;
    assert.equal(board.scan.state, "idle");
    assert.equal(board.scan.startedAt, null);
    assert.equal(board.storage.writable, true);
    assert.equal(board.storage.cacheWritable, false);
    // Test the actual command route and negotiated browser language, not translation keys.
    for (const [lang, text] of [["zh", /会话缓存/], ["en", /session cache/]]) {
      const browser = { handle(req, res, params) {
        req.headers["x-super-kanban-locale"] = lang;
        return service.handle(req, res, params);
      } };
      const blocked = await request(browser, "/command", { op: "scan.start", payload: { mode: "full" } });
      assert.equal(blocked.status, 503);
      assert.equal(blocked.data.error, "cache-unavailable");
      assert.match(blocked.data.message, text);
    }
    const add = await request(service, "/command", { op: "task.create", payload: { title: "Manual work is still writable" } });
    assert.equal(add.status, 200, JSON.stringify(add.data));
    service.stop();
    assert.ok(JSON.parse(fs.readFileSync(store.stateFile, "utf8")).tasks.some(c => c.title === "Manual work is still writable"));
    assert.equal(fs.readFileSync(store.cacheFile, "utf8"), raw);
    assert.ok(logs.some(line => line.includes("cache")));
    if (transient) {
      const reopened = store.load();
      assert.equal(reopened.cacheWriteBlocked, false);
      assert.ok(reopened.cache.sessions.sentinel);
    }
  });
}
