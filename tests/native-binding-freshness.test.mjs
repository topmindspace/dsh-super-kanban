import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { createKanbanService } from "../server/service.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { createSessionReadLane } from "../server/session-reads.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

function fixture(t, hook, count=2) {
  let service;
  const f=cardFixture({createEmptyState,createStore,createKanbanService(opts) {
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
