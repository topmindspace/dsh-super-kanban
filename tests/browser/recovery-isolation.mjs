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
  const guide = panel.locator(".sk-recovery-guide");
  assert.equal(await guide.locator("ol > li").count(), 3);
  assert.ok(await button("复制到另一个应用").isDisabled());
  await button("同步记录与配对").click();
  await panel.locator(".sk-pair").waitFor();
  assert.equal(await panel.locator(".sk-manual-sync").count(), 0);
  assert.equal(await button("生成配对码").count(), 0);
  let downloads = 0;
  page.on("download", () => downloads++);
  await button("预览正常备份").click();
  await button("选择文件并预览").and(page.locator(":focus")).waitFor();
  await button("查看本机恢复点").click();
  await panel.locator("details[open] > summary:focus").filter({ hasText: "本机恢复点" }).waitFor();
  await button("前往导出抢救副本").click();
  const encrypt = page.getByLabel("用口令加密此文件");
  await encrypt.and(page.locator(":focus")).waitFor();
  assert.equal(downloads, 0);
  await encrypt.check();
  const password = panel.getByLabel("备份口令", { exact: true });
  await password.fill("draft");
  await button("预览正常备份").and(page.locator(":disabled")).waitFor();
  assert.ok(await button("使用当前看板").isDisabled());
  assert.equal(await password.inputValue(), "draft");
  await password.clear();
  await encrypt.uncheck();
  assert.ok(await guide.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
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
  await button("暂不确认").and(page.locator(":focus")).waitFor();
  assert.equal((await guide.innerText()).includes("自动扫描"), !archiveDir);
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
