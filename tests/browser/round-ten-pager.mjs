import assert from "node:assert/strict";

// A normal fixture has 54 pending cards: two pages with a real keyboard boundary at each end.
export async function verifyColumnPagerFocus(page, fixture) {
  const total = fixture.readState().tasks.filter(t => t.status === "backlog" && !t.archived).length;
  assert.ok(total > 30 && total <= 60, "this flow expects two pages of pending cards");
  for (const [language, width] of [["zh", 1320], ["en", 390]]) {
    const narrow = width < 700;
    await page.setViewportSize({ width, height: narrow ? 740 : 900 });
    await page.goto(fixture.url + "/?lang=" + language);
    if (narrow) await page.getByRole("tab", { name: /To do/ }).click();
    const names = language === "zh" ? ["待办", "待办分页", "待办上一页", "待办下一页"] :
      ["To do", "To do pagination", "To do previous page", "To do next page"];
    const nav = page.getByRole("navigation", { name: names[1], exact: true });
    const previous = nav.getByRole("button", { name: names[2], exact: true });
    const next = nav.getByRole("button", { name: names[3], exact: true });
    const region = narrow ? page.getByRole("tabpanel") : page.getByRole("region", { name: names[0], exact: true });
    const cards = region.locator("article[data-task-id]");
    const range = nav.locator('[aria-live="polite"]');
    const waitFocus = name => page.waitForFunction(label => document.activeElement?.getAttribute("aria-label") === label, name);
    await range.waitFor();
    assert.equal(await nav.getAttribute("class"), "sk-column-pager");
    assert.equal(await cards.count(), 30);
    const first = await cards.first().getAttribute("data-task-id");
    assert.equal(await range.innerText(), "1–30 / " + total);

    await next.focus(); await page.keyboard.press("Enter"); await waitFocus(names[2]);
    assert.equal(await range.innerText(), "31–" + total + " / " + total);
    assert.ok(await next.isDisabled()); assert.equal(await cards.count(), total - 30);
    assert.notEqual(await cards.first().getAttribute("data-task-id"), first);
    // No explicit focus() here: Space must navigate back through the automatically available action.
    await page.keyboard.press("Space"); await waitFocus(names[3]);
    assert.ok(await previous.isDisabled());
    assert.equal(await range.innerText(), "1–30 / " + total);
    assert.equal(await cards.first().getAttribute("data-task-id"), first);

    await next.click(); // Native mouse activation may focus the clicked or originating control, never force its opposite.
    assert.equal(await range.innerText(), "31–" + total + " / " + total);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.ok(!(await previous.evaluate(el => document.activeElement === el)));
  }
}
