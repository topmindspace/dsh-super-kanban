import assert from "node:assert/strict";

// Dedicated opt-in fixture, 80 synthetic tasks with 12 real stored artifacts each.
export async function verifyArtifactPages(page, fixture) {
  const expected = fixture.readState().tasks.flatMap(t => t.artifacts || []);
  assert.equal(expected.length, 960);
  await page.setViewportSize({ width: 1320, height: 900 });
  await page.goto(fixture.url);
  await page.locator("[data-sk-board-views] select").selectOption("artifacts");
  const rows = page.locator(".sk-artifact-row"), names = rows.locator(".sk-artifact-name");
  const nav = page.getByRole("navigation", { name: "交付文件分页" });
  const next = nav.getByRole("button", { name: "交付文件下一页", exact: true });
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
  const manifest = page.locator(".sk-delivery-sheet");
  const query = page.getByRole("searchbox", { name: "搜索文件、引用、路径或任务" });
  assert.equal(await page.getByRole("textbox", { name: "搜索任务、会话或标签" }).count(), 0);
  const category = page.getByRole("combobox", { name: "文件类别" });
  await manifest.locator("summary").click();
  const firstPage = await manifest.getByRole("textbox").inputValue();
  assert.equal(firstPage.split("\n").length, 50);
  assert.match(firstPage, /sample-049-00.md/);
  assert.doesNotMatch(firstPage, /sample-050-00.md/);
  await category.selectOption("changes");
  await shown("1–50 / 880");
  assert.equal(await manifest.getByRole("textbox").isVisible(), false, "the previous list closes after changing scope");
  await query.fill("OUTPUTS/saMPle-079 .txt");
  assert.equal(await rows.count(), 8);
  await types.getByRole("button", { name: "全部类型（8）", exact: true }).waitFor();
  await manifest.locator("summary").click();
  const filtered = await manifest.getByRole("textbox").inputValue();
  assert.equal(filtered.split("\n").length, 8);
  assert.ok(filtered.split("\n").every(line => line.includes("Artifact sample 079")));
  await category.selectOption("deliverable");
  assert.equal(await rows.count(), 0);
  await page.getByText("没有匹配的文件或引用", { exact: true }).waitFor();
  assert.ok(await query.isEditable());
  await page.getByRole("button", { name: "清除文件筛选" }).click();
  assert.equal(await query.inputValue(), "");
  assert.ok(await query.evaluate(el => document.activeElement === el));
  await shown("1–50 / 960");
  for (let i = 1; i < 19; i++) await next.click();
  await next.focus(); await page.keyboard.press("Enter");
  await shown("951–960 / 960");
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "交付文件上一页");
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
  const search = query;
  await search.fill("art-07"); // IDs 070–079; a bare 07 also matches file 07 on every card.
  await types.getByRole("button", { name: "全部类型（120）", exact: true }).waitFor();
  assert.equal(await rows.count(), 40); assert.equal(await nav.count(), 0);
  await search.fill(""); await shown("1–50 / 316");
  await search.fill("sample"); await next.click(); await shown("51–100 / 316");
  await page.locator('[data-sk-view="board"]').click();
  await page.locator("[data-sk-board-views] select").selectOption("artifacts");
  await shown("51–100 / 316");
  assert.equal(await search.inputValue(), "sample");
  // These legacy rows intentionally lack creation timestamps. Their
  // version notes are usable, file-copy requests would be unverifiable.
  await rows.first().locator(".sk-version-open").click();
  const review = page.locator(".sk-delivery-review");
  await review.getByLabel("版本说明", { exact: true }).fill("First legacy draft");
  await review.getByRole("button", { name: "登记版本", exact: true }).click();
  await review.getByText(/旧任务缺少创建或更新时间/).waitFor();
  assert.equal(await review.locator(".sk-archive-attach").count(), 0);
  assert.equal(await review.getByText(/归档请求无效/).count(), 0);
  await page.keyboard.press("Escape");
  await shown("51–100 / 316");

  await page.setViewportSize({ width: 390, height: 740 });
  await page.goto(fixture.url + "/?lang=en");
  const en = page.getByRole("navigation", { name: "Deliverables pagination", exact: true });
  await en.getByText("1–50 / 948", { exact: true }).waitFor();
  await manifest.locator("summary").click();
  const overflow = await page.locator(".sk-delivery-controls,.sk-delivery-sheet,.sk-artifact-row,.sk-deliveries")
    .evaluateAll(elements => elements.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
  assert.deepEqual(overflow, []);
  await manifest.locator("summary").click();
  const forward = en.getByRole("button", { name: "Deliverables next page", exact: true });
  await forward.scrollIntoViewIfNeeded();
  assert.ok(await forward.evaluate(el => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; }));
  await forward.focus(); await page.keyboard.press("Space");
  await en.getByText("51–100 / 948", { exact: true }).waitFor(); assert.equal(await rows.count(), 50);
  return { total: expected.length, mounted: 50, rowElements: nodes };
}
