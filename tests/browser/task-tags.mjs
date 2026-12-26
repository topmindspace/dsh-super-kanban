import assert from "node:assert/strict";
import english from "../../locales/en.mjs";

export async function verifyTaskTags(page, url, fixture, language) {
  const t = key => language === "en" ? english[key] : key;
  const button = (root, key) => root.getByRole("button", { name: t(key), exact: true });
  await page.goto(url + "/?lang=" + language);
  const card = page.locator('article[data-task-id="t_delivery"]');
  const read = () => fixture.readState().tasks.find(task => task.id === "t_delivery");
  const before = read();
  await card.locator(".sk-card-open").click();
  const drawer = page.locator(".sk-drawer");
  await button(drawer, "编辑").click();
  const tags = drawer.getByRole("textbox", { name: t("标签"), exact: true });
  await tags.fill("1\n2\n3\n4\n5");
  assert.ok(await button(drawer, "保存").isDisabled());
  await tags.fill("x".repeat(13));
  await tags.press("Control+Enter");
  assert.equal(await tags.getAttribute("aria-invalid"), "true");
  await tags.fill(" 挂起 \n长期\n挂起");
  // Send one Escape as soon as the saved editor disappears. A Playwright
  // round trip can otherwise miss the window before React's passive effects.
  await tags.evaluate(field => {
    const observer = new MutationObserver(() => {
      if (field.isConnected) return;
      observer.disconnect();
      document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Escape", bubbles: true, cancelable: true,
      }));
    });
    observer.observe(field.closest(".sk-drawer"), { childList: true, subtree: true });
  });
  await button(drawer, "保存").click();
  await tags.waitFor({ state: "hidden" });
  assert.deepEqual(read().tags, ["挂起", "长期"]);
  assert.ok(read().lockedFields.includes("tags"));
  assert.equal(read().status, before.status);
  await drawer.waitFor({ state: "hidden" });
  await card.locator(".sk-card-tags").getByText("挂起", { exact: true }).waitFor();
  const panel = page.getByRole("group", { name: t("筛选条件") });
  const hideTag = panel.getByRole("combobox", { name: t("选择要隐藏的标签") });
  await button(page, "筛选任务").click();
  await hideTag.selectOption("挂起");
  await hideTag.selectOption("长期");
  await card.waitFor({ state: "hidden" });
  await button(panel, "完成").click();
  const projects = button(page, language === "en" ? "项目总览" : "项目");
  if (await projects.isVisible()) await projects.click();
  else await page.getByRole("combobox", { name: t("更多视图") }).selectOption("projects");
  await page.locator(".sk-project-open").first().click();
  const peek = button(page, "只看已隐藏");
  await peek.waitFor();
  assert.equal(await card.count(), 0, "opening a project retains hidden tags");
  await peek.click();
  await card.waitFor();
  assert.equal(await page.locator("article[data-task-id]").count(), 1);
  await button(page, "返回常规任务").click();
  await card.waitFor({ state: "hidden" });
  await peek.click();
  await page.reload();
  await page.locator(".sk-active-filters .sk-filter-pill").filter({ hasText: "长期" }).waitFor();
  assert.equal(await card.count(), 0);
  await page.locator(".sk-active-filters .sk-filter-pill").filter({ hasText: "长期" }).click();
  await card.waitFor();
  await button(page, "新建任务").first().click();
  const form = page.getByRole("dialog", { name: t("新建任务"), exact: true });
  await form.locator(".sk-new-extras summary").click();
  const draftTags = form.getByRole("textbox", { name: t("标签"), exact: true });
  await draftTags.fill("a\nb\nc\nd\ne");
  await page.keyboard.press("Escape");
  await button(form, "继续编辑").click();
  await form.getByLabel(t("标题"), { exact: true }).fill("Tagged on creation");
  await draftTags.press("Control+Enter");
  assert.ok(await button(form, "创建任务").isDisabled());
  await draftTags.fill(" 定时\n定时\nWeekly");
  await button(form, "创建任务").click();
  await form.waitFor({ state: "hidden" });
  const created = fixture.readState().tasks.find(task => task.title === "Tagged on creation");
  assert.deepEqual(created.tags, ["定时", "Weekly"]);
  assert.ok(created.lockedFields.includes("tags"));
}
