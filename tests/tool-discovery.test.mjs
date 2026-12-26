import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createExternalImport } from "../server/external-import.mjs";
import { createLocalSourceController } from "../server/local-source-commands.mjs";
import { readLocalIndex } from "../server/local-sources.mjs";
import { LOCAL_TOOLS, SOURCE_LIMIT, SUGGESTED_TOOLS } from "../server/source-records.mjs";
import { syntheticIndexes, directory, ids, privateText, stamp } from "./helpers/source-indexes.mjs";

const tools = ["dsh", ...SUGGESTED_TOOLS];
const scope = "ws:isolated";
const target = { scope, directory };
const invalid = { code: "invalid-input" }, stale = { code: "busy" };
function picker(preview) {
  const state = { tasks: [], recovery: [] };
  const api = createExternalImport({ getState: () => state, preview, resolveDshHome: () => path.resolve("sample-home"),
    create(task, digest) {
      const saved = { ...task, id: String(state.tasks.length), createIntent: digest };
      state.tasks.push(saved);
      return saved;
    } });
  const invoke = (name, payload, signal = new AbortController().signal) => api.commands["external." + name](payload, signal);
  return { api, state, invoke };
}

test("DSH explicit MiniMax matching never joins an implicit lookup or adds a background grant", async () => {
  const state = { tasks: [], projects: [], localSources: [] }, reads = [];
  const gate = Promise.withResolvers();
  const controller = createLocalSourceController({
    getState: () => state, isStopped: () => false,
    workspaceFromPayload: () => ({ id: "isolated", path: directory }),
    localPreview: async input => {
      reads.push(input);
      if (input.tool === "minimax") await gate.promise;
      return { matched: true, directories: [directory] };
    },
  });
  const suggest = (extra = {}) => controller.commands["source.suggest"]({ ...target, ...extra });
  const connect = (token, selected) => controller.commands["source.connectSuggested"]({ token, tools: selected });
  await assert.rejects(suggest({ includeMiniMax: "yes" }), invalid);
  assert.equal(reads.length, 0);
  const explicit = suggest({ includeMiniMax: true });
  const automatic = await suggest();
  assert.deepEqual(automatic.tools, SUGGESTED_TOOLS);
  assert.throws(() => connect(automatic.token, ["minimax"]), invalid);
  assert.deepEqual(state.localSources, []);
  gate.resolve();
  const chosen = await explicit;
  assert.deepEqual(chosen.tools, [...SUGGESTED_TOOLS, "minimax"]);
  for (const tool of ["pi", "grok"]) {
    assert.ok(LOCAL_TOOLS.includes(tool));
    assert.throws(() => connect(chosen.token, [tool]), invalid);
    assert.ok(!reads.some(input => input.tool === tool));
  }
  assert.notEqual(chosen.token, automatic.token);
  assert.equal((await suggest({ includeMiniMax: false })).token, automatic.token);
  assert.equal((await suggest({ includeMiniMax: true })).token, chosen.token);
  assert.ok(reads.every(r => r.matchOnly && r.directory === directory));
  const { matches } = await controller.commands["source.matches"]({ targets: [target] });
  assert.deepEqual(matches, [{ ...target, tools: SUGGESTED_TOOLS }]);
  assert.equal(reads.filter(r => r.tool === "minimax").length, 1);
  connect(chosen.token, ["opencode", "minimax"]);
  connect(chosen.token, ["opencode", "minimax"]);
  assert.deepEqual(state.localSources, ["opencode", "minimax"].map(tool => ({ ...target, tool, ignored: [] })));
  assert.deepEqual(state.tasks, []);
  controller.clearCaches();
  assert.throws(() => connect(chosen.token, ["codex"]), stale);
});

