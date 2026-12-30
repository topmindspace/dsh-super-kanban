import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import { EventEmitter } from "node:events";
import { setImmediate as nextTurn, setTimeout as sleep } from "node:timers/promises";
import { createKanbanService } from "../server/service.mjs";
import { createSessionSource, SESSION_FILE_NAME } from "../server/sessions.mjs";
import { createSessionReadIndex, createSessionReadLane, MAX_SESSION_READS, selectSessionPage } from "../server/session-reads.mjs";

test("shared discovery coalesces, retries incomplete results, ignores superseded walks and cancels only the last reader", async () => {
  const walks = [], applied = [];
  let now = 100_000;
  const index = createSessionReadIndex({
    discover: (signal) => new Promise((resolve, reject) => {
      walks.push({ resolve, signal });
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }),
    now: () => now, apply: (value) => applied.push(value.label),
  });
  const a = new AbortController(), b = new AbortController();
  const first = index.ensure(a.signal), second = index.ensure(b.signal);
  await nextTurn();
  assert.equal(walks.length, 1);
  a.abort();
  await assert.rejects(first, { name: "AbortError" });
  assert.equal(walks[0].signal.aborted, false);
  walks[0].resolve({ label: "good", complete: true });
  assert.equal((await second).label, "good");
  await index.ensure(b.signal);
  assert.deepEqual(applied, ["good"]); assert.equal(walks.length, 1);
  now += 2_001;
  const partial = index.ensure(b.signal);
  await nextTurn();
  walks[1].resolve({ label: "partial", complete: false }); await partial;
  const retry = index.ensure(b.signal);
  await nextTurn();
  index.publish(index.ticket(), { label: "newer scan", complete: true });
  walks[2].resolve({ label: "older walk", complete: true }); await retry;
  assert.deepEqual(applied, ["good", "partial", "newer scan"]);
  const abandon = index.ensure(b.signal, true);
  await nextTurn(); b.abort();
  await assert.rejects(abandon, { name: "AbortError" });
  assert.equal(walks[3].signal.aborted, true);
});

test("bounded top 50 matches stable full sort, including ties, parents, other workspaces and empty queries", async () => {
  const metas = Array.from({ length: 4003 }, (_, i) => ({
    id: `s${i}`, title: i % 4 ? "BETA" : null, parentSession: i % 7 ? null : "alpha",
    workspaceTitle: i % 3 ? "gamma" : "Delta", lastActivityAt: (i * 11) % 23,
  }));
  const signal = new AbortController().signal;
  for (const q of ["", "beta", "alpha", "delta", "s155", "no-such-match"]) {
    const expected = metas.filter((m) => !q || [m.id, m.title, m.parentSession, m.workspaceTitle]
      .some((v) => String(v || "").toLowerCase().includes(q))).sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    const { rows, total } = await selectSessionPage(metas, q, signal);
    assert.deepEqual(rows, expected.slice(0, 50)); assert.equal(total, expected.length);
  }
});

class ControlledWorker extends EventEmitter {
  pending = null;
  ref() {}
  unref() {}
  postMessage(message) { this.pending = message.task; }
  terminate() { this.terminated = true; return Promise.resolve(0); }
  success(value) { this.emit("message", { value }); }
}

test("read lane caps admission and discards an aborted or failed worker before serving the next client", async (t) => {
  const workers = [];
  const lane = createSessionReadLane("unused", { makeWorker: () => {
    const worker = new ControlledWorker(); workers.push(worker); return worker;
  } });
  t.after(() => lane.stop());
  const controllers = Array.from({ length: MAX_SESSION_READS + 1 }, () => new AbortController());
  const inFlight = controllers.slice(0, -1).map((controller, i) => lane.read({ kind: i }, controller.signal));
  await assert.rejects(lane.read({ kind: 99 }, controllers.at(-1).signal), { code: "session-read-busy" });
  controllers[2].abort(); await assert.rejects(inFlight[2], { name: "AbortError" });
  controllers[0].abort(); await assert.rejects(inFlight[0], { name: "AbortError" });
  assert.equal(workers.length, 1); assert.ok(!workers[0].terminated);
  workers[0].success("discarded");
  await nextTurn();
  assert.equal(workers.length, 2); assert.equal(workers[0].terminated, true);
  workers[0].success("late"); // an old worker can no longer resolve the next client's promise
  assert.equal(workers[1].pending.kind, 1);
  workers[1].emit("error", new Error("synthetic worker crash"));
  await assert.rejects(inFlight[1], { code: "session-read-unavailable" });
  await nextTurn();
  for (let i = 3; i < inFlight.length; i++) {
    assert.equal(workers[2].pending.kind, i);
    workers[2].success(i); assert.equal(await inFlight[i], i);
  }
  lane.stop();
  await assert.rejects(lane.read({}, controllers.at(-1).signal), { code: "stopped" });
});

