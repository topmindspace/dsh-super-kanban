import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createKanbanService } from "../server/service.mjs";
import { createSessionSource } from "../server/sessions.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture, request } from "./helpers/card-write-fixture.mjs";

const id = "fixture-release";
function replace(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + ".new", typeof data === "string" || Buffer.isBuffer(data) ? data : JSON.stringify(data));
  fs.renameSync(file + ".new", file);
}

for (const pause of ["prepare", "retry", "response"]) {
  for (const patch of [{ aiEnabled: false }, { excludeWorkspaces: ["a", "b"] }]) {
    test("a second host revoking " + Object.keys(patch)[0] + " during " + pause + " stops the old scan",
      { timeout: 12_000 }, async t => {
        const f = fixture(t, pause);
        await f.start();
        const second = createKanbanService({ ctx: { logger: { info() {}, warn() {} } } });
        try {
          const write = await request(second, "/command", { op: "settings.update", payload: { patch } });
          assert.equal(write.status, 200);
        } finally { second.stop(); }
        const disk = () => JSON.parse(fs.readFileSync(path.join(f.home, "storages", "super-kanban", "state.json")));
        const [key] = Object.keys(patch);
        assert.deepEqual(disk().settings[key], patch[key]);
        const board = await f.finish();
        assert.deepEqual({ streams: f.calls()[1], cards: board.tasks.length, disk: disk().tasks.length,
          conflict: board.storage.conflict }, { streams: pause === "prepare" ? 0 : 1, cards: 0, disk: 0, conflict: "state" });
      });
  }
}

function corruptText(file, text) {
  const raw = fs.readFileSync(file);
  const start = raw.indexOf(text);
  assert.ok(start >= 0);
  raw[start] = 0xff;
  replace(file, raw);
}

function fixture(t, pause, excludeWorkspaces = ["b"]) {
  const pending = Promise.withResolvers(), release = Promise.withResolvers();
  let streams = 0, preparations = 0;
  async function* stream() {
    streams++;
    if (pause === "response") { pending.resolve(); await release.promise; }
    if (pause === "retry" && streams === 1) {
      yield { type: "finish", reason: { kind: "max-tokens" }, usage: { totalTokens: 19 } };
      return;
    }
    yield { type: "text-delta", index: 0, text: JSON.stringify({
      tasks: [{ title: "Release checklist", status: "in_progress", progress: 40 }],
    }) };
    yield { type: "usage", usage: { totalTokens: 19 } };
    yield { type: "finish", reason: { kind: "stop" } };
  }
  const llm = { listProviders: () => [{ id: "fixture" }], stream, async prepareCall(config) {
    preparations++;
    if (pause === "prepare" || (pause === "retry" && preparations === 2)) { pending.resolve(); await release.promise; }
    return { config, stream };
  } };
  const f = cardFixture({ createEmptyState, createStore, createKanbanService: ({ ctx }) =>
    createKanbanService({ ctx: { ...ctx, get(key) {
      if (key === "llm") return llm;
      if (key === "agentDefaultModel") return { currentSelection: () => ({ provider: "fixture", model: "offline" }) };
    } } }) }, 0, state => Object.assign(state.settings, { aiEnabled: true, excludeWorkspaces }));
  const source = createSessionSource({ dshHome: f.home });
  t.after(() => {
    release.resolve();
    source.close();
    f.dispose();
  });
  const file = path.join(f.home, "storages", "workspace.json");
  const a = { path: path.join(f.home, "alpha"), sessionIds: [id] };
  const b = { path: path.join(f.home, "beta"), sessionIds: [] };
  const save = (workspaceIds = ["a", "b"]) => replace(file, { global: { workspaceIds }, tables: { workspaces: { a, b } } });
  const move = () => { a.sessionIds = []; b.sessionIds = [id]; save(); };
  save();
  const ts = Date.now() - 60_000;
  const ev = (type, seq, data) => ({ type, seq, time: ts + seq, data });
  const log = sid => path.join(f.home, "sessions", "synthetic", sid, "session.v4.jsonl");
  const projection = sid => path.join(f.home, "storages", "session_projcache", "sessions", sid + ".json");
  function project(sid, cwd, children = [], inPlace = false) {
    const data = { record: { identity: { cwd }, rows: {
      subagentCatalog: { val: { head: { values: children.map(childId => ({ childId })) } } },
    } } };
    if (inPlace) fs.writeFileSync(projection(sid), JSON.stringify(data));
    else replace(projection(sid), data);
  }
  const rows = [ev("session", 1, { id, cwd: a.path, createdAt: ts }), ev("session/title", 2, { title: id }),
    ev("user/message", 3, { content: "Prepare and check the delivery plan for release" }),
    ev("turn/start", 4, { turn: 1 }),
    ev("assistant/message", 5, { message: { content: [{ type: "text", text: "Checked the release plan." }] } }),
    ev("todo/write", 6, { todos: [{ content: "Release", status: "pending" }] }),
    ev("deliverables/presented", 7, { files: [{ path: "README.md", description: "Delivery plan" }] }),
    ev("turn/end", 8, { turn: 1, reason: { kind: "completed" } })];
  function transcript(sid, cwd) {
    const events = structuredClone(rows);
    Object.assign(events[0].data, { id: sid, cwd });
    replace(log(sid), events.map(row => JSON.stringify(row)).join("\n") + "\n");
  }
  transcript(id, a.path);
  const discover = () => createSessionSource({ dshHome: f.home }).discover();
  const start = async (workspaceId = null) => {
    const { scanScope } = (await f.board()).data;
    assert.equal((await f.command("scan.start", { mode: "full", workspaceId, expectedScope: scanScope,
      expectedRoute: { provider: "fixture", model: "offline" } })).status, 200);
    if (pause) await pending.promise;
  };
  const finish = async () => {
    release.resolve();
    for (;;) {
      const { data } = await f.board();
      if (data.scan.state !== "running") return data;
      await new Promise(setImmediate);
    }
  };
  return { home: f.home, source, file, a, b, save, move, project, projection, log, transcript, discover, start, finish,
    command: f.command, english: async () => (await f.get("/state?locale=en")).data.scan.message,
    calls: () => [preparations, streams] };
}