test("Mini App combines six sources without granting them or exposing ancestor paths, IDs or transcript text", async t => {
  const { read } = syntheticIndexes(t);
  const inputs = [];
  const { invoke, state, api } = picker(async input => {
    inputs.push(input);
    if (input.tool !== "dsh") return read(input);
    assert.equal(input.dshHome, path.resolve("sample-home"));
    assert.ok(!input.includeUngrouped);
    return input.discover ? { directories: [{ directory, at: stamp }] } :
      { rows: [{ tool: "dsh", directory, nativeId: ids[0], at: stamp, incarnation: stamp - 1, title: "Example" }] };
  });
  const catalog = await invoke("folders", { tools });
  assert.ok(inputs.every(input => input.discover && input.page.titlesOnly && !input.page.allTime));
  assert.deepEqual(catalog.errors, []);
  assert.equal(catalog.folders.length, 1);
  const [folder] = catalog.folders;
  assert.deepEqual(folder.tools, tools);
  assert.equal(folder.name, path.basename(directory));
  assert.equal(state.tasks.length, 0);
  const page = await invoke("sessions", { token: folder.token });
  assert.equal(page.rows.length, 11);
  for (const secret of [privateText, directory, ...ids]) assert.ok(!JSON.stringify([catalog, page]).includes(secret));
  const saved = new Set();
  for (const tool of tools) {
    const entry = page.rows.find(item => item.tool === tool);
    assert.ok(entry);
    assert.equal(api.transcriptSelection(entry).row.tool, tool);
    const task = await invoke("create", { token: entry.token, title: "Human choice" });
    assert.equal((await invoke("create", { token: entry.token, title: "Human choice" })).id, task.id);
    saved.add(task.id);
  }
  assert.equal(saved.size, tools.length);
  assert.ok((await invoke("sessions", { token: folder.token })).rows.filter(r => r.taskId).length === tools.length);
});

test("merge shared folders before paging, distinguish lookalikes, keep filtered requests and single-tool tokens scoped", async () => {
  const peer = path.resolve("/second", path.basename(directory));
  const folders = Array.from({ length: 103 }, (_, i) => ({ directory: path.resolve("/other", "item-" + i), at: 2000 - i }));
  const source = { codex: [{ directory, at: 3000 }, { directory: peer, at: 2900 }],
    claude: [...folders, { directory, at: 1 }] };
  const reads = [];
  const { invoke } = picker(async input => {
    const { tool, page } = input;
    reads.push(input);
    if (!input.discover) return { rows: [] };
    assert.equal(page.query, "demo");
    assert.equal(page.allTime, true);
    const items = source[tool];
    return { directories: items.slice(page.offset, page.offset + SOURCE_LIMIT), more: page.offset + SOURCE_LIMIT < items.length };
  });
  const all = [];
  let more = true;
  while (more) {
    const result = await invoke("folders", { tools: ["codex", "claude"], offset: all.length, query: " demo ", allTime: true });
    more = result.more;
    all.push(...result.folders);
    if (more) assert.equal(result.folders.length, SOURCE_LIMIT);
  }
  assert.equal(all.length, 105);
  assert.equal(new Set(all.map(item => item.name)).size, all.length);
  assert.deepEqual(all[0].tools, ["codex", "claude"]);
  assert.deepEqual(all[1].tools, ["codex"]);
  assert.equal(all[0].at, 3000);
  await invoke("sessions", { token: all[1].token });
  assert.deepEqual(reads.filter(input => !input.discover).map(input => [input.tool, input.directory]), [["codex", peer]]);
});