test("stalled reads have a finite deadline; retry waits for decode to finish and stop releases all waiters", async () => {
  const workers = [];
  const lane = createSessionReadLane("unused", { timeoutMs: 40, makeWorker: () => {
    const worker = new ControlledWorker(); workers.push(worker); return worker;
  } });
  const signal = new AbortController().signal;
  await assert.rejects(lane.read({ kind: "held" }, signal), { code: "session-read-unavailable" });
  const retry = lane.read({ kind: "retry" }, signal);
  assert.equal(workers.length, 1); assert.ok(!workers[0].terminated);
  assert.equal(workers[0].pending.kind, "held");
  workers[0].success("discarded");
  await nextTurn();
  workers.at(-1).success("ok"); assert.equal(await retry, "ok"); assert.equal(workers.length, 2);
  const a = lane.read({}, signal), b = lane.read({}, signal); lane.stop();
  await Promise.all([a, b].map((p) => assert.rejects(p, { code: "stopped" })));
  assert.ok(!workers[1].terminated);
  workers[1].success("discarded");
  assert.equal(workers[1].terminated, true);
});

function get(service, route, search = "") {
  const req = Object.assign(new EventEmitter(), { headers: {} });
  const res = Object.assign(new EventEmitter(), {
    headersSent: false,
    writeHead(status) { this.status = status; this.headersSent = true; },
    end(body) { this.body = JSON.parse(body); },
    setHeader(name, value) { (this.extra ||= {})[name] = value; },
  });
  const promise = service.handle(req, res, { route, method: "GET", url: new URL(`http://fixture.test${route}${search}`) }).then(() => res);
  return { res, promise };
}

