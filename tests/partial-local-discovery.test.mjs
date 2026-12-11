import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readLocalIndex } from "../server/local-sources.mjs";
import { createLocalSourceController } from "../server/local-source-commands.mjs";

const now = Date.UTC(2026, 10, 20);
const slug = p => p.replace(/[^a-zA-Z0-9]/g, "-");

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-partial-discovery-"));
  t.after(() => fs.rmSync(home, {recursive:true, force:true}));
  const root = path.join(home, ".claude", "projects");
  const dir = path.join(home, "work", "notes"), other = path.join(home, "work", "other");
  const folder = d => path.join(root, slug(d));
  function put(d, title) {
    const id = randomUUID(), file = path.join(folder(d), id + ".jsonl");
    fs.mkdirSync(folder(d), {recursive:true});
    fs.writeFileSync(file, JSON.stringify({sessionId:id, cwd:d, type:"custom-title", customTitle:title}));
    fs.utimesSync(file, new Date(now), new Date(now));
    return {id, file};
  }
  const locked = new Set(), hit = [];
  for (const method of ["readdirSync", "openSync", "accessSync"]) {
    const original = fs[method];
    t.mock.method(fs, method, (name, ...args) => {
      if (locked.has(name)) {
        hit.push([method, name]);
        throw Object.assign(new Error("private-fixture-path " + name), {code:"EACCES"});
      }
      return original(name, ...args);
    });
  }
  const raw = input => readLocalIndex({tool:"claude", ...input}, {home, env:{}, now});
  const localPreview = async input => {
    if (input.tool !== "claude") return {directories:[]};
    try { return await raw(input); }
    catch (e) { if (e.code === "EACCES") throw new Error("permission"); throw e; }
  };
  return {home, root, dir, other, folder, put, locked, hit, raw, localPreview};
}

test("one inaccessible Claude folder cannot erase verified sibling matches or masquerade as a complete discovery", async t => {
  const f = fixture(t);
  f.put(f.dir, "Readable"); f.put(f.other, "Protected");
  const fileOnly = path.join(f.home, "work", "restricted-file");
  const denied = f.put(fileOnly, "Absent from results");
  f.locked.add(f.folder(f.other)); f.locked.add(denied.file);
  const dirs = [f.other, fileOnly, f.dir];
  const state = {localSources:[]};
  const workspaces = dirs.map((directory, i) => ({id:"w"+i, path:directory}));
  const controller = createLocalSourceController({getState:()=>state, isStopped:()=>false,
    localPreview:f.localPreview, workspaceFromPayload:({workspaceId}) => workspaces.find(w => w.id === workspaceId)});
  const checkIssues = result => {
    assert.equal(result.errors.length, 1);
    assert.deepEqual(Object.keys(result.errors[0]).sort(), ["error","tool"]); assert.equal(result.errors[0].tool, "claude");
    assert.equal(typeof result.errors[0].error,"string"); assert.ok(result.errors[0].error);
    assert.doesNotMatch(JSON.stringify(result.errors), /private-fixture-path|sk-partial-discovery|\.jsonl/);
  };
  const matches = await controller.commands["source.matches"]({targets:workspaces.map(w => ({scope:"ws:"+w.id, directory:w.path}))});
  assert.deepEqual(matches.matches, [{scope:"ws:w2", directory:f.dir, tools:["claude"]}]);
  checkIssues(matches);
  for (const payload of [{tools:["claude","opencode"]}, {tool:"claude"}]) {
    const result = await controller.commands["source.directories"](payload);
    assert.deepEqual(result.directories.map(d=>d.directory), [f.dir]); assert.equal(result.more,false);
    checkIssues(result);
  }
  assert.equal(state.localSources.length,0);
  await assert.rejects(f.localPreview({tool:"claude", directory:f.other, matchOnly:true}), /permission/);
  await assert.rejects(f.localPreview({tool:"claude", directory:fileOnly}), /permission/);
  await assert.rejects(f.localPreview({tool:"claude", directory:fileOnly, ids:[denied.id]}), /permission/);
  await assert.rejects(f.localPreview({tool:"claude", directory:fileOnly, importSince:now-1, page:{filter:"new"}}), /permission/);
  f.locked.clear();
  assert.deepEqual((await f.raw({matchDirectories:dirs})).directories.sort(), [...dirs].sort());
  f.locked.add(f.root);
  await assert.rejects(f.localPreview({tool:"claude", matchDirectories:dirs}), /permission/);
  await assert.rejects(f.localPreview({tool:"claude", discover:true}), /permission/);
});

