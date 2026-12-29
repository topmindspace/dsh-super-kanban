import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { createSessionReadLane } from "../server/session-reads.mjs";
import { createKanbanService } from "../server/service.mjs";
import { request } from "./helpers/card-write-fixture.mjs";
import { board } from "./helpers/package-fixture.mjs";

function fixture(t, onImport, onRead) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const pending = Promise.withResolvers(), gate = Promise.withResolvers();
  const reads = [];
  const f = board(t, "dsh", undefined, {
    makeScanReadLane(home, options) {
      const lane = createSessionReadLane(home, options);
      return { ...lane, async read(job, signal) {
        if (job.kind === "discover") { pending.resolve(); await gate.promise; }
        return lane.read(job, signal);
      } };
    },
    async localPreview({ directory, tool, importSince }) {
      reads.push(tool);
      if (importSince && onImport) await onImport();
      if (onRead) await onRead();
      return { rows: [{ directory, tool, nativeId: "local", title: "Local", at: Date.now() }] };
    },
  });
  const root = path.resolve(path.dirname(f.disk), "../..");
  const directory = path.join(root, "synthetic");
  fs.mkdirSync(directory);
  fs.mkdirSync(path.join(root, "sessions"));
  fs.writeFileSync(path.join(root, "storages", "workspace.json"), JSON.stringify({
    global: { workspaceIds: ["b"] }, tables: { workspaces: { b: { path: directory, sessionIds: [] } } },
  }));
  const key = { scope: "ws:b", directory, tool: "opencode" };
  const workspace = (excluded, id = "b") => f.cmd("settings.update", { patch: {}, workspaceChanges: [{ id, excluded }] });
  const change = {
    connect: () => f.cmd("source.preview", { ...key, autoImport: true }),
    exclude: () => f.cmd("settings.update", { patch: { excludeWorkspaces: ["b"] } }),
    include: () => f.cmd("settings.update", { patch: { excludeWorkspaces: [] } }),
    excludeInUi: () => workspace(true),
    includeInUi: () => workspace(false),
    excludeOther: () => workspace(true, "other"),
    pause: () => f.cmd("source.pause", { ...key, paused: true }),
    resume: () => f.cmd("source.pause", { ...key, paused: false }),
    disable: () => f.cmd("source.autoImport", { ...key, enabled: false }),
    enable: () => f.cmd("source.autoImport", { ...key, enabled: true }),
    unignore: () => f.cmd("source.restoreIgnored", { ...key, nativeId: "local" }),
    ignore: async () => {
      const { token } = await change.connect();
      await f.cmd("source.apply", { token, nativeId: "local", action: "ignore" });
    },
  };
  async function otherHostExcludes() {
    const old = process.env.DSH_HOME;
    let service;
    try {
      process.env.DSH_HOME = root;
      service = createKanbanService({ ctx: {}, localPreview: () => assert.fail("unexpected read") });
      const result = await request(service, "/command", { op: "settings.update", payload: { patch: { excludeWorkspaces: ["b"] } } });
      assert.equal(result.status, 200);
    } finally {
      service?.stop();
      if (old === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = old;
    }
  }
  const click = async () => ({ mode: "incremental", expectedScope: (await f.call("/state")).scanScope, expectedRoute: null });
  async function scan(changes = [], anotherHost = false, startup = false) {
    reads.length = 0;
    if (startup) {
      await f.cmd("settings.update", { patch: { autoScan: true } });
      f.restart();
      t.mock.timers.tick(3000);
      assert.equal((await f.call("/state")).scan.state, "running");
    } else await f.cmd("scan.start", await click());
    try {
      await pending.promise;
      for (const action of changes) await change[action]();
      reads.length = 0; // Explicit preview reads belong to the other window.
    } finally { gate.resolve(); }
    for (const end = performance.now() + 10000; performance.now() < end;) {
      await tick();
      const { scan } = await f.call("/state");
      if (scan.state === "running") continue;
      if (anotherHost) assert.equal(scan.cancelled, true);
      else assert.equal(scan.state, "done");
      const { tasks } = JSON.parse(fs.readFileSync(f.disk, "utf8"));
      return [reads.length, tasks.length];
    }
    assert.fail("scan did not finish");
  }
  return { ...f, change, scan, click, key, reads, otherHostExcludes };
}

for (const [before, during, allowed] of [
  [[], [], true], [["exclude"], []], [[], ["exclude"]],
  [["exclude"], ["include"]], [["pause"], ["resume"]], [["disable"], ["enable"]],
  [[], ["exclude", "include"]], [[], ["pause", "resume"]], [[], ["disable", "enable"]],
  [[], ["excludeInUi", "includeInUi"]], [[], ["excludeInUi", "include"]], [[], ["excludeOther"], true],
  [[], ["connect"]], [["ignore"], ["unignore"]], [[], ["ignore", "unignore"]],
]) {
  test(`manual source scope before discovery [${before}] during [${during}]`, async t => {
    const f = fixture(t);
    if (!during.includes("connect")) await f.change.connect();
    for (const action of before) await f.change[action]();
    assert.deepEqual(await f.scan(during), allowed ? [1, 1] : [0, 0]);
    if (!allowed && during.length && during.at(-1) !== "exclude") assert.deepEqual(await f.scan(), [1, 1]);
  });
}

