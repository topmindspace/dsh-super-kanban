import assert from "node:assert/strict";

// Only local fixture commands are used; the browser clock moves for the historical-events case.
export async function verifyTimelineDrawerOrder(page, fixture) {
  const endpoint = fixture.url + "/super-kanban/api/command";
  const send = async (op, payload) => {
    const response = await page.request.post(endpoint, { headers: { Origin: fixture.url }, data: { op, payload } });
    assert.ok(response.ok(), await response.text());
    return (await response.json()).data;
  };
  const create = (title, priority) => send("task.create", { title, priority });
  const a = await create("Trail QA oldest P0", "P0");
  const b = await create("Trail QA middle P1", "P1");
  await create("Invisible other project", "P1");
  const c = await create("Trail QA newest P2", "P2");
  await send("task.move", { id: c.id, status: "in_progress", expectedUpdatedAt: c.updatedAt });

  await page.setViewportSize({ width: 1320, height: 900 });
  await page.goto(fixture.url);
  await page.getByRole("button", { name: "时间线", exact: true }).click();
  const search = page.getByRole("textbox", { name: "搜索任务、会话或标签" });
  await search.fill("Trail QA");
  const links = page.locator(".sk-timeline-task");
  const card = (id) => page.locator('.sk-timeline-task[data-task-id="' + id + '"]');
  const drawer = page.locator(".sk-drawer");
  const heading = name => drawer.getByRole("heading", { name, exact: true });
  const previous = drawer.getByRole("button", { name: "上一项任务", exact: true });
  const next = drawer.getByRole("button", { name: "下一项任务", exact: true });
  const back = drawer.getByRole("button", { name: "关闭任务详情", exact: true });
  await card(c.id).first().waitFor();
  const ids = await links.evaluateAll(nodes => nodes.map(n => n.dataset.taskId));
  assert.deepEqual([...new Set(ids)], [c.id, b.id, a.id]);
  assert.ok(ids.filter(id => id === c.id).length >= 2);
  await card(c.id).nth(1).click();
  await heading(c.title).waitFor();
  assert.ok(await previous.isDisabled());
  await next.click(); await heading(b.title).waitFor();
  await back.focus(); await page.keyboard.press("Alt+ArrowUp"); await heading(c.title).waitFor();

  // This mid-read archive must be skipped, not replaced by another task outside the search.
  await send("task.archive", { id: b.id, archived: true, expectedUpdatedAt: b.updatedAt });
  await card(b.id).first().waitFor({ state: "detached" });
  await next.click(); await heading(a.title).waitFor();
  assert.ok(await next.isDisabled());
  await back.click(); await drawer.waitFor({ state: "hidden" });
  assert.equal(await search.inputValue(), "Trail QA");

  // Manual tasks stay in the board's recent bucket forever, but their old events belong in history.
  await page.clock.setFixedTime(new Date(Date.now() + 400 * 86400_000));
  await page.reload();
  await page.getByRole("combobox", { name: "任务时间范围", exact: true }).selectOption("history");
  await card(c.id).first().click(); await heading(c.title).waitFor();
  await next.click(); await heading(a.title).waitFor();
  assert.ok(await next.isDisabled());
}
