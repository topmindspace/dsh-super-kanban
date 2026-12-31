import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRecentIntake } from "../server/recent-intake.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { readExternalTurn } from "../server/external-turn.mjs";
import { readLocalIndex } from "../server/local-sources.mjs";
import { request } from "./helpers/card-write-fixture.mjs";
import { directory, ids, privateText, stamp, syntheticIndexes } from "./helpers/source-indexes.mjs";
import { reply, request as question, resumeTool, secret, toolFixture } from "./helpers/tool-transcripts.mjs";

const other = path.resolve("/another", path.basename(directory));
const projectId = "p_" + crypto.randomUUID();
const key = { tool: "codex", directory, scope: "project:" + projectId };
const pick = (row, title = row.title) => ({ token: row.token, title, projectId: row.projectId });
const row = (nativeId, title, extra) => ({ tool: key.tool, directory, nativeId, title, at: Date.now(), ...extra });
const fake = rows => async input => input.discover
  ? { directories: [...new Set(rows.filter(r => r.tool === input.tool).map(r => r.directory))].map(directory => ({ directory, at: Date.now() })) }
  : { rows: rows.filter(r => r.tool === input.tool && r.directory === input.directory) };

async function board(t, standalone, localPreview, prepare, transcriptRead) {
  const { createKanbanService } = await import("../server/service.mjs");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "recent-intake-"));
  const old = process.env.DSH_HOME;
  process.env.DSH_HOME = path.join(home, ".dsh");
  const state = createEmptyState();
  state.settings.autoScan = false;
  state.settings.aiEnabled = false;
  state.projects = [{ id: projectId, name: "Project A", archived: false, updatedAt: new Date().toISOString() }];
  prepare?.(state);
  createStore(standalone ? { dataDir: home } : { dshHome: process.env.DSH_HOME }).saveState(state);
  const open = () => createKanbanService({ localPreview, transcriptRead, ctx: { logger: { warn() {}, info() {} } },
    ...(standalone && { runtime: { kind: "standalone", dataDir: home } }) });
  let service = open();
  t.after(() => {
    service.stop();
    if (old === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = old;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const run = async (op, payload, expected = 200) => {
    const { status, data } = await request(service, "/command", { op, payload });
    assert.equal(status, expected, op + " " + JSON.stringify(data));
    return data.data;
  };
  return { run, current: async () => (await request(service, "/state")).data, snapshot: async () => {
    const { status, data } = await request(service, "/export");
    assert.equal(status, 200, data.message);
    return data.state;
  },
    restart() { service.stop(); service = open(); } };
}

for (const standalone of [true, false]) test((standalone ? "MiniMax" : "DSH") +
  " imports synthetic indexes by title once, keeps native data private and preserves edits on undo", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: stamp + 1000 });
  const indexes = syntheticIndexes(t);
  const tools = indexes.tools.filter(tool => !standalone || tool !== "minimax");
  const { run, snapshot, restart } = await board(t, standalone, input => {
    assert.equal(input.page.titlesOnly, true);
    assert.equal(input.turnRequest, undefined);
    return indexes.read(input);
  });
  await run("intake.discover", { tools: [standalone ? "minimax" : "dsh"] }, 400);
  await run("intake.discover", { tools, directory }, 400);
  const { rows } = await run("intake.discover", { tools });
  assert.equal(rows.length, tools.length * 2);
  assert.ok(rows.every(row => row.folder === path.basename(directory) && row.projectId === ""));
  assert.ok(rows.some(row => row.reason === "untitled" && row.title === ""));
  const chosen = tools.map(tool => rows.find(row => row.tool === tool && !row.title));
  const items = chosen.map(row => ({ ...pick(row, "Plan " + row.tool), projectId }));
  await run("intake.create", { items: [{ ...items[0], nativeId: ids[0] }] }, 400);
  const batch = await run("intake.create", { items: [...items, items[0]] });
  assert.equal(batch.created, tools.length);
  assert.equal(batch.skipped, 1);
  assert.deepEqual(batch.createdTokens, items.map(item => item.token));
  assert.equal((await run("intake.create", { items })).created, 0);
  const state = await snapshot();
  assert.equal(state.tasks.length, tools.length);
  assert.ok(state.tasks.every(task => task.status === "backlog" && task.projectId === projectId && !task.externalRefs?.length));
  assert.deepEqual(state.localSources || [], []);
  for (const secret of [directory, privateText, ...ids, batch.undoToken]) {
    assert.ok(!JSON.stringify([state, rows]).includes(secret));
  }
  if (standalone) {
    const [folder] = (await run("external.folders", { tool: "codex" })).folders;
    const manual = await run("external.sessions", { token: folder.token });
    assert.equal(manual.rows.find(row => row.taskId)?.taskId, batch.ids[0]);
  }
  await run("task.update", { id: batch.ids[0], patch: { notes: "Keep this edit" } });
  const owner = await run("task.create", { title: "Another task" });
  await run("task.relate", { id: owner.id, type: "depends_on", taskId: batch.ids[1] });
  const undo = await run("intake.undo", { token: batch.undoToken });
  assert.deepEqual(undo, { undone: items.length - 2, skipped: 2, undoneTokens: batch.createdTokens.slice(2) });
  await run("intake.undo", { token: batch.undoToken }, 409);
  restart();
  const after = await snapshot();
  assert.equal(after.tasks.length, 3);
  assert.equal(after.tasks.find(task => task.id === batch.ids[0]).notes, "Keep this edit");
  assert.equal(after.tasks.find(task => task.id === owner.id).relations[0].taskId, batch.ids[1]);
  assert.equal(after.recovery.length, tools.length - 2);
  assert.equal((await run("intake.discover", { tools })).skipped, tools.length);
  await run("intake.create", { items }, 409);
});

test("DSH respects ignores, deletions and exact project bindings across tools, then deduplicates the connected picker", async t => {
  const input = [row("mine", "修复登录页面问题"), row("ignored", "更新忽略项"), row("deleted", "修复已删除项"),
    row("shared", "开发新的看板筛选", { tool: "minimax" }), row("same-leaf", "Prepare shipping notes", { directory: other }),
    row("old", "Old activity", { at: Date.now() - 8 * 86400000 })];
  const { run, snapshot } = await board(t, false, fake(input), state => {
    state.localSources = [{ ...key, ignored: ["ignored"] }];
    state.externalImportExclusions = ["codex:deleted"];
  });
  const manual = await run("source.list", key);
  const { rows, skipped } = await run("intake.discover", { tools: ["codex", "minimax"] });
  assert.equal(rows.length, 3);
  assert.equal(skipped, 2);
  assert.ok(rows.every(r => r.reason === "recommended"));
  assert.equal(rows.find(r => r.tool === "minimax").projectId, projectId);
  assert.equal(rows.find(r => r.title.startsWith("Prepare")).projectId, "");
  const chosen = rows.find(r => r.title.startsWith("修复"));
  const batch = await run("intake.create", { items: [pick(chosen)] });
  assert.equal(batch.created, 1);
  const original = await run("source.apply", { token: manual.token, nativeId: "mine", action: "create" });
  assert.equal(original.id, batch.ids[0]);
  assert.equal((await run("source.list", { ...key, filter: "new" })).rows.some(r => r.nativeId === "mine"), false);
  assert.equal((await snapshot()).tasks.length, 1);
  await run("task.batch", { ids: batch.ids, archived: true });
  assert.equal((await run("intake.discover", { tools: ["codex"] })).rows.length, 1);
});

