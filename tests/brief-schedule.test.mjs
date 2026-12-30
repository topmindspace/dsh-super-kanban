import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createBriefSchedule, hasBriefSchedule } from "../server/brief-schedule.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { createKanbanService } from "../server/service.mjs";
import { request } from "./helpers/card-write-fixture.mjs";

const tickAt = (day, hour = 8, minute = 0) => new Date(2026, 2, day, hour, minute).getTime();
const iso = time => new Date(time).toISOString();
const card = (id, fields = {}) => ({ id, title: "Hidden " + id, status: "in_progress", priority: "P2",
  createdAt: iso(tickAt(4)), notes: "Private notes", history: [], ...fields });

function fixture(t, at = tickAt(9)) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kanban-brief-"));
  const store = createStore({ dataDir: root });
  let current = at;
  const settings = path.join(store.dir, "brief-schedule.json");
  const active = new Set();
  const open = () => {
    const scheduler = createBriefSchedule(createStore({ dataDir: root }), {
      now: () => current,
      repeat(fn, delay) { assert.equal(delay, 15000); active.add(fn); return fn; },
      cancel(fn) { active.delete(fn); },
    });
    scheduler.start();
    t.after(() => scheduler.stop());
    return scheduler;
  };
  const persist = (tasks, projects = []) => {
    const data = createEmptyState();
    data.tasks = tasks;
    data.projects = projects;
    store.saveState(data);
  };
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, settings, store, open, active, persist,
    setTime(next) { current = next; },
    fire() { for (const fn of [...active]) fn(); },
    onDisk() { return fs.readFileSync(settings, "utf8"); },
  };
}
const set = (s, patch = {}) => s.command({ op: "set", expectedRevision: s.read().revision,
  enabled: true, time: "09:00", includeTitles: false, ...patch });
const write = (s, op) => s.command({ op, expectedRevision: s.read().revision });

test("disabled clocks are idle; a running service snapshots without a page or a model", t => {
  const f = fixture(t);
  const scheduler = f.open();
  assert.equal(scheduler.read().enabled, false);
  assert.equal(fs.existsSync(f.settings), false);
  assert.equal(f.active.size, 0);
  const stamp = tickAt(9, 8, 10);
  f.persist([
    card("reply", { attention: "waiting_user", captureKey: "a".repeat(64), captureStamp: 1,
      captureLinks: [{ key: "b".repeat(64), stamp }], dueDate: "2026-03-09" }),
    card("blocked", { status: "blocked", dueDate: "2026-03-08", sessions: [{ id: "native-a", inboxStamp: stamp }] }),
    card("pending", { attention: "acceptance", deliverySeries: [{ key: JSON.stringify(["reported", "file.pdf"]),
      name: "file.pdf", versions: ["accepted", "revise"].map(decision => ({
        id: randomUUID(), at: iso(stamp), reviewedAt: iso(stamp), decision, note: "private file", reviewNote: "private file", observed: "",
      })) }] }),
    card("accepted", { status: "done", acceptedAt: iso(stamp), completionBasis: "user" }),
    card("manual", { status: "done", updatedAt: iso(stamp) }),
    card("archived", { archived: true, createdAt: iso(stamp) }),
    card("future", { createdAt: iso(tickAt(10)) }),
  ]);
  const original = fs.readFileSync(f.store.stateFile, "utf8");
  const schedule = set(scheduler);
  assert.ok(hasBriefSchedule(f.root));
  assert.equal(f.active.size, 1);
  assert.deepEqual(schedule.history, []);
  f.setTime(tickAt(9, 9));
  // Windows uses inherited ACLs, not the POSIX group/other bits returned by stat.
  // Check the exclusive owner-only creation request on every platform.
  const open = t.mock.method(fs, "openSync");
  f.fire();
  open.mock.restore();
  const writes = open.mock.calls.map(call => call.arguments)
    .filter(([name]) => String(name).startsWith(f.settings + ".") && String(name).endsWith(".tmp"));
  assert.deepEqual(writes.map(([, flags, mode]) => [flags, mode]), [["wx", 0o600]]);
  const result = scheduler.read();
  assert.equal(result.unread, 1);
  assert.deepEqual(result.history, [{ day: "2026-03-09", at: tickAt(9, 9), late: false, titles: false,
    active: 4, accepted: 1, passed: 1, revise: 1, blocked: 1, due: 1, overdue: 1, review: 1, items: [] }]);
  assert.doesNotMatch(f.onDisk(), /Hidden|Private|private file|native-a|a{64}|b{64}/);
  if (process.platform !== "win32") assert.equal(fs.statSync(f.settings).mode & 0o077, 0);
  assert.equal(fs.readFileSync(f.store.stateFile, "utf8"), original);
  f.fire();
  assert.equal(scheduler.read().revision, result.revision);
  assert.equal(write(scheduler, "seen").unread, 0);
  set(scheduler, { enabled: false });
  assert.equal(f.active.size, 0);
  assert.equal(hasBriefSchedule(f.root), false);
  scheduler.stop();
  scheduler.start();
  assert.throws(() => set(scheduler), { code: "storage-unavailable" });
});