test("explicit analysis cannot lose an excluded owner when the workspace registry disappears", { timeout: 12_000 }, async t => {
  const f = fixture(t);
  await f.start();
  const [task] = (await f.finish()).tasks;
  assert.equal(task.workspaceId, "a");
  assert.equal((await f.command("settings.update", { patch: { excludeWorkspaces: ["a", "b"] } })).status, 200);
  const analyze = () => f.command("task.analyze", { id: task.id, expectedUpdatedAt: task.updatedAt });
  const calls = f.calls();
  assert.equal((await analyze()).status, 409);
  fs.unlinkSync(f.file);
  assert.deepEqual({ status: (await analyze()).status, calls: f.calls() }, { status: 409, calls });
  const unchanged = await f.finish();
  assert.equal(unchanged.tasks[0].updatedAt, task.updatedAt);
  assert.equal(unchanged.usage.budgetUsed, 1);
  f.save();
  assert.equal((await f.command("settings.update", { patch: { excludeWorkspaces: ["b"] } })).status, 200);
  assert.equal((await analyze()).status, 200);
  assert.deepEqual(f.calls(), [2, 2]);
});

test("explicit analysis cannot follow an in-place move to an excluded log directory", { timeout: 12_000 }, async t => {
  const f = fixture(t);
  f.a.sessionIds = [];
  f.save();
  await f.start();
  const [task] = (await f.finish()).tasks;
  assert.equal(task.workspaceId, "a");
  const calls = f.calls();
  f.transcript(id, f.b.path);
  const analyze = () => f.command("task.analyze", { id: task.id, expectedUpdatedAt: task.updatedAt });
  assert.deepEqual({ status: (await analyze()).status, calls: f.calls() }, { status: 409, calls });
  fs.renameSync(f.file, f.file + ".moved");
  assert.deepEqual({ status: (await analyze()).status, calls: f.calls() }, { status: 409, calls });
  const board = await f.finish();
  assert.equal(board.tasks[0].updatedAt, task.updatedAt);
  assert.equal(board.usage.budgetUsed, 1);
});

test("a fresh profile with only a transcript directory still supports single-card analysis", { timeout: 12_000 }, async t => {
  const f = fixture(t, null, []);
  fs.unlinkSync(f.file);
  await f.start();
  const [task] = (await f.finish()).tasks;
  assert.match(task.workspaceId, /^ws_/);
  const reply = await f.command("task.analyze", { id: task.id, expectedUpdatedAt: task.updatedAt });
  assert.equal(reply.status, 200);
  assert.deepEqual(f.calls(), [2, 2]);
});