test("global session pagination is lossless and retains each native page for stale-write checks", async () => {
  const records = Array.from({ length: 131 }, (_, i) => ({
    directory, at: 5000 - Math.floor(i / 2), nativeId: "private-" + i, title: "Work " + i,
    tool: i % 5 ? "codex" : "opencode",
  }));
  const views = [];
  const { invoke, api, state } = picker(async input => {
    if (input.discover) return { directories: [{ directory, at: 20 }] };
    const { page, tool } = input;
    views.push([tool, page.offset, page.query, page.allTime]);
    const rows = records.filter(row => row.tool === tool && row.title.toLowerCase().includes(page.query.toLowerCase()));
    return { rows: rows.slice(page.offset, page.offset + SOURCE_LIMIT), more: page.offset + SOURCE_LIMIT < rows.length };
  });
  const { token } = (await invoke("folders", { tools: ["opencode", "codex"] })).folders[0];
  const all = [];
  for (const offset of [0, 50, 100]) {
    const page = await invoke("sessions", { token, offset, query: "Work", allTime: true });
    all.push(...page.rows);
    assert.equal(page.more, offset < 100);
  }
  assert.deepEqual(new Set(all.map(item => item.title)), new Set(records.map(item => item.title)));
  assert.equal(all.length, records.length);
  assert.ok(all.every((item, i) => !i || item.at <= all[i - 1].at));
  assert.ok(views.every(([, , term, allTime]) => term === "Work" && allTime));
  const chosen = all.find(item => item.title === "Work 124");
  const selection = api.transcriptSelection(chosen);
  assert.equal(selection.input.page.offset, 50);
  assert.equal(selection.row.nativeId, "private-124");
  records[124].title = "Replaced";
  await assert.rejects(invoke("create", { token: chosen.token, title: "Work" }), stale);
  assert.deepEqual(views.at(-1), ["codex", 50, "Work", true]);
  assert.deepEqual(state.tasks, []);
});

test("large SQLite catalogs batch only folder metadata, keep title pages small and never load the next page early", async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kanban-batch-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, ".local/share/opencode/opencode.db");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    db.exec("CREATE TABLE session(id,title,directory,parent_id,time_archived,time_updated); BEGIN");
    const add = db.prepare("INSERT INTO session VALUES(?,?,?,NULL,NULL,?)");
    for (let i = 0; i <= 1000; i++) add.run("folder-" + i, "Note", path.join(directory, "project-" + i), stamp - i);
    for (let i = 0; i < 50; i++) add.run("entry-" + i, "Entry " + i, path.join(directory, "project-1000"), stamp - 1001 - i);
    db.exec("COMMIT");
  } finally { db.close(); }
  const reads = [];
  const { invoke } = picker(async input => {
    const result = await readLocalIndex(input, { home, env: {}, now: stamp });
    reads.push([input.page.offset, (result.directories || result.rows).length]);
    return result;
  });
  const single = await invoke("folders", { tool: "opencode" });
  assert.equal(single.more, true);
  assert.equal(single.folders.length, SOURCE_LIMIT);
  const last = await invoke("folders", { tools: ["opencode"], offset: 1000 });
  assert.deepEqual(last.folders.map(f => f.name), ["project-1000"]);
  assert.deepEqual(last.errors, []);
  assert.equal(last.more, false);
  assert.deepEqual(reads, [[0, 50], [0, 1000], [1000, 1]]);
  reads.length = 0;
  const { token } = last.folders[0];
  const page = await invoke("sessions", { token });
  assert.equal(page.more, true);
  assert.equal(page.rows.length, SOURCE_LIMIT);
  assert.deepEqual(reads, [[0, 50]]);
  const tail = await invoke("sessions", { token, offset: 50 });
  assert.equal(tail.more, false);
  assert.deepEqual(tail.rows.map(r => r.title), ["Entry 49"]);

  const controller = createLocalSourceController({ getState: () => ({ localSources: [] }), isStopped: () => false,
    localPreview: async input => {
      if (input.tool === "opencode") return readLocalIndex(input, { home, env: {}, now: stamp });
      return { directories: [{ directory: path.join(directory, "project-1000"), at: stamp + 1, privateText }] };
    } });
  const dsh = controller.commands["source.directories"];
  const tools = ["codex", "opencode"];
  const catalog = await dsh({ tools });
  assert.deepEqual(catalog.directories[0], { directory: path.join(directory, "project-1000"), at: stamp + 1, tools });
  assert.equal(catalog.more, true);
  assert.equal(catalog.directories.length, SOURCE_LIMIT);
  const lastBatch = await dsh({ tools, offset: 1000 });
  assert.deepEqual(lastBatch.directories.map(d => d.directory), [path.join(directory, "project-999")]);
  assert.equal(lastBatch.more, false);
  const search = await dsh({ tools: ["opencode"], query: "  ProJECT-1000 " });
  assert.deepEqual(search.directories, [{ directory: path.join(directory, "project-1000"), at: stamp - 1000, tools: ["opencode"] }]);
  for (const bad of [{ query: 4 }, { query: "a".repeat(161) }, { offset: 1 }, { offset: -50 }, { offset: 1_000_050 }]) {
    await assert.rejects(dsh({ tools, ...bad }), invalid);
  }
});

