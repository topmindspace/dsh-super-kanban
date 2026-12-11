import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import { zstdCompressSync } from "node:zlib";
import { createKanbanService } from "../server/service.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture, request } from "./helpers/card-write-fixture.mjs";

const id = "session-0";
function fixture(t, { card = false, header = {}, label = "Source", flat = false, userText = null } = {}) {
  let service, calls = 0, file;
  function write(home, props, title, legacy = false) {
    const ts = Date.now() - 30_000, text = value => ({ content: [{ type: "text", text: value }] });
    const rows = [(legacy ? { type: "session", seq: 1, time: ts, ...props } :
      { type: "session", seq: 1, time: ts, data: props }),
      { type: "user/message", seq: 2, time: ts + 2, data: text(userText || "Build and validate the " + title + " delivery") },
      { type: "turn/start", seq: 3, time: ts + 3, data: { turn: 1 } },
      { type: "assistant/message", seq: 4, time: ts + 4, data: { message: text(title + " specific evidence") } },
      { type: "todo/write", seq: 5, time: ts + 5, data: { todos: [{ content: title + " unique action", status: "pending" }] } },
      { type: "deliverables/presented", seq: 6, time: ts + 6, data: { files: [{ path: "README.md", description: title + " report" }] } },
      { type: "turn/end", seq: 7, time: ts + 7, data: { turn: 1, reason: { kind: "completed" } } }];
    file = path.join(home, "sessions", "example", id, SESSION_FILE_NAME);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, zstdCompressSync(Buffer.from(rows.map(JSON.stringify).join("\n") + "\n")));
  }
  const f = cardFixture({ createEmptyState, createStore, createKanbanService({ ctx }) {
    service = createKanbanService({ ctx: { ...ctx, get(name) {
      if (name === "agentDefaultModel") return { currentSelection: () => ({ provider: "fixture", model: "fixture" }) };
      if (name === "llm") return { listProviders: () => [{ id: "fixture" }], async *stream() { calls++;
        yield { type: "text-delta", index: 0, text: JSON.stringify({ tasks: [{ title: "Checked source", status: "in_progress" }] }) };
        yield { type: "finish", reason: { kind: "stop" } };
      } };
    } } }); return service;
  } }, card ? 1 : 0, state => {
    state.settings.aiEnabled = true;
    write(process.env.DSH_HOME, header, label, flat);
  });
  t.after(f.dispose);
  async function settle() {
    for (let i = 0; i < 50000; i++) {
      const { data } = await f.board();
      if (data.scan.state !== "running") return data;
      await tick();
    }
    assert.fail("scan did not settle");
  }
  async function scan(mode = "incremental") {
    assert.equal((await f.command("scan.start", { mode })).status, 200);
    return settle();
  }
  return { ...f, get calls() { return calls; }, get file() { return file; }, scan, settle,
    restartWith(change) { service.stop(); change(); f.restart(); },
    page: () => request(service, "/session/" + id), put: (props, label) => write(f.home, props, label) };
}

test("a transcript explicitly naming a different session cannot create a card, consume AI, or supply another card's detail", async t => {
  const f = fixture(t, { header: { id: "unrelated-session" }, label: "Different project" });
  const first = await f.scan();
  assert.equal(first.tasks.length, 0);
  assert.equal(first.scan.resultKind, "partial");
  assert.equal(f.calls, 0); assert.equal(first.usage.budgetUsed, 0);
  const detail = (await f.command("scan.details", { startedAt: first.scan.startedAt })).data.data;
  assert.deepEqual(detail.failures.map(x => [x.id, x.phase, x.reason]), [[id, "read", "session-identity-mismatch"]]);
  const page = await f.page();
  assert.equal(page.status, 400); assert.ok(!JSON.stringify(page.data).includes("Different project"));
  f.restart(); assert.equal((await f.scan()).tasks.length, 0);
  f.put({ id }, "Corrected");
  const repaired = await f.scan();
  assert.equal(repaired.scan.resultKind, "complete"); assert.equal(repaired.tasks.length, 1);
  assert.equal(f.calls, 1); assert.equal(repaired.usage.budgetUsed, 1);
  assert.equal((await f.page()).status, 200);
});

