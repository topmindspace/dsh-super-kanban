import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createKanbanService } from "../server/service.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const at = 1_800_000_000_000;
const pending = (sessionId, seq = 7) => ({ sessionId, seq, at, kind: "interrupted" });
function setup(t, prepare) {
  const f = cardFixture({ createKanbanService, createStore, createEmptyState }, 2, prepare);
  t.after(f.dispose);
  return f;
}
const merge = f => f.command("task.merge", {id:"card-0",sourceId:"card-1"});

test("merging cannot acknowledge a source result or discard either of two pending receipts", async t => {
  const f = setup(t, state => {
    state.tasks[0].review = pending("session-0", 0);
    state.tasks[1].review = pending("session-1");
    state.reviewSeen = {"session-1":7};
  });
  const before = fs.readFileSync(f.stateFile);
  const result = await merge(f);
  assert.equal(result.status, 409);
  assert.match(result.data.message, /原卡|original card/i);
  assert.deepEqual(fs.readFileSync(f.stateFile), before, "no partial write, recovery record or review watermark");
  f.restart();
  const {data:{tasks}} = await f.board();
  assert.deepEqual(tasks.map(row => row.review), [pending("session-0",0), pending("session-1")]);
  assert.equal((await f.command("task.acknowledgeReview", { id:"card-1", ...pending("session-1") })).status,200);
  const retry = await merge(f);
  assert.equal(retry.status, 200);
  assert.deepEqual(retry.data.data.review, pending("session-0",0));
});

test("an unbound target inherits the source primary and its exact unread result; undo after restart restores its original owner", async t => {
  const f = setup(t, state => {
    Object.assign(state.tasks[0], {sessions:[],primarySessionId:null});
    state.tasks[1].review=pending("session-1",0);
    state.reviewSeen={"session-1":5};
  });
  const result = await merge(f);
  assert.equal(result.status,200);
  assert.equal(result.data.data.primarySessionId,"session-1");
  assert.deepEqual(result.data.data.review,pending("session-1",0));
  assert.deepEqual(f.disk().reviewSeen,{"session-1":5}, "merging never marks an unread turn as seen");
  f.restart();
  assert.deepEqual((await f.board()).data.tasks[0].review,pending("session-1",0));
  assert.equal((await f.command("task.restore",{id:"card-1"})).status,200);
  assert.deepEqual(f.disk().tasks.map(row=>row.review),[null,pending("session-1",0)]);
});

test("an archived target cannot swallow a pending result even when it could adopt that primary",async t=>{
  const f=setup(t,state=>{Object.assign(state.tasks[0],{sessions:[],primarySessionId:null,archived:true});
    state.tasks[1].review=pending("session-1");});
  const before=fs.readFileSync(f.stateFile);
  assert.equal((await merge(f)).status,409);
  assert.deepEqual(fs.readFileSync(f.stateFile),before);
});
