import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { readLocalIndex } from "../../server/local-sources.mjs";
import { createMiniMaxIndex } from "./minimax-index.mjs";

export const directory = path.resolve("/example/r43-synthetic");
export const stamp = Date.UTC(2026, 10, 3);
export const ids = [randomUUID(), randomUUID()].sort();
export const privateText = "synthetic body: not part of the source index projection";

export function syntheticIndexes(t) {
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
  }
  const folder = path.join(home,".claude/projects",directory.replace(/[^a-zA-Z0-9]/g,"-"));
  fs.mkdirSync(folder,{recursive:true});
  for (const [i,id] of ids.entries()) {
    const file = path.join(folder,id+".jsonl"), title = "Claude Code · " + id.slice(0,8);
    fs.writeFileSync(file,[{sessionId:id,cwd:directory,message:{content:privateText}},
      ...(i ? [{sessionId:id,type:"custom-title",customTitle:title}] : [])].map(x=>JSON.stringify(x)).join("\n"));
    fs.utimesSync(file,stamp/1000,stamp/1000);
  }
  const mini = createMiniMaxIndex(home);
  try {
    for (const [i,id] of ids.entries()) mini.add(directory, { id, title: i ? id : " ", at: stamp, record_json: privateText });
  } finally { mini.close(); }
  return { tools: [...specs.map(([tool]) => tool), "claude", "minimax"], read: input => readLocalIndex(input, {home,env:{},now:stamp}) };
}