for (const projection of [false, true]) {
  test("the transcript points to an excluded directory despite " + (projection ? "a stale projection" : "no projection"),
    { timeout: 12_000 }, async t => {
      const f = fixture(t);
      f.a.sessionIds = [];
      f.save();
      f.transcript(id, f.b.path);
      if (projection) f.project(id, f.a.path);
      await f.start();
      const board = await f.finish();
      assert.deepEqual({ calls: f.calls(), cards: board.tasks.map(task => task.workspaceId) },
        { calls: [0, 0], cards: [] });
    });
}

test("only verified transcript directories participate in later scoped scans", { timeout: 12_000 }, async t => {
  const f = fixture(t, null, []);
  f.a.sessionIds = [];
  f.save();
  await f.start("b");
  assert.equal((await f.finish()).scan.total, 0, "a scoped request cannot decode every unknown source");
  await f.start();
  const board = await f.finish();
  assert.deepEqual({ calls: f.calls(), cards: board.tasks.map(task => task.workspaceId) },
    { calls: [1, 1], cards: ["a"] });
  for (const scope of ["a", "b"]) {
    await f.start(scope);
    assert.equal((await f.finish()).scan.total, scope === "a" ? 1 : 0);
  }
});

test("a transcript with no directory or registered workspace remains globally scannable", { timeout: 12_000 }, async t => {
  const f = fixture(t, null, []);
  fs.unlinkSync(f.file);
  f.transcript(id, undefined);
  await f.start();
  const board = await f.finish();
  assert.deepEqual(f.calls(), [1, 1]);
  assert.deepEqual(board.tasks.map(task => task.workspaceId), [null]);
});

test("a shared transcript-only directory cannot choose an owner", { timeout: 12_000 }, async t => {
  const f = fixture(t);
  f.a.sessionIds = [];
  f.b.path = f.a.path;
  f.save();
  await f.start();
  const board = await f.finish();
  assert.deepEqual({ calls: f.calls(), cards: board.tasks.length }, { calls: [0, 0], cards: 0 });
});

test("a stale directory hint never becomes a signed transcript claim through the metadata cache", t => {
  const f = fixture(t);
  f.a.sessionIds = [];
  f.save();
  f.transcript(id, undefined);
  f.project(id, f.a.path);
  const original = f.source.discover(), input = original.sessions[0];
  const cached = f.source.metaFromParsed(f.source.loadParsed(input));
  assert.equal(cached.cwd, f.a.path);
  assert.equal(cached.cwdFromLog, false);
  f.project(id, f.b.path);
  const next = f.source.discover(), row = next.sessions[0];
  const current = f.source.createScanOwnership(next);
  assert.equal(current.resolve(row, cached), true);
  assert.equal(current(row), true);
  assert.deepEqual([cached.cwd, cached.workspaceId], [f.b.path, "b"]);
});

test("transcript claims are bound to the original header, roots, and session version", t => {
  const f = fixture(t);
  f.a.sessionIds = [];
  f.save();
  const discovery = f.source.discover(), row = discovery.sessions[0];
  const parsed = f.source.metaFromParsed(f.source.loadParsed(row));
  assert.equal(parsed.cwdFromLog, true);
  const current = f.source.createScanOwnership(discovery);
  for (const patch of [{ sigKey: "stale" }, { file: f.log("other") }, { nativeIdentityRev: 3 }]) {
    assert.equal(current.resolve(row, { ...parsed, ...patch }), false);
  }
  [f.a.path, f.b.path] = [f.b.path, f.a.path];
  f.save();
  assert.equal(current.resolve(row, parsed), true);
  assert.equal(row.workspaceId, "a", "a later ownership change cannot expand the original scope");
  assert.equal(current(row), false);
  [f.a.path, f.b.path] = [f.b.path, f.a.path];
  f.save();
  assert.equal(current(row), true);
  row.cwd = f.b.path;
  assert.equal(current(row), false);
});

test("removing a projection cannot change the excluded synthetic directory ID", { timeout: 12_000 }, async t => {
  const f = fixture(t);
  f.a.sessionIds = [];
  f.save();
  const cwd = path.join(f.home, "synthetic-root");
  f.transcript(id, cwd);
  f.project(id, cwd);
  const expected = f.discover().sessions[0].workspaceId;
  assert.match(expected, /^ws_/);
  fs.unlinkSync(f.projection(id));
  const discovery = f.source.discover(), row = discovery.sessions[0];
  const parsed = f.source.metaFromParsed(f.source.loadParsed(row));
  const current = f.source.createScanOwnership(discovery);
  assert.equal(current.resolve(row, parsed), true);
  assert.equal(row.workspaceId, expected);
  assert.equal(current(row), true);
  assert.equal(discovery.workspaces.find(item => item.id === expected)?.path, cwd);
});

