import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { createLocalSourceController } from "../server/local-source-commands.mjs";
import { readLocalIndex } from "../server/local-sources.mjs";
import { createKanbanService } from "../server/service.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { normalizeConnections, importStart } from "../server/source-records.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

// All times, native IDs and registries in these tests are fabricated. The
// fixture injects a metadata-only reader; no real agent is launched or opened.
const now = Date.UTC(2026, 10, 24, 3), day = 86400000;
const p1 = "p_" + crypto.randomUUID(), p2 = "p_" + crypto.randomUUID();
const scope = "project:" + p1, scope2 = "project:" + p2, directory = path.resolve(os.tmpdir(), "synthetic-intake");
const src = (tool = "opencode", extra = {}) => ({ scope, directory, tool, ignored: [], ...extra });
const row = (key, id, at = now + 1, extra = {}) => ({ tool: key.tool, directory: key.directory, nativeId: id, title: id, at, ...extra });
const grant = (at = now) => ({ autoImport: true, autoImportSince: at });
const tick = () => new Promise(setImmediate);
async function eventually(fn) {
  const end = performance.now() + 10000;
  while (performance.now() < end) { const value = await fn(); if (value) return value; await tick(); }
  assert.fail("synthetic scan did not settle");
}
function board(t, connections, read, prep) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now });
  const f = cardFixture({ createStore, createEmptyState, createKanbanService: opts => createKanbanService({ ...opts, localPreview: read }) },
    0, state => {
      state.projects = [{ id: p1, name: "A" }, { id: p2, name: "B" }];
      state.localSources = connections;
      prep?.(state);
    });
  t.after(f.dispose);
  async function command(op, payload) {
    const r = await f.command(op, payload);
    assert.equal(r.status, 200, op + ": " + JSON.stringify(r.data));
    return r.data.data;
  }
  async function manual() {
    t.mock.timers.tick(1);
    const start = await command("scan.start", { mode: "incremental" });
    return eventually(async () => {
      const { data } = await f.board();
      return data.scan.startedAt === start.startedAt && data.scan.state !== "running" && data;
    });
  }
  return { ...f, command, rawCommand: f.command, manual };
}

for (const archived of ["true", null, true, false, undefined]) {
  test("source polling requires an intact project archive flag: " + JSON.stringify(archived), async t => {
    const key = src(), calls = [];
    const f = board(t, [key], input => { calls.push(input.tool); return { rows: [row(key, "poster")] }; });
    await f.command("source.autoImport", { ...key, enabled: true });
    await f.command("project.update", { id: p1, patch: { archived: true } });
    const raw = f.disk();
    assert.equal(raw.settings.autoScan, false);
    assert.equal(raw.projects[0].archived, true);
    raw.projects[0].archived = archived;
    const bytes = Buffer.from(JSON.stringify(raw));
    fs.writeFileSync(f.stateFile, bytes);
    f.restart();
    t.mock.timers.tick(5000);
    await tick();
    // This project was just archived by the service. Removing the field
    // from this complete record cannot authorize the reader to run again.
    const damaged = typeof archived !== "boolean";
    const read = () => createStore({ dshHome: f.home }).readBackup(JSON.parse(bytes), { native: true });
    if (!damaged && !archived) {
      await eventually(async () => (await f.board()).data.tasks.length === 1);
      assert.deepEqual(calls, [key.tool]);
    } else {
      assert.deepEqual(calls, []);
      assert.equal((await f.board()).data.tasks.length, 0);
    }
    if (!damaged) return assert.doesNotThrow(read);
    assert.throws(read);
    assert.equal((await f.board()).data.storage.recoveryRequired, "partial");
    const dir = path.join(path.dirname(f.stateFile), "backups");
    assert.ok(fs.readdirSync(dir).some(name => fs.readFileSync(path.join(dir, name)).equals(bytes)));
    f.restart();
    t.mock.timers.tick(5000);
    await tick();
    assert.deepEqual(calls, []);
  });
}