test("rechecks changed titles, project revisions, exact and similar duplicates at write time", async t => {
  const data = [row("a", "Fix checkout bug"), row("b", "Fix checkout bugs"), row("c", "Update readme"),
    row("d", "Hello"), row("e", "Add New Feature")];
  const { run, snapshot } = await board(t, true, fake(data));
  await run("task.create", { title: "Fix checkout bug" });
  const { rows } = await run("intake.discover", { tools: ["codex"] });
  const find = title => rows.find(r => r.title === title);
  assert.equal(find("Fix checkout bugs").reason, "similar");
  assert.equal(find("Hello").reason, "other");
  data[2].title = "New source title";
  await run("project.update", { id: projectId, patch: { archived: true } });
  const items = [pick(find("Fix checkout bug"), "Fix checkout BUG!"), pick(find("Update readme")),
    { ...pick(find("Hello")), projectId }, pick(find("Add New Feature")), pick(find("Fix checkout bugs"), "Add new feature")];
  const batch = await run("intake.create", { items });
  assert.equal(batch.created, 1);
  assert.equal(batch.skipped, 4);
  assert.deepEqual(batch.createdTokens, [find("Add New Feature").token]);
  assert.equal((await snapshot()).tasks.length, 2);
});

test("two-reader limit, private errors, expiring receipts, cancellation and reset during recheck", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: stamp });
  let live = 0, peak = 0, writes = 0, pause, locked = false;
  const preview = async (input, { signal }) => {
    peak = Math.max(peak, ++live);
    await new Promise(resolve => setImmediate(resolve));
    live--;
    if (input.tool === "pi") throw new Error("missing");
    if (input.tool === "grok") throw new Error(privateText);
    if (pause) await pause(signal);
    return fake([row(input.tool, "Implement checkout flow", { tool: input.tool })])(input);
  };
  const service = createRecentIntake({ standalone: false, preview, getState: () => createEmptyState(),
    blocked: () => locked, workspaces: () => [], commit: () => { writes++; } });
  const discover = () => service.commands["intake.discover"]({ tools: ["codex", "claude", "pi", "grok"] }, new AbortController().signal);
  const first = await discover();
  assert.equal(peak, 2);
  assert.equal(first.rows.length, 2);
  assert.deepEqual(first.errors.map(r => r.tool), ["grok"]);
  assert.ok(!JSON.stringify(first).includes(privateText));
  const submit = (result, signal = new AbortController().signal) =>
    service.commands["intake.create"]({ items: [pick(result.rows[0])] }, signal);
  t.mock.timers.tick(300001);
  await assert.rejects(submit(first));
  const fresh = await discover();
  locked = true;
  await assert.rejects(submit(fresh));
  locked = false;
  for (const reset of [false, true]) {
    const controller = new AbortController();
    pause = signal => {
      if (reset) service.clear();
      else controller.abort();
      assert.equal(signal.aborted, true);
    };
    await assert.rejects(submit(fresh, controller.signal));
  }
  assert.equal(writes, 0);
});

test("workspace exclusions apply before title lookup and can revoke a previously returned choice", async () => {
  const state = createEmptyState();
  state.projects = [{ id: projectId, name: "Project", workspaceId: "active" }];
  state.settings.excludeWorkspaces = ["private"];
  const workspaces = () => [{ id: "private", path: directory }, { id: "active", path: other }];
  const read = fake([row("private", "Private title"), row("public", "Prepare release notes", { directory: other })]);
  const reads = [];
  const { commands } = createRecentIntake({ standalone: false, preview: input => {
    if (!input.discover) reads.push(input.directory);
    return read(input);
  }, getState: () => state, workspaces, blocked: () => false, commit: () => assert.fail("unexpected write") });
  const signal = new AbortController().signal;
  const { rows } = await commands["intake.discover"]({ tools: ["codex"] }, signal);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].projectId, projectId);
  state.settings.excludeWorkspaces.push("active");
  const batch = await commands["intake.create"]({ items: [pick(rows[0])] }, signal);
  assert.equal(batch.skipped, 1);
  assert.deepEqual(reads, [other]);
});

test("an existing automatic grant cannot admit an inbox session again, including after undo", async t => {
  const data = [row("trial", "Add a new check")];
  let scans = 0;
  const { run, snapshot } = await board(t, false, input => {
    if (input.importSince) scans++;
    return fake(data)(input);
  }, state => {
    state.localSources = [{ ...key, ignored: [], autoImport: true, autoImportSince: Date.now() - 5000 }];
  });
  const { rows } = await run("intake.discover", { tools: ["codex"] });
  const created = await run("intake.create", { items: [pick(rows[0], "A different title")] });
  assert.equal(created.created, 1);
  for (const undo of [false, true]) {
    if (undo) await run("intake.undo", { token: created.undoToken });
    const { startedAt } = await run("scan.start", { mode: "incremental" });
    let state;
    for (const deadline = performance.now() + 5000; performance.now() < deadline;) {
      await new Promise(resolve => setImmediate(resolve));
      state = await snapshot();
      if (state.scan.startedAt === startedAt && state.scan.state !== "running") break;
    }
    assert.equal(state.scan.state, "done");
    assert.equal(state.tasks.length, undo ? 0 : 1);
  }
  assert.equal(scans, 2);
});

test("only recommend likely new work, keep questions, cancellations and reports for manual review", async t => {
  const suggest = ["请帮我修复登录超时", "实现导出按钮", "回归测试用户权限", "Please review the release notes", "Fix login bug",
    "修复 Super Kanban 创建任务时的闪退"];
  const review = ["已修复登录页面并完成验证", "部署已完成", "不要提交这些文件", "暂不部署生产环境", "为什么需要更新证书",
    "如何测试本地插件", "支持哪些工具？附原文", "更新过了吗", "Do not deploy this change",
    "How to implement rate limiting", "Should we update the cache", "Done: fix mobile layout", "test suite passed",
    "Super Kanban 创建并查询任务", "在看板新建配色待办", "Create a task in Super Kanban",
    "帮我在 Super Kanban 建个待办，标题是整理试用反馈。", "Create a Super Kanban task called Review trial feedback.",
    "帮我在 Super Kanban 里建一张待办卡，标题是整理上线清单。", "Open Super Kanban to review my tasks.",
    "帮我查一下 Super Kanban 里有哪些未完成的任务。", "Show me unfinished tasks in Super Kanban.",
    "查询未完成任务并新建只读验证待办", "列出未完成的任务", "修复" + "登录".repeat(50)];
  const rows = [...suggest, ...review].map((title, i) => row("seed-" + i, title));
  const { run } = await board(t, true, fake(rows));
  const result = await run("intake.discover", { tools: ["codex"] });
  assert.equal(result.rows.length, rows.length);
  assert.deepEqual(result.rows.filter(r => r.reason === "recommended").map(r => r.title).sort(), suggest.sort());
  assert.ok(result.expiresAt > Date.now());
});

