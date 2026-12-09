import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { readLocalIndex, previewLocalIndex, normalizeRefs } from "../server/local-sources.mjs";

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-index-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return { home, env: {}, now: Date.now() };
}
function database(home, file, sql) {
  const target = path.join(home,file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const db = new DatabaseSync(target);
  db.exec(sql);
  return db;
}
const directory = path.resolve("/example/project");
const otherDirectory = path.resolve("/other/project");

async function assertDirectoryMatch(tool, cfg) {
  assert.deepEqual(await readLocalIndex({ tool, matchDirectories:[directory, path.join(directory,"nested")] }, cfg), { directories:[directory] });
  assert.deepEqual(await readLocalIndex({ tool, directory, matchOnly: true }, cfg), { matched: true });
  assert.deepEqual(await readLocalIndex({ tool, directory: directory + "/nested", matchOnly: true }, cfg), { matched: false });
}

test("Codex reads the selected directory in a worker and never creates a missing database", async (t) => {
  const cfg = fixture(t);
  const target = path.join(cfg.home, ".codex");
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = target;
  t.after(() => { if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous; });
  await assert.rejects(previewLocalIndex({ tool: "codex", directory }), /missing/);
  assert.equal(fs.existsSync(target), false);
  const db = database(cfg.home, ".codex/state_5.sqlite", "CREATE TABLE threads(id,title,cwd,archived,agent_role,updated_at INTEGER)");
  const insert = db.prepare("INSERT INTO threads VALUES(?,?,?,?,?,?)");
  const at = Math.floor(cfg.now / 1000);
  for (const [id,dir,archived,role,time] of [["ok",directory,0,null,at],["other",otherDirectory,0,null,at],
    ["old",directory,0,null,0],["hidden",directory,1,null,at],["child",directory,0,"worker",at]]) insert.run(id,id,dir,archived,role,time);
  db.close();
  await assertDirectoryMatch("codex", cfg);
  const listed = await previewLocalIndex({ tool: "codex", discover: true });
  assert.deepEqual(listed.directories.map((r) => r.directory).sort(), [directory, otherDirectory].sort());
  assert.deepEqual(Object.keys(listed.directories[0]).sort(), ["at", "directory"]);
  const result = await previewLocalIndex({tool:"codex",directory});
  assert.deepEqual(result.rows.map((r) => r.nativeId), ["ok"]);
});

test("OpenCode only returns recent root sessions, caps results and preserves a per-tool native id", async (t) => {
  const cfg = fixture(t);
  const db = database(cfg.home,".local/share/opencode/opencode.db","CREATE TABLE session(id,title,directory,parent_id,time_archived,time_updated INTEGER)");
  const insert = db.prepare("INSERT INTO session VALUES(?,?,?,?,?,?)");
  for (let i=0;i<51;i++) insert.run("session"+i,"Title",directory,null,null,cfg.now-i);
  insert.run("old","old",directory,null,null,1);
  insert.run("child","child",directory,"parent",null,cfg.now);
  insert.run("archived","archived",directory,null,cfg.now,cfg.now);
  db.close();
  assert.deepEqual((await readLocalIndex({tool:"opencode",discover:true},cfg)).directories, [{ directory, at:cfg.now }]);
  await assertDirectoryMatch("opencode", cfg);
  const result = await readLocalIndex({tool:"opencode",directory},cfg);
  const linked = await readLocalIndex({tool:"opencode", directory, ids:["old","session50","child","archived","absent"]}, cfg);
  assert.deepEqual(linked.rows.map((row) => row.nativeId).sort(), ["old","session50"]);
  assert.equal(linked.more, false);
  assert.equal(result.rows.length,50);
  assert.equal(result.more,true);
  assert.equal(result.rows[0].nativeId,"session0");
  assert.equal(normalizeRefs([result.rows[0], { ...result.rows[0], tool:"codex" }]).length,2);
  const page = { filter: "all", allTime: true, offset: 50, ignored: ["session0"] };
  const second = await readLocalIndex({ tool: "opencode", directory, page }, cfg);
  assert.deepEqual(second.rows.map((row) => row.nativeId), ["old"]);
  assert.equal(second.more, false);
  const search = await readLocalIndex({ tool: "opencode", directory, page: { ...page, offset: 0, query: "SESSION50" } }, cfg);
  assert.deepEqual(search.rows.map((row) => row.nativeId), ["session50"]);
  const owned = await readLocalIndex({ tool: "opencode", directory, page: { ...page, offset: 0, filter: "linked", owned: ["old", "session0"] } }, cfg);
  assert.deepEqual(owned.rows.map((row) => row.nativeId), ["old"]);
});

test("WorkBuddy excludes deleted, private and automated sessions and fails closed on multi-account indexes",async (t) => {
  const cfg=fixture(t);
  const db=database(cfg.home,".workbuddy/workbuddy.db","CREATE TABLE sessions(id,title,custom_title,cwd,user_id,updated_at INTEGER,deleted_at,is_background_automation,visibility)");
  const insert=db.prepare("INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?)");
  for(const [id,deleted,automation,visibility] of [["ok",null,0,null],["hidden",null,0,"PRIVATE"],["deleted",1,0,null],["auto",null,1,null]])
    insert.run(id,"Original","Custom",directory,"account",cfg.now,deleted,automation,visibility);
  assert.deepEqual((await readLocalIndex({tool:"workbuddy",directory},cfg)).rows.map((r)=>r.title),["Custom"]);
  await assertDirectoryMatch("workbuddy", cfg);
  insert.run("other","Other",null,directory,"other",cfg.now,null,0,null);
  await assert.rejects(readLocalIndex({tool:"workbuddy",directory},cfg),/accounts/);
  await assert.rejects(readLocalIndex({tool:"workbuddy",directory,matchOnly:true},cfg),/accounts/);
  await assert.rejects(readLocalIndex({tool:"workbuddy",discover:true},cfg),/accounts/);
  db.close();
});

test("Antigravity matches complete file URIs and only root conversations",async (t) => {
  const cfg=fixture(t);
  const db=database(cfg.home,".gemini/antigravity/conversation_summaries.db","CREATE TABLE conversation_summaries(conversation_id,title,workspace_uris,last_modified_time,nesting_depth,parent_conversation_id)");
  const insert=db.prepare("INSERT INTO conversation_summaries VALUES(?,?,?,?,?,?)");
  for(const [id,dir,depth] of [["ok",directory,0],["other",directory+"-extra",0],["child",directory,1]])
    insert.run(id,id,JSON.stringify([pathToFileURL(dir).href]),new Date(cfg.now).toISOString(),depth,"");
  db.close();
  await assertDirectoryMatch("antigravity", cfg);
  assert.deepEqual((await readLocalIndex({ tool:"antigravity", discover:true },cfg)).directories.map((r) => r.directory).sort(),
    [directory, directory+"-extra"].sort());
  assert.deepEqual((await readLocalIndex({tool:"antigravity",directory},cfg)).rows.map((r)=>r.nativeId),["ok"]);
});

test("Claude validates cwd despite directory encoding collisions and keeps message bodies out of previews",async (t) => {
  const cfg=fixture(t);
  const dir=path.join(cfg.home,".claude/projects", directory.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(dir,{recursive:true});
  const id = randomUUID();
  const file=path.join(dir,id+".jsonl");
  const write=(cwd)=>fs.writeFileSync(file,JSON.stringify({sessionId:id,cwd,message:{content:"private text"}})+"\n"+JSON.stringify({type:"custom-title",customTitle:"Title"})+"\n"+JSON.stringify({sessionId:id,isSidechain:true,type:"custom-title",customTitle:"Child"}));
  write("/example-project");
  assert.deepEqual((await readLocalIndex({tool:"claude",directory},cfg)).rows,[]);
  assert.deepEqual(await readLocalIndex({tool:"claude",directory,matchOnly:true},cfg), {matched:false});
  write(directory);
  await assertDirectoryMatch("claude", cfg);
  const {rows}=await readLocalIndex({tool:"claude",directory},cfg);
  const dirs = (await readLocalIndex({tool:"claude",discover:true},cfg)).directories;
  assert.deepEqual(dirs.map((r) => r.directory),[directory]);
  assert.ok(!JSON.stringify(dirs).includes("Title"));
  assert.equal(rows[0].title,"Title");
  assert.ok(!JSON.stringify(rows).includes("private text"));
});

test("Codex excludes delegated threads with no role, reads named titles and preserves millisecond ordering", async (t) => {
  const cfg = fixture(t);
  const db = database(cfg.home, ".codex/state_5.sqlite",
    "CREATE TABLE threads(id,title,name,cwd,archived,agent_role,source,updated_at INTEGER,updated_at_ms INTEGER,creator_account_id)");
  try {
    const insert = db.prepare("INSERT INTO threads VALUES(?,?,?,?,0,NULL,?,?,?,?)");
    const now = Math.floor(cfg.now / 1000);
    insert.run("root", "Original", " Named ", directory, "cli", now, cfg.now, "a");
    insert.run("legacy", "Legacy", " ", directory, "cli", now - 1, null, "a");
    insert.run("child", "Child", "", directory, JSON.stringify({ subagent: { thread_spawn: {} } }), now, cfg.now, "a");
    const rows = (await readLocalIndex({ tool: "codex", directory }, cfg)).rows;
    assert.deepEqual(rows.map((r) => [r.nativeId, r.title, r.at]), [["root", "Named", cfg.now], ["legacy", "Legacy", (now - 1) * 1000]]);
    assert.deepEqual((await readLocalIndex({ tool: "codex", directory, ids: ["child"] }, cfg)).rows, []);
    insert.run("other", "Other", "", directory, "cli", now, cfg.now, "b");
    await assert.rejects(readLocalIndex({ tool: "codex", discover: true }, cfg), /accounts/);
  } finally {
    db.close();
  }
});

test("Antigravity normalizes equivalent folder URIs and preserves fractional seconds", async (t) => {
  const cfg = fixture(t);
  const db = database(cfg.home, ".gemini/antigravity/conversation_summaries.db",
    "CREATE TABLE conversation_summaries(conversation_id,title,workspace_uris,last_modified_time,nesting_depth,parent_conversation_id)");
  const dir = directory + " 空间", uri = pathToFileURL(dir).href;
  db.prepare("INSERT INTO conversation_summaries VALUES(?,?,?,?,0,NULL)").run("session","Title",
    JSON.stringify([uri + "/",uri,"https://example.org/project"]),new Date(cfg.now).toISOString());
  db.close();
  assert.deepEqual((await readLocalIndex({tool:"antigravity",discover:true},cfg)).directories,[{directory:dir,at:cfg.now}]);
  assert.deepEqual((await readLocalIndex({tool:"antigravity",directory:dir},cfg)).rows.map((row)=>row.at),[cfg.now]);
});

test("WorkBuddy uses recent session activity and skips playground sessions", async (t) => {
  const cfg=fixture(t);
  const db=database(cfg.home,".workbuddy/workbuddy.db","CREATE TABLE sessions(id,title,custom_title,cwd,user_id,updated_at,deleted_at,is_background_automation,visibility,is_playground,last_activity_at)");
  const insert=db.prepare("INSERT INTO sessions VALUES(?,?,NULL,?,'user',1,NULL,0,NULL,?,?)");
  insert.run("visible","Title",directory,0,cfg.now);
  insert.run("play","Sandbox",directory,1,cfg.now);
  db.close();
  const result=await readLocalIndex({tool:"workbuddy",directory},cfg);
  assert.deepEqual(result.rows.map((r)=>[r.nativeId,r.at]),[["visible",cfg.now]]);
});

test("invalid sessions do not consume directory or session slots, and equivalent paths produce one project", async (t) => {
  const cfg = fixture(t);
  const db = database(cfg.home, ".local/share/opencode/opencode.db",
    "CREATE TABLE session(id,title,directory,parent_id,time_archived,time_updated)");
  const insert = db.prepare("INSERT INTO session VALUES(?,?,?,NULL,NULL,?)");
  for (let i = 0; i < 60; i++) {
    insert.run("invalid id " + i, "Invalid", directory, cfg.now);
    insert.run("relative-" + i, "Invalid", "relative/" + i, cfg.now);
    insert.run("bad/id", "Invalid", path.join(cfg.home, "invalid-" + i), cfg.now);
  }
  insert.run("future", "Broken timestamp", directory, cfg.now + 86400000);
  insert.run("valid.1", "First", directory + "/", cfg.now - 10);
  insert.run("valid.2", null, directory, cfg.now - 20);
  db.close();
  const read = (args) => readLocalIndex({ tool: "opencode", ...args }, cfg);
  assert.deepEqual(await read({ discover: true }), { more: false, directories: [{ directory, at: cfg.now - 10 }] });
  const result = await read({ directory });
  assert.equal(result.more, false);
  assert.deepEqual(result.rows.map((r) => [r.nativeId, r.title, r.directory]), [
    ["valid.1", "First", directory], ["valid.2", "valid.2", directory],
  ]);
  assert.deepEqual(await read({ directory: directory + "/", matchOnly: true }), { matched: true });
  assert.deepEqual(await read({ directory: path.join(cfg.home, "invalid-1"), matchOnly: true }), { matched: false });
  assert.deepEqual((await read({ directory, ids:["valid.1","future"] })).rows, result.rows.slice(0, 1));
});

test("all Claude views agree on a session's first verified main directory even when encoded names collide", async (t) => {
  const cfg = fixture(t);
  const root = path.join(cfg.home, ".claude/projects", directory.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(root, { recursive: true });
  const id = randomUUID();
  const sibling = path.resolve("/example-project");
  fs.writeFileSync(path.join(root, id + ".jsonl"), [
    { sessionId: id, cwd: sibling, isSidechain: true },
    { sessionId: id, cwd: directory + "/" }, { sessionId: id, cwd: sibling },
    { type: "custom-title", sessionId: id, customTitle: "Main title" },
  ].map((r) => JSON.stringify(r)).join("\n"));
  const read = (args) => readLocalIndex({ tool: "claude", ...args }, cfg);
  assert.deepEqual((await read({ discover: true })).directories.map((r) => r.directory), [directory]);
  assert.deepEqual((await read({ directory })).rows.map((r) => r.title), ["Main title"]);
  assert.deepEqual(await read({ directory: sibling, matchOnly: true }), { matched: false });
  assert.deepEqual((await read({ directory: sibling, ids: [id] })).rows, []);
});

test("a SQLite schema that cannot preview is also rejected during project and directory discovery", async (t) => {
  const cfg = fixture(t);
  database(cfg.home, ".local/share/opencode/opencode.db",
    "CREATE TABLE session(id,directory,parent_id,time_archived,time_updated)").close();
  for (const args of [{ directory }, { directory, matchOnly: true }, { discover: true }]) {
    await assert.rejects(readLocalIndex({ tool: "opencode", ...args }, cfg), /no such column/);
  }
});

test("Codex recognizes older source-only schemas and excludes all delegated source forms", async (t) => {
  const cfg = fixture(t);
  const db = database(cfg.home, ".codex/state_5.sqlite",
    "CREATE TABLE threads(id,title,cwd,archived,source,updated_at INTEGER)");
  const insert = db.prepare("INSERT INTO threads VALUES(?,?,?,0,?,?)");
  for (const [i, source] of ["subagent", '"subagent"', '{"subagent":{}}', "cli"].entries())
    insert.run("thread-" + i, "Session", directory, source, Math.floor(cfg.now / 1000));
  db.close();
  assert.deepEqual((await readLocalIndex({ tool:"codex", directory }, cfg)).rows.map((r) => r.nativeId), ["thread-3"]);
});

test("Antigravity ignores scalar and object URI fields in a malformed summary", async (t) => {
  const cfg = fixture(t);
  const db = database(cfg.home, ".gemini/antigravity/conversation_summaries.db",
    "CREATE TABLE conversation_summaries(conversation_id,title,workspace_uris,last_modified_time,nesting_depth,parent_conversation_id)");
  const insert = db.prepare("INSERT INTO conversation_summaries VALUES(?,?,?, ?,0,NULL)");
  for (const value of [pathToFileURL(directory).href, { path: pathToFileURL(directory).href }])
    insert.run("bad", "Broken summary", JSON.stringify(value), new Date(cfg.now).toISOString());
  db.close();
  assert.deepEqual(await readLocalIndex({ tool:"antigravity", directory, matchOnly:true }, cfg), { matched:false });
});

test("Codex uses conversation recency and filters review and delegated threads before every lookup", async (t) => {
  const cfg = fixture(t);
  const db = database(cfg.home, ".codex/state_5.sqlite",
    "CREATE TABLE threads(id,title,cwd,archived,thread_source,updated_at INTEGER,recency_at_ms INTEGER)");
  const put = db.prepare("INSERT INTO threads VALUES(?,?,?,0,?,?,?)");
  for (const kind of ["user", "guardian_review", "subagent"]) put.run(kind, kind, directory, kind, 1, cfg.now);
  put.run("older", "Old", otherDirectory, "user", Math.floor(cfg.now / 1000), 10);
  db.close();
  assert.deepEqual((await readLocalIndex({ tool: "codex", directory }, cfg)).rows.map((r) => r.nativeId), ["user"]);
  assert.deepEqual((await readLocalIndex({ tool: "codex", directory, ids: ["guardian_review", "subagent"] }, cfg)).rows, []);
  assert.deepEqual((await readLocalIndex({ tool: "codex", matchDirectories: [directory, otherDirectory] }, cfg)).directories, [directory]);
  assert.deepEqual((await readLocalIndex({ tool: "codex", discover: true }, cfg)).directories, [{ directory, at: cfg.now }]);
});

test("Claude recovers metadata split at byte 65536 and keeps the first cwd and latest explicit title", async (t) => {
  const cfg = fixture(t);
  const root = path.join(cfg.home, ".claude/projects", directory.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(root, { recursive: true });
  const id = randomUUID();
  const padding = " ".repeat(65505);
  const lines = [padding, JSON.stringify({sessionId:id,cwd:directory,type:"custom-title",customTitle:"早期"}),
    " ".repeat(90000), JSON.stringify({sessionId:id,cwd:otherDirectory,type:"custom-title",customTitle:"最新标题"})];
  fs.writeFileSync(path.join(root,id+".jsonl"), lines.join("\n"));
  await assertDirectoryMatch("claude", cfg);
  const result = await readLocalIndex({tool:"claude",directory}, cfg);
  assert.deepEqual(result.rows.map((r) => [r.directory,r.title]), [[directory,"最新标题"]]);
});