test("one explicit grant survives restart; separate refresh never admits a new ID; created cards have truthful provenance and scan counts", async t => {
  const a = src(), calls = [];
  const f = board(t, [a, src("claude", { autoRefresh: true })], input => {
    calls.push(structuredClone(input));
    if (input.ids) return { rows: [] };
    const rows = [row(a,"before",now - 1), row(a,"future",now + day), row(a,"valid",now + 1, { body:"never persist" }),
      row(a,"valid",now + 1), row(a,"elsewhere",now + 1,{ directory:path.join(directory,"other") }),
      row(a,"other-tool",now + 1,{ tool:"claude" })];
    if (Date.now() > now + 1000) rows.push(row(a,"later",Date.now() - 1));
    return { rows };
  });
  assert.equal((await f.board()).data.capabilities.sourceAutoImport, true);
  await f.command("source.autoRefresh", { ...a, enabled:true });
  let state = await f.manual();
  assert.equal(state.tasks.length, 0); assert.equal(calls.length, 0);
  const started = Date.now();
  await f.command("source.autoImport", { ...a, enabled:true });
  t.mock.timers.tick(1);
  await f.command("source.autoImport", { ...a, enabled:true });
  assert.equal(f.disk().localSources[0].autoImportSince, started);
  state = await f.manual();
  assert.deepEqual(state.tasks.map(t => t.title), ["valid"]);
  const card = state.tasks[0];
  assert.equal(card.status, "backlog"); assert.equal(card.ai, null); assert.equal(card.projectId,p1);
  assert.equal(card.progress, null); assert.equal(card.workspaceId,null); assert.equal(card.sessions.length,0);
  assert.equal(card.creationSource, "local-tool"); assert.equal(card.history[0].engine, undefined);
  assert.equal(card.history[0].by,"source"); assert.equal(state.scan.aiCalls,0);
  assert.equal(state.scan.newTasks,1); assert.equal(state.scan.updatedTasks,0);
  const detail = await f.command("scan.details",{ startedAt:state.scan.startedAt });
  assert.deepEqual(detail.createdIds,[card.id]); assert.deepEqual(detail.updatedIds,[]);
  assert.equal(calls.length,1); assert.equal(calls[0].importSince,started);
  assert.equal(calls[0].page.filter,"new"); assert.doesNotMatch(JSON.stringify(card),/never persist/);
  f.restart(); t.mock.timers.tick(5000); // Standalone intake also works when native board autoscan is off.
  await eventually(async () => (await f.board()).data.tasks.length === 2);
  assert.deepEqual(f.disk().tasks.map(t => t.title),["valid","later"]);
  assert.deepEqual(calls.at(-1).page.owned,["valid"]);
  assert.equal(f.disk().localSources[0].autoImportSince,started);
  assert.equal(f.disk().localSources[1].autoImport,undefined);
});

test("mixed first connections change only newly added tools; backup restore intersects grant, its time floor and pause", async t => {
  const a = src(), f = board(t,[a], ({ matchOnly }) => matchOnly ? {matched:true}:{rows:[]});
  await f.command("source.preview",{scope,directory,tools:["opencode","claude"],autoRefresh:true,autoImport:true});
  assert.equal(f.disk().localSources.find(c=>c.tool==="opencode").autoImport,undefined);
  const b = f.disk().localSources.find(c=>c.tool==="claude");
  assert.equal(b.autoRefresh,true); assert.equal(b.autoImportSince,now);
  const suggestion = await f.command("source.suggest",{scope,directory});
  await f.command("source.connectSuggested",{token:suggestion.token,tools:["workbuddy"],autoImport:true});
  assert.equal(f.disk().localSources.find(c=>c.tool==="workbuddy").autoImportSince,now);
  const backup = {state:f.disk()};
  for (const c of backup.state.localSources) Object.assign(c,grant(now-day));
  await f.command("source.pause",{...b,paused:true});
  await f.command("source.autoImport",{...src("workbuddy"),enabled:false});
  t.mock.timers.tick(2);
  await f.command("source.autoImport",{...b,enabled:false});
  await f.command("source.autoImport",{...b,enabled:true});
  const preview=await f.command("backup.preview",{backup});
  await f.command("backup.restore",{backup,...preview});
  const restored=f.disk().localSources;
  assert.equal(restored.find(c=>c.tool==="claude").paused,true);
  assert.equal(restored.find(c=>c.tool==="claude").autoImportSince,now+2);
  assert.equal(restored.find(c=>c.tool==="opencode").autoImport,undefined);
  assert.equal(restored.find(c=>c.tool==="workbuddy").autoImport,undefined);
  assert.equal(importStart(normalizeConnections([{...a,autoImport:true}])[0]),0);
});

