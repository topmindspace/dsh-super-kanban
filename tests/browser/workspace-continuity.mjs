// Shared by the DSH harness and the packaged Mini App, using synthetic cards.
import assert from "node:assert/strict";
import { verifyIncompleteDate } from "./reviewed-inputs.mjs";
import { join } from "node:path";
import en from "../../locales/en.mjs";

function helpers(lang, captures) {
  const t = (label, n) => (lang === "en" ? en[label] : label).replace("{0}", n);
  const button = (root, key, n) => root.getByRole("button", { name: t(key, n), exact: true });
  const fits = async element => {
    const overflow = await element.locator(".sk-modal-body,.sk-modal-foot,.sk-brief-body,.sk-brief-row,.sk-brief-bar")
      .evaluateAll(nodes => nodes.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(overflow, []);
  };
  const shot = async (element, name) => {
    if (captures) await element.screenshot({ path: join(captures, name + ".png") });
  };
  return { t, button, fits, shot };
}

export async function verifyMemory(page, lang, captures, updateSource) {
  const { t, button, fits, shot } = helpers(lang, captures);
  const memory = page.locator(".sk-memory");
  const text = lang === "en" ? "Check both mobile layouts before delivery" : "交付前先复核两种移动端布局";
  await page.locator(".sk-project-memory").click();
  await button(memory, "新增记忆").click();
  const source = memory.getByLabel(t("来源任务"), { exact: true });
  await source.selectOption({ index: 1 });
  const note = memory.getByLabel(t("记忆内容"), { exact: true });
  assert.ok((await note.inputValue()).trim());
  await note.fill(text);
  await fits(memory);
  await button(memory, "保存记忆").click();
  await memory.getByText(text, { exact: true }).waitFor();
  const sourceRow = memory.locator(".sk-memory-item").filter({ hasText: text });
  if (updateSource) {
    await sourceRow.getByRole("checkbox").check();
    await button(memory, "预览交接摘要（{0}）", 1).click();
    await memory.locator(".sk-memory-preview").waitFor();
    await updateSource();
    const changed = memory.locator('[data-state="changed"]');
    await changed.waitFor({ timeout: 20000 });
    assert.equal(await memory.locator(".sk-memory-preview").count(), 0);
    assert.equal(await changed.getByRole("checkbox").isChecked(), false);
    assert.ok(await changed.getByRole("checkbox").isDisabled());
    await button(changed, "核对更新").click();
    await button(memory, "填入此建议").click();
    assert.equal(await note.inputValue(), "Retain both layouts.");
    await button(memory, "还原原文").click();
    assert.equal(await note.inputValue(), text);
    await fits(memory);
    const save = button(memory, "确认有效并保存");
    if (lang === "zh") {
      // A superseded board read can still leave the previous revision on
      // screen. Hold that snapshot until the modal offers a safe way out.
      const endpoint = new URL("/super-kanban/api/state", page.url());
      const previous = await (await page.request.get(endpoint.href)).json();
      const state = /\/super-kanban\/api\/state(?:\?.*)?$/;
      const stale = route => route.fulfill({ json: previous });
      await page.route(state, stale);
      try {
        await save.click();
        await memory.getByRole("button", { name: t("刷新看板"), disabled: false, exact: true }).waitFor();
        assert.equal(await sourceRow.count(), 0);
        assert.ok(await button(memory, "关闭").isEnabled());
      } finally { await page.unroute(state, stale); }
    } else await save.click();
    // The old and reviewed rows have identical text.
    await memory.locator('.sk-memory-item[data-state="active"]').filter({ hasText: text }).waitFor();
  }
  await button(sourceRow, "停用").click();
  await button(memory, "确认停用").click();
  await memory.locator('[data-state="disabled"]').waitFor();
  assert.ok(await sourceRow.getByRole("checkbox").isDisabled());
  await button(sourceRow, "核对并恢复").click();
  await button(memory, "确认有效并保存").click();
  await memory.locator('[data-state="active"]').waitFor();
  await button(memory, "新增记忆").click();
  await note.fill("private-local-only");
  const expiry = memory.getByLabel(t("记忆有效期"), { exact: true });
  await expiry.fill("2000-01-01");
  await button(memory, "保存记忆").click();
  const expired = memory.locator('[data-state="expired"]');
  await expired.getByText("private-local-only", { exact: true }).waitFor();
  const filter = memory.getByLabel(t("记忆状态"));
  await filter.selectOption("expired");
  assert.equal(await sourceRow.count(), 0);
  assert.ok(await expired.getByRole("checkbox").isDisabled());
  await button(expired, "核对更新").click();
  assert.ok(await button(memory, "确认有效并保存").isDisabled());
  await verifyIncompleteDate(page, expiry, () => button(memory, "确认有效并保存").click());
  await expiry.fill("");
  await button(memory, "确认有效并保存").click();
  await memory.locator('[data-state="active"]').getByText("private-local-only", { exact: true }).waitFor();
  assert.equal(await memory.locator('[data-state="active"]').count(), 2);
  const selected = sourceRow.getByRole("checkbox");
  assert.equal(await selected.isChecked(), false);
  await selected.check();
  await fits(memory);
  await shot(memory, "memory");
  await button(memory, "预览交接摘要（{0}）", 1).click();
  const copy = await memory.locator(".sk-memory-preview").innerText();
  assert.ok(copy.includes(text));
  assert.doesNotMatch(copy, /private-local-only|taskId|createdAt/);
  await button(memory, "返回").click();
  await button(memory, "关闭").click();
  await memory.waitFor({ state: "hidden" });
}

export async function verifyBrief(page, lang, captures, writeSchedule = false) {
  const { fits, shot } = helpers(lang, captures);
  const root = page.locator(".sk-brief");
  await root.locator(":scope > summary").click();
  const dates = root.getByRole("combobox", { name: helpers(lang).t("简报日期") });
  await dates.waitFor({ state: "visible" });
  assert.equal(await dates.locator("option").count(), 7);
  await fits(root);
  await shot(root, "brief");
  const groups = root.locator(".sk-brief-project");
  const groupCount = await groups.count();
  if (writeSchedule || groupCount) {
    const first = groups.first();
    await first.locator("summary").click();
    await first.locator(".sk-brief-row").first().waitFor();
    await fits(root);
    await shot(root.locator(".sk-brief-projects"), "portfolio");
    await first.locator("summary").click();
    await first.locator(".sk-brief-row").first().waitFor({ state: "hidden" });
  }
  await root.locator(".sk-brief-copy summary").click();
  assert.doesNotMatch(await root.locator(".sk-brief-copy pre").innerText(), /private-local-only|poster\.png|proof\.pdf|taskId/);
  await dates.selectOption({ index: 1 });
  assert.equal(await root.locator(".sk-brief-copy pre:visible").count(), 0);
  await dates.selectOption({ index: 0 });
  assert.equal(await groups.count(), groupCount, "switching dates should not append stale groups");
  if (writeSchedule) {
    const { t, button } = helpers(lang);
    const schedule = root.locator(".sk-brief-schedule");
    await schedule.locator("summary").click();
    const enabled = schedule.getByLabel(t("每天自动生成"));
    const titles = schedule.getByLabel(t("包含任务标题"));
    const projects = schedule.getByLabel(t("包含项目名称"));
    await enabled.check();
    await schedule.getByLabel(t("生成时间")).fill("00:00");
    assert.equal(await titles.isChecked(), false);
    assert.equal(await projects.count(), 0);
    await titles.check();
    assert.equal(await projects.isChecked(), false);
    await projects.check();
    await titles.uncheck();
    assert.equal(await projects.count(), 0);
    await titles.check();
    assert.equal(await projects.isChecked(), false);
    await projects.check();
    await button(schedule, "保存定时设置").click();
    const report = schedule.locator(".sk-scheduled-report");
    await report.waitFor();
    assert.ok((await report.innerText()).includes(t("按项目汇总")));
    assert.doesNotMatch(await report.innerText(), /项目组编号仅在本份简报内有效|Group numbers apply only/);
    assert.doesNotMatch(await report.innerText(), /private-local-only|taskId|proof\.pdf|poster\.png/);
    await fits(root);
    await shot(schedule, "schedule");
    await button(schedule, "全部标为已读").click();
    await button(schedule, "全部标为已读").waitFor({ state: "hidden" });
    await enabled.uncheck();
    await button(schedule, "保存定时设置").click();
    await schedule.locator("summary").getByText(t("未启用"), { exact: true }).waitFor();
    await button(schedule, "清除简报历史").click();
    await button(schedule, "确认清除历史").click();
    await report.waitFor({ state: "hidden" });
    await schedule.locator("summary").click();
  }
  await root.locator(":scope > summary").click();
}

export async function verifyVersions(page, row, lang, captures) {
  const { t, button, fits, shot } = helpers(lang, captures);
  await row.locator(".sk-version-open").click();
  const panel = page.locator(".sk-delivery-review");
  const note = panel.getByLabel(t("版本说明"), { exact: true });
  const verdict = panel.getByLabel(t("验收备注"), { exact: true });
  await note.fill("导出第一版校样");
  await button(panel, "登记版本").click();
  await button(panel, "要求修改").click();
  assert.ok(await button(panel, "确认退修").isDisabled());
  await verdict.fill("补齐页边距");
  await button(panel, "确认退修").click();
  await panel.getByText("补齐页边距", { exact: true }).waitFor();
  await button(panel, "登记新版本").click();
  await note.fill("修订页边距，加入出血标记");
  await button(panel, "登记版本").click();
  await button(panel, "验收此版本").click();
  await verdict.fill("已核对第二版校样");
  await button(panel, "确认通过").click();
  await panel.getByText("已核对第二版校样", { exact: true }).waitFor();
  assert.equal(await panel.locator(".sk-version-list li").count(), 2);
  await fits(panel);
  await shot(panel, "versions");
  // Both verdicts predate the files. Neither upload can act as a new approval.
  await button(panel, "比较版本").click();
  await panel.getByText(t("可先对照版本说明与验收意见。两版都保存副本后可比较文件。"), { exact: true }).waitFor();
  await button(panel, "返回").click();
  const version = number => panel.locator('.sk-version-list li[data-version="' + number + '"]');
  const bytes = [Buffer.from("Header\nOld margin\nFooter\n"), Buffer.from("Header\nUpdated margin\nAdd bleed\nFooter\n")];
  const attach = async (number, file) => {
    await version(number).locator('input[type="file"]').setInputFiles(file);
    await panel.getByText(t("已有验收意见，保存副本不会自动验收所选文件。"), { exact: true }).waitFor();
    if (number === 1 && file.mimeType === "text/plain") {
      await button(panel, "取消").click();
      assert.equal(await version(number).locator(".sk-archive-download").count(), 0);
      await version(number).locator('input[type="file"]').setInputFiles(file);
    }
    await button(panel, "确认保存副本").click();
    await version(number).locator(".sk-archive-download").waitFor();
    await version(number).locator(".sk-archive-entry").getByText(t("已保存副本"), { exact: false }).waitFor();
    await version(number).getByText(file.name, { exact: true }).waitFor();
  };
  const remove = async number => {
    await version(number).locator(".sk-archive-remove").click();
    await button(panel, "确认移除").click();
    await version(number).locator(".sk-archive-attach").waitFor();
    await version(number).getByText(t("未保存副本"), { exact: true }).waitFor();
  };
  // Exercise both host CSPs and real browser decoders with synthetic UI
  // fixtures. No file from the user's machine is used during the test.
  const comparison = panel.locator(".sk-version-compare");
  const first = await version(1).screenshot({ type: "png" });
  const second = await version(2).screenshot({ type: "jpeg" });
  await attach(1, { name: "proof-v1.png", mimeType: "image/png", buffer: first });
  await attach(2, { name: "proof-v2.jpg", mimeType: "image/jpeg", buffer: second });
  await button(panel, "比较版本").click();
  await comparison.locator(".sk-compare-files").click();
  const images = comparison.locator(".sk-version-images img");
  await images.nth(1).waitFor();
  const labels = await images.evaluateAll(nodes => Promise.all(nodes.map(async img => {
    await img.decode();
    return img.naturalWidth && img.naturalHeight && img.alt;
  })));
  assert.deepEqual(labels, ["v1 · proof-v1.png", "v2 · proof-v2.jpg"]);
  await fits(panel);
  await shot(comparison.locator(".sk-version-images"), "images");
  await button(panel, "返回").click();
  await remove(1);
  await remove(2);
  for (const number of [1, 2]) {
    await attach(number, { name: "proof-v" + number + ".txt", mimeType: "text/plain", buffer: bytes[number - 1] });
  }
  await fits(panel);
  await shot(panel, "archive");
  await button(panel, "比较版本").click();
  const base = comparison.getByRole("combobox", { name: t("基准版本") });
  await comparison.locator(".sk-compare-files").click();
  const delta = comparison.locator(".sk-version-diff");
  await delta.waitFor();
  assert.equal(await delta.locator('[data-change="add"]').count(), 2);
  assert.equal(await delta.locator('[data-change="remove"]').count(), 1);
  assert.match(await delta.innerText(), /Updated margin/);
  assert.match(await delta.innerText(), /Footer/);
  await fits(panel);
  await shot(panel, "compare");
  await base.selectOption("1");
  assert.equal(await delta.count(), 0);
  await comparison.locator(".sk-compare-files").click();
  await delta.waitFor();
  assert.equal(await delta.locator('[data-change="remove"]').count(), 2);
  await button(panel, "返回").click();
  const ready = page.waitForEvent("download");
  await version(2).locator(".sk-archive-download").click();
  const download = await ready;
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  assert.deepEqual(Buffer.concat(chunks), bytes[1]);
  assert.equal(download.suggestedFilename(), "proof-v2.txt");
  await remove(1);
  assert.equal(await version(2).locator(".sk-archive-download").count(), 1);
  assert.equal(await panel.locator(".sk-version-list li").count(), 2);
  await button(panel, "关闭").click();
  await panel.waitFor({ state: "hidden" });
}
