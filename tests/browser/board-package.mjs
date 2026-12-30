// Exercise actual downloads, authoritative preflight and second-file checks.
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync } from "node:fs";

export async function verifyBackupGoals(page, url, language) {
  const en = language === "en";
  const seed = await page.request.post(url + "/super-kanban/api/command", { headers: { Origin: url },
    data: { op: "task.create", payload: { title: "Backup fixture", status: "backlog" } } });
  assert.equal(seed.status(), 200);
  await page.setViewportSize({ width: 360, height: 680 });
  await page.clock.setFixedTime(new Date(en ? "2026-01-01T03:30:00Z" : "2025-12-31T16:30:00Z"));
  const day = en ? "2025-12-31" : "2026-01-01";
  await page.goto(url + "/?lang=" + language);
  const button = name => page.getByRole("button", { name, exact: true });
  const more = button(en ? "More board actions" : "更多看板操作");
  const records = en ? "Records only · Unencrypted, no files" : "只导出记录 · 明文，不含文件";
  await more.click();
  await page.getByRole("menuitem", { name: records, exact: true }).waitFor();
  await page.getByRole("menuitem", { name: en ? "Maintenance & backup" : "维护与备份" }).click();
  const maintenance = page.locator(".sk-maintenance");
  const goals = maintenance.locator(".sk-backup-goals");
  await goals.waitFor();
  assert.equal(await goals.getByRole("button").count(), 4);
  assert.equal(await button(en ? "Back up to a file" : "备份到文件").getAttribute("aria-pressed"), "true");
  assert.equal(await maintenance.locator('input[type="file"]').count(), 0);
  const repairs = maintenance.getByText(en ? "Troubleshooting" : "故障修复", { exact: true });
  assert.equal(await repairs.evaluate(node => node.closest("details").open), false);
  await button(en ? "Back up records and saved files" : "备份记录和已存文件").waitFor();
  const encrypt = page.getByLabel(en ? "Encrypt this file with a passphrase" : "用口令加密此文件");
  await encrypt.check();
  await maintenance.getByText(en ? /Encrypted · Requires/ : /加密文件 · 需要口令/).waitFor();
  const [json] = await Promise.all([page.waitForEvent("download"), button(records).click()]);
  assert.equal(json.suggestedFilename(), "super-kanban-" + day + ".json");
  const parts = [];
  for await (const chunk of await json.createReadStream()) parts.push(chunk);
  const buffer = Buffer.concat(parts);
  assert.equal(JSON.parse(buffer).state.tasks[0].title, "Backup fixture");
  await encrypt.uncheck();
  await maintenance.locator(".sk-packages details.sk-pack-schedule > summary").first().click();
  await maintenance.getByText(en ? /Service time zone / : /服务时区 /).waitFor();
  assert.ok(await maintenance.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  const input = page.getByLabel(en ? "Choose a file to preview" : "选择文件并预览");
  const recordsFile = { name: json.suggestedFilename(), mimeType: "application/json", buffer };
  await button(en ? "Copy to another app" : "复制到另一个应用").click();
  await input.setInputFiles(recordsFile);
  await maintenance.getByText(en ? /This file replaces the entire board/ : /此文件会替换整个看板/).waitFor();
  assert.equal(await maintenance.locator(".sk-restore-preview").count(), 0);
  await button(en ? "Restore from a backup" : "从备份恢复").click();
  await maintenance.getByText(en ? /uploads it to your current DSH/ : /上传到当前 DSH/).waitFor();
  await input.setInputFiles(recordsFile);
  const preview = maintenance.locator(".sk-restore-preview");
  await preview.getByText(en ? /After restore, incremental scans/ : /恢复后按最近/).waitFor();
  await preview.getByText(en ? /Created at .*GMT-[78]/ : /生成于本地时间 .*GMT\+9/).waitFor();
  await preview.getByRole("button", { name: en ? "Cancel" : "取消" }).click();
  if (!en) {
    const full = await downloadPackage(page, "full");
    assert.ok(full.name.endsWith(day + ".skpack"));
    const transfer = await downloadPackage(page, "migrate");
    assert.ok(transfer.name.endsWith(day + ".skpack"));
    const { panel, generatedAt } = await previewPackage(page, full);
    assert.ok(Number.isFinite(generatedAt));
    await panel.getByText(/生成于本地时间 .*GMT\+9/).waitFor();
    await verifyRestoreRoundTrip(page, url, full, panel);
  }
}

// A click() scrolls the target into view, masking a preview below the fold.
// Check focus and bounds before interacting with a destructive action.
async function verifyRestoreRoundTrip(page, url, full, panel) {
  const button = (name, root = page) => root.getByRole("button", { name, exact: true });
  const picker = button("选择文件并预览");
  const choose = async file => {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), picker.click()]);
    await chooser.setFiles(file);
  };
  const records = async () => {
    const response = await page.request.get(url + "/super-kanban/api/export", { headers: { Origin: url } });
    assert.equal(response.status(), 200);
    return (await response.json()).state.tasks.map(row => row.title).sort();
  };
  const inView = async node => assert.ok(await node.evaluate(element => {
    const { top, bottom, left, right } = element.getBoundingClientRect();
    const area = element.closest(".sk-maintenance").getBoundingClientRect();
    return top >= area.top && bottom <= area.bottom && left >= area.left && right <= area.right;
  }), "the action should be visible before a simulated click scrolls it into view");
  const review = async counts => {
    await panel.getByText(counts, { exact: false }).waitFor();
    await page.locator(".sk-restore-preview:focus").waitFor();
    await inView(button("确认恢复", panel));
    await inView(button("取消", panel));
  };
  const confirm = async expected => {
    await button("确认恢复", panel).click();
    await page.locator(".sk-restore-receipt:focus").waitFor();
    await inView(button("查看恢复点"));
    assert.deepEqual(await records(), expected);
  };
  await button("取消", panel).click();
  assert.ok(await picker.evaluate(node => node === document.activeElement));
  const added = await page.request.post(url + "/super-kanban/api/command", { headers: { Origin: url },
    data: { op: "task.create", payload: { title: "Newer task", status: "backlog" } } });
  assert.equal(added.status(), 200);
  const live = ["Backup fixture", "Newer task"];
  await choose(full);
  await review("任务 2 → 1");
  await panel.getByText("恢复后任务将减少 1 项。").waitFor();
  await button("取消", panel).click();
  assert.deepEqual(await records(), live);
  await choose({ name: "damaged.json", mimeType: "application/json", buffer: Buffer.from("{") });
  await page.locator(".sk-maintenance .sk-error-detail:focus").filter({ hasText: "备份文件不是有效的 JSON" }).waitFor();
  assert.equal(await panel.count(), 0);
  assert.deepEqual(await records(), live);
  await choose(full);
  await review("任务 2 → 1");
  await confirm(["Backup fixture"]);
  await button("查看恢复点").click();
  await button("预览恢复").click();
  await review("任务 1 → 2");
  assert.deepEqual(await records(), ["Backup fixture"]);
  await confirm(live);
}