test("duplicate-heavy pages and a broken folder do not crowd out a second tool or a later healthy folder", async t => {
  const rows = Array.from({ length: 50 }, (_, i) => row("dup-" + i, "Review support inbox"));
  rows.push(row("broken", "Ignore this unreadable folder", { directory: other }),
    row("later", "Fix app sidebar", { directory: path.resolve("/later") }),
    row("other", "Update guide", { tool: "opencode", at: Date.now() - 5000 }));
  const { run } = await board(t, true, input => {
    if (input.directory === other) throw Error("permission");
    return fake(rows)(input);
  });
  const result = await run("intake.discover", { tools: ["codex", "opencode"] });
  assert.ok(result.more);
  assert.equal(result.rows.length, 50);
  assert.equal(result.errors.length, 1);
  assert.deepEqual(result.rows.filter(r => r.reason === "recommended").map(r => r.title).sort(),
    ["Fix app sidebar", "Review support inbox", "Update guide"]);
});

test("report which selections changed or failed while independently creating healthy choices", async t => {
  const data = [row("a", "Fix spellcheck"), row("b", "Write notes"), row("c", "Add tests"),
    row("d", "Make a draft", { tool: "claude" }), row("e", "Build web app")];
  let unavailable = false;
  const { run } = await board(t, true, input => {
    if (unavailable && input.tool === "claude") throw Error(privateText);
    return fake(data)(input);
  });
  const { rows } = await run("intake.discover", { tools: ["codex", "claude"] });
  const items = data.map(record => pick(rows.find(r => r.title === record.title)));
  await run("task.create", { title: "fix spellcheck!" });
  data[1].title = "A changed title";
  items[2].projectId = projectId;
  await run("project.update", { id: projectId, patch: { archived: true } });
  unavailable = true;
  const result = await run("intake.create", { items: [...items, items[4]] });
  assert.equal(result.created, 1);
  assert.equal(result.skipped, 5);
  assert.deepEqual(result.skippedItems, ["title", "changed", "project", "unavailable", "source"]
    .map((reason, i) => ({ reason, token: items[i].token })));
  assert.ok(result.undoExpiresAt > Date.now());
  assert.ok(!JSON.stringify(result).includes(privateText));
});

test("undo keeps cards with private handoffs or references on recoverable cards", async t => {
  const { run, current } = await board(t, true, fake([row("a", "Review trip plan"), row("b", "Update docs"), row("c", "Fix inbox")]));
  const { rows } = await run("intake.discover", { tools: ["codex"] });
  const batch = await run("intake.create", { items: rows.map(r => pick(r)) });
  const view = await current(), card = view.tasks.find(task => task.id === batch.ids[0]);
  await run("handoff.wait", { boardId: view.storage.boardId, id: card.id, expectedCreatedAt: card.createdAt,
    expectedUpdatedAt: card.updatedAt, expectedRevision: null, wait: { who: "Team", what: "Opinion", followUpDate: "" } });
  const owner = await run("task.create", { title: "Review work" });
  await run("task.relate", { id: owner.id, type: "depends_on", taskId: batch.ids[1] });
  await run("task.delete", { id: owner.id });
  const undo = await run("intake.undo", { token: batch.undoToken });
  assert.deepEqual(undo, { undone: 1, skipped: 2, undoneTokens: [batch.createdTokens[2]] });
  assert.equal((await current()).handoffWaits[0].id, card.id);
});

test("recheck ownership and paused directories before fetching more pages or returning titles", async () => {
  const signal = new AbortController().signal;
  for (const otherInstance of [true, false]) {
    const state = createEmptyState();
    let current = true;
    const reads = [];
    const source = fake([row("a", "Fix banner"), row("b", "Create docs", { directory: other })]);
    const intake = createRecentIntake({ getState: () => state, workspaces: () => [], blocked: () => false, isCurrent: () => current,
      preview: async input => {
        if (!input.discover) {
          reads.push(input.directory);
          if (otherInstance) current = false;
          else state.localSources = [{ ...key, directory: other, paused: true }];
        }
        return source(input);
      } });
    const pending = intake.commands["intake.discover"]({ tools: ["codex"] }, signal);
    if (otherInstance) await assert.rejects(pending);
    else assert.equal((await pending).rows.length, 1);
    assert.deepEqual(reads, [directory]);
  }
});

test("fifty prior title imports cannot starve the connected source picker or the next automatic import", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "recent-page-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, ".codex"));
  const db = new DatabaseSync(path.join(home, ".codex", "state_5.sqlite"));
  const now = Date.now();
  try {
    db.exec("CREATE TABLE threads(id,title,cwd,archived,agent_role,updated_at)");
    const insert = db.prepare("INSERT INTO threads VALUES (?,?,?,0,NULL,?)");
    for (let i = 0; i <= 50; i++) insert.run("row-" + i, "Review ticket " + i, directory, Math.floor(now / 1000) - i);
  } finally { db.close(); }
  const { run, snapshot } = await board(t, false, input => readLocalIndex(input, { home, env: {}, now }), state => {
    state.localSources = [{ ...key, ignored: [], autoImport: true, autoImportSince: now - 60000 }];
  });
  const { rows } = await run("intake.discover", { tools: ["codex"] });
  assert.equal((await run("intake.create", { items: rows.map(r => pick(r)) })).created, 50);
  const next = await run("intake.discover", { tools: ["codex"] });
  assert.deepEqual(next.rows.map(row => row.title), ["Review ticket 50"]);
  const fresh = await run("source.list", { ...key, filter: "new" });
  assert.deepEqual(fresh.rows.map(row => row.title), ["Review ticket 50"]);
  const { startedAt } = await run("scan.start", { mode: "incremental" });
  for (const deadline = performance.now() + 5000; performance.now() < deadline;) {
    const state = await snapshot();
    if (state.scan.startedAt === startedAt && state.scan.state !== "running") {
      assert.equal(state.scan.newTasks, 1);
      assert.equal(state.tasks.length, 51);
      return;
    }
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail("scan did not settle");
});