test("an unregistered child cannot contribute transcript evidence across the parent's directory", { timeout: 12_000 }, async t => {
  const f = fixture(t, null, []);
  const child = "fixture-independent-child";
  f.transcript(child, f.b.path);
  f.project(id, f.a.path, [child]);
  await f.start();
  const board = await f.finish();
  assert.deepEqual(board.tasks.map(task => task.workspaceId), ["a"]);
  assert.deepEqual(board.tasks[0].evidence.filter(row => row.sessionId === child), []);
});

test("a secondary directory registered through a v3 environment cannot leak transcript data", { timeout: 12_000 }, async t => {
  const f = fixture(t);
  f.a.sessionIds = [];
  const alternate = path.join(f.home, "another");
  replace(f.file, { global: { workspaceIds: ["a", "b"] }, tables: {
    workspaces: { a: f.a, b: { ...f.b, defaultEnvironmentId: "host" } },
    environments: { host: { resources: [{ kind: "dir", path: f.b.path }, { kind: "dir", path: alternate }] } },
  } });
  f.transcript(id, alternate);
  await f.start();
  const board = await f.finish();
  assert.deepEqual({ calls: f.calls(), cards: board.tasks.length }, { calls: [0, 0], cards: 0 });
});

for (const pause of ["prepare", "retry", "response"]) {
  for (const change of ["registration", "log"]) {
    test("transcript-only ownership detects a changed " + change + " during " + pause, { timeout: 12_000 }, async t => {
      const f = fixture(t, pause);
      f.a.sessionIds = [];
      f.save();
      await f.start();
      if (change === "registration") {
        [f.a.path, f.b.path] = [f.b.path, f.a.path];
        f.save();
      } else f.transcript(id, f.b.path);
      const board = await f.finish();
      assert.deepEqual({ calls: f.calls(), cards: board.tasks.length, kind: board.scan.resultKind },
        { calls: [pause === "retry" ? 2 : 1, pause === "prepare" ? 0 : 1], cards: 0, kind: "partial" });
    });
  }
}

test("display order cannot hide an excluded explicit owner from discovery or scanning", { timeout: 12_000 }, async t => {
  const f = fixture(t);
  f.move();
  f.save(["a"]);
  f.project(id, path.join(f.home, "unregistered"));
  await f.start();
  const board = await f.finish();
  assert.deepEqual({ owner: f.discover().sessions[0]?.workspaceId, calls: f.calls(), cards: board.tasks.length },
    { owner: "b", calls: [0, 0], cards: 0 });
});

test("invalid UTF-8 in an excluded claim cannot redirect a scan to the visible directory", { timeout: 12_000 }, async t => {
  const f = fixture(t);
  f.move();
  f.project(id, f.a.path);
  corruptText(f.file, id);
  await f.start();
  const board = await f.finish();
  assert.deepEqual(f.calls(), [0, 0]);
  assert.deepEqual(board.tasks, []);
  assert.equal(board.scan.discoveryIncomplete, true);
});

test("invalid UTF-8 in a projected workspace cannot create a synthetic scope", { timeout: 12_000 }, async t => {
  const f = fixture(t);
  f.a.sessionIds = [];
  f.save();
  f.project(id, f.b.path);
  corruptText(f.projection(id), "beta");
  await f.start();
  const board = await f.finish();
  assert.deepEqual(f.calls(), [0, 0]);
  assert.deepEqual(board.tasks, []);
});

test("a shared directory requires an explicit owner, and a valid owner can still scan it", { timeout: 12_000 }, async t => {
  const f = fixture(t);
  f.b.path = f.a.path;
  f.a.sessionIds = [];
  f.project(id, f.a.path);
  f.save();
  await f.start();
  const blocked = await f.finish();
  assert.deepEqual(f.calls(), [0, 0]);
  assert.deepEqual(blocked.tasks, []);
  f.a.sessionIds = [id];
  f.save();
  await f.start();
  const valid = await f.finish();
  assert.deepEqual(f.calls(), [1, 1]);
  assert.deepEqual(valid.tasks.map(task => task.workspaceId), ["a"]);
  assert.equal(valid.scan.resultKind, "complete");
});

// A retains the explicit ID and its primary root throughout. Adding or
// removing just A's secondary root leaves beta shared in both snapshots.
function sharedRoots(f, includesA, order = ["a", "b", "c"]) {
  const resources = [{ kind: "dir", path: f.a.path }];
  if (includesA) resources.push({ kind: "dir", path: f.b.path });
  replace(f.file, { global: { workspaceIds: order }, tables: {
    workspaces: { a: { ...f.a, defaultEnvironmentId: "host" }, b: f.b, c: { path: f.b.path, sessionIds: [] } },
    environments: { host: { resources } },
  } });
}

