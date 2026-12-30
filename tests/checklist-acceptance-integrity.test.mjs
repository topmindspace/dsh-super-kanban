import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import { createKanbanService } from "../server/service.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const id = "card-0", peer = "card-1";
const step = (text, done, source = "manual") => ({ id: "s-" + text, text, done, source });
const matches = (f, taskId = id) => f.disk().tasks.find(row => row.id === taskId);
const acceptReceipts = task => task.history.filter(row => row.action === "accept" && row.by === "user");
const reopenReceipts = task => task.history.filter(row => row.kind === "status" && row.from === "done" && row.to === "in_progress");
function fixture(t, setup = () => {}) {
  const f = cardFixture({ createKanbanService, createStore, createEmptyState }, 2, state => {
    for (const task of state.tasks) task.subtasks = [];
    setup(state.tasks[0], state.tasks[1]);
  });
  t.after(f.dispose);
  return f;
}
async function ok(f, command, args = {}) {
  const r = await f.command(command, { id, ...args });
  assert.equal(r.status, 200, r.data.message); return r.data.data;
}
function source(f, todos) {
  const base = Date.now() - 60_000;
  const dir = path.join(f.home, "sessions", "synthetic", "session-0"), file = path.join(dir, SESSION_FILE_NAME);
  fs.mkdirSync(dir, { recursive: true });
  const events = [
    ["session", { id:"session-0", cwd:f.home, createdAt:base }],
    ["user/message", { content:[{ type:"text", text:"Check the delivery checklist." }] }],
    ["turn/start", { turn:1 }], ["todo/write", { todos:todos.map(([content, done]) => ({ content, status:done ? "completed" : "pending" })) }],
    ["turn/end", { reason:{ kind:"completed" } }],
  ].map(([type,data], i) => JSON.stringify({ type, data, seq:i+1, time:base+i }));
  const bytes = zstdCompressSync(Buffer.from(events.join("\n") + "\n")); fs.writeFileSync(file, bytes);
  return () => assert.deepEqual(fs.readFileSync(file), bytes, "the source transcript is read-only");
}

test("an archived acceptance cannot be reopened by add, uncheck, import or merge; each rejection is atomic", async t => {
  const f = fixture(t, (a,b) => { a.subtasks=[step("signed-off",true)]; b.subtasks=[step("deferred",false)]; });
  const verifySource = source(f, [["incoming", false]]);
  await ok(f, "task.accept"); await ok(f, "task.archive");
  const archived = matches(f), disk = fs.readFileSync(f.stateFile);
  for (const [op, args] of [
    ["task.addSubtask",{ text:"new follow-up" }], ["task.toggleSubtask",{ subtaskId:"s-signed-off", done:false }],
    ["task.importTodos",{}], ["task.merge",{ sourceId:peer, expectedSourceUpdatedAt:matches(f,peer).updatedAt }],
  ]) {
    const r = await f.command(op, { id, expectedUpdatedAt:archived.updatedAt, ...args });
    assert.equal(r.status, 409, op); assert.match(r.data.message, /恢复|restore/i);
    assert.deepEqual(fs.readFileSync(f.stateFile),disk,op);
    assert.deepEqual((await f.board()).data.tasks.find(task => task.id === id).subtasks, archived.subtasks,op);
  }
  f.restart();
  assert.deepEqual(matches(f),archived); assert.equal(f.disk().recovery.length,0); verifySource();
  // Not a read-only archive: metadata edits and retiring completed checklist entries remain supported.
  await ok(f, "task.update", {patch:{notes:"Correct typo"}});
  const removed = await ok(f,"task.removeSubtask", {subtaskId:"s-signed-off"});
  assert.equal(removed.acceptedAt, archived.acceptedAt);
  assert.equal(removed.status,"done"); assert.equal(removed.completionBasis,"user"); assert.equal(removed.archived,true);
  await ok(f,"task.archive",{archived:false});
  assert.equal((await ok(f,"task.addSubtask",{text:"new follow-up"})).status,"in_progress");
});