test("connected title fallback rechecks the exact session without authorizing a transcript or writing from paused sources", async t => {
  const data = [row("selected", "Review all notes")], checked = [];
  const { run, snapshot } = await board(t, false, input => {
    assert.equal(input.turnRequest, undefined);
    if (input.ids) checked.push(input.ids);
    return fake(data)(input);
  }, state => { state.localSources = [{ ...key, ignored: [] }]; });
  const { token } = await run("source.list", key);
  const action = { token, nativeId: "selected", action: "create", titleFallback: true };
  const original = data[0];
  for (const change of [{ title: "New title" }, { at: original.at + 1 }, { nativeId: "different" }]) {
    data[0] = { ...original, ...change };
    await run("source.apply", action, 409);
  }
  data[0] = original;
  await run("source.pause", { ...key, paused: true });
  const paused = await run("source.list", key);
  await run("source.apply", { ...action, token: paused.token }, 409);
  assert.equal(checked.length, 3);
  assert.equal((await snapshot()).tasks.length, 0);
  await run("source.pause", { ...key, paused: false });
  const fresh = await run("source.list", key);
  const card = await run("source.apply", { ...action, token: fresh.token, title: "Ignored client edit" });
  assert.equal(card.title, original.title);
  assert.equal(card.projectId, projectId);
  assert.deepEqual(checked, Array(4).fill(["selected"]));
});

test("balanced title suggestions keep busy tools, distinct issue numbers and quieter folders discoverable", async t => {
  const now = Date.now();
  const input = Array.from({ length: 50 }, (_, i) => row("busy-" + i, "Fix issue #" + (2001 + i), { at: now - i }));
  input.push(row("quiet", "Review payment flow", { tool: "claude", at: now - 3000 }),
    row("secondary", "Fix publishing dialog", { directory: other, at: now - 8000 }),
    row("manual", "How to write a proposal?", { tool: "opencode", at: now - 9000 }));
  const { run } = await board(t, true, fake(input));
  const page = await run("intake.discover", { tools: ["codex", "claude", "opencode"] });
  assert.equal(page.rows.length, 50);
  assert.equal(page.rows.filter(item => item.reason === "recommended").length, 49);
  assert.ok(page.rows.some(item => item.title === "Review payment flow"));
  assert.ok(page.rows.some(item => item.title === "Fix publishing dialog"));
  assert.equal(page.rows.find(item => item.tool === "opencode").hint, "question");
  const tail = await run("intake.discover", { next: page.next });
  assert.equal(tail.next, "");
  assert.equal(tail.more, false);
  assert.equal(new Set([...page.rows, ...tail.rows].map(item => item.title)).size, input.length);
});

test("titles separate requests, progress reports, board matches, duplicate candidates and ambiguous bindings", async t => {
  const data = [row("a", "Fix page crash"), row("b", "Fix page crash", { tool: "claude" }),
    row("c", "Review session transcript"), row("d", "设计新仪表盘"), row("e", "更新说明已发布"),
    row("f", "请暂时不要提交页面"), row("g", "Please open Super Kanban"), row("h", "Review " + "x".repeat(80)),
    row("two", "Fix duplicate destination", { directory: other }), row("two", "Fix duplicate destination")];
  const { run } = await board(t, false, fake(data));
  await run("task.create", { title: "Review session transcript" });
  const { rows } = await run("intake.discover", { tools: ["codex", "claude"] });
  assert.deepEqual(rows.filter(r => r.reason === "recommended").map(r => r.title).sort(), ["Fix page crash", "设计新仪表盘"].sort());
  assert.deepEqual(rows.map(r => r.hint).filter(Boolean).sort(), ["ambiguous", "clipped", "command", "declined", "known", "repeated", "report"]);
  assert.equal(rows.find(r => r.hint === "ambiguous").projectId, "");
  const repeated = rows.find(r => r.hint === "repeated");
  assert.equal(repeated.similarTitle, "Fix page crash");
  assert.equal((await run("intake.create", { items: [pick(rows.find(r => r.hint === "known"))] })).created, 0);
});

test("Antigravity marks shared sessions before the second directory is paged in", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "intake-shared-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, ".gemini", "antigravity");
  fs.mkdirSync(root, { recursive: true });
  const db = new DatabaseSync(path.join(root, "conversation_summaries.db"));
  const now = Date.now(), tool = "antigravity";
  const dirs = [directory, other + "-2", other + "-3", other + "-4"];
  try {
    db.exec("CREATE TABLE conversation_summaries(conversation_id,title,workspace_uris,last_modified_time,nesting_depth,parent_conversation_id)");
    const insert = db.prepare("INSERT INTO conversation_summaries VALUES (?,?,?,?,0,NULL)");
    const uris = (...paths) => JSON.stringify(paths.map(dir => pathToFileURL(dir).href));
    for (let i = 0; i < 3; i++) {
      insert.run("item-" + i, "Fix issue " + i, uris(dirs[i], dirs[i]), new Date(now - i).toISOString());
    }
    insert.run("shared", "Review onboarding", uris(dirs[0], dirs[3]), new Date(now - 10).toISOString());
  } finally { db.close(); }
  const visited = [];
  const { run } = await board(t, false, input => {
    if (!input.discover) visited.push(input.directory);
    return readLocalIndex(input, { home, env: {}, now });
  }, state => { state.localSources = [{ ...key, tool, ignored: [] }]; });
  const first = await run("intake.discover", { tools: [tool] });
  assert.deepEqual(visited, dirs.slice(0, 3));
  const shared = first.rows.find(item => item.title === "Review onboarding");
  assert.equal(shared.hint, "ambiguous");
  assert.equal(shared.reason, "other");
  assert.equal(shared.projectId, "");
  const single = first.rows.find(item => item.title === "Fix issue 0");
  assert.equal(single.projectId, projectId);
  assert.ok(!JSON.stringify(first).includes(dirs[3]));
  const rest = await run("intake.discover", { next: first.next });
  assert.deepEqual(rest.rows, []);
  assert.equal(rest.skipped, 1);
  // Another workspace can become involved without a title or timestamp change.
  const changed = new DatabaseSync(path.join(root, "conversation_summaries.db"));
  try {
    changed.exec("UPDATE conversation_summaries SET workspace_uris=(SELECT workspace_uris FROM conversation_summaries WHERE conversation_id='shared') WHERE conversation_id='item-0'");
  } finally { changed.close(); }
  const batch = await run("intake.create", { items: [pick(shared), pick(single)] });
  assert.deepEqual(batch.createdTokens, [shared.token]);
  assert.deepEqual(batch.skippedItems, [{ token: single.token, reason: "changed" }]);
});

