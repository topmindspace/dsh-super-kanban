import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import { SESSION_FILE_NAME } from "../../server/sessions.mjs";
import en from "../../locales/en.mjs";

export function seedProgress(fixture, rows, update = false) {
  const home = fixture.temporaryHome;
  assert.equal(home, process.env.DSH_HOME);
  assert.equal(path.dirname(home), path.resolve(os.tmpdir()));
  assert.match(path.basename(home), /^kanban-browser-/);
  const write = (file, bytes) => {
    const name = path.join(home, file);
    fs.mkdirSync(path.dirname(name), { recursive: true });
    fs.writeFileSync(name, bytes, { flag: update ? "w" : "wx" });
  };
  const hall = { path: home, title: "Hall plans", sessionIds: rows.map(item => item.sessionId) };
  write("storages/workspace.json", JSON.stringify({ global: { workspaceIds: ["hall"] }, tables: { workspaces: { hall } } }));
  for (const { sessionId: id, title, updatedAtMs: time, lastAssistantText: text } of rows) {
    const identity = { createdAt: time - 5 - (update ? 60000 : 0), cwd: home };
    const turns = [
      ["session", { id, ...identity }], ["session/title", { title, source: { kind: "provider" } }],
      ["user/message", { content: [{ type: "text", text: "Private venue question" }] }],
      ["turn/start", { turn: 1 }], ["assistant/message", { message: { content: [{ type: "text", text }] } }],
      ["turn/end", { turn: 1, reason: { kind: "completed" } }],
    ].map(([type, data], i) => JSON.stringify({ type, data, seq: i + 1, time: time - 5 + i }));
    write(path.join("sessions", "hall", id, SESSION_FILE_NAME), zstdCompressSync(Buffer.from(turns.join("\n") + "\n")));
    write("storages/session_projcache/sessions/" + id + ".json", JSON.stringify({ record: { identity,
      rows: { title: { val: title }, sessionStats: { val: { turns: 1 } }, timeContext: { val: { lastMessageTime: time } } },
    } }));
  }
}

export function miniSessions({ rows, language }) {
  const calls = window.progressCalls = { reads: [], runs: 0 };
  window.miniapp = {
    session: {
      async list() { return { sessions: rows.map(({ lastAssistantText, ...meta }) => meta) }; },
      async get(id) {
        calls.reads.push(id || "current");
        const row = id ? rows.find(item => item.sessionId === id) : rows[0];
        return window.changedDuringRead ? { ...row, updatedAtMs: row.updatedAtMs + 1 } : row;
      },
    },
    agent: { run() { calls.runs++; }, cancel() {} },
    host: { ui: { subscribe(callback) { callback({ language: language === "zh" ? "zh-Hans" : language, theme: "dark" }); } } },
  };
}