test("an explicit ID outside a shared log directory never overrides its excluded owners", { timeout: 12_000 }, async t => {
  const f = fixture(t, null, ["b", "c"]);
  f.transcript(id, f.b.path);
  sharedRoots(f, false);
  await f.start();
  assert.deepEqual({ tasks: (await f.finish()).tasks, calls: f.calls() }, { tasks: [], calls: [0, 0] });
  sharedRoots(f, true);
  await f.start();
  const valid = await f.finish();
  assert.deepEqual([valid.tasks.map(task => task.workspaceId), f.calls()], [["a"], [1, 1]]);
  sharedRoots(f, false, ["a"]);
  await f.start();
  const blocked = await f.finish();
  assert.equal(blocked.scan.resultKind, "partial");
  assert.equal(blocked.tasks[0].updatedAt, valid.tasks[0].updatedAt);
  assert.deepEqual(f.calls(), [1, 1]);
});

for (const pause of ["prepare", "retry", "response"]) {
  test("a shared log directory loses its explicit secondary root during " + pause, { timeout: 12_000 }, async t => {
    const f = fixture(t, pause, ["b", "c"]);
    f.transcript(id, f.b.path);
    sharedRoots(f, true);
    await f.start();
    sharedRoots(f, false);
    const board = await f.finish();
    assert.deepEqual([f.calls(), board.tasks.length, board.scan.resultKind],
      [[pause === "retry" ? 2 : 1, pause === "prepare" ? 0 : 1], 0, "partial"]);
  });
}

test("reordering the same shared roots does not invalidate an explicit owner", { timeout: 12_000 }, async t => {
  const f = fixture(t, "prepare", ["b", "c"]);
  f.transcript(id, f.b.path);
  sharedRoots(f, true);
  await f.start();
  sharedRoots(f, true, ["c", "b", "a"]);
  assert.deepEqual((await f.finish()).tasks.map(task => task.workspaceId), ["a"]);
  assert.deepEqual(f.calls(), [1, 1]);
});

test("a child directory cannot send evidence across an explicit parent workspace boundary", { timeout: 12_000 }, async t => {
  const f = fixture(t, null, []);
  const child = "fixture-helper";
  replace(f.log(child), fs.readFileSync(f.log(id), "utf8").replaceAll(id, child));
  f.project(id, f.a.path, [child]);
  f.project(child, f.b.path);
  await f.start();
  const board = await f.finish();
  assert.deepEqual(board.tasks.map(task => task.workspaceId), ["a"]);
  assert.deepEqual(board.tasks[0].evidence.filter(row => row.sessionId === child), []);
});

for (const explicit of [true, false]) {
  const mode = explicit ? "explicit owner, atomic replacement" : "directory match, in-place update";
  for (const pause of ["prepare", "retry", "response", "unrelated"]) {
    test("a newly claimed child during " + pause + " (" + mode + ")", { timeout: 12_000 }, async t => {
      const control = pause === "unrelated";
      const f = fixture(t, control ? "prepare" : pause);
      const parent = "fixture-new-parent";
      replace(f.log(parent), fs.readFileSync(f.log(id), "utf8").replaceAll(id, parent));
      f.project(id, f.a.path);
      f.project(parent, f.b.path);
      if (!explicit) f.a.sessionIds = [];
      f.b.sessionIds = [parent];
      f.save();
      await f.start();
      f.project(parent, f.b.path, [control ? "another-child" : id], !explicit);
      const after = f.discover(), row = after.sessions.find(item => item.id === id);
      assert.deepEqual([row.origin, row.parentSession, after.ownership.get(id).ambiguous],
        control ? ["main", null, false] : ["subagent", parent, true]);
      const board = await f.finish();
      assert.deepEqual({ calls: f.calls(), cards: board.tasks.map(item => item.workspaceId) },
        { calls: [pause === "retry" ? 2 : 1, pause === "prepare" ? 0 : 1], cards: control ? ["a"] : [] });
      assert.equal(board.scan.resultKind, control ? "complete" : "partial");
    });
  }
}