test("archive, delete, unlink and backup cannot recreate source refs without a manual action", async t => {
  const a=src(), ids=["archived","deleted","unlinked","ignored"];
  const f=board(t,[{...a,...grant(),ignored:["ignored"]}],input=>({
    rows:ids.filter(id=>!input.ids || input.ids.includes(id)).map(id=>row(a,id,Date.now())),
  }));
  let cards=(await f.manual()).tasks;
  assert.equal(cards.length,3);
  const original=cards.map(c=>[c.title,c.id]);
  const card=name=>cards.find(c=>c.title===name);
  await f.command("task.archive",{id:card("archived").id,archived:true});
  await f.command("task.delete",{id:card("deleted").id});
  await f.command("source.unlink",{id:card("unlinked").id,tool:a.tool,nativeId:"unlinked"});
  f.restart();
  const after=await f.manual(); assert.equal(after.scan.newTasks,0);
  assert.equal(after.tasks.length,2); assert.ok(after.tasks.find(c=>c.title==="archived").archived);
  assert.deepEqual(f.disk().externalImportExclusions.sort(),["opencode:deleted","opencode:unlinked"]);
  const backup={state:f.disk()}; delete backup.state.externalImportExclusions;
  const preview=await f.command("backup.preview",{backup}); await f.command("backup.restore",{backup,...preview});
  assert.deepEqual(f.disk().externalImportExclusions.sort(),["opencode:deleted","opencode:unlinked"]);
  const page=await f.command("source.list",{scope,directory,tool:a.tool}); // explicit re-link remains possible
  const target=after.tasks.find(c=>c.title==="unlinked");
  const live=(await f.board()).data.tasks.find(c=>c.id===target.id);
  await f.command("source.apply",{token:page.token,nativeId:"unlinked",action:"link",id:target.id,expectedUpdatedAt:live.updatedAt});
  const revived=await f.command("task.restore",{id:original.find(([title])=>title==="deleted")[1]});
  assert.equal(revived.externalRefs[0].nativeId,"deleted");
  assert.equal((await f.manual()).scan.newTasks,0);
});

for (const epoch of [false, true]) {
  test("a lost global list cannot recreate a real unlinked session, syncEpoch=" + epoch, async t => {
    const a = src("opencode", grant()), calls = [];
    const f = board(t, [a], input => {
      calls.push(input.tool);
      return { rows: [row(a, "unlinked", Date.now())] };
    });
    const [card] = (await f.manual()).tasks;
    await f.command("source.unlink", { id: card.id, tool: a.tool, nativeId: "unlinked" });
    const restart = async () => {
      calls.length = 0;
      f.restart();
      t.mock.timers.tick(5000);
      await tick();
      return eventually(async () => {
        const { data } = await f.board();
        return data.scan.state !== "running" && data;
      });
    };
    assert.deepEqual((await restart()).tasks.map(t => t.id), [card.id]);
    assert.deepEqual(calls, [a.tool]);
    const raw = f.disk();
    assert.deepEqual(raw.localSources[0].ignored, []);
    assert.deepEqual(raw.externalImportExclusions, ["opencode:unlinked"]);
    delete raw.externalImportExclusions;
    delete raw.pairEpoch;
    delete raw.syncEpoch;
    if (epoch) raw.syncEpoch = crypto.randomUUID();
    const review = await f.command("backup.preview", { backup: { state: raw } });
    const bytes = Buffer.from(JSON.stringify(raw));
    fs.writeFileSync(f.stateFile, bytes);
    for (let i = 0; i < 2; i++) {
      const view = await restart();
      assert.deepEqual({ calls, ids: view.tasks.map(t => t.id), grants: review.consent.autoImports },
        { calls: [], ids: [card.id], grants: 0 });
      assert.equal(view.storage.recoveryRequired, "partial");
      assert.equal(importStart(view.localSources[0]), 0);
      assert.deepEqual(fs.readFileSync(f.stateFile), bytes);
    }
  });
}

