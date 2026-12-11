import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { zstdCompressSync } from "node:zlib";
import { createSessionReadLane } from "../server/session-reads.mjs";
import { createKanbanService } from "../server/service.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const sid = "session-0", cmd = "task.nativeArchivePreview", stamp = "2026-01-02T00:00:00.000Z";
const now = Date.now() - 60 * 60_000;
const event = (type, seq, data) => ({ type, seq, time: now + seq, data });
const owner = (seq, text) => event("user/message", seq, { content: [{ type:"text", text }] });
const header = (props = {}) => ({type:"session", id:sid, version:4, createdAt:now, isSeeded:false, delegationDepth:0, ...props});
const done = [owner(1, "Review the report"), event("turn/start",2,{}), event("turn/end",3,{reason:{kind:"completed"}})];
const fields = { id:"card-0", sessionId:sid, expectedUpdatedAt:stamp };
function fixture(t, prepare, hook) {
  const events = new EventEmitter();
  let svc;
  const f = cardFixture({createStore, createEmptyState, createKanbanService({ctx}) {
    svc = createKanbanService({ctx:{...ctx,on:(name,fn)=>{events.on(name,fn); return ()=>events.off(name,fn);}},
      makeSessionReadLane(home) {
        const lane = createSessionReadLane(home);
        return hook ? {...lane,read:(job,signal)=>hook(job,signal,()=>lane.read(job,signal))} : lane;
      }});
    return svc;
  }}, 2, state => { state.tasks[0].archived=true; prepare?.(state); });
  t.after(f.dispose);
  function log(rows=[header(),...done], scope="scope") {
    const dir=path.join(f.home,"sessions",scope,sid);fs.mkdirSync(dir,{recursive:true});
    const file=path.join(dir,SESSION_FILE_NAME);
    const body=rows.map(row=>typeof row==="string"?row:JSON.stringify(row)).join("\n")+"\n";
    fs.writeFileSync(file,zstdCompressSync(Buffer.from(body)));return {dir,file};
  }
  async function reason(expected, payload=fields) {
    const r = await f.command(cmd,payload);
    assert.equal(r.status,200,JSON.stringify(r.data));
    assert.deepEqual(r.data.data,{eligible: expected===null, reason:expected,sessionId:payload.sessionId});
  }
  return {...f, log, reason, events, start:()=>svc.start() };
}

test("native archive preview only names the reviewed card's explicit primary and is read-only",async t=>{
  const f=fixture(t), {file}=f.log();
  const boardBefore=fs.readFileSync(f.stateFile), logBefore=fs.readFileSync(file);
  await f.reason(null);
  await f.reason("changed", {...fields, withTask:true});
  await f.reason("not-primary",{...fields,sessionId:"session-1"});
  assert.equal((await f.command(cmd,{...fields,expectedUpdatedAt:"stale"})).status,409);
  for(const key of Object.keys(fields)) {
    const partial={...fields};delete partial[key];assert.equal((await f.command(cmd,partial)).status,400);
  }
  assert.deepEqual(fs.readFileSync(f.stateFile),boardBefore);
  assert.deepEqual(fs.readFileSync(file),logBefore);
  const back=await f.command("task.archive",{id:"card-0",archived:false,expectedUpdatedAt:stamp});
  assert.equal(back.status,200);
  const active = {...fields, expectedUpdatedAt:back.data.data.updatedAt};
  await f.reason("task-not-archived",active);
  const activeBoard=fs.readFileSync(f.stateFile);
  await f.reason(null,{...active,withTask:true});
  assert.deepEqual(fs.readFileSync(f.stateFile),activeBoard,"reviewing a combined archive does not archive the task");
  assert.deepEqual(fs.readFileSync(file),logBefore,"restoring the card does not touch the host session");
});

test("guard rejects support-only, absent or implicit primaries, mixed external sources and active/archived/restorable shared owners",async t=>{
  const ref={tool:"opencode",nativeId:sid,title:"Another tool",directory:"/tmp",at:123};
  for(const [name,prepare,reason] of [
    ["fallback",s=>{s.tasks[0].primarySessionId=null;},"not-primary"],
    ["missing row",s=>{s.tasks[0].sessions=[];},"not-primary"],
    ["mixed",s=>{s.tasks[0].externalRefs=[ref];},"external"],
    ["live sibling",s=>{Object.assign(s.tasks[0],{origin:"auto"});Object.assign(s.tasks[1],{primarySessionId:sid,sessions:[{id:sid}],origin:"auto"});},"shared"],
    ["archived supporting peer",s=>{s.tasks[1].archived=true;s.tasks[1].sessions.push({id:sid});},"shared"],
  ]) await t.test(name,async u=>{const f=fixture(u,prepare);f.log();await f.reason(reason);});
  await t.test("recoverable sibling",async u=>{
    const f=fixture(u,s=>{Object.assign(s.tasks[0],{origin:"auto"});Object.assign(s.tasks[1],{primarySessionId:sid,sessions:[{id:sid}],origin:"auto"});});
    assert.equal((await f.command("task.delete",{id:"card-1",expectedUpdatedAt:stamp})).status,200);
    f.log();await f.reason("shared");
  });
});

