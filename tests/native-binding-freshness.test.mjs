import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { createKanbanService } from "../server/service.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { createSessionReadLane } from "../server/session-reads.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { cardFixture, request } from "./helpers/card-write-fixture.mjs";

function fixture(t, hook, count=2, seedCache) {
  let service;
  const f=cardFixture({createEmptyState,createStore,createKanbanService(opts) {
    if (seedCache) {
      const home = process.env.DSH_HOME, store = createStore({ dshHome: home });
      const { cache } = store.load();
      seedCache(cache, home);
      store.saveCache(cache);
    }
    service=createKanbanService({...opts,makeSessionReadLane(home,options) {
      const lane=createSessionReadLane(home,options);
      return hook?{...lane,read:(job,signal)=>hook(job,signal,()=>lane.read(job,signal))}:lane;
    }});
    return service;
  }},2,st=>{for(const t of st.tasks){t.primarySessionId=null;t.sessions=[];}});
  t.after(f.dispose);
  const root=path.join(f.home,"sessions");
  for(let i=0;i<count;++i) {
    const id="native-"+i,dir=path.join(root,"scope",id);
    fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,SESSION_FILE_NAME),JSON.stringify({type:"session",id})+"\n");
  }
  const cache=path.join(f.home,"storages","session_projcache","sessions");
  fs.mkdirSync(cache,{recursive:true});fs.writeFileSync(path.join(cache,"native-0.json"),JSON.stringify({record:{rows:{title:{val:"Earlier live title"}}}}));
  return {...f,root,service,
    link:(id,sessionId,more={})=>f.command("task.linkSession",{id,sessionId,...more}),
    relink:(id,sessionIds,more={})=>f.command("task.relink",{id,sessionIds,...more})};
}

test("linking and replacing native sources do no session-directory I/O on the host; unlinking works even offline",async t=>{
  const f=fixture(t,null,129);
  const hits=[];
  for(const name of ["readdirSync","lstatSync","statSync","readFileSync"]) {
    const original=fs[name];t.mock.method(fs,name,function(file,...args) {
      if(typeof file==="string"&&(file===f.root||file.startsWith(f.root+path.sep)))hits.push(name);
      return original.call(this,file,...args);
    });
  }
  assert.equal((await f.link("card-0","native-0")).status,200);
  assert.equal((await f.relink("card-0",["native-1"])).status,200);
  assert.equal(hits.length,0,"no host readdir/stat/read for an edit, even on a cold large index");
  fs.renameSync(f.root,f.root+"-offline");
  assert.equal((await f.link("card-0","native-1",{remove:true})).status,200);
  assert.equal((await f.link("card-0","native-1",{remove:true})).status,200);
});

test("incomplete native directory never binds stale results; complete missing rows differ from explicitly named legacy placeholders",async t=>{
  const f=fixture(t);
  const first=await f.link("card-0","native-0",{primary:true});assert.equal(first.status,200);assert.equal(first.data.data.sessions[0].title,"Earlier live title");
  assert.equal((await f.link("card-0","native-0",{remove:true})).status,200);
  fs.renameSync(f.root,f.root+"-offline");
  const before=fs.readFileSync(f.stateFile);
  for(const action of [()=>f.link("card-1","native-0",{continuation:true}),()=>f.relink("card-1",["native-0"])]) {
    const r=await action();assert.equal(r.status,503);assert.equal(r.data.error,"session-read-unavailable");
    assert.deepEqual(fs.readFileSync(f.stateFile),before);
  }
  fs.mkdirSync(f.root);
  const absent=await f.link("card-1","native-0",{primary:true});assert.equal(absent.status,404);
  assert.deepEqual(fs.readFileSync(f.stateFile),before);
  const named=await f.relink("card-1",["native-0"]);assert.equal(named.status,200);
  assert.equal(named.data.data.primarySessionId,"native-0");assert.equal(named.data.data.sessions[0].title,"native-0");
  assert.equal(named.data.data.sessionContext,null,"offline placeholders never reuse a former session's context");
});

test("the legacy host-only offline placeholder remains available before a new profile has any native sessions",async t=>{
  const f=fixture(t,null,0);assert.equal(fs.existsSync(f.root),false);
  const ui=await f.link("card-0","offline-only");assert.equal(ui.status,503);
  const named=await f.relink("card-0",["offline-only"]);assert.equal(named.status,200);
  assert.equal(named.data.data.sessions[0].title,"offline-only");assert.equal(named.data.data.sessionContext,null);
});

