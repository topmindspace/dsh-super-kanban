import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createKanbanService } from "../server/service.mjs";
import { createStore, createEmptyState, HISTORY_LIMIT } from "../server/store.mjs";
import { currentAcceptanceReceipt, proposalKey } from "../server/acceptance.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const id = "card-0", stamp = "2026-02-01T12:00:00.000Z";
const fixture = (t, n=1, init = () => {}) => {
  const f = cardFixture({createStore, createEmptyState, createKanbanService},n,state => {
    for (const task of state.tasks) task.subtasks=[];
    init(state);
  });
  t.after(f.dispose);
  return f;
};
const ok = async (f,op,p) => {
  const {status,data} = await f.command(op,p);
  assert.equal(status,200,data.message);return data.data;
};
const get = (f, key=id) => f.disk().tasks.find(card => card.id === key);
const accepts = task => task.history.filter(entry => entry.action === "accept");

test("a pending DSH proposal protects the accepted fields on older readers without changing live user locks", async t => {
  const proposal = { title: "Booth application", goal: "Book a booth", subtasks: [], nextSteps: ["Send proof"],
    engine: "llm", sessionId: "session-0", seq: 14 };
  proposal.id = proposalKey(proposal);
  const locks = ["goal", "priority", "status"];
  const f = fixture(t, 2, state => {
    for (const card of state.tasks) Object.assign(card, { acceptedAt: stamp, completionBasis: "user", status: "done",
      lockedFields: locks.slice() });
    state.tasks[0].scopeProposal = proposal;
  });
  const stored = get(f);
  for (const key of ["title", "goal", "status", "nextSteps", "subtasks", "progress", "keyFacts"])
    assert.ok(stored.lockedFields.includes(key), "a pre-proposal reader can overwrite " + key);
  assert.deepEqual(get(f, "card-1").lockedFields, locks);
  await ok(f, "task.update", { id: "card-1", patch: { notes: "An unrelated edit" } });
  f.restart();
  const live = (await f.board()).data.tasks.find(row => row.id === id);
  assert.deepEqual(live.lockedFields, locks);
  assert.deepEqual(live.scopeProposal, proposal);
  assert.deepEqual((await f.get("/export")).data.state.tasks.find(row => row.id === id).lockedFields, locks);
  await ok(f, "task.resolveScope", { id, proposalId: proposal.id, action: "ignore",
    expectedUpdatedAt: live.updatedAt, expectedCreatedAt: live.createdAt });
  assert.deepEqual(get(f).lockedFields, locks);
  assert.equal(get(f).acceptedAt, stamp);
});

for (const action of ["delete", "merge"]) {
  test("DSH protects the original scope in a " + action + " snapshot before an older reader can undo it", async t => {
    const proposal = { title: "Booth", goal: "Apply for a booth", subtasks: [], nextSteps: ["Submit the form"],
      engine: "rules", sessionId: "session-0", seq: 14 };
    proposal.id = proposalKey(proposal);
    const f = fixture(t, 1, state => Object.assign(state.tasks[0], { status: "done", completionBasis: "user",
      acceptedAt: stamp, scopeProposal: proposal, lockedFields: ["status"] }));
    const sourceId = action === "merge" ? (await ok(f, "task.create", { title: "Extra note" })).id : id;
    await ok(f, "task." + action, { id, sourceId });
    const field = action === "merge" ? "beforeTarget" : "task";
    const snapshot = f.disk().recovery[0][field];
    assert.equal(snapshot.id, id);
    for (const key of ["title", "goal", "status", "nextSteps", "subtasks", "progress", "keyFacts"])
      assert.ok(snapshot.lockedFields.includes(key), key);
    f.restart();
    const exported = (await f.get("/export")).data.state.recovery[0][field];
    assert.deepEqual(exported.lockedFields, ["status"]);
    assert.deepEqual(exported.scopeProposal, proposal);
    await ok(f, "task.restore", { id: sourceId });
    const live = (await f.board()).data.tasks.find(row => row.id === id);
    assert.equal(live.acceptedAt, stamp);
    assert.deepEqual(live.lockedFields, ["status"]);
    assert.deepEqual(live.scopeProposal, proposal);
  });
}