test("explicit import reopens an active acceptance once, preserves evidence/history, and prevents premature reacceptance", async t => {
  const f = fixture(t); const verify = source(f,[["Review new section",false],["Prior check",true]]);
  const accepted = await ok(f,"task.accept");
  const changed = await ok(f,"task.importTodos",{expectedUpdatedAt:accepted.updatedAt});
  assert.equal(changed.status,"in_progress"); assert.equal(changed.progress,50); assert.equal(changed.goal.status,"active");
  assert.equal(changed.completionBasis,null); assert.deepEqual(changed.lockedFields,accepted.lockedFields);
  assert.deepEqual(changed.evidence,accepted.evidence);
  assert.deepEqual(acceptReceipts(changed),acceptReceipts(accepted)); assert.equal(reopenReceipts(changed).length,1);
  assert.equal(changed.subtasks.filter(row=>!row.done).length,1);
  f.restart(); assert.deepEqual(matches(f),changed);
  const replay = await ok(f,"task.importTodos"); assert.equal(replay.updatedAt,changed.updatedAt);
  const before = fs.readFileSync(f.stateFile), stale=await f.command("task.accept",{id,expectedUpdatedAt:accepted.updatedAt});
  assert.equal(stale.status,409); assert.equal(stale.data.error,"revision-conflict");
  const refused=await f.command("task.accept",{id,expectedUpdatedAt:changed.updatedAt});
  assert.equal(refused.status,409); assert.match(refused.data.message,/子任务|subtask/i);
  assert.deepEqual(fs.readFileSync(f.stateFile),before);
  await ok(f,"task.toggleSubtask",{subtaskId:changed.subtasks.find(row=>!row.done).id,done:true});
  const final=await ok(f,"task.accept"); assert.equal(final.progress,100); assert.equal(final.status,"done");
  assert.equal(final.completionBasis,"user"); assert.equal(acceptReceipts(final).length,2); verify();
});

test("even an old accepted card cannot fast-path past open work or erase a pending review (including a mixed batch)",async t => {
  const f=fixture(t,(a,b)=>{
    b.subtasks=[step("from older release",false,"todo")]; b.status="done"; b.completionBasis="user";
    b.review={sessionId:"session-1",seq:3,at:Date.now(),kind:"completed"};
  });
  const old=matches(f,peer),before=fs.readFileSync(f.stateFile);
  for (const [op,p] of [["task.accept",{id:peer}],["task.batch",{ids:[id,peer],accept:true}]]) {
    const r=await f.command(op,p);assert.equal(r.status,409);assert.match(r.data.message,/子任务|subtask/i);
    assert.deepEqual(fs.readFileSync(f.stateFile),before);assert.deepEqual(matches(f,peer).review,old.review);
  }
  const closed=await ok(f,"task.toggleSubtask",{id:peer,subtaskId:"s-from older release",done:true});
  const accepted=await ok(f,"task.accept",{id:peer,expectedUpdatedAt:closed.updatedAt});
  assert.equal(accepted.status,"done");assert.equal(accepted.review,null);
});

test("legacy archived open items can be repaired in place; safely importing completed work does not unlock a signed-off card",async t=>{
  const f=fixture(t,a=>{
    a.status="done";a.archived=true;a.completionBasis="user";
    a.subtasks=[step("repair",false),step("remove",false)];
  });
  source(f,[["Extra historical evidence",true]]);
  const added=await ok(f,"task.importTodos");
  assert.ok(added.subtasks.some(row=>row.text==="Extra historical evidence"&&row.done));
  for(const record of [
    await ok(f,"task.toggleSubtask",{subtaskId:"s-repair",done:true}),
    await ok(f,"task.removeSubtask",{subtaskId:"s-remove"}),
  ]) {assert.equal(record.archived,true);assert.equal(record.status,"done");assert.equal(record.completionBasis,"user");}
  assert.equal(matches(f).progress,100);
  await ok(f,"task.archive",{id:peer});
  const active=await ok(f,"task.addSubtask",{id:peer,text:"Allowed on already-in-progress archive"});
  assert.equal(active.status,"in_progress");assert.equal(active.archived,true);
});