test("a protected linked Claude file leaves its card alone without suppressing independent granted intake; a locked folder still stops both", async t => {
  t.mock.method(Date,"now",()=>now);
  const f = fixture(t), a = f.put(f.dir,"Kept"), b = f.put(f.dir,"Updated"), c = f.put(f.dir,"New");
  f.locked.add(a.file);
  const key = {scope:"project:board", tool:"claude", directory:f.dir, ignored:[], autoRefresh:true};
  const ref = id => ({tool:"claude", directory:f.dir, nativeId:id, title:"Original", at:now-10});
  const task = {id:"card", title:"My card", projectId:"board", externalRefs:[ref(a.id),ref(b.id)]};
  const state = {settings:{}, projects:[{id:"board"}], tasks:[task], recovery:[], localSources:[key]};
  let seq = 0;
  const reads = [];
  const controller = createLocalSourceController({getState:()=>state, isStopped:()=>false, isStateWriteBlocked:()=>false,
    projectAssignment:()=> "board", commitState:fn=>fn(), touchTask(){},
    createTask(props,{fromSource}) { assert.equal(fromSource,true); const t={id:"new-"+ (++seq),...props}; state.tasks.push(t); return t; },
    async localPreview(input) { reads.push(input.ids ? "linked" : "intake"); return f.localPreview(input); }});
  const issue = [{tool:"claude",status:"failed",reason:"entry-permission",count:1}];
  // Metadata-only consent does not grant intake, even on a partial read.
  let scan = await controller.refreshConnectedForScan();
  assert.deepEqual(reads, ["linked"]); assert.deepEqual(scan.issues,issue);
  assert.deepEqual(task.externalRefs.map(r=>r.title), ["Original","Updated"]);
  assert.deepEqual(scan.updated, ["card"]); assert.equal(state.tasks.length,1);
  const payload = {...key,enabled:true}, receipt=controller.commands["source.autoImport"](payload);
  controller.onCommandSettled("source.autoImport",payload,receipt._key);
  const since = key.autoImportSince;
  reads.length=0; f.hit.length=0;
  scan=await controller.refreshConnectedForScan();
  assert.deepEqual(reads, ["linked","intake"]); assert.deepEqual(scan.issues,issue);
  assert.deepEqual(scan.created, ["new-1"]); assert.deepEqual(state.tasks[1].externalRefs.map(r=>r.nativeId), [c.id]);
  assert.deepEqual(f.hit,[["openSync",a.file]], "the newly authorized independent intake never opens a previously linked denied transcript again");
  assert.equal(key.autoImportSince,since); assert.equal(task.title,"My card");
  await controller.refreshNextSource(); assert.equal(reads.length,2,"automatic retries back off after the partial permission failure");
  f.locked.clear(); reads.length=0;
  assert.deepEqual((await controller.refreshConnectedForScan()).issues,[]);
  assert.deepEqual(task.externalRefs.map(r=>r.title), ["Kept","Updated"]); assert.equal(state.tasks.length,2);
  f.locked.add(f.folder(f.dir)); reads.length=0;
  assert.deepEqual((await controller.refreshConnectedForScan()).issues,[{...issue[0], reason:"permission"}]);
  assert.deepEqual(reads,["linked"], "do not re-open a wholly inaccessible directory or advance intake");
});
