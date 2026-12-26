import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

// Seed actual storage before opening the fixture. The aged automatic card
// intentionally falls outside both the default activity range and active tasks.
export function seedLongBoard(state, projectCount = 60, taskCount = 300) {
  const now = Date.now(), old = now - 100 * 86400000;
  state.projects = Array.from({ length: projectCount }, (_, n) => ({
    id: "p_" + crypto.randomUUID(), name: "客户项目 " + String(n + 1).padStart(3, "0"),
    archived: n >= projectCount * 0.9, createdAt: new Date(old + n).toISOString(),
  }));
  state.tasks = Array.from({ length: taskCount }, (_, n) => ({
    id: n === 3 ? "t_a2999bcdef123456" : "t_" + crypto.randomUUID(), projectId: state.projects[n % Math.floor(projectCount * 0.9)].id,
    title: n === 0 ? "旧季度报价单" : n === 1 ? "新季度报价单" : "跟踪需求 " + n,
    priority: "P2", status: "backlog", origin: n ? "manual" : "auto",
    archived: n % 10 === 0, lastActivityAt: n ? now - n : old,
    createdAt: new Date(old - n).toISOString(), updatedAt: new Date(n ? now - n : old).toISOString(),
  }));
}

export async function verifyLongBoard(page, fixture, lang) {
  const t = (key, value) => (lang === "en" ? en[key] : key).replace("{0}", value);
  const button = (key, value) => page.getByRole("button", { name: t(key, value), exact: true });
  const nav = mode => page.locator("[data-sk-view=" + mode + "]").click();
  await page.setViewportSize({ width: lang === "zh" ? 360 : 1180, height: 750 });
  await page.goto(fixture.url + "/?lang=" + lang);
  await nav("projects");
  const next = button("{0}下一页", t("我的项目"));
  const footer = button("{0}下一页", t("{0}底部", t("我的项目")));
  await footer.press("Enter");
  await page.waitForFunction(() => {
    const focused = document.activeElement;
    return focused.matches(".sk-project-pages > nav button") && focused.getBoundingClientRect().top >= 0;
  });
  assert.ok(await next.evaluate(el => el === document.activeElement && el.getBoundingClientRect().bottom <= innerHeight));
  const second = button("查看项目看板 {0}", "客户项目 013");
  await second.waitFor();
  assert.ok(await page.locator(".sk-project-card").count() <= 24);
  await nav("board");
  await nav("projects");
  await second.waitFor();
  const input = page.getByLabel(t("搜索项目或工作区"), { exact: true });
  await input.fill("项目 052");
  await button("查看项目看板 {0}", "客户项目 052").waitFor();
  assert.equal(await page.locator(".sk-project-card").count(), 1);
  await input.fill("");
  await second.waitFor();
  await button("新建项目").click();
  await page.getByLabel(t("项目名称"), { exact: true }).fill("新增项目");
  await button("保存项目").click();
  await button("查看项目看板 {0}", "新增项目").waitFor();
  await nav("board");

  const search = page.getByLabel(t("搜索任务、会话或标签"), { exact: true });
  if (!await search.isVisible()) await button("搜索与筛选任务").click();
  await search.fill("跟踪需求 299");
  await page.locator(".sk-card-open").filter({ hasText: "跟踪需求 299" }).waitFor({ state: "attached" });
  assert.equal(await page.locator(".sk-card-open").count(), 1);
  await search.fill("旧季度报价单");
  await search.press("Enter");
  await button("查看历史归档任务（{0}）", "1").click();
  const archived = page.locator(".sk-card-open").filter({ hasText: "旧季度报价单" });
  await archived.waitFor();
  await button("只看归档").click();
  await button("同时显示未归档").waitFor();
  await page.reload();
  await button("同时显示未归档").waitFor();
  await archived.click();
  const drawer = page.locator(".sk-drawer");
  await drawer.getByRole("button", { name: t("恢复任务"), exact: true }).first().click();
  const old = () => fixture.readState().tasks.find(task => task.title === "旧季度报价单");
  await archived.waitFor({ state: "hidden" });
  assert.ok(!old().archived);
  if (await drawer.isVisible()) await page.keyboard.press("Escape");
  await button("查看未归档的匹配任务").click();
  await archived.waitFor();
  assert.equal(await page.locator(".sk-card-open").filter({ hasText: "新季度报价单" }).count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
}
