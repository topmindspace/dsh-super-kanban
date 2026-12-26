import assert from "node:assert/strict";

// Two competing clients against the actual host: once with SSE already visible,
// once after the final click but before the original command reaches the server.
export async function verifyBulkDeleteConfirmation(page, fixture) {
  const endpoint = fixture.url + "/super-kanban/api/command";
  const [a, b, keep] = fixture.readState().tasks;
  await page.goto(fixture.url);
  await page.locator("[data-sk-board-views] select").selectOption("list");
  const checkbox = (title) => page.getByRole("checkbox", { name: "选择 " + title, exact: true });
  const bar = page.getByRole("region", { name: "批量操作" });
  const button = name => bar.getByRole("button", { name, exact: true });
  const review = () => button("删除").click();
  const confirm = button("确认删除 2 项");
  const isDelete = req => req.url() === endpoint && req.method() === "POST" &&
    req.postDataJSON()?.op === "task.batch" && req.postDataJSON().payload.delete;
  const edit = async (task, title) => {
    const r = await page.request.post(endpoint, { headers: { Origin: fixture.url },
      data: { op: "task.update", payload: { id: task.id, expectedUpdatedAt: task.updatedAt, patch: { title } } } });
    assert.ok(r.ok(), await r.text());
  };
  const sent = [];
  page.on("request", req => { if (isDelete(req)) sent.push(req.postDataJSON().payload); });
  await checkbox(a.title).check(); await checkbox(b.title).check(); await review();
  await confirm.waitFor();
  const titleA = "在另一窗口改过的交付";
  await edit(a, titleA);
  await checkbox(titleA).waitFor();
  await button("删除").waitFor();
  assert.equal(await confirm.count(), 0);
  assert.deepEqual(sent, []);
  assert.equal(fixture.readState().recovery.length, 0);

  const snapshot = fixture.readState();
  const reviewed = Object.fromEntries(snapshot.tasks.filter(task => task.id === a.id || task.id === b.id)
    .map(task => [task.id, task.updatedAt]));
  await review();
  const titleB = "最终请求送达前改过的任务";
  let raced = false;
  await page.route(endpoint, async route => {
    if (!raced && isDelete(route.request())) {
      raced = true;
      await edit(b, titleB);
    }
    await route.continue();
  });
  const denied = page.waitForResponse(res => isDelete(res.request()));
  await confirm.click();
  assert.equal((await denied).status(), 409);
  assert.deepEqual(sent[0].revisions, reviewed);
  assert.deepEqual(sent[0].expectedCreatedAts, { [a.id]: a.createdAt ?? null, [b.id]: b.createdAt ?? null });
  assert.deepEqual(new Set(sent[0].ids), new Set([a.id, b.id]));
  await checkbox(titleB).waitFor();
  await button("删除").waitFor();
  const untouched = fixture.readState();
  assert.deepEqual(new Set(untouched.tasks.map(task => task.id)), new Set([a.id, b.id, keep.id]));
  assert.equal(untouched.recovery.length, 0);
  assert.equal(await checkbox(titleA).isChecked(), true);
  assert.equal(await checkbox(titleB).isChecked(), true);
  await review();
  const accepted = page.waitForResponse(res => isDelete(res.request()));
  await confirm.click();
  assert.equal((await accepted).status(), 200);
  assert.equal(sent.length, 2);
  assert.notEqual(sent[1].revisions[b.id], reviewed[b.id]);
  const after = fixture.readState();
  assert.deepEqual(after.tasks.map(task => task.id), [keep.id]);
  assert.deepEqual(new Set(after.recovery.map(entry => entry.task.id)), new Set([a.id, b.id]));
  const undo = page.waitForResponse(res => res.url() === endpoint && res.request().postDataJSON()?.op === "task.restoreBatchReviewed");
  await page.getByRole("button", { name: "撤销删除", exact: true }).click();
  assert.equal((await undo).status(), 200);
  await checkbox(titleA).waitFor(); await checkbox(titleB).waitFor();
  assert.deepEqual(new Set(fixture.readState().tasks.map(row => row.id)), new Set([a.id, b.id, keep.id]));
  assert.equal(fixture.readState().recovery.length, 0);
}