test("extended title windows are explicit, enforced by the real index, and pinned to the reviewed page on save", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "recent-window-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, ".codex"));
  const now = Date.now();
  const db = new DatabaseSync(path.join(home, ".codex", "state_5.sqlite"));
  try {
    db.exec("CREATE TABLE threads(id,title,cwd,archived,agent_role,updated_at_ms)");
    const insert = db.prepare("INSERT INTO threads VALUES (?,?,?,0,NULL,?)");
    for (const age of [1, 12, 31]) insert.run("row-" + age, "Review issue " + age, directory, now - age * 86400000);
  } finally { db.close(); }
  const { run } = await board(t, false, input => readLocalIndex(input, { home, env: {}, now }));
  const tools = ["codex"];
  for (const days of [-1, 0, 29, 31, "30", null]) await run("intake.discover", { tools, days }, 400);
  const first = await run("intake.discover", { tools });
  assert.deepEqual(first.rows.map(r => r.title), ["Review issue 1"]);
  const extended = await run("intake.discover", { tools, days: 30 });
  assert.deepEqual(extended.rows.map(r => r.title), ["Review issue 1", "Review issue 12"]);
  assert.equal((await run("intake.create", { items: [pick(extended.rows[1])] })).created, 1);
});

test("continue in-place over folders and offsets with a shared expiry, preserving prior picks", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: stamp });
  const data = Array.from({ length: 5 }, (_, i) => row("small" + i, "Fix issue #" + i,
    { directory: path.resolve("/folder-" + i), at: stamp - i }));
  const calls = [];
  const { run } = await board(t, false, async input => {
    calls.push(input);
    if (!input.discover && input.directory === data[0].directory) {
      if (!input.page.offset) return { rows: [data[0]], more: true };
      return { rows: [row("later", "Fix issue #98", { at: stamp - 5000, directory: data[0].directory }), data[0]] };
    }
    return fake(data)(input);
  });
  const first = await run("intake.discover", { tools: ["codex"] });
  assert.equal(first.rows.length, 3);
  assert.ok(first.next);
  await run("intake.discover", { next: first.next, tools: ["claude"] }, 400);
  await run("intake.discover", { next: first.next, days: 30 }, 400);
  await run("intake.discover", { next: "bad-token" }, 409);
  t.mock.timers.tick(1000);
  const more = await run("intake.discover", { next: first.next });
  assert.equal(more.expiresAt, first.expiresAt);
  assert.equal(new Set(first.rows.concat(more.rows).map(r => r.title)).size, 6);
  assert.equal(more.next, "");
  const later = more.rows.find(r => r.title === "Fix issue #98");
  assert.equal((await run("intake.create", { items: [pick(later), pick(first.rows[0])] })).created, 2);
  assert.equal(calls.at(-2).page.offset, 50);
  assert.ok(calls.every(c => c.page.titlesOnly && !c.turnRequest));
  t.mock.timers.tick(299000);
  await run("intake.create", { items: [pick(more.rows[0])] }, 409);
});

test("transcript choices recheck token, active scope, prior claims and project revision without returning raw metadata", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: stamp });
  const state = createEmptyState();
  state.projects = [{ id: projectId, updatedAt: "before" }];
  const data = [row("secret", "Review caller", { tool: "grok", raw: privateText })];
  const service = createRecentIntake({ standalone: false, getState: () => state, workspaces: () => [],
    blocked: () => false, preview: async input => ({ ...await fake(data)(input), pasteOnly: ["secret"] }) });
  const result = await service.commands["intake.discover"]({ tools: ["grok"] }, new AbortController().signal);
  const [candidate] = result.rows;
  assert.equal(candidate.pasteOnly, true);
  assert.ok(!JSON.stringify(result).includes("secret"));
  assert.ok(!JSON.stringify(result).includes(directory));
  const selected = service.transcriptSelection({ token: candidate.token });
  assert.equal(selected.row.raw, undefined);
  assert.equal(selected.intake, true);
  assert.equal(selected.owner(), undefined);
  selected.validateCreate("Review caller", projectId);
  selected.validateCreate("Review caller", "");
  state.projects[0].updatedAt = "after";
  assert.throws(() => selected.validateCreate("Review caller", projectId));
  state.tasks = [{ title: "Review caller" }];
  assert.throws(() => selected.validateCreate("Review caller", ""));
  state.tasks = [{ title: "Other", createIntent: selected.digest }];
  assert.throws(selected.owner);
  state.recovery = [{ task: state.tasks.pop() }];
  assert.throws(selected.owner);
  state.recovery = [];
  state.localSources = [{ ...key, tool: "grok", paused: true }];
  assert.throws(selected.owner);
  state.localSources = [];
  t.mock.timers.tick(300000);
  assert.throws(selected.owner);
  assert.throws(() => service.transcriptSelection({ token: candidate.token }));
});

test("a failed next page can be retried without advancing offsets or retiring existing choices", async t => {
  const data = [row("first", "Build search"), row("second", "Add filters")];
  let locked = true;
  const { run } = await board(t, true, input => {
    if (input.discover) return fake(data)(input);
    if (!input.page.offset) return { rows: data.slice(0, 1), more: true };
    assert.equal(input.page.offset, 50);
    if (locked) throw new Error("locked");
    return { rows: data.slice(1) };
  });
  const first = await run("intake.discover", { tools: ["codex"] });
  const failed = await run("intake.discover", { next: first.next });
  assert.equal(failed.errors[0].tool, "codex");
  assert.ok(failed.next);
  locked = false;
  const retry = await run("intake.discover", { next: failed.next });
  assert.equal(retry.errors.length, 0);
  assert.deepEqual(retry.rows.map(r => r.title), ["Add filters"]);
  assert.equal((await run("intake.create", { items: [pick(first.rows[0]), pick(retry.rows[0])] })).created, 2);
});

test("title pagination is bounded, can revoke queued folders and expires if no results were shown", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: stamp });
  const state = createEmptyState();
  const inputs = [];
  const service = createRecentIntake({ standalone: false, getState: () => state, workspaces: () => [], blocked: () => false,
    preview: input => {
      if (input.discover) return { directories: [{ directory, at: stamp }] };
      inputs.push(input.page.offset);
      return { rows: Array.from({ length: 50 }, (_, i) =>
        row("job-" + (i + input.page.offset), "Review issue " + (i + input.page.offset))), more: true };
    } });
  const run = (payload = { tools: ["codex"] }) => service.commands["intake.discover"](payload, new AbortController().signal);
  let page = await run(), total = page.rows.length;
  for (let i = 0; i < 5 && page.next; i++) {
    page = await run({ next: page.next });
    total += page.rows.length;
  }
  assert.equal(total, 200);
  assert.equal(page.next, "");
  assert.equal(page.more, true);
  assert.deepEqual(inputs, [0, 50, 100, 150]);
  const again = await run();
  state.localSources.push({ ...key, paused: true });
  assert.equal((await run({ next: again.next })).rows.length, 0);
  assert.equal(inputs.length, 5);
  state.localSources = [];
  state.externalImportExclusions = Array.from({ length: 50 }, (_, i) => "codex:job-" + i);
  const noResults = await run();
  assert.equal(noResults.rows.length, 0);
  assert.ok(noResults.next);
  assert.equal(noResults.expiresAt, stamp + 300000);
  t.mock.timers.tick(300000);
  await assert.rejects(run({ next: noResults.next }));
});

