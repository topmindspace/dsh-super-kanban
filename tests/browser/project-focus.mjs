import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

const translate = language => (key, value) => (language === "en" ? en[key] : key).replace("{0}", () => value);
const projects = page => page.locator('[data-sk-view="projects"]').press("Enter");
const projectCard = (page, name) => page.locator(".sk-project-card").filter({
  has: page.getByRole("heading", { name, exact: true }),
});

// The DSH fixture uses seedWorkbenchNavigation. In particular the only task
// in Previous quarter is an old, completed automatic card.
export async function verifyProjectFocus(page, url, fixture, language = "zh") {
  const t = translate(language);
  const cmd = async (op, payload) => {
    const response = await page.request.post(url + "/super-kanban/api/command", {
      headers: { Origin: url }, data: { op, payload },
    });
    assert.equal(response.status(), 200, await response.text());
    return (await response.json()).data;
  };
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto(url + "/?lang=" + language);
  const previous = projectCard(page, "Previous quarter");
  for (const keyboard of [true, false]) {
    await projects(page);
    if (keyboard) await previous.locator(".sk-project-open").press("Enter");
    else await previous.locator("h4").click();
    await page.locator(".sk-card-open").filter({ hasText: "Closed account" }).waitFor();
    assert.equal(await page.getByLabel(t("任务时间范围"), { exact: true }).inputValue(), "history");
  }
  await verifyProjectFocusUI(page, cmd, language);
  assert.equal(fixture.readState().projects.filter(p => p.name === "夜市筹备").length, 2);
}

// Shared by both packaged clients. Use only public operations and keep the
// display suffix independent of creation order or the selected filter.
export async function verifyProjectFocusUI(page, cmd, language = "zh", standalone = false) {
  const t = translate(language);
  const size = page.viewportSize();
  const name = "夜市筹备";
  const twins = [await cmd("project.create", { name }), await cmd("project.create", { name })];
  const [one, two] = twins.sort((a, b) => a.id < b.id ? -1 : 1);
  const first = name + " · #1", second = name + " · #2";
  await cmd("project.create", { name: name + " 2020", archived: true, dueDate: "2000-01-01" });
  const task = (project, title, priority, extra = {}) =>
    cmd("task.create", { projectId: project.id, title, priority, ...extra });
  await task(one, "Permit renewal", "P1", { dueDate: "2000-01-01" });
  await task(two, "Publish map", "P0");
  await task(two, "Check stand locations", "P1", { status: "blocked" });
  await task(two, "Count visitors", "P2");
  await task(two, "Deliver chairs", "P0", { status: "done" });
  await page.reload();
  await projects(page);
  const search = page.getByRole("textbox", { name: t(standalone ? "搜索项目" : "搜索项目或工作区"), exact: true });
  const cards = page.locator(".sk-project-card");
  const filter = key => page.locator(".sk-project-filters").getByRole("button", { name: t(key), exact: true });
  const heading = page.locator(".sk-title-v3");
  const scope = page.getByLabel(t(standalone ? "按项目筛选" : "按项目或工作区筛选"), { exact: true });
  await search.fill(second);
  await projectCard(page, second).locator("h4").click();
  await heading.filter({ hasText: second }).waitFor();
  assert.equal(await heading.innerText(), second);
  assert.equal(await scope.inputValue(), two.id);
  await projects(page);
  assert.equal(await search.inputValue(), second);
  assert.equal(await cards.count(), 1);
  await search.fill(name);
  await page.setViewportSize({ width: 360, height: 780 });
  await filter("即将到期").press("Enter");
  await page.getByText(t("没有符合当前筛选的项目"), { exact: true }).waitFor();
  assert.equal(await cards.count(), 0);
  await filter("有风险").press("Enter");
  assert.deepEqual(await cards.locator("h4").allInnerTexts(), [first, second]);
  assert.equal(await page.locator(".sk-project-archive").count(), 0);
  const late = projectCard(page, first).locator(".sk-project-attention");
  assert.match(await late.innerText(), /2000-01-01.*Permit renewal/s);
  await late.press("Enter");
  await page.locator(".sk-drawer").getByRole("heading", { name: "Permit renewal", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await late.and(page.locator(":focus")).waitFor();
  await filter("高优先级").press("Enter");
  assert.equal(await filter("高优先级").locator("span").innerText(), "2");
  assert.deepEqual(await cards.locator("h4").allInnerTexts(), [second, first]);
  const lead = projectCard(page, second).locator(".sk-project-attention");
  assert.ok((await lead.innerText()).includes(t("查看 {0} 项高优先级任务", 2)));
  assert.match(await lead.innerText(), /Check stand locations/);
  const extra = await page.locator(".sk-projects,.sk-project-filters,.sk-project-card,.sk-project-attention,.sk-project-focus-note")
    .evaluateAll(elements => elements.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
  assert.deepEqual(extra, []);
  await lead.press("Enter");
  const priority = page.getByRole("checkbox", { name: t("只看高优先级（{0}）", 2), exact: true });
  await priority.waitFor();
  const rows = page.locator(".sk-task-row-title");
  assert.deepEqual(await rows.allInnerTexts(), ["Check stand locations", "Publish map"]);
  await priority.press("Space");
  await rows.filter({ hasText: "Count visitors" }).waitFor();
  assert.equal(await rows.count(), 4);
  await projects(page);
  assert.equal(await filter("高优先级").getAttribute("aria-pressed"), "true");
  assert.equal(await search.inputValue(), name);
  if (size) await page.setViewportSize(size);
}