for (const mode of ["revision","claimant","disconnect"]) test("a source lookup in flight cannot overwrite subsequent "+mode,async t=>{
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  let hold=true, signalSeen;
  const f=fixture(t,async(job,signal,real)=>{
    const value=await real();
    if(job.kind==="discover"&&hold){hold=false;signalSeen=signal;started.resolve();await release.promise;}
    return value;
  });
  const requestBody={op:"task.linkSession",payload:{id:"card-0",sessionId:"native-0",primary:true}};
  let incoming,res;
  if(mode==="disconnect") {
    const req=new EventEmitter();req.headers={"content-type":"application/json"};
    res=new EventEmitter();res.setHeader=()=>{};res.writeHead=()=>{};res.end=()=>{};
    incoming=f.service.handle(req,res,{route:"/command",method:"POST",url:new URL("http://board.invalid/command")});
    req.emit("data",Buffer.from(JSON.stringify(requestBody)));req.emit("end");
  } else incoming=f.command(requestBody.op,requestBody.payload);
  const reached=await Promise.race([started.promise.then(()=>true),incoming.then(()=>false)]);
  assert.equal(reached,true,"uses the bounded asynchronous reader");
  try {
    if(mode==="revision") assert.equal((await f.command("task.update",{id:"card-0",patch:{title:"Retain my edit"}})).status,200);
    if(mode==="claimant") assert.equal((await f.link("card-1","native-0",{primary:true})).status,200);
    if(mode==="disconnect"){res.destroyed=true;res.emit("close");assert.equal(signalSeen.aborted,true);}
  } finally {release.resolve();}
  const reply=await incoming;
  if(mode!=="disconnect") assert.equal(reply.status,409);
  assert.equal(f.disk().tasks[0].primarySessionId??null,null);
  if(mode==="revision") assert.equal(f.disk().tasks[0].title,"Retain my edit");
  if(mode==="claimant") assert.equal(f.disk().tasks[1].primarySessionId,"native-0");
});

test("new cards and promoted ideas bind the current native source, not a replaced or relocated cached transcript", async t => {
  const movedAt = new Date("2025-04-02T04:05:06Z");
  const movedSig = Buffer.byteLength(JSON.stringify({ type: "session", id: "native-1" }) + "\n") + ":" + movedAt.getTime();
  const f = fixture(t, null, 2, (cache, home) => {
    for (const [id, scope] of [["native-0", "scope"], ["native-1", "old-location"]]) {
      const sigKey = id === "native-1" ? movedSig : "superseded";
      cache.sessions[id] = { sigKey, meta: {
        id, sigKey, file: path.join(home, "sessions", scope, id, SESSION_FILE_NAME),
        title: "Superseded transcript", turnCount: 99, lastEventSeq: 152, lastActivityAt: 123,
        lastTurnEnd: { kind: "error", seq: 152 }, todoCounts: { total: 17, completed: 12 },
      } };
    }
  });
  const movedFile = path.join(f.root, "scope", "native-1", SESSION_FILE_NAME);
  fs.utimesSync(movedFile, movedAt, movedAt);
  const moved = fs.statSync(movedFile);
  assert.equal(moved.size + ":" + moved.mtimeMs, movedSig, "relocation independently tests the path when size and mtime match");
  const first = await f.command("task.create", { title: "New card", sessionId: "native-0" });
  assert.equal(first.status, 200);
  assert.equal(first.data.data.sessions[0].title, "Earlier live title", "use the current DSH projection, not the cache");
  const idea = (await f.command("idea.add", { text: "Idea to promote" })).data.data;
  const second = await f.command("idea.promote", { id: idea.id, sessionId: "native-1" });
  assert.equal(second.status, 200);
  for (const task of f.disk().tasks.filter(row => row.primarySessionId)) {
    assert.notEqual(task.sessions[0].title, "Superseded transcript");
    assert.equal(task.sessionContext.turnCount, 0);
    assert.equal(task.sessionContext.lastTurnEnd, null);
    assert.equal(task.sessionContext.lastEventSeq, 0);
    assert.equal(task.sessionContext.todoTotal, 0);
  }
  assert.equal(f.disk().tasks.filter(row => row.primarySessionId).length, 2);
});

test("incomplete native discovery defers source-based creation and idea promotion without saving partial work", async t => {
  // A real row in a partial index is no stronger than an absent one for a new native binding.
  const f = fixture(t, async (job, signal, real) => {
    const result = await real();
    return job.kind === "discover" ? { ...result, complete: false, inaccessible: true } : result;
  });
  const idea = (await f.command("idea.add", { text: "Keep my note" })).data.data;
  const before = fs.readFileSync(f.stateFile);
  for (const [op, payload] of [
    ["task.create", { title: "Do not create", sessionId: "native-0" }],
    ["idea.promote", { id: idea.id, sessionId: "not-indexed" }],
  ]) {
    const response = await f.command(op, payload);
    assert.equal(response.status, 503);
    assert.equal(response.data.error, "session-read-unavailable");
    assert.deepEqual(fs.readFileSync(f.stateFile), before);
  }
});

