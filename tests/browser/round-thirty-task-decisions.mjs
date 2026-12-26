import assert from "node:assert/strict";

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { resolve, promise }; };

// Real checkboxes, a real service and a resulting receipt. Bulk acceptance has the
// same eligibility as accepting in the drawer; merely setting Done remains distinct.
export async function verifyBulkAcceptanceEligibility(page, fixture) {
  const { tasks } = fixture.readState();
  const delivery = tasks.find(task => task.id === "t_delivery");
  const todo = tasks.find(task => task.id !== delivery.id);
  const endpoint = fixture.url + "/super-kanban/api/command";
  const external = async (op, payload) => {
    const res = await page.request.post(endpoint, { headers: { Origin: fixture.url }, data: { op, payload } });
    assert.ok(res.ok(), await res.text());
    return (await res.json()).data;
  };
  const previous = await external("task.create", { title: "已验收，不要再次确认", acceptanceCriteria: "核对完成" });
  await external("task.accept", { id: previous.id, expectedUpdatedAt: previous.updatedAt });
  const previousSnapshot = fixture.readState().tasks.find(task => task.id === previous.id);
  const writes = [];
  page.on("request", request => {
    if (request.url() === endpoint && request.method() === "POST") writes.push(request.postDataJSON());
  });
  await page.goto(fixture.url);
  await page.locator("[data-sk-board-views] select").selectOption("list");
  const check = title => page.getByRole("checkbox", { name: "选择 " + title, exact: true });
  const bar = page.getByRole("region", { name: "批量操作" });
  const accept = bar.getByRole("button", { name: "批量验收", exact: true });
  await check(previous.title).check();
  assert.equal(await accept.count(), 0, "an entirely accepted selection has no action");
  await check(delivery.title).check(); await accept.waitFor();
  await check(todo.title).check();
  assert.equal(await accept.count(), 0, "selecting a plain unevidenced todo must not issue a human acceptance receipt");
  assert.ok(await bar.getByRole("group", { name: "批量状态" }).getByRole("button", { name: "已完成", exact: true }).isEnabled());
  assert.deepEqual(writes, []);
  await check(todo.title).uncheck();
  const result = page.waitForResponse(r => r.url() === endpoint && r.request().postDataJSON()?.op === "task.batch");
  await accept.click();
  assert.equal((await result).status(), 200);
  assert.deepEqual(writes.map(w => [w.op, w.payload.ids, w.payload.accept]), [["task.batch", [delivery.id], true]]);
  assert.deepEqual(Object.keys(writes[0].payload.revisions), [delivery.id]);
  assert.deepEqual(fixture.readState().tasks.find(task => task.id === previous.id), previousSnapshot);
  assert.equal(fixture.readState().tasks.find(task => task.id === delivery.id).completionBasis, "user");
  assert.equal(fixture.readState().tasks.find(task => task.id === todo.id).status, "backlog");
}

// A delayed success is an acknowledgement for the initiating drawer, not permission
// to close whatever the user is reading now. All host writes stay in this isolated fixture.
export async function verifyDrawerReceiptOwnership(page, fixture) {
  const subjects = fixture.readState().tasks.filter(task => task.id !== "t_delivery").slice(0, 2);
  assert.equal(subjects.length, 2);
  const target = fixture.readState().tasks.find(task => task.id === "t_delivery");
  await page.goto(fixture.url);
  const card = id => page.locator('article[data-task-id="' + id + '"] .sk-card-open');
  const drawer = page.locator(".sk-drawer");
  const btn = name => drawer.getByRole("button", { name, exact: true });
  const menuitem = name => page.getByRole("menuitem", { name, exact: true });
  for (const [index, op] of ["task.archive", "task.delete"].entries()) {
    const { id } = subjects[index];
    const endpoint = fixture.url + "/super-kanban/api/command";
    const gate = deferred(), arrived = deferred();
    const relevant = req => req.method() === "POST" && req.url() === endpoint && req.postDataJSON().op === op && req.postDataJSON().payload.id === id;
    const hold = async route => {
      if (relevant(route.request())) { arrived.resolve(); await gate.promise; }
      await route.continue();
    };
    await page.route(endpoint, hold);
    try {
      await card(id).click();
      await btn("更多任务操作").click();
      if (op === "task.archive") await menuitem("归档任务").click();
      else { await menuitem("删除任务").click(); await menuitem("确认删除任务").click(); }
      await arrived.promise;
      if (op === "task.delete") await page.getByRole("menu").press("Escape");
      await btn("关闭任务详情").click();
      await card(target.id).click();
      const reading = drawer.getByRole("heading", { name: target.title, exact: true });
      await reading.waitFor();
      const done = page.waitForResponse(res => relevant(res.request()));
      gate.resolve(); assert.equal((await done).status(), 200);
      const notice = op === "task.archive" ? "仅归档任务卡，DSH 会话未改动。" : "任务已移到回收站";
      await page.getByText(notice, { exact: true }).waitFor();
      assert.ok(await reading.isVisible(), op + " receipt closed a different task");
      await btn("关闭任务详情").click();
      const actual = fixture.readState().tasks.find(task => task.id === id);
      if (op === "task.archive") {
        assert.ok(actual?.archived);
        const undo = page.waitForResponse(res => res.url() === endpoint && res.request().postDataJSON()?.op === "task.batch");
        await page.getByRole("button", { name: "撤销归档", exact: true }).click();
        const receipt = await undo;
        assert.equal(receipt.status(), 200);
        assert.equal(receipt.request().postDataJSON().payload.revisions[id], actual.updatedAt);
        await card(id).waitFor();
        assert.equal(fixture.readState().tasks.find(task => task.id === id).archived, false);
      } else assert.equal(actual, undefined);
    } finally { gate.resolve(); await page.unroute(endpoint, hold); }
  }
}