test("a current brief retains manual issues after acceptance and verification after a move to Done", t => {
  const f = fixture(t);
  const done = { status: "done", completionBasis: "user", sessionContext: { verificationPending: true } };
  f.persist([
    card("review", done),
    card("accepted", { ...done, acceptedAt: iso(tickAt(7)), issues: [{ source: "manual", text: "Private issue" }] }),
    card("old", { status: "done", issues: [{ source: "ai", text: "Old issue" }] }),
  ]);
  const scheduler = f.open();
  set(scheduler);
  f.setTime(tickAt(9, 9));
  f.fire();
  const [row] = scheduler.read().history;
  assert.deepEqual([row.review, row.blocked], [1, 1]);
  assert.doesNotMatch(f.onDisk(), /Private|Old issue/);
});

test("the scheduled review queue keeps unresolved versions on accepted tasks and excludes retired references", t => {
  const f = fixture(t);
  const versions = [{ id: randomUUID(), at: iso(tickAt(7)), reviewedAt: iso(tickAt(7)), decision: "revise",
    note: "First", reviewNote: "Changes", observed: "" }];
  const task = card("report", { status: "done", completionBasis: "user", acceptedAt: iso(tickAt(7)),
    reportedFiles: ["report.pdf"], deliverySeries: [{ key: JSON.stringify(["reported", "report.pdf"]), name: "report.pdf", versions }] });
  f.persist([task, { ...task, id: "retired", title: "Retired", reportedFiles: [] }]);
  const scheduler = f.open();
  set(scheduler, { includeTitles: true });
  f.setTime(tickAt(9, 9));
  f.fire();
  const row = scheduler.read().history[0];
  assert.equal(row.review, 1);
  assert.deepEqual(row.items, [{ title: task.title, reason: "revise" }]);
  versions.push({ ...versions[0], id: randomUUID(), decision: "accepted", note: "Second", reviewNote: "" });
  f.persist([task]);
  f.setTime(tickAt(10, 9));
  f.fire();
  assert.equal(scheduler.read().history[0].review, 0);
});

test("restart catches up retained calendar days; past activity never claims today's blocked or overdue state", t => {
  const f = fixture(t, tickAt(7, 10));
  f.persist([card("old", { status: "blocked", createdAt: iso(tickAt(8)), dueDate: "2026-03-06" })]);
  const first = f.open();
  const original = set(first);
  assert.equal(original.history[0].late, true);
  first.stop();
  f.setTime(tickAt(10, 8));
  const next = f.open();
  assert.deepEqual(next.read().history.map(row => [row.day, row.active, row.blocked, row.overdue]), [
    ["2026-03-09", 0, null, null], ["2026-03-08", 1, null, null], ["2026-03-07", 0, 1, 1]]);
  assert.ok(next.read().history[0].late);
  f.setTime(tickAt(10, 9));
  f.fire();
  assert.equal(next.read().latest, "2026-03-10");
  const cleared = write(next, "clear");
  f.fire();
  assert.deepEqual(next.read().history, []);
  assert.equal(next.read().revision, cleared.revision);
  next.stop();
  const restarted = f.open();
  assert.deepEqual(restarted.read().history, []);
  f.setTime(tickAt(8, 16));
  f.fire();
  assert.deepEqual(restarted.read().history, []);
  f.setTime(tickAt(30, 10));
  f.fire();
  const days = restarted.read().history.map(item => item.day);
  assert.equal(new Set(days).size, 14);
  assert.deepEqual([days[0], days.at(-1)], ["2026-03-30", "2026-03-17"]);
});

