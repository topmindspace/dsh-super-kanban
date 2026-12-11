import assert from "node:assert/strict";

export async function verifyRecoveryRelationshipOrder(page, fixture, language = "zh") {
  const endpoint = fixture.url + "/super-kanban/api/command";
  const command = async (op, payload) => {
    const response = await page.request.post(endpoint, {
      headers: { Origin: fixture.url }, data: { op, payload },
    });
    assert.ok(response.ok(), await response.text());
    return (await response.json()).data;
  };
  const first = await command("task.create", { title: "Synthetic dependent card" });
  const second = await command("task.create", { title: "Synthetic dependency card" });
  const competing = await command("task.create", { title: "Original recovery row" });
  await command("task.delete", { id: competing.id });
  await command("task.relate", { id: first.id, taskId: second.id, type: "depends_on" });
  await command("task.batch", { ids: [first.id, second.id], delete: true });

  const en = language === "en";
  await page.goto(fixture.url + "/?lang=" + language);
  await page.getByRole("button", { name: en ? "More board actions" : "更多看板操作", exact: true }).click();
  await page.getByRole("menuitem", { name: en ? "Maintenance & backup" : "维护与备份", exact: true }).click();
  const area = page.locator(".sk-management-card").filter({
    has: page.getByRole("heading", { name: en ? "Trash and merge history" : "回收站与合并记录", exact: true }),
  });
  const recover = (title) => area.locator(".sk-management-row").filter({ hasText: title })
    .getByRole("button", { name: en ? "Restore" : "恢复", exact: true });
  const row = (id) => fixture.readState().tasks.find(task => task.id === id);
  const restore = async (title) => {
    const [response] = await Promise.all([
      page.waitForResponse(res => res.url() === endpoint && res.request().postDataJSON()?.op === "task.restoreReviewed"),
      recover(title).click(),
    ]);
    assert.equal(response.status(), 200, await response.text());
    return (await response.json()).data;
  };
  // Another window restores, edits and deletes this very same ID after our
  // click but before the command commits. Never substitute its new entry.
  let supersede = true;
  await page.route("**/super-kanban/api/command", async route => {
    const body = route.request().postDataJSON();
    if (supersede && body?.op === "task.restoreReviewed" && body.payload.id === competing.id) {
      supersede = false;
      assert.ok(body.payload.receipt);
      await command("task.restore", { id: competing.id });
      await command("task.update", { id: competing.id, patch: { title: "New recovery row" } });
      await command("task.delete", { id: competing.id });
    }
    await route.continue();
  });
  const [rejected] = await Promise.all([
    page.waitForResponse(r => r.url() === endpoint && r.request().postDataJSON()?.op === "task.restoreReviewed"),
    recover("Original recovery row").click(),
  ]);
  assert.equal(rejected.status(), 409);
  assert.equal(row(competing.id), undefined);
  await recover("New recovery row").waitFor();
  const fresh = await restore("New recovery row");
  assert.equal(fresh.title, "New recovery row");
  const deferred = await restore(first.title);
  assert.equal(deferred.deferredRelations, 1, "a missing peer from the same batch should be deferred, not skipped");
  assert.equal(deferred.skippedRelations ?? 0, 0);
  assert.deepEqual(row(first.id).relations ?? [], [], "must not create a dangling dependency");
  await page.getByText(en
    ? /Relationships to recheck after restoring the other tasks in this batch: 1/
    : /还有 1 条关系将在同批任务恢复后重新核对/).first().waitFor();

  const restored = await restore(second.title);
  assert.equal(restored.deferredRelations ?? 0, 0);
  assert.deepEqual(row(first.id).relations, [{ type: "depends_on", taskId: second.id }]);
  assert.equal(fixture.readState().recovery.length, 0);
}
