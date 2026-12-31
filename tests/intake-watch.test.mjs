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
  function open(scan = async () => ({ rows: [], incomplete: false })) {
    const watch = createIntakeWatch({ dataDir: store.dir, withCurrentBoard: store.withCurrentBoard,
      standalone, boardId: () => boardId, blocked: () => blocked, now: () => at,
      repeat(fn, ms) { assert.equal(ms, 300000); timers.add(fn); return fn; },
      cancel(fn) { timers.delete(fn); }, onChange() { changed++; },
      scan(tools, signal) { calls.push({ tools, signal }); return scan(tools, signal); },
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
