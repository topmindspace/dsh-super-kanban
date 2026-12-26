import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createKanbanService } from "../server/service.mjs";
import { request } from "./helpers/card-write-fixture.mjs";
import { directory, ids, privateText, syntheticIndexes } from "./helpers/source-indexes.mjs";

function board(t, localPreview) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sk-external-"));
  const old = process.env.DSH_HOME;
  const home = process.env.DSH_HOME = path.join(dataDir, ".dsh");
  const open = () => createKanbanService({ runtime: { kind: "standalone", dataDir }, localPreview });
  let service = open();
  t.after(() => {
    service.stop();
    if (old === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = old;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const send = (...args) => request(service, ...args);
  const command = (op, payload = {}) => send("/command", { op, payload });
  async function run(op, payload) {
    const result = await command(op, payload);
    assert.equal(result.status, 200, op + " " + (result.data.message || ""));
    return result.data.data;
  }
  async function pick(tool, query = "") {
    const folders = await run("external.folders", { tool });
    assert.equal(folders.folders.length, 1);
    const folder = folders.folders[0];
    const page = await run("external.sessions", { token: folder.token, query });
    return { folder, ...page };
  }
  return { send, command, run, home, pick,
    stop() { service.stop(); }, restart() { service.stop(); service = open(); } };
}

test("Mini App: the five non-native adapters use title-only import; identical IDs remain separate", async t => {
  const { read, tools } = syntheticIndexes(t);
  const f = board(t, read);
  const project = await f.run("project.create", { name: "Demo" });
  const unique = new Set();
  for (const tool of tools.filter(name => name !== "minimax")) {
    assert.equal((await f.run("external.folders", { tool, query: "example" })).folders.length, 0);
    assert.equal((await f.run("external.folders", { tool, query: "R43" })).folders.length, 1);
    assert.equal((await f.pick(tool, ids[0].slice(0, 8))).rows.length, 0);
    assert.equal((await f.pick(tool, ids[1])).rows.length, 0);
    const result = await f.pick(tool);
    assert.equal(result.rows.length, 2, tool);
    assert.equal(result.folder.name, path.basename(directory));
    for (const text of [privateText, ...ids, directory]) assert.ok(!JSON.stringify(result).includes(text), tool);
    const { token } = result.rows[0];
    const payload = { token, title: "User's title", projectId: project.id };
    const [task, retry] = await Promise.all([f.run("external.create", payload), f.run("external.create", payload)]);
    assert.equal(task.id, retry.id);
    assert.equal(task.title, payload.title);
    assert.equal(task.projectId, project.id);
    assert.equal(task.tags.length, 1);
    assert.deepEqual(task.sessions, []);
    assert.ok(!task.captureKey && !task.externalRefs?.length);
    unique.add(task.id);
    const existing = (await f.pick(tool)).rows[0];
    assert.equal(existing.taskId, task.id);
    assert.equal(existing.taskCreatedAt, task.createdAt);
  }
  assert.equal(unique.size, 5);
  const exported = JSON.stringify((await f.send("/export")).data);
  for (const text of [privateText, ...ids, directory]) assert.ok(!exported.includes(text));
});

test("Mini App: real DSH worker rechecks the projected title, archive, restart, deletion and restore", async t => {
  const f = board(t);
  const id = "session-" + ids[0], at = Date.now();
  const registry = { unit: { name: "workspace", version: 2 },
    global: { initialized: true, workspaceIds: ["example"], archivedSessionIds: [] },
    tables: { workspaces: { example: { path: directory, sessionIds: [id] } } } };
  function write(file, data) {
    const target = path.join(f.home, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(data));
  }
  const save = () => write("storages/workspace.json", registry);
  const rename = val => write("storages/session_projcache/sessions/" + id + ".json", { version: 7, record: {
    identity: { formatVersion: 4, createdAt: at - 1000, cwd: directory, isSeeded: false, inheritedEventCount: 0 },
    rows: { title: { ver: 1, seq: 2, val }, agentTeam: { val: { id } },
      sessionListMetadata: { val: { blank: false, lastPromptAt: at - 100 } }, timeContext: { val: { lastMessageTime: at } } },
  } });
  write("sessions/group/" + id + "/session.v4.jsonl.zstd", privateText);
  save();
  rename("Draft");
  assert.equal((await f.pick("dsh", id)).rows.length, 0);
  const original = await f.pick("dsh", "draft");
  const payload = { token: original.rows[0].token, title: "Release" };
  rename("Revised");
  assert.equal((await f.command("external.create", payload)).status, 409);
  registry.tables.workspaces.example.sessionIds = [];
  save();
  assert.equal((await f.run("external.folders", { tool: "dsh" })).folders.length, 0);
  const catalog = await f.run("external.folders", { tool: "dsh", includeUngrouped: true });
  const { rows } = await f.run("external.sessions", { token: catalog.folders[0].token });
  assert.equal(rows[0].ungrouped, true);
  registry.tables.workspaces.example.sessionIds = [id];
  save();
  assert.equal((await f.command("external.create", { token: rows[0].token, title: "Moved" })).status, 409);
  const pick = async () => (await f.pick("dsh")).rows[0];
  payload.token = (await pick()).token;
  registry.global.archivedSessionIds = [id];
  save();
  assert.equal((await f.command("external.create", payload)).status, 409);
  registry.global.archivedSessionIds = [];
  save();
  payload.token = (await pick()).token;
  const task = await f.run("external.create", payload);
  assert.deepEqual(task.tags, ["DSH"]);
  const file = (await f.send("/export")).data;
  for (const secret of [privateText, id, directory, payload.token, "Revised"]) assert.ok(!JSON.stringify(file).includes(secret));
  f.restart();
  assert.equal((await f.command("external.create", payload)).status, 409);
  assert.equal((await pick()).taskId, task.id);
  await f.run("task.delete", { id: task.id });
  const deleted = await pick();
  assert.ok(deleted.deleted);
  payload.token = deleted.token;
  assert.equal((await f.command("external.create", payload)).status, 409);
  const { expectedSavedAt, backupHash } = (await f.send("/backup/preview", file)).data.data;
  const restored = await f.send("/backup/restore", file, {
    "x-super-kanban-expected-saved-at": expectedSavedAt, "x-super-kanban-backup-hash": backupHash,
  });
  assert.equal(restored.status, 200);
  assert.equal((await f.command("external.create", payload)).status, 409);
  assert.equal((await pick()).taskId, task.id);
});

test("Mini App: keep file paths, native operations and arbitrary tools out of the command interface", async t => {
  const reads = [];
  const f = board(t, async input => {
    reads.push(input);
    return { directories: [{ directory, at: 12 }] };
  });
  await f.send("/state");
  for (const tool of ["minimax", "__proto__", "", "DSH", "random"]) {
    assert.equal((await f.command("external.folders", { tool })).status, 400);
  }
  for (const payload of [{ directory }, { tool: "dsh", home: directory }, { tool: "codex", allTime: "false" },
    { tool: "codex", includeUngrouped: true }, { tool: "dsh", includeUngrouped: "yes" }]) {
    assert.equal((await f.command("external.folders", payload)).status, 400);
  }
  for (const op of ["source.list", "source.preview", "source.apply", "task.linkSession"]) {
    assert.equal((await f.command(op, { directory })).status, 403);
  }
  assert.equal((await f.command("external.create", { token: "invalid", title: "No" })).status, 409);
  assert.deepEqual(reads, []);
  const { token } = (await f.run("external.folders", { tool: "dsh" })).folders[0];
  assert.equal(reads[0].dshHome, f.home);
  for (const arg of [{ tool: "claude" }, { directory }, { offset: 1 }, { query: "a".repeat(101) }, { token: [token] }]) {
    assert.ok((await f.command("external.sessions", { token, ...arg })).status >= 400);
  }
  assert.equal((await f.command("external.create", { token, title: "No" })).status, 409);
  assert.equal(reads.length, 1);
});

test("Mini App: bounded reads stop on shutdown and source errors never echo paths", async t => {
  const f = board(t, async ({ tool }, { signal }) => {
    if (tool === "dsh") throw new Error("locked");
    if (tool === "codex") throw new Error(directory);
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  const folders = tool => f.command("external.folders", { tool });
  assert.equal((await folders("dsh")).status, 409);
  assert.ok(!JSON.stringify(await folders("codex")).includes(directory));
  const pending = [folders("claude"), folders("opencode")];
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await folders("antigravity")).status, 409);
  f.stop();
  assert.deepEqual((await Promise.all(pending)).map(result => result.status), [409, 409]);
});