test("explicit task analysis and checklist import leave existing owner work and budget alone on an identity mismatch", async t => {
  const f = fixture(t, { card: true, header: { id: "unrelated-session" }, label: "Foreign" });
  const before = (await f.board()).data.tasks[0];
  for (const op of ["task.analyze", "task.importTodos"]) {
    const reply = await f.command(op, { id: before.id });
    assert.equal(reply.status, 400, JSON.stringify(reply.data));
    assert.equal((await f.board()).data.tasks[0].updatedAt, before.updatedAt);
  }
  assert.equal(f.calls, 0); assert.equal((await f.board()).data.usage.budgetUsed, 0);
});

test("a native subagent origin without depth, parent or catalog never becomes an independent owner's task", async t => {
  const f = fixture(t, { header: { id, origin: "subagent", delegationDepth: 0 } });
  for (const mode of ["incremental", "full"]) {
    const board = await f.scan(mode);
    assert.equal(board.tasks.length, 0); assert.equal(board.scan.resultKind, "complete");
    assert.equal(f.calls, 0); assert.equal(board.usage.budgetUsed, 0);
    f.restart();
  }
  assert.equal((await f.page()).status, 200, "the owner can still deliberately inspect the actual subordinate");
});

test("an old flat header without an explicit ID remains a readable, analyzable owner transcript", async t => {
  const f = fixture(t, { flat: true, header: {}, label: "Legacy" });
  const board = await f.scan();
  assert.equal(board.scan.resultKind, "complete");
  assert.equal(board.tasks.length, 1); assert.equal(board.tasks[0].primarySessionId, id);
  assert.equal(f.calls, 1); assert.equal((await f.page()).status, 200);
});

test("an unchanged pre-upgrade cache is revalidated without rewriting its existing card; repaired source can be rejudged", async t => {
  const f = fixture(t, { header: { id }, label: "Original" });
  const first = await f.scan();
  const owner = first.tasks[0], cacheFile = path.join(f.home, "storages", "super-kanban", "sessions-cache.json");
  f.restartWith(() => {
    f.put({ id: "wrong-session" }, "Foreign");
    const raw = JSON.parse(fs.readFileSync(cacheFile)), entry = raw.sessions[id], stat = fs.statSync(f.file);
    // What an old build could persist for the same wrongly filed bytes.
    entry.sigKey = entry.meta.sigKey = stat.size + ":" + stat.mtimeMs;
    delete entry.meta.nativeIdentityRev;
    entry.meta.title = "Unverified cached title";
    entry.meta.aiIgnored = true;
    fs.writeFileSync(cacheFile, JSON.stringify(raw));
  });
  const rejected = await f.scan();
  assert.equal(rejected.scan.resultKind, "partial");
  assert.equal(rejected.tasks[0].updatedAt, owner.updatedAt); assert.equal(f.calls, 1);
  const meta = JSON.parse(fs.readFileSync(cacheFile)).sessions[id].meta;
  assert.equal(meta.parseError, "session-identity-mismatch"); assert.ok(!meta.aiAt && !meta.aiIgnored);
  assert.notEqual(meta.title, "Unverified cached title");
  f.put({ id }, "Repaired"); await f.command("scan.retry", { startedAt: rejected.scan.startedAt, id });
  const repaired = await f.settle();
  assert.equal(repaired.scan.resultKind, "complete"); assert.equal(repaired.tasks.length, 1);
  assert.equal(repaired.tasks[0].id, owner.id); assert.equal(f.calls, 2);
});

