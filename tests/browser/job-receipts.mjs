import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import english from "../../locales/en.mjs";

// Exercise the real DSH service in a disposable profile. Keep even the copied association in the page.
export async function verifyJobReceipts(page, fixture, language) {
  const t = key => language === "en" ? english[key] : key;
  const button = (root, key) => root.getByRole("button", { name: t(key), exact: true });
  const menu = key => page.getByRole("menuitem", { name: t(key), exact: true });
  const drawer = page.locator(".sk-drawer"), region = drawer.getByRole("region", { name: t("后台作业") });
  const open = page.locator('.sk-card[data-task-id="t_delivery"] .sk-card-open');
  const file = path.join(fixture.temporaryHome, "storages", "super-kanban", "job-receipts.json");
  const task = fixture.readState().tasks[0];
  const association = { taskId: task.id, taskCreatedAt: task.createdAt, sessionId: task.primarySessionId };
  const job = { ...association, nodeId: "training", runId: "r2", updatedAt: task.createdAt };
  const save = jobs => fs.writeFileSync(file, JSON.stringify({ version: 1, jobs }));
  const result = { runId: "r2", updatedAt: job.updatedAt, status: "passed" };
  const logs = [];
  page.on("request", r => {
    if (r.url().includes("/api/job-receipts?")) logs.push(r.method());
    if (r.method() === "POST" && r.url().endsWith("/api/command")) logs.push(r.postDataJSON().op);
  });
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
    value: { writeText: text => { window.copied = text; } },
  }));
  save([{ ...job, receipts: [result] }]);
  await page.goto(fixture.url + "/?lang=" + language);
  await open.click();
  await button(drawer, "更多任务操作").click();
  await menu("复制任务标题").waitFor();
  assert.equal(await menu("复制作业关联信息").count(), 0);
  await page.keyboard.press("Escape");
  await button(drawer, "关闭任务详情").click();
  assert.deepEqual(logs, [], "an unconfigured board never reads job data");
  if (await button(page, "设置").isVisible()) await button(page, "设置").click();
  else { await button(page, "更多看板操作").click(); await menu("设置").click(); }
  const form = page.getByRole("dialog", { name: t("看板设置"), exact: true });
  await form.locator("summary").filter({ hasText: t("后台作业") }).click();
  const toggle = form.getByRole("checkbox", { name: t("在任务详情显示作业回执") });
  assert.equal(await toggle.isChecked(), false);
  await toggle.check();
  await button(form, "保存设置").click();
  await form.waitFor({ state: "hidden" });
  await open.click();
  await region.getByText(t("检查已通过")).waitFor();
  await button(drawer, "更多任务操作").click();
  await menu("复制作业关联信息").click();
  assert.deepEqual(JSON.parse(await page.evaluate(() => window.copied)), association);
  await page.setViewportSize({ width: language === "zh" ? 320 : 405, height: 780 });
  const refresh = button(region, "刷新回执");
  save([{ ...job, runId: "r3", receipts: [result] }]);
  await refresh.press("Enter");
  await region.getByText(t("未知"), { exact: true }).waitFor();
  assert.equal(await region.getByText(t("检查已通过")).count(), 0);
  save(["planned", "running", "failed", "passed"].map((status, i) => ({
    ...job, nodeId: i === 2 ? "x".repeat(48) : "node-" + i, receipts: [{ ...result, status }],
  })));
  await refresh.press("Enter");
  await region.getByText(t("检查未通过")).waitFor();
  await region.locator("summary").click();
  await region.getByText(t("检查已通过")).waitFor();
  assert.ok(await region.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  save([]);
  await refresh.press("Enter");
  await region.waitFor({ state: "detached" });
  assert.deepEqual(logs, ["settings.update", "GET", "GET", "GET", "GET"]);
  assert.deepEqual(fixture.readState().tasks[0], task, "job outcomes do not review the task");
  await button(drawer, "确认验收").click();
  await button(drawer, "已人工验收").waitFor();
}
