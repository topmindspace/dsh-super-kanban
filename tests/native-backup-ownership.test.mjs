import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { zstdCompressSync } from "node:zlib";
import { createKanbanService } from "../server/service.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const api = { createKanbanService, createStore, createEmptyState };
const sid = "shared-round20";
const claim = (origin, primarySessionId = sid, linkedByUser = false) => ({ origin, primarySessionId,
  sessions:[{id:sid, ...(linkedByUser ? { linkedByUser:true } : {})}] });
const split = (state,count) => state.tasks.slice(0,count).forEach((task,i)=>Object.assign(task,claim(i ? "auto+edited" : "auto")));
function setup(t, count = 2, initialize) {
  const f = cardFixture(api,count,initialize); t.after(f.dispose); return f;
}
async function rejectBackup(f, backup) {
  const pointIds = async () => (await f.command("backup.points",{})).data.data.map(p=>p.id);
  const before = fs.readFileSync(f.stateFile), points = await pointIds();
  for (const op of ["backup.preview","backup.restore"]) {
    const response=await f.command(op,{ backup, expectedSavedAt:f.disk().savedAt,
      backupHash:createHash("sha256").update(JSON.stringify(backup.state)).digest("hex") });
    assert.equal(response.status,400,op); assert.match(response.data.message,/DSH/);
    assert.match(response.data.message,/重新导出|export again/i);
    assert.deepEqual(fs.readFileSync(f.stateFile),before); assert.deepEqual(await pointIds(),points);
  }
}

test("preview and restore reject explicit and supporting cross-card native claims in either order, including archived owners", async t => {
  const f=setup(t);
  for (const [one,two] of [
    [claim("manual"),{...claim("manual",sid,true),archived:true}],
    [claim("auto+edited",sid,true),claim("auto")],
    [claim("auto","other-primary"),claim("auto")],
    [{origin:"manual",primarySessionId:sid,sessions:[]},claim("manual")],
  ]) for (const ordered of [[one,two],[two,one]]) {
    const backup = {state:f.disk()};
    backup.state.tasks.forEach((task,index)=>Object.assign(task,ordered[index]));
    await rejectBackup(f,backup);
  }
});

test("true automatic split siblings, including an older card with implicit first primary, still restore together",async t=>{
  const f=setup(t);
  const backup={state:f.disk()}; split(backup.state,2);
  delete backup.state.tasks[1].primarySessionId;
  backup.state.tasks[1].archived=true;
  const preview=await f.command("backup.preview",{backup});assert.equal(preview.status,200);
  assert.equal((await f.command("backup.restore",{backup,...preview.data.data})).status,200);
  f.restart(); assert.ok(f.disk().tasks.every(task=>task.sessions[0].id===sid));
});

test("merge does not create a supporting duplicate; combining two of three true split siblings stays restorable and undoable",async t=>{
  const f=setup(t,4,state=>split(state,3));
  const before=fs.readFileSync(f.stateFile);
  assert.equal((await f.command("task.merge",{id:"card-3",sourceId:"card-0"})).status,409);
  assert.deepEqual(fs.readFileSync(f.stateFile),before);
  assert.equal((await f.command("task.merge",{id:"card-0",sourceId:"card-1"})).status,200);
  const backup={state:f.disk()}, rows=backup.state.tasks.filter(task=>task.primarySessionId===sid);
  assert.equal(rows.length,2);assert.ok(rows.every(task=>!task.sessions[0].linkedByUser));
  const preview=await f.command("backup.preview",{backup});assert.equal(preview.status,200);
  assert.equal((await f.command("backup.restore",{backup,...preview.data.data})).status,200);
  f.restart();assert.equal((await f.command("task.restore",{id:"card-1"})).status,200);
  assert.equal(f.disk().tasks.filter(task=>task.primarySessionId===sid).length,3);
});

test("first-in-order sibling cannot explicitly relink, take over the shared source for continuation, or demote it to supporting",async t=>{
  const f=setup(t,2,s=>split(s,2));
  for (const id of [sid,"fresh"]) {
    const dir=path.join(f.home,"sessions","workspace",id);fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,SESSION_FILE_NAME),zstdCompressSync(Buffer.from(JSON.stringify({type:"session",seq:1,time:Date.now(),data:{id,cwd:f.home,createdAt:Date.now()}})+"\n")));
  }
  const before=fs.readFileSync(f.stateFile);
  for (const [op,payload] of [
    ["task.relink",{sessionIds:[sid]}],
    ["task.linkSession",{sessionId:sid,continuation:true}],
    ["task.linkSession",{sessionId:"fresh",primary:true}],
  ]) {
    const result=await f.command(op,{id:"card-0",...payload});assert.equal(result.status,409,JSON.stringify(payload));
    assert.deepEqual(fs.readFileSync(f.stateFile),before);
  }
  assert.equal((await f.command("task.linkSession",{id:"card-1",sessionId:sid,remove:true})).status,200);
  assert.equal((await f.command("task.linkSession",{id:"card-0",sessionId:"fresh",primary:true})).status,200);
  assert.equal((await f.command("backup.preview",{backup:{state:f.disk()}})).status,200);
});
