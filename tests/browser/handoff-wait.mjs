import assert from "node:assert/strict";
import en from "../../locales/en.mjs";
import { verifyIncompleteDate } from "./reviewed-inputs.mjs";

export async function handoffWait(page, url, language = "zh", mini = false) {
  const t = key => language === "en" ? en[key] : key;
  const button = (area, key) => area.getByRole("button", { name: t(key), exact: true });
  const field = (area, key) => area.getByLabel(t(key), { exact: true });
  const api = url + "/super-kanban/api/";
  const command = async (op, payload) => {
    const response = await page.request.post(api + "command", { headers: { Origin: url }, data: { op, payload } });
    assert.ok(response.ok(), await response.text());
    return (await response.json()).data;
  };
  const state = async () => (await page.request.get(api + "state")).json();
  const [today, tomorrow] = await page.evaluate(() => [0, 1].map(offset => {
    const day = new Date();
    day.setDate(day.getDate() + offset);
    return [day.getFullYear(), String(day.getMonth() + 1).padStart(2, "0"), String(day.getDate()).padStart(2, "0")].join("-");
  }));
  const project = await command("project.create", { name: "Autumn exhibition" });
  const initial = { title: "Venue map", projectId: project.id, status: "in_progress", notes: "Use the blue route", progress: 40 };
  const card = await command("task.create", initial);
  await command("task.create", initial);
  await command("task.update", { id: card.id, expectedCreatedAt: card.createdAt, expectedUpdatedAt: card.updatedAt,
    patch: { followUpDate: today } });
  const before = await state();
  const drawer = page.locator(".sk-drawer"), progress = page.locator(".sk-progress-dialog");
  const continuation = page.locator(".sk-continue-modal"), editor = page.locator(".sk-handoff-dialog");
  const who = field(editor, "交给谁"), what = field(editor, "在等什么"), date = field(editor, "何时跟进");
  const save = button(editor, "保存跟进"), handoff = field(continuation, "交接草稿");
  const hostDraft = field(continuation, "继续任务的提示词");
  const writes = [];
  const observe = request => {
    if (request.method() === "POST" && request.url().startsWith(api)) writes.push(request.postDataJSON());
  };
  const fits = async area => assert.ok(await area.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
  const portable = async () => {
    await button(drawer, "继续此任务").click();
    await hostDraft.fill("Host draft stays here");
    await button(continuation, "换工具续做").press("Enter");
    await handoff.fill("Take this map to the print desk");
  };
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async text => { window.fixtureCopiedText = text; } } }));
  await page.setViewportSize({ width: 1250, height: 850 });
  await page.goto(url + (mini ? "" : "/?lang=" + language));
  if (mini) await page.locator("[data-sk-view=board]").click();
  await page.locator('.sk-card[data-task-id="' + card.id + '"] .sk-card-open').click();
  await page.setViewportSize({ width: 320, height: 680 });
  page.on("request", observe);
  try {
    await drawer.locator(".sk-followup-trigger").press("Enter");
    const add = button(drawer, "记下交接");
    await add.press("Enter");
    assert.equal(await date.inputValue(), "", "opening from a reminder never borrows its date");
    assert.ok(await save.isDisabled());
    await who.press("Escape");
    await editor.waitFor({ state: "hidden" });
    assert.ok(await add.evaluate(node => node === document.activeElement));
    await add.press("Escape");
    await portable();
    await button(continuation, "复制交接稿").press("Enter");
    await page.waitForFunction(() => window.fixtureCopiedText === "Take this map to the print desk");
    assert.deepEqual((await state()).handoffWaits, []);
    await button(continuation, "记下交接").press("Enter");
    await who.waitFor();
    assert.ok(await who.evaluate(node => node === document.activeElement));
    await who.fill("Private print crew");
    await what.fill("Private color proof");
    await date.fill(today);
    await verifyIncompleteDate(page, date, () => save.click());
    await fits(editor.locator(".sk-modal-body"));
    await fits(editor.locator(".sk-modal-foot"));
    assert.deepEqual(writes.filter(row => row.op !== "task.continuePrompt"), []);
    await save.press("Enter");
    await editor.waitFor({ state: "hidden" });
    await continuation.locator(".sk-handoff-wait").waitFor();
    const after = await state();
    const [wait] = after.handoffWaits;
    assert.equal(wait.id, card.id);
    assert.equal(wait.followUpDate, today);
    assert.deepEqual(after.tasks, before.tasks);
    assert.equal(await handoff.inputValue(), "Take this map to the print desk");
    await button(continuation, "复制交接稿").click();
    assert.equal(await page.evaluate(() => window.fixtureCopiedText), await handoff.inputValue());
    await button(continuation, "返回原草稿").click();
    assert.equal(await hostDraft.inputValue(), "Host draft stays here");
    await page.keyboard.press("Escape");
    await button(continuation, "确认放弃草稿").click();
    await continuation.waitFor({ state: "hidden" });
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden" });
    await page.locator("[data-sk-view=today]").click();
    const row = page.locator('.sk-today-row[data-task-id="' + card.id + '"]');
    await row.locator("..").waitFor();
    assert.equal(await row.count(), 1);
    assert.ok(await row.evaluate(node => node.hasAttribute("data-handoff-due")));
    assert.doesNotMatch(await row.innerText(), /Private/);
    await row.press("Enter");
    await page.waitForFunction(() => document.activeElement?.matches(".sk-handoff-wait>strong"));
    await fits(drawer.locator(".sk-handoff-wait"));
    await button(drawer, "核对回复").press("Enter");
    const note = progress.getByRole("textbox", { name: t("进展内容"), exact: true });
    await note.fill("Unsent personal draft");
    await button(progress, "修改或改期").click();
    await date.fill(tomorrow);
    await save.click();
    await editor.waitFor({ state: "hidden" });
    assert.equal(await note.inputValue(), "Unsent personal draft");
    await note.fill("The paper sample arrived");
    await button(progress, "预览进展").click();
    await button(progress, "确认追加进展").press("Enter");
    await button(progress, "撤销本次追加").waitFor();
    const updated = await state();
    const [rescheduled] = updated.handoffWaits;
    assert.equal(rescheduled.followUpDate, tomorrow);
    assert.equal(rescheduled.what, wait.what);
    assert.notEqual(rescheduled.revision, wait.revision);
    assert.equal(updated.tasks.find(task => task.id === card.id).notes, initial.notes + "\n\nThe paper sample arrived");
    await button(progress, "返回任务卡").click();
    await button(drawer, "修改或改期").press("Enter");
    await button(editor, "结束等待").click();
    assert.equal((await state()).handoffWaits.length, 1);
    await button(editor, "确认结束等待").press("Enter");
    await editor.waitFor({ state: "hidden" });
    const ended = await state();
    assert.deepEqual(ended.handoffWaits, []);
    assert.deepEqual(ended.tasks, updated.tasks);
    assert.equal(ended.tasks.find(task => task.id === card.id).followUpDate, today);
    assert.equal(await row.getAttribute("data-handoff-due"), null);

    // A newer card cannot lend its version to the already open handoff or wait draft.
    await portable();
    await button(continuation, "记下交接").click();
    await what.fill("Keep this unsaved value");
    await command("task.update", { id: card.id, expectedCreatedAt: card.createdAt,
      expectedUpdatedAt: ended.tasks.find(task => task.id === card.id).updatedAt, patch: { notes: "Other window" } });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await editor.getByRole("alert").waitFor();
    assert.ok(await save.isDisabled());
    assert.equal(await what.inputValue(), "Keep this unsaved value");
    await what.press("Escape");
    await button(editor, "确认放弃草稿").click();
    assert.ok(await button(continuation, "记下交接").isDisabled());
    assert.equal(await handoff.inputValue(), "Take this map to the print desk");
    await button(continuation, "取消").click();
    await button(continuation, "确认放弃草稿").click();

    // Keep private fields in the open editor if the target disappears, never
    // in the original card's copyable/downloadable recovery text.
    await drawer.locator(".sk-add-progress").click();
    await note.fill("Unsent personal draft");
    await button(progress, "记下交接").click();
    await who.fill("Private print crew");
    const live = (await state()).tasks.find(task => task.id === card.id);
    await command("task.delete", { id: card.id, expectedCreatedAt: live.createdAt, expectedUpdatedAt: live.updatedAt });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await editor.getByRole("alert").waitFor();
    assert.ok(await save.isDisabled());
    assert.equal(await who.inputValue(), "Private print crew");
    await who.press("Escape");
    await button(editor, "确认放弃草稿").click();
    const recovery = drawer.getByRole("textbox", { name: t("未保存的任务草稿"), exact: true });
    assert.match(await recovery.inputValue(), /Unsent personal draft/);
    assert.doesNotMatch(await recovery.inputValue(), /Private print crew/);
    assert.deepEqual(writes.filter(row => row.op !== "task.continuePrompt").map(row => row.op),
      ["handoff.wait", "handoff.wait", "task.update", "handoff.wait"]);
    assert.doesNotMatch(JSON.stringify(writes), /Unsent personal|Keep this unsaved|Take this map|Host draft stays/);
  } finally { page.off("request", observe); }
}
