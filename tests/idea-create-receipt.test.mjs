import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import vm from "node:vm";
import { createKanbanService } from "../server/service.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const padSource = readFileSync(new URL("../client/idea-pad.js", import.meta.url), "utf8");
function service(t) { const f = cardFixture({ createStore, createEmptyState, createKanbanService }, 0); t.after(f.dispose); return f; }
function composer(command) {
  return vm.runInNewContext(padSource + "\nsaveIdeaDraft", { command, t: s => s, newCreationIntentId: randomUUID });
}
test("idea creation has durable per-action receipts; exact replay preserves later content, pin, done and file", async t => {
  const f = service(t), requestId = randomUUID(), text = "  A local note  ";
  assert.equal((await f.board()).data.capabilities.ideaCreateReceipts, true);
  const args = { requestId, text };
  const results = await Promise.all([f.command("idea.add", args), f.command("idea.add", args)]);
  assert.deepEqual(results.map(r => r.data.data.id), [requestId, requestId]); assert.equal(f.disk().ideas.length, 1);
  assert.equal((await f.command("idea.update", { id: requestId, text: "Edited by owner", pinned: true, done: true })).status, 200);
  f.restart();
  const before = readFileSync(f.stateFile), ino = statSync(f.stateFile, { bigint: true }).ino;
  const replay = await f.command("idea.add", { requestId: requestId.toUpperCase(), text: text.trim(), ifMissingAt: "earlier" });
  assert.deepEqual([replay.status,replay.data.data.text,replay.data.data.pinned,replay.data.data.done], [200,"Edited by owner",true,true]);
  assert.equal((await f.command("idea.add", { requestId, text: "Other" })).status, 409);
  assert.equal((await f.command("idea.add", { requestId: "not-a-uuid", text })).status, 400);
  assert.deepEqual(readFileSync(f.stateFile), before); assert.equal(statSync(f.stateFile, { bigint: true }).ino, ino);
  assert.equal((await f.command("idea.add", { requestId: randomUUID(), text })).status, 200);
  assert.equal((await f.command("idea.add", { text })).status, 200); assert.equal(f.disk().ideas.length, 3);
});
test("ambiguous delivery, closing and reopening a draft, deliberate equal text, and a later delete", async t => {
  const f = service(t), initial = (await f.board()).data, slot = {current:null}, requests = [];
  let drop = true;
  const save = composer(async (op,args) => {
    requests.push(args); const result = await f.command(op, args);
    if (drop) { drop = false; throw new Error("delivery lost"); }
    if (result.status !== 200) throw Object.assign(new Error(result.data.message), { code:result.data.error });
    return result.data;
  });
  await assert.rejects(save(slot, "  note", initial), /重试/);
  assert.equal(f.disk().ideas.length,1);
  const id = requests[0].requestId;
  await f.command("idea.update", { id, text:"changed", done:true });
  const replay = await save(slot, "note ", (await f.board()).data);
  assert.equal(requests[1].requestId,id); assert.equal(requests[1].ifMissingAt,initial.storage.savedAt);
  assert.equal(replay.data.text,"changed"); assert.equal(slot.current,null); assert.equal(f.disk().ideas.length,1);
  drop = true;
  await assert.rejects(save(slot,"note",(await f.board()).data),/重试/); assert.equal(f.disk().ideas.length,2);
  const second = requests[2].requestId; assert.notEqual(second,id);
  await f.command("idea.delete", { id:second });
  await assert.rejects(save(slot,"note",(await f.board()).data),/核对/);
  await assert.rejects(save(slot,"note",(await f.board()).data),/核对/);
  assert.equal(requests.length,4); assert.equal(f.disk().ideas.length,1);
});
test("legacy lost acknowledgement and a wrong ID never clear the draft or resubmit it blindly", async () => {
  for (const mode of ["legacy","wrong-id"]) {
    let calls = 0; const board = { capabilities:{ideaCreateReceipts:mode!=="legacy"} }, slot={current:null};
    const save = composer(async () => { calls++; if(mode==="legacy") throw new Error("lost");
      return {data:{id:randomUUID(),text:"written by older host",done:false,pinned:false}}; });
    await assert.rejects(save(slot,"my draft",board),/核对/); await assert.rejects(save(slot,"my draft",board),/核对/);
    assert.equal(calls,1); assert.equal(slot.current.key,"my draft");
  }
});

test("an idea reviewed before same-ID replacement cannot update, delete, promote or bulk-clear the replacement", async t => {
  const f = service(t);
  const card = (await f.command("idea.add",{text:"Same label"})).data.data;
  const unrelated = (await f.command("idea.add",{text:"Other"})).data.data;
  await f.command("idea.update",{id:unrelated.id,done:true});
  await f.command("idea.delete",{id:card.id});
  const recreated = (await f.command("idea.add",{requestId:card.id,text:card.text})).data.data;
  assert.notEqual(recreated.createdAt,card.createdAt);
  // A restored backup can carry the same revision as a formerly reviewed record.
  // Supply the apparently current revision; creation identity must still be checked.
  const ref = {id:card.id,expectedUpdatedAt:recreated.updatedAt,expectedCreatedAt:card.createdAt};
  for(const [op, extra] of [["idea.update",{text:"Unsaved draft"}],["idea.promote",{title:"Never create"}],["idea.delete",{}]]) {
    const res=await f.command(op,{...ref,...extra});
    assert.deepEqual([res.status,res.data.error],[409,"revision-conflict"]);
  }
  const current = (await f.command("idea.update",{id:card.id,done:true,expectedCreatedAt:recreated.createdAt})).data.data;
  const other = f.disk().ideas.find(row=>row.id===unrelated.id);
  const clear=await f.command("idea.clearDone",{items:[{id:other.id,expectedUpdatedAt:other.updatedAt,expectedCreatedAt:other.createdAt},
    {...ref,expectedUpdatedAt:current.updatedAt}]});
  assert.equal(clear.status,409); assert.equal(clear.data.error,"revision-conflict");
  assert.equal(f.disk().tasks.length,0); assert.equal(f.disk().ideas.length,2);
  assert.equal(f.disk().ideas.find(row=>row.id===card.id).text,card.text);
});