for (const field of ["ignored", "paused", "externalImportExclusions"]) {
  test("damaged source consent cannot import excluded sessions: " + field, async t => {
    const a = src(), b = src("claude", { ...grant(), autoRefresh: true });
    // Ignored IDs cover the same tool and directory across projects, even
    // when the project that excluded the ID has no intake grant of its own.
    const connections = [field === "ignored" ? a : { ...a, ...grant() }, b];
    if (field === "ignored") connections.push({ ...a, scope: scope2, ...grant() });
    const f = board(t, connections, input => ({
      rows: [input.tool === a.tool ? row(a, "skip", Date.now()) : row(b, "other", Date.now())],
    }));
    const raw = f.disk();
    if (field === "externalImportExclusions") raw.externalImportExclusions = { "opencode:skip": true };
    else raw.localSources[0][field] = field === "paused" ? "true" : { skip: true };
    const bytes = Buffer.from(JSON.stringify(raw));
    fs.writeFileSync(f.stateFile, bytes);
    f.restart();
    const scanned = await f.manual();
    const global = field === "externalImportExclusions";
    assert.deepEqual(scanned.tasks.map(card => card.title), global ? [] : ["other"]);
    assert.equal(scanned.storage.partialBackup, true);
    const dir = path.join(path.dirname(f.stateFile), "backups");
    assert.ok(fs.readdirSync(dir).some(name => fs.readFileSync(path.join(dir, name)).equals(bytes)));
    await f.command("task.create", { title: "Manual task" });
    f.restart();
    const saved = f.disk().localSources;
    assert.equal(saved[1].autoRefresh, true);
    assert.equal(Boolean(importStart(saved[1])), !global);
    for (const c of saved.filter(item => item.tool === a.tool)) {
      if (!global) assert.equal(c.paused, true);
      assert.equal(importStart(c), 0);
    }
    assert.equal((await f.manual()).scan.newTasks, 0);
  });
}

test("backup rejects broken source consent and still accepts omitted legacy fields", async t => {
  const f = board(t, [src()], () => ({ rows: [] }));
  const raw = f.disk();
  delete raw.externalImportExclusions;
  delete raw.localSources[0].ignored;
  const preview = state => f.rawCommand("backup.preview", { backup: { state } });
  for (const patch of [{ ignored: false }, { ignored: ["valid", 7] }, { paused: 1 }]) {
    const input = structuredClone(raw);
    Object.assign(input.localSources[0], patch);
    assert.equal((await preview(input)).status, 400);
  }
  for (const externalImportExclusions of [{}, ["opencode:valid", null]]) {
    assert.equal((await preview({ ...raw, externalImportExclusions })).status, 400);
  }
  assert.equal((await preview(raw)).status, 200);
  fs.writeFileSync(f.stateFile, JSON.stringify(raw));
  f.restart();
  const view = (await f.board()).data;
  assert.equal(view.storage.partialBackup, undefined);
  assert.equal(importStart(view.localSources[0]), 0);
  assert.equal(view.localSources[0].paused, undefined);
});

function controller(connections, read, registry = workspace => [workspace]) {
  const state={settings:{excludeWorkspaces:[]},projects:[{id:p1},{id:p2}],tasks:[],recovery:[],localSources:connections};
  let n=0;
  const workspace={id:"fixture",path:directory,included:true};
  const c=createLocalSourceController({getState:()=>state,isStopped:()=>false,isStateWriteBlocked:()=>false,
    boardWorkspaces:()=>registry(workspace),workspaceFromPayload:({workspaceId})=>registry(workspace)?.find(w=>w.id===workspaceId),
    projectAssignment(id){assert.ok(state.projects.some(p=>p.id===id&&!p.archived));},defaultProjectForWorkspace:()=>state.projects[0],
    touchTask(){},commitState:fn=>fn(),localPreview:read,
    createTask: (props,{fromSource})=>{ assert.equal(fromSource,true); const task={id:"task-"+ ++n,...props};state.tasks.push(task);return task; },
  });
  const setting=(op,key,patch)=>{const payload={...key,...patch}, result=c.commands[op](payload); c.onCommandSettled(op,payload,result._key);};
  return {c,state,setting,auto:()=>c.refreshConnectedForScan(null,undefined,{automatic:true}),
    manual:()=>c.refreshConnectedForScan(),workspace};
}

