import assert from "node:assert/strict";

// All data is disposable; use the installed client, real keyboard and real fixture commands.
export async function verifyNewTaskDraftExit(page, fixture) {
  const initialCount = fixture.readState().tasks.length;
  let writes = 0;
  const observe = request => {
    if (request.method() === "POST" && request.url().endsWith("/super-kanban/api/command") &&
        request.postDataJSON()?.op === "task.create") writes++;
  };
  const button = (inside, name) => inside.getByRole("button", { name, exact: true });
  const focused = locator => locator.evaluate(el => el === document.activeElement);
  const backdrop = () => page.locator(".sk-modal-mask:has(> .sk-modal)").click({ position: { x: 2, y: 2 } });
  page.on("request", observe);
  try {
    await page.setViewportSize({ width: 390, height: 740 });
    await page.goto(fixture.url);
    const trigger = button(page, "新建任务").first();
    const form = page.getByRole("dialog", { name: "新建任务", exact: true });
    const title = form.getByLabel("标题", { exact: true });
    const criteria = form.getByLabel("验收条件（可选）", { exact: true });
    const notes = form.locator('[data-planning-field="notes"]');
    const keep = button(form, "继续编辑"), discard = button(form, "确认放弃草稿");
    await trigger.click();
    await form.getByText("目标与验收条件", { exact: true }).click();
    const criteriaText = "尚无标题，也不能丢验收条件。";
    await criteria.fill(criteriaText);
    await page.keyboard.press("Escape");
    await keep.waitFor(); assert.ok(await focused(keep));
    assert.ok(await keep.evaluate(el => {
      const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
    }));
    await page.keyboard.press("Shift+Tab"); assert.ok(await focused(discard));
    await page.keyboard.press("Tab"); assert.ok(await focused(keep));
    await page.keyboard.press("Control+Enter"); // A confirmation cannot create the draft.
    assert.equal(writes, 0); assert.ok(await focused(keep));
    await page.keyboard.press("Escape");
    assert.ok(await focused(criteria));
    assert.equal(await criteria.inputValue(), criteriaText);
    await title.fill("仅用于合成验收的任务");
    await form.getByText("项目、到期日与备注", { exact: true }).click();
    await notes.fill("本地未提交备注\n下一行  ");
    await backdrop(); await keep.waitFor();
    await backdrop(); assert.ok(await focused(keep));
    await keep.click(); assert.ok(await focused(notes));
    assert.equal(await notes.inputValue(), "本地未提交备注\n下一行  ");
    assert.equal(await title.inputValue(), "仅用于合成验收的任务");
    await button(form, "取消").click();
    await discard.click();
    await form.waitFor({ state: "hidden" });
    assert.ok(await focused(trigger));
    assert.equal(writes, 0); assert.equal(fixture.readState().tasks.length, initialCount);

    await page.goto(fixture.url + "/?lang=en");
    const add = button(page, "New task").first();
    const dialog = page.getByRole("dialog", { name: "New task", exact: true });
    const enTitle = dialog.getByLabel("Title", { exact: true });
    await add.click();
    await enTitle.fill("transient"); await enTitle.fill("");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" }); assert.ok(await focused(add)); // Reverted = clean.
    await add.click(); await enTitle.fill("Exercise a preserved draft");
    await button(dialog, "Cancel").click();
    await button(dialog, "Keep editing").waitFor(); assert.equal(writes, 0);
    await button(dialog, "Keep editing").click(); assert.ok(await focused(enTitle));
    await button(dialog, "Create task").click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(writes, 1);
    assert.equal(fixture.readState().tasks.filter(t => t.title === "Exercise a preserved draft").length, 1);
    assert.equal(fixture.readState().tasks.length, initialCount + 1);
  } finally { page.off("request", observe); }
}
