import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture, request } from "./helpers/card-write-fixture.mjs";

const fixture = t => {
  const f = cardFixture({ createKanbanService, createEmptyState, createStore }, 2);
  t.after(f.dispose);
  return f;
};
const ctx = { logger: { warn() {}, info() {} } };
test("DSH checks restore point bytes at preview and at commit and identifies older snapshots without a digest", async t => {
  const f = fixture(t);
  assert.equal((await f.command("board.reset", { rescan: false })).status, 200);
  const [point] = (await f.command("backup.points")).data.data;
  const dir = path.join(path.dirname(f.stateFile), "backups");
  const file = path.join(dir, point.id);
  const original = fs.readFileSync(file, "utf8");
  const current = fs.readFileSync(f.stateFile);
  const read = id => f.command("backup.preview", { restorePointId: id });
  const preview = await read(point.id);
  assert.equal(preview.status, 200);
  assert.equal(preview.data.data.legacyPoint, undefined);
  const damaged = JSON.parse(original);
  damaged.state.tasks = [];
  fs.writeFileSync(file, JSON.stringify(damaged));
  assert.equal((await read(point.id)).status, 400);
  assert.equal((await f.command("backup.restore", { restorePointId: point.id, ...preview.data.data })).status, 400);
  assert.deepEqual(fs.readFileSync(f.stateFile), current);
  assert.deepEqual(fs.readdirSync(dir), [point.id]);
  // A digest can also happen to look like a UUID. Don't let a current
  // snapshot with a bad digest bypass verification via that fallback.
  const uuidName = "point-1700000000000-restore-00000000-0000-4000-8000-000000000000.json";
  fs.writeFileSync(path.join(dir, uuidName), original);
  assert.equal((await read(uuidName)).status, 400);
  const legacy = JSON.parse(original);
  delete legacy.state.externalImportExclusions;
  for (const name of [uuidName, "before-restore.json"]) {
    fs.writeFileSync(path.join(dir, name), JSON.stringify(legacy));
    const older = await read(name);
    assert.equal(older.status, 200);
    assert.equal(older.data.data.legacyPoint, true);
    assert.equal(older.data.data.incoming, 2);
  }
  assert.deepEqual(fs.readFileSync(f.stateFile), current);
});

test("outdated host cannot create or evict a restore point when its reset or file restore cannot commit", async t => {
  for (const op of ["board.reset", "backup.restore"]) await t.test(op, async sub => {
    const f = fixture(sub);
    const store = createStore({ dshHome: f.home });
    const stale = createKanbanService({ ctx });
    try {
      const backup = { state: f.disk() };
      const preview = await request(stale, "/command", { op: op === "board.reset" ? "board.resetPreview" : "backup.preview", payload: { backup } });
      assert.equal(preview.status, 200);
      assert.equal((await f.command("task.create", {title:"new on the other host"})).status, 200);
      const before = fs.readFileSync(f.stateFile);
      const rejected = await request(stale, "/command", { op, payload: { backup, ...preview.data.data, rescan: false } });
      assert.equal(rejected.status, 409);
      assert.equal(rejected.data.error, "storage-conflict");
      assert.deepEqual(fs.readFileSync(f.stateFile), before);
      assert.deepEqual(store.listRestorePoints(), [], op+" wrote an outdated restore point");
    } finally { stale.stop(); }
  });
});

test("repeated failed reset preserves earlier recovery points and only successful reset rotates retention", async t => {
  const f = fixture(t);
  const store = createStore({ dshHome: f.home });
  for(let i=0;i<10;i++) {
    assert.equal((await f.command("task.create",{title:"distinct "+i})).status,200);
    assert.equal((await f.command("board.reset",{rescan:false})).status,200);
  }
  const prior=store.listRestorePoints();
  assert.equal(prior.length,10);
  const before=fs.readFileSync(f.stateFile);
  const rename=fs.renameSync;
  const fault=t.mock.method(fs,"renameSync",(src,dst)=>{
    if (dst===f.stateFile) throw Object.assign(new Error("synthetic failed state rename"),{code:"EIO"});
    return rename(src,dst);
  });
  try {
    for(let i=0;i<3;i++) assert.equal((await f.command("board.reset",{rescan:false})).status,503);
  } finally {fault.mock.restore();}
  assert.deepEqual(fs.readFileSync(f.stateFile),before);
  const failed=store.listRestorePoints();
  assert.ok(prior.every(old=>failed.some(p=>p.id===old.id)),"unsuccessful reset evicted a useful recovery point");
  assert.equal(failed.length,11,"repeated failures should reuse the same pre-change snapshot");
  assert.deepEqual(store.readRestorePoint(failed.find(p=>!prior.some(old=>old.id===p.id)).id),JSON.parse(before));
  assert.equal((await f.command("board.reset",{rescan:false})).status,200);
  assert.equal(store.listRestorePoints().length,10);
});

