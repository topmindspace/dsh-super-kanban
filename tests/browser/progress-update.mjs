import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

export async function verifyProgressUpdate(page, url, language) {
  const t = key => language === "en" ? en[key] : key;
  const command = async (op, payload) => {
    const result = await page.request.post(url + "/super-kanban/api/command", { headers: { Origin: url }, data: { op, payload } });
    assert.ok(result.ok(), await result.text());
    return (await result.json()).data;
  };
  const board = async () => (await (await page.request.get(url + "/super-kanban/api/state")).json()).tasks;
  const card = await command("task.create", { title: "Poster " + language, status: "in_progress", progress: 40, notes: "Original paragraph" });
  const dependent = await command("task.create", { title: "Schedule release", status: "in_progress" });
  await command("task.relate", { id: dependent.id, type: "depends_on", taskId: card.id });
  const before = await board();
  const writes = [];
  const watch = request => {
    if (request.method() === "POST" && request.url().includes("/super-kanban/api/")) writes.push(request.postDataJSON());
  };
  page.on("request", watch);
  try {
    await page.goto(url + "/?lang=" + language);
    await page.locator('.sk-card[data-task-id="' + card.id + '"] .sk-card-open').click();
    const drawer = page.locator(".sk-drawer"), dialog = page.locator(".sk-progress-dialog");
    const button = key => dialog.getByRole("button", { name: t(key), exact: true });
    const open = drawer.getByRole("button", { name: t("补充进展"), exact: true });
    const field = dialog.getByRole("textbox", { name: t("进展内容"), exact: true });
    await page.setViewportSize({ width: 320, height: 640 });
    await open.press("Enter");
    await field.waitFor();
    assert.ok(await field.evaluate(node => node === document.activeElement));
    await field.fill(card.notes);
    assert.ok(await button("预览进展").isDisabled());
    const note = "Layout reviewed.\nNext step: Check print";
    await field.fill(note);
    await button("预览进展").click();
    await dialog.getByText(card.title, { exact: true }).waitFor();
    await dialog.getByText("Check print", { exact: true }).waitFor();
    await dialog.getByText(dependent.title, { exact: true }).waitFor();
    await dialog.locator("summary").click();
    await dialog.getByText(card.notes, { exact: true }).waitFor();
    assert.ok(await dialog.locator(".sk-modal-body, .sk-modal-foot").evaluateAll(nodes =>
      nodes.every(node => node.scrollWidth <= node.clientWidth + 1)));
    await button("返回修改").click();
    assert.equal(await field.inputValue(), note);
    const edited = note + " quality";
    await field.fill(edited);
    await button("预览进展").click();
    assert.deepEqual(writes, []);
    await button("确认追加进展").press("Enter");
    await button("撤销本次追加").waitFor();
    const after = await board();
    assert.equal(after.length, before.length);
    const saved = after.find(item => item.id === card.id);
    assert.equal(saved.notes, card.notes + "\n\n" + edited);
    assert.deepEqual(writes, [{ op: "task.update", payload: { id: card.id, expectedCreatedAt: card.createdAt,
      expectedUpdatedAt: card.updatedAt, patch: { notes: saved.notes } } }]);
    await button("撤销本次追加").click();
    await dialog.getByText(t("已撤销本次追加"), { exact: true }).waitFor();
    const restored = (await board()).find(item => item.id === card.id);
    assert.equal(restored.notes, card.notes);
    assert.equal(restored.status, card.status);
    assert.equal(restored.progress, card.progress);
    assert.equal(writes.length, 2);
    assert.equal(writes[1].payload.expectedUpdatedAt, saved.updatedAt);
    await button("返回任务卡").click();
    assert.ok(await open.evaluate(node => node === document.activeElement));
    await open.click();
    await field.fill(edited);
    await button("预览进展").click();
    await command("task.update", { id: card.id, patch: { notes: "Other editor" } });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await dialog.getByRole("status").filter({ hasText: t("任务已更新，请返回修改并重新预览。") }).waitFor();
    assert.ok(await button("确认追加进展").isDisabled());
    await page.keyboard.press("Escape");
    assert.equal(await field.inputValue(), edited);
    await page.keyboard.press("Escape");
    await button("确认放弃草稿").click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(writes.length, 2);
  } finally { page.off("request", watch); }

  await command("task.addSubtask", { id: card.id, text: "Proof" });
  await command("task.update", { id: card.id, patch: { progress: 37 }, lockFields: ["progress"] });
  await command("task.unlock", { id: card.id, fields: ["progress"] });
  await page.setViewportSize({ width: 1320, height: 900 });
  const panel = page.locator('.sk-card[data-task-id="' + card.id + '"]');
  const checkProgress = async (value, label) => {
    await page.reload();
    const bar = panel.getByRole("progressbar");
    assert.equal(await bar.getAttribute("aria-valuenow"), String(value));
    assert.equal(await bar.getAttribute("aria-valuetext"), label);
    await panel.locator(".sk-card-open").click();
    assert.equal((await page.locator(".sk-drawer .sk-drawer-progress").innerText()).trim(), label);
  };
  await checkProgress(37, t("手动 {0}%").replace("{0}", "37"));
  const saved = (await board()).find(item => item.id === card.id);
  await command("task.toggleSubtask", { id: card.id, subtaskId: saved.subtasks[0].id });
  await checkProgress(100, t("子任务 {0}/{1}").replace("{0}", "1").replace("{1}", "1"));
}