test("only explicit consent saves up to five sanitized titles; changing it leaves existing history alone", t => {
  const f = fixture(t, tickAt(9, 11));
  f.persist(Array.from({ length: 8 }, (_, i) => card(String(i), { title: "Title\n" + i, status: "blocked" })));
  const s = f.open();
  const row = set(s, { includeTitles: true }).history[0];
  assert.equal(row.items.length, 5);
  assert.ok(row.items.every(item => !item.title.includes("\n") && item.reason === "blocked"));
  assert.doesNotMatch(JSON.stringify(s.read(true)), /Title |history/);
  assert.doesNotMatch(f.onDisk(), /Private notes/);
  set(s, { time: "10:00" });
  assert.deepEqual(s.read().history, [row]);
  f.setTime(tickAt(10, 10));
  f.fire();
  assert.deepEqual(s.read().history[0].items, []);
  assert.deepEqual(s.read().history[1], row);
  write(s, "clear");
  assert.doesNotMatch(f.onDisk(), /Title /);
});

test("project digests preserve legacy history and require separate consent for names", t => {
  const f = fixture(t, tickAt(9, 11));
  const s = f.open();
  const original = set(s, { includeTitles: true }).history[0];
  assert.equal(JSON.parse(f.onDisk()).version, 1);
  const projects = ["Private Alpha", "Private Beta"].map(name => ({ id: "p_" + randomUUID(), name }));
  const stamp = iso(tickAt(10));
  f.persist([
    card("a", { projectId: projects[0].id, createdAt: stamp, lastActivityAt: tickAt(10, 9), dueDate: "2026-03-10" }),
    card("b", { projectId: projects[1].id, status: "blocked" }),
    card("c", { createdAt: stamp, completionBasis: "user", acceptedAt: stamp, status: "done" }),
    card("archived", { projectId: projects[1].id, createdAt: stamp, archived: true }),
  ], projects);
  f.setTime(tickAt(10, 10));
  f.fire();
  const data = s.read();
  assert.equal(JSON.parse(f.onDisk()).version, 2);
  assert.deepEqual(data.history[1], original);
  assert.equal(data.includeProjectNames, false);
  assert.deepEqual(data.history[0].projects.map(g => [g.name, g.active, g.accepted, g.attention, g.reason]), [
    ["", 0, 0, 1, "blocked"], ["", 1, 0, 1, "due"], ["", 1, 1, 0, ""],
  ]);
  assert.equal(data.history[0].projects[2].unassigned, true);
  assert.doesNotMatch(f.onDisk(), /Private|p_[\da-f-]{36}/);
  assert.throws(() => set(s, { includeProjectNames: true }), { code: "invalid-input" });
  assert.throws(() => set(s, { includeTitles: true, includeProjectNames: 1 }), { code: "invalid-input" });
  set(s, { includeTitles: true, includeProjectNames: true });
  f.setTime(tickAt(11, 10));
  f.fire();
  assert.deepEqual(s.read().history[0].projects.map(g => g.name), ["Private Alpha", "Private Beta"]);
  assert.doesNotMatch(JSON.stringify(s.read(true)), /Private|Hidden/);
  set(s);
  f.setTime(tickAt(12, 10));
  f.fire();
  assert.doesNotMatch(JSON.stringify(s.read().history[0]), /Private|Hidden|p_[\da-f-]{36}/);
  write(s, "clear");
  assert.doesNotMatch(f.onDisk(), /Private|Hidden/);
});

test("project catchup does not invent past risk, and anonymous groups retain totals beyond the display cap", t => {
  const f = fixture(t, tickAt(6, 8));
  const projects = Array.from({ length: 13 }, () => ({ id: "p_" + randomUUID(), name: "Private duplicate" }));
  f.persist(projects.map(({ id }, i) => card("task" + i, {
    projectId: id, createdAt: iso(tickAt(6)), status: "blocked", dueDate: "2026-03-06",
  })), projects);
  const s = f.open();
  set(s);
  f.setTime(tickAt(7, 10));
  f.fire();
  const [current, past] = s.read().history;
  assert.equal(current.active, 0);
  assert.equal(current.overdue, 13);
  assert.equal(current.projects.length, 10);
  assert.equal(current.moreProjects, 3);
  assert.ok(current.projects.every(g => g.attention === 1 && g.reason === "overdue"));
  assert.equal(past.active, 13);
  assert.equal(past.moreProjects, 3);
  assert.ok(past.projects.every(g => g.active === 1 && g.attention === null && g.reason === ""));
  assert.doesNotMatch(f.onDisk(), /Hidden|Private|p_[\da-f-]{36}|task\d/);
  const wrong = JSON.parse(f.onDisk());
  wrong.history[0].projects[0].name = "Private";
  fs.writeFileSync(f.settings, JSON.stringify(wrong));
  assert.throws(() => s.read(), { code: "storage-unavailable" });
});