test("the reviewed recovery row never restores a re-deleted card, even if name and ID stayed the same", async t => {
  const f = fixture(t);
  const cmd = (op,payload) => f.command(op,payload);
  const row = async () => (await f.board()).data.maintenance.recovery.find(x=>x.id==="card-0");
  assert.equal((await cmd("task.delete",{id:"card-0"})).status,200);
  const original=await row();
  assert.ok(original.receipt);
  assert.equal((await cmd("task.update",{id:"card-1",patch:{notes:"unrelated board edit"}})).status,200);
  assert.equal((await cmd("task.restoreReviewed",{id:original.id,receipt:original.receipt})).status,200);
  assert.equal((await cmd("task.delete",{id:"card-0"})).status,200);
  const again=await row();
  assert.notEqual(again.receipt, original.receipt);
  const before=fs.readFileSync(f.stateFile);
  const stale=await cmd("task.restoreReviewed",{id:original.id,receipt:original.receipt});
  assert.equal(stale.status,409);
  assert.deepEqual(before,fs.readFileSync(f.stateFile));
  assert.equal((await cmd("task.restoreReviewed",{id:again.id,receipt:again.receipt})).status,200);
});

test("restoring a whole board invalidates a reviewed recovery row even when the recovered entry itself is identical",async t=>{
  const f=fixture(t);
  await f.command("task.delete",{id:"card-0"});
  const row=(await f.board()).data.maintenance.recovery[0];
  const backup={state:f.disk()};
  const confirmation=(await f.command("backup.preview",{backup})).data.data;
  assert.equal((await f.command("backup.restore",{backup,...confirmation})).status,200);
  assert.equal((await f.command("task.restoreReviewed",{id:row.id,receipt:row.receipt})).status,409);
  assert.equal(f.disk().tasks.some(task=>task.id===row.id),false);
});

test("merging a supporting session cannot present its failed turn as the primary session's status", async t=>{
  const f=cardFixture({createKanbanService,createEmptyState,createStore},2,state=>{
    state.tasks[0].sessionContext=null;
    state.tasks[1].sessionContext={sessionId:"session-1",isLive:false,lastTurnEnd:"error"};
  });
  t.after(f.dispose);
  const response=await f.command("task.merge",{id:"card-0",sourceId:"card-1"});
  assert.equal(response.status,200);
  const task=response.data.data;
  assert.equal(task.primarySessionId,"session-0");
  assert.equal(task.sessions.length,2);
  assert.equal(task.sessionContext??null,null);
  assert.equal(f.disk().tasks[0].sessionContext??null,null);
});


test("the inherited primary keeps its own context, old mismatched persisted context is ignored",async t=>{
  const f=cardFixture({createKanbanService,createEmptyState,createStore},3,state=>{
    state.tasks[0].sessions=[]; state.tasks[0].primarySessionId=null;
    state.tasks[1].sessionContext={sessionId:"session-1",isLive:false,lastTurnEnd:"completed"};
    state.tasks[2].sessionContext={sessionId:"session-1",isLive:true,lastTurnEnd:"error"};
  });
  t.after(f.dispose);
  const rows=(await f.board()).data.tasks;
  assert.equal(rows.find(task=>task.id==="card-2").sessionContext,null);
  const result=await f.command("task.merge",{id:"card-0",sourceId:"card-1"});
  assert.equal(result.status,200);
  assert.equal(result.data.data.primarySessionId,"session-1");
  assert.equal(result.data.data.sessionContext.lastTurnEnd,"completed");
});
