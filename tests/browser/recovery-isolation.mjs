import assert from "node:assert/strict";

export async function verifyRecoveryIsolation(page, url) {
  const snapshot = async () => (await page.request.get(url + "/super-kanban/api/state")).json();
  await page.setViewportSize({ width: 420, height: 780 });
  await page.goto(url);
  const button = name => page.getByRole("button", { name, exact: true });
  await button("核对恢复结果").click();
  const panel = page.locator(".sk-maintenance");
  await panel.getByText(/后台读取、同步和定时备份已暂停/).waitFor();
  const [download] = await Promise.all([page.waitForEvent("download"), button("只导出记录 · 明文，不含文件").click()]);
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  assert.equal(JSON.parse(Buffer.concat(chunks)).state.recoveryRequired, "partial");
  await button("使用当前看板").click();
  await button("暂不确认").click();
  assert.equal((await snapshot()).storage.recoveryRequired, "partial");
  await button("使用当前看板").click();
  await button("确认使用抢救结果").click();
  await panel.getByText(/后台读取、同步和定时备份已暂停/).waitFor({ state: "hidden" });
  const state = await snapshot();
  assert.equal(state.storage.recoveryRequired, undefined);
  assert.equal(state.settings.autoScan, false);
  assert.equal(state.settings.aiEnabled, false);
  assert.equal(state.tasks.length, 1);
}