test("an unavailable registry cannot give a contested automatic import to the project", async t => {
  t.mock.method(Date, "now", () => now + 100);
  const project = src("opencode", grant()), workspace = { ...project, scope: "ws:fixture" };
  const calls = [];
  let unavailable = true;
  const f = controller([workspace, project], key => {
    calls.push(key.tool);
    return { rows: [row(key, "first")] };
  }, w => unavailable ? null : [w]);
  await f.auto();
  assert.deepEqual(calls, []);
  assert.deepEqual(f.state.tasks, []);
  assert.equal(f.c.metadataSources()[1].importConflict, true);
  unavailable = false;
  assert.ok(f.c.metadataSources().every(c => c.importConflict));
  f.setting("source.pause", project, { paused: true });
  await f.manual();
  assert.deepEqual(calls, ["opencode"]);
  assert.equal(f.state.tasks[0].workspaceId, "fixture");
});

test("conflicting scopes have no automatic winner; workspace grants cannot silently assign a later bound project",async t=>{
  t.mock.method(Date,"now",()=>now+100);
  const a=src("opencode",grant()), ws={...a,scope:"ws:fixture"}, b=src("claude",grant());
  const calls=[];
  const f=controller([ws,a,b], key=>{calls.push(key.tool);return {rows:[row(key,"open")]};});
  assert.deepEqual(f.c.metadataSources().map(c=>!!c.importConflict),[true,true,false]);
  await f.auto(); assert.deepEqual(calls,["claude"]); assert.deepEqual(f.state.tasks.map(x=>x.projectId),[p1]);
  f.setting("source.pause",a,{paused:true}); f.state.projects[0].workspaceId="fixture";
  assert.ok(f.c.metadataSources().every(c=>!c.importConflict));
  await f.manual(); assert.equal(f.state.tasks.find(t=>t.externalRefs[0].tool==="opencode").projectId,null);
  assert.equal(f.state.tasks.find(t=>t.externalRefs[0].tool==="opencode").workspaceId,"fixture");
  f.state.projects[0].archived=true; f.state.settings.excludeWorkspaces=["fixture"];
  const n=calls.length; await f.manual(); assert.equal(calls.length,n);
});

test("disable/re-enable of both in-flight and queued grants invalidates old authorization even within the same millisecond",async t=>{
  t.mock.method(Date,"now",()=>now+100);
  const a=src("opencode",grant()), b=src("claude",grant());
  const entered=Promise.withResolvers(), release=Promise.withResolvers(), calls=[];
  const f=controller([a,b], async key=>{ calls.push(key.tool);entered.resolve();await release.promise;return {rows:[row(key,"old",Date.now())]};});
  const pending=f.auto();await entered.promise;
  for(const key of [a,b]){f.setting("source.autoImport",key,{enabled:false});f.setting("source.autoImport",key,{enabled:true});}
  release.resolve(); await pending;
  assert.deepEqual(calls,["opencode"]);assert.equal(f.state.tasks.length,0);
  await f.c.refreshNextSource();assert.equal(f.state.tasks.length,1);assert.equal(calls.length,2);
});

test("cap is shared across tools per scan, deferred tools get a turn, races with manual claim/ignore never duplicate cards",async t=>{
  t.mock.method(Date,"now",()=>now+100);
  const a=src("opencode",grant()), b=src("claude",grant());
  const entered=Promise.withResolvers(),release=Promise.withResolvers(),calls=[];
  const f=controller([a,b],async key=>{
    calls.push(key.tool);
    if(!key.importSince)return {rows:[]};
    if(key.tool==="opencode"){entered.resolve();await release.promise;}
    const rows=key.tool==="opencode"?Array.from({length:20},(_,i)=>row(key,String(i))):[row(key,"other")];
    return {rows:rows.filter(r=>!key.page.owned.includes(r.nativeId))};
  });
  const pending=f.auto();await entered.promise;
  f.state.tasks.push({id:"manual",title:"Own",projectId:p2,externalRefs:[row(a,"0")]});a.ignored=["1"];
  release.resolve();const result=await pending;
  assert.equal(result.created.length,10);assert.deepEqual(calls,["opencode"]);
  assert.equal(f.state.tasks.filter(c=>c.externalRefs[0].nativeId==="0").length,1);
  assert.equal(f.state.tasks.some(c=>c.externalRefs[0].nativeId==="1"),false);
  await f.c.refreshNextSource();assert.deepEqual(calls,["opencode","claude"]);
  assert.equal(f.state.tasks.at(-1).externalRefs[0].nativeId,"other");
});

