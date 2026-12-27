import assert from "node:assert/strict";

// The fixture supplies the two-line answer. No live model or third-party
// history is involved. Exercise the actual API, not mocked task responses.
export async function verifyPersonalTasks(page, url, language) {
  const zh = language === "zh";
  await page.setViewportSize({ width: zh ? 320 : 390, height: 720 });
  await page.goto(url + "/?lang=" + language);
  const box = page.locator(".sk-personal-capture");
  const title = box.locator("input"), save = box.locator(".sk-capture-line .primary");
  const row = page.locator(".sk-today-focus-row").filter({ hasText: "Book a hotel" });
  const focus = page.locator(".sk-focus-item").filter({ hasText: "Book a hotel" });
  const tooWide = () => page.locator(".sk-today-view,.sk-personal-capture,.sk-capture-plan,.sk-focus-item,.sk-today-focus-row")
    .evaluateAll(nodes => nodes.some(el => el.scrollWidth > el.clientWidth + 1));
  await title.fill("Book a hotel");
  await title.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
  assert.equal(await save.isEnabled(), true);
  await title.press("Enter");
  await row.locator(".sk-today-pick").click();
  await focus.waitFor();
  assert.equal(await tooWide(), false);
  assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes("Book a hotel")), false);
  await page.reload();
  await focus.waitFor();
  await focus.locator(".sk-simple-done").click();
  await page.getByRole("button", { name: zh ? "撤销" : "Undo", exact: true }).click();
  await row.locator(".sk-simple-done").waitFor();
  await title.fill("Organize a reading club");
  await box.locator(".sk-capture-line .sk-text").click();
  await box.locator(".sk-capture-plan .sk-btn").click();
  const prompt = await box.locator("pre").innerText();
  assert.ok(prompt.includes("Organize a reading club"));
  assert.ok(!prompt.includes("Book a hotel"));
  assert.equal(await tooWide(), false);
  await box.locator(".sk-capture-plan .primary").click();
  await box.locator('[role="status"]').waitFor();
  const steps = box.locator("textarea");
  assert.equal(await steps.inputValue(), "Reserve a room\nNotify readers");
  await steps.fill("Reserve a room\nReserve a room.");
  assert.equal(await save.isDisabled(), true);
  await steps.fill("Reserve a room\nNotify readers by email");
  await save.click();
  const plan = page.locator(".sk-today-focus-row").filter({ hasText: "Organize a reading club" });
  await plan.waitFor();
  assert.equal(await plan.locator(".sk-simple-done").count(), 0);
  assert.equal(await tooWide(), false);
  await plan.locator(".sk-today-row").click();
  await page.locator(".sk-drawer").getByText("Notify readers by email", { exact: true }).first().waitFor();
  const board = (await (await page.request.get(url + "/super-kanban/api/state")).json());
  assert.equal(board.tasks.length, 2);
  assert.equal(board.tasks.find(card => card.title === "Book a hotel").status, "backlog");
  assert.deepEqual(board.tasks.find(card => card.title === "Organize a reading club").subtasks.map(item => item.text),
    ["Reserve a room", "Notify readers by email"]);
}

// Collapsed steps are a draft, not permission to submit a hidden checklist.
export async function verifyCaptureReview(page, url, language) {
  const box = page.locator(".sk-personal-capture");
  const title = box.locator(".sk-capture-line input"), steps = box.locator("textarea");
  const toggle = box.locator(".sk-capture-line .sk-text"), save = box.locator(".sk-capture-line .primary");
  await page.setViewportSize({ width: 420, height: 720 });
  await page.goto(url + "/?lang=" + language);
  await title.fill("Review the short list");
  await toggle.press("Enter");
  await steps.fill("Check dates\nCheck dates.");
  await toggle.press("Enter");
  await title.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
  assert.equal(await steps.count(), 0);
  await title.press("Enter");
  await box.locator("textarea:focus").waitFor();
  assert.ok(await save.isDisabled());
  assert.equal(await steps.inputValue(), "Check dates\nCheck dates.");
  await steps.fill("Check dates\nReview scope");
  await steps.press("Escape");
  await title.and(page.locator(":focus")).waitFor();
  assert.equal(await steps.count(), 0);
  const [a, b] = await Promise.all([toggle.boundingBox(), save.boundingBox()]);
  assert.ok(Math.abs(a.y - b.y) < 4, "step review and save must stay on the same row at 420 px");
  await title.press("Enter");
  await box.locator("textarea:focus").waitFor();
  assert.equal(await steps.inputValue(), "Check dates\nReview scope");
  const read = async () => (await (await page.request.get(url + "/super-kanban/api/state")).json()).tasks;
  assert.equal((await read()).length, 0);
  await save.press("Enter");
  await page.locator(".sk-today-row").first().waitFor();
  const tasks = await read();
  assert.deepEqual(tasks.map(task => task.subtasks.map(step => step.text)), [["Check dates", "Review scope"]]);
}
