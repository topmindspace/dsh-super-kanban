import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import { zstdCompressSync } from "node:zlib";
import { createKanbanService } from "../server/service.mjs";
import { createSessionReadLane } from "../server/session-reads.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { request } from "./helpers/card-write-fixture.mjs";

function fixture(t, { automatic=false, hook } = {}) {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),"kanban-worker-responsiveness-"));
  const old=process.env.DSH_HOME;process.env.DSH_HOME=home;
  let service;
  t.after(()=>{try { service?.stop(); } finally {
    if (old === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME=old;
    fs.rmSync(home,{recursive:true,force:true});
  }});
  const id="high-compression", dir=path.join(home,"sessions","scope",id), file=path.join(dir,SESSION_FILE_NAME);
  fs.mkdirSync(dir,{recursive:true});
  const now=Date.now()-45000, ev=(type,seq,data)=>JSON.stringify({type,seq,time:now+seq,data});
  const text=value=>({content:[{type:"text",text:value}]});
  const rows=[ev("session",1,{id,createdAt:now,cwd:home}), ev("user/message",2,text("Prepare and review the synthetic report"))];
  for(let i=0;i<32000;i++) rows.push(ev("assistant/message",i+3,{message:text(`synthetic ${i} ${"abcdef".repeat(45)}`)}));
  rows.push(ev("todo/write",32003,{todos:[{content:"Check result",status:"completed"}]}),
    ev("turn/end",32004,{reason:{kind:"completed"}}));
  const bytes=Buffer.from(rows.join("\n")+"\n"), compressed=zstdCompressSync(bytes);
  assert.ok(bytes.length>10*1024*1024);assert.ok(compressed.length<1024*1024);
  fs.writeFileSync(file,compressed);
  const state=createEmptyState(), store=createStore({dshHome:home});
  Object.assign(state.settings,{autoScan:automatic,aiEnabled:false});store.saveState(state);
  const reads=[],original=fs.readFileSync;
  t.mock.method(fs,"readFileSync",function(p,...args){if(p===file) reads.push(p);return original.call(this,p,...args);});
  const projections=[];
  function makeScanReadLane(home,options) {
    const lane=createSessionReadLane(home,options);
    return { ...lane, async read(job,signal) {
      const value=await (hook ? hook(job,signal,()=>lane.read(job,signal)) : lane.read(job,signal));
      if(job.kind === "scanRules") projections.push(value);
      return value;
    }};
  }
  service=createKanbanService({makeScanReadLane});
  const cmd=(op,payload={})=>request(service,"/command",{op,payload});
  async function settled() {
    const deadline=performance.now()+15000;
    for(;;) {
      const board=(await request(service,"/state")).data;
      if (board.scan.finishedAt && board.scan.state!=="running") return board;
      assert.ok(performance.now()<deadline,"scan did not settle");await turn();
    }
  }
  return {id,file,cmd,settled,service,reads,projections,store,raw:bytes.length,compressed:compressed.length};
}

test("boot scan projects even highly compressed large logs away from the host and bounds the cross-thread result",{timeout:20000},async t=>{
  t.mock.timers.enable({apis:["setInterval","setTimeout"]});
  const f=fixture(t,{automatic:true});
  t.mock.timers.tick(3000);
  const board=await f.settled();
  assert.equal(board.scan.resultKind,"complete");assert.equal(board.scan.manual,false);
  assert.equal(board.tasks[0].primarySessionId,f.id);assert.equal(board.tasks[0].sessions[0].seqEnd,32004);
  assert.ok(board.tasks[0].subtasks.some(row=>row.text==="Check result"));
  assert.deepEqual(f.reads,[],"no host-thread opens/decompresses the transcript, regardless of its compressed size");
  assert.equal(f.projections.length,1);
  assert.ok(Buffer.byteLength(JSON.stringify(f.projections[0]))<65536,"analyzer rules/metadata, not the full event array");
  t.diagnostic(`boot: ${f.compressed} compressed / ${f.raw} raw bytes; projection ${Buffer.byteLength(JSON.stringify(f.projections[0]))} bytes; main-thread log reads ${f.reads.length}`);
});

for(const action of ["cancel","stop"]) test(`${action} interrupts a dispatched scan decode without blocking session search or applying a late card`,{timeout:20000},async t=>{
  const started=Promise.withResolvers();let captured,held=true;
  const f=fixture(t,{hook(job,signal,run){
    const actual=run();
    if(job.kind!=="scanRules" || !held) return actual;
    held=false;captured=signal;started.resolve();return actual;
  }});
  assert.equal((await f.cmd("scan.start")).status,200);
  await started.promise;
  const list=request(f.service,"/sessions"), ping=request(f.service,"/ping");
  if(action === "stop") {
    // Withdrawing the scan and its pending projection is independent from
    // the final state write. Client reads may be interrupted by host shutdown.
    f.service.stop();await Promise.allSettled([list,ping]);
    assert.equal(captured.aborted,true);assert.equal(JSON.parse(fs.readFileSync(f.store.stateFile)).tasks.length,0);
  } else {
    assert.equal((await f.cmd("scan.cancel")).status,200);assert.equal(captured.aborted,true);
    assert.equal((await ping).status,200);const search=await list;
    assert.equal(search.status,200);assert.equal(search.data.sessions[0].id,f.id);
    const cancelled=await f.settled();assert.equal(cancelled.scan.resultKind,"cancelled");assert.equal(cancelled.tasks.length,0);
    assert.equal((await f.cmd("scan.start")).status,200);
    const retry=await f.settled();assert.equal(retry.scan.resultKind,"complete");assert.equal(retry.tasks[0].primarySessionId,f.id);
  }
  assert.deepEqual(f.reads,[]);
});
