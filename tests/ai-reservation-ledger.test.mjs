import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { createKanbanService } from "../server/service.mjs";
import { createLlmAnalyzer } from "../server/analyzer-llm.mjs";
import { createEmptyState, createStore, emptyUsage, rolloverUsage, todayKey } from "../server/store.mjs";
import { cardFixture, request } from "./helpers/card-write-fixture.mjs";

function host(stream) {
  return {
    logger: { warn() {}, info() {} },
    get(name) {
      if (name === "llm") return { stream, listProviders: () => [{ id: "local-fake" }] };
      if (name === "agentDefaultModel") return { currentSelection: () => ({ provider: "local-fake", model: "test-only" }) };
    },
  };
}
async function* reply() {
  yield { type: "text-delta", index: 0, text: "polished fixture text" };
  yield { type: "usage", usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 } };
  yield { type: "finish", reason: { kind: "stop" } };
}
function fixture(t, used = 0) {
  let service;
  let onDispatch = () => {};
  let sends = 0;
  const ctx = host(options => { sends++; onDispatch(options); return reply(); });
  const board = cardFixture({ createStore, createEmptyState, createKanbanService: () => (service = createKanbanService({ ctx })) }, 1, state => {
    Object.assign(state.settings, { autoScan: false, aiEnabled: true, aiProvider: "local-fake", aiModel: "test-only", dailyAiCallLimit: 10 });
    state.usage.budgetUsed = used;
  });
  t.after(board.dispose);
  const store = createStore({ dshHome: board.home });
  return { ...board, store,
    async stateAt(compact, etag) {
      const url = new URL("http://board.invalid/state" + (compact ? "?maintenance=summary" : ""));
      const res = { writeHead(status, h) { this.status = status; this.tag = h.ETag; },
        end(body) { this.body = body ? JSON.parse(body) : null; } };
      await service.handle({ headers: etag ? { "if-none-match": etag } : {} }, res, { url, route: "/state", method: "GET" });
      return { status: res.status, body: res.body, etag: res.tag };
    },
    dispatches: () => sends,
    watch: fn => { onDispatch = fn; },
    ledger: () => JSON.parse(fs.readFileSync(store.budgetFile, "utf8")),
    polish: () => board.command("task.polishPrompt", { prompt: "private synthetic source" }),
    export: () => request(service, "/export"),
  };
}

test("reserve is on disk before provider dispatch, without writing any board content", async t => {
  const board = fixture(t, 2);
  const before = fs.readFileSync(board.stateFile, "utf8");
  let atDispatch;
  board.watch(() => {
    atDispatch = { ledger: board.ledger(), board: fs.readFileSync(board.stateFile, "utf8") };
  });
  const result = await board.polish();
  assert.equal(result.data.data.polished, true);
  assert.equal(board.dispatches(), 1);
  assert.deepEqual(atDispatch.ledger, { day: todayKey(), budgetUsed: 3 });
  assert.equal(atDispatch.board, before, "no full-board serialization while reserving");
  if (process.platform !== "win32") assert.equal(fs.statSync(board.store.budgetFile).mode & 0o777, 0o600);
  const usage = board.disk().usage;
  assert.equal(usage.budgetUsed, 3);
  assert.equal(usage.calls, 1);
  assert.equal(usage.attempts, 1);
  assert.equal(usage.tokens, 8);
});

test("real process exit inside an unfinished dispatch cannot grant a fresh unit on restart", async t => {
  const board = fixture(t, 9);
  // The child exits without stop()/finally or any model chunks. Its board on
  // disk is exactly the one that another host sees after a process crash.
  const serviceUrl = new URL("../server/service.mjs", import.meta.url).href;
  const fixtureUrl = new URL("./helpers/card-write-fixture.mjs", import.meta.url).href;
  const source = `
    import { createKanbanService } from ${JSON.stringify(serviceUrl)};
    import { request } from ${JSON.stringify(fixtureUrl)};
    const ctx = (${host.toString()})(() => process.exit(73));
    const service = createKanbanService({ ctx });
    await request(service, "/command", { op: "task.polishPrompt", payload: { prompt: "synthetic only" } });
    process.exit(74);
  `;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", source],
    { env: { ...process.env, DSH_HOME: board.home }, encoding: "utf8", timeout: 8000 });
  assert.equal(child.status, 73, String(child.error || child.stderr));
  assert.equal(board.disk().usage.budgetUsed, 9, "provider never completed");
  assert.deepEqual(board.ledger(), { day: todayKey(), budgetUsed: 10 });
  board.restart();
  assert.equal((await board.board()).data.usage.budgetUsed, 10);
  assert.equal((await board.polish()).data.data.reason, "daily-budget");
  assert.equal(board.dispatches(), 0);
});

