import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { readLocalIndex } from "../server/local-sources.mjs";
import { createKanbanService } from "../server/service.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const directory = path.resolve("/example/r43-synthetic");
const projectId = "p_" + randomUUID();
const scope = "project:"+projectId, key = {scope, directory, tool:"antigravity"};
const stamp = Date.UTC(2026, 10, 3);
const ids = [randomUUID(), randomUUID()].sort();
const privateText = "synthetic body: not part of the source index projection";

test("all five index adapters distinguish an absent title from a real ID-shaped title and expose no body", async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(),"kanban-title-fixture-"));
  t.after(() => fs.rmSync(home,{recursive:true,force:true}));
  const uri = JSON.stringify([pathToFileURL(directory).href]);
  const specs = [
    ["codex",".codex/state_5.sqlite","threads(id,title,cwd,archived,agent_role,updated_at,body)",
      (id, title)=>[id,title,directory,0,null,stamp/1000,privateText]],
    ["opencode",".local/share/opencode/opencode.db","session(id,title,directory,parent_id,time_archived,time_updated,body)",
      (id, title)=>[id,title,directory,null,null,stamp,privateText]],
    ["workbuddy",".workbuddy/workbuddy.db","sessions(id,title,custom_title,cwd,user_id,updated_at,deleted_at,is_background_automation,visibility,body)",
      (id, title)=>[id,title,null,directory,"fixture",stamp,null,0,null,privateText]],
    ["antigravity",".gemini/antigravity/conversation_summaries.db","conversation_summaries(conversation_id,title,workspace_uris,last_modified_time,nesting_depth,parent_conversation_id,body)",
      (id, title)=>[id,title,uri,new Date(stamp).toISOString(),0,null,privateText]],
  ];
  for (const [tool,file,table,values] of specs) {
    const target = path.join(home,file); fs.mkdirSync(path.dirname(target),{recursive:true});
    const db = new DatabaseSync(target);
    try {
      db.exec("CREATE TABLE "+table);
      for (const [i,id] of ids.entries()) {
        const row=values(id, i ? id : " ");
        db.prepare("INSERT INTO "+table.split("(")[0]+" VALUES ("+row.map(()=>"?").join(",")+")").run(...row);
      }
    } finally { db.close(); }
    const {rows} = await readLocalIndex({tool,directory},{home,env:{},now:stamp});
    assert.deepEqual(rows.map(r=>[r.title,r.titleFallback]), [[ids[0],true],[ids[1],false]],tool);
    assert.ok(!JSON.stringify(rows).includes(privateText));
  }
  const folder = path.join(home,".claude/projects",directory.replace(/[^a-zA-Z0-9]/g,"-"));
  fs.mkdirSync(folder,{recursive:true});
  for (const [i,id] of ids.entries()) {
    const file = path.join(folder,id+".jsonl"), title = "Claude Code · " + id.slice(0,8);
    fs.writeFileSync(file,[{sessionId:id,cwd:directory,message:{content:privateText}},
      ...(i ? [{sessionId:id,type:"custom-title",customTitle:title}] : [])].map(x=>JSON.stringify(x)).join("\n"));
    fs.utimesSync(file,stamp/1000,stamp/1000);
  }
  const {rows} = await readLocalIndex({tool:"claude",directory},{home,env:{},now:stamp});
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