for (const fresh of [false, true]) {
  test("an unrelated projection without a session leaves " + (fresh ? "a new profile" : "an inferred directory") +
      " unchanged", { timeout: 12_000 }, async t => {
    const f = fixture(t, "prepare", fresh ? [] : ["b"]);
    f.a.sessionIds = [];
    f.save();
    if (fresh) fs.unlinkSync(f.file);
    f.project(id, f.a.path);
    const before = f.discover();
    await f.start();
    f.project("unrelated", f.b.path);
    const after = f.discover();
    assert.deepEqual(after.sessions, before.sessions);
    assert.deepEqual(after.ownership, before.ownership);
    const board = await f.finish();
    assert.deepEqual(f.calls(), [1, 1]);
    assert.deepEqual(board.tasks.map(task => task.workspaceId), [before.sessions[0].workspaceId]);
    assert.equal(board.scan.resultKind, "complete");
  });
}

for (const existingClaim of [false, true]) {
  test("an orphan parent projection becomes authoritative once its log arrives (" + existingClaim + ")",
    { timeout: 12_000 }, async t => {
      const f = fixture(t, "prepare");
      const parent = "previously-orphaned";
      f.b.sessionIds = [parent];
      f.save();
      f.project(parent, f.b.path, existingClaim ? [id] : []);
      await f.start();
      if (!existingClaim) f.project(parent, f.b.path, [id], true);
      replace(f.log(parent), fs.readFileSync(f.log(id), "utf8").replaceAll(id, parent));
      assert.equal(f.discover().ownership.get(id).ambiguous, true);
      const board = await f.finish();
      assert.deepEqual([f.calls(), board.tasks.length, board.scan.resultKind], [[1, 0], 0, "partial"]);
    });
}

for (const withLog of [false, true]) {
  test("a projection arriving during preparation needs its own session to claim a child (" + withLog + ")",
    { timeout: 12_000 }, async t => {
      const f = fixture(t, "prepare");
      const parent = "fixture-arriving-parent";
      f.b.sessionIds = [parent];
      f.save();
      await f.start();
      if (withLog) replace(f.log(parent), fs.readFileSync(f.log(id), "utf8").replaceAll(id, parent));
      f.project(parent, f.b.path, [id]);
      const after = f.discover();
      assert.equal(after.ownership.get(id).ambiguous, withLog);
      const board = await f.finish();
      assert.deepEqual([f.calls(), board.tasks.length, board.scan.resultKind],
        withLog ? [[1, 0], 0, "partial"] : [[1, 1], 1, "complete"]);
    });
}

for (const pause of ["prepare", "retry", "response"]) {
  test("moving to an excluded workspace during " + pause + " invalidates the entire stale scan job", { timeout: 12_000 }, async t => {
    const f = fixture(t, pause);
    assert.equal(f.discover().sessions[0].workspaceId, "a");
    await f.start();
    f.move();
    assert.equal(f.discover().sessions[0].workspaceId, "b");
    const board = await f.finish();
    const sent = pause === "prepare" ? 0 : 1;
    assert.deepEqual({ calls: f.calls(), cards: board.tasks.map(row => row.workspaceId) },
      { calls: [pause === "retry" ? 2 : 1, sent], cards: [] });
    assert.equal(board.scan.tokens, sent * 19);
    assert.equal(board.scan.resultKind, "partial");
  });
}

test("scan notice after a paid response moves out of scope keeps usage without promising another call",
  { timeout: 12_000 }, async t => {
    const f = fixture(t, "response");
    await f.start("a");
    f.move();
    assert.equal(f.discover().sessions[0].workspaceId, "b");
    const { scan, tasks, usage } = await f.finish();
    assert.deepEqual([scan.resultKind, scan.processed, scan.applyFailures, tasks.length], ["partial", 1, 1, 0]);
    assert.deepEqual([scan.aiCalls, scan.tokens, usage.budgetUsed, scan.aiPending], [1, 19, 1, 1]);
    const en = await f.english();
    // The board's Retry scan button repeats the original scope, not the obsolete target.
    await f.start("a");
    const again = await f.finish();
    assert.deepEqual([again.scan.resultKind, again.scan.processed, again.scan.total, again.tasks.length,
      again.usage.budgetUsed, f.calls()], ["complete", 0, 0, 0, 1, [1, 1]]);
    assert.match(again.scan.message, /0\/0/);
    assert.deepEqual([scan.message, en], [
      "扫描未完成 · 1 个会话的结果未应用 · AI 1 次/19 tokens · 会话内容或扫描范围可能已变，请核对后重新扫描。",
      "Scan incomplete · Results not applied for 1 session · AI 1 call/19 tokens · Check the session content and scan scope for changes, then scan again.",
    ]);
    // A retry from the details dialog still addresses the failed row, never workspace B.
    assert.equal((await f.command("scan.retry", { startedAt: scan.startedAt, id, expectedScope: again.scanScope,
      expectedRoute: { provider: "fixture", model: "offline" } })).status, 200);
    const retry = await f.finish();
    assert.deepEqual([retry.scan.resultKind, retry.scan.sessionReadFailures, retry.tasks.length,
      retry.usage.budgetUsed, f.calls()], ["partial", 1, 0, 1, [1, 1]]);
    assert.match(retry.scan.message, /^Scan incomplete · Could not read 1 session/);
  });

