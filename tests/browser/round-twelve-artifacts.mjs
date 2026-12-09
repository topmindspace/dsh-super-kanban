import assert from "node:assert/strict";

// Dedicated opt-in fixture, 80 synthetic tasks with 12 real stored artifacts each.
export async function verifyArtifactPages(page, fixture) {
  const expected = fixture.readState().tasks.flatMap(t => t.artifacts || []);
  assert.equal(expected.length, 960);
  await page.setViewportSize({ width: 1320, height: 900 });
  await page.goto(fixture.url);
  await page.getByRole("button", { name: "产出", exact: true }).click();
  const rows = page.locator(".sk-artifact-row"), names = rows.locator(".sk-artifact-name");
  const nav = page.getByRole("navigation", { name: "产出分页" });
  const next = nav.getByRole("button", { name: "产出下一页", exact: true });
  const types = page.getByRole("group", { name: "文件类型", exact: true });
  const shown = text => nav.getByText(text, { exact: true }).waitFor();
  await shown("1–50 / 960");
  assert.equal(await rows.count(), 50);
  const nodes = await rows.evaluateAll(list => list.reduce((n, row) => n + 1 + row.querySelectorAll("*").length, 0));
  assert.ok(nodes <= 1000, "only the current page should mount row controls");
  assert.equal(await page.getByRole("button", { name: "来源任务", exact: true }).count(), 50);
  await types.getByRole("button", { name: "全部类型（960）", exact: true }).waitFor();
  assert.equal(await names.first().innerText(), "sample-000-00.md");
  assert.ok((await names.allTextContents()).every(n => n.endsWith("-00.md")), "deliverables keep their global priority");
  for (let i = 1; i < 19; i++) await next.click();
  await next.focus(); await page.keyboard.press("Enter");
  await shown("951–960 / 960");
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "产出上一页");
  assert.equal(await rows.count(), 10); assert.equal(await names.last().innerText(), "sample-079-11.txt");
  await rows.last().getByRole("button", { name: "来源任务", exact: true }).click();
  const drawer = page.locator(".sk-drawer");
  await drawer.getByRole("heading", { name: "Artifact sample 079", exact: true }).waitFor();
  await drawer.getByRole("button", { name: "关闭任务详情", exact: true }).click();
  await shown("951–960 / 960");

  // A separate synthetic client archives a task. Lose the final page, not the remaining 948 rows.
  const first = fixture.readState().tasks.find(t => t.id === "art-000");
  const res = await page.request.post(fixture.url + "/super-kanban/api/command", { headers: { Origin: fixture.url },
    data: { op: "task.archive", payload: { id: first.id, archived: true, expectedUpdatedAt: first.updatedAt } } });
  assert.ok(res.ok(), await res.text());
  await shown("901–948 / 948"); assert.equal(await rows.count(), 48);
  await types.getByRole("button", { name: ".md（316）", exact: true }).click();
  await shown("1–50 / 316"); await next.click(); await shown("51–100 / 316");
  assert.ok((await names.allTextContents()).every(n => n.endsWith(".md")));
  const search = page.getByRole("textbox", { name: "搜索任务、会话或标签" });
  await search.fill("art-07"); // IDs 070–079; a bare 07 also matches file 07 on every card.
  await types.getByRole("button", { name: "全部类型（120）", exact: true }).waitFor();
  assert.equal(await rows.count(), 40); assert.equal(await nav.count(), 0);
  await search.fill(""); await shown("1–50 / 316");

  await page.setViewportSize({ width: 390, height: 740 });
  await page.goto(fixture.url + "/?lang=en");
  const en = page.getByRole("navigation", { name: "Deliverables pagination", exact: true });
  await en.getByText("1–50 / 948", { exact: true }).waitFor();
  const forward = en.getByRole("button", { name: "Deliverables next page", exact: true });
  await forward.scrollIntoViewIfNeeded();
  assert.ok(await forward.evaluate(el => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; }));
  await forward.focus(); await page.keyboard.press("Space");
  await en.getByText("51–100 / 948", { exact: true }).waitFor(); assert.equal(await rows.count(), 50);
  return { total: expected.length, mounted: 50, rowElements: nodes };
}
