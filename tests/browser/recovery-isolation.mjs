import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { installArchiveRows } from "../../server/delivery-files.mjs";

export async function verifySourceIsolation(page, url) {
  const commands = [];
  page.on("request", req => {
    if (req.url().endsWith("/super-kanban/api/command") && req.method() === "POST") {
      const { op } = req.postDataJSON();
      if (["source.matches", "source.suggest", "source.activity"].includes(op)) commands.push(op);
    }
  });
  await page.goto(url + "/?surface=page&lang=zh");
  await page.getByRole("button", { name: "核对恢复结果" }).waitFor();
  await page.getByRole("button", { name: "项目", exact: true }).click();
  await page.locator(".sk-project-open").first().click();
  const toggle = page.locator(".sk-project-strip-meta");
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  await page.locator(".sk-project-overview").waitFor();
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.getByRole("button", { name: "核对恢复结果" }).click();
  await page.locator(".sk-maintenance").waitFor();
  assert.deepEqual(commands, []);
}

export async function verifyRecoveryIsolation(page, url, { temporaryHome, archiveDir }) {
  const bytes = Buffer.from("Synthetic recovery copy");
  installArchiveRows(archiveDir || join(temporaryHome, "storages", "super-kanban"), [{
    archiveId: randomUUID(), versionId: randomUUID(), binding: "b".repeat(64),
    name: "recovery.txt", at: new Date().toISOString(), size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  }], () => bytes);
  const snapshot = async () => (await page.request.get(url + "/super-kanban/api/state")).json();
  await page.setViewportSize({ width: 420, height: 780 });
  await page.goto(url);
  const button = name => page.getByRole("button", { name, exact: true });
  await button("核对恢复结果").click();
  const panel = page.locator(".sk-maintenance");
  await panel.getByText(/后台读取、同步和定时备份已暂停/).waitFor();
  const shelf = panel.locator(".sk-archive-shelf");
  await shelf.getByText("管理归档副本").click();
  await shelf.getByText(/暂时无法确认副本归属/).waitFor();
  assert.equal(await shelf.getByRole("button", { name: /移除副本/ }).count(), 0);
  assert.equal(await shelf.getByText("仅看未关联副本").count(), 0);
  const [archive] = await Promise.all([page.waitForEvent("download"), button("下载副本").click()]);
  const saved = [];
  for await (const chunk of await archive.createReadStream()) saved.push(chunk);
  assert.deepEqual(Buffer.concat(saved), bytes);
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
