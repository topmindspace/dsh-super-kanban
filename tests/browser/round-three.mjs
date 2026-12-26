import assert from "node:assert/strict";

export async function verifyBulkDeleteRecovery(page, fixture) {
  await page.goto(fixture.url);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.locator("[data-sk-board-views] select").selectOption("list");
  const before = fixture.readState();
  assert.equal(before.tasks.length, 80);
  await button("全选").click();
  const batch = page.getByRole("region", { name: "批量操作" });
  await batch.getByRole("button", { name: "删除", exact: true }).click();
  const removal = page.waitForResponse((response) => response.url().endsWith("/super-kanban/api/command") &&
    response.request().postDataJSON()?.op === "task.batch");
  await batch.getByRole("button", { name: "确认删除 80 项", exact: true }).click();
  const response = await removal;
  assert.ok(response.ok());
  const after = fixture.readState();
  assert.equal(after.tasks.length, 0);
  assert.deepEqual(after.recovery.map(({ task }) => task.id).sort(), before.tasks.map(({ id }) => id).sort());
}

export async function verifyTaskDraftRetention(page, fixture) {
  await page.addInitScript(() => {
    let value = "";
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async (text) => { value = text; },
      readText: async () => value,
    } });
  });
  await page.goto(fixture.url);
  await page.locator('.sk-card[data-task-id="t_delivery"] .sk-card-open').click();
  const drawer = page.locator(".sk-drawer");
  await drawer.getByRole("button", { name: "编辑", exact: true }).click();
  const note = drawer.locator('textarea[data-planning-field="notes"]');
  const draft = "另一窗口删除后仍需要保留这段未保存的备注";
  await note.fill(draft);
  await page.keyboard.press("Escape");
  assert.equal(await note.inputValue(), draft);
  const removed = await page.request.post(fixture.url + "/super-kanban/api/command", {
    headers: { Origin: fixture.url }, data: { op: "task.delete", payload: { id: "t_delivery" } },
  });
  assert.ok(removed.ok());
  const held = page.getByRole("textbox", { name: "未保存的任务草稿" });
  await held.waitFor();
  assert.ok((await held.inputValue()).includes(draft));
  assert.equal(await page.getByRole("button", { name: "保存", exact: true }).count(), 0);
  await page.getByRole("button", { name: "复制完整草稿" }).click();
  await page.waitForFunction(async (text) => (await navigator.clipboard.readText()).includes(text), draft);
  await page.getByRole("button", { name: "放弃草稿并关闭" }).click();
  await page.getByRole("button", { name: "确认放弃草稿" }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "确认放弃草稿" }).waitFor({ state: "hidden" });
  assert.ok((await held.inputValue()).includes(draft));
  await page.getByRole("button", { name: "放弃草稿并关闭" }).click();
  await page.getByRole("button", { name: "确认放弃草稿" }).click();
  await held.waitFor({ state: "hidden" });
  assert.ok(!fixture.readState().tasks.some((task) => task.id === "t_delivery"));

  const restored = await page.request.post(fixture.url + "/super-kanban/api/command", {
    headers: { Origin: fixture.url }, data: { op: "task.restore", payload: { id: "t_delivery" } },
  });
  assert.ok(restored.ok());
  await page.locator('.sk-card[data-task-id="t_delivery"] .sk-card-open').click();
  await drawer.getByRole("button", { name: "编辑", exact: true }).click();
  assert.equal(await note.inputValue(), "", "discarded draft came back when the restored task was reopened");
}

export async function verifyPartialExternalScan(page, fixture) {
  await page.goto(fixture.url);
  const start = await page.request.post(fixture.url + "/super-kanban/api/command", {
    headers: { Origin: fixture.url }, data: { op: "scan.start", payload: { mode: "incremental" } },
  });
  assert.ok(start.ok());
  const notice = page.locator(".sk-scan-result[data-tone=warn]");
  await notice.getByText(/扫描部分完成/).waitFor();
  assert.equal(fixture.readState().scan.resultKind, "partial");
  assert.deepEqual(fixture.readState().tasks[0].externalRefs.map(({ title }) => title).sort(), ["Old opencode", "Updated claude"]);
  await notice.getByRole("button", { name: "查看明细", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "扫描明细" });
  await dialog.getByText(/OpenCode/).waitFor();
  fixture.unlockIndex();
  const retried = page.waitForResponse((response) => response.url().endsWith("/super-kanban/api/command") &&
    response.request().postDataJSON()?.op === "scan.start");
  await dialog.getByRole("button", { name: "重新扫描此范围", exact: true }).click();
  const retryReply = await retried;
  assert.ok(retryReply.ok());
  const { startedAt } = (await retryReply.json()).data;
  await dialog.waitFor({ state: "hidden" });
  // A Promise is truthy to the browser's waitForFunction predicate even when
  // it subsequently resolves false. Poll the actual HTTP result, not a Promise.
  const deadline = Date.now() + 10000;
  let ready = false;
  while (!ready && Date.now() < deadline) {
    const response = await page.request.get(fixture.url + "/super-kanban/api/state", {
      timeout: Math.max(1, deadline - Date.now()),
    });
    assert.ok(response.ok());
    const { scan, tasks } = await response.json();
    ready = scan.startedAt === startedAt && scan.state === "done" && scan.resultKind === "complete" &&
      tasks.find((task) => task.id === "t_delivery")?.externalRefs?.some(({ title }) => title === "Updated opencode");
    if (!ready) await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.ok(ready, "the retried scan must finish and publish the updated source within the deadline");
  const saved = fixture.readState();
  assert.equal(saved.scan.startedAt, startedAt);
  assert.deepEqual(saved.tasks.find((task) => task.id === "t_delivery").externalRefs.map(({ title }) => title).sort(),
    ["Updated claude", "Updated opencode"]);
}
