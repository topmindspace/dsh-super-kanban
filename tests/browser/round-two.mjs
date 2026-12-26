import assert from "node:assert/strict";

export const longChatReply = "甲".repeat(3999) + "🧪" + "完整回答末尾";

export async function verifyLongChatSave(page, fixture) {
  // Verify the full clipboard payload without touching the machine's pasteboard.
  await page.addInitScript(() => {
    let clipboard = "";
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async (text) => { clipboard = text; },
      readText: async () => clipboard,
    } });
  });
  await page.goto(fixture.url);
  await page.getByRole("button", { name: "快聊", exact: true }).click();
  const chat = page.getByRole("dialog", { name: "快聊", exact: true });
  await chat.locator(".sk-chat-composer textarea").fill("保存长回答回归验证");
  await chat.getByRole("button", { name: "发送", exact: true }).click();
  const save = chat.getByRole("button", { name: "存为任务", exact: true });
  await save.click();
  const stored = () => fixture.readState().tasks.filter((task) => task.title === "保存长回答回归验证");
  assert.equal(stored().length, 0, "long answer was silently saved");
  const preview = chat.getByRole("group", { name: "任务备注预览" });
  const excerpt = preview.getByRole("textbox", { name: "将保存的备注" });
  assert.equal(await excerpt.inputValue(), "甲".repeat(3999));
  await preview.getByRole("button", { name: "复制完整回答" }).click();
  await page.waitForFunction(async (expected) => (await navigator.clipboard.readText()) === expected, longChatReply);
  assert.equal(stored().length, 0, "copying must never create a task");
  await preview.getByRole("button", { name: "取消", exact: true }).click();
  await preview.waitFor({ state: "hidden" });
  assert.equal(stored().length, 0, "cancellation must leave the board unchanged");
  await save.click();
  const created = page.waitForResponse((response) =>
    response.url().endsWith("/super-kanban/api/command") && response.request().postDataJSON()?.op === "task.create");
  await preview.getByRole("button", { name: "仅保存这段摘录" }).click();
  assert.ok((await created).ok());
  await preview.waitFor({ state: "hidden" });
  assert.deepEqual(stored().map(({ notes }) => notes), ["甲".repeat(3999)]);
  await chat.getByRole("button", { name: "已保存", exact: true }).waitFor();
  assert.ok(await chat.getByRole("button", { name: "已保存", exact: true }).isDisabled());
}

export async function verifyBoundedTaskViews(page, fixture) {
  await page.goto(fixture.url);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.locator("[data-sk-board-views] select").selectOption("list");
  for (const [mode, group] of [["列表", "平铺"], ["日程", "按到期日"], ["层级", "按工作区"]]) {
    await button(group).click();
    const rows = page.locator(".sk-task-row-main");
    await rows.first().waitFor();
    assert.equal(await rows.count(), 50, mode + " must mount one page at a time");
    const pager = page.locator("nav.sk-collection-pager");
    const firstRow = await rows.first().innerText();
    if (mode === "列表") {
      const pick = page.locator(".sk-task-row input[type=checkbox]").first();
      const label = await pick.getAttribute("aria-label");
      await pick.check();
      await pager.getByRole("button", { name: mode + "下一页" }).click();
      assert.notEqual(await rows.first().innerText(), firstRow);
      await page.locator(".sk-task-row input[type=checkbox]").first().check();
      await page.getByRole("button", { name: "取消选择 2 项", exact: true }).waitFor();
      await pager.getByRole("button", { name: mode + "上一页" }).click();
      assert.ok(await page.getByRole("checkbox", { name: label, exact: true }).isChecked());
    } else {
      await pager.getByRole("button", { name: mode + "下一页" }).click();
      assert.notEqual(await rows.first().innerText(), firstRow);
      assert.equal(await rows.count(), 50);
    }
  }
  await button("平铺").click();
  await page.setViewportSize({ width: 320, height: 720 });
  const rows = page.locator(".sk-task-row");
  for (let n = 0; n < 4; n++) await button("列表下一页").click();
  const pick = i => rows.nth(i).getByRole("checkbox");
  await pick(1).check();
  assert.equal(await button("选择前 200 项").count(), 0);
  await button("选择本页").click();
  assert.equal(await rows.locator("input:checked").count(), 50);
  await button("取消本页选择").click();
  await pick(48).check(); await pick(49).check();
  const ids = await rows.filter({ has: page.locator("input:checked") }).evaluateAll(items => items.map(item => item.dataset.taskId));
  await button("批量操作（2）").click();
  const bar = page.getByRole("region", { name: "批量操作" });
  assert.ok(await bar.evaluate(el => el === document.activeElement && el.scrollWidth <= el.clientWidth + 1));
  const batch = async name => {
    const [response] = await Promise.all([page.waitForResponse(r => r.url().endsWith("/api/command") &&
      r.request().postDataJSON()?.op === "task.batch"), button(name).click()]);
    assert.deepEqual(response.request().postDataJSON().payload.ids, ids);
    return response;
  };
  const archive = await batch("归档");
  const receipt = (await archive.json()).data.archivedTasks;
  const undo = await batch("撤销归档");
  assert.equal(undo.status(), 200);
  assert.deepEqual(undo.request().postDataJSON().payload.revisions,
    Object.fromEntries(receipt.map(row => [row.id, row.updatedAt])));
  assert.ok(fixture.readState().tasks.every(task => !task.archived));
}
