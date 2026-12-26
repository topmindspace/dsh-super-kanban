import assert from "node:assert/strict";

// A bounded preview must remain useful when different projects use the
// same title. Check content and focus instead of imposing a timing budget.
export function seedLargeWorkbench(state) {
  const now = Date.now(), at = new Date(now).toISOString();
  state.projects = Array.from({ length: 200 }, (_, i) => ({
    id: "p_" + crypto.randomUUID(), name: "项目 " + String(i + 1).padStart(3, "0"), createdAt: at, archived: false,
  }));
  state.localSources = [];
  state.tasks = Array.from({ length: 5000 }, (_, i) => ({
    id: "t_" + crypto.randomUUID(), projectId: state.projects[i % 200].id,
    status: "done", origin: "manual", priority: "P2", updatedAt: at, createdAt: at, lastActivityAt: now,
    title: i < 4 ? "结项复核" : "资料 " + i,
  }));
}

export async function verifyLargeWorkbench(page, fixture) {
  const before = fixture.readState().tasks;
  assert.equal(before.length, 5000);
  await page.addInitScript(() => localStorage.setItem("dsh-super-kanban:view:page", "today"));
  const root = page.locator('[data-super-kanban="page"]');
  const fits = () => root.evaluate(node => node.scrollWidth <= node.clientWidth + 1);
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 820 });
    await page.goto(fixture.url + "/?lang=zh");
    await root.locator(".sk-today-view").waitFor();
    const find = async keyword => {
      if (width < 500) await root.locator(".sk-filter-wrap > button").click();
      const input = root.locator(".sk-search-v3 input:visible").first();
      await input.fill(keyword);
      await input.press("Enter");
    };
    await find("结项复核");
    const preview = root.locator(".sk-match-open");
    await preview.nth(2).waitFor();
    assert.equal(await preview.count(), 3);
    assert.match(await root.locator(".sk-show-matches").innerText(), /4/);
    assert.equal(new Set(await preview.locator("small").allTextContents()).size, 3);
    assert.ok(await fits());
    await preview.nth(1).press("Enter");
    await page.locator(".sk-drawer").waitFor();
    await page.keyboard.press("Escape");
    await preview.nth(1).and(page.locator(":focus")).waitFor();
    await root.locator(".sk-show-matches").press("Enter");
    await root.locator(".sk-task-row-main:focus").waitFor();
    assert.equal(await root.locator(".sk-task-row-main").count(), 4);
    assert.ok(await fits());
    await root.locator("[data-sk-view=today]").click();
    await find("资料 4999");
    await preview.filter({ hasText: "资料 4999" }).waitFor();
    assert.equal(await preview.count(), 1);
    await root.locator("[data-sk-view=projects]").click();
    await root.locator(".sk-project-card").first().waitFor();
    const rendered = await root.locator(".sk-project-card").count();
    assert.ok(rendered > 0 && rendered < 200);
    assert.ok(await fits());
    assert.deepEqual(fixture.readState().tasks, before);
  }
}