test("hidden directory aliases never leak via a queued selection or approval", async () => {
  const state = createEmptyState();
  const reads = [];
  const data = [row("alias", "Update restricted work")];
  const service = createRecentIntake({ standalone: false, getState: () => state, workspaces: () => [],
    blocked: () => false, preview: input => {
      if (!input.discover) reads.push(input.directory);
      return fake(data)(input);
    } });
  const run = () => service.commands["intake.discover"]({ tools: ["codex"] }, new AbortController().signal);
  const first = await run();
  const selected = service.transcriptSelection(first.rows[0]);
  state.localSources = [{ ...key, directory: directory + path.sep + ".", paused: true }];
  assert.throws(selected.owner);
  assert.deepEqual((await run()).rows, []);
  assert.deepEqual(reads, [directory]);
});

// Exercise the real title indexes and transcript adapters against a dedicated
// home. No worker can fall back to the developer's account or directories.
async function transcriptBoard(t, standalone) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "intake-turn-"));
  const scope = { home, env: {} }, reads = [];
  const codex = toolFixture(home, "codex"), opencode = toolFixture(home, "opencode");
  t.after(() => {
    codex.db.close();
    opencode.db.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  resumeTool("codex", codex, [{ request: "Recheck the submit button.", reply: "Progress: 80%" }]);
  const list = input => readLocalIndex(input, scope);
  const session = await board(t, standalone, list, undefined, ({ turnRequest }) => {
    reads.push(turnRequest.row.tool);
    return readExternalTurn(turnRequest, list, scope);
  });
  const discover = () => session.run("intake.discover", { tools: ["codex", "opencode"], days: 30 });
  const result = await discover();
  const choice = tool => result.rows.find(item => item.tool === tool);
  const preview = (tool, expected = 200) => session.run("transcript.preview",
    { intake: true, token: choice(tool).token, history: tool === "codex", manual: false }, expected);
  const noLeaks = value => {
    const text = JSON.stringify(value);
    for (const privateValue of [home, codex.id, opencode.id, question, reply, secret, "Recheck the submit button."]) {
      assert.ok(!text.includes(privateValue));
    }
  };
  noLeaks(result);
  assert.equal(result.rows.length, 2);
  assert.deepEqual(reads, []);
  return { ...session, codex, reads, choice, discover, preview, noLeaks };
}

const addedProgress = { summary: "Checked on tablet", steps: ["Check landscape"], files: [], status: "blocked", progress: 85 };
const reviewed = { ...addedProgress, summary: "Approved summary", status: "in_progress", progress: 80,
  files: ["docs/payment.md"], title: "Review payments", goal: "Test checkouts", criteria: "No duplicate requests" };

for (const standalone of [true, false]) {
  const host = standalone ? "MiniMax" : "DSH";
  test(host + " reviews one chosen history and appends another tool's turn without connecting either source", async t => {
    const { run, reads, preview, snapshot, current, choice, discover, noLeaks } = await transcriptBoard(t, standalone);
    const first = await preview("codex");
    assert.deepEqual(reads, ["codex"]);
    assert.deepEqual(first.insight.timeline.map(entry => entry.progress), [70, 80]);
    assert.ok(!JSON.stringify(first).includes(secret));
    const race = await preview("codex");
    const save = { ticket: first.ticket, projectId, fields: reviewed };
    const receipt = await run("transcript.apply", save);
    await run("transcript.apply", save, 409);
    await run("transcript.apply", { ...save, ticket: race.ticket }, 409);
    await preview("codex", 409);
    const repeated = await run("intake.create", { items: [pick(choice("codex"), "Alternate title")] });
    assert.equal(repeated.skippedItems[0].reason, "source");
    const [task] = (await current()).tasks;
    assert.equal(task.id, receipt.id);
    assert.equal(task.projectId, projectId);
    assert.equal(task.notes, reviewed.summary);
    assert.deepEqual(task.tags, ["Codex"]);
    const other = await preview("opencode");
    assert.equal(other.owner, undefined);
    assert.equal(other.insight.request, question);
    const appendTo = { id: task.id, createdAt: task.createdAt, updatedAt: task.updatedAt, projectId };
    const payload = { ticket: other.ticket, appendTo, fields: addedProgress };
    await run("transcript.apply", { ...payload, appendTo: { ...appendTo, updatedAt: "old" } }, 409);
    await run("transcript.apply", { ...payload, projectId }, 400);
    assert.equal((await run("transcript.apply", payload)).id, task.id);
    await run("transcript.apply", payload, 409);
    const saved = await snapshot();
    noLeaks(saved);
    assert.equal(saved.tasks.length, 1);
    assert.equal(saved.tasks[0].notes, reviewed.summary + "\n\n" + addedProgress.summary);
    assert.equal(saved.tasks[0].title, reviewed.title);
    assert.equal(saved.tasks[0].progress, addedProgress.progress);
    assert.deepEqual(saved.localSources || [], []);
    assert.ok(!saved.tasks[0].externalRefs?.length && !saved.tasks[0].sessions?.length);
    assert.ok(!JSON.stringify(saved).includes(first.ticket));
    await run("task.delete", { id: task.id });
    await preview("codex", 409);
    assert.ok(!(await discover()).rows.some(row => row.tool === "codex"));
    assert.equal((await snapshot()).tasks.length, 0);
  });

  test(host + " rejects forged, changed, hidden, expired and duplicate intake reviews", async t => {
    const { run, reads, preview, snapshot, codex, choice } = await transcriptBoard(t, standalone);
    const selected = { intake: true, token: choice("codex").token, manual: false };
    for (const extra of [{ nativeId: codex.id }, { input: {} }, { directory: codex.directory },
      { tool: "opencode" }, { reply }, { intake: "yes" }, { detached: true }]) {
      await run("transcript.preview", { ...selected, ...extra }, 400);
    }
    await run("transcript.preview", { ...selected, token: "invalid" }, 409);
    assert.deepEqual(reads, []);
    const { ticket } = await preview("codex"), save = { ticket, fields: reviewed, projectId };
    await run("transcript.apply", { ...save, fields: { ...reviewed, status: "done" } }, 400);
    const same = await run("task.create", { title: "REVIEW  PAYMENTS!", projectId });
    await run("transcript.apply", save, 409);
    await run("task.delete", { id: same.id });
    await run("transcript.apply", save, 409);
    await run("project.update", { id: projectId, patch: { archived: true } });
    await run("transcript.apply", { ...save, fields: { ...reviewed, title: "New title" } }, 409);
    codex.db.exec("UPDATE threads SET archived = 1");
    await run("transcript.apply", { ticket, fields: reviewed }, 409);
    await preview("codex", 409);
    const pending = await preview("opencode");
    const count = reads.length, now = Date.now();
    t.mock.method(Date, "now", () => now + 300001);
    await preview("opencode", 409);
    await run("transcript.apply", { ticket: pending.ticket, fields: reviewed }, 409);
    assert.equal(reads.length, count);
    assert.equal((await snapshot()).tasks.length, 0);
  });
}

// A standing grant admits metadata only. The inbox must issue its own
// short-lived choices after rechecking the source and the owning task.
function watchedFixture(data, customize) {
  const state = createEmptyState(), calls = [];
  const grant = { revision: "A", tools: ["codex", "claude"], pending: new Map(), bindings: new Map() };
  const signal = new AbortController().signal;
  const intake = createRecentIntake({ standalone: false, blocked: () => false, getState: () => state,
    getWatch: () => grant, workspaces: () => [], commit: () => assert.fail("unapproved write"),
    preview: async input => {
      assert.equal(input.page.titlesOnly, true);
      assert.equal(input.turnRequest, undefined);
      calls.push(input);
      return customize ? customize(input, grant) : fake(data)(input);
    } });
  const discover = (payload = { watch: true }) => intake.commands["intake.discover"](payload, signal);
  const poll = async () => {
    const result = await intake.scan([...grant.tools], signal);
    grant.pending = new Map(result.rows.map(item => [item.digest, item]));
    return result;
  };
  return { state, grant, calls, intake, signal, discover, poll };
}

test("watch polls fair title pages without user choices and cannot widen an explicit grant", async () => {
  const at = Date.now(), data = Array.from({ length: 52 }, (_, i) => row("work-" + i, "Review issue " + i, { at: at - i }));
  data.push(row("quiet", "What about mobile?", { tool: "claude", at: at - 9999 }));
  const { grant, intake, signal, calls, discover, poll } = watchedFixture(data, async input => {
    const result = await fake(data)(input);
    if (result.directories) return result;
    const start = input.page.offset;
    return { rows: result.rows.slice(start, start + 50), more: result.rows.length > start + 50 };
  });
  await assert.rejects(intake.scan(["minimax"], signal));
  await assert.rejects(discover({ watch: true, tools: ["pi"] }));
  await assert.rejects(discover({ watch: true, days: 30 }));
  assert.equal(calls.length, 0);
  const result = await poll();
  assert.equal(result.incomplete, false);
  assert.equal(result.rows.length, 53);
  assert.ok(result.rows.every(item => Object.keys(item).sort().join() === "at,digest,tool" && /^[a-f0-9]{64}$/.test(item.digest)));
  assert.ok(!JSON.stringify(result).includes("quiet"));
  assert.equal(calls.filter(input => input.page.offset === 50).length, 1);
  const first = await discover();
  assert.ok(first.next && first.rows.some(item => item.tool === "claude"));
  const visible = first.rows[0];
  const activity = intake.lookupActivity(visible.token);
  assert.deepEqual(intake.resolveWatched([visible.token]), [activity]);
  assert.throws(() => intake.resolveWatched([visible.token, visible.token]));
  grant.pending.delete(activity.digest);
  assert.throws(() => intake.resolveWatched([visible.token]));
  const otherRow = first.rows[1];
  const selected = intake.transcriptSelection(otherRow);
  grant.revision = "B";
  assert.throws(selected.owner);
  assert.throws(() => intake.resolveWatched([otherRow.token]));
  await assert.rejects(discover({ next: first.next }));
  await assert.rejects(intake.commands["intake.create"]({ items: [pick(otherRow)] }, signal));
  const [manual] = (await discover({ tools: ["codex"] })).rows;
  assert.ok(intake.lookupActivity(manual.token).digest);
  assert.throws(() => intake.resolveWatched([manual.token]));
});

test("a folder rebind invalidates pending reads and writes even when neither project was edited", async () => {
  const alternate = { ...key, scope: "project:alternate" };
  for (const watched of [true, false]) {
    const { state, intake, signal, poll, discover } = watchedFixture([row("new", "Review payment flow")]);
    state.projects = [{ id: projectId, updatedAt: "unchanged" }, { id: "alternate", updatedAt: "unchanged" }];
    state.localSources = [key];
    if (watched) await poll();
    const search = () => discover(watched ? { watch: true } : { tools: [key.tool] });
    const [first] = (await search()).rows;
    assert.equal(first.projectId, projectId);
    const selected = intake.transcriptSelection(first);
    assert.equal(selected.owner(), undefined);
    selected.validateCreate(first.title, projectId);
    selected.validateCreate(first.title, "alternate"); // Direct manual selection is still supported.
    for (const sources of [[alternate], [], [key, alternate], [{ ...key, paused: true }]]) {
      state.localSources = sources;
      assert.throws(selected.owner, { code: "busy" });
      assert.throws(() => selected.validateCreate(first.title, projectId), { code: "busy" });
      if (watched) assert.throws(() => intake.resolveWatched([first.token]), { code: "busy" });
      const batch = await intake.commands["intake.create"]({ items: [pick(first)] }, signal);
      assert.equal(batch.created, 0);
      assert.deepEqual(batch.skippedItems, [{ token: first.token, reason: "project" }]);
    }
    state.localSources = [];
    const [unbound] = (await search()).rows;
    assert.equal(unbound.projectId, "");
    state.localSources = [alternate];
    assert.throws(intake.transcriptSelection(unbound).owner, { code: "busy" });
    const [fresh] = (await search()).rows;
    assert.equal(fresh.projectId, "alternate");
    intake.transcriptSelection(fresh).validateCreate(fresh.title, "alternate");
    state.projects[1].updatedAt = "new revision";
    assert.throws(intake.transcriptSelection(fresh).owner, { code: "busy" });
  }
});

test("watch matches active receipt, linked and explicit append owners only, then rechecks each revision", async () => {
  const data = ["receipt", "connected", "appended", "new", "ignored", "suppressed", "trash", "ambiguous", "done", "other-project"]
    .map(id => row(id, "Improve " + id));
  const { state, grant, intake, signal, poll, discover } = watchedFixture(data);
  state.projects = [{ id: projectId, updatedAt: "project-revision" }, { id: "other", updatedAt: "other" }];
  state.localSources = [{ ...key, ignored: ["ignored"] }];
  state.externalImportExclusions = ["codex:suppressed"];
  const { importIdentity } = await import("../server/source-records.mjs");
  const task = (id, props = {}) => ({ id, title: "Card " + id, status: "in_progress", projectId,
    createdAt: "created", updatedAt: "revision", ...props });
  const receipt = (index, props) => task(data[index].nativeId, { createIntent: importIdentity(data[index]), ...props });
  const appended = task("append-target");
  grant.bindings.set(importIdentity(data[2]), { id: appended.id, createdAt: appended.createdAt });
  state.tasks = [receipt(0), task("linked", { externalRefs: [data[1]] }), appended,
    receipt(7), receipt(7, { id: "second-task" }), receipt(8, { status: "done" }), receipt(9, { projectId: "other" })];
  state.recovery = [{ task: receipt(6) }];
  const pollResult = await poll();
  assert.deepEqual(new Set(pollResult.rows.map(r => r.digest)), new Set(data.slice(0, 4).map(importIdentity)));
  const { rows } = await discover();
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.filter(item => item.owner).map(item => item.owner.id).sort(), ["append-target", "linked", "receipt"]);
  assert.ok(!JSON.stringify(rows).includes(directory));
  for (const item of rows.filter(r => r.owner)) {
    const choice = intake.transcriptSelection(item);
    assert.equal(choice.watchOwner, true);
    assert.equal(choice.owner().id, item.owner.id);
    assert.equal(item.projectId, projectId);
    assert.equal(item.owner.projectId, projectId);
    assert.throws(() => choice.validateCreate("Different title", projectId));
  }
  const ownerRow = rows.find(item => item.owner?.id === appended.id);
  const selected = intake.transcriptSelection(ownerRow);
  const refused = await intake.commands["intake.create"]({ items: [pick(ownerRow, "Not a new card")] }, signal);
  assert.equal(refused.created, 0);
  assert.equal(refused.skippedItems[0].reason, "source");
  appended.updatedAt = "changed";
  assert.throws(selected.owner);
  assert.throws(() => intake.resolveWatched([ownerRow.token]));
  state.localSources[0].paused = true;
  assert.deepEqual((await discover()).rows, []);
  state.localSources[0].paused = false;
  state.tasks.splice(state.tasks.indexOf(appended), 1);
  assert.equal((await poll()).rows.length, 3, "a missing explicit target cannot become a new task");
  state.tasks[1].externalRefs[0] = { ...data[1], directory: other };
  assert.equal((await poll()).rows.length, 2);
});

