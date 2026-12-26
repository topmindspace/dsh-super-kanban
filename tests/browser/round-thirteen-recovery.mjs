import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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

  // A full bin includes identically named tasks in two projects, one buried
  // on the final page. Searching a title alone must not decide which to restore.
  const spring = await command("project.create", { name: "Spring" });
  const autumn = await command("project.create", { name: "Autumn" });
  const backup = await (await page.request.get(fixture.url + "/super-kanban/api/export")).json();
  const oldTasks = backup.state.tasks.length;
  const template = backup.state.tasks.find(task => task.id === competing.id);
  backup.state.recovery = Array.from({ length: 250 }, (_, index) => ({
    kind: "delete", at: new Date(Date.now() - (250 - index) * 86400000).toISOString(), suppressed: [],
    task: { ...template, id: "t_" + (index + 1).toString(16).padStart(16, "0"),
      projectId: index ? spring.id : autumn.id, title: index && index !== 249 ? "Report " + index : "Poster" },
  }));
  const plan = await command("backup.preview", { backup });
  await command("backup.restore", { backup, backupHash: plan.backupHash, expectedSavedAt: plan.expectedSavedAt });
  await page.setViewportSize({ width: 360, height: 680 });
  await page.goto(fixture.url + "/?lang=" + language);
  const button = name => page.getByRole("button", { name, exact: true });
  await button(en ? "More board actions" : "更多看板操作").click();
  await page.getByRole("menuitem", { name: en ? "Maintenance & backup" : "维护与备份", exact: true }).click();
  await button(en ? "Restore a task · Trash (250)" : "找回单个任务 · 回收站（250）").click();
  const search = area.getByRole("searchbox");
  assert.equal(await search.evaluate(el => document.activeElement === el), true);
  const rows = area.locator(".sk-management-row");
  assert.equal(await rows.count(), 8);
  await button(en ? "Trash and merge history next page" : "回收站与合并记录下一页").click();
  assert.ok(!(await rows.first().innerText()).includes("Poster"));
  await search.fill("POSter");
  assert.equal(await rows.count(), 2);
  assert.match(await rows.first().innerText(), /Spring/);
  assert.match(await rows.last().innerText(), /Autumn/);
  await search.fill("autumn poster");
  assert.equal(await rows.count(), 1);
  await restore("Poster");
  await area.getByText(en ? "No matching tasks" : "没有匹配的任务", { exact: true }).waitFor();
  assert.ok(row(backup.state.recovery[0].task.id));
  assert.equal(row(backup.state.recovery[249].task.id), undefined);
  const state = fixture.readState();
  assert.equal(state.tasks.length, oldTasks + 1);
  assert.equal(state.recovery.length, 249);
  const maintenance = page.locator(".sk-maintenance");
  assert.equal(await maintenance.evaluate(el => el.scrollWidth > el.clientWidth), false);

  // Corrupt a real fixture point after preflight. Neither the stale action nor
  // a subsequent preview may offer another commit or replace current data.
  const [point] = await command("backup.points");
  await button(en ? "Restore from a backup" : "从备份恢复").click();
  await maintenance.getByText(en ? "Local restore points" : "本机恢复点", { exact: true }).click();
  const preview = button(en ? "Preview restore" : "预览恢复").first();
  await preview.click();
  const confirm = button(en ? "Confirm restore" : "确认恢复");
  await confirm.waitFor();
  const file = join(fixture.temporaryHome, "storages", "super-kanban", "backups", point.id);
  const damaged = JSON.parse(readFileSync(file, "utf8"));
  damaged.state.tasks = [];
  writeFileSync(file, JSON.stringify(damaged));
  for (const [op, action] of [["backup.restore", confirm], ["backup.preview", preview]]) {
    const [rejected] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith("/backup") && r.request().postDataJSON()?.op === op),
      action.click(),
    ]);
    assert.equal(rejected.status(), 400);
    await maintenance.getByText(en ? /Could not read or verify/ : /无法读取或核对该恢复点/).waitFor();
    assert.equal(await confirm.count(), 0);
    assert.deepEqual(fixture.readState(), state);
  }
}