test("unreadable, corrupt and unwritable ledgers fail closed; retry never erases the previous charge", async t => {
  const board = fixture(t);
  const expected = { day: todayKey(), budgetUsed: 4 };
  fs.writeFileSync(board.store.budgetFile, "{broken", { mode: 0o600 });
  board.restart();
  async function verifyBlock() {
    const result = await board.polish();
    assert.equal(result.status, 200);
    assert.equal(result.data.data.reason, "budget-storage");
    assert.equal(result.data.data.prompt, "private synthetic source");
    assert.equal(board.dispatches(), 0);
  }
  await verifyBlock();
  assert.equal(fs.readFileSync(board.store.budgetFile, "utf8"), "{broken");
  fs.writeFileSync(board.store.budgetFile, JSON.stringify(expected));
  const open = fs.openSync;
  const readFailure = t.mock.method(fs, "openSync", function (file, flags, ...rest) {
    if (file === board.store.budgetFile && (flags === "r" || flags === (fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)))) throw Object.assign(new Error("synthetic read denial"), { code: "EACCES" });
    return open.call(this, file, flags, ...rest);
  });
  await verifyBlock();
  readFailure.mock.restore();
  const rename = fs.renameSync;
  const writeFailure = t.mock.method(fs, "renameSync", function (from, to) {
    if (to === board.store.budgetFile) throw Object.assign(new Error("synthetic disk full"), { code: "ENOSPC" });
    return rename.call(this, from, to);
  });
  await verifyBlock();
  writeFailure.mock.restore();
  assert.deepEqual(board.ledger(), expected);
  assert.equal((await board.polish()).data.data.polished, true);
  assert.equal(board.dispatches(), 1);
  assert.equal(board.ledger().budgetUsed, 5);
});

test("older backups cannot refund reservations, and larger same-day imported usage becomes the next floor", async t => {
  const board = fixture(t, 5);
  const original = (await board.export()).data;
  assert.equal((await board.polish()).data.data.polished, true);
  async function restore(used) {
    const backup = structuredClone(original);
    Object.assign(backup.state.usage, { calls: 0, budgetUsed: used });
    const preview = await board.command("backup.preview", { backup });
    assert.equal(preview.status, 200);
    assert.equal((await board.command("backup.restore", { backup, ...preview.data.data })).status, 200);
    return board.disk().usage.budgetUsed;
  }
  assert.equal(await restore(1), 6);
  assert.equal(await restore(9), 9);
  assert.equal(await restore(0), 9);
  board.restart();
  assert.equal((await board.polish()).data.data.polished, true);
  assert.deepEqual(board.ledger(), { day: todayKey(), budgetUsed: 10 });
  assert.equal((await board.polish()).data.data.reason, "daily-budget");
  assert.equal(board.dispatches(), 2);
});

test("the tiny ledger rolls at local midnight and stale same-day in-memory counters cannot lower it", t => {
  const board = fixture(t);
  const late = new Date(2030, 0, 12, 23, 59).getTime();
  const early = new Date(2030, 0, 13, 0, 1).getTime();
  const usage = { ...emptyUsage(), date: todayKey(late), budgetUsed: 8 };
  assert.equal(board.store.reserveAiBudget(usage, 10, late).budgetUsed, 9);
  assert.equal(board.store.reserveAiBudget(usage, 10, late).budgetUsed, 10);
  assert.equal(board.store.reserveAiBudget(usage, 10, late), null);
  assert.equal(board.store.reserveAiBudget(usage, 10, early).budgetUsed, 1);
  assert.deepEqual(board.ledger(), { day: todayKey(early), budgetUsed: 1,
    previous: [{ day: todayKey(late), budgetUsed: 10 }] });
});