test("watch does not issue choices from an in-flight revoked scan or stale activity", async () => {
  const item = row("example", "Review pending changes");
  let revoke = true;
  const { poll, discover, grant, intake } = watchedFixture([item], (input, grant) => {
    if (!input.discover && revoke) grant.tools = [];
    return fake([item])(input);
  });
  await assert.rejects(poll());
  grant.tools = ["codex"];
  revoke = false;
  await poll();
  const old = (await discover()).rows[0];
  item.at++;
  assert.deepEqual((await discover()).rows, []);
  await poll();
  assert.throws(() => intake.resolveWatched([old.token]));
  const [fresh] = (await discover()).rows;
  assert.equal(fresh.at, item.at);
  revoke = true;
  await assert.rejects(discover());
});

test("manual discovery cannot create or review a second card for a watched append, including older choices", async () => {
  const data = [row("once", "Review documentation")];
  const { state, grant, intake, signal, discover, poll } = watchedFixture(data);
  const manual = () => discover({ tools: ["codex"] });
  await poll();
  const [original] = (await manual()).rows;
  const selected = intake.transcriptSelection(original);
  const key = intake.lookupActivity(original.token).digest;
  const task = { id: "linked", createdAt: "created", updatedAt: "revision", title: "Original card" };
  state.tasks.push(task);
  grant.bindings.set(key, { id: task.id, createdAt: task.createdAt });
  assert.equal((await discover()).rows[0].owner.id, task.id);
  assert.deepEqual((await manual()).rows, []);
  assert.throws(selected.owner);
  assert.throws(() => selected.validateCreate("Other title"));
  const skipped = await intake.commands["intake.create"]({ items: [pick(original)] }, signal);
  assert.deepEqual(skipped.skippedItems, [{ token: original.token, reason: "source" }]);
  grant.pending.clear();
  assert.deepEqual((await manual()).rows, []);
  grant.bindings.clear();
  assert.equal((await manual()).rows.length, 1);
});

