import test from "node:test";
import assert from "node:assert/strict";
import { readNativeSchedules } from "../server/native-schedules.mjs";
const t1="2030-02-03T07:00:00.000Z", t2="2030-02-03T07:10:00.000Z";
const secret="not-for-transport";
const row=(id,extra={})=>({id,title:"同名日报",status:"active",kind:"daily",prompt:secret,
  target:{kind:"new",create:{cwd:secret}},involvedSessionIds:[secret],scheduledAt:t1,...extra});
const ctx=service=>({get:key=>key==="schedule"?service:undefined});
const params=q=>new URLSearchParams(q);

test("scheduled rows use stable IDs, host admission floor, and no board or prompt data",async()=>{
  const entries=[row("series-a",{deliveryFloorEndsAt:t2,executionActive:true}),row("series-b",{status:"paused",executionActive:"true"}),row("series-c",{status:"ended"}),
    row("once",{kind:"rrule",rrule:"DTSTART:20300203T070000Z\nRRULE:FREQ=DAILY;COUNT=1"}),row("week",{kind:"rrule",rrule:"DTSTART;TZID=Asia/Shanghai:20300203T080000\nRRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=12"})];
  const got=await readNativeSchedules(ctx({async list(args){assert.deepEqual(args,{limit:20,offset:20});return {items:entries,total:43};}}),params("page=2"));
  assert.equal(got.availability,"ready"); assert.equal(got.hasNext,true); assert.equal(got.entries.length,5);
  assert.deepEqual(got.entries.map(r=>r.nextAt),[t2,null,null,t1,t1]);
  assert.deepEqual(got.entries.map(r=>r.repeat),[true,true,true,false,true]);
  assert.equal(new Set(got.entries.map(e=>e.id)).size,5);
  assert.ok(!JSON.stringify(got).includes(secret));
  assert.equal(got.entries[0].lastAt,null);
  assert.equal(got.entries[0].sessionBusy,true);
  assert.ok(got.entries.slice(1).every(entry=>!("sessionBusy" in entry)),"do not turn missing/unknown signals into outcomes");
});
test("one series keeps multiple deliveries, batch-shared messages are scoped by schedule, not outcomes",async()=>{
  const msgs=[1,2,3].map((i)=>({messageId:"message-"+i,targetSessionId:"session-"+i,scheduledAt:t1,deliveredAt:t2,prompt:secret,result:"ok",foo:secret}));
  const provider=ctx({async history({id,limit}) {assert.equal(limit,10);return {id,records:msgs,earlierRecordsUnavailable:true};}});
  const a=await readNativeSchedules(provider,params("id=series-a")), b=await readNativeSchedules(provider,params("id=series-b"));
  for(const got of [a,b]) {assert.equal(got.records.length,3);assert.equal(got.limited,true);assert.ok(!JSON.stringify(got.records).includes(secret));assert.ok(!("result" in got.records[0]));}
});
test("absent, denied, deleted, malformed and empty schedules remain distinct; no mutation API",async()=>{
  assert.equal((await readNativeSchedules(ctx(null))).availability,"unavailable");
  assert.equal((await readNativeSchedules(ctx({history(){throw Error(secret);}}),params("id=a"))).availability,"error");
  assert.deepEqual(await readNativeSchedules(ctx({history:()=>({id:"a",code:"schedule_not_found"})}),params("id=a")),{ok:true,availability:"missing"});
  assert.equal((await readNativeSchedules(ctx({history:()=>({id:"other",records:[]})}),params("id=a"))).availability,"error");
  assert.equal((await readNativeSchedules(ctx({list:()=>({items:[],total:0})}))).availability,"ready");
  assert.equal((await readNativeSchedules(ctx({list:()=>({items:[null],total:1})}))).availability,"error");
  assert.equal((await readNativeSchedules(ctx({list:()=>({items:[row("dupe"),row("dupe")],total:2})}))).availability,"error");
  for(const arg of ["page=0","page=1x","id=%2Ftmp%2Fx"]) await assert.rejects(readNativeSchedules(ctx({}),params(arg)),{code:"invalid-input"});
});