test("stale edits cannot clear a newer digest, and reactivation skips disabled days", t => {
  const f = fixture(t);
  const first = f.open(), second = f.open();
  const earlier = set(first);
  assert.equal(second.read().enabled, true);
  assert.equal(f.active.size, 2);
  f.setTime(tickAt(9, 9));
  f.fire();
  assert.deepEqual(first.read().history, second.read().history);
  assert.equal(first.read().history.length, 1);
  assert.throws(() => second.command({ op: "clear", expectedRevision: earlier.revision }), { code: "revision-conflict" });
  set(first, { enabled: false });
  f.fire();
  assert.equal(f.active.size, 0);
  f.setTime(tickAt(12, 9));
  const resumed = set(second);
  assert.deepEqual(resumed.history.map(item => item.day), ["2026-03-12", "2026-03-09"]);
  for (const patch of [{ enabled: "yes" }, { time: "25:00" }, { time: "9:00" }, { includeTitles: 1 }]) {
    assert.throws(() => set(first, patch), { code: "invalid-input" });
  }
});

test("independent processes take the same lease and publish only one due daily revision", async t => {
  const f = fixture(t);
  const s = f.open();
  const before = set(s);
  s.stop();
  f.persist([card("new", { createdAt: iso(tickAt(9)) })]);
  // Count publications while holding the actual board lease. An observer
  // outside it can see the previous snapshot until the winner renames.
  const code = `
    import { readFileSync } from "node:fs";
    import { createStore } from "./server/store.mjs";
    import { createBriefSchedule } from "./server/brief-schedule.mjs";
    const store = createStore({ dataDir: process.argv[1] });
    const revision = () => JSON.parse(readFileSync(process.argv[3], "utf8")).revision;
    const publications = [];
    const clock = createBriefSchedule({
      ...store,
      withBoardLease: work => store.withBoardLease(() => {
        const old = revision();
        const result = work();
        const next = revision();
        if (next !== old) publications.push(next);
        return result;
      }),
    }, { now: () => Number(process.argv[2]) });
    clock.start();
    const { revision: seen, history, delayed } = clock.read();
    clock.stop();
    console.log(JSON.stringify({ seen, count: history.length, delayed, publications }));
  `;
  const runs = await Promise.all([1, 2].map(async () => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code, f.root, String(tickAt(9, 11)), f.settings],
      { stdio: ["ignore", "pipe", "ignore"], cwd: new URL("../", import.meta.url) });
    let result = "";
    child.stdout.on("data", s => { result += s; });
    assert.equal((await once(child, "close"))[0], 0);
    return JSON.parse(result);
  }));
  const saved = JSON.parse(f.onDisk());
  assert.notEqual(saved.revision, before.revision);
  assert.deepEqual(runs.flatMap(run => run.publications), [saved.revision]);
  assert.equal(saved.history.length, 1);
  assert.equal(saved.history[0].active, 1);
  assert.ok(runs.some(run => !run.delayed && run.count === 1));
  for (const run of runs) {
    if (run.count === 0) {
      // The bounded lock wait may expire before the other process publishes.
      assert.equal(run.delayed, true);
      assert.equal(run.seen, before.revision);
    } else {
      assert.equal(run.count, 1);
      assert.equal(run.seen, saved.revision);
    }
  }
  f.setTime(tickAt(9, 11));
  const next = f.open();
  f.fire();
  assert.equal(next.read().delayed, false);
  assert.deepEqual(JSON.parse(f.onDisk()), saved);
});

test("sidecar failures never follow a foreign symlink or replace an unreadable schedule", t => {
  const f = fixture(t);
  const s = f.open();
  set(s);
  const original = f.onDisk();
  fs.writeFileSync(f.settings, "{broken");
  f.setTime(tickAt(9, 11));
  f.fire();
  assert.equal(f.onDisk(), "{broken");
  assert.throws(() => s.read());
  fs.unlinkSync(f.settings);
  const external = path.join(f.root, "outside");
  fs.writeFileSync(external, original);
  fs.symlinkSync(external, f.settings);
  assert.throws(() => s.read(), { code: "storage-unavailable" });
  f.fire();
  assert.equal(fs.readFileSync(external, "utf8"), original);
  fs.unlinkSync(f.settings);
  fs.writeFileSync(f.settings, original);
  f.fire();
  assert.equal(s.read().history.length, 1);
});

