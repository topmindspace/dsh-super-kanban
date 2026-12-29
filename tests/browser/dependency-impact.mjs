import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

// Use real commands on an isolated board. The matching project and task
// names exercise display disambiguation without changing the stored titles.
export async function caseDependencyImpact(page, url, language = "zh", standalone = false) {
  const t = key => language === "en" ? en[key] : key;
  const endpoint = url + "/super-kanban/api/";
  const command = async (op, payload) => {
    const result = await page.request.post(endpoint + "command", { headers: { Origin: url }, data: { op, payload } });
    assert.equal(result.status(), 200, await result.text());
    return (await result.json()).data;
  };
  const tasks = async () => (await (await page.request.get(endpoint + "state")).json()).tasks;
  const project = name => command("project.create", { name });
  const twins = [await project("Atrium"), await project("Atrium")].sort((a, b) => a.id < b.id ? -1 : 1);
  const print = await project("Print room"), audio = await project("Audio team");
  const create = (p, title, extra) => command("task.create", { title, projectId: p.id, ...extra });
  const route = await create(twins[1], "Approve the route");
  const copy = await create(twins[0], route.title);
  const leaflet = await create(print, "Print the leaflet");
  const map = await create(print, "Update the directions");
  const recording = await create(audio, "Record the audio tour");
  const voice = await create(audio, "Choose a narrator");
  const archived = await create(audio, "Retired script");
  const urgent = await create(audio, "Check microphone", { priority: "P0", dueDate: "2000-01-01" });
  const relate = (task, prerequisite) => command("task.relate", { id: task.id, type: "depends_on", taskId: prerequisite.id });
  const go = mode => page.locator('[data-sk-view="' + mode + '"]').press("Enter");
  const show = page.locator(".sk-dependency-suggestions");
  const drawer = page.locator(".sk-drawer");
  const scope = page.getByRole("combobox", { name: t(standalone ? "按项目筛选" : "按项目或工作区筛选"), exact: true });
  const fit = async () => assert.deepEqual(await page.locator(
    ".sk-dependency-suggestions,.sk-dependency-suggestions summary,.sk-impact-target,.sk-impact-source,.sk-task-impact,.sk-relation-row",
  ).evaluateAll(els => els.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className)), []);
  const back = async () => {
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });
  };
  const inspect = async (trigger, task, check) => {
    await trigger.press("Enter");
    await drawer.getByRole("heading", { name: task.title, exact: true }).waitFor();
    if (check) await check();
    await back();
    await trigger.and(page.locator(":focus")).waitFor();
  };
  const changes = [];
  const observe = req => {
    if (req.method() === "POST" && req.url().startsWith(endpoint))
      changes.push(req.url() === endpoint + "command" ? req.postDataJSON().op : req.url().slice(endpoint.length));
  };
  page.on("request", observe);
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(url + (standalone ? "" : "/?lang=" + language));
    await go("today");
    await page.locator(".sk-today-view").waitFor();
    assert.equal(await show.count(), 0);
    await go("board");
    await scope.selectOption(print.id);
    await page.locator('.sk-card[data-task-id="' + leaflet.id + '"] .sk-card-open').click();
    await drawer.getByText(t(standalone ? "任务关系" : "会话与任务关系"), { exact: true }).click();
    const select = key => drawer.getByRole("combobox", { name: t(key), exact: true });
    await select("任务关系类型").selectOption("depends_on");
    const target = select("关系目标任务");
    assert.doesNotMatch(await target.textContent(), /Approve the route/);
    await drawer.getByRole("checkbox", { name: t("跨项目查找，忽略当前筛选（仍排除隐藏和归档任务）") }).check();
    const option = task => target.locator('option[value="' + task.id + '"]').textContent();
    assert.match(await option(copy), /Atrium · #1/);
    assert.match(await option(route), /Atrium · #2/);
    await target.selectOption(route.id);
    await drawer.getByRole("button", { name: t("添加关系"), exact: true }).press("Enter");
    await drawer.locator(".sk-relation-row").filter({ hasText: "Atrium · #2" }).waitFor();
    await back();
    await scope.selectOption("");
    assert.deepEqual(changes, ["task.relate"]);
    assert.deepEqual((await tasks()).find(task => task.id === leaflet.id).relations, [{ type: "depends_on", taskId: route.id }]);
    await relate(map, route);
    await relate(recording, voice);
    await relate(recording, route);
    await relate(archived, route);
    await command("task.archive", { id: archived.id, archived: true });
    const before = await tasks();
    await page.reload();
    await go("today");
    await show.locator("summary").waitFor();
    const suggestions = page.locator(".sk-today-suggestions");
    await suggestions.locator("summary").press("Enter");
    const firstSuggestion = suggestions.locator(".sk-suggest-open").first();
    assert.ok((await firstSuggestion.innerText()).includes(urgent.title));
    const promoted = suggestions.locator(".sk-suggest-open").filter({ hasText: route.title });
    assert.ok((await promoted.innerText()).includes(t("{0} 项只差这一步").replace("{0}", "2")));
    await inspect(promoted, route);
    const pick = page.locator(".sk-today-focus-row").filter({ hasText: urgent.title }).locator(".sk-today-pick");
    await pick.press("Enter");
    await page.locator(".sk-today-chip").filter({ hasText: urgent.title }).waitFor();
    await show.locator("summary").press("Enter");
    const first = show.locator("li").first();
    const source = first.locator(".sk-impact-source");
    assert.match(await source.innerText(), /Approve the route.*Atrium · #2/);
    assert.ok((await source.innerText()).includes(t("{0} 项只差这一步").replace("{0}", "2")));
    assert.equal(await first.locator(".sk-impact-target").count(), 3);
    assert.equal(await first.locator(".sk-impact-target").filter({ hasText: t("只差这一步") }).count(), 2);
    const shared = first.locator(".sk-impact-target").filter({ hasText: recording.title });
    assert.ok((await shared.innerText()).includes(t("还有其他前置任务")));
    assert.doesNotMatch(await show.textContent(), /Retired script|Atrium · #1/);
    await page.setViewportSize({ width: 320, height: 720 });
    await page.locator('.sk-page[data-root-width="320"]').waitFor();
    await fit();
    await inspect(source, route, async () => {
      assert.equal(await drawer.locator(".sk-task-impact .sk-impact-target").count(), 3);
      await fit();
    });
    await inspect(shared, recording, async () => {
      const dependencies = drawer.locator(".sk-task-impact");
      assert.match(await dependencies.innerText(), /Atrium · #2/);
      assert.ok((await dependencies.innerText()).includes(voice.title));
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await scope.selectOption(print.id);
    await show.waitFor({ state: "detached" });
    await inspect(page.locator('.sk-today-row[data-task-id="' + leaflet.id + '"]'), leaflet, async () => {
      assert.doesNotMatch(await drawer.innerText(), /Approve the route|Atrium · #2/);
      assert.ok((await drawer.innerText()).includes(t("前置任务待核实")));
    });
    await scope.selectOption("");
    await go("projects");
    await show.locator("summary").press("Enter");
    await inspect(source, route);
    await page.locator(".sk-projects-head input").fill(print.name);
    await show.waitFor({ state: "detached" });
    assert.deepEqual(await tasks(), before, "comparison and navigation never edit tasks or priorities");
    assert.deepEqual(changes, ["task.relate"]);
  } finally { page.off("request", observe); }
}