for (const changes of [[], ["excludeInUi", "includeInUi"], ["disable", "enable"]]) {
  test("automatic scan fixes eligible sources before discovery: " + changes.join("/"), async t => {
    const f = fixture(t);
    await f.change.connect();
    assert.deepEqual(await f.scan(changes, false, true), changes.length ? [0, 0] : [1, 1]);
    if (changes.length) assert.deepEqual(await f.scan(), [1, 1]);
  });
}

test("a UI exclusion during a local index read still blocks writeback after re-inclusion", async t => {
  const entered = Promise.withResolvers(), gate = Promise.withResolvers();
  const f = fixture(t, () => { entered.resolve(); return gate.promise; });
  await f.change.connect();
  await f.cmd("source.preview", { ...f.key, tool: "claude", autoImport: true });
  const scan = f.scan();
  await Promise.race([entered.promise, scan]);
  try {
    await f.change.excludeInUi();
    await f.change.includeInUi();
  } finally { gate.resolve(); }
  assert.deepEqual(await scan, [1, 0]);
  assert.deepEqual(await f.scan(), [2, 2]);
});

test("a source grant changed between click and receipt invalidates the scope revision", async t => {
  const f = fixture(t);
  await f.change.connect();
  await f.change.disable();
  const payload = await f.click();
  await f.change.enable();
  const response = await f.rawRequest("/command", { op: "scan.start", payload });
  assert.equal(response.status, 409);
  assert.equal(response.data.error, "revision-conflict");
});

test("resolving a conflict during discovery waits until the next explicit scan", async t => {
  const f = fixture(t);
  await f.change.connect();
  const project = await f.cmd("project.create", { name: "Project" });
  await f.cmd("source.preview", { ...f.key, scope: "project:" + project.id, autoImport: true });
  assert.deepEqual(await f.scan(["pause"]), [0, 0]);
  assert.deepEqual(await f.scan(), [1, 1]);
});

test("an old host cannot poll project activity after another host excludes that workspace", async t => {
  const f = fixture(t);
  await f.change.connect();
  await f.otherHostExcludes();
  f.reads.length = 0;
  const result = await f.rawRequest("/command", { op: "source.activity", payload: { scope: f.key.scope, refresh: true } });
  assert.deepEqual([result.status, f.reads], [409, []]);
});

for (const op of ["source.list", "source.preview", "source.apply"]) {
  for (const timing of ["before", "during"]) test(op + " rejects another host's exclusion " + timing + " the read", async t => {
    // Keep the preview and the exact-ID recheck identical. Only consent changes.
    const now = Date.now();
    t.mock.method(Date, "now", () => now);
    let revoke = false;
    const f = fixture(t, null, async () => { if (revoke) await f.otherHostExcludes(); });
    const key = { ...f.key, tool: "pi" };
    const { token } = await f.cmd("source.preview", key);
    const payload = op === "source.apply" ? { token, nativeId: "local", action: "create" } : key;
    if (timing === "before") await f.otherHostExcludes();
    else revoke = true;
    f.reads.length = 0;
    const result = await f.rawRequest("/command", { op, payload });
    assert.deepEqual([result.status, f.reads], [409, revoke ? ["pi"] : []]);
    assert.equal(result.data.data, undefined);
    const stored = JSON.parse(fs.readFileSync(f.disk, "utf8"));
    assert.deepEqual(stored.settings.excludeWorkspaces, ["b"]);
    assert.deepEqual(stored.tasks, []);
  });
}

test("an independent timer checks the persisted board before reading any local tool", async t => {
  const f = fixture(t);
  await f.change.connect();
  await f.otherHostExcludes();
  f.reads.length = 0;
  t.mock.timers.tick(5000);
  await tick();
  assert.deepEqual(f.reads, []);
});

test("another host revoking access during intake blocks writeback and the next tool", async t => {
  const entered = Promise.withResolvers(), gate = Promise.withResolvers();
  const f = fixture(t, () => { entered.resolve(); return gate.promise; });
  await f.change.connect();
  await f.cmd("source.preview", { ...f.key, tool: "claude", autoImport: true });
  const scanning = f.scan([], true);
  await Promise.race([entered.promise, scanning]);
  try { await f.otherHostExcludes(); }
  finally { gate.resolve(); }
  assert.deepEqual(await scanning, [1, 0]);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.disk, "utf8")).settings.excludeWorkspaces, ["b"]);
});
