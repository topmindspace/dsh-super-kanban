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
  await page.locator("[data-sk-board-views] select").selectOption("timeline");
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

  const snapshot = fixture.readState();
  const backup = { state: { ...snapshot, tasks: Array.from({ length: 3 }, (_, i) => ({
    ...a, id: "t_history_" + i, title: "Trail QA history " + i, history: Array.from({ length: 20 }, (_, j) => ({
      at: new Date(Date.now() - (i * 20 + 20 - j) * 1000).toISOString(), kind: "edit", by: "user",
      note: i === 0 && j === 19 ? "Unique caption" : "Repeated",
    })),
  })) } };
  const restore = async backup => send("backup.restore", { backup, ...await send("backup.preview", { backup }) });
  await restore(backup);
  const records = page.locator(".sk-timeline");
  const local = records.getByRole("searchbox");
  await local.waitFor();
  await records.getByRole("button", { name: "下一页" }).last().click();
  assert.equal(await links.count(), 20);
  await local.fill("unique caption");
  assert.equal(await links.count(), 1);
  await links.first().click(); await drawer.waitFor();
  await back.click(); await drawer.waitFor({ state: "hidden" });
  assert.equal(await local.inputValue(), "unique caption");
  await records.getByRole("button", { name: "清除搜索" }).click();
  assert.equal(await links.count(), 20);
  await restore({ state: snapshot });
  await card(c.id).first().waitFor();

  // Manual tasks stay in the board's recent bucket forever, but their old events belong in history.
  await page.clock.setFixedTime(new Date(Date.now() + 400 * 86400_000));
  await page.reload();
  await page.getByRole("combobox", { name: "任务时间范围", exact: true }).selectOption("history");
  await card(c.id).first().click(); await heading(c.title).waitFor();
  await next.click(); await heading(a.title).waitFor();
  assert.ok(await next.isDisabled());
}