test("manual Done is not a receipt: explicit acceptance commits once, survives bounded history, backup restore and restart", async t => {
  const f=fixture(t);
  const manual=await ok(f,"task.move",{id,status:"done"});
  assert.equal(currentAcceptanceReceipt(manual),null);
  assert.equal(manual.acceptedAt,undefined);
  const terms=await ok(f,"task.update",{id,patch:{acceptanceCriteria:"Check the report before first acceptance"}});
  assert.equal(terms.needsAcceptanceReview,undefined,"a manual Done never implies an earlier acceptance");
  assert.equal(terms.acceptedAt,undefined);
  const accepted=await ok(f,"task.confirmCompleted",{id,expectedUpdatedAt:terms.updatedAt});
  assert.equal(accepts(accepted).length,1);
  assert.ok(accepted.lockedFields.includes("status"));
  assert.equal(accepted.acceptedAt,accepts(accepted)[0].at);
  assert.ok(Number.isFinite(Date.parse(accepted.acceptedAt)));
  const same=await ok(f,"task.accept",{id,expectedUpdatedAt:accepted.updatedAt});
  assert.equal(same.updatedAt,accepted.updatedAt);
  assert.equal(accepts(same).length,1);
  for (let i=0;i<HISTORY_LIMIT+1;i++) await ok(f,"task.update",{id,patch:{notes:"new note "+i}});
  const after=get(f); assert.equal(accepts(after).length,0);assert.equal(after.acceptedAt,accepted.acceptedAt);
  const backup={state:f.disk()};
  await ok(f,"task.move",{id,status:"in_progress"});
  assert.equal(get(f).acceptedAt,undefined);
  const preview=await ok(f,"backup.preview",{backup});await ok(f,"backup.restore",{backup,...preview});
  f.restart();
  const restored=(await f.board()).data.tasks[0];
  assert.equal(currentAcceptanceReceipt(restored)?.at,accepted.acceptedAt);
  assert.equal((await ok(f,"task.accept",{id})).updatedAt,restored.updatedAt);
});

test("only the latest real legacy acceptance qualifies; reopening, unfinished or changed terms never retain it", async t => {
  const human = {kind:"status",from:"blocked",to:"done",by:"user",note:"Accept",at:stamp};
  const f=fixture(t,3,state => {
    for (const card of state.tasks) Object.assign(card,{status:"done",completionBasis:"user",history:[human]});
    state.tasks[1].acceptedAt=stamp;
    state.tasks[1].history=[human,{kind:"status",to:"in_progress",by:"user"},{kind:"status",to:"done",by:"user",note:"Moved"}];
    state.tasks[2].history=[];
  });
  assert.equal(get(f).acceptedAt,stamp);assert.equal(get(f,"card-1").acceptedAt,undefined);assert.equal(get(f,"card-2").acceptedAt,undefined);
  const unlocked=await ok(f,"task.unlock",{id,fields:["status"]});
  assert.equal(unlocked.acceptedAt,stamp,"unlocking permits a future change, it is not itself a new verdict");
  const added=await ok(f,"task.addSubtask",{id,text:"Really check"});
  assert.equal(added.status,"in_progress");assert.equal(added.acceptedAt,undefined);
  let result=await f.command("task.confirmCompleted",{id});assert.equal(result.status,409);
  assert.equal(get(f).acceptedAt,undefined);
  await ok(f,"task.toggleSubtask",{id,subtaskId:get(f).subtasks[0].id,done:true});
  const done=await ok(f,"task.accept",{id});
  assert.ok(done.acceptedAt);
  const changed=await ok(f,"task.update",{id,patch:{acceptanceCriteria:"Check additional output"}});
  assert.equal(changed.status,"done");assert.equal(changed.needsAcceptanceReview,true);assert.equal(changed.acceptedAt,undefined);
  const final=await ok(f,"task.accept",{id});
  assert.ok(final.acceptedAt);assert.equal(accepts(final).length,2);
});

test("guarded mixed batch is atomic on stale revisions and open checklists and creates one receipt per selected card", async t => {
  const f=fixture(t,2), second="card-1";
  const manual=await ok(f,"task.update",{id,patch:{status:"done"}});
  const open=await ok(f,"task.addSubtask",{id:second,text:"Review tests"});
  const args={ids:[id,second],revisions:{[id]:manual.updatedAt,[second]:open.updatedAt}};
  const before=fs.readFileSync(f.stateFile);
  assert.equal((await f.command("task.confirmCompleted",args)).status,409);
  assert.deepEqual(fs.readFileSync(f.stateFile),before);
  const checked=await ok(f,"task.toggleSubtask",{id:second,subtaskId:open.subtasks[0].id,done:true});
  assert.equal((await f.command("task.confirmCompleted",args)).status,409);
  assert.equal(get(f).acceptedAt,undefined);
  args.revisions[second]=checked.updatedAt;
  assert.equal((await ok(f,"task.confirmCompleted",args)).count,2);
  assert.ok(f.disk().tasks.every(task=>task.acceptedAt && accepts(task).length===1));
});

test("edits to an accepted goal or next step invalidate the receipt even after history rotates", async t => {
  const f = fixture(t);
  for (const patch of [{ goal: "A different assignment" }, { nextSteps: ["Review the new brief"] }]) {
    const accepted = await ok(f, "task.accept", { id });
    for (let i = 0; i <= HISTORY_LIMIT; i++) await ok(f, "task.update", { id, patch: { notes: String(i) } });
    assert.equal(get(f).acceptedAt, accepted.acceptedAt);
    const changed = await ok(f, "task.update", { id, patch });
    assert.equal(currentAcceptanceReceipt(changed), null);
    assert.equal(changed.needsAcceptanceReview, true);
  }
});
