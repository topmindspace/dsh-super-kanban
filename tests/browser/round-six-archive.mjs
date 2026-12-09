import assert from "node:assert/strict";

export async function verifyArchivedTaskStatus(page, fixture) {
  async function command(op, payload) {
    const response = await page.request.post(fixture.url + "/super-kanban/api/command", {
      headers: { Origin: fixture.url }, data: { op, payload },
    });
    assert.ok(response.ok(), await response.text());
    return (await response.json()).data;
  }
  const created = await command("task.create", { title: "归档状态回归样本", notes: "可编辑的备注", status: "backlog" });
  await command("task.archive", { id: created.id, archived: true });
  const read = () => fixture.readState().tasks.find(task => task.id === created.id);
  const original = read();
  const moveRequests = [];
  page.on("request", req => {
    if (req.method() === "POST" && req.url().endsWith("/super-kanban/api/command") &&
        req.postDataJSON()?.op === "task.move") moveRequests.push(req.postDataJSON().payload);
  });
  await page.goto(fixture.url);
  await page.getByTitle("筛选任务", { exact: true }).click();
  await page.getByRole("group", { name: "筛选条件" }).getByRole("button", { name: "含归档", exact: true }).click();
  await page.keyboard.press("Escape");
  const card = page.locator('article.sk-card[data-task-id="' + created.id + '"]');
  const target = page.locator(".sk-col").filter({ has: page.getByRole("button", { name: "在「受阻」新建任务" }) }).locator(".sk-col-head");
  await card.waitFor();
  assert.equal(await card.getAttribute("draggable"), "false");
  await card.dragTo(target);
  assert.equal(moveRequests.length, 0);
  assert.equal(read().updatedAt, original.updatedAt);
  assert.equal(read().status, "backlog");

  await card.locator(".sk-card-open").click();
  const drawer = page.locator(".sk-drawer");
  const pills = drawer.getByRole("group", { name: "状态", exact: true });
  assert.ok(await pills.getByRole("button", { name: "受阻", exact: true }).isDisabled());
  await drawer.getByRole("button", { name: "编辑", exact: true }).click();
  assert.ok(await pills.getByRole("button", { name: "受阻", exact: true }).isDisabled());
  await drawer.getByText("请先恢复归档任务再更改状态", { exact: true }).waitFor();
  await drawer.getByLabel("标题", { exact: true }).fill("可以编辑归档标题");
  const saved = page.waitForResponse(res => res.url().endsWith("/super-kanban/api/command") &&
    res.request().postDataJSON()?.op === "task.update");
  await drawer.getByRole("button", { name: "保存", exact: true }).click();
  assert.ok((await saved).ok());
  assert.equal(read().title, "可以编辑归档标题");
  assert.equal(read().status, "backlog");
  await drawer.getByRole("button", { name: "关闭任务详情", exact: true }).click();
  await card.getByRole("button", { name: /^任务操作：/ }).click();
  const menu = page.getByRole("menu");
  assert.equal(await menu.getByRole("menuitem", { name: /移至/ }).count(), 0);
  const restored = page.waitForResponse(res => res.url().endsWith("/super-kanban/api/command") &&
    res.request().postDataJSON()?.op === "task.archive");
  await menu.getByRole("menuitem", { name: "恢复任务", exact: true }).click();
  assert.ok((await restored).ok());
  await page.waitForFunction(id => document.querySelector('article[data-task-id="' + id + '"]')?.draggable === true, created.id);
  const moved = page.waitForResponse(res => res.url().endsWith("/super-kanban/api/command") &&
    res.request().postDataJSON()?.op === "task.move");
  await card.dragTo(target);
  assert.ok((await moved).ok());
  assert.equal(moveRequests.length, 1);
  assert.equal(read().status, "blocked");
  assert.equal(read().archived, false);
}
