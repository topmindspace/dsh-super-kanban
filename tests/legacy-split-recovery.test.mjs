import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const sid="historical-native-primary", old="card-0", peer="card-1";
function fixture(t, {legacyPeer=false,prepare}={}) {
  const f=cardFixture({createKanbanService,createEmptyState,createStore},3,state=>{
    for (const task of state.tasks.slice(0,2)) Object.assign(task,{origin:"auto",primarySessionId:sid,
      sessions:[{id:sid,title:"Synthetic split"}]});
    delete state.tasks[0].primarySessionId;
    if(legacyPeer) delete state.tasks[1].primarySessionId;
    prepare?.(state);
  });
  t.after(f.dispose);
  async function command(op,payload,status=200) {
    const res=await f.command(op,payload);
    assert.equal(res.status,status,JSON.stringify(res.data));
    return res.data.data;
  }
  return {...f, command};
}

for(const legacyPeer of [false,true]) for(const firstBack of [old,peer]) {
  test(`old-schema automatic sibling (legacy peer=${legacyPeer}) is recoverable first as ${firstBack}`,async t=>{
    const f=fixture(t,{legacyPeer});
    await f.command("backup.preview",{backup:{state:f.disk()}});
    await f.command("task.delete",{id:old});
    assert.equal(f.disk().recovery[0].splitSiblings?.[0].id,peer);
    await f.command("task.delete",{id:peer});
    assert.deepEqual(f.disk().suppressedSessions,[sid]);
    f.restart();
    await f.command("task.restore",{id:firstBack});
    assert.deepEqual(f.disk().suppressedSessions,[],"the first legitimate sibling revives the shared source");
    await f.command("task.restore",{id:firstBack===old?peer:old});
    await f.command("backup.preview",{backup:{state:f.disk()}});
    assert.deepEqual(f.disk().tasks.filter(row=>row.sessions[0]?.id===sid).map(row=>row.id).sort(),[old,peer]);
  });
}

test("a new explicit owner on the original peer is not treated as a historical implicit sibling",async t=>{
  const f=fixture(t,{legacyPeer:true});
  await f.command("task.delete",{id:old});
  await f.command("task.relink",{id:peer,sessionIds:["new-primary"]});
  await f.command("task.relink",{id:peer,sessionIds:[sid]});
  const before=fs.readFileSync(f.stateFile);
  await f.command("task.restore",{id:old},409);
  assert.deepEqual(fs.readFileSync(f.stateFile),before);
});

test("an imported deletion with no observation of its sibling cannot waive an ownership conflict",async t=>{
  const f=fixture(t,{legacyPeer:true,prepare:state=>{
    const task=state.tasks.shift();
    state.recovery=[{kind:"delete",at:task.updatedAt,task,suppressed:[]}];
  }});
  const before=fs.readFileSync(f.stateFile);
  await f.command("task.restore",{id:old},409);
  assert.deepEqual(fs.readFileSync(f.stateFile),before);
});