test("mixed scan notice separates processed sessions, read errors and unapplied results",
  { timeout: 12_000 }, async t => {
    const f = fixture(t, "response");
    const good = "fixture-unchanged", bad = "fixture-invalid";
    f.a.sessionIds.push(good, bad);
    f.save();
    f.transcript(good, f.a.path);
    replace(f.log(bad), "invalid synthetic session");
    await f.start("a");
    f.a.sessionIds = [good, bad];
    f.b.sessionIds = [id];
    f.save();
    const { scan, tasks } = await f.finish();
    assert.deepEqual([scan.resultKind, scan.processed, scan.sessionReadFailures, scan.applyFailures],
      ["partial", 3, 1, 1]);
    assert.deepEqual(tasks.map(task => task.primarySessionId), [good]);
    const en = await f.english();
    assert.match(scan.message, /^扫描部分完成 · 已处理 1 个会话 · 1 个会话读取失败 · 1 个会话的结果未应用/);
    assert.match(en, /^Scan partially complete · 1 session processed · Could not read 1 session · Results not applied for 1 session/);
    assert.doesNotMatch(scan.message + en, /未失败|个失败|下次扫描继续|without errors|next scan|fixture-|session-changed/);
  });

test("an unchanged workspace allows model dispatch and writeback", { timeout: 12_000 }, async t => {
  const f = fixture(t, "prepare");
  await f.start();
  f.b.title = "Unrelated update";
  f.save(["b", "a"]);
  f.project("unrelated", f.b.path);
  const board = await f.finish();
  assert.deepEqual(f.calls(), [1, 1]);
  assert.deepEqual(board.tasks.map(row => row.workspaceId), ["a"]);
  assert.equal(board.scan.resultKind, "complete");
  await f.start("a");
  const { scan } = await f.finish();
  assert.deepEqual([scan.resultKind, scan.newTasks, scan.updatedTasks, f.calls()], ["complete", 0, 0, [1, 1]]);
  assert.match(scan.message, /^扫描完成：1\/1 个会话/);
  assert.doesNotMatch(scan.message, /失败|未应用|重新扫描/);
});

test("a scoped scan cannot follow a transfer to another included workspace", { timeout: 12_000 }, async t => {
  const f = fixture(t, "prepare", []);
  await f.start("a");
  f.move();
  const board = await f.finish();
  assert.deepEqual(f.calls(), [1, 0]);
  assert.deepEqual(board.tasks, []);
});

test("deleting an explicit claim cannot reuse the same workspace through a directory hint", { timeout: 12_000 }, async t => {
  const f = fixture(t, "prepare");
  f.project(id, f.a.path);
  await f.start();
  f.a.sessionIds = [];
  f.save();
  assert.equal(f.discover().sessions[0].workspaceId, "a");
  const board = await f.finish();
  assert.deepEqual(f.calls(), [1, 0]);
  assert.deepEqual(board.tasks, []);
});

test("a missing, invalid or conflicting registry cannot authorize an earlier discovery", t => {
  const f = fixture(t);
  const source = createSessionSource({ dshHome: f.home });
  const before = source.discover(), row = before.sessions[0];
  const current = source.createScanOwnership(before);
  assert.equal(current(row), true);
  fs.unlinkSync(f.file);
  assert.equal(current(row), false);
  for (const raw of ["{", { tables: {} }, { global: { workspaceIds: ["a", "b"] }, tables: { workspaces: { a: f.a } } },
    { tables: { workspaces: { a: f.a, b: { path: f.b.path, sessionIds: id } } } },
    { global: { pendingMutation: { operation: "delete" } }, tables: { workspaces: { a: f.a } } }]) {
    replace(f.file, raw);
    assert.equal(current(row), false);
  }
  f.b.sessionIds = [id];
  f.save(["a"]);
  assert.deepEqual(source.discover().sessions, []);
  assert.equal(current(row), false);
  f.b.sessionIds = [];
  replace(f.file, { tables: { workspaces: { a: f.a, b: f.b } } });
  assert.equal(current(row), true, "legacy tables can omit the display order");
});

