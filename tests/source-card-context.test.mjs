import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { directory, stamp, privateText, ids, syntheticIndexes } from "./helpers/source-indexes.mjs";
import { randomUUID } from "node:crypto";
import { readLocalIndex } from "../server/local-sources.mjs";
import { createKanbanService } from "../server/service.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";
import { createMiniMaxIndex } from "./helpers/minimax-index.mjs";

const projectId = "p_" + randomUUID();
const scope = "project:"+projectId, key = {scope, directory, tool:"antigravity"};
test("all six index adapters distinguish an absent title from a real ID-shaped title and expose no body", async t => {
  const { tools, read } = syntheticIndexes(t);
  for (const tool of tools.filter(tool => tool !== "claude")) {
    const {rows} = await read({tool,directory});
    assert.deepEqual(rows.map(r=>[r.title,r.titleFallback]), [[ids[0],true],[ids[1],false]],tool);
    assert.ok(!JSON.stringify(rows).includes(privateText));
  }
  const {rows} = await read({tool:"claude",directory});
  assert.deepEqual(rows.map(r=>r.titleFallback),[true,false]);
  assert.ok(!JSON.stringify(rows).includes(privateText));
});

function board(t, reader, connections = [key]) {
  const f = cardFixture({createStore,createEmptyState,createKanbanService:
    opts=>createKanbanService({...opts,localPreview:reader})},0,state=>{
      state.projects=[{id:projectId,name:"Synthetic"}]; state.localSources=connections.map(c=>({...c,ignored:[]}));
    });
  t.after(f.dispose);
  const run = async(op,payload) => {
    const response=await f.command(op,payload);
    assert.equal(response.status,200,op+": "+JSON.stringify(response.data));
    return response.data.data;
  };
  return {...f,run,preview:()=>run("source.preview",{...key,existingOnly:true})};
}
const row = (nativeId,title = nativeId,extra={}) => ({tool:key.tool,directory,nativeId,title,at:stamp,...extra});

test("identical IDs in six external tools stay separate through discovery, capture, restart and DSH handoff", async t => {
  const { tools, read } = syntheticIndexes(t);
  const f = board(t, read, []);
  const discovery = await f.run("source.directories", { tools });
  assert.deepEqual(discovery.directories.map(row => [row.directory, row.tools]), [[directory, tools]]);
  const preview = await f.run("source.preview", { scope, directory, tools });
  assert.deepEqual(preview.tools, tools);
  const saved = new Map();
  for (const tool of tools) {
    const page = await f.run("source.list", { scope, directory, tool, filter:"new", query: ids[1] });
    assert.deepEqual(page.rows.map(row => [row.tool, row.nativeId]), [[tool, ids[1]]]);
    const create = () => f.run("source.apply", { token: page.token, nativeId: ids[1], action: "create" });
    const task = await create();
    assert.equal(task.projectId, projectId);
    assert.equal((await create()).id, task.id);
    saved.set(tool, task.id);
  }
  f.restart();
  const tasks = (await f.board()).data.tasks;
  assert.equal(tasks.length, tools.length);
  assert.ok(!JSON.stringify(f.disk()).includes(privateText));
  for (const task of tasks) {
    const [ref] = task.externalRefs;
    assert.equal(task.externalRefs.length, 1);
    assert.equal(task.id, saved.get(ref.tool));
    assert.equal(ref.nativeId, ids[1]);
    assert.equal(task.sessions?.length || 0, 0);
    const draft = await f.run("task.continuePrompt", {id:task.id, target:"newSession"});
    assert.equal(draft.sessionId, null);
    assert.equal(draft.target, "newSession");
    assert.ok(!draft.prompt.includes(privateText) && !draft.prompt.includes(directory));
    assert.equal((await f.command("task.continuePrompt", {id:task.id, sessionId:ref.nativeId})).status, 400);
  }
});

test("creating from one external index row records user-initiated import; linking or replay cannot rewrite a card's creation", async t => {
  const f=board(t,async()=>({rows:[row("import","Research plan",{summary:privateText}), row("linked","Associated title"),
    row("wrong-tool","Wrong source",{tool:"opencode"}),row("wrong-dir","Wrong folder",{directory:path.dirname(directory)})],
    unexpectedTranscript:privateText}));
  const page=await f.preview();
  assert.deepEqual(page.rows.map(r=>r.nativeId),["import","linked"]);
  assert.ok(!JSON.stringify(page).includes(privateText));
  const create = ()=>f.run("source.apply",{token:page.token,nativeId:"import",action:"create"});
  const source=await create();
  assert.equal(source.creationSource,"local-tool"); assert.equal(source.creationTrigger,"manual");
  assert.equal(source.history.find(e=>e.kind==="create")?.by,"user");
  assert.equal(source.goal?.text,""); assert.equal(source.progress,null); assert.equal(source.ai,null);
  assert.equal((await create()).id,source.id);
  const manual=await f.run("task.create",{title:"Plain card",projectId,creationTrigger:"manual",creationSource:"local-tool"});
  const linked=await f.run("source.apply",{token:page.token,nativeId:"linked",action:"link",id:manual.id,expectedUpdatedAt:manual.updatedAt});
  assert.equal(linked.creationSource,"manual"); assert.equal(linked.creationTrigger,undefined);
  assert.equal((await f.run("source.apply",{token:page.token,nativeId:"linked",action:"create"})).id,manual.id);
  f.restart();
  const saved=(await f.board()).data.tasks;
  assert.equal(saved.find(c=>c.id===source.id).creationTrigger,"manual");
  assert.ok(!JSON.stringify(f.disk()).includes(privateText));
});