test("analysis transport retries consume exactly one durable unit; ledger errors consume none and never reach transport", async t => {
  const board = fixture(t);
  const seen = [];
  const ctx = host(() => {
    seen.push(board.ledger().budgetUsed);
    const attempt = seen.length;
    return (async function* () {
      if (attempt === 1) { yield { type: "finish", reason: { kind: "max-tokens" } }; return; }
      yield { type: "text-delta", index: 0, text: JSON.stringify({ ignore: true, tasks: [], sessionSummary: "synthetic" }) };
      yield { type: "finish", reason: { kind: "stop" } };
    })();
  });
  let usage = emptyUsage();
  const analyzer = createLlmAnalyzer({ ctx, reserveUnit: () => Boolean(usage = board.store.reserveAiBudget(usage, 10)) });
  const input = { provider: "local-fake", model: "test-only", digest: "synthetic", existingTasks: [] };
  const result = await analyzer.analyze(input);
  assert.equal(result.ok, true);
  assert.deepEqual(seen, [1, 1]);
  assert.equal(analyzer.getBudget().calls, 1);
  assert.equal(analyzer.getBudget().attempts, 2);
  fs.writeFileSync(board.store.budgetFile, "null");
  assert.equal((await analyzer.analyze(input)).code, "budget-storage");
  assert.deepEqual(seen, [1, 1]);
});

function midnight(t) {
  const late = new Date(2030, 0, 12, 23, 59, 59, 500).getTime();
  const early = new Date(2030, 0, 13, 0, 0, 0, 500).getTime();
  let clock = late;
  t.mock.method(Date, "now", () => clock);
  return { yesterday: todayKey(late), today: todayKey(early), pass: () => { clock = early; } };
}

test("an idle board changes its ETag and usage date at midnight without writing either file", async t => {
  const day = midnight(t), board = fixture(t, 10);
  const original = fs.readFileSync(board.stateFile, "utf8");
  assert.ok(!fs.existsSync(board.store.budgetFile));
  const old = await Promise.all([board.stateAt(false), board.stateAt(true)]);
  for (const item of old) { assert.equal(item.body.usage.date, day.yesterday); assert.equal(item.body.usage.budgetUsed, 10); }
  day.pass();
  for (const compact of [false, true]) {
    const read = await board.stateAt(compact, old[Number(compact)].etag);
    assert.equal(read.status, 200); assert.notEqual(read.etag, old[Number(compact)].etag);
    assert.equal(read.body.usage.date, day.today); assert.equal(read.body.usage.budgetUsed, 0);
    assert.equal((await board.stateAt(compact, read.etag)).status, 304);
  }
  assert.equal((await board.export()).data.state.usage.date, day.today);
  assert.equal(fs.readFileSync(board.stateFile, "utf8"), original);
  assert.ok(!fs.existsSync(board.store.budgetFile));
});

for (const fail of [false, true]) {
  test("a previous-day reservation remains charged once when its completion " + (fail ? "fails" : "succeeds") + " after midnight", async t => {
    const day = midnight(t), board = fixture(t, 9);
    let atDispatch;
    board.watch(() => {
      atDispatch = board.ledger();
      day.pass();
      if (fail) throw new Error("synthetic provider failure");
    });
    const result = await board.polish();
    assert.equal(result.status, 200);
    assert.equal(result.data.data.polished, !fail);
    assert.deepEqual(atDispatch, { day: day.yesterday, budgetUsed: 10 });
    assert.equal(board.disk().usage.budgetUsed, 0); assert.equal(board.disk().usage.calls, fail ? 0 : 1);
    assert.equal(board.disk().usage.date, day.today); assert.deepEqual(board.ledger(), atDispatch);
    board.restart(); // A completion count on the new day cannot re-seed the old budget after restart.
    assert.equal((await board.board()).data.usage.budgetUsed, 0);
    board.watch(() => {});
    for (let i = 1; i <= 10; i++) {
      const response = await board.polish();
      assert.equal(response.data.data.polished, true, "legitimate new-day request " + i);
      assert.deepEqual(board.ledger(), { day: day.today, budgetUsed: i,
        previous: [{ day: day.yesterday, budgetUsed: 10 }] });
    }
    assert.equal((await board.polish()).data.data.reason, "daily-budget");
    assert.equal(board.dispatches(), 11);
    assert.equal(board.disk().usage.calls, fail ? 10 : 11);
    assert.equal(board.disk().usage.budgetUsed, 10);
  });
}

test("migration stays conservative for unversioned or malformed counters, not for known dispatch accounting", () => {
  const now = new Date(2030, 0, 12, 12).getTime(), date = todayKey(now);
  for (const raw of [{ date, calls: 7 }, { date, calls: 7, budgetUsed: 0 },
    { date, calls: 7, budgetUsed: -2, budgetBasis: "dispatch" }]) {
    assert.equal(rolloverUsage(raw, now).budgetUsed, 7);
  }
  const modern = rolloverUsage({ date, calls: 7, budgetUsed: 1, budgetBasis: "dispatch" }, now);
  assert.equal(modern.budgetUsed, 1); assert.equal(rolloverUsage(modern, now).budgetUsed, 1);
});

