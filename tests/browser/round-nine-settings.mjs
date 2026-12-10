import assert from "node:assert/strict";

// Actual entry points, a temporary local board and browser-only preferences.
// A single fixture-only 503 is held to exercise the pending/failed navigation.
export async function verifySettingsExitReview(page, fixture, language = "zh") {
  const en = language === "en";
  const s = en ? { open: "Settings", more: "More board actions", title: "Board settings", review: "Unsaved settings",
    maintenance: "Open Maintenance", saveGo: "Save and open Maintenance", discardGo: "Discard and open Maintenance",
    close: "Cancel", save: "Save settings", keep: "Keep editing", period: "Active period", display: "Display and entry points",
    launcher: "Persistent floating launcher", model: "Change model", picker: "Select model", discard: "Discard and close" }
    : { open: "设置", more: "更多看板操作", title: "看板设置", review: "有未保存的设置", maintenance: "查看维护",
      saveGo: "保存并前往维护", discardGo: "放弃修改并前往维护", close: "取消", save: "保存设置", keep: "继续编辑",
      period: "活跃周期", display: "显示与入口", launcher: "常驻悬浮入口", model: "切换模型", picker: "选择模型", discard: "放弃修改并关闭" };
  const form = page.getByRole("dialog", { name: s.title, exact: true });
  const review = page.getByRole("dialog", { name: s.review, exact: true });
  const button = (where, name) => where.getByRole("button", { name, exact: true });
  const open = async () => {
    const direct = button(page, s.open), more = button(page, s.more);
    await direct.or(more).first().waitFor();
    if (await direct.isVisible()) await direct.click();
    else { await more.click(); await page.getByRole("menuitem", { name: s.open, exact: true }).click(); }
    await form.waitFor();
  };
  const launcher = form.getByRole("switch", { name: s.launcher, exact: true });
  const display = form.locator("details > summary").filter({ hasText: s.display });
  const initialDays = fixture.readState().settings.initialDays, days = initialDays === 7 ? 30 : 7;
  const daysButton = button(form.getByRole("group", { name: s.period, exact: true }), en ? "Last " + days + " days" : "最近 " + days + " 天");
  const preference = () => page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem("dsh-super-kanban:prefs") || "{}"); return saved.floatEnabled ?? true;
  });
  const focused = l => l.evaluate(n => document.activeElement === n);
  const writes = [], received = Promise.withResolvers(), proceed = Promise.withResolvers();
  const commandPath = "**/super-kanban/api/command";
  const handler = async route => {
    const data = route.request().postDataJSON();
    if (data.op === "settings.update") {
      writes.push(data.payload);
      if (writes.length === 1) {
        received.resolve(); await proceed.promise;
        await route.fulfill({ status: 503, json: { ok: false, error: "fixture-busy", message: "temporary fixture error" } });
        return;
      }
    }
    await route.continue();
  };
  await page.route(commandPath, handler);
  try {
    await page.goto(fixture.url + "/?lang=" + language);
    await open(); await display.click();
    const before = await preference();
    await launcher.click();
    await page.keyboard.press("Escape");
    assert.ok(await focused(button(review, s.keep)));
    await page.keyboard.press("Escape");
    assert.ok(await focused(launcher)); assert.equal(await launcher.getAttribute("aria-checked"), String(!before));
    await launcher.click(); await button(form, s.close).click();
    await form.waitFor({ state: "hidden" }); assert.equal(await review.count(), 0);
    assert.deepEqual(writes, []); assert.equal(await preference(), before);

    await open(); await daysButton.click(); await display.click(); await launcher.click();
    const external = await page.request.post(fixture.url + "/super-kanban/api/command", {
      headers: { Origin: fixture.url }, data: { op: "settings.update", payload: { patch: { dailyAiCallLimit: 260 } } },
    });
    assert.ok(external.ok());
    await button(form, s.maintenance).click();
    await review.waitFor(); assert.ok(await focused(button(review, s.keep))); assert.deepEqual(writes, []);
    assert.ok(await review.evaluate(el => [...el.querySelectorAll("button")].filter(b => b.getClientRects().length).every(b => {
      const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
    })), "the three exit choices must remain reachable on a small screen");
    await button(review, s.saveGo).click(); await received.promise;
    assert.ok(await button(review, s.keep).isDisabled()); assert.ok(await button(review, s.discardGo).isDisabled());
    await page.keyboard.press("Escape"); assert.ok(await review.isVisible());
    assert.equal(await preference(), before); assert.equal(fixture.readState().settings.initialDays, initialDays);
    proceed.resolve(); await review.getByRole("alert").filter({ hasText: "temporary fixture error" }).waitFor();
    assert.equal(await page.locator(".sk-maintenance").count(), 0);
    await button(review, s.keep).click(); assert.ok(await focused(button(form, s.maintenance)));
    assert.equal(await daysButton.getAttribute("aria-pressed"), "true");
    assert.equal(await launcher.getAttribute("aria-checked"), String(!before));
    await button(form, s.maintenance).click(); await button(review, s.saveGo).click();
    await page.locator(".sk-maintenance").waitFor();
    assert.deepEqual(writes, Array(2).fill({ patch: { initialDays: days }, workspaceChanges: [], expectedFields: { initialDays } }));
    assert.equal(fixture.readState().settings.initialDays, days);
    assert.equal(fixture.readState().settings.dailyAiCallLimit, 260);
    assert.equal(await preference(), !before);

    // Nested model picker has its own commit path: simply opening it is not a settings edit.
    await open(); await button(form, s.model).click();
    await page.getByRole("dialog", { name: s.picker }).waitFor();
    await page.keyboard.press("Escape"); await form.waitFor(); await button(form, s.maintenance).click();
    await form.waitFor({ state: "hidden" }); assert.equal(await review.count(), 0);

    await open(); await display.click(); await launcher.click();
    await page.locator(".sk-modal-mask").last().click({ position: { x: 2, y: 2 } });
    await button(review, s.discard).click(); await review.waitFor({ state: "hidden" });
    assert.equal(await preference(), !before); assert.equal(writes.length, 2);
    // Original Save button still applies a local-only preference without writing to the host.
    await open(); await display.click(); await launcher.click(); await button(form, s.save).click();
    await form.waitFor({ state: "hidden" }); assert.equal(await preference(), before); assert.equal(writes.length, 2);
  } finally {
    proceed.resolve();
    await page.unroute(commandPath, handler);
  }
}
