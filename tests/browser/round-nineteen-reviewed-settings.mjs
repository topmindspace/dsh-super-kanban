import assert from "node:assert/strict";
import { buttonTab } from "./fixture.mjs";

// User-initiated commands operate only on startFixture's temporary local board.
export async function verifyReviewedSettingsAndIdeaClear(page, fixture) {
  const b = (root, name) => root.getByRole("button", { name, exact: true });
  const endpoint = fixture.url + "/super-kanban/api/command";
  const external = async (op, payload) => {
    const r = await page.request.post(endpoint, { headers: { Origin: fixture.url }, data: { op, payload } });
    assert.ok(r.ok(), await r.text()); return (await r.json()).data;
  };
  const ensureDone = async text => {
    const idea = await external("idea.add", { text });
    return external("idea.update", { id: idea.id, expectedUpdatedAt: idea.updatedAt, done: true });
  };
  const done = await ensureDone("Reviewed first"), later = await ensureDone("Reviewed second");
  await page.goto(fixture.url); await page.locator(".sk-idea-trigger").click();
  const pad = page.locator(".sk-idea-pad"), arm = b(pad, "清空已完成灵感");
  const confirm = n => b(pad, "确认清理（" + n + "）");
  await b(pad, "查看已完成（2）").click(); const sent = [];
  const monitor = r => { if (r.method() === "POST" && r.url() === endpoint) sent.push(r.postDataJSON()); };
  page.on("request", monitor);
  const has = id => fixture.readState().ideas.some(i => i.id === id);
  try {
    await arm.dblclick();
    assert.equal(sent.filter(r => r.op === "idea.clearDone").length, 0);
    if (await confirm(2).isVisible()) await page.keyboard.press("Escape");
    await arm.focus(); await page.keyboard.down("Enter"); await confirm(2).waitFor();
    try { await page.keyboard.down("Enter"); } finally { await page.keyboard.up("Enter"); }
    assert.ok(has(done.id) && has(later.id)); assert.equal(sent.length, 0);
    await page.keyboard.press(buttonTab(page)); assert.ok(await b(pad, "取消").evaluate(el => el === document.activeElement));
    await page.keyboard.press("Enter"); await arm.waitFor();
    assert.ok(await arm.evaluate(el => el === document.activeElement));
    await arm.click(); await external("idea.update", { id: done.id, text: "Changed in another window", expectedUpdatedAt: done.updatedAt });
    await pad.getByRole("status").filter({ hasText: "删除确认已取消" }).waitFor();
    assert.ok(has(done.id)); assert.equal(await confirm(2).count(), 0);
    await arm.click(); await confirm(2).waitFor();
    const after = await ensureDone("Subsequent completion");
    await pad.getByText("已完成（3）", { exact: true }).waitFor();
    await confirm(2).press("Enter"); await pad.getByText("已完成（1）", { exact: true }).waitFor();
    assert.deepEqual(fixture.readState().ideas.map(i => i.id), [after.id]);
    assert.equal(sent.filter(r => r.op === "idea.clearDone").length, 1);
    await page.keyboard.press("Escape"); await pad.waitFor({ state: "hidden" });

    const baseDays = fixture.readState().settings.initialDays, choose = baseDays === 30 ? 7 : 30;
    const other = [90,180,365].find(n => n !== choose && n !== baseDays);
    const direct = b(page, "设置"), more = b(page, "更多看板操作");
    await direct.or(more).first().waitFor();
    if (await direct.isVisible()) await direct.click();
    else { await more.click(); await page.getByRole("menuitem", { name: "设置", exact: true }).click(); }
    const form = page.getByRole("dialog", { name: "看板设置", exact: true });
    const period = form.getByRole("combobox", { name: "近期任务范围", exact: true });
    await period.selectOption(String(choose));
    const command = "**/super-kanban/api/command";
    let raced = false;
    const handler = async route => {
      if (!raced && route.request().postDataJSON()?.op === "settings.update") {
        raced = true;
        await external("settings.update", { patch: { initialDays: other, dailyAiCallLimit: 25 } });
      }
      await route.continue();
    };
    await page.route(command, handler);
    try {
      const [race] = await Promise.all([page.waitForResponse(r => r.url() === endpoint && r.request().postDataJSON()?.op === "settings.update"),
        b(form, "保存设置").click()]);
      assert.equal(race.status(),409);
    } finally { await page.unroute(command, handler); }
    await b(form, "保留我的修改").waitFor(); assert.ok(await b(form, "保存设置").isDisabled());
    assert.equal(fixture.readState().settings.initialDays, other);
    assert.equal(await period.inputValue(), String(choose), "keep local draft after the raced write");
    await b(form, "采用当前设置").click();
    assert.equal(await period.inputValue(), String(other));
    await period.selectOption(String(choose));
    await external("settings.update", { patch: { initialDays: baseDays } });
    await b(form, "保留我的修改").waitFor(); await b(form, "保留我的修改").click();
    assert.equal(fixture.readState().settings.initialDays, baseDays, "review alone never issues a write");
    await b(form, "保存设置").click(); await form.waitFor({ state: "hidden" });
    assert.equal(fixture.readState().settings.initialDays, choose); assert.equal(fixture.readState().settings.dailyAiCallLimit, 25);
    const writes = sent.filter(r => r.op === "settings.update").map(r => r.payload);
    assert.deepEqual(writes.map(w => w.expectedFields), [{ initialDays: baseDays }, { initialDays: baseDays }]);
  } finally { page.off("request", monitor); }
}