test("prompt polish masks credentials before dispatching to the provider", async t => {
  const board = fixture(t);
  let dispatched;
  board.watch(options => { dispatched = options.messages[0].content[0].text; });
  const prompt = "Please revise https://example.org/?key=synthetic";
  assert.equal((await board.command("task.polishPrompt", { prompt })).data.data.polished, true);
  assert.match(dispatched, /Please revise/);
  assert.doesNotMatch(dispatched, /synthetic/);
});

test("a return to a recent local date restores its floor across settings, dispatch and restart", async t => {
  const first = new Date(2030, 0, 12, 23, 0).getTime(), second = first + 3_600_000;
  let clock = first;
  t.mock.method(Date, "now", () => clock);
  const b = fixture(t, 9);
  assert.ok((await b.polish()).data.data.polished);
  clock = second;
  assert.equal((await b.command("settings.update", { patch: { autoScan: false } })).status, 200);
  clock = first;
  assert.equal((await b.board()).data.usage.budgetUsed, 10);
  clock = second;
  assert.ok((await b.polish()).data.data.polished);
  clock = first;
  b.restart();
  assert.equal((await b.board()).data.usage.budgetUsed, 10);
  assert.equal((await b.polish()).data.data.reason, "daily-budget");
  clock = second;
  assert.equal((await b.board()).data.usage.budgetUsed, 1);
  assert.equal(b.dispatches(), 2);
});

for (const oldLedger of [false, true]) test("the previous board's higher floor survives rollover before dispatch, ledger=" + oldLedger, async t => {
  const first = new Date(2030, 0, 12, 23).getTime(), second = first + 3_600_000;
  let clock = first;
  t.mock.method(Date, "now", () => clock);
  const b = fixture(t, 10);
  if (oldLedger) fs.writeFileSync(b.store.budgetFile, JSON.stringify({ day: todayKey(), budgetUsed: 1 }));
  clock = second;
  b.restart();
  assert.equal((await b.command("task.create", { title: "Day two" })).status, 200);
  assert.equal((await b.board()).data.usage.budgetUsed, 0);
  assert.ok((await b.polish()).data.data.polished);
  clock = first;
  b.restart();
  assert.equal((await b.board()).data.usage.budgetUsed, 10);
  assert.equal((await b.polish()).data.data.reason, "daily-budget");
  assert.equal(b.dispatches(), 1);
});

test("the journal stays bounded and rejects duplicate dates without discarding charges", t => {
  const b = fixture(t);
  const start = new Date(2030, 0, 12, 12).getTime();
  for (let day = 0; day < 10; day++) {
    const now = start + day * 86400000;
    assert.equal(b.store.reserveAiBudget(emptyUsage(), 10, now).budgetUsed, 1);
  }
  assert.equal(b.ledger().previous.length, 2);
  assert.ok(fs.statSync(b.store.budgetFile).size <= 256);
  const row = { day: todayKey(), budgetUsed: 3 };
  const invalid = JSON.stringify({ ...row, previous: [row] });
  fs.writeFileSync(b.store.budgetFile, invalid);
  assert.throws(() => b.store.reserveAiBudget(emptyUsage(), 10), { code: "budget-storage" });
  assert.equal(fs.readFileSync(b.store.budgetFile, "utf8"), invalid);
});

test("a corrupt sidecar blocks AI but cannot prevent manual edits after midnight", async t => {
  let clock = new Date(2030, 0, 12, 23).getTime();
  t.mock.method(Date, "now", () => clock);
  const b = fixture(t, 10);
  fs.writeFileSync(b.store.budgetFile, "{broken");
  clock += 3_600_000;
  b.restart();
  assert.equal((await b.command("task.create", { title: "Unrelated manual edit" })).status, 200);
  assert.equal((await b.polish()).data.data.reason, "budget-storage");
  assert.equal(fs.readFileSync(b.store.budgetFile, "utf8"), "{broken");
  assert.equal((await b.export()).data.state.pendingAiBudget, undefined);
  fs.writeFileSync(b.store.budgetFile, JSON.stringify({ day: todayKey(), budgetUsed: 1 }));
  clock -= 3_600_000;
  b.restart();
  assert.equal((await b.board()).data.usage.budgetUsed, 10);
  assert.equal((await b.polish()).data.data.reason, "daily-budget");
  assert.equal(b.dispatches(), 0);
});
