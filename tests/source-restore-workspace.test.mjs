import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import { board } from "./helpers/package-fixture.mjs";

// The source double records every read, including reads that return no rows.
// All backups below come straight from the service and are left intact.
function fixture(t) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: Date.UTC(2031, 4, 1) });
  const calls = [];
  const f = board(t, "dsh", undefined, { localPreview(input) {
    calls.push(input.tool);
    return { rows: ["private", "new"].map(nativeId => ({
      directory: input.directory, tool: input.tool, nativeId, title: nativeId, at: Date.now(),
    })) };
  } });
  const root = path.resolve(path.dirname(f.disk), "../..");
  const directory = path.join(root, "synthetic");
  fs.mkdirSync(directory);
  const key = { directory, tool: "opencode" };
  const state = () => f.call("/state");
  async function manual() {
    t.mock.timers.tick(1);
    const { startedAt } = await f.cmd("scan.start", { mode: "incremental" });
    for (const end = performance.now() + 10000; performance.now() < end;) {
      await tick();
      const view = await state();
      if (view.scan.startedAt === startedAt && view.scan.state !== "running") {
        assert.equal(view.scan.state, "done");
        return view;
      }
    }
    assert.fail("scan did not finish");
  }
  async function timer() {
    f.restart();
    calls.length = 0;
    t.mock.timers.tick(5000);
    await tick();
    return state();
  }
  async function backup(type) {
    if (type === "full") {
      const pack = await f.pack("full");
      return async () => {
        const preview = await f.preview(pack);
        await f.restore(pack, preview);
        return preview;
      };
    }
    let input = { backup: await f.call("/export") };
    if (type === "point") {
      await f.cmd("backup.restore", { ...input, ...await f.cmd("backup.preview", input) });
      input = { restorePointId: (await f.cmd("backup.points"))[0].id };
    }
    return async () => {
      const preview = await f.cmd("backup.preview", input);
      await f.cmd("backup.restore", { ...input, ...preview });
      return preview;
    };
  }
  async function connect(scope) {
    const { token } = await f.cmd("source.preview", { ...key, scope, autoImport: true });
    await f.cmd("source.apply", { token, nativeId: "private", action: "ignore" });
    return { ...key, scope };
  }
  return { ...f, root, directory, calls, state, manual, timer, backup, connect };
}

async function discover(f) {
  const id = "sample-source", createdAt = Date.now() - 300_000;
  const dir = path.join(f.root, "sessions", "example", id);
  fs.mkdirSync(dir, { recursive: true });
  const identity = { id, cwd: f.directory, createdAt };
  fs.writeFileSync(path.join(dir, "session.v4.jsonl"), JSON.stringify({ type: "session", data: identity }) + "\n");
  const cache = path.join(f.root, "storages", "session_projcache", "sessions");
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(path.join(cache, id + ".json"), JSON.stringify({ record: { identity, rows: {} } }));
  const [w] = (await f.manual()).workspaces;
  assert.equal(w.source, "discovered");
  const key = await f.connect("ws:" + w.id);
  const registry = path.join(f.root, "storages", "workspace.json");
  const register = () => fs.writeFileSync(registry, JSON.stringify({ global: { workspaceIds: ["registered"] },
    tables: { workspaces: { registered: { path: f.directory, sessionIds: [id] } } } }));
  return { w, key, registry, register };
}

