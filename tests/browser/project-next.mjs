import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

// The two disposable boards use their own actual service. No scans, host
// integrations, models or pre-existing workspace data are needed.
export async function verifyProjectNext(page, url, language, standalone = false) {
  const t = key => language === "en" ? en[key] : key;
  const api = url + "/super-kanban/api/";
  const cmd = async (op, payload) => {
    const res = await page.request.post(api + "command", { headers: { Origin: url }, data: { op, payload } });
    assert.equal(res.status(), 200, await res.text());
    return (await res.json()).data;
  };
  const name = "Library courtyard · Reading series for the autumn term";
  const twins = [await cmd("project.create", { name }), await cmd("project.create", { name })];
  const [other, project] = twins.sort((a, b) => a.id < b.id ? -1 : 1);
  const label = name + " · #2";
  const create = (title, extra) => cmd("task.create", { projectId: project.id, title, ...extra });
  const update = (op, task, fields = {}) => cmd(op, { id: task.id, expectedUpdatedAt: task.updatedAt, ...fields });
  const revised = async (title, priority) => {
    const task = await create(title, { priority, acceptanceCriteria: "Paper copy" });
    const done = await update("task.accept", task);
    return update("task.update", done, { patch: { acceptanceCriteria: "Digital copy" } });
  };
  const poster = await revised("Review poster", "P0");
  const program = await revised("Review program", "P2");
  await update("task.issue", await create("Confirm seating"), { text: "Missing chairs" });
  await create("Confirm venue", { dueDate: "2000-01-01", status: "blocked" });
  await update("task.addSubtask", await create("Print invitation", { status: "in_progress", projectId: other.id }),
    { text: "Review address" });
  const writes = [];
  page.on("request", req => {
    if (req.method() === "POST" && req.url().startsWith(api)) writes.push(req.url().slice(api.length));
  });
  const go = view => page.locator('[data-sk-view="' + view + '"]').press("Enter");
  const tabs = page.locator(".sk-project-filters");
  const filter = key => tabs.getByRole("button", { name: t(key), exact: true });
  const search = page.locator(".sk-projects-head input");
  const card = page.locator(".sk-project-card").filter({ has: page.getByRole("heading", { name: label, exact: true }) });
  const lead = card.locator(".sk-project-attention");
  const next = card.locator(".sk-column-pager button").last();
  const check = async (trigger, title, focus) => {
    await trigger.press("Enter");
    const drawer = page.locator(".sk-drawer");
    await drawer.getByRole("heading", { name: title, exact: true }).waitFor();
    await drawer.locator(focus + ":focus").waitFor();
    await page.keyboard.press("Escape");
    await trigger.and(page.locator(":focus")).waitFor();
  };
  const fits = async () => assert.deepEqual(await page.locator(
    ".sk-projects,.sk-project-filters,.sk-project-card,.sk-project-attention,.sk-project-summary,.sk-today-row,.sk-today-view",
  ).evaluateAll(items => items.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className)), []);
  const numbered = async (heading, expected = label) => {
    assert.equal(await heading.innerText(), expected);
    assert.ok(await heading.evaluate(el => {
      const prefix = el.querySelector(".sk-scope-prefix");
      const suffix = document.createRange();
      suffix.selectNodeContents(el.lastChild);
      const bounds = el.getBoundingClientRect(), number = suffix.getBoundingClientRect();
      return prefix.scrollWidth > prefix.clientWidth && number.right <= bounds.right + 1 && number.bottom <= bounds.bottom + 1;
    }), "the distinguishing number must stay visible when a long name is truncated");
  };
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(url + (standalone ? "" : "/?lang=" + language));
  await go("projects");
  await check(page.locator(".sk-project-attention").filter({ hasText: "Review address" }), "Print invitation", ".sk-subtask-toggle");
  await search.fill("#2");
  await filter("有风险").press("Enter");
  await lead.filter({ hasText: "Confirm venue" }).waitFor();
  await next.press("Enter");
  await check(lead, "Confirm seating", ".sk-work-issues[open] > summary");
  await filter("待核对").press("Enter");
  assert.equal(await filter("待核对").locator("span").innerText(), "1");
  await lead.filter({ hasText: "Review poster" }).waitFor();
  await next.press("Enter");
  await lead.filter({ hasText: "Review program" }).waitFor();
  await fits();
  await page.setViewportSize({ width: 320, height: 740 });
  await page.locator('.sk-page[data-root-width="320"]').waitFor();
  await fits();
  await numbered(card.locator("h4"));
  await card.locator(".sk-project-plan").click();
  const planner = page.locator(".sk-planner"), heading = planner.locator("h3");
  const destination = t("拆分项目") + " · " + label;
  await numbered(heading, destination);
  await planner.locator(".sk-planner-goal").fill("Book chairs\nCheck the lighting");
  await planner.getByRole("button", { name: t("逐行列任务"), exact: true }).click();
  await planner.locator(".sk-planner-row").nth(1).waitFor();
  await numbered(heading, destination);
  assert.ok(await heading.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight));
  await page.keyboard.press("Escape");
  await planner.getByRole("button", { name: t("放弃草稿"), exact: true }).click();
  await planner.waitFor({ state: "hidden" });
  assert.equal(await card.locator(".sk-column-pager span").innerText(), "2 / 2");
  await check(lead, "Review program", ".sk-acceptance-heading > h3");
  await card.locator(".sk-project-open").press("Enter");
  const scope = page.getByRole("combobox", { name: t(standalone ? "按项目筛选" : "按项目或工作区筛选"), exact: true });
  assert.equal(await scope.getAttribute("title"), label);
  assert.equal(await scope.inputValue(), project.id);
  await numbered(page.locator(".sk-title-v3"));
  await go("today");
  const row = title => page.locator(".sk-today-row").filter({ hasText: title });
  await check(row("Review poster"), "Review poster", ".sk-acceptance-heading > h3");
  await check(row("Confirm seating"), "Confirm seating", ".sk-work-issues[open] > summary");
  assert.equal(await row("Print invitation").count(), 0);
  assert.equal(await scope.inputValue(), project.id);
  await fits();
  await go("projects");
  await lead.filter({ hasText: "Review program" }).waitFor();
  assert.equal(await filter("待核对").getAttribute("aria-pressed"), "true");
  assert.equal(await search.inputValue(), "#2");
  // A second client resolves the last matching cards with the drawer open.
  // Its former trigger disappears, but the filter and search stay reachable.
  await lead.press("Enter");
  await page.locator(".sk-acceptance-heading > h3:focus").waitFor();
  await update("task.accept", poster);
  await update("task.accept", program);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  const clear = page.locator(".sk-projects .sk-empty-v3 button");
  await clear.waitFor();
  await page.keyboard.press("Escape");
  await filter("待核对").and(page.locator(":focus")).waitFor();
  await clear.press("Enter");
  await card.waitFor();
  assert.equal(await search.inputValue(), "#2");
  assert.equal(await filter("待核对").count(), 0);
  assert.deepEqual(writes, [], "viewing work never changes tasks, approves results or asks a model");
}
