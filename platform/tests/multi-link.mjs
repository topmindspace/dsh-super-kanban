import assert from "node:assert/strict";
import { join } from "node:path";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const state = page => page.evaluate(async () => (await fetch("/super-kanban/api/state")).json());

// Run after checkInbox, while the first chat has a pending delivery and
// its latest offline reply is still unsaved. The second chat must not
// consume the first chat's update, delivery, or acceptance reminder.
export async function verifyMultiLink(page, url) {
  const before = await state(page);
  const first = before.tasks.find(task => task.captureKey);
  const calls = await page.evaluate(() => window.calls);
  const inbox = page.locator(".sk-session-inbox");
  const other = inbox.getByRole("button", { name: /另一个项目/ });
  const choose = inbox.getByRole("combobox", { name: "保存到", exact: true });
  await button(page, "会话收件箱").click();
  await button(inbox, "发现最近会话").click();
  await other.click();
  assert.equal(await choose.inputValue(), "");
  await choose.selectOption(first.id);
  await inbox.getByText("保留原有关联，各会话分别核对进展。", { exact: true }).waitFor();
  assert.equal(await inbox.getByRole("checkbox", { name: "清除待验收提醒" }).isChecked(), false);
  assert.deepEqual((await state(page)).tasks, before.tasks);
  const [reply] = await Promise.all([
    page.waitForResponse(r => r.url() === url + "/super-kanban/api/command" && r.request().postDataJSON()?.op === "task.update"),
    button(inbox, "关联并更新").click(),
  ]);
  assert.equal(reply.request().postDataJSON().payload.patch.appendCapture, true);
  await inbox.waitFor({ state: "hidden" });
  const updates = page.locator(".sk-toasts").getByText("已关联并更新「" + first.title + "」", { exact: true });
  await updates.first().waitFor();
  assert.equal(await updates.count(), 1, "do not stack identical task updates over the sidebar");
  const saved = await state(page), combined = saved.tasks.find(task => task.id === first.id);
  assert.equal(saved.tasks.length, before.tasks.length);
  assert.deepEqual([combined.captureKey, combined.captureStamp, combined.attention, combined.reportedFiles],
    [first.captureKey, first.captureStamp, first.attention, first.reportedFiles]);
  assert.equal(combined.captureLinks.length, 1);
  assert.match(combined.captureLinks[0].key, /^[a-f0-9]{64}$/);
  assert.notEqual(combined.captureLinks[0].key, first.captureKey);
  assert.ok(combined.captureLinks[0].stamp > 0);
  assert.match(combined.notes, /核对第二套尺寸/);
  assert.doesNotMatch(JSON.stringify(combined), /synthetic-|另一个项目/);

  await button(page, "会话收件箱").click();
  await button(inbox, "清空并停止").click();
  await button(inbox, "检查关联会话有没有更新").click();
  await inbox.locator(".sk-catchup").filter({ hasText: /已核对 2 个关联会话 · 1 个有更新/ }).waitFor();
  assert.equal(await other.count(), 0);
  const verified = await page.evaluate(() => window.calls);
  assert.deepEqual(verified.reads, [...calls.reads, "synthetic-other-session"]);
  assert.deepEqual(verified.runs, calls.runs);
  await inbox.locator(".sk-inbox-filters button").filter({ hasText: "已关联" }).click();
  await other.click();
  await button(inbox, "更新任务").waitFor();
  assert.ok(await button(inbox, "更新任务").isDisabled(), "reviewing a saved reply does not repeat the write");
  assert.equal(await button(inbox, "更新并继续").count(), 0);
  assert.equal(await button(inbox, "关联并更新").count(), 0);
  assert.equal(await choose.count(), 0);
  await button(inbox, "打开任务").click();
  const links = page.locator(".sk-capture-link");
  const second = links.filter({ hasText: "另一个项目" });
  await second.waitFor();
  assert.equal(await links.count(), 2);
  await second.scrollIntoViewIfNeeded();
  if (process.env.KANBAN_SCREENSHOTS) await page.screenshot({ path: join(process.env.KANBAN_SCREENSHOTS, "multi-link.png") });
  await second.getByRole("button").click();
  const dialog = page.getByRole("dialog", { name: "解除关联", exact: true });
  assert.match(await dialog.innerText(), /另一个项目/);
  await button(dialog, "确认解除关联").click();
  await second.waitFor({ state: "hidden" });
  assert.equal(await links.count(), 1);
  const retained = (await state(page)).tasks.find(task => task.id === first.id);
  assert.equal(retained.captureLinks, undefined);
  assert.equal(retained.notes, combined.notes);
  assert.deepEqual([retained.captureKey, retained.captureStamp, retained.attention, retained.reportedFiles],
    [first.captureKey, first.captureStamp, first.attention, first.reportedFiles]);
  await page.keyboard.press("Escape");
  await links.waitFor({ state: "hidden" });
}