export async function downloadPackage(page, mode) {
  await page.getByRole("button", { name: mode === "migrate" ? "复制到另一个应用" : "备份到文件", exact: true }).click();
  const ready = page.waitForEvent("download");
  await page.getByRole("button", { name: mode === "migrate" ? "导出迁移包" : "备份记录和已存文件", exact: true }).click();
  const download = await ready;
  const parts = [];
  for await (const chunk of await download.createReadStream()) parts.push(chunk);
  const buffer = Buffer.concat(parts);
  assert.equal(buffer.subarray(0, 8).toString(), "SKPACK1\n");
  assert.ok(download.suggestedFilename().endsWith(".skpack"));
  return { name: download.suggestedFilename(), mimeType: "application/octet-stream", buffer };
}

export async function previewPackage(page, file) {
  await page.getByRole("button", { name: "从备份恢复", exact: true }).click();
  const ready = page.waitForResponse(response => response.url().endsWith("/package/preview"));
  await page.getByLabel("选择文件并预览").setInputFiles(file);
  const response = await ready;
  const payload = await response.json();
  assert.equal(response.status(), 200, payload.message);
  const panel = page.locator(".sk-restore-preview");
  await panel.locator(".sk-package-summary").waitFor();
  return { panel, ...payload.data };
}

export async function checkPackages(page, folder, host) {
  const card = page.locator(".sk-packages");
  const full = await downloadPackage(page, "full");
  const portable = await downloadPackage(page, "migrate");
  if (folder) {
    await card.screenshot({ path: join(folder, "packages.png") });
    writeFileSync(join(folder, host + ".skpack"), portable.buffer, { mode: 0o600 });
  }
  assert.equal(portable.buffer.includes("synthetic-selected-session"), false);
  const { panel, files, newFiles, mode } = await previewPackage(page, full);
  assert.equal(mode, "full");
  assert.equal(files, 1);
  assert.equal(newFiles, 0);
  await panel.getByRole("button", { name: "取消" }).click();
  await panel.waitFor({ state: "hidden" });
  const damaged = Buffer.from(full.buffer);
  damaged[damaged.length - 33] ^= 1;
  await page.getByLabel("选择文件并预览").setInputFiles({ ...full, buffer: damaged });
  await page.getByText(/备份包不完整/).waitFor();
  assert.equal(await panel.count(), 0);
  return full;
}
