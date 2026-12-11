import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createEmptyState, createStore } from "../server/store.mjs";
import { createKanbanService } from "../server/service.mjs";
import { cardFixture, request } from "./helpers/card-write-fixture.mjs";

const pid = "p_" + randomUUID();
const archivedProject = "p_" + randomUUID();
const dir = path.resolve("synthetic-fixture");
const conn = (tool, scope = "project:" + pid) => ({
  tool, scope, directory: dir, ignored: [], autoRefresh: true, autoImport: true, autoImportSince: 1,
});
function make(t, count, prepare, localPreview) {
  const f = cardFixture({ createStore, createEmptyState, createKanbanService: o => createKanbanService({ ...o, localPreview }) }, count, prepare);
  t.after(f.dispose);
  return f;
}
const ok = r => (assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 350)), r.data.data);

test("a restore retains board data, not authority to read a disconnected or previously archived source", async t => {
  const reads = [];
  const f = make(t, 1, s => {
    s.projects = [{ id: pid, name: "active" }, { id: archivedProject, name: "archived", archived: true }];
    s.settings.autoScan = false;
    s.settings.excludeWorkspaces = ["hidden-project"];
    s.workspaces = [{ id: "hidden-project", included: false, source: "discovered" }];
    s.ignoredSessions = ["native-local"];
    s.localSources = [conn("opencode"), conn("claude", "project:" + archivedProject)];
    s.localSources[0].ignored = ["ignored-locally"];
    s.tasks[0].projectId = pid;
    s.tasks[0].externalRefs = [{ ...conn("workbuddy"), nativeId: "existing-proof", title: "Retained reference", at: 1 }];
  }, input => { reads.push(input.tool); return { rows: [] }; });
  const backup = { state: f.disk() }, d = backup.state;
  d.settings.autoScan = true;
  d.settings.excludeWorkspaces = ["excluded-in-file"];
  d.ignoredSessions = ["native-in-file"];
  d.localSources[0].ignored = ["ignored-in-file"];
  d.localSources.push(conn("workbuddy"));
  d.projects[1].archived = false;
  const bytes = fs.readFileSync(f.stateFile);
  const preview = ok(await f.command("backup.preview", { backup }));
  assert.deepEqual(fs.readFileSync(f.stateFile), bytes, "review is read-only");
  ok(await f.command("backup.restore", { backup, ...preview }));
  const restored = f.disk();
  assert.deepEqual(restored.tasks[0].externalRefs.map(r => r.title), ["Retained reference"]);
  assert.equal(restored.settings.autoScan, false);
  assert.deepEqual(new Set(restored.settings.excludeWorkspaces), new Set(["hidden-project", "excluded-in-file"]));
  assert.deepEqual(new Set(restored.ignoredSessions), new Set(["native-in-file", "native-local"]));
  assert.equal(restored.workspaces[0].included, false);
  const [active, previouslyArchived, disconnected] = restored.localSources;
  assert.deepEqual(new Set(active.ignored), new Set(["ignored-in-file", "ignored-locally"]));
  assert.equal(active.autoRefresh, true);
  assert.equal(previouslyArchived.paused, true);
  assert.equal(disconnected.paused, true);
  assert.equal(disconnected.autoImport, undefined);
  assert.equal(disconnected.autoRefresh, undefined);
  ok(await f.command("source.activity", { scope: active.scope, refresh: true }));
  assert.deepEqual(reads, ["opencode"]);
  ok(await f.command("source.activity", { scope: previouslyArchived.scope, refresh: true }));
  assert.deepEqual(reads, ["opencode"]);
  ok(await f.command("source.pause", { ...disconnected, paused: false }));
  ok(await f.command("source.activity", { scope: active.scope, refresh: true }));
  assert.ok(reads.includes("workbuddy"), "owner can explicitly restore visibility");
  assert.equal(f.disk().localSources.find(c => c.tool === "workbuddy").autoImport, undefined);
});

