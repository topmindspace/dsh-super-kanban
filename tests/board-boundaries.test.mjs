import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createKanbanService } from "../server/service.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { request, cardFixture } from "./helpers/card-write-fixture.mjs";
import { analysisText } from "../server/analysis-text.mjs";
import { mergeArtifacts } from "../server/task-merge.mjs";
import { decodeId, json } from "../server/http.mjs";

function home(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(),"sk-boundary-"));
  t.after(() => fs.rmSync(folder,{recursive:true,force:true}));
  return folder;
}

test("neither a backup nor a merged artifact is authority to inspect a file", t => {
  const probes = [];
  t.mock.method(fs, "existsSync", value => { probes.push(value); return true; });
  const artifacts = mergeArtifacts([{name:"historical", absPath:"/outside/example", missing:true}], [{name:"note",absPath:"//invalid/share"}]);
  assert.deepEqual(probes, []);
  assert.equal(artifacts[0].missing, true);
});

test("route and cache ids cannot select inherited properties or path components", t => {
  const store = createStore({dshHome:home(t)});
  store.saveState(createEmptyState());
  const ids = ["__proto__","constructor","prototype",".","..","toString"];
  const sessions = Object.fromEntries([...ids,"ok"].map(id => [id,{meta:{id}}]));
  fs.writeFileSync(path.join(store.dir,"sessions-cache.json"), JSON.stringify({version:2,sessions}));
  const loaded = store.load().cache.sessions;
  assert.deepEqual(Object.keys(loaded), ["ok"]);
  assert.equal(Object.getPrototypeOf(loaded), null);
  for (const id of ids) assert.equal(decodeId(id),null);
  assert.equal(decodeId("%2e%2e"),null);
});

test("DSH state links disable writes without changing the linked document", t => {
  for (const kind of ["hard","symbolic"]) {
    if (kind === "symbolic" && process.platform === "win32") continue;
    const dshHome = home(t);
    const store = createStore({dshHome});
    store.saveState(createEmptyState());
    const other = path.join(dshHome,"other.json");
    fs.renameSync(store.stateFile,other);
    fs[kind === "hard" ? "linkSync" : "symlinkSync"](other,store.stateFile);
    const original = fs.readFileSync(other);
    assert.equal(store.load().stateWriteBlocked,true);
    assert.throws(() => store.saveState(createEmptyState()));
    assert.deepEqual(fs.readFileSync(other), original);
  }
});

test("backup operations through JSON cannot race an uploaded file", async t => {
  let service;
  const board = cardFixture({createStore,createEmptyState,createKanbanService: options => (service = createKanbanService(options))},1);
  t.after(board.dispose);
  const req = Object.assign(new EventEmitter(),{headers:{"content-type":"application/json"}});
  const res = {writeHead(){}, end(){}};
  const active = service.handle(req,res,{route:"/backup/preview", method:"POST"});
  try {
    for (const route of ["/backup","/command"]) for (const op of ["backup.restore","backup.preview"]) {
      assert.equal((await request(service,route,{op,payload:{}})).status,409);
    }
    assert.equal((await board.command("task.pin",{id:"card-0",pinned:true})).status,200);
  } finally { req.emit("end"); await active; }
});

test("a standalone web client cannot request system backup commands", async t => {
  const service = createKanbanService({runtime:{kind:"standalone", dataDir:home(t)}});
  t.after(() => service.stop());
  const response = await request(service,"/backup-schedule",{op:"agent"});
  assert.equal(response.status,403);
});

test("outbound text masks standalone cloud credentials and query keys", () => {
  const samples = ["AK"+"IA"+"B".repeat(16), "AI"+"za"+"X".repeat(35), "ey"+"J"+"x".repeat(12)+".abcdefgh.abcdefgh"];
  for(const sample of samples) assert.equal(analysisText(sample),"[…]");
  assert.equal(analysisText("https://example.org/?key=abc&item=1"),"https://example.org/?key=[…]&item=1");
});
test("an oversized upload cannot reuse the connection", () => {
  let headers;
  json({writeHead(_,h){headers=h;}, end(){}},413,{});
  assert.equal(headers.Connection,"close");
});

test("invalid delivery history blocks DSH backup preview and replacement before normalization", async t => {
  let service;
  const board = cardFixture({createStore, createEmptyState, createKanbanService: options => (service = createKanbanService(options))}, 2);
  t.after(board.dispose);
  const original = fs.readFileSync(board.stateFile);
  const exported = (await request(service, "/export")).data;
  const { expectedSavedAt, backupHash } = (await board.command("backup.preview", { backup: exported })).data.data;
  for (const position of ["active", "deleted", "beforeTarget"]) {
    const backup = structuredClone(exported);
    const [active, deleted] = backup.state.tasks;
    const beforeTarget = structuredClone(active);
    backup.state.tasks = [active];
    backup.state.recovery = [{ kind: "merge", task: deleted, beforeTarget, at: active.createdAt, targetUpdatedAt: active.updatedAt }];
    const task = { active, deleted, beforeTarget }[position];
    task.deliverySeries = [{ key: "damaged", versions: [{}] }];
    for (const op of ["backup.preview", "backup.restore"]) {
      const response = await board.command(op, { backup, expectedSavedAt, backupHash });
      assert.equal(response.status, 400, position + " " + op);
      assert.deepEqual(fs.readFileSync(board.stateFile), original);
    }
  }
});
