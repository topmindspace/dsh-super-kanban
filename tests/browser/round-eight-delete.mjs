import assert from "node:assert/strict";

export async function verifySingleDeleteRevision(page, fixture) {
  const endpoint = fixture.url + "/super-kanban/api/command";
  const db = id => fixture.readState().tasks.find(task => task.id === id);
  const external = async (op, payload) => {
    const res = await page.request.post(endpoint, { headers: { Origin: fixture.url }, data: { op, payload } });
    assert.ok(res.ok(), await res.text());
    return (await res.json()).data;
  };
  const edit = (id, title) => external("task.update", { id, patch: { title }, expectedUpdatedAt: db(id).updatedAt });
  const card = id => page.locator('article[data-task-id="' + id + '"]');
  const shown = (id, title) => page.waitForFunction(({ id, title }) =>
    document.querySelector('article[data-task-id="' + id + '"] .sk-card-open')?.textContent === title, { id, title });
  const tasks = [];
  for (const surface of ["卡片", "抽屉"]) {
    const task = await external("task.create", { title: surface + "删除测试", status: "backlog" });
    tasks.push({ ...task, surface });
  }
  await page.goto(fixture.url);
  for (const { id, surface } of tasks) {
    if (surface === "卡片") await card(id).getByRole("button", { name: /^任务操作：/ }).click();
    else {
      await card(id).locator(".sk-card-open").click();
      await page.locator(".sk-drawer").getByRole("button", { name: "更多任务操作" }).click();
    }
    const menu = page.getByRole("menu");
    const review = menu.getByRole("menuitem", { name: "删除任务", exact: true });
    const confirm = menu.getByRole("menuitem", { name: "确认删除任务", exact: true });
    const isDelete = req => req.url() === endpoint && req.method() === "POST" &&
      req.postDataJSON()?.op === "task.delete" && req.postDataJSON().payload.id === id;
    const sent = [];
    const capture = req => { if (isDelete(req)) sent.push(req.postDataJSON().payload); };
    page.on("request", capture);
    try {
      await review.click();
      await confirm.waitFor();
      const unrelated = "其他卡片修改 " + surface;
      await edit("t_delivery", unrelated);
      await shown("t_delivery", unrelated);
      assert.equal(await confirm.count(), 1);
      const latest = "他窗已更新 " + surface;
      await edit(id, latest);
      await shown(id, latest);
      assert.equal(await confirm.count(), 0, "single-card deletion stayed armed after a new revision was rendered");
      assert.ok(await review.evaluate(node => node === document.activeElement), "reset should preserve menu keyboard focus");
      assert.deepEqual(sent, []);
      assert.ok(db(id));
      await review.click();
      const reviewedRevision = db(id).updatedAt;
      // Race the host after the valid second activation but before it receives
      // the command. The ORIGINAL reviewed revision must reach the real host.
      const race = async route => {
        if (isDelete(route.request())) await edit(id, "请求到达前的修改 " + surface);
        await route.continue();
      };
      await page.route(endpoint, race);
      try {
        const [res] = await Promise.all([page.waitForResponse(res => isDelete(res.request())), confirm.click()]);
        assert.equal(res.status(), 409);
      } finally { await page.unroute(endpoint, race); }
      await review.waitFor();
      assert.equal(await confirm.count(), 0);
      assert.deepEqual(sent, [{ id, expectedUpdatedAt: reviewedRevision }]);
      assert.ok(db(id));
      assert.ok(!fixture.readState().recovery.some(entry => entry.task.id === id));
      const fresh = db(id).updatedAt;
      assert.notEqual(fresh, reviewedRevision);
      await review.click();
      const [success] = await Promise.all([page.waitForResponse(res => isDelete(res.request())), confirm.click()]);
      assert.ok(success.ok());
      assert.deepEqual(sent[1], { id, expectedUpdatedAt: fresh });
      assert.equal(db(id), undefined);
      assert.ok(fixture.readState().recovery.some(entry => entry.task.id === id));
      await menu.waitFor({ state: "hidden" });
    } finally { page.off("request", capture); }
  }
}
