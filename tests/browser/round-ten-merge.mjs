import assert from "node:assert/strict";

export async function verifyMergeReviewVersions(page, fixture) {
  const endpoint = fixture.url + "/super-kanban/api/command";
  const db = id => fixture.readState().tasks.find(task => task.id === id);
  const external = async (op, payload) => {
    const response = await page.request.post(endpoint, { headers: { Origin: fixture.url }, data: { op, payload } });
    assert.ok(response.ok(), await response.text());
    return (await response.json()).data;
  };
  const create = title => external("task.create", { title, status: "in_progress" });
  const target = await create("待保留任务"), source = await create("合并来源卡"), unrelated = await create("刷新标记");
  const edit = (id, patch) => external("task.update", { id, expectedUpdatedAt: db(id).updatedAt, patch });
  let n = 0;
  async function settle() {
    // Wait for a later revision of an unrelated card to render. The changed
    // source/target itself can have identical title and board-column text.
    const title = "无关改动 " + (++n);
    await edit(unrelated.id, { title });
    await page.waitForFunction(({ id, title }) =>
      document.querySelector('article[data-task-id="' + id + '"] .sk-card-open')?.textContent === title, { id: unrelated.id, title });
  }
  await page.goto(fixture.url);
  await page.locator('article[data-task-id="' + target.id + '"] .sk-card-open').click();
  const drawer = page.locator(".sk-drawer");
  await drawer.getByText("会话与任务关系", { exact: true }).click();
  const merge = drawer.getByRole("region", { name: "合并到当前任务" });
  const picker = merge.getByRole("combobox", { name: "合并来源", exact: true });
  const confirm = merge.getByRole("button", { name: "确认合并到此任务", exact: true });
  const recheck = merge.getByRole("button", { name: "重新核对合并", exact: true });
  const isMerge = req => req.url() === endpoint && req.method() === "POST" &&
    req.postDataJSON()?.op === "task.merge" && req.postDataJSON().payload.id === target.id;
  const sent = [];
  const track = req => { if (isMerge(req)) sent.push(req.postDataJSON().payload); };
  page.on("request", track);
  try {
    await picker.selectOption("t_delivery");
    assert.ok(await confirm.isDisabled(), "cannot merge away a pending scope decision");
    assert.match(await merge.innerText(), /请先在原卡处理提案/);
    await picker.selectOption(source.id);
    await confirm.focus();
    await settle();
    assert.ok(await confirm.isVisible(), "unrelated edits must not expire a valid pair");
    await edit(source.id, { acceptanceCriteria: "新增的来源验收条件" });
    await settle();
    assert.equal(await confirm.count(), 0, "source revision changed without invalidating merge confirmation");
    assert.equal(await picker.inputValue(), source.id);
    assert.ok(await recheck.evaluate(el => el === document.activeElement), "stale review keeps the user's focus on the action");
    assert.deepEqual(sent, []);
    await merge.getByText("来源任务: " + source.title, { exact: true }).click();
    assert.ok(await merge.getByText("验收条件: 新增的来源验收条件", { exact: true }).isVisible());
    await recheck.click();
    assert.ok(await confirm.evaluate(el => el === document.activeElement));
    const finder = merge.getByRole("textbox", { name: "搜索合并来源" });
    await finder.focus();
    await edit(target.id, { notes: "另一窗口的目标备注" });
    await settle();
    assert.equal(await confirm.count(), 0, "target revision changed without invalidating merge confirmation");
    assert.ok(await finder.evaluate(el => el === document.activeElement), "background updates must not steal focus");
    await merge.getByText("保留的任务: " + target.title, { exact: true }).click();
    assert.ok(await merge.getByText("备注: 另一窗口的目标备注", { exact: true }).isVisible());
    await recheck.click();
    assert.deepEqual(sent, [], "selecting and reviewing a pair never writes");
    const pair = () => ({ id: target.id, sourceId: source.id, expectedUpdatedAt: db(target.id).updatedAt,
      expectedSourceUpdatedAt: db(source.id).updatedAt });
    const reviewed = pair();
    const race = async route => {
      if (isMerge(route.request())) await edit(source.id, { notes: "送达之前的来源改动" });
      await route.continue();
    };
    await page.route(endpoint, race);
    try {
      const [res] = await Promise.all([page.waitForResponse(r => isMerge(r.request())), confirm.click()]);
      assert.equal(res.status(), 409);
    } finally { await page.unroute(endpoint, race); }
    await recheck.waitFor();
    assert.ok(db(source.id)); assert.equal(db(target.id).notes, "另一窗口的目标备注");
    assert.ok(!fixture.readState().recovery.some(entry => entry.task.id === source.id));
    assert.deepEqual(sent, [reviewed]);
    await settle();
    assert.ok(await merge.getByText("备注: 送达之前的来源改动", { exact: true }).isVisible());
    const fresh = pair();
    assert.notEqual(fresh.expectedSourceUpdatedAt, reviewed.expectedSourceUpdatedAt);
    await recheck.click();
    const [success] = await Promise.all([page.waitForResponse(r => isMerge(r.request())), confirm.click()]);
    assert.ok(success.ok());
    assert.deepEqual(sent, [reviewed, fresh]);
    await page.waitForFunction(() => {
      const picker = document.querySelector(".sk-drawer [aria-label='合并到当前任务'] select");
      return picker && !picker.disabled && document.activeElement === picker;
    });
    assert.equal(db(source.id), undefined);
    assert.match(db(target.id).notes, /另一窗口的目标备注[\s\S]*送达之前的来源改动/);
    assert.match(db(target.id).acceptanceCriteria, /新增的来源验收条件/);
    assert.ok(fixture.readState().recovery.some(entry => entry.task.id === source.id));
    await external("task.restore", { id: source.id });
    assert.equal(db(source.id).notes, "送达之前的来源改动");
    assert.equal(db(target.id).notes, "另一窗口的目标备注");
    await edit(target.id, { nextSteps: ["A", "B", "C", "D", "E"] });
    await edit(source.id, { nextSteps: ["D", "E", "F"] });
    await settle();
    await picker.selectOption(source.id);
    assert.ok(await confirm.isDisabled());
    assert.equal(await merge.getByRole("checkbox").count(), 6);
    await merge.getByRole("checkbox", { name: "B", exact: true }).uncheck();
    const [selected] = await Promise.all([page.waitForResponse(r => isMerge(r.request())), confirm.click()]);
    assert.ok(selected.ok());
    assert.deepEqual(db(target.id).nextSteps, ["A", "C", "D", "E", "F"]);
    const project = await external("project.create", { name: "已结束的展览" });
    const historical = await external("task.create", { title: "展览记录", projectId: project.id });
    await settle();
    await picker.selectOption(historical.id);
    await confirm.waitFor();
    await external("project.update", { id: project.id, expectedUpdatedAt: project.updatedAt, patch: { archived: true } });
    await settle();
    await recheck.click();
    await merge.getByText("合并后，当前任务将归入已归档项目「已结束的展览」。", { exact: true }).waitFor();
    const [assigned] = await Promise.all([page.waitForResponse(r => isMerge(r.request())), confirm.click()]);
    assert.ok(assigned.ok());
    assert.equal(db(target.id).projectId, project.id);
  } finally { page.off("request", track); }
}