test("standalone owner API supports local scheduling without leaking its settings to export", async t => {
  const f = fixture(t);
  const runtime = { kind: "standalone", dataDir: f.root };
  const service = createKanbanService({ runtime });
  t.after(() => service.stop());
  const send = body => request(service, "/brief-schedule", body);
  const initial = (await send()).data.data;
  assert.equal(initial.enabled, false);
  const args = { op: "set", expectedRevision: initial.revision, enabled: true, time: "00:00" };
  const configured = await send(args);
  assert.equal(configured.status, 200);
  assert.equal(configured.data.data.history.length, 1);
  assert.equal((await send(args)).status, 409);
  assert.equal((await send({ ...args, time: "invalid" })).status, 400);
  const backup = await request(service, "/export");
  assert.equal(backup.status, 200);
  assert.doesNotMatch(JSON.stringify(backup.data), /includeTitles|brief-schedule|generated late/);
  assert.equal((await send({ op: "clear", expectedRevision: configured.data.data.revision })).status, 200);
  assert.deepEqual((await send()).data.data.history, []);
});

test("local calendar slots survive skipped and repeated wall-clock minutes", t => {
  const original = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  t.after(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });
  const spring = fixture(t, Date.parse("2026-03-08T01:58:00-08:00"));
  const first = spring.open();
  set(first, { time: "02:30" });
  assert.deepEqual(first.read().clock, { zone: "America/Los_Angeles", dueNow: false,
    nextAt: Date.parse("2026-03-08T03:00:00-07:00") });
  spring.setTime(Date.parse("2026-03-08T03:00:00-07:00"));
  assert.equal(first.read(true).clock.dueNow, true);
  spring.fire();
  assert.equal(first.read().latest, "2026-03-08");
  assert.equal(first.read().history[0].late, true);
  const fall = fixture(t, Date.parse("2026-11-01T01:00:00-07:00"));
  const second = fall.open();
  set(second, { time: "01:30" });
  assert.equal(second.read().clock.nextAt, Date.parse("2026-11-01T01:30:00-07:00"));
  fall.setTime(Date.parse("2026-11-01T01:30:00-07:00"));
  fall.fire();
  const once = second.read();
  assert.equal(once.history.length, 1);
  assert.equal(once.clock.nextAt, Date.parse("2026-11-02T01:30:00-08:00"));
  fall.setTime(Date.parse("2026-11-01T01:30:00-08:00"));
  fall.fire();
  assert.deepEqual(second.read(), once);
});

test("the displayed next run remains valid after the service clock rolls back several months", t => {
  const f = fixture(t, tickAt(9, 11));
  const scheduler = f.open();
  set(scheduler);
  assert.equal(scheduler.read().latest, "2026-03-09");
  f.setTime(new Date(2025, 11, 5, 8).getTime());
  assert.equal(scheduler.read(true).clock.nextAt, tickAt(10, 9));
  f.fire();
  assert.equal(scheduler.read().history.length, 1);
});

test("a busy writer delays the run without changing the cursor, then retries once on the next tick", t => {
  const f = fixture(t);
  const scheduler = f.open();
  const before = set(scheduler);
  f.setTime(tickAt(9, 9));
  f.store.withBoardLease(() => f.fire());
  const delayed = scheduler.read();
  assert.equal(delayed.revision, before.revision);
  assert.equal(delayed.delayed, true);
  assert.deepEqual(delayed.history, []);
  f.fire();
  const generated = scheduler.read();
  assert.equal(generated.delayed, false);
  assert.equal(generated.history.length, 1);
  f.fire();
  assert.deepEqual(scheduler.read(), generated);
});

test("a personal follow-up survives sleep and restarts without a false deadline or an extra alert", t => {
  const f = fixture(t);
  const first = f.open();
  const reminder = { followUpDate: "2026-03-10", dueDate: "2026-03-12" };
  f.persist([card("wait", reminder), card("done", { ...reminder, status: "done" }),
    card("archive", { ...reminder, archived: true })]);
  set(first);
  f.setTime(tickAt(9, 9));
  f.fire();
  assert.equal(first.read().history[0].followUps, undefined);
  first.stop();
  f.setTime(tickAt(11, 10));
  const second = f.open();
  f.fire();
  const [today, missed] = second.read().history;
  assert.equal(today.followUps, 1);
  assert.equal(today.due, 0);
  assert.equal(today.overdue, 0);
  assert.equal(today.active, 0);
  assert.equal(missed.followUps, undefined);
  assert.doesNotMatch(f.onDisk(), /Hidden|Private/);
  const revision = second.read().revision;
  second.stop();
  const third = f.open();
  f.fire();
  assert.equal(third.read().revision, revision);
  set(third, { includeTitles: true });
  f.setTime(tickAt(12, 10));
  f.fire();
  const row = third.read().history[0];
  assert.equal(row.followUps, 1);
  assert.equal(row.due, 1);
  assert.deepEqual(row.items, [{ title: "Hidden wait", reason: "due" }]);
});