export async function progressReconcile(page, url, language = "zh", mini = false, fixture) {
  const t = key => language === "en" ? en[key] : key;
  const button = (root, key) => root.getByRole("button", { name: t(key), exact: true });
  const api = url + "/super-kanban/api/";
  const cmd = async (op, payload) => {
    const res = await page.request.post(api + "command", { headers: { Origin: url }, data: { op, payload } });
    assert.ok(res.ok(), await res.text());
    return (await res.json()).data;
  };
  const tasks = async () => (await (await page.request.get(api + "state")).json()).tasks;
  const project = await cmd("project.create", { name: "Hall" });
  const other = await cmd("project.create", { name: "Hall" });
  const title = "Entrance review", notes = "Handwritten note\n\nConfirmed six seats.";
  const card = await cmd("task.create", { title, projectId: project.id, notes, goal: "Check the route",
    status: "blocked", progress: 60, acceptanceCriteria: "Walk the route" });
  const duplicate = await cmd("task.create", { title, projectId: other.id });
  const now = Date.now() - 10000;
  const rows = [
    ["Day shift", "Summary: Confirmed six seats\nShared result\nRamp measured\nTests passed.\nProgress: 30%"],
    ["Night shift", "Summary: Shared result\nDoors marked\nTests failed.\nNext step: Call venue"],
    ["Unrelated chat", "Summary: Never read this"],
  ].map(([name, lastAssistantText], i) => ({
    title: name, sessionId: "progress-chat-" + i, status: "idle", lastAssistantText, updatedAtMs: now - i * 1000,
  }));
  if (mini) await page.addInitScript(miniSessions, { rows, language });
  else seedProgress(fixture || { temporaryHome: process.env.DSH_HOME },
    rows.map(row => ({ ...row, updatedAtMs: row.updatedAtMs - 60000, lastAssistantText: "Original assignment" })));
  const target = board => board.find(item => item.id === card.id);
  for (const [index, row] of rows.slice(0, 2).entries()) {
    const entry = { id: card.id, expectedUpdatedAt: target(await tasks()).updatedAt };
    if (mini) await cmd("task.update", { ...entry, patch: {
      captureKey: createHash("sha256").update("mm-session/v1:" + row.sessionId).digest("hex"),
      captureStamp: 1, ...(index && { appendCapture: true }),
    } });
    else await cmd("task.linkSession", { ...entry, sessionId: row.sessionId });
  }
  if (!mini) {
    seedProgress(fixture || { temporaryHome: process.env.DSH_HOME }, rows, true);
    // Linking publishes a short-lived metadata index. Wait for the two
    // simulated updates to be visible, without loading either reply.
    const limit = Date.now() + 8000;
    for (;;) {
      const { sessions } = await (await page.request.get(api + "sessions")).json();
      if (rows.slice(0, 2).every(row => sessions.some(item =>
        item.id === row.sessionId && item.lastActivityAt === row.updatedAtMs))) break;
      assert.ok(Date.now() < limit, "updated DSH metadata did not arrive");
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  }
  const before = await tasks();
  const requests = [], reads = [];
  const inspect = request => {
    if (request.url() === api + "command") requests.push(request.postDataJSON());
    if (request.url().startsWith(api + "session/")) reads.push(request.url());
  };
  page.on("request", inspect);
  try {
    await page.setViewportSize({ width: 1220, height: 790 });
    await page.goto(url + (mini ? "" : "/?lang=" + language));
    await page.locator("[data-sk-view=today]").click();
    await page.setViewportSize({ width: 320, height: 700 });
    await button(page.locator(".sk-today-view"), "会话收件箱").press("Enter");
    const inbox = page.locator(".sk-session-inbox");
    const quick = language === "zh";
    if (quick) {
      await button(inbox, "检查关联会话有没有更新").press("Enter");
      await inbox.locator(".sk-catchup").waitFor();
      const batch = inbox.locator(".sk-reconcile-batch");
      assert.equal(await batch.count(), 1);
      const scope = await batch.innerText();
      for (const row of rows.slice(0, 2)) assert.ok(scope.includes(row.title));
      assert.ok(scope.includes(title));
      assert.doesNotMatch(scope, /Unrelated chat|Private venue|Ramp measured/);
      assert.deepEqual(mini ? await page.evaluate(() => window.progressCalls.reads) : reads, []);
      if (mini) {
        await page.evaluate(() => { window.changedDuringRead = true; });
        await batch.press("Enter");
        await inbox.getByText(t("会话已变化，请重新补查。"), { exact: true }).waitFor();
        assert.deepEqual(await page.evaluate(() => window.progressCalls.reads), [rows[0].sessionId]);
        assert.equal(await inbox.locator(".sk-progress-merge,.sk-reconcile-open:not(.sk-reconcile-batch)").count(), 0);
        await page.evaluate(() => { window.changedDuringRead = false; });
        await button(inbox, "检查关联会话有没有更新").press("Enter");
      }
      await batch.press("Enter");
    } else if (mini) {
      await button(inbox, "提取当前会话").click();
      await button(inbox, "返回列表").click();
    }
    if (!quick) await button(inbox, "发现最近会话").click();
    for (const { title: name } of quick ? [] : rows.slice(mini ? 1 : 0, 2)) {
      await inbox.locator(".sk-inbox-item").filter({ hasText: name }).locator("button").first().click();
      await button(inbox, "返回列表").click();
    }
    const panel = inbox.locator(".sk-progress-merge");
    const open = () => inbox.locator(".sk-reconcile-open").press("Enter");
    const save = button(panel, "确认追加所选进展");
    if (!quick) await open();
    const facts = (state, text) => panel.locator('[data-state="' + state + '"]').filter({ hasText: text });
    await facts("repeat", "Shared result").waitFor();
    assert.ok(await facts("recorded", "Confirmed six seats").isVisible());
    assert.ok(await facts("earlier", "Doors marked").isVisible());
    assert.ok(await facts("conflict", "30%").isVisible());
    assert.equal(await panel.locator('[data-state="conflict"] input').count(), 0);
    assert.equal(await panel.locator('[data-state="conflict"]').count(), 3);
    assert.equal(await save.isDisabled(), true);
    const selectNew = panel.getByRole("button", { name: t("选中新增进展（{0}）").replace("{0}", 2) });
    await selectNew.press("Enter");
    assert.equal(await panel.locator("input:checked").count(), 2);
    assert.equal(await panel.locator('[data-state="new"] input:checked').count(), 2);
    await panel.getByRole("checkbox", { name: /Doors marked/ }).press("Space");
    await button(panel, "取消选择新增进展").press("Enter");
    assert.equal(await panel.locator("input:checked").count(), 1);
    assert.ok(await panel.getByRole("checkbox", { name: /Doors marked/ }).isChecked());
    await panel.getByRole("checkbox", { name: /Doors marked/ }).press("Space");
    assert.ok(await save.isDisabled());
    const choose = async (resumeFrame = false) => {
      for (const text of ["Shared result", "Ramp measured", "Doors marked"]) {
        const input = panel.getByRole("checkbox", { name: new RegExp(text) });
        if (resumeFrame && text === "Shared result") {
          await input.focus();
          await page.keyboard.down("Space");
          try { await page.evaluate(() => window.resumeComparisonFrame()); }
          finally { await page.keyboard.up("Space"); }
        } else await input.press("Space");
        assert.ok(await input.isChecked(), text + " was not selected");
      }
      assert.equal(await panel.locator("input:checked").count(), 3);
      const addition = await panel.locator(".sk-progress-addition").innerText();
      for (const text of ["Shared result", "Ramp measured", "Doors marked"]) assert.ok(addition.includes(text), text);
    };
    await choose();
    assert.ok(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    assert.deepEqual(requests, []);
    // A competing revision after the click leaves the selection available
    // for inspection. A deliberate recheck must precede a second write.
    const edited = notes + "\n\nRevised by another editor";
    await page.route(api + "command", async route => {
      await cmd("task.update", { id: card.id, expectedUpdatedAt: target(before).updatedAt, patch: { notes: edited } });
      await route.continue();
    }, { times: 1 });
    await save.press("Enter");
    await panel.getByRole("alert").waitFor();
    assert.ok(await save.isDisabled());
    assert.equal(await panel.locator("input:checked").count(), 3);
    assert.equal(target(await tasks()).notes, edited);
    // A late frame between Space down and up must not steal focus from
    // a checkbox after a recheck. Run it at exactly that point.
    await page.evaluate(() => {
      const frame = window.requestAnimationFrame, pending = [];
      window.requestAnimationFrame = callback => pending.push(callback);
      window.resumeComparisonFrame = () => {
        window.requestAnimationFrame = frame;
        delete window.resumeComparisonFrame;
        for (const callback of pending) callback(performance.now());
      };
    });
    await button(panel, "重新核对任务").press("Enter");
    await choose(true);
    await save.press("Enter");
    await button(panel, "关闭对账").click();
    const after = await tasks();
    const saved = target(after);
    assert.ok(saved.notes.startsWith(edited + "\n\n"));
    for (const word of ["Confirmed six seats", "Shared result", "Ramp measured", "Doors marked"])
      assert.equal(saved.notes.split(word).length, 2, word);
    assert.doesNotMatch(saved.notes, /Tests|30%|Call venue/);
    assert.equal(after.length, before.length);
    assert.deepEqual(after.find(item => item.id === duplicate.id), before.find(item => item.id === duplicate.id));
    for (const key of ["status", "goal", "progress", "acceptanceCriteria", "lockedFields", "captureKey", "captureStamp",
      "captureLinks", "sessions", "nextSteps", "subtasks", "acceptedAt"]) assert.deepEqual(saved[key], target(before)[key], key);
    await open();
    assert.ok(await save.isDisabled());
    assert.equal(await panel.getByRole("checkbox").count(), 0);
    assert.equal(await facts("recorded", "Shared result").count(), 2);
    assert.deepEqual(requests.map(item => item.op), ["task.reconcileProgress", "task.reconcileProgress"]);
    assert.equal(requests[1].payload.sources.length, 2);
    if (mini) {
      assert.deepEqual(await page.evaluate(() => window.progressCalls), {
        runs: 0, reads: [...(quick ? [rows[0].sessionId, rows[0].sessionId] : ["current"]), rows[1].sessionId] });
      assert.doesNotMatch(JSON.stringify(requests), /progress-chat-/);
    } else assert.equal(reads.length, 2);
    assert.doesNotMatch(JSON.stringify(requests), /Tests|30%|Call venue|Private venue|Unrelated chat/);
  } finally { page.off("request", inspect); }
}