test("real temporary SQLite adapter filters before read: floor, seven-day horizon, future dates, ambiguous native directories",async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),"sk-r35-index-")); t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  function dbAt(rel,sql){const file=path.join(home,rel);fs.mkdirSync(path.dirname(file),{recursive:true});const db=new DatabaseSync(file);db.exec(sql);return db;}
  const options={home,env:{},now}, opts={directory,page:{filter:"new",owned:["owned"]},importSince:now-day};
  const db=dbAt(".local/share/opencode/opencode.db","CREATE TABLE session(id,title,directory,time_updated INTEGER,parent_id,time_archived)");
  const put=db.prepare("INSERT INTO session VALUES(?,?,?,?,NULL,NULL)");
  for(const [id,age] of [["old",8],["before",2],["current",0],["future",-1],["owned",0]])put.run(id,id,directory,now-age*day);
  db.close();
  assert.deepEqual((await readLocalIndex({tool:"opencode",...opts},options)).rows.map(r=>r.nativeId),["current"]);
  assert.deepEqual((await readLocalIndex({tool:"opencode",...opts,importSince:1},options)).rows.map(r=>r.nativeId),["current","before"]);
  const ag=dbAt(".gemini/antigravity/conversation_summaries.db","CREATE TABLE conversation_summaries(conversation_id,title,workspace_uris,last_modified_time,nesting_depth,parent_conversation_id)");
  const add=ag.prepare("INSERT INTO conversation_summaries VALUES(?,?,?,?,0,'')"), uri=pathToFileURL(directory).href;
  for(const [id,uris] of [["single",[uri]],["ambiguous",[uri,pathToFileURL(directory+"-other").href]],["remote",[uri,"https://invalid.example/foo"]],["equivalent",[uri,uri+"/"]]])add.run(id,id,JSON.stringify(uris),new Date(now).toISOString());
  add.run("broken","broken","not-json",new Date(now).toISOString()); ag.close();
  assert.deepEqual((await readLocalIndex({tool:"antigravity",...opts},options)).rows.map(r=>r.nativeId).sort(),["equivalent","single"]);
  assert.deepEqual((await readLocalIndex({tool:"antigravity",directory},options)).rows.map(r=>r.nativeId).sort(),["ambiguous","equivalent","remote","single"]);
});

test("scan receipts distinguish known and unchecked intake behind the ten-card cap; exactly ten finished is complete", async t => {
  const a = src("opencode", grant()), b = src("claude", grant()), inventory = {opencode:18, claude:2};
  const reads = [];
  const f = board(t, [a, b, src("workbuddy")], key => {
    if (key.ids) return {rows:[]};
    reads.push(key.tool);
    const rows = Array.from({length:inventory[key.tool]}, (_,i) => row(key, "item-" + i, now + 1))
      .filter(r => !key.page.owned.includes(r.nativeId));
    return {rows, more:false};
  });
  const first = await f.manual();
  assert.equal(first.scan.newTasks, 10);
  assert.deepEqual(reads, ["opencode"], "do not read another index once intake reaches its limit");
  const expected = [a,b].map(({tool}) => ({tool, status:"deferred", reason:"intake-limit", count:1}));
  assert.deepEqual(first.scan.externalSourceIssues, expected);
  assert.equal(first.scan.resultKind, "partial");
  const history = await f.command("scan.details", {startedAt:first.scan.startedAt});
  assert.deepEqual(history.scan.externalSourceIssues, expected);
  assert.doesNotMatch(JSON.stringify(history.scan.externalSourceIssues), /item-|synthetic-intake/);
  const second = await f.manual();
  assert.deepEqual(reads, ["opencode","claude","opencode"], "the previously unchecked source gets the next turn");
  assert.equal(second.tasks.length, 20);
  assert.equal(second.scan.newTasks, 10);
  assert.deepEqual(second.scan.externalSourceIssues, [], "a full batch is not evidence of an outstanding session");
  assert.equal(second.scan.resultKind, "complete");
});

test("a full ignore list refuses a new exclusion instead of reactivating the oldest session", async t => {
  const a = src(), ignored = Array.from({ length: 500 }, (_, i) => "old-" + i);
  const f = board(t, [{ ...a, ignored }], () => ({ rows: [row(a, "next", now)] }));
  const { token } = await f.command("source.list", a);
  const attempt = { token, nativeId: "next", action: "ignore" };
  const saved = fs.readFileSync(f.stateFile);
  assert.equal((await f.rawCommand("source.apply", attempt)).status, 400);
  assert.deepEqual(fs.readFileSync(f.stateFile), saved);
  await f.command("source.restoreIgnored", { ...a, nativeId: "old-0" });
  const refreshed = await f.command("source.list", a);
  await f.command("source.apply", { ...attempt, token: refreshed.token });
  const final = f.disk().localSources[0].ignored;
  assert.equal(final.length, 500);
  assert.ok(final.includes("old-1") && final.includes("next"));
});

