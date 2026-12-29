import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import { board, duringTransfer, seed } from "./helpers/package-fixture.mjs";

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

for (const stripped of [false, true]) test("a missing ignore list after a real opt-out cannot re-import it on the next timer, stripped=" + stripped, async t => {
  const f = fixture(t);
  const { key } = await discover(f);
  const { token } = await f.cmd("source.preview", { ...key, autoImport: true });
  await f.cmd("source.apply", { token, nativeId: "new", action: "ignore" });
  const healthy = await f.timer();
  assert.equal(healthy.tasks.length, 0);
  assert.deepEqual(f.calls, ["opencode"]);
  const raw = JSON.parse(fs.readFileSync(f.disk));
  assert.deepEqual(new Set(raw.localSources[0].ignored), new Set(["new", "private"]));
  delete raw.localSources[0].ignored;
  if (stripped) {
    delete raw.externalImportExclusions;
    delete raw.pairEpoch;
    delete raw.syncEpoch;
  }
  assert.equal(raw.localSources[0].autoImport, true);
  assert.ok(raw.localSources[0].autoImportSince > 0);
  const original = Buffer.from(JSON.stringify(raw));
  fs.writeFileSync(f.disk, original);
  const dir = path.join(path.dirname(f.disk), "backups");
  for (let i = 0; i < 2; i++) {
    const isolated = await f.timer();
    assert.deepEqual({ calls: f.calls, count: isolated.tasks.length }, { calls: [], count: 0 });
    assert.equal(isolated.storage.recoveryRequired, "partial");
    assert.equal(isolated.localSources[0].paused, true);
    assert.equal(isolated.localSources[0].autoImport, undefined);
    assert.deepEqual(fs.readFileSync(f.disk), original);
    assert.ok(fs.readdirSync(dir).some(name => fs.readFileSync(path.join(dir, name)).equals(original)));
  }
});

test("a full package rechecks grants after asynchronously preparing large copies", async t => {
  const f = fixture(t);
  const { registry } = await discover(f);
  const { upload, copy } = await seed(f, false);
  const { name, base64, ...identity } = upload;
  await f.file({ ...identity, action: "remove", archiveId: copy.archiveId });
  await f.file({ ...upload, base64: Buffer.alloc(3 * 1024 ** 2, 42).toString("base64") });
  const pack = await f.pack("full");
  const write = initialized => fs.writeFileSync(registry, JSON.stringify({
    global: { initialized, workspaceIds: [] }, tables: { workspaces: {} },
  }));
  write(false);
  const ticket = await f.preview(pack);
  assert.equal(ticket.consent.autoImports, 0);
  const before = fs.readFileSync(f.disk);
  await duringTransfer(t, () => f.restore(pack, ticket, 409), () => write(true));
  assert.deepEqual(fs.readFileSync(f.disk), before);
  const fresh = await f.preview(pack);
  assert.equal(fresh.consent.autoImports, 1);
  await f.restore(pack, fresh);
});

test("source recovery stops project discovery and polling but allows a selected tool preview", async t => {
  const f = fixture(t);
  const { key } = await discover(f);
  const { scope, directory } = key;
  const healthy = { scope, directory, tool: "claude" };
  await f.cmd("source.preview", healthy);
  const raw = JSON.parse(fs.readFileSync(f.disk));
  raw.localSources.find(c => c.tool === key.tool).paused = "false";
  fs.writeFileSync(f.disk, JSON.stringify(raw));
  const view = await f.timer();
  assert.equal(view.storage.recoveryRequired, "partial");
  assert.equal(view.localSources.find(c => c.tool === key.tool).paused, true);
  const background = [
    ["source.matches", { targets: [{ scope, directory }] }],
    ["source.activity", { scope, refresh: false, joinableOnly: true }],
    ["source.suggest", { scope, directory, refresh: false }],
  ];
  const statuses = [];
  for (const [op, payload] of background) statuses.push((await f.rawRequest("/command", { op, payload })).status);
  assert.deepEqual({ statuses, calls: f.calls }, { statuses: [409, 409, 409], calls: [] });
  await f.cmd("source.preview", healthy);
  assert.deepEqual(f.calls, ["claude"]);
  const { savedAt, recoveryToken } = (await f.state()).storage;
  await f.cmd("backup.acceptRecovery", { confirmed: true, expectedSavedAt: savedAt, recoveryToken });
  await f.cmd(...background[0]);
  assert.ok(f.calls.length > 1);
});

