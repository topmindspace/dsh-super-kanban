import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readLocalIndex } from "../server/local-sources.mjs";
import { createLocalSourceController } from "../server/local-source-commands.mjs";

const directory = path.resolve("/r36/synthetic-project");
const stamp = Date.UTC(2026, 11, 1);
const native = n => n.toString(16).padStart(8,"0") + "-1111-4111-8111-111111111111";

// Count opens, not elapsed time: CI speed and the machine's agent profiles do not matter.
test("Claude filters owned/ignored native IDs before opening JSONL, including intake and filtered search", async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-r36-claude-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, ".claude", "projects", directory.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(dir, { recursive: true });
  const all = Array.from({length: 61}, (_, i) => native(i + 1));
  for (const id of all) {
    const file = path.join(dir, id + ".jsonl");
    fs.writeFileSync(file, JSON.stringify({sessionId: id, cwd: directory, type: "custom-title", customTitle: "Widget " + id}) + "\n");
    fs.utimesSync(file, new Date(stamp), new Date(stamp));
  }
  const opened = [], open = fs.openSync;
  t.mock.method(fs, "openSync", (file, ...args) => {
    if (typeof file === "string" && path.dirname(file) === dir) opened.push(path.basename(file, ".jsonl"));
    return open(file, ...args);
  });
  const read = (opts) => readLocalIndex({tool: "claude", directory, ...opts}, { home, env: {}, now: stamp });
  const owned = all.slice(0,30), ignored = all.slice(30,-1), fresh = all.at(-1);
  for (const opts of [
    {importSince: stamp-1, page: {filter:"new", owned: [...owned,...ignored]}},
    {page: {filter:"new", owned, ignored, query:"Widget"}},
    {page: {filter:"linked", owned:[fresh], ignored, query:"Widget"}},
  ]) {
    opened.length = 0;
    assert.deepEqual((await read(opts)).rows.map(r => r.nativeId), [fresh]);
    assert.deepEqual(opened, [fresh], "only eligible transcript metadata may be opened");
  }
  // An explicit direct lookup still reads verified ownership in exactly the authorized directory.
  opened.length = 0;
  assert.deepEqual((await read({ids:[owned[0]]})).rows.map(r => r.nativeId), [owned[0]]);
  assert.deepEqual(opened, [owned[0]]);
});

test("a late title belongs only to the exact source placeholder, never to another linked session or a user's card", async () => {
  const scope = "project:demo", tool = "claude", key = { scope, tool, directory, ignored: [], autoRefresh: true };
  const ref = (n, title) => ({tool, directory, nativeId: native(n), title: title || "Claude Code · " + native(n).slice(0,8), at: stamp});
  const a = ref(1), b = ref(2), c = ref(3), d = ref(4), e = ref(5), primary = ref(6), foreignTitle = ref(7, "Claude Code · deadbeef");
  const card = (id, sourceRefs, props = {}) => ({
    id, projectId:"demo", title:sourceRefs[0].title, externalRefs:sourceRefs, status:"done", progress:100, completionBasis:"user", lockedFields:["status"], ...props,
  });
  const cards = [
    card("merge",[a,b]), card("human",[c],{hasDshSource:true}), card("locked",[d],{lockedFields:["status","title"]}),
    card("manually-renamed",[e],{title:a.title}), card("right-source",[primary]), card("lookalike",[foreignTitle]),
  ];
  const state = {settings:{}, projects:[{id:"demo"}], tasks:cards, localSources:[key]};
  const updates = [b,c,d,e,primary,foreignTitle].map(r => ({...r, title:"Updated " + r.nativeId, at:stamp+1}));
  const controller = createLocalSourceController({
    getState:()=>state, isStopped:()=>false, isStateWriteBlocked:()=>false, projectAssignment:()=> "demo",
    localPreview:async ({ids}) => { assert.ok(ids); return {rows:updates}; },
    commitState:fn=>fn(), touchTask() {},
  });
  const result = await controller.refreshConnectedForScan();
  assert.deepEqual(result.issues, []);
  assert.deepEqual(cards.map(c => c.title), [a.title, "Claude Code · 00000003", "Claude Code · 00000004",
    a.title, "Updated " + native(6), "Claude Code · deadbeef"]);
  for (const c of cards) {
    assert.equal(c.status,"done"); assert.equal(c.progress,100); assert.equal(c.completionBasis,"user"); assert.ok(c.lockedFields.includes("status"));
    assert.ok(c.externalRefs.some(r => r.at === stamp + 1));
  }
});

