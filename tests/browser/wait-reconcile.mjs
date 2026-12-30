import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import en from "../../locales/en.mjs";
import { miniSessions, seedProgress } from "./progress-reconcile.mjs";

export async function waitReconcile(page, url, language = "zh", mini = false, fixture) {
  const zh = language === "zh", t = key => zh ? key : en[key];
  const button = (scope, key) => scope.getByRole("button", { name: t(key), exact: true });
  const api = url + "/super-kanban/api/";
  const state = async () => (await page.request.get(api + "state")).json();
  const cmd = async (op, payload) => {
    const res = await page.request.post(api + "command", { headers: { Origin: url }, data: { op, payload } });
    assert.ok(res.ok(), await res.text());
    return (await res.json()).data;
  };
  const [today, tomorrow] = await page.evaluate(() => [0, 1].map(offset => {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
  }));
  const sent = zh ? "小林已经发送样稿。" : "Ava sent the proof.";
  const partial = zh ? "小林只发送了部分样稿。" : "Ava sent part of the proof.";
  const cancelled = zh ? "小林取消了发送样稿。" : "Ava cancelled sending the proof.";
  const moved = zh ? "小林改到" + tomorrow + "发送样稿。" : "Ava rescheduled sending the proof to " + tomorrow + ".";
  const wait = { who: zh ? "小林" : "Ava", what: zh ? "发送样稿" : "send the proof", followUpDate: today };
  const rows = [sent, "Measured hall", "Never read"].map((lastAssistantText, i) => ({
    title: "Illustration " + i, sessionId: "gallery-print-" + i, status: "idle", updatedAtMs: Date.now() - 60000 - i,
    lastAssistantText,
  }));
  if (!mini) seedProgress(fixture, rows.map(row => ({ ...row, lastAssistantText: "Awaiting sample." })));
  const project = await cmd("project.create", { name: "Gallery" });
  const create = title => cmd("task.create", { title, status: "in_progress", projectId: project.id, notes: "Keep this" });
  const local = await create("Use the right print");
  let linked = await create("Send to print");
  for (const [index, row] of rows.slice(0, 2).entries()) {
    const target = { id: linked.id, expectedUpdatedAt: linked.updatedAt };
    linked = mini ? await cmd("task.update", { ...target, patch: {
      captureKey: createHash("sha256").update("mm-session/v1:" + row.sessionId).digest("hex"),
      captureStamp: 1, ...(index && { appendCapture: true }),
    } }) : await cmd("task.linkSession", { ...target, sessionId: row.sessionId });
  }
  const boardId = (await state()).storage.boardId;
  const start = (task, previous = null, fields = wait) => cmd("handoff.wait", {
    boardId, id: task.id, expectedCreatedAt: task.createdAt, expectedUpdatedAt: task.updatedAt,
    expectedRevision: previous?.revision || null, wait: fields,
  });
  await start(linked);
  await start(local);
  const now = Date.now();
  rows.forEach((row, i) => { row.updatedAtMs = now - i; });
  if (mini) await page.addInitScript(miniSessions, { rows, language });
  else {
    seedProgress(fixture, rows, true);
    const limit = Date.now() + 8000;
    for (;;) {
      const { sessions } = await (await page.request.get(api + "sessions")).json();
      if (rows.slice(0, 2).every(row => sessions.some(s => s.id === row.sessionId && s.lastActivityAt === row.updatedAtMs))) break;
      assert.ok(Date.now() < limit, "Updated metadata was not indexed");
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  }
  const before = await state(), writes = [], reads = [];
  const observe = request => {
    if (request.url().startsWith(api + "session/")) reads.push(request.url());
    if (request.url() === api + "command") writes.push(request.postDataJSON());
  };
  const fits = async locator => assert.ok(await locator.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  const match = (scope, kind) => scope.locator('.sk-wait-review[data-kind="' + kind + '"]');
  const inbox = page.locator(".sk-session-inbox"), editor = page.locator(".sk-handoff-dialog");
  const progress = page.locator(".sk-progress-dialog"), drawer = page.locator(".sk-drawer");
  const note = progress.getByRole("textbox", { name: t("进展内容"), exact: true });
  const date = editor.getByLabel(t("何时跟进"), { exact: true });
  const close = () => editor.waitFor({ state: "hidden" });
  page.on("request", observe);
  try {
    await page.setViewportSize({ width: 1260, height: 820 });
    await page.goto(url + (mini ? "" : "/?lang=" + language));
    await page.locator("[data-sk-view=today]").click();
    await page.setViewportSize({ width: 320, height: 700 });
    await button(page.locator(".sk-today-view"), "会话收件箱").press("Enter");
    await button(inbox, "发现最近会话").press("Enter");
    const pick = row => inbox.locator(".sk-inbox-item").filter({ hasText: row.title }).locator("button").first();
    await pick(rows[0]).waitFor();
    assert.equal(await inbox.locator(".sk-wait-review").count(), 0);
    assert.deepEqual(mini ? await page.evaluate(() => window.progressCalls.reads) : reads, []);
    await pick(rows[0]).press("Enter");
    const done = match(inbox, "done");
    await done.getByText(sent, { exact: true }).waitFor();
    await fits(done);
    await button(done, "结束等待").press("Enter");
    await editor.getByText(sent, { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await close();
    assert.ok(await button(done, "结束等待").evaluate(node => document.activeElement === node));
    await button(inbox, "返回列表").click();
    await pick(rows[1]).click();
    await button(inbox, "返回列表").click();
    await inbox.locator(".sk-reconcile-open").press("Enter");
    const panel = inbox.locator(".sk-progress-merge");
    await panel.getByRole("checkbox", { name: /Measured hall/ }).press("Space");
    await button(match(panel, "done"), "结束等待").click();
    assert.deepEqual(writes, []);
    await button(editor, "确认结束等待").press("Enter");
    await close();
    await panel.locator(".sk-wait-review").waitFor({ state: "detached" });
    await panel.getByText(t("已结束等待"), { exact: true }).waitFor();
    assert.equal(await panel.locator("input:checked").count(), 1);
    await button(panel, "取消对账").click();
    await button(inbox, "关闭").click();
    const row = task => page.locator('.sk-today-row[data-handoff-due][data-task-id="' + task.id + '"]');
    await row(linked).waitFor({ state: "detached" });
    await row(local).press("Enter");
    await button(drawer, "核对回复").press("Enter");
    await note.fill(partial);
    await button(match(progress, "partial"), "保留等待").press("Enter");
    await progress.getByText(t("已保留等待"), { exact: true }).waitFor();
    await note.fill(sent + "\n" + cancelled);
    const conflict = match(progress, "conflict");
    await conflict.getByText(cancelled, { exact: true }).waitFor();
    assert.equal(await button(conflict, "结束等待").count(), 0);
    assert.equal(await button(conflict, "核对改期").count(), 0);
    // An abbreviated correction in the same pasted reply must stay beside
    // the initial claim, with no shortcut to end the wait.
    const correction = zh ? "小林更正：还没发。" : "Ava hasn't sent it yet.";
    await button(progress, "粘贴 AI 回复").press("Enter");
    await progress.getByLabel(t("最终回复"), { exact: true }).fill(sent + "\n" + correction);
    await button(progress, "本地提取").press("Enter");
    await progress.locator(".sk-wait-review").waitFor();
    assert.equal(await button(progress, "结束等待").count(), 0);
    await conflict.getByText(sent, { exact: true }).waitFor();
    await conflict.getByText(correction, { exact: true }).waitFor();
    await fits(conflict);
    await page.keyboard.press("Escape");
    await button(progress, "放弃编辑").press("Enter");
    await note.fill(moved);
    await match(progress, "moved").getByRole("button", { name: new RegExp(t("核对改期")) }).press("Enter");
    assert.equal(await date.inputValue(), tomorrow);
    await fits(editor.locator(".sk-modal-body"));
    await button(editor, "确认改期").click();
    await close();
    await progress.getByText(t("已调整交接跟进日"), { exact: true }).waitFor();
    assert.equal(await note.inputValue(), moved);
    const [rescheduled] = (await state()).handoffWaits;
    assert.equal(rescheduled.id, local.id);
    assert.equal(rescheduled.followUpDate, tomorrow);
    assert.equal(rescheduled.who, wait.who);
    assert.equal(rescheduled.what, wait.what);
    await row(local).waitFor({ state: "detached" });

    // Another window changes only the wait. Neither edited text field
    // should be lost or silently rebound to the replacement revision.
    await note.fill("Private draft");
    await button(progress, "粘贴 AI 回复").press("Enter");
    await progress.getByLabel(t("最终回复"), { exact: true }).fill(cancelled);
    await button(progress, "本地提取").press("Enter");
    const summary = progress.getByLabel(t("追加进展"), { exact: true });
    await summary.fill("Private edit");
    await button(match(progress, "cancelled"), "结束等待").click();
    await editor.getByText(cancelled, { exact: true }).waitFor();
    const replacement = await start(local, rescheduled);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await editor.getByRole("alert").waitFor();
    assert.ok(await button(editor, "确认结束等待").isDisabled());
    await page.keyboard.press("Escape");
    await close();
    assert.equal(await summary.inputValue(), "Private edit");
    assert.equal(await match(progress, "cancelled").count(), 0);
    await page.keyboard.press("Escape");
    await button(progress, "放弃编辑").press("Enter");
    assert.equal(await note.inputValue(), "Private draft");
    const after = await state();
    assert.deepEqual(after.tasks, before.tasks);
    assert.deepEqual(after.handoffWaits, [replacement]);
    assert.deepEqual(writes.map(row => row.op), ["handoff.wait", "transcript.preview", "handoff.wait", "transcript.preview"]);
    assert.doesNotMatch(JSON.stringify(writes), /Private edit|Private draft|gallery-print/);
    if (mini) assert.deepEqual(await page.evaluate(() => window.progressCalls),
      { reads: rows.slice(0, 2).map(row => row.sessionId), runs: 0 });
    else assert.equal(reads.length, 2);
  } finally { page.off("request", observe); }
}