for (const type of ["json", "full", "point"]) {
  for (const widen of [true, false]) test(type + " binds consent to effective grants across preview, widening=" + widen, async t => {
    const f = fixture(t);
    const { registry } = await discover(f);
    let input = { backup: await f.call("/export") };
    if (type === "point") {
      await f.cmd("backup.restore", { ...input, ...await f.cmd("backup.preview", input) });
      input = { restorePointId: (await f.cmd("backup.points"))[0].id };
    }
    const pack = type === "full" && await f.pack("full");
    const write = (initialized, extra = {}) => fs.writeFileSync(registry, JSON.stringify({
      global: { initialized, workspaceIds: [], ...extra }, tables: { workspaces: {} },
    }));
    const preview = () => pack ? f.preview(pack) : f.cmd("backup.preview", input);
    const confirm = async (ticket, status) => {
      if (pack) return f.restore(pack, ticket, status);
      const reply = await f.rawRequest("/command", { op: "backup.restore", payload: { ...input, ...ticket } });
      assert.equal(reply.status, status, reply.data.message);
    };
    write(!widen);
    const ticket = await preview();
    assert.equal(ticket.consent.autoImports, widen ? 0 : 1);
    assert.equal(ticket.consent.paused, widen ? 1 : 0);
    const prior = fs.readFileSync(f.disk);
    write(true, { displayName: "unrelated" });
    await confirm(ticket, widen ? 409 : 200);
    if (widen) {
      assert.deepEqual(fs.readFileSync(f.disk), prior);
      const fresh = await preview();
      assert.equal(fresh.consent.autoImports, 1);
      if (!pack) assert.equal(fresh.backupHash, ticket.backupHash);
      await confirm(fresh, 200);
    }
    const after = await f.timer();
    assert.deepEqual(f.calls, ["opencode"]);
    assert.deepEqual(after.tasks.map(task => task.title), ["new"]);
  });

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

test("partial discovery keeps a restored label display-only until its directory is rediscovered", async t => {
  const f = fixture(t);
  const { w, key } = await discover(f);
  const restore = await f.backup("json");
  const logs = path.join(f.root, "sessions", "example");
  const file = path.join(logs, "sample-source", "session.v4.jsonl");
  const original = fs.readFileSync(file);
  fs.unlinkSync(file);
  await f.manual();
  await restore();
  const preview = () => f.rawRequest("/command", { op: "source.preview", payload: key });
  await f.timer();
  assert.equal((await preview()).status, 400);
  for (const id of ["unrelated", "ambiguous"]) {
    const directory = path.join(logs, id);
    fs.mkdirSync(directory);
    const log = path.join(directory, "session.v4.jsonl");
    fs.writeFileSync(log, JSON.stringify({ type: "session", data: { id, cwd: f.root, createdAt: Date.now() } }) + "\n");
    if (id === "ambiguous") fs.copyFileSync(log, log + ".zstd");
  }
  const partial = await f.manual();
  assert.equal(partial.scan.discoveryIncomplete, true);
  assert.equal((await preview()).status, 400);
  assert.equal(partial.workspaces.find(row => row.id === w.id).displayOnly, true);
  await f.timer();
  assert.equal((await preview()).status, 400);
  assert.deepEqual(f.calls, []);
  fs.writeFileSync(file, original);
  const found = await f.manual();
  assert.equal(found.scan.discoveryIncomplete, true);
  assert.ok(!found.workspaces.find(row => row.id === w.id).displayOnly);
  assert.equal((await preview()).status, 200);
  assert.deepEqual(f.calls, ["opencode"]);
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
