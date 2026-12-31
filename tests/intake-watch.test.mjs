import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "../server/store.mjs";
import { createIntakeWatch, hasIntakeWatch } from "../server/intake-watch.mjs";

const fingerprint = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const time = Date.UTC(2026, 11, 31);
const row = (tool = "codex", at = time, id = 0) => ({ tool, digest: fingerprint([tool, id]), at });
const target = { id: "t_experiment", createdAt: new Date(time - 1234).toISOString() };
const set = (watch, tools, expectedRevision = watch.snapshot().revision) =>
  watch.commands["intake.watch"]({ expectedRevision, tools });
const check = watch => watch.commands["intake.check"]({ expectedRevision: watch.snapshot().revision });

function fixture(t, standalone = true) {
  const root = fs.mkdtempSync(join(tmpdir(), "sk-intake-watch-"));
  const store = createStore(standalone ? { dataDir: root } : { dshHome: root });
  store.load();
  const boardId = fingerprint(["board/v1", standalone, store.dir]);
  const file = join(store.dir, "intake-watch.json");
  const timers = new Set(), instances = [], calls = [];
  let at = time, blocked = false, changed = 0;
  function open(scan = async () => ({ rows: [], incomplete: false }), options = {}) {
    const watch = createIntakeWatch({ dataDir: store.dir, withCurrentBoard: store.withCurrentBoard,
      standalone, boardId: () => boardId, blocked: () => blocked, now: () => at,
      repeat(fn, ms) { assert.equal(ms, 300000); timers.add(fn); return fn; },
      cancel(fn) { timers.delete(fn); }, onChange() { changed++; },
      scan(tools, signal) { calls.push({ tools, signal }); return scan(tools, signal); },
      ...options,
    });
    instances.push(watch);
    return watch;
  }
  t.after(() => {
    for (const watch of instances) watch.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { open, root, file, calls, timers, store, get changed() { return changed; },
    tick: async () => { at += 300000; await Promise.all([...timers].map(fn => fn())); },
    advance: ms => { at += ms; }, block: value => { blocked = value; },
    disk: () => fs.readFileSync(file, "utf8") };
}

const auto = { mode: "apply", provider: "fixture", model: "test" };
const allow = { validateAutomation: config => config.provider === auto.provider && config.model === auto.model };
const grant = (watch, automation = auto, tools = ["codex"]) => watch.commands["intake.watch"]({
  tools, expectedRevision: watch.snapshot().revision, automation,
});

test("an index grant cannot authorize models, and explicitly enabling one leaves past activity manual", async t => {
  for (const standalone of [false, true]) {
    const f = fixture(t, standalone), runs = [];
    let rows = [row()];
    const scan = async () => ({ rows, incomplete: false });
    const old = f.open(scan);
    set(old, ["codex"]);
    await check(old);
    assert.equal(JSON.parse(f.disk()).version, 1);
    assert.throws(() => grant(old));
    old.stop();
    const watch = f.open(scan, { ...allow, onActivity: revision => runs.push(revision) });
    await watch.start();
    assert.equal(watch.snapshot().automation, null);
    assert.equal(watch.claim(watch.snapshot().revision, rows[0]), false);
    for (const config of [{ ...auto, mode: "unknown" }, { ...auto, model: "other" }, { ...auto, since: 1 },
      { ...auto, provider: "x".repeat(101) }, { ...auto, secret: "private" }, {}]) {
      assert.throws(() => grant(watch, config));
    }
    assert.throws(() => grant(watch, auto, []));
    const { revision } = grant(watch);
    const baseline = await check(watch);
    assert.deepEqual(baseline.automation, { ...auto, since: time });
    assert.equal(watch.claim(revision, rows[0]), false);
    assert.equal(baseline.stats.queued, 0);
    assert.equal(runs.length, 0);
    rows = [row("codex", time + 1)];
    await f.tick();
    assert.deepEqual(runs, [revision]);
    assert.equal(watch.snapshot().stats.queued, 1);
    assert.equal(watch.pending().get(row().digest).queued, true);
    assert.ok(!f.disk().includes("queued"));
    assert.equal(watch.claim(revision, row()), false);
    assert.equal(watch.claim(revision, { ...rows[0], tool: "claude" }), false);
    assert.equal(watch.claim(revision, rows[0]), true);
    assert.equal(watch.snapshot().stats.processing, 1);
    assert.equal(watch.finish(revision, rows[0], { kind: "review", body: "private" }), false);
    assert.equal(watch.finish(revision, rows[0], { kind: "review" }), true);
    await f.tick();
    assert.equal(watch.snapshot().stats.review, 1);
    assert.deepEqual(runs, [revision]);
    assert.equal(set(watch, ["codex", "pi"]).automation, null);
    assert.equal(watch.pending().get(row().digest).decision, undefined);
    assert.doesNotMatch(f.disk(), /private|fixture|decision|automation/);
  }
});

test("only one claimant can dispatch per activity, surviving a restart, timeout and route pause", async t => {
  const f = fixture(t, false), stamp = row("codex", time + 1);
  let rows = [], enabled = true, scheduled = 0;
  const start = () => f.open(async () => ({ rows, incomplete: false }), {
    validateAutomation: () => enabled, onActivity() { scheduled++; },
  });
  const a = start(), { revision } = grant(a, { ...auto, mode: "suggest" });
  await check(a);
  rows = [stamp];
  enabled = false;
  await f.tick();
  assert.equal(scheduled, 0);
  assert.equal(a.snapshot().paused, true);
  assert.equal(a.claim(revision, stamp), false);
  enabled = true;
  await f.tick();
  assert.equal(a.snapshot().paused, false);
  assert.equal(scheduled, 1);
  const b = start();
  assert.equal(a.claim(revision, stamp), true);
  assert.equal(b.claim(revision, stamp), false);
  assert.equal(a.finish(revision, stamp, { kind: "processing" }), false);
  const match = { kind: "update", target: { ...target, updatedAt: new Date(time).toISOString() }, version: fingerprint("raw") };
  for (const wrong of [{ ...match, version: "raw" }, { ...match, target }, { ...match, kind: "action" },
    { ...match, target: { ...match.target, title: "raw" } }]) assert.equal(a.finish(revision, stamp, wrong), false);
  assert.equal(a.finish(revision, stamp, match), true);
  assert.equal(b.finish(revision, stamp, match), false);
  a.stop();
  await b.start();
  assert.equal(b.claim(revision, stamp), false);
  assert.deepEqual(b.pending().get(stamp.digest).decision, match);
  assert.ok(!JSON.stringify(b.snapshot()).includes(match.version));
  assert.doesNotMatch(f.disk(), /raw/);
  rows = [row("codex", time + 600001)];
  await f.tick();
  assert.equal(b.pending().get(stamp.digest).decision, undefined);
  assert.equal(b.claim(revision, rows[0]), true);
  b.stop();
  const c = start();
  f.advance(300001);
  await c.start();
  assert.equal(c.claim(revision, rows[0]), false, "a crash must never authorize a retry");
  assert.equal(c.pending().get(stamp.digest).decision.kind, "review");
  assert.equal(c.finish(revision, rows[0], match), false);
  assert.equal(c.ack(rows, revision).pending, 0);
});

test("revocation, seeing an item and newer activity all invalidate a model result and prevent double counting", async t => {
  const f = fixture(t, false);
  let rows = [];
  const open = () => f.open(async () => ({ rows, incomplete: false }), allow);
  const a = open(), b = open();
  const { revision } = grant(a);
  await check(a);
  async function next() {
    rows = [row("codex", (rows[0]?.at ?? time) + 1)];
    await f.tick();
    assert.equal(a.claim(revision, rows[0]), true);
    return rows[0];
  }
  const previous = await next();
  await next();
  assert.equal(a.finish(revision, previous, { kind: "review" }), false);
  b.ack(rows, revision);
  assert.equal(a.finish(revision, rows[0], { kind: "action" }), false);
  const first = { ...await next(), applied: "created" };
  assert.equal(a.ack([first], revision).stats.created, 1);
  assert.equal(b.ack([first], revision).stats.created, 1);
  const second = { ...await next(), applied: "updated", target };
  assert.equal(b.ack([second], revision).stats.updated, 1);
  assert.deepEqual(a.view().bindings.get(second.digest), target);
  const late = await next();
  const changed = set(b, ["codex"]);
  assert.equal(changed.stats.updated, 0);
  assert.equal(a.finish(revision, late, { kind: "skip" }), false);
  assert.equal(a.claim(revision, late), false);
  assert.equal(a.claim(changed.revision, late), false);
  assert.equal(b.pending().get(late.digest).decision, undefined);
  assert.equal(b.pending().get(late.digest).queued, undefined);
});

test("the shared daily allowance counts failed attempts, pauses dispatch and resumes at local midnight", async t => {
  const f = fixture(t, false);
  let rows = [], runs = 0;
  const open = () => f.open(async () => ({ rows, incomplete: false }), { ...allow, onActivity() { runs++; } });
  const first = open(), { revision } = grant(first);
  await check(first);
  const late = new Date(time).setHours(23, 59, 58, 0);
  f.advance(late - time);
  rows = Array.from({ length: 13 }, (_, index) => row("codex", late, index));
  await check(first);
  const other = open();
  for (const [i, item] of rows.slice(0, 12).entries()) {
    const watcher = i % 2 ? first : other;
    assert.equal(watcher.claim(revision, item), true);
    assert.equal(watcher.finish(revision, item, { kind: "review" }), true);
  }
  assert.equal(first.snapshot().stats.today, 12);
  assert.equal(first.snapshot().stats.limit, 12);
  assert.equal(first.snapshot().paused, true);
  first.stop();
  other.stop();
  const next = open();
  await next.start();
  assert.equal(runs, 1);
  assert.equal(next.claim(revision, rows[12]), false);
  f.advance(2000);
  assert.equal((await check(next)).paused, false);
  assert.equal(next.snapshot().stats.today, 0);
  assert.equal(runs, 2);
  assert.equal(next.claim(revision, rows[12]), true);
  assert.equal(next.claim(revision, rows[0]), false);
  assert.equal(next.snapshot().stats.today, 1);
  next.reset();
  assert.equal(next.snapshot().automation, null);
  assert.equal(next.snapshot().stats.today, 0);
  assert.doesNotMatch(f.disk(), /fixture|decision|automation/);
});

test("changing the daily limit keeps the queue, claims and recent cards, including across restarts", async t => {
  const f = fixture(t);
  let rows = [], runs = 0;
  const open = () => f.open(async () => ({ rows, incomplete: false }), { ...allow, onActivity() { runs++; } });
  const watch = open();
  const config = { ...auto, dailyLimit: 2, evidenceMode: "excerpts" };
  const { revision } = grant(watch, config);
  await check(watch);
  rows = Array.from({ length: 16 }, (_, i) => row("codex", time + 1, i));
  await f.tick();
  assert.equal(watch.claim(revision, rows[0]), true);
  watch.ack([{ ...rows[0], applied: "created", savedTask: target }], revision);
  assert.equal(watch.claim(revision, rows[1]), true);
  assert.equal(watch.claim(revision, rows[2]), false);
  assert.equal((await check(watch)).paused, true);
  assert.equal(runs, 1);
  const lowered = grant(watch, { ...config, dailyLimit: 1 });
  assert.notEqual(lowered.revision, revision);
  assert.equal(lowered.stats.limit, 1);
  assert.equal(lowered.stats.today, 2);
  assert.equal(lowered.stats.review, 1);
  assert.equal(lowered.stats.created, 1);
  assert.equal(lowered.stats.queued, 14);
  assert.equal(lowered.paused, true);
  assert.deepEqual(lowered.recent[0].task, target);
  assert.equal(watch.finish(revision, rows[1], { kind: "action" }), false);
  await check(watch);
  watch.stop();
  const next = open();
  await next.start();
  assert.equal(next.snapshot().stats.today, 2);
  assert.equal(next.snapshot().paused, true);
  assert.equal(runs, 1);
  const raised = grant(next, { ...config, dailyLimit: 15 });
  assert.equal(raised.paused, false);
  assert.deepEqual(raised.automation, { ...config, dailyLimit: 15, since: time });
  await check(next);
  assert.equal(runs, 2);
  for (const item of rows.slice(0, 2)) assert.equal(next.claim(raised.revision, item), false);
  for (const item of rows.slice(2, 15)) {
    assert.equal(next.claim(raised.revision, item), true);
    assert.equal(next.finish(raised.revision, item, { kind: "skip" }), true);
  }
  assert.equal(next.claim(raised.revision, rows[15]), false);
  assert.equal(next.snapshot().stats.today, 15);
  const unlimited = grant(next, { ...config, dailyLimit: 0 });
  assert.equal(unlimited.stats.limit, 0);
  assert.equal(unlimited.paused, false);
  assert.equal(unlimited.stats.queued, 1);
  assert.equal(unlimited.stats.skip, 13);
  await check(next);
  assert.equal(runs, 3);
  assert.equal(next.claim(unlimited.revision, rows[15]), true);
  assert.equal(next.snapshot().stats.today, 16);
  next.stop();
  const reopened = open();
  await reopened.start();
  assert.equal(reopened.snapshot().stats.limit, 0);
  assert.equal(reopened.snapshot().stats.today, 16);
  assert.equal(reopened.snapshot().paused, false);
  assert.equal(reopened.claim(unlimited.revision, rows[15]), false);
  assert.equal(runs, 3);
  const legacy = grant(reopened);
  assert.equal(legacy.stats.today, 16);
  assert.equal(legacy.stats.limit, 12);
  assert.equal(legacy.paused, true);
  assert.equal(legacy.automation.evidenceMode, undefined);
  await check(reopened);
  assert.equal(runs, 3);
});

test("new evidence, model, mode or scope never processes earlier activity or refunds today's usage", async t => {
  const f = fixture(t, false);
  let rows = [];
  const watch = f.open(async () => ({ rows, incomplete: false }), { validateAutomation: () => true });
  const { revision } = grant(watch);
  await check(watch);
  rows = [row("codex", time + 1)];
  await f.tick();
  assert.equal(watch.claim(revision, rows[0]), true);
  assert.equal(watch.finish(revision, rows[0], { kind: "review" }), true);
  let at = time + 300000;
  const excerpts = { ...auto, dailyLimit: 1, evidenceMode: "excerpts" };
  const suggest = { ...excerpts, mode: "suggest" };
  const changed = { ...suggest, model: "other" };
  for (const [config, tools] of [[excerpts], [suggest], [changed], [changed, ["pi", "codex"]]]) {
    const stamp = row("codex", at + 1, rows.length);
    rows.push(stamp);
    await f.tick();
    at += 300000;
    assert.equal(watch.snapshot().stats.queued, 1);
    const result = grant(watch, config, tools);
    await check(watch);
    assert.equal(result.automation.since, at);
    assert.equal(result.stats.today, 1);
    assert.equal(result.paused, true);
    assert.equal(result.stats.queued, 0);
    assert.equal(watch.claim(result.revision, stamp), false);
  }
  set(watch, ["codex"]);
  await check(watch);
  assert.doesNotMatch(f.disk(), /automation|excerpts|decision|fixture|other/);
  const resumed = grant(watch, { ...auto, dailyLimit: 1 });
  assert.equal(resumed.stats.today, 1);
  assert.equal(resumed.paused, true);
  assert.equal(resumed.automation.evidenceMode, undefined);
  assert.equal(set(watch, []).stats.today, 0);
});

test("invalid daily limits or evidence modes cannot alter permissions or start a reader", async t => {
  const f = fixture(t), watch = f.open(undefined, allow);
  const invalid = [
    ...[-1, 1.5, null, NaN, Infinity, "12", false, Number.MAX_SAFE_INTEGER + 1].map(dailyLimit => ({ dailyLimit })),
    ...["", "raw", "EXCERPTS", null, false, 0].map(evidenceMode => ({ evidenceMode })),
  ];
  for (const patch of invalid) assert.throws(() => grant(watch, { ...auto, ...patch }), { code: "invalid-input" });
  assert.equal(f.calls.length, 0);
  grant(watch, { ...auto, dailyLimit: 90, evidenceMode: "excerpts" });
  await check(watch);
  const base = JSON.parse(f.disk());
  for (const patch of invalid) {
    fs.writeFileSync(f.file, JSON.stringify({ ...base, automation: { ...base.automation, ...patch } }));
    assert.equal(watch.snapshot().unavailable, true);
    assert.equal(hasIntakeWatch(f.root), false);
  }
});

test("older paid activity cannot run twice if the receipt leaves a full local index", async t => {
  const f = fixture(t, false);
  let rows = [];
  const watch = f.open(async () => ({ rows, incomplete: false }), allow);
  const { revision } = grant(watch, auto, ["codex", "pi"]);
  await check(watch);
  const old = row("codex", time + 2);
  rows = [old];
  await f.tick();
  assert.ok(watch.claim(revision, old));
  watch.ack([old], revision);
  rows = Array.from({ length: 1000 }, (_, index) =>
    [row("codex", time + 3, index + 1), row("pi", time + 1, index)]).flat();
  await f.tick();
  assert.equal(watch.snapshot().stats.queued, 1000);
  assert.equal(watch.snapshot().incomplete, true);
  assert.ok(!f.disk().includes(old.digest));
  // Once the quieter tool's rows expire the paid stamp fits again.
  f.advance(7 * 86400000 - 600000 + 2);
  rows = [old];
  await check(watch);
  assert.equal(watch.pending().get(old.digest).at, old.at);
  assert.equal(watch.claim(revision, old), false);
  assert.equal(watch.snapshot().stats.today, 0);
});

test("an invalid automation grant or decision fails closed without dispatch", async t => {
  const f = fixture(t), calls = [];
  let rows = [];
  const open = () => f.open(async () => ({ rows, incomplete: false }), { ...allow, onActivity: rev => calls.push(rev) });
  const watch = open(), { revision } = grant(watch);
  await check(watch);
  rows = [row("codex", time + 1)];
  await f.tick();
  assert.ok(watch.claim(revision, rows[0]));
  watch.stop();
  const base = JSON.parse(f.disk());
  for (const patch of [{ version: 1 }, { automation: null }, { automation: { ...base.automation, mode: "invalid" } },
    { today: -1 }, { today: 13 }, { through: base.automation.since - 1 }, { lastClaim: 0 },
    { rows: [{ ...base.rows[0], decision: { kind: "review", text: "unexpected" } }] }]) {
    fs.writeFileSync(f.file, JSON.stringify({ ...base, ...patch }));
    const next = open();
    await next.start();
    assert.equal(next.snapshot().unavailable, true);
    assert.equal(hasIntakeWatch(f.root), false);
    assert.equal(next.claim(revision, rows[0]), false);
    next.stop();
  }
  assert.deepEqual(calls, [revision]);
});

test("no implicit access, host confusion or stale grants; clearing removes private cursors", async t => {
  for (const standalone of [false, true]) {
    const f = fixture(t, standalone), own = standalone ? "minimax" : "dsh";
    const other = standalone ? "dsh" : "minimax";
    const watcher = f.open(async () => ({ rows: [row(other)], incomplete: false }));
    await watcher.start();
    assert.equal(f.timers.size, 0);
    assert.equal(watcher.snapshot().enabled, false);
    assert.equal(fs.existsSync(f.file), false);
    assert.equal(hasIntakeWatch(f.root), false);
    for (const tools of [null, [own], ["codex", "codex"], ["unknown"], ["codex", own], "codex"]) {
      assert.throws(() => set(watcher, tools), { code: "invalid-input" });
    }
    await assert.rejects(check(watcher), { code: "busy" });
    assert.throws(() => watcher.commands["intake.watch"]({
      tools: ["codex"], expectedRevision: "initial", path: "unexpected",
    }), { code: "invalid-input" });
    assert.equal(f.calls.length, 0);
    const current = set(watcher, [other]);
    assert.ok(current.running);
    assert.equal((await check(watcher)).pending, 1);
    assert.equal(f.calls.length, 1, "coalesce refresh while the initial scan runs");
    assert.equal(hasIntakeWatch(f.root), standalone);
    assert.throws(() => set(watcher, ["claude"], "initial"), { code: "busy" });
    assert.equal(watcher.snapshot().revision, current.revision);
    assert.deepEqual(f.calls[0].tools, [other]);
    const next = set(watcher, []);
    assert.equal(next.pending, 0);
    assert.equal(next.enabled, false);
    assert.equal(hasIntakeWatch(f.root), false);
    assert.equal(f.timers.size, 0);
    assert.ok(!f.disk().includes(row(other).digest));
    assert.throws(() => watcher.ack([row(other)], current.revision), { code: "busy" });
    await f.tick();
    assert.equal(f.calls.length, 1);
  }
});

test("without any page, a restart checks changed activity and remembers only reviewed card identities", async t => {
  const f = fixture(t);
  let rows = [row(), row("codex", time - 200), { ...row("claude"), title: "LOCAL-TITLE", nativeId: "LOCAL-ID",
    directory: "LOCAL-FOLDER", body: "LOCAL-REPLY" }];
  const scan = async () => ({ rows, incomplete: false });
  const first = f.open(scan);
  const { revision } = set(first, ["codex", "claude"]);
  assert.equal((await check(first)).pending, 2);
  assert.equal(first.pending().get(row().digest).at, time);
  assert.equal(first.ack([{ ...row(), target }], revision).pending, 1);
  assert.deepEqual(first.view().bindings.get(row().digest), target);
  assert.doesNotMatch(f.disk(), /LOCAL-/);
  assert.ok(!JSON.stringify(first.snapshot()).includes(target.id));
  if (process.platform !== "win32") assert.equal(fs.statSync(f.file).mode & 0o777, 0o600);
  await f.tick();
  assert.equal(first.snapshot().pending, 1);
  first.stop();
  assert.equal(f.timers.size, 0);

  rows = [row("codex", time + 1000), row("claude")];
  const second = f.open(scan);
  await second.start();
  assert.equal(second.snapshot().revision, revision);
  assert.equal(second.snapshot().lastCheckedAt, time + 300000);
  assert.equal(second.snapshot().pending, 2);
  assert.deepEqual(second.pending().get(row().digest).target, target);
  assert.equal(second.ack([row()], revision).pending, 2, "old review does not silence a newer activity");
  assert.equal(second.ack(rows).pending, 0);
  const manual = { ...row("codex", time, 2), target };
  second.ack([manual, row("pi")], revision);
  assert.deepEqual(second.view().bindings.get(manual.digest), target);
  assert.ok(!f.disk().includes(row("pi").digest));
  rows = [manual, ...rows];
  await f.tick();
  assert.equal(second.snapshot().pending, 0);
  assert.equal(f.calls.length, 4);
  set(second, ["claude"]);
  assert.equal(second.view().bindings.size, 0);
  assert.ok(!f.disk().includes(target.id));
  assert.ok(f.changed > 0);
});

test("revoke, restore and stop abort outstanding work even when a worker ignores cancellation", async t => {
  for (const action of ["revoke", "reset", "stop"]) {
    const f = fixture(t), wait = Promise.withResolvers();
    const watch = f.open(() => wait.promise);
    set(watch, ["codex"]);
    const pending = check(watch);
    if (action === "revoke") set(watch, []);
    else watch[action]();
    assert.ok(f.calls[0].signal.aborted);
    assert.equal(f.timers.size, 0);
    const before = f.disk();
    wait.resolve({ rows: [row()], incomplete: false });
    await assert.rejects(pending, { code: "busy" });
    assert.equal(f.disk(), before);
    assert.equal(watch.snapshot().pending, 0);
    assert.equal(hasIntakeWatch(f.root), action === "stop");
  }
});

test("a second service may acknowledge or change the grant during I/O without losing either write", async t => {
  const f = fixture(t), request = Promise.withResolvers(), second = f.open();
  const first = f.open(() => request.promise);
  const { revision } = set(first, ["codex"]);
  second.ack([{ ...row(), target }], revision);
  const pending = check(first);
  request.resolve({ rows: [row()], incomplete: false });
  assert.equal((await pending).pending, 0);
  assert.deepEqual(first.view().bindings.get(row().digest), target);
  const late = Promise.withResolvers(), third = f.open(() => late.promise);
  const started = third.start();
  set(second, [], revision);
  late.resolve({ rows: [row("codex", time + 1)], incomplete: false });
  await started;
  assert.equal(hasIntakeWatch(f.root), false);
  assert.equal(third.pending().size, 0);
  assert.ok(!f.disk().includes(target.id));
});

test("a slower scan cannot clear changes another service discovered after that scan began", async t => {
  const f = fixture(t);
  let rows = [row()];
  const fast = f.open(async () => ({ rows, incomplete: false }));
  set(fast, ["codex"]);
  await check(fast);
  const wait = Promise.withResolvers(), slow = f.open(() => wait.promise);
  const pending = slow.start();
  rows = [row("codex", time + 1), row("codex", time, 1)];
  assert.equal((await check(fast)).pending, 2);
  wait.resolve({ rows: [], incomplete: false });
  await pending;
  assert.equal(fast.snapshot().pending, 2);
});

test("reopening a temporarily blocked board defers the read and resumes on the next timer", async t => {
  const f = fixture(t), prior = f.open();
  set(prior, ["codex"]);
  await check(prior);
  prior.stop();
  f.block(true);
  const next = f.open(async () => ({ rows: [row()], incomplete: false }));
  await next.start();
  assert.equal(f.calls.length, 1);
  f.block(false);
  await f.tick();
  assert.equal(next.snapshot().pending, 1);
});

test("blocked boards do no work, transient failures retain unread activity and unseen changes expire", async t => {
  const f = fixture(t);
  let result = { rows: [row()], incomplete: false };
  const watch = f.open(async () => { if (!result) throw new Error("private error"); return result; });
  set(watch, ["codex"]);
  await check(watch);
  f.block(true);
  await f.tick();
  assert.equal(f.calls.length, 1);
  assert.throws(() => set(watch, ["claude"]), { code: "busy" });
  f.block(false);
  for (result of [null, { rows: [row("dsh")], incomplete: false }, { rows: [], incomplete: true }]) {
    await f.tick();
    assert.equal(watch.snapshot().incomplete, true);
    assert.equal(watch.snapshot().pending, 1);
    assert.doesNotMatch(f.disk(), /private error/);
  }
  result = { rows: [row("codex", time, 1)], incomplete: false };
  await f.tick();
  assert.equal(watch.snapshot().incomplete, false);
  assert.deepEqual([...watch.pending().keys()], [row("codex", time, 1).digest]);
  f.advance(7 * 86400000);
  await f.tick();
  assert.equal(watch.pending().size, 0);
  assert.equal(JSON.parse(f.disk()).rows.length, 0);
});

test("a quiet week expires unseen activity, not an approved task match", async t => {
  const f = fixture(t), later = time + 9 * 86400000;
  let found = row();
  const watch = f.open(async () => ({ rows: [found], incomplete: false }));
  const { revision } = set(watch, ["codex"]);
  await check(watch);
  watch.ack([{ ...found, target }], revision);
  f.advance(later - time);
  await check(watch);
  assert.equal(watch.snapshot().pending, 0);
  assert.deepEqual(watch.view().bindings.get(found.digest), target);
  found = row("codex", later);
  await f.tick();
  assert.deepEqual(watch.pending().get(found.digest).target, target);
  set(watch, []);
  assert.equal(watch.view().bindings.size, 0);
});

test("a busy source cannot push out explicit append targets or the only activity in another tool", async t => {
  const f = fixture(t), quiet = row("pi", time - 3000);
  const busy = Array.from({ length: 2001 }, (_, i) => row("codex", time - i, i));
  const watcher = f.open(async () => ({ rows: [...busy, quiet], incomplete: false }));
  const { revision } = set(watcher, ["codex", "pi"]);
  watcher.ack([{ ...busy.at(-1), target }], revision);
  assert.ok((await check(watcher)).incomplete);
  const { pending, bindings } = watcher.view();
  assert.equal(pending.size, 1999);
  assert.ok(pending.has(quiet.digest) && pending.has(busy[0].digest));
  assert.deepEqual(bindings.get(busy.at(-1).digest), target);
  assert.equal(JSON.parse(f.disk()).rows.length, 2000);
});

test("only an unchanged, damaged local receipt can be explicitly cleared", async t => {
  const f = fixture(t), watch = f.open();
  set(watch, ["codex"]);
  await check(watch);
  const saved = JSON.parse(f.disk());
  fs.writeFileSync(f.file, "invalid");
  const { revision } = watch.snapshot();
  const recover = () => watch.commands["intake.watch"]({ tools: [], expectedRevision: revision, recover: true });
  for (const patch of [{ version: 3 }, { boardId: fingerprint("other") }, { standalone: false }]) {
    fs.writeFileSync(f.file, JSON.stringify({ ...saved, ...patch }));
    assert.ok(!watch.snapshot().recoverable);
    assert.throws(recover);
  }
  fs.writeFileSync(f.file, JSON.stringify({ ...saved, rows: "corrupt" }));
  assert.ok(watch.snapshot().recoverable);
  assert.throws(recover, { code: "busy" });
  fs.writeFileSync(f.file, "invalid");
  fs.linkSync(f.file, join(f.root, "alias"));
  assert.ok(!watch.snapshot().recoverable);
  assert.throws(recover);
  fs.unlinkSync(join(f.root, "alias"));
  assert.equal(recover().enabled, false);
  assert.equal(f.timers.size, 0);
});

test("corrupt, foreign, redirected and unbounded receipts never enable a reader", async t => {
  const f = fixture(t), first = f.open();
  set(first, ["codex"]);
  await check(first);
  first.stop();
  const saved = JSON.parse(f.disk()), runs = f.calls.length;
  for (const value of ["", "not-json", "null", ...[
    { boardId: fingerprint("other") }, { standalone: false }, { extra: true }, { revision: "initial" },
    { tools: ["minimax"] }, { rows: [{ ...row("dsh"), pending: true }] }, { rows: Array(2001).fill(row()) },
    { rows: [{ ...row(), target: { ...target, notes: "unexpected" }, pending: true }] },
  ].map(values => JSON.stringify({ ...saved, ...values }))]) {
    fs.writeFileSync(f.file, value);
    const watcher = f.open();
    await watcher.start();
    assert.equal(hasIntakeWatch(f.root), false);
    assert.equal(watcher.snapshot().unavailable, true);
    assert.throws(() => set(watcher, ["codex"]), { code: "storage-unavailable" });
    watcher.reset();
    assert.equal(f.timers.size, 0);
    assert.equal(watcher.snapshot().unavailable, true);
    assert.equal(f.disk(), value);
    watcher.stop();
  }
  fs.writeFileSync(f.file, JSON.stringify(saved));
  fs.linkSync(f.file, join(f.root, "alias"));
  const watcher = f.open();
  await watcher.start();
  assert.equal(hasIntakeWatch(f.root), false);
  assert.equal(watcher.snapshot().unavailable, true);
  assert.equal(f.calls.length, runs);
});
