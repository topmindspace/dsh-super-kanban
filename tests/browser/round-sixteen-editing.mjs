import assert from "node:assert/strict";

const button = (where, name) => where.getByRole("button", { name, exact: true });
const currentTask = fixture => fixture.readState().tasks.find(task => task.id === "t_delivery");
const command = async (page, fixture, op, payload = {}) => {
  const response = await page.request.post(fixture.url + "/super-kanban/api/command", {
    headers: { Origin: fixture.url }, data: { op, payload: { id: "t_delivery", ...payload } },
  });
  assert.ok(response.ok(), await response.text());
};

export async function verifySubtaskWriteOwnership(page, fixture) {
  // Hold only delivery of selected fixture requests/responses. Board and SSE traffic stay real.
  let held;
  const hold = (op, afterWrite) => {
    const arrived = Promise.withResolvers(), gate = Promise.withResolvers(), finished = Promise.withResolvers();
    return held = { op, afterWrite, arrived, gate, finished };
  };
  const intercept = async route => {
    const active = held;
    if (!active || route.request().postDataJSON()?.op !== active.op) return route.continue();
    held = null;
    if (active.afterWrite) {
      const result = await route.fetch(); active.arrived.resolve(result.status());
      await active.gate.promise; await route.fulfill({ response: result }); active.finished.resolve(result.status());
    } else {
      active.arrived.resolve(); await active.gate.promise;
      const result = await route.fetch(); await route.fulfill({ response: result }); active.finished.resolve(result.status());
    }
  };
  await page.route("**/super-kanban/api/command", intercept);
  let gate;
  try {
    await page.goto(fixture.url);
    await page.locator('.sk-card[data-task-id="t_delivery"] .sk-card-open').click();
    const drawer = page.locator(".sk-drawer"), field = drawer.getByRole("textbox", { name: "新增子任务", exact: true });
    const add = button(drawer, "添加"), importTodos = button(drawer, "从会话导入待办");
    await drawer.locator(".sk-checklist-start").click();
    gate = hold("task.addSubtask", true);
    await field.fill("第一条，已交给服务器"); await field.press("Enter");
    assert.equal(await gate.arrived.promise, 200);
    await field.fill("第二条，正在编辑"); await field.press("Enter");
    assert.ok(await add.isDisabled()); assert.ok(await importTodos.isDisabled());
    gate.gate.resolve(); assert.equal(await gate.finished.promise, 200);
    await page.waitForFunction(() => !document.querySelector(".sk-subtask-add button")?.disabled);
    assert.equal(await field.inputValue(), "第二条，正在编辑");
    assert.deepEqual(currentTask(fixture).subtasks.map(s => s.text), ["第一条，已交给服务器"]);
    await add.click();
    await page.waitForFunction(() => document.querySelector(".sk-subtask-add input")?.value === "");
    const toggle = button(drawer, "标记完成：第一条，已交给服务器");
    gate = hold("task.toggleSubtask", false);
    await toggle.click(); await gate.arrived.promise;
    await command(page, fixture, "task.addSubtask", { text: "另一窗口添加" });
    const newRow = drawer.getByText("另一窗口添加", { exact: true });
    await newRow.waitFor(); // Firefox/WebKit/Chromium have consumed the new revision before the 409.
    gate.gate.resolve(); assert.equal(await gate.finished.promise, 409);
    await page.waitForFunction(() => !document.querySelector(".sk-subtask-toggle")?.disabled);
    assert.ok(await newRow.isVisible(), "an older rejected action must not remove a newer, already visible row");
    assert.ok(!currentTask(fixture).subtasks[0].done);
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");
    assert.ok(await importTodos.isEnabled());

    for (const { id } of currentTask(fixture).subtasks) await command(page, fixture, "task.toggleSubtask", { subtaskId: id, done: true });
    await command(page, fixture, "task.move", { status: "done" });
    await command(page, fixture, "task.archive", { archived: true });
    await drawer.getByText(/^任务已归档且已完成/).waitFor();
    assert.ok(await field.evaluate(el => el.readOnly));
    assert.ok(await button(drawer, "标记未完成：第一条，已交给服务器").isDisabled());
    assert.ok(await button(drawer, "删除子任务：第一条，已交给服务器").isEnabled(), "not every delete changes the completion state");
    assert.ok(await importTodos.isEnabled(), "the service can validate the resulting imported list");
    await command(page, fixture, "task.archive", { archived: false });
    await drawer.getByText(/^任务已归档且已完成/).waitFor({ state: "hidden" });
    assert.ok(await field.isEditable());
  } finally { gate?.gate.resolve(); await page.unroute("**/super-kanban/api/command", intercept); }
}

export async function verifyProjectDraftExit(page, fixture) {
  const writes = [];
  const log = request => { if (request.method() === "POST" && request.url().endsWith("/super-kanban/api/command")) {
    const op = request.postDataJSON()?.op;
    if (op === "project.create" || op === "project.update") writes.push(op);
  } };
  page.on("request", log);
  try {
    await page.goto(fixture.url);
    const create = button(page, "新建项目"), direct = button(page, "项目"), more = page.getByRole("combobox", { name: "更多视图", exact: true });
    await create.or(direct).or(more).first().waitFor();
    if (!await create.isVisible()) { if (await direct.isVisible()) await direct.click(); else await more.selectOption("projects"); }
    await create.click();
    const dialog = page.getByRole("dialog", { name: "新建项目", exact: true });
    const notes = dialog.getByLabel("项目备注", { exact: true });
    await dialog.getByLabel("项目名称", { exact: true }).fill("新的合成项目");
    await notes.fill("仅在草稿里的项目规划"); await notes.press("Escape");
    const keep = button(dialog, "继续编辑");
    await keep.waitFor(); assert.ok(await keep.evaluate(node => node === document.activeElement));
    await keep.press("Escape"); assert.equal(await notes.inputValue(), "仅在草稿里的项目规划");
    assert.ok(await notes.evaluate(node => node === document.activeElement));
    await page.locator(".sk-modal-mask:has(> form)").click({ position: { x: 2, y: 2 } });
    await keep.waitFor(); await button(dialog, "确认放弃草稿").click();
    await dialog.waitFor({ state: "hidden" }); assert.deepEqual(writes, []);
    await create.click();
    assert.equal(await notes.inputValue(), "");
    await page.keyboard.press("Escape"); await dialog.waitFor({ state: "hidden" }); // clean form closes directly

    await button(page, "更多项目操作：测试项目").click();
    await page.getByRole("menuitem", { name: "编辑", exact: true }).click();
    const edit = page.getByRole("dialog", { name: "编辑项目", exact: true });
    const prior = fixture.readState().projects.find(item => item.name === "测试项目")?.notes || "";
    const field = edit.getByLabel("项目备注", { exact: true });
    await field.fill("新的合成项目备注"); await button(edit, "取消").click();
    assert.equal(fixture.readState().projects.find(item => item.name === "测试项目")?.notes || "", prior);
    await button(edit, "继续编辑").click();
    assert.equal(await field.inputValue(), "新的合成项目备注");
    await button(edit, "保存项目").click(); await edit.waitFor({ state: "hidden" });
    assert.equal(fixture.readState().projects.find(item => item.name === "测试项目").notes, "新的合成项目备注");
    assert.deepEqual(writes, ["project.update"]);
  } finally { page.off("request", log); }
}