for (const type of ["json", "full", "point"]) {
  test(type + " cannot restore a former temporary workspace over an excluded registered directory", async t => {
    const f = fixture(t);
    const { register } = await discover(f);
    const restore = await f.backup(type);
    register();
    await f.cmd("settings.update", { patch: { excludeWorkspaces: ["registered"] } });
    await f.manual();
    const before = await f.timer();
    assert.deepEqual(before.workspaces.map(w => [w.id, w.included]), [["registered", false]]);
    assert.deepEqual(f.calls, []);
    const preview = await restore();
    const after = await f.timer();
    assert.deepEqual({ reads: f.calls, cards: after.tasks.length }, { reads: [], cards: 0 });
    assert.deepEqual(after.workspaces.map(w => [w.id, w.included]), [["registered", false]]);
    assert.equal(after.localSources[0].paused, true);
    assert.deepEqual(after.localSources[0].ignored, ["private"]);
    assert.equal(preview.consent.paused, 1);
    assert.equal(preview.consent.autoImports, 0);
    assert.equal((await f.manual()).tasks.length, 0);
    assert.deepEqual(f.calls, []);
  });

  test(type + " retains an unchanged local cwd grant and its ignore list", async t => {
    const f = fixture(t);
    const { w } = await discover(f);
    const restore = await f.backup(type);
    const preview = await restore();
    const after = await f.timer();
    assert.equal(preview.consent.autoImports, 1);
    assert.deepEqual(f.calls, ["opencode"]);
    assert.deepEqual(after.tasks.map(task => [task.workspaceId, task.title]), [[w.id, "new"]]);
  });
}

for (const change of ["new-registration", "unreadable", "no-longer-discovered"]) {
  test("a restore cannot use a cached workspace after " + change, async t => {
    const f = fixture(t);
    const { key, register, registry } = await discover(f);
    const restore = await f.backup("json");
    if (change === "new-registration") register();
    else if (change === "unreadable") fs.writeFileSync(registry, "{");
    else {
      fs.unlinkSync(path.join(f.root, "sessions", "example", "sample-source", "session.v4.jsonl"));
      await f.manual();
    }
    const preview = await restore();
    const after = await f.timer();
    assert.deepEqual(f.calls, []);
    assert.equal(preview.consent.paused, 1);
    assert.equal(after.localSources[0].paused, true);
    assert.deepEqual(after.localSources[0].ignored, ["private"]);
    assert.equal((await f.rawRequest("/command", { op: "source.preview", payload: key })).status, 400);
    assert.deepEqual(f.calls, []);
  });
}

test("restored destinations remain available for drafts but cannot grant a directory read", async t => {
  const f = fixture(t);
  const { w, key } = await discover(f);
  const restore = await f.backup("json");
  fs.unlinkSync(path.join(f.root, "sessions", "example", "sample-source", "session.v4.jsonl"));
  await f.manual();
  await restore();
  const after = await f.timer();
  assert.deepEqual(after.workspaces.map(row => row.id), [w.id]);
  assert.equal((await f.rawRequest("/command", { op: "source.preview", payload: key })).status, 400);
  assert.deepEqual(f.calls, []);
});

test("new registration blocks prior directory reads before another scan or restore", async t => {
  const f = fixture(t);
  const { key, register } = await discover(f);
  register();
  await f.cmd("settings.update", { patch: { excludeWorkspaces: ["registered"] } });
  await f.timer();
  assert.deepEqual(f.calls, []);
  assert.equal((await f.rawRequest("/command", { op: "source.preview", payload: key })).status, 400);
  assert.deepEqual(f.calls, []);
});

for (const action of ["pause", "disable"]) {
  test("an old conflict cannot revoke the only local import after " + action, async t => {
    const f = fixture(t);
    const a = await f.cmd("project.create", { name: "First" });
    const b = await f.cmd("project.create", { name: "Second" });
    await f.connect("project:" + a.id);
    const second = await f.connect("project:" + b.id);
    const restore = await f.backup("json");
    if (action === "pause") await f.cmd("source.pause", { ...second, paused: true });
    else await f.cmd("source.autoImport", { ...second, enabled: false });
    const cards = view => view.tasks.map(task => [task.projectId, task.title]);
    assert.deepEqual(cards(await f.manual()), [[a.id, "new"]]);
    const preview = await restore();
    const after = await f.timer();
    assert.deepEqual(cards(after), [[a.id, "new"]]);
    assert.equal(preview.consent.autoImports, 1);
    if (action === "pause") assert.equal(after.localSources[1].paused, true);
    else assert.equal(after.localSources[1].autoImport, undefined);
    await restore();
    f.restart();
    assert.deepEqual(cards(await f.manual()), [[a.id, "new"]]);
  });
}