test("an identified SQLite placeholder gains a real title; missing labels never erase a known one or replace manual/ID-shaped titles", async t => {
  const longId="a".repeat(100);
  let rows=[row(longId,longId,{titleFallback:true}),row("id-shaped"),row("locked","locked",{titleFallback:true}),
    row("manual","manual",{titleFallback:true}),row("named","Real heading"),row("restored-id","restored-id",{titleFallback:true})];
  const f=board(t,async()=>({rows}));
  const {token}=await f.preview();
  const action = (nativeId,more={})=>f.run("source.apply",{token,nativeId,action:"create",...more});
  const p=await action(longId), s=await action("id-shaped"), l=await action("locked"), n=await action("named");
  const typed=await action("restored-id");
  const renamed=await f.run("task.update",{id:typed.id,expectedUpdatedAt:typed.updatedAt,patch:{title:"My choice"}});
  await f.run("task.update",{id:typed.id,expectedUpdatedAt:renamed.updatedAt,patch:{title:"restored-id"}});
  const manual=await f.run("task.create",{title:"manual",projectId});
  await action("manual",{action:"link",id:manual.id,expectedUpdatedAt:manual.updatedAt});
  await f.run("task.update",{id:l.id,expectedUpdatedAt:l.updatedAt,patch:{},lockFields:["title"]});
  f.restart();
  rows=rows.map(r=>r.nativeId==="named" ? row("named","named",{at:stamp+1,titleFallback:true}) :
    row(r.nativeId,"Recovered title for "+r.nativeId.slice(0,8),{at:stamp+1}));
  await f.preview();
  const tasks=(await f.board()).data.tasks, find=id=>tasks.find(c=>c.id===id);
  assert.equal(find(p.id).title,"Recovered title for aaaaaaaa");
  assert.equal(find(p.id).externalRefs[0].titleFallback,undefined);
  assert.equal(find(s.id).title,"id-shaped"); assert.equal(find(typed.id).title,"restored-id");
  assert.equal(find(l.id).title,"locked"); assert.equal(find(manual.id).title,"manual");
  assert.equal(find(n.id).externalRefs[0].title,"Real heading"); assert.equal(find(n.id).externalRefs[0].at,stamp+1);
  assert.equal(find(n.id).externalRefs[0].titleFallback,undefined);
});

test("unlinking the originating placeholder never transfers title ownership to a second tool with the same ID", async t => {
  const secondary={...key,tool:"opencode"};
  let named=false;
  const f=board(t,async input=>({rows:[row("same-id",named ? "Another tool's title" : "same-id",
    {tool:input.tool,at:stamp+Number(named),titleFallback:!named})]}),[key,secondary]);
  const primaryPage=await f.preview(), secondPage=await f.run("source.preview",secondary);
  const card=await f.run("source.apply",{token:primaryPage.token,nativeId:"same-id",action:"create"});
  const joined=await f.run("source.apply",{token:secondPage.token,nativeId:"same-id",action:"link",id:card.id,expectedUpdatedAt:card.updatedAt});
  await f.run("source.unlink",{id:card.id,tool:key.tool,nativeId:"same-id",expectedUpdatedAt:joined.updatedAt});
  f.restart(); named=true; await f.run("source.preview",secondary);
  const saved=(await f.board()).data.tasks[0];
  assert.equal(saved.externalRefs[0].title,"Another tool's title");
  assert.equal(saved.title,"same-id");
  assert.equal(saved.sourceTitleKey,undefined,"unlinked IDs cannot linger in the title owner");
});

test("MiniMax rechecks visibility, exact folder and title before create or link", async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(),"sk-minimax-grant-"));
  let mini;
  t.after(() => {
    mini?.close();
    fs.rmSync(home,{recursive:true,force:true});
  });
  mini = createMiniMaxIndex(home);
  const id = mini.add(directory, {title:"Before", at:stamp});
  const f = board(t, input => readLocalIndex(input,{home,env:{},now:stamp}), []);
  const params = {scope, directory, tool:"minimax"};
  const page = await f.run("source.preview", params);
  const action = {token:page.token, nativeId:id, action:"create"};
  mini.db.exec("UPDATE local_runtime_sessions SET archived=1");
  assert.equal((await f.command("source.apply",action)).status,409);
  assert.equal((await f.board()).data.tasks.length,0);
  mini.db.exec("UPDATE local_runtime_sessions SET archived=0,title='After'");
  const manual = await f.run("task.create",{title:"Keep this card", projectId});
  const link = {...action, action:"link",id:manual.id,expectedUpdatedAt:manual.updatedAt};
  assert.equal((await f.command("source.apply",link)).status,409);
  const fresh = await f.run("source.list", params);
  const linked = await f.run("source.apply",{...link, token:fresh.token});
  assert.equal(linked.title, manual.title);
  assert.equal(linked.externalRefs[0].title, "After");
  assert.equal(linked.externalRefs[0].tool, "minimax");
  assert.equal(linked.sessions.length,0);
  await f.run("source.disconnect",params);
  assert.equal((await f.command("source.apply",{...action,token:fresh.token})).status,409);
});
