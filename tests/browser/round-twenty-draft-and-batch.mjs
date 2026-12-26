import assert from "node:assert/strict";
import { buttonTab } from "./fixture.mjs";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const focused = locator => locator.evaluate(node => node === node.ownerDocument.activeElement);

// Real board shell and commands; the server and Chromium profile are fixture-only.
export async function verifyInlineSubtaskDraft(page, fixture) {
  const endpoint = fixture.url + "/super-kanban/api/command";
  await page.goto(fixture.url);
  const card = page.locator('.sk-card[data-task-id="t_extra_0"] .sk-card-open');
  await card.click();
  const drawer = page.locator(".sk-drawer"), input = drawer.getByRole("textbox", { name: "新增子任务", exact: true });
  const close = button(drawer, "关闭任务详情");
  await drawer.locator(".sk-checklist-start").click();
  const review = "先核对：本地修改和未发布的演示  ";
  await input.fill(review);
  await input.press("Escape");
  assert.ok(await drawer.isVisible(), "Escape silently discarded the inline subtask");
  assert.equal(await input.inputValue(), review);
  await page.locator(".sk-mask").click({ position: { x: 2, y: 2 } });
  await close.click();
  const pager = drawer.locator(".sk-drawer-pager button:enabled").first();
  await pager.click(); await close.focus(); await page.keyboard.press("Alt+ArrowDown");
  await drawer.getByRole("heading", { name: "示例待办 0", exact: true }).waitFor();
  assert.equal(await input.inputValue(), review);
  const add = button(drawer.locator(".sk-subtask-add"), "添加");
  const clear = button(drawer, "清空子任务输入");
  await clear.click(); assert.equal(await input.inputValue(), ""); assert.ok(await focused(input));
  await input.press("Escape"); await drawer.waitFor({ state: "hidden" });
  await card.click(); await drawer.locator(".sk-checklist-start").click(); assert.equal(await input.inputValue(), "");
  await input.fill(review);
  const [saved] = await Promise.all([page.waitForResponse(r => r.url() === endpoint && r.request().postDataJSON()?.op === "task.addSubtask"), add.click()]);
  assert.equal(saved.status(), 200);
  await drawer.getByText(review.trim(), { exact: true }).waitFor();
  assert.equal(await input.inputValue(), "");
  await close.click(); await drawer.waitFor({ state: "hidden" });

  // A form edit and unsubmitted inline line can coexist. A remote removal must preserve both verbatim.
  await card.click(); await button(drawer, "编辑").click();
  await drawer.getByRole("textbox", { name: "标题", exact: true }).fill("主任务未保存的标题");
  const lost = "另一条尚未添加的子任务  ";
  await input.fill(lost);
  const current = fixture.readState().tasks.find(t => t.id === "t_extra_0");
  const del = await page.request.post(endpoint, { headers: { Origin: fixture.url }, data: {
    op: "task.delete", payload: { id: current.id, expectedUpdatedAt: current.updatedAt },
  } });
  assert.ok(del.ok(), await del.text());
  const recovery = drawer.getByRole("textbox", { name: "未保存的任务草稿", exact: true });
  await recovery.waitFor();
  assert.ok((await recovery.inputValue()).includes("主任务未保存的标题"));
  assert.ok((await recovery.inputValue()).endsWith("未添加的子任务\n" + lost));
  await page.keyboard.press("Escape"); assert.ok(await recovery.isVisible());
  await button(drawer, "放弃草稿并关闭").click();
  await button(drawer, "确认放弃草稿").click(); await drawer.waitFor({ state: "hidden" });

  // Inline-only text must also own the missing card; it is independent of the main editor.
  const second = fixture.readState().tasks.find(t => t.id === "t_extra_1");
  await page.locator('.sk-card[data-task-id="t_extra_1"] .sk-card-open').click();
  await drawer.locator(".sk-checklist-start").click();
  await input.fill("只填子任务，主编辑器从未打开");
  const removed = await page.request.post(endpoint, { headers: { Origin: fixture.url }, data: {
    op: "task.delete", payload: { id: second.id, expectedUpdatedAt: second.updatedAt },
  } });
  assert.ok(removed.ok(), await removed.text());
  await recovery.waitFor(); assert.ok((await recovery.inputValue()).endsWith("只填子任务，主编辑器从未打开"));
}

export async function verifyDeliberateBatchDelete(page, fixture) {
  const [a, b] = fixture.readState().tasks;
  const deletions = [];
  const record = req => {
    if (req.method() !== "POST" || !req.url().endsWith("/super-kanban/api/command")) return;
    const { op, payload } = req.postDataJSON();
    if (op === "task.batch" && payload.delete) deletions.push(payload.ids);
  };
  page.on("request", record);
  try {
    await page.goto(fixture.url); await page.locator("[data-sk-board-views] select").selectOption("list");
    const checkbox = title => page.getByRole("checkbox", { name: "选择 " + title, exact: true });
    await checkbox(a.title).check(); await checkbox(b.title).check();
    const bar = page.getByRole("region", { name: "批量操作" });
    const arm = button(bar, "删除"), cancel = button(bar, "取消删除"), confirm = button(bar, "确认删除 2 项");
    await arm.dblclick();
    await cancel.waitFor();
    assert.deepEqual(deletions, [], "pointer double-click must not delete the reviewed cards");
    await cancel.press("Escape"); await arm.waitFor();
    assert.ok(await focused(arm)); assert.ok(await checkbox(a.title).isChecked());
    await arm.focus();
    await page.keyboard.down("Enter"); await page.keyboard.down("Enter"); await page.keyboard.down("Enter"); await page.keyboard.up("Enter");
    await confirm.waitFor(); assert.ok(await focused(cancel));
    assert.deepEqual(deletions, [], "held Enter must not submit a queued batch");
    await cancel.click(); await arm.waitFor(); assert.ok(await checkbox(b.title).isChecked());
    await arm.press("Enter"); await page.keyboard.press(buttonTab(page)); assert.ok(await focused(confirm));
    await page.keyboard.press("Escape"); assert.ok(await focused(arm));
    await arm.press("Enter"); await page.keyboard.press(buttonTab(page)); await page.keyboard.press("Enter");
    await bar.waitFor({ state: "hidden" }); assert.equal(deletions.length, 1);
    assert.deepEqual(new Set(deletions[0]), new Set([a.id, b.id]));
    assert.deepEqual(new Set(fixture.readState().recovery.map(it => it.task.id)), new Set([a.id, b.id]));
  } finally { page.off("request", record); }
}
