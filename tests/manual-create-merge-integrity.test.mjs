import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import { createKanbanService } from "../server/service.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

function setup(t, count = 0, prepare) {
  const f = cardFixture({ createKanbanService, createStore, createEmptyState }, count, prepare);
  t.after(f.dispose);
  return f;
}
function log(f, id) {
  const dir = path.join(f.home, "sessions", "w", id);
  fs.mkdirSync(dir, { recursive: true });
  const data = { type: "session", seq: 1, time: Date.now(), data: { id, cwd: f.home, createdAt: Date.now() } };
  const file = path.join(dir, SESSION_FILE_NAME);
  fs.writeFileSync(file, zstdCompressSync(Buffer.from(JSON.stringify(data) + "\n")));
  return file;
}
const bytes = f => fs.readFileSync(f.stateFile);
const make = (f, draft) => f.command("task.create", draft);
const claims = (f, id) => f.disk().tasks.filter(row => row.sessions.some(s => s.id === id));
const item = (id, done, source = "manual") => ({ id, text: "Review migration", done, source, ...(source !== "manual" ? { doneByUser:true } : {}) });

test("a selected DSH session must exist and be free; the receipt survives changes to the live source", async t => {
  const f = setup(t), sid = "current-session", file = log(f, sid);
  const draft = {title: "Review", sessionId: sid, requestId: randomUUID()};
  const [one, two] = await Promise.all([make(f, draft), make(f, draft)]);
  assert.deepEqual([one.status, two.status], [200, 200]);
  assert.equal(one.data.data.primarySessionId, sid);
  assert.equal(one.data.data.id, two.data.data.id);
  assert.equal(claims(f, sid).length, 1);
  const id = one.data.data.id;
  assert.equal((await f.command("task.archive", {id})).status, 200);
  const before = bytes(f);
  const duplicate = await make(f, {title:"Second", sessionId:sid});
  assert.equal(duplicate.status, 409); assert.equal(duplicate.data.error, "busy");
  assert.match(duplicate.data.message, /关联任务|already linked/i);
  assert.deepEqual(bytes(f), before, "archived bindings still belong to the original task");
  fs.unlinkSync(file);
  for (const bad of [sid, "never-existed"]) {
    const missing = await make(f, {title:"New", sessionId:bad, requestId:randomUUID()});
    assert.equal(missing.status, 404); assert.equal(missing.data.error, "not-found");
    assert.deepEqual(bytes(f), before, "no unbound task; a cached session is not proof of availability");
  }
  for (const invalid of [42, "../nope"]) {
    assert.equal((await make(f,{title:"invalid",sessionId:invalid})).status, 400);
    assert.deepEqual(bytes(f), before);
  }
  f.restart();
  const beforeReplay = bytes(f);
  const replay = await make(f, draft);
  assert.equal(replay.status, 200); assert.equal(replay.data.data.id, id);
  assert.equal(replay.data.data.archived, true); assert.deepEqual(bytes(f), beforeReplay);
  const standalone = await make(f, {title:"Independent"});
  assert.equal(standalone.status, 200); assert.equal(standalone.data.data.primarySessionId,null);
});

test("concurrent different creation intents cannot claim a DSH session twice; an idea promotion remains editable", async t => {
  const f = setup(t), sid = "shared", file = log(f,sid);
  const pair = await Promise.all([1,2].map(i => make(f,{title:"Card "+i,sessionId:sid,requestId:randomUUID()})));
  assert.deepEqual(pair.map(r=>r.status).sort(), [200,409]);
  assert.equal(claims(f,sid).length,1);
  const idea = (await f.command("idea.add",{text:"Keep this draft"})).data.data;
  const before = bytes(f);
  const args = {id:idea.id,expectedUpdatedAt:idea.updatedAt,sessionId:sid};
  const failed = await f.command("idea.promote",args);
  assert.equal(failed.status,409); assert.deepEqual(bytes(f),before);
  fs.unlinkSync(file);
  assert.equal((await f.command("idea.promote",args)).status,404); assert.deepEqual(bytes(f),before);
  assert.equal(f.disk().ideas[0].done,false);
  assert.equal((await f.command("idea.promote",{id:idea.id,expectedUpdatedAt:idea.updatedAt})).status,200);
  assert.equal(f.disk().ideas[0].done,true);
});

test("explicit merges cannot discard opposite human checkbox decisions in either direction, even on an archived accepted target", async t => {
  const f = setup(t, 2, state=>{
    const [a,b] = state.tasks;
    a.subtasks=[item("reviewed",true)]; b.subtasks=[item("open",false,"todo")];
    a.status="done"; a.completionBasis="user"; a.archived=true;
  });
  const before = bytes(f);
  const merge = (id,sourceId) => f.command("task.merge",{id,sourceId});
  for(const [target,source] of [["card-0","card-1"],["card-1","card-0"]]) {
    const failed = await merge(target,source);
    assert.equal(failed.status,409); assert.equal(failed.data.error,"busy");
    assert.match(failed.data.message,/Review migration/);
    assert.deepEqual(bytes(f),before,"no partial status, checklist or undo receipt");
  }
  f.restart();
  assert.deepEqual(f.disk().tasks.map(t=>t.subtasks[0].done),[true,false]);
  const toggle = await f.command("task.toggleSubtask",{id:"card-1",subtaskId:"open",done:true});
  assert.equal(toggle.status,200);
  const merged = await merge("card-0","card-1");
  assert.equal(merged.status,200); assert.equal(merged.data.data.subtasks.length,1);
  assert.equal(merged.data.data.subtasks[0].done,true);
  assert.equal(merged.data.data.completionBasis,"user");
  assert.equal((await f.command("task.restore",{id:"card-1"})).status,200);
  assert.deepEqual(f.disk().tasks.map(t=>t.subtasks[0].id),["reviewed","open"]);
});