function tempHome(t) {
  const old = process.env.DSH_HOME, home = fs.mkdtempSync(path.join(os.tmpdir(), "kanban-session-read-test-"));
  process.env.DSH_HOME = home;
  t.after(() => {
    if (old === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = old;
    fs.rmSync(home, { recursive: true, force: true });
  });
  return home;
}

function installFixture(home, id, messages = 0) {
  const dir = path.join(home, "sessions", "fixture-workspace", id);
  fs.mkdirSync(dir, { recursive: true });
  const root = path.join(home, "synthetic-project"), file = path.join(dir, SESSION_FILE_NAME);
  const timestamp = Date.now() - 100_000;
  const event = (type, seq, data) => ({ type, seq, time: timestamp + seq, data });
  const events = [event("session", 1, { id, cwd: root, createdAt: timestamp }),
    event("user/message", 2, { content: [{ type: "text", text: "synthetic question" }] })];
  for (let i = 0; i < messages; i++) events.push(event("assistant/message", i + 3, {
    message: { content: [{ type: "text", text: `synthetic ${i} ${"abcdef".repeat(45)}` }] },
  }));
  const end = messages + 3;
  events.push(event("tool/call", end, { name: "read", callId: "example-call", arguments: { path: "fixture.txt" } }),
    event("todo/write", end + 1, { todos: [{ content: "synthetic task", status: "completed" }] }),
    event("turn/end", end + 2, { reason: { kind: "completed" } }));
  const raw = Buffer.from(events.map((row) => JSON.stringify(row)).join("\n") + "\n");
  fs.writeFileSync(file, zstdCompressSync(raw));
  const projcache = path.join(home, "storages", "session_projcache", "sessions");
  fs.mkdirSync(projcache, { recursive: true });
  fs.writeFileSync(path.join(projcache, id + ".json"), JSON.stringify({ record: {
    identity: { cwd: root, createdAt: timestamp }, rows: { title: { val: "Synthetic " + id },
      timeContext: { val: { lastMessageTime: timestamp + end } } },
  } }));
  return { file, dir, raw, end, event };
}

test("large synthetic transcript: /ping progresses during cold decode, host does no session FS; projections, lock and rewrites stay correct", async (t) => {
  const home = tempHome(t), id = "demo";
  const { file, dir, raw, end, event } = installFixture(home, id, 32_000);
  assert.ok(raw.length > 10 * 1024 * 1024);
  const source = createSessionSource({ dshHome: home });
  const meta = source.discover().sessions[0], parsed = source.loadParsed(meta);
  const expectedEvents = source.readApiEvents(parsed, { after: end - 3, limit: 3 });
  const expectedCall = source.findToolCall(parsed, "example-call");
  const service = createKanbanService(); t.after(() => service.stop());
  // Workers import their own fs. These traps detect a synchronous main-thread
  // directory scan, transcript read or per-result lock stat even on a fast CI host.
  const syncHits = [], prefix = path.join(home, "sessions");
  for (const method of ["readdirSync", "lstatSync", "statSync", "readFileSync"]) {
    const orig = fs[method];
    t.mock.method(fs, method, function(file, ...args) {
      if (typeof file === "string" && (file === prefix || file.startsWith(prefix + path.sep))) {
        syncHits.push(method); throw new Error("main-thread session I/O");
      }
      return orig.call(this, file, ...args);
    });
  }

  const list = await get(service, "/sessions", "?q=sYnTheTic").promise;
  assert.equal(list.status, 200); assert.equal(list.body.total, 1); assert.equal(list.body.sessions[0].id, id);
  assert.equal(list.body.sessions[0].isLive, false);
  fs.writeFileSync(path.join(dir, "session.lock"), "synthetic");
  assert.equal((await get(service, "/sessions", "?q=demo").promise).body.sessions[0].isLive, true);

  const before = performance.now();
  let finished = false;
  const read = get(service, "/session/demo", `?after=${end - 3}&limit=3`).promise.then((res) => { finished = true; return res; });
  await sleep(5); // Process a different host request while the real worker is inflating/parsing.
  const ping = await get(service, "/ping").promise;
  assert.equal(ping.status, 200); assert.equal(finished, false, "large detail finished/blocked the host before /ping");
  const pingMs = performance.now() - before;
  const detail = await read;
  t.diagnostic(`synthetic ${(raw.length / 1048576).toFixed(1)} MiB: concurrent /ping ${pingMs.toFixed(1)}ms, detail ${(performance.now() - before).toFixed(1)}ms`);
  assert.equal(detail.status, 200); assert.deepEqual(detail.body.events, expectedEvents);
  assert.equal(detail.body.session.eventCount, parsed.eventCount);
  assert.deepEqual(detail.body.session.todos, source.latestTodos(parsed).todos);
  assert.equal(detail.body.session.isLive, true);
  assert.deepEqual((await get(service, "/session/demo/tool-call", "?callId=example-call").promise).body.toolCall, expectedCall);

  // Appended frames invalidate the worker's own one-entry parse cache.
  const appended = event("tool/call", end + 8, { name: "read", callId: "new-call", arguments: { path: "new.txt" } });
  fs.appendFileSync(file, zstdCompressSync(Buffer.from(JSON.stringify(appended) + "\n")));
  const updated = await get(service, "/session/demo/tool-call", "?callId=new-call").promise;
  assert.equal(updated.body.toolCall.callId, "new-call");
  const next = await get(service, "/session/demo", `?after=${end + 2}&limit=1`).promise;
  assert.equal(next.body.events[0].seq, end + 8);
  fs.writeFileSync(file, "not valid JSONL");
  assert.equal((await get(service, "/session/demo").promise).status, 400);
  const missingCall = await get(service, "/session/demo/tool-call", "?callId=absent").promise;
  assert.equal(missingCall.status, 200); assert.equal(missingCall.body.found, false);
  fs.writeFileSync(file, zstdCompressSync(Buffer.from(JSON.stringify(appended) + "\n")));
  assert.equal((await get(service, "/session/demo").promise).status, 200);
  fs.unlinkSync(file);
  assert.equal((await get(service, "/session/demo").promise).status, 404);

  // Unknown IDs bypass a still-fresh directory snapshot.
  installFixture(home, "new-id");
  assert.equal((await get(service, "/session/new-id").promise).status, 200);
  assert.deepEqual(syncHits, []);
});

test("HTTP backpressure is retryable, live approvals bypass a full disk queue, disconnects free capacity", async (t) => {
  const home = tempHome(t); installFixture(home, "demo");
  let listener;
  const service = createKanbanService({ ctx: { on(name, fn) { if (name === "session/event") listener = fn; } } });
  service.start(); t.after(() => service.stop());
  listener({ id: "demo" }, { type: "tool/call", data: { callId: "instant", name: "read", arguments: { path: "live.txt" } } });
  const reads = Array.from({ length: MAX_SESSION_READS }, () => get(service, "/sessions"));
  const blocked = await get(service, "/session/demo", "?locale=en").promise;
  assert.equal(blocked.status, 503); assert.equal(blocked.body.error, "session-read-busy");
  assert.equal(blocked.body.message, "The session read queue is full. Try again shortly."); assert.equal(blocked.extra["Retry-After"], "1");
  const live = await get(service, "/session/demo/tool-call", "?callId=instant").promise;
  assert.equal(live.status, 200); assert.equal(live.body.toolCall.callId, "instant");
  const aborted = reads.pop();
  aborted.res.destroyed = true; aborted.res.emit("close"); await aborted.promise;
  const retry = get(service, "/session/demo");
  assert.ok((await Promise.all(reads.map((r) => r.promise))).every((res) => res.status === 200));
  assert.equal((await retry.promise).status, 200);
});
