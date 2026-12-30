// Both pages must be isolated owner boards. Use synthetic cards only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";

const click = (target, name) => target.getByRole("button", { name, exact: true }).click();
const select = (p, file) => p.getByLabel("选择文件并预览").setInputFiles(file);

async function download(page, button, encrypted = true) {
  const event = page.waitForEvent("download");
  await click(page, button);
  const result = await event, parts = [];
  for await (const bytes of await result.createReadStream()) parts.push(bytes);
  const buffer = Buffer.concat(parts);
  assert.equal(buffer.subarray(0, 8).toString(), encrypted ? "SKLOCK1\n" : "SKPACK1\n");
  return { name: result.suggestedFilename(), buffer, mimeType: "application/octet-stream" };
}

async function fill(form, password) {
  await form.getByLabel("备份口令", { exact: true }).fill(password);
  await form.getByLabel("再次输入口令", { exact: true }).fill(password);
}

async function unlock(page, password, status) {
  await page.getByLabel("解锁口令").fill(password);
  const pending = page.waitForResponse(r => r.url().endsWith("/package/preview"));
  await click(page, "解锁并预览");
  const response = await pending;
  assert.equal(response.status(), status);
  return (await response.json()).data;
}

export async function verifyScheduledBackup(page, folder) {
  const password = randomBytes(24).toString("base64");
  await click(page, "备份到文件");
  const schedule = page.locator(".sk-pack-schedule:not(.sk-pair)");
  await schedule.locator("summary").click();
  await schedule.getByLabel("每天备份时间").fill("00:00");
  await fill(schedule, password);
  await click(schedule, "开启定时备份");
  await schedule.locator(".sk-pack-snapshot").waitFor();
  assert.equal(await schedule.locator(".sk-pack-snapshot").count(), 1);
  if (folder) await schedule.screenshot({ path: join(folder, "scheduled.png") });
  const file = await download(page, "下载加密包");
  await click(schedule, "停止定时备份");
  await schedule.getByRole("button", { name: "开启定时备份" }).waitFor();
  await schedule.locator("summary").click();
  await click(page, "从备份恢复");
  await select(page, file);
  await unlock(page, password + "?", 400);
  await page.getByText(/无法解锁/).waitFor();
  const panel = page.locator(".sk-restore-preview");
  assert.equal(await panel.count(), 0);
  const preview = await unlock(page, password, 200);
  assert.equal(preview.mode, "full");
  assert.ok(preview.encrypted && preview.files);
  await click(panel, "取消");
  await panel.waitFor({ state: "hidden" });
}

export async function verifySyncTransfer({ page, pane, api, call, folder }) {
  const password = randomBytes(24).toString("base64");
  const cmd = async (request, op, payload) => {
    const answer = await request("command", { op, payload });
    assert.ok(answer.ok, answer.message || answer.reason);
    return answer.data;
  };
  const project = await cmd(api, "project.create", { name: "纸张校样" });
  const card = await cmd(api, "task.create", { projectId: project.id, title: "核对色彩", status: "blocked" });
  const get = async request => (await request("export")).state.tasks.find(t => t.id === card.id);
  const update = async (request, patch) => cmd(request, "task.update", { id: card.id,
    expectedUpdatedAt: (await get(request)).updatedAt, patch });
  async function merge(target, file, pass, conflict) {
    const pending = target.waitForResponse(r => r.url().endsWith("/package/preview"));
    await select(target, file);
    if (pass) await unlock(target, pass, 200);
    const response = await pending;
    const { data, message } = await response.json();
    assert.equal(response.status(), 200, message);
    const panel = target.locator(".sk-restore-preview");
    await panel.locator(".sk-sync-details").waitFor();
    const button = panel.getByRole("button", { name: /^(请先选择冲突项|合并 \d+ 项|保留本机 \d+ 项并确认|确认没有变动)/ });
    if (data.conflicts.length && !conflict) {
      assert.ok(await button.isDisabled());
      await click(panel, "全部保留本机");
    }
    if (conflict) {
      assert.ok(data.delta);
      assert.equal(data.files, 0);
      assert.equal(data.conflicts.length, 2);
      const title = panel.getByRole("radio", { name: /来自同步包.*同步包第三版/ });
      await title.check();
      await panel.getByRole("button", { name: "下一处未选" }).press("Enter");
      const field = panel.locator("fieldset:focus");
      await field.waitFor();
      assert.match(await field.innerText(), /本机备注/);
      assert.equal(await field.locator(":checked").count(), 0);
      assert.ok(await button.isDisabled());
      await click(panel, "剩余 1 处保留本机");
      assert.ok(await title.isChecked());
      assert.ok(await panel.getByRole("radio", { name: /本机.*本机备注/ }).isChecked());
      assert.ok(await button.isEnabled());
      await panel.getByRole("radio", { name: /来自同步包.*印前检查/ }).check();
      assert.equal(await panel.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
      if (folder) await panel.screenshot({ path: join(folder, "conflict.png") });
    }
    const confirmed = target.waitForResponse(r => r.url().endsWith("/package/restore"));
    await button.click();
    const restored = await confirmed;
    assert.equal(restored.status(), 200, (await restored.json()).message);
    await panel.waitFor({ state: "hidden" });
    return data;
  }
  for (const view of [page, pane]) {
    await click(view, "保持两边更新");
    await view.locator(".sk-manual-sync > summary").click();
  }
  await page.getByLabel("用口令加密此文件").check();
  await fill(page.locator(".sk-packages > .sk-pack-fields"), password);
  const full = await download(page, "导出同步包");
  assert.match(full.name, /sync-000001-full/);
  const receipt = page.locator(".sk-sync-export-result");
  await receipt.getByText("第 1 包 · 全量同步包").waitFor();
  assert.equal((await merge(pane, full, password)).delta, false);
  assert.equal((await get(call)).title, card.title);
  await update(call, { title: "本机第二版", notes: "本机备注" });
  await update(api, { title: "同步包第三版", notes: "印前检查" });
  await page.getByLabel("用口令加密此文件").uncheck();
  const delta = await download(page, "导出同步包", false);
  assert.match(delta.name, /sync-000002-delta/);
  await receipt.getByText("第 2 包 · 增量同步包").waitFor();
  const resend = page.getByLabel(/重新发送全部可同步内容/);
  let exports = 0;
  const record = req => { if (req.url().endsWith("/package/export")) exports++; };
  page.on("request", record);
  await receipt.getByRole("button", { name: /漏包或取消下载/ }).click();
  assert.ok(await resend.isChecked());
  await resend.uncheck();
  page.off("request", record);
  assert.equal(exports, 0);
  assert.ok(delta.buffer.length < full.buffer.length);
  const result = await merge(pane, delta, null, true);
  assert.equal((await get(call)).title, "同步包第三版");
  assert.equal((await get(call)).notes, "印前检查");
  await update(call, { title: "完成印前检查" });
  await merge(page, await download(pane, "导出同步包", false));
  assert.equal((await get(api)).title, "完成印前检查");
  for (const view of [page, pane]) await view.locator(".sk-manual-sync > summary").click();
  return { first: full.buffer.length, delta: delta.buffer.length, conflicts: result.conflicts.length, roundTrip: true };
}