test("preview refuses scope unions and individual imported lists that cannot preserve every opt-out", async t => {
  const f = make(t, 0, s => {
    s.projects = [{ id: pid, name: "active" }];
    s.settings.excludeWorkspaces = ["local"];
    s.localSources = [{ ...conn("opencode"), ignored: ["local"] }];
  });
  const many = n => Array.from({ length: n }, (_, i) => "i-" + i);
  const bytes = fs.readFileSync(f.stateFile);
  for (const [cap, field] of [[100, "workspace"], [500, "source"]]) {
    for (const count of [cap,cap + 1]) {
      const backup = { state: f.disk() };
      if (field === "source") backup.state.localSources[0].ignored = many(count);
      else backup.state.settings.excludeWorkspaces = many(count);
      const r = await f.command("backup.preview", { backup });
      assert.equal(r.status, 400);
      assert.match(r.data.message, new RegExp(String(cap)));
    }
  }
  assert.equal((await f.command("settings.update", { patch: { excludeWorkspaces: many(101) } })).status, 400);
  assert.deepEqual(fs.readFileSync(f.stateFile), bytes);
  assert.equal(ok(await f.command("backup.points")).length, 0);
});

test("a restore point also cannot revive a connection disconnected after the point was saved", async t => {
  const key = conn("opencode");
  const f = make(t, 0, s => { s.projects = [{ id: pid, name: "active" }]; s.localSources = [key]; });
  const backup = { state: f.disk() };
  const confirmation = ok(await f.command("backup.preview", { backup }));
  ok(await f.command("backup.restore", { backup, ...confirmation }));
  const [point] = ok(await f.command("backup.points"));
  ok(await f.command("source.disconnect", { ...key, expectedIgnored: [] }));
  const op = { restorePointId: point.id };
  const preview = ok(await f.command("backup.preview", op));
  ok(await f.command("backup.restore", { ...op, ...preview }));
  assert.equal(f.disk().localSources[0].paused, true);
  assert.equal(f.disk().localSources[0].autoImport, undefined);
});

test("single delete, merge on either side, and reset do not erase ambiguous or unreadable legacy rows", async t => {
  const f = make(t, 5, s => {
    s.tasks = s.tasks.map(({ id, title, createdAt, updatedAt }) => ({ id, title, createdAt, updatedAt, status: "backlog", origin: "auto" }));
    s.tasks[2].title = "";
    s.tasks[4].id = "card-3";
  });
  const original = fs.readFileSync(f.stateFile);
  for (const id of ["card-2", "card-3"]) {
    for (const [op, payload] of [["task.delete", { id }], ["task.merge", { id, sourceId: "card-0" }],
      ["task.merge", { id: "card-0", sourceId: id }]]) {
      assert.equal((await f.command(op, payload)).status, 409, op + " => " + id);
      assert.deepEqual(fs.readFileSync(f.stateFile), original);
    }
  }
  assert.equal(ok(await f.command("board.resetPreview")).count, 2);
  ok(await f.command("task.delete", { id: "card-1" }));
  ok(await f.command("task.restore", { id: "card-1" }));
  assert.equal(f.disk().tasks.length, 5);
});

test("closing an idle second host does not advance either revision or block the active owner's first edit", async t => {
  const f = make(t, 1);
  const cacheFile = path.join(path.dirname(f.stateFile), "sessions-cache.json");
  const before = fs.readFileSync(f.stateFile), stat = fs.statSync(f.stateFile).ino;
  const other = createKanbanService({ ctx: { logger: { warn() {}, info() {} } } });
  try {
    assert.equal((await request(other, "/state")).status, 200);
  } finally { other.stop(); }
  assert.equal(fs.statSync(f.stateFile).ino, stat);
  assert.deepEqual(fs.readFileSync(f.stateFile), before);
  assert.equal(fs.existsSync(cacheFile), false);
  ok(await f.command("task.update", { id: "card-0", patch: { title: "Active owner edit" } }));
  assert.equal(f.disk().tasks[0].title, "Active owner edit");
});

test("a stopped host still checkpoints a repaired interrupted scan and a migrated cache", async t => {
  const f = make(t, 0);
  const incoming = f.disk();
  incoming.scan.state = "running";
  incoming.scan.phase = "analysis";
  fs.writeFileSync(f.stateFile, JSON.stringify(incoming));
  const cacheFile = path.join(path.dirname(f.stateFile), "sessions-cache.json");
  fs.writeFileSync(cacheFile, JSON.stringify({ version: 1, sessions: {} }));
  const repair = createKanbanService({ ctx: { logger: { warn() {}, info() {} } } });
  repair.stop();
  assert.equal(f.disk().scan.state, "idle");
  assert.equal(f.disk().scan.phase, null);
  assert.equal(JSON.parse(fs.readFileSync(cacheFile)).version, 2);
});