test("a watch excludes ambiguous folders and continues past source errors without exposing private text", async () => {
  const data = [row("shared", "Check release"), row("failing", "Review copy", { tool: "claude" }),
    row("valid", "Do this", { directory: other })];
  const { grant, poll, discover } = watchedFixture(data, async input => {
    if (input.tool === "claude") throw new Error(privateText);
    return fake(data)(input);
  });
  grant.tools.push("antigravity");
  data[0].tool = "antigravity";
  data.push({ ...data[0], directory: other });
  const result = await poll();
  assert.equal(result.incomplete, true);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].tool, "codex");
  const visible = await discover();
  assert.deepEqual(visible.rows.map(item => item.title), ["Do this"]);
  assert.ok(!JSON.stringify([result, visible]).includes(privateText));
});

test("watch automatically steps past previously seen folders to the first pending activity", async () => {
  const data = Array.from({ length: 7 }, (_, i) => row("session-" + i, "Verify change " + i,
    { directory: path.join(directory, "project-" + i), at: Date.now() - i }));
  const { grant, calls, discover, poll, intake } = watchedFixture(data);
  const { rows } = await poll();
  assert.equal(rows.length, 7);
  grant.pending = new Map([[rows.at(-1).digest, rows.at(-1)]]);
  calls.length = 0;
  const result = await discover();
  assert.deepEqual(result.rows.map(item => item.title), ["Verify change 6"]);
  assert.equal(result.next, "");
  assert.ok(calls.every(input => input.tool === "codex"), "no re-read of sources with nothing pending");
  assert.deepEqual(intake.resolveWatched([result.rows[0].token]), [rows.at(-1)]);
  grant.pending.clear();
  calls.length = 0;
  assert.deepEqual((await discover()).rows, []);
  assert.equal(calls.length, 0, "an empty activity inbox is not a request for a new scan");
});

test("watch stops queued title reads if a different window revokes permission during folder lookup", async () => {
  const data = [row("private", "Improve the app")];
  const { poll, calls } = watchedFixture(data, (input, grant) => {
    if (input.discover) grant.revision = "revoked";
    return fake(data)(input);
  });
  await assert.rejects(poll());
  assert.equal(calls.length, 1);
  assert.ok(calls[0].discover);
});

test("an unavailable tool with pending activities counts as incomplete even when other tools work", async () => {
  const data = [row("old", "Review this"), row("other", "Add notes", { tool: "claude" })];
  let absent = false;
  const { poll, grant } = watchedFixture(data, input => {
    if (absent && input.tool === "codex") throw Error("missing");
    return fake(data)(input);
  });
  assert.equal((await poll()).rows.length, 2);
  absent = true;
  const result = await poll();
  assert.equal(result.incomplete, true);
  assert.deepEqual(result.rows.map(row => row.tool), ["claude"]);
  grant.pending.clear();
  assert.equal((await poll()).incomplete, false, "never-installed optional tools need no warning");
});