test("a nested child cannot retain an old inherited owner after transfer or catalog replacement", t => {
  const f = fixture(t);
  const parent = "fixture-parent", child = "fixture-child";
  for (const sid of [parent, child]) {
    replace(f.log(sid), JSON.stringify({ type: "session", id: sid }) + "\n");
  }
  f.project(parent, f.a.path, [child]);
  f.project(child, null, [id]);
  f.a.sessionIds = [parent];
  f.save();
  const source = createSessionSource({ dshHome: f.home });
  const before = source.discover(), row = before.sessions.find(item => item.id === id);
  const current = source.createScanOwnership(before);
  assert.equal(row.workspaceId, "a");
  assert.equal(current(row), true);
  f.a.sessionIds = [];
  f.b.sessionIds = [parent];
  f.save(["a"]);
  assert.equal(source.discover().sessions.find(item => item.id === id).workspaceId, "b");
  assert.equal(current(row), false);
  f.b.sessionIds = [];
  f.save();
  assert.equal(current(row), false, "a matching parent directory cannot restore a deleted claim");
  f.a.sessionIds = [parent];
  f.save();
  f.project(child, f.b.path, [id]);
  assert.equal(current(row), false);
});

test("repeated checks reuse the workspace index without rediscovering or opening transcripts", t => {
  const f = fixture(t);
  const source = createSessionSource({ dshHome: f.home });
  const before = source.discover(), current = source.createScanOwnership(before);
  const parsed = source.metaFromParsed(source.loadParsed(before.sessions[0]));
  const read = fs.readFileSync, reads = [], walk = t.mock.method(fs, "readdirSync");
  t.mock.method(fs, "readFileSync", (name, ...opts) => { reads.push(name); return read(name, ...opts); });
  assert.equal(current.resolve(before.sessions[0], parsed), true);
  for (let i = 0; i < 200; i++) assert.equal(current(before.sessions[0]), true);
  f.move();
  for (let i = 0; i < 200; i++) assert.equal(current(before.sessions[0]), false);
  replace(f.file, "{");
  for (let i = 0; i < 200; i++) assert.equal(current(before.sessions[0]), false);
  assert.equal(walk.mock.callCount(), 0);
  assert.equal(reads.length, 2, "one read per changed version, including broken files");
  assert.deepEqual(reads, [f.file, f.file]);
});

test("a failed parent refresh cannot publish file versions without the corresponding edges", t => {
  const f = fixture(t);
  f.project(id, f.a.path);
  for (const sid of ["fixture-added-parent", "fixture-truncated"]) {
    replace(f.log(sid), JSON.stringify({ type: "session", id: sid }) + "\n");
  }
  const { source } = f;
  const [parent, broken] = source.discover({ trackParents: true }).sessions.map(row => row.id).filter(sid => sid !== id);
  const check = () => source.parentClaimsCurrent([[id, null]]);
  assert.equal(check(), true);
  f.project(parent, f.b.path, [id], true);
  fs.writeFileSync(f.projection(broken), "{");
  assert.equal(check(), false);
  fs.unlinkSync(f.projection(broken));
  assert.equal(check(), false, "the newly added edge must survive the repair of a different file");
  assert.equal(source.parentClaimsCurrent([[id, parent], [parent, null]]), true);
});

test("unchanged parent checks share one metadata pass per rules phase and read only changed projections", t => {
  const f = fixture(t);
  const parent = "fixture-parent";
  replace(f.log(parent), JSON.stringify({ type: "session", id: parent }) + "\n");
  f.project(id, f.a.path);
  f.project(parent, f.b.path);
  const { source } = f;
  source.discover({ trackParents: true });
  const read = fs.readFileSync, stat = fs.lstatSync, reads = [], stats = [];
  t.mock.method(fs, "readFileSync", (name, ...opts) => { reads.push(name); return read(name, ...opts); });
  t.mock.method(fs, "lstatSync", (name, ...opts) => { if (name.endsWith(".json")) stats.push(name); return stat(name, ...opts); });
  const walk = t.mock.method(fs, "readdirSync");
  const check = phase => source.parentClaimsCurrent([[id, null]], phase);
  for (let i = 0; i < 200; i++) assert.equal(check("apply"), true);
  assert.equal(stats.length, 2);
  assert.deepEqual(reads, []);
  f.project(parent, f.b.path, [id], true);
  assert.equal(check(), false);
  assert.equal(check(), false);
  assert.deepEqual(reads, [f.projection(parent)]);
  assert.equal(walk.mock.callCount(), 0);
});
