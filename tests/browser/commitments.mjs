import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import en from "../../locales/en.mjs";
import { miniSessions, seedProgress } from "./progress-reconcile.mjs";

export async function commitments(page, url, language = "zh", mini = false, fixture) {
  const t = key => language === "en" ? en[key] : key;
  const button = (scope, key) => scope.getByRole("button", { name: t(key), exact: true });
  const field = (scope, key) => scope.getByLabel(t(key), { exact: true });
  const api = url + "/super-kanban/api/";
  const state = async () => (await page.request.get(api + "state")).json();
  const command = async (op, payload) => {
    const response = await page.request.post(api + "command", { headers: { Origin: url }, data: { op, payload } });
    assert.ok(response.ok(), await response.text());
    return (await response.json()).data;
  };
  const [midnight, today, tomorrow] = await page.evaluate(() => {
    const day = new Date();
    const midnight = day.setHours(0, 0, 0, 0);
    return [midnight, ...[0, 1].map(offset => {
      day.setDate(day.getDate() + offset);
      return [day.getFullYear(), String(day.getMonth() + 1).padStart(2, "0"), String(day.getDate()).padStart(2, "0")].join("-");
    })];
  });
  const zh = language === "zh";
  const quote = zh ? "小林明天会发送样稿。" : "Ava will send the proof tomorrow.";
  const who = zh ? "小林" : "Ava", what = zh ? "发送样稿" : "send the proof";
  const rows = [quote, "Measured the entrance.", "Never selected."].map((lastAssistantText, i) => ({
    title: "Venue desk " + i, sessionId: "venue-chat-" + i, status: "idle", lastAssistantText,
    // The actual assistant event in this fixture is 1 ms before the
    // metadata update. They fall on different days on the reviewing device.
    updatedAtMs: midnight - i * 1000,
  }));
  if (mini) await page.addInitScript(miniSessions, { rows, language });
  else seedProgress(fixture, rows);
  const project = await command("project.create", { name: "Autumn exhibition" });
  const fields = { projectId: project.id, status: "in_progress", notes: "Keep this", title: "Venue proof" };
  const linked = await command("task.create", fields);
  const other = await command("task.create", fields);
  const poster = await command("task.create", { ...fields, progress: 40, title: "发布展览海报" });
  const latest = async id => (await state()).tasks.find(task => task.id === id);
  await command("task.update", { id: linked.id, expectedCreatedAt: linked.createdAt, expectedUpdatedAt: linked.updatedAt,
    patch: { followUpDate: tomorrow } });
  for (const [index, row] of rows.slice(0, 2).entries()) {
    const entry = { id: linked.id, expectedUpdatedAt: (await latest(linked.id)).updatedAt };
    if (mini) await command("task.update", { ...entry, patch: {
      captureKey: createHash("sha256").update("mm-session/v1:" + row.sessionId).digest("hex"),
      captureStamp: 1, ...(index && { appendCapture: true }),
    } });
    else await command("task.linkSession", { ...entry, sessionId: row.sessionId });
  }
  const before = await state();
  const reads = [], writes = [];
  const observe = request => {
    if (request.url().startsWith(api + "session/")) reads.push(request.url());
    if (request.url() === api + "command") writes.push(request.postDataJSON());
  };
  const fits = async scope => assert.ok(await scope.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  page.on("request", observe);
  try {
    await page.setViewportSize({ width: 1260, height: 820 });
    await page.goto(url + (mini ? "" : "/?lang=" + language));
    await page.locator("[data-sk-view=today]").click();
    await page.setViewportSize({ width: 320, height: 700 });
    const inbox = page.locator(".sk-session-inbox"), editor = page.locator(".sk-handoff-dialog");
    const actor = field(editor, "交给谁"), action = field(editor, "在等什么"), date = field(editor, "何时跟进");
    const save = button(editor, "保存跟进");
    await button(page.locator(".sk-today-view"), "会话收件箱").press("Enter");
    await button(inbox, "发现最近会话").press("Enter");
    const pick = row => inbox.locator(".sk-inbox-item").filter({ hasText: row.title }).locator("button").first();
    await pick(rows[0]).waitFor();
    assert.equal(await inbox.locator(".sk-commitments").count(), 0);
    assert.deepEqual(mini ? await page.evaluate(() => window.progressCalls.reads) : reads, []);
    await pick(rows[0]).press("Enter");
    await button(inbox, "核对跟进").press("Enter");
    await actor.waitFor();
    assert.equal(await actor.inputValue(), who);
    assert.equal(await action.inputValue(), what);
    assert.equal(await date.inputValue(), mini ? "" : today);
    assert.ok((await editor.innerText()).includes(quote));
    assert.ok((await editor.innerText()).includes(tomorrow));
    assert.ok(await actor.evaluate(node => node === document.activeElement));
    await actor.press("Escape");
    await editor.waitFor({ state: "hidden" });
    assert.ok(await button(inbox, "核对跟进").evaluate(node => node === document.activeElement));
    await button(inbox, "返回列表").press("Enter");
    await pick(rows[1]).press("Enter");
    await button(inbox, "返回列表").press("Enter");
    await inbox.locator(".sk-reconcile-open").press("Enter");
    const panel = inbox.locator(".sk-progress-merge");
    await panel.getByRole("checkbox", { name: /Measured the entrance/ }).press("Space");
    await button(panel, "核对跟进").press("Enter");
    await actor.fill("Print desk");
    await action.fill("Proof for the east entrance");
    if (mini) await date.fill(today);
    await fits(panel);
    await fits(editor.locator(".sk-modal-body"));
    await fits(editor.locator(".sk-modal-foot"));
    assert.deepEqual(writes, []);
    await save.press("Enter");
    await editor.waitFor({ state: "hidden" });
    assert.equal(await panel.locator("input:checked").count(), 1);
    // A host refresh may supersede the read immediately following the
    // write. Wait for the board to render the receipt independently of
    // the editor closing, then require both its UI and persisted state.
    await panel.locator(".sk-commitments").waitFor({ state: "detached" });
    assert.equal(await button(panel, "核对跟进").count(), 0);
    const saved = await state();
    assert.deepEqual(saved.tasks, before.tasks);
    assert.equal(saved.handoffWaits.length, 1);
    const wait = saved.handoffWaits[0];
    assert.equal(wait.id, linked.id);
    assert.equal(wait.followUpDate, today);
    assert.equal(wait.who, "Print desk");
    assert.equal(wait.what, "Proof for the east entrance");
    assert.deepEqual(writes.map(row => row.op), ["handoff.wait"]);
    assert.ok(!JSON.stringify(writes).includes(quote));
    await button(panel, "取消对账").click();
    await button(inbox, "关闭").click();
    await page.locator('.sk-today-row[data-handoff-due][data-task-id="' + linked.id + '"]').waitFor();

    await page.setViewportSize({ width: 1260, height: 820 });
    await page.locator("[data-sk-view=board]").click();
    const progress = page.locator(".sk-progress-dialog"), note = progress.getByRole("textbox", { name: t("进展内容"), exact: true });
    const summary = field(progress, "追加进展");
    await page.locator('.sk-card[data-task-id="' + poster.id + '"] .sk-card-open').click();
    await page.setViewportSize({ width: 320, height: 700 });
    await page.locator(".sk-drawer .sk-add-progress").click();
    await note.fill("Keep my handwritten update");
    await button(progress, "粘贴 AI 回复").press("Enter");
    await field(progress, "最终回复").fill("标题：发布展览海报\n进展：已核对海报像素，符合印刷要求。\n我会在 " +
      tomorrow + " 前发送印刷样稿。");
    await button(progress, "本地提取").press("Enter");
    await summary.fill("My poster revision");
    await button(progress, "核对跟进").press("Enter");
    await actor.waitFor();
    assert.equal(await action.inputValue(), "发送印刷样稿");
    assert.equal(await date.inputValue(), tomorrow);
    assert.ok(await save.isEnabled(), await editor.innerText());
    assert.ok((await editor.innerText()).includes(project.name));
    await save.press("Enter");
    await editor.waitFor({ state: "hidden" });
    assert.equal(await summary.inputValue(), "My poster revision");
    await progress.locator(".sk-commitments").waitFor({ state: "detached" });
    assert.equal(await button(progress, "核对跟进").count(), 0);
    const afterPoster = await state();
    assert.deepEqual(afterPoster.tasks, before.tasks);
    assert.equal(afterPoster.handoffWaits.filter(row => row.id === poster.id && row.what === "发送印刷样稿" &&
      row.followUpDate === tomorrow).length, 1);
    await page.keyboard.press("Escape");
    await button(progress, "放弃编辑").press("Enter");
    assert.equal(await note.inputValue(), "Keep my handwritten update");
    await note.fill("");
    await page.keyboard.press("Escape");
    await progress.waitFor({ state: "hidden" });
    await page.keyboard.press("Escape");
    await page.locator(".sk-drawer").waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 1260, height: 820 });
    await page.locator('.sk-card[data-task-id="' + other.id + '"] .sk-card-open').click();
    await page.setViewportSize({ width: 320, height: 700 });
    await page.locator(".sk-drawer .sk-add-progress").click();
    await note.fill(quote);
    await button(progress, "本次忽略").press("Enter");
    assert.ok(await progress.getByText(t("本次已忽略"), { exact: true }).evaluate(node => node === document.activeElement));
    assert.equal(await note.inputValue(), quote);
    assert.equal(await button(progress, "核对跟进").count(), 0);
    await note.fill("Private unsaved draft");
    await button(progress, "粘贴 AI 回复").press("Enter");
    const pasted = zh ? (mini ? "我会在12月31日前发送印刷样稿。" : "我会在 " + tomorrow + " 前发送印刷样稿。") : quote;
    await field(progress, "最终回复").fill("User: Proof? \nAssistant: " + pasted +
      "\nUser: Continue\nAssistant: " + (zh ? "已发报价。" : "Ava sent the quote."));
    await button(progress, "本地提取").press("Enter");
    await summary.fill("My revision");
    await button(progress, "核对跟进").press("Enter");
    assert.ok((await editor.innerText()).includes(pasted));
    if (zh) assert.equal(await action.inputValue(), "发送印刷样稿");
    assert.equal(await date.inputValue(), zh && !mini ? tomorrow : "");
    await actor.fill("Edited locally");
    assert.ok(await save.isEnabled(), await editor.innerText());
    // Another window records a wait after the user opens the suggestion.
    await command("handoff.wait", { boardId: before.storage.boardId, id: other.id,
      expectedCreatedAt: other.createdAt, expectedUpdatedAt: other.updatedAt, expectedRevision: null,
      wait: { who: "Other window", what: "Send the list", followUpDate: today } });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await editor.getByRole("alert").waitFor();
    assert.ok(await save.isDisabled());
    assert.equal(await actor.inputValue(), "Edited locally");
    await actor.press("Escape");
    await button(editor, "确认放弃草稿").press("Enter");
    assert.equal(await summary.inputValue(), "My revision");
    assert.equal(await button(progress, "核对跟进").count(), 0);
    await page.keyboard.press("Escape");
    await button(progress, "放弃编辑").press("Enter");
    assert.equal(await note.inputValue(), "Private unsaved draft");
    assert.deepEqual((await state()).tasks, before.tasks);
    assert.deepEqual(writes.map(row => row.op), ["handoff.wait", "transcript.preview", "handoff.wait", "transcript.preview"]);
    assert.doesNotMatch(JSON.stringify(writes), /handwritten|My poster revision|Private unsaved|My revision|Edited locally|venue-chat/);
    if (mini) assert.deepEqual(await page.evaluate(() => window.progressCalls),
      { reads: [rows[0].sessionId, rows[1].sessionId], runs: 0 });
    else assert.equal(reads.length, 2);
  } finally { page.off("request", observe); }
}