for (const fromBackup of [false, true]) {
  test("a grant in a sibling project proves an ignored list is missing even without board markers, backup=" + fromBackup, async t => {
    const a = src("opencode", grant()), b = src("opencode", { scope: scope2 });
    const other = src("claude", { ...grant(), autoRefresh: true });
    const separate = src("opencode", { ...grant(), directory: path.join(directory, "other") });
    const calls = [];
    const f = board(t, [b, a, other, separate], input => {
      calls.push([input.tool, input.directory]);
      return { rows: [row(input, input.directory === directory ? "hidden" : "elsewhere", Date.now())] };
    });
    const { token } = await f.command("source.preview", b);
    await f.command("source.apply", { token, nativeId: "hidden", action: "ignore" });
    const raw = f.disk();
    const lost = raw.localSources.find(c => c.scope === scope2);
    assert.deepEqual(lost.ignored, ["hidden"]);
    assert.equal(importStart(lost), 0);
    delete lost.ignored;
    delete raw.externalImportExclusions;
    delete raw.pairEpoch;
    delete raw.syncEpoch;
    calls.length = 0;
    if (fromBackup) {
      const backup = { state: raw };
      const review = await f.command("backup.preview", { backup });
      assert.deepEqual([review.consent.paused, review.consent.autoImports], [2, 0]);
      assert.equal((await f.rawCommand("backup.restore", { backup, ...review, backupHash: "expired" })).status, 409);
      await f.command("backup.restore", { backup, ...review });
    } else {
      fs.writeFileSync(f.stateFile, JSON.stringify(raw));
    }
    f.restart();
    t.mock.timers.tick(5000);
    await tick();
    const state = await eventually(async () => {
      const { data } = await f.board();
      return data.scan.state !== "running" && data;
    });
    assert.deepEqual({ calls, tasks: state.tasks.map(t => t.title) }, { calls: [], tasks: [] });
    assert.equal(state.storage.recoveryRequired, fromBackup ? undefined : "partial");
    assert.deepEqual(state.localSources.filter(c => c.tool === a.tool && c.directory === directory)
      .map(c => [!!c.paused, importStart(c)]), [[true, 0], [true, 0]]);
    assert.equal(state.localSources.filter(c => importStart(c)).length, 0);
    assert.equal(state.localSources.filter(c => !c.paused).length, 2);
    assert.equal(state.localSources.find(c => c.tool === "claude").autoRefresh, true);
    if (fromBackup) assert.deepEqual(state.localSources.find(c => c.scope === scope2).ignored, ["hidden"]);
    const scanned = await f.manual();
    assert.deepEqual(scanned.tasks, []);
    assert.deepEqual(calls, []);
    f.restart();
    assert.equal((await f.board()).data.storage.recoveryRequired, fromBackup ? undefined : "partial");
  });
}

for (const competing of [false, true]) {
  test("restore keeps cross-project ignores and never resolves a contested intake by dropping a grant: " + competing, async t => {
    const a = src("opencode", grant()), other = src("claude", grant());
    const b = src("opencode", { scope: scope2, ignored: ["private"], ...(competing && grant()) });
    const f = board(t, [a, b, other], key => ({ rows: ["private", "normal"].map(id => row(key, id, now)) }));
    const backup = (await f.get("/export")).data;
    backup.state.localSources = [a, other];
    const preview = await f.command("backup.preview", { backup });
    await f.command("backup.restore", { backup, ...preview });
    f.restart();
    const cards = (await f.manual()).tasks;
    const titles = tool => cards.filter(c => c.externalRefs[0].tool === tool).map(c => c.title).sort();
    assert.deepEqual(titles("opencode"), competing ? [] : ["normal"]);
    assert.deepEqual(titles("claude"), ["normal", "private"]);
    assert.deepEqual(f.disk().localSources[0].ignored, ["private"]);
    assert.equal(preview.consent.sourceIgnores, 1);
    assert.equal(preview.consent.autoImports, competing ? 1 : 2);
  });
}