test("a shared folder costs one token across all tools and only visible rows consume the ten-page pools", async () => {
  const count = 10 * SOURCE_LIMIT;
  const folders = Array.from({ length: count }, (_, i) => ({ directory: path.join(directory, "entry-" + i), at: stamp - i }));
  const { invoke, api } = picker(async input => {
    if (input.discover) return { directories: folders };
    const { offset } = input.page;
    const rows = Array.from({ length: SOURCE_LIMIT }, (_, i) => ({ directory: input.directory, tool: input.tool,
      nativeId: "session-" + (offset + i), at: stamp - (offset + i), title: "Note", incarnation: stamp - 1 }));
    return { rows, more: offset + SOURCE_LIMIT < count };
  });
  let token, selected;
  for (let offset = 0; offset < count; offset += SOURCE_LIMIT) {
    const result = await invoke("folders", { tools, offset });
    token ??= result.folders[0].token;
    assert.equal(result.folders.length, SOURCE_LIMIT);
  }
  for (let offset = 0; offset < count; offset += SOURCE_LIMIT) {
    const page = await invoke("sessions", { token, offset });
    selected ??= page.rows[0];
    assert.equal(page.rows.length, SOURCE_LIMIT);
  }
  assert.equal(api.transcriptSelection(selected).row.nativeId, "session-0");
});

test("bulk discovery limits concurrency, keeps partial results, and does not leak error details", async () => {
  let active = 0, peak = 0;
  const { invoke } = picker(async ({ tool, discover }) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    if (tool === "workbuddy") throw new Error("accounts");
    if (tool === "antigravity") throw new Error("missing");
    if (tool === "dsh") throw new Error("cannot open " + directory);
    if (discover) return { directories: [{ directory, at: 50 }], warning: tool === "claude" };
    if (tool === "codex") throw new Error("locked");
    return { rows: [{ directory, tool, title: "Task", at: 2, nativeId: tool }] };
  });
  const catalog = await invoke("folders", { tools });
  assert.equal(peak, 2);
  assert.equal(catalog.warning, true);
  assert.deepEqual(catalog.errors.map(e => e.tool), ["dsh", "workbuddy"]);
  assert.ok(!JSON.stringify(catalog).includes(directory));
  const page = await invoke("sessions", { token: catalog.folders[0].token });
  assert.deepEqual(page.errors.map(e => e.tool), ["codex"]);
  assert.deepEqual(page.rows.map(row => row.tool), ["opencode", "claude"]);
});

test("bulk discovery rejects unrequested scopes before reading and retires queued work on reset", async () => {
  let reads = 0;
  const { invoke, api } = picker(async (input, { signal }) => {
    reads++;
    return new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  for (const input of [{ tools: [] }, { tools: ["dsh","dsh"] }, { tools: ["minimax"] }, { tools: ["unknown"] },
    { tools, tool: "dsh" }, { tools, includeUngrouped: true }, { tools, catalog: true }, { tools, offset: 1 },
    { tools, directory }, { tools, home: directory }, { tools, allTime: 1 }]) {
    await assert.rejects(invoke("folders", input), invalid);
  }
  assert.equal(reads, 0);
  const pending = invoke("folders", { tools });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 2);
  await assert.rejects(invoke("folders", { tools }), stale);
  api.clear();
  await assert.rejects(pending, stale);
  assert.equal(reads, 2);
});