for (const scope of ["missing", "ignored", "excluded", "race-ignore", "race-replaced"]) test("maintenance retirement rechecks source: " + scope, { timeout: 12_000 }, async t => {
  const f = fixture(t, { header: { id }, userText: "[dsh-mnemon:delegated review]\nAssess synthetic checkpoint" });
  const stamp = new Date().toISOString(), original = fs.readFileSync(f.file);
  const first = await f.scan();
  assert.equal(first.tasks.length, 0);
  const cached = JSON.parse(fs.readFileSync(path.join(f.home,"storages","super-kanban","sessions-cache.json"))).sessions[id].meta;
  assert.ok(cached.delegatedTask, "previous scan classified real machine work");
  f.restartWith(() => {
    const state = f.disk();
    // A restored board contains the old card while the derived cache is retained.
    state.tasks.push({id:"legacy", title:"Owner's historical card", origin:"auto", status:"done", priority:"P2",
      primarySessionId:id, sessions:[{id}], createdAt:stamp, updatedAt:stamp, progress:100, history:[], subtasks:[]});
    if (scope === "ignored") state.ignoredSessions = [id];
    if (scope === "excluded") state.settings.excludeWorkspaces = ["old-space"];
    fs.writeFileSync(f.stateFile, JSON.stringify(state));
    if (scope === "missing") fs.unlinkSync(f.file);
    const other = path.join(f.home, "sessions","other","ordinary",SESSION_FILE_NAME);
    fs.mkdirSync(path.dirname(other),{recursive:true});
    fs.writeFileSync(other, JSON.stringify({type:"session",id:"ordinary",seq:1,time:Date.now()}));
    fs.writeFileSync(path.join(f.home,"storages","workspace.json"),JSON.stringify({
      global:{workspaceIds:["old-space","other-space"]},tables:{workspaces:{
        "old-space":{path:path.join(f.home,"example"),sessionIds:[id]},
        "other-space":{path:path.join(f.home,"other"),sessionIds:["ordinary"]}}}}));
  });
  let protectedScan;
  if (scope.startsWith("race-")) {
    const started = Promise.withResolvers(), resume = Promise.withResolvers(), lstat = fs.promises.lstat;
    let once = true;
    t.mock.method(fs.promises, "lstat", async (...args) => {
      if (once && args[0] === f.file) { once = false; started.resolve(); await resume.promise; }
      return lstat(...args);
    });
    t.after(resume.resolve);
    assert.equal((await f.command("scan.start", { mode: "full" })).status, 200);
    await started.promise;
    if (scope === "race-ignore") assert.equal((await f.command("session.ignore", { sessionId: id })).status, 200);
    else f.put({ id: "new-log" }, "Replaced while waiting");
    resume.resolve(); protectedScan = await f.settle();
  } else protectedScan = await f.scan("full");
  assert.equal(protectedScan.scan.resultKind, scope === "race-replaced" ? "partial" : "complete");
  const kept = protectedScan.tasks.find(card => card.id === "legacy");
  assert.ok(kept, "the restored card still exists"); assert.notEqual(kept.archived, true);
  assert.equal(f.disk().recovery.length, 0);
  if (scope === "missing" || scope === "race-replaced") fs.writeFileSync(f.file,original);
  if (scope === "ignored" || scope === "race-ignore") await f.command("session.unignore",{sessionId:id});
  if (scope === "excluded") await f.command("settings.update",{patch:{excludeWorkspaces:[]}});
  const resumed = await f.scan("full");
  assert.ok(!resumed.tasks.some(card => card.id === "legacy"));
  assert.equal(f.disk().recovery.at(-1)?.task.id, "legacy");
});

test("automatic maintenance retirement never deletes both rows of an ambiguous legacy card ID", { timeout: 12_000 }, async t => {
  const f = fixture(t, { header: { id }, userText: "[dsh-mnemon:delegated review]\nAssess synthetic checkpoint" });
  await f.scan();
  f.restartWith(() => {
    const state = f.disk(), stamp = new Date().toISOString();
    const card = (taskId, title, origin) => ({ id: taskId, title, origin, status: "in_progress",
      primarySessionId: id, sessions: [{ id }], createdAt: stamp, updatedAt: stamp });
    state.tasks = [card("duplicate", "Machine history", "auto"), card("duplicate", "Manual history", "manual"),
      card("unique", "Untouched machine card", "auto"), card("no-title", "", "auto")];
    fs.writeFileSync(f.stateFile, JSON.stringify(state));
  });
  const refreshed = await f.scan();
  assert.deepEqual(refreshed.tasks.map(row => row.id), ["duplicate", "duplicate", "no-title"]);
  assert.deepEqual(f.disk().recovery.map(row => row.task.id), ["unique"]);
});