test("native preview verifies current on-disk identity/lineage and refuses missing, partial, duplicate or legacy guessed headers",async t=>{
  const f=fixture(t);await f.reason("unverified");f.log();await f.reason(null);
  for(const [head,expected] of [
    [header({id:"other"}),"unverified"],[header({version:19}),"unverified"],
    [header({isSeeded:true}),"unverified"],[header({delegationDepth:undefined}),"unverified"],
    [header({origin:"unexpected"}),"unverified"],[header({parentSession:"parent"}),"subordinate"],
    [header({delegationDepth:1}),"subordinate"],[header({origin:"subagent"}),"subordinate"],
  ]) { f.log([head,...done]);await f.reason(expected); }
  // Native logs append one zstd frame per write. A just-starting next turn may
  // be incomplete; never use a salvaged older turn/end as proof of idle.
  const {file}=f.log();
  const frames=[header(),...done].map(e=>zstdCompressSync(Buffer.from(JSON.stringify(e)+"\n")));
  fs.writeFileSync(file,Buffer.concat(frames));await f.reason(null);
  const incoming=zstdCompressSync(Buffer.from(JSON.stringify(event("turn/start",4,{}))+"\n"));
  fs.appendFileSync(file,incoming.subarray(0,7));await f.reason("unverified");
  f.log(done);await f.reason("unverified");
  f.log([header(),"broken-line",...done]);await f.reason("unverified");
  f.log([header(),owner(1,"[dsh-mnemon:delegated review]\ninternal fixture"),...done.slice(1)]);await f.reason("subordinate");
  f.log();f.log(undefined,"other-scope");await f.reason("unverified");
});

test("pending owner work, an open turn even past the idle cutoff, and a newly live lock are never archivable",async t=>{
  const f=fixture(t),{dir}=f.log();
  await f.reason(null);
  fs.writeFileSync(path.join(dir,"session.lock"),"fixture");await f.reason("active");
  fs.unlinkSync(path.join(dir,"session.lock"));await f.reason(null);
  f.log([header(),...done,owner(4,"<system-reminder>Wake pending</system-reminder>")]);await f.reason("active");
  f.log([header(),...done,owner(4,"hi")]);await f.reason("active");
  // A native delivery can wake a reused session after its last terminal turn.
  // It isn't human work, but the previous turn can no longer certify idle.
  const reminder=event("user/message",4,{source:{kind:"schedule"},content:[{type:"text",text:"Check the daily report"}]});
  f.log([header(),...done,reminder]);await f.reason("active");
  f.log([header(),...done,reminder,event("turn/start",5,{}),event("turn/end",6,{reason:{kind:"completed"}})]);
  await f.reason(null);
  f.log([header(),...done,event("turn/start",4,{})]);await f.reason("active");
  f.log([header(),owner(1,"not yet answered")]);await f.reason("unverified");
});

for(const scenario of ["restored","new-native-event","other-host"]) test("preflight rechecks after a queued worker read: "+scenario,async t=>{
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  const f=fixture(t,null,async(job,signal,real)=>{
    const value=await real();
    if(job.kind==="nativeArchiveReason"){started.resolve();await release.promise;}
    return value;
  });
  f.log();f.start();
  const pending=f.command(cmd,fields);
  // Old builds reject the unknown command rather than waiting on a gate.
  const reached=await Promise.race([started.promise.then(()=>true),pending.then(()=>false)]);
  assert.equal(reached,true);
  try {
    if(scenario==="restored") assert.equal((await f.command("task.archive",{id:fields.id,archived:false,expectedUpdatedAt:stamp})).status,200);
    if(scenario==="new-native-event") f.events.emit("session/event",{id:sid},event("turn/start",4,{}));
    if(scenario==="other-host") {
      const other = createStore({dshHome:f.home});
      const { state } = other.load();
      state.tasks[1].sessions.push({ id:sid });
      other.saveState(state);
    }
  } finally {release.resolve();}
  const result=await pending;
  if(scenario!=="new-native-event") assert.equal(result.status,409);
  else {assert.equal(result.status,200);assert.deepEqual(result.data.data,{eligible:false,reason:"active",sessionId:sid});}
});