function previewFixture(read) {
  const key = { scope:"project:demo", tool:"claude", directory, ignored:[], autoRefresh:true };
  const source = (id, title, at = stamp) => ({tool:key.tool, directory, nativeId:id, title, at});
  const card = (id, archived = false) => ({id, projectId:"demo", archived, title:"Human title", externalRefs:[source(id,"Initial")]});
  const state = {settings:{}, projects:[{id:"demo"}], tasks:[card("active"),card("archived",true)], localSources:[key]};
  const c = createLocalSourceController({
    getState:()=>state, isStopped:()=>false, isStateWriteBlocked:()=>false, projectAssignment:()=>"demo",
    localPreview:async args => read(args, source), commitState:fn=>fn(), touchTask() {},
  });
  const preview = () => c.commands["source.preview"]({...key, existingOnly:true});
  function pause(paused) {
    const payload = {...key,paused};
    c.onCommandSettled("source.pause",payload,c.commands["source.pause"](payload)._key);
  }
  return {state, c, preview, pause};
}

test("opening recent external sessions cannot postpone a due linked-ID refresh or erase its retry status", async t => {
  let clock = stamp, broken = false;
  t.mock.method(Date, "now", () => clock);
  const reads = [];
  const f = previewFixture((args, ref) => {
    if (!args.ids) return { rows:[ref("newest","In first page",clock)] };
    reads.push([...args.ids]);
    if (broken) throw new Error("locked");
    return { rows: [ref("active","Linked outside first page",clock)] };
  });
  await f.c.refreshNextSource();
  const success = f.c.metadataSources()[0].sync;
  clock += 299999; await f.preview();
  assert.deepEqual(f.c.metadataSources()[0].sync, success, "a first-page preview is not a linked-ID refresh");
  clock++; broken = true; await f.c.refreshNextSource();
  const failed = f.c.metadataSources()[0].sync;
  assert.ok(failed.error); assert.equal(failed.next, clock+900000);
  clock += 300000; await f.preview();
  assert.deepEqual(f.c.metadataSources()[0].sync,failed, "browsing does not turn a failed sync green");
  await f.c.refreshNextSource(); assert.equal(reads.length,2);
  clock = failed.next; broken = false; await f.c.refreshNextSource();
  assert.deepEqual(reads, [["active"],["active"],["active"]]);
});

test("a paused connection stays manually browsable without updating cards, even across a pause/resume race; archives stay frozen", async () => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let hold = true;
  const f = previewFixture(async (_args, ref) => {
    if (hold) { entered.resolve(); await release.promise; }
    return { rows:[ref("active","Updated",stamp+1),ref("archived","Updated archive",stamp+1)] };
  });
  const titles = () => f.state.tasks.map(t => t.externalRefs[0].title);
  const inFlight = f.preview(); await entered.promise; f.pause(true); f.pause(false); hold = false; release.resolve();
  assert.equal((await inFlight).rows.length,2);
  assert.deepEqual(titles(),["Initial","Initial"]);
  f.pause(true); assert.equal((await f.preview()).rows.length,2);
  assert.deepEqual(titles(),["Initial","Initial"]);
  f.pause(false); await f.preview();
  assert.deepEqual(titles(),["Updated","Initial"]);
});