test("DSH inbox binding and reviewed edits commit together only for a current, available and unclaimed source", async t => {
  const f = fixture(t);
  const [first, second] = f.disk().tasks;
  const save = (task, sessionId, change = {}) => f.command("task.captureSession", {
    id: task.id, sessionId, expectedUpdatedAt: task.updatedAt,
    patch: { sessionId, inboxStamp: Date.now(), notes: "Collected evidence", ...change },
  });
  assert.equal((await save({ ...first, updatedAt: null }, "native-0")).status, 400);
  assert.equal((await save({ ...first, updatedAt: 1 }, "native-0")).status, 400);
  assert.equal((await save(first, "absent")).status, 404);
  assert.equal((await save(first, "native-0", { sessionId: "native-1" })).status, 400);
  assert.equal((await save(first, "native-0", { status: "done" })).status, 400);
  const result = await save(first, "native-0", { reviewedSteps: [first.subtasks[0].text] });
  assert.equal(result.status, 409);
  assert.deepEqual(f.disk().tasks, [first, second]);
  assert.deepEqual((await f.board()).data.tasks[0].sessions, []);
  const linked = await save(first, "native-0", { reviewedSteps: ["Verify report"] });
  assert.equal(linked.status, 200, linked.data.message);
  const card = linked.data.data;
  assert.equal(card.primarySessionId, "native-0");
  assert.ok(card.subtasks.some(step => step.text === "Verify report"));
  assert.equal(card.notes, "Collected evidence");
  assert.equal((await save(second, "native-0")).status, 409);
  assert.equal((await save(first, "native-1")).status, 409);
  assert.equal((await save(card, "native-0")).status, 409);
  const another = await save(card, "native-1", { notes: "Another session" });
  assert.equal(another.status, 200, another.data.message);
  assert.equal(another.data.data.primarySessionId, "native-0");
  assert.deepEqual(another.data.data.sessions.map(link => link.id), ["native-0", "native-1"]);
  assert.equal(another.data.data.sessions[0].inboxStamp, card.sessions[0].inboxStamp);
  assert.ok(another.data.data.sessions[1].inboxStamp > 0);
  assert.deepEqual(f.disk().tasks[1], second);
});

test("inbox create, attach and update all reject a stale reply without breaking manual edits or exact replays", async t => {
  const f = fixture(t);
  const [first] = f.disk().tasks;
  const sessionId = "native-0", file = path.join(f.root, "scope", sessionId, SESSION_FILE_NAME);
  const at = Date.now() - 60_000;
  const stale = { sessionId, inboxStamp: at, notes: "old progress" };
  const attach = patch => f.command("task.captureSession", { id: first.id, sessionId, expectedUpdatedAt: first.updatedAt, patch });
  const create = { title: "Imported progress", requestId: randomUUID(), ...stale };
  const before = fs.readFileSync(f.stateFile);
  assert.equal((await attach(stale)).status, 409);
  assert.equal((await f.command("task.create", create)).status, 409);
  assert.deepEqual(fs.readFileSync(f.stateFile), before);

  const stamp = Date.now();
  fs.writeFileSync(file, [
    { type: "session", seq: 1, time: stamp - 1, data: { id: sessionId, createdAt: stamp - 1, cwd: f.home } },
    { type: "turn/end", seq: 2, time: stamp, data: { turn: 1, reason: { kind: "completed" } } },
  ].map(row => JSON.stringify(row)).join("\n") + "\n");
  const detail = await request(f.service, "/session/" + sessionId);
  const inboxVersion = detail.data.session.reviewVersion;
  assert.ok(inboxVersion);
  assert.equal((await f.command("task.create", { title: "Detached review", inboxVersion })).status, 400);
  assert.deepEqual(fs.readFileSync(f.stateFile), before);
  const reviewed = { ...create, inboxStamp: stamp, inboxVersion };
  assert.equal((await f.command("task.create", { ...reviewed, inboxStamp: at })).status, 409);
  const created = await f.command("task.create", reviewed);
  assert.equal(created.status, 200, created.data.message);
  const card = created.data.data;
  assert.equal(card.sessions[0].inboxStamp, stamp);
  assert.equal(JSON.stringify(card).includes(inboxVersion), false);
  const edit = patch => f.command("task.update", { id: card.id, expectedUpdatedAt: card.updatedAt, patch });
  fs.appendFileSync(file, JSON.stringify({ type: "turn/start", seq: 3, time: stamp, data: { turn: 2 } }) + "\n");
  const stored = fs.readFileSync(f.stateFile);
  assert.equal((await edit({ sessionId, inboxStamp: stamp, inboxVersion, notes: "outdated" })).status, 409);
  assert.equal((await edit({ ...stale, inboxStamp: at + 1 })).status, 409);
  assert.equal((await f.command("task.create", reviewed)).data.data.id, card.id);
  assert.deepEqual(fs.readFileSync(f.stateFile), stored);
  fs.renameSync(f.root, f.root + "-offline");
  assert.ok((await edit({ sessionId, inboxStamp: stamp, inboxVersion, notes: "offline" })).status >= 400);
  assert.deepEqual(fs.readFileSync(f.stateFile), stored);
  assert.equal((await edit({ notes: "ordinary edit" })).status, 200);
});
