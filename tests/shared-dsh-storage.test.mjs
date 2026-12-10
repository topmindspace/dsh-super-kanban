import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createStore, createEmptyState, emptyUsage } from "../server/store.mjs";
import { createKanbanService } from "../server/service.mjs";
import { request } from "./helpers/card-write-fixture.mjs";
const mod = new URL("../server/store.mjs", import.meta.url).href;
const make = home => createStore({dshHome:home,logger:{warn(){}}});
function homeFor(t, autoCleanup = true) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(),"kanban-writers-"));
  if (autoCleanup) t.after(() => fs.rmSync(home,{recursive:true,force:true}));
  return home;
}
function worker(t, mode, home, label) {
  const code=`import {createStore,emptyUsage} from ${JSON.stringify(mod)};
    import {DatabaseSync} from "node:sqlite";import path from "node:path";
    const store=createStore({dshHome:process.argv[1]}), data=store.load(), mode=process.argv[2];
    let lock;if(mode==="lock"){lock=globalThis.fixtureLock=new DatabaseSync(path.join(store.dir,"write-lock.sqlite"));lock.exec("BEGIN IMMEDIATE");if(!lock.isTransaction)throw Error("fixture transaction not active");}
    process.send("ready");process.once("message",()=>{try{
      if(mode==="state"){data.state.tasks.push({id:process.argv[3],title:process.argv[3],status:"backlog"});store.saveState(data.state);process.send({ok:true});}
      if(mode==="budget"){process.send({ok:!!store.reserveAiBudget(emptyUsage(),1)});}
    }catch(e){process.send({ok:false,code:e.code});}finally{if(lock){if(!lock.isTransaction)throw Error("premature test lock release");lock.close();}process.disconnect();}});`;
  const child=spawn(process.execPath,["--input-type=module","-e",code,home,mode,label],{stdio:["ignore","ignore","inherit","ipc"]});
  t.after(()=>{if(child.exitCode===null && !child.killed)child.kill();});
  return {child,ready:once(child,"message").then(([m])=>assert.equal(m,"ready")),
    async go(){const reply=once(child,"message");child.send("go");const [result]=await reply;return result;}};
}
test("independent host processes never overwrite a winner, and simultaneous budget reservations never exceed the limit", {timeout:15000}, async t=>{
  for(const mode of ["state","budget"]){
    const dir=homeFor(t),store=make(dir);store.ensureDirs();
    const workers=["desktop","web"].map(id=>worker(t,mode,dir,id));await Promise.all(workers.map(w=>w.ready));
    const results=await Promise.all(workers.map(w=>w.go()));
    assert.equal(results.filter(r=>r.ok).length,1);
    if(mode==="state"){
      const winner=results[0].ok?"desktop":"web";assert.deepEqual(store.load().state.tasks.map(c=>c.id),[winner]);
      assert.ok(results.some(r=>["storage-busy","storage-conflict"].includes(r.code)));
    }else {assert.equal(JSON.parse(fs.readFileSync(store.budgetFile)).budgetUsed,1);}
  }
});
test("state, cache, and reservations refuse stale snapshots; cache-only changes leave manual cards writable",t=>{
  const home=homeFor(t),a=make(home),b=make(home),x=a.load(),y=b.load();
  x.state.settings.autoScan=false;a.saveState(x.state);
  assert.throws(()=>b.saveState(y.state),{code:"storage-conflict"});assert.equal(y.sharedStateChanged,true);
  assert.equal(y.stateWriteBlocked,true);assert.throws(()=>b.saveCache(y.cache),{code:"storage-conflict"});
  assert.throws(()=>b.reserveAiBudget(emptyUsage(),5),{code:"budget-storage"});assert(!fs.existsSync(b.budgetFile));
  const restart=b.load();assert.equal(restart.state.settings.autoScan,false);
  x.cache.sessions.fromA={meta:{title:"synthetic"}};a.saveCache(x.cache);
  assert.throws(()=>b.saveCache(restart.cache),{code:"storage-conflict"});assert(restart.sharedCacheChanged);
  assert.equal(restart.stateWriteBlocked,false);b.saveState(restart.state);
  assert.equal(JSON.parse(fs.readFileSync(b.cacheFile)).sessions.fromA.meta.title,"synthetic");
});
test("a replacement between reading bytes and recording the revision is never mistaken for their version or moved as corrupt",t=>{
  const home=homeFor(t),a=make(home);a.ensureDirs();
  fs.writeFileSync(a.stateFile,"{broken");const b=make(home);
  const read=fs.readFileSync;let switched=false;
  t.mock.method(fs,"readFileSync",function(p,...args){
    const bytes=read.call(this,p,...args);if(p===a.stateFile&&!switched){switched=true;
      const tmp=a.stateFile+".replacement";fs.writeFileSync(tmp,JSON.stringify(createEmptyState()));fs.renameSync(tmp,p);}
    return bytes;
  });
  const view=b.load();assert(view.stateWriteBlocked);assert(view.sharedStateChanged);
  assert.doesNotThrow(()=>JSON.parse(fs.readFileSync(a.stateFile)));assert.deepEqual(fs.readdirSync(a.backupsDir),[]);
  assert.throws(()=>b.saveState(view.state),{code:"storage-conflict"});
});
test("write contention is retryable; a dead writer releases its OS lock; stale service commands and shutdown cannot overwrite a newer host", {timeout:15000},async t=>{
  const home=homeFor(t,false),oldHome=process.env.DSH_HOME;process.env.DSH_HOME=home;
  let a,b,holding;
  t.after(async()=>{
    try {
      if(holding && holding.child.exitCode===null && holding.child.signalCode===null){const exit=once(holding.child,"exit");holding.child.kill("SIGKILL");await exit;}
      a?.stop();b?.stop();
    } finally {
      if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome;
      fs.rmSync(home,{recursive:true,force:true});
    }
  });
  const seed=make(home),initial=createEmptyState();initial.settings.autoScan=false;seed.saveState(initial);
  const ctx={logger:{warn(){},info(){}}};a=createKanbanService({ctx});b=createKanbanService({ctx});
  const english=service=>({handle(req,res,params){req.headers["x-super-kanban-locale"]="en";return service.handle(req,res,params);}});
  const cmd=(service,op,payload={})=>request(english(service),"/command",{op,payload});
  holding=worker(t,"lock",home,"");await holding.ready;
  const busy=await cmd(a,"task.create",{title:"draft"});assert.equal(busy.status,503);assert.equal(busy.data.error,"storage-busy");assert.match(busy.data.message,/try again/i);
  let view=(await request(a,"/state")).data;assert.equal(view.storage.requiresRestart,false);
  const exit=once(holding.child,"exit");holding.child.kill("SIGKILL");await exit;
  assert.equal((await cmd(a,"task.create",{title:"only winning card"})).status,200);
  const stale=await cmd(b,"task.create",{title:"must not be written"});assert.equal(stale.status,409);assert.equal(stale.data.error,"storage-conflict");assert.match(stale.data.message,/restart/i);
  view=(await request(b,"/state")).data;assert.equal(view.storage.conflict,"state");assert.equal(view.storage.requiresRestart,true);assert.equal(view.storage.writable,false);
  assert.equal((await cmd(b,"storage.retry")).status,409);assert.equal((await cmd(b,"scan.start")).status,409);
  assert.equal((await request(b,"/export")).status,200);b.stop();
  assert.deepEqual(make(home).load().state.tasks.map(x=>x.title),["only winning card"]);
});
