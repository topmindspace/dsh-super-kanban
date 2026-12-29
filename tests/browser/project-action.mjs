import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

// Both packaged hosts use the real state and commands on an isolated board.
// Only the second client changes the board while the review is open.
export async function projectAction(page, url, language = "zh", mini = false) {
  const t = key => language === "en" ? en[key] : key;
  const api = url + "/super-kanban/api/";
  const command = async (op, payload) => {
    const res = await page.request.post(api + "command", { headers: { Origin: url }, data: { op, payload } });
    assert.equal(res.status(), 200, await res.text());
    return (await res.json()).data;
  };
  const state = async () => (await page.request.get(api + "state")).json();
  const project = await command("project.create", { name: "Library fair" });
  const other = await command("project.create", { name: "Book exchange" });
  const create = (title, fields) => command("task.create", { projectId: project.id, title, ...fields });
  const step = (task, text) => command("task.addSubtask", { id: task.id, expectedUpdatedAt: task.updatedAt, text });
  const depends = (task, target) => command("task.relate", { id: task.id, type: "depends_on", taskId: target.id });
  const route = await step(await create("Approve the route"), "Check the entrance");
  const layout = await create("Lay out the guide");
  await depends(layout, route);
  await depends(await create("Record the tour"), route);
  await depends(await create("Print the guide"), layout);
  const pick = await step(await create("Call the host", { status: "in_progress" }), "Confirm room");
  const handoff = await step(await create("Set up tables", { projectId: other.id, status: "in_progress" }), "Move chairs");
  const today = await page.evaluate(() => {
    const d = new Date();
    return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, "0")).join("-");
  });
  await command("handoff.wait", { boardId: (await state()).storage.boardId, id: handoff.id,
    expectedCreatedAt: handoff.createdAt, expectedUpdatedAt: handoff.updatedAt, expectedRevision: null,
    wait: { who: "Private crew", what: "Private time slot", followUpDate: today } });
  const before = await state();
  const go = mode => page.locator('[data-sk-view="' + mode + '"]').press("Enter");
  const card = name => page.locator(".sk-project-card").filter({ has: page.getByRole("heading", { name, exact: true }) });
  const lead = card(project.name).locator(".sk-project-attention");
  const search = page.locator(".sk-projects-head input");
  const query = page.getByLabel(t(mini ? "搜索任务或标签" : "搜索任务、会话或标签"), { exact: true });
  const overview = page.locator(".sk-project-overview .sk-overview-next");
  const review = page.locator(".sk-retro");
  const local = review.locator(".sk-overview-next");
  const launch = page.locator(".sk-project-retro");
  const drawer = page.locator(".sk-drawer");
  const fits = async () => assert.deepEqual(await page.locator(
    ".sk-project-attention,.sk-overview-next,.sk-overview-decision,.sk-retro .sk-modal-body,.sk-project-home",
  ).evaluateAll(nodes => nodes.filter(n => n.scrollWidth > n.clientWidth + 1).map(n => n.className)), []);
  const inspect = async (trigger, task, focus) => {
    await trigger.press("Enter");
    await drawer.getByRole("heading", { name: task.title, exact: true }).waitFor();
    await drawer.locator(focus + ":focus").waitFor();
    await page.keyboard.press("Escape");
    await trigger.and(page.locator(":focus")).waitFor();
  };
  const changes = [];
  const observe = req => {
    if (req.method() === "POST" && req.url().startsWith(api))
      changes.push(req.url() === api + "command" ? req.postDataJSON().op : req.url().slice(api.length));
  };
  page.on("request", observe);
  try {
    await page.setViewportSize({ width: 1280, height: 840 });
    await page.goto(url + (mini ? "" : "/?lang=" + language));
    await go("projects");
    const checkIn = card(other.name).locator(".sk-project-attention");
    assert.doesNotMatch(await checkIn.innerText(), /Private|Move chairs/);
    await inspect(checkIn, handoff, ".sk-handoff-wait strong");
    await search.fill(project.name);
    await lead.filter({ hasText: "Check the entrance" }).waitFor();
    assert.ok((await lead.innerText()).includes(t("{0} 项只差这一步").replace("{0}", "2")));
    assert.doesNotMatch(await lead.innerText(), /Print the guide/);
    await page.setViewportSize({ width: 320, height: 720 });
    await page.locator('.sk-page[data-root-width="320"]').waitFor();
    await fits();
    await inspect(lead, route, ".sk-subtask-toggle");
    assert.equal(await search.inputValue(), project.name);
    await card(project.name).locator(".sk-project-open").press("Enter");
    const fold = page.locator(".sk-project-strip-meta");
    if (await fold.getAttribute("aria-expanded") === "false") await fold.press("Enter");
    await overview.filter({ hasText: route.title }).waitFor();
    await inspect(overview, route, ".sk-subtask-toggle");
    await launch.press("Enter");
    await local.filter({ hasText: route.title }).waitFor();
    await fits();
    await inspect(local, route, ".sk-subtask-toggle");
    await page.keyboard.press("Escape");
    await review.waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 1280, height: 840 });
    await query.fill(layout.title);
    await overview.filter({ hasText: layout.title }).waitFor();
    assert.doesNotMatch(await overview.innerText(), /Approve the route|Check the entrance/);
    await inspect(overview, layout, ".sk-task-impact");
    assert.equal(await query.inputValue(), layout.title);
    await query.fill("");
    await go("today");
    await page.locator(".sk-today-focus-row").filter({ hasText: pick.title }).locator(".sk-today-pick").press("Enter");
    await page.locator(".sk-today-chip").filter({ hasText: pick.title }).waitFor();
    await go("board");
    if (await fold.getAttribute("aria-expanded") === "false") await fold.press("Enter");
    await overview.filter({ hasText: pick.title }).waitFor();
    assert.ok((await overview.innerText()).includes(t("今日重点")));
    assert.deepEqual((await state()).tasks, before.tasks);
    await launch.press("Enter");
    await local.filter({ hasText: pick.title }).waitFor();
    await command("task.archive", { id: pick.id, archived: true });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await review.getByRole("alert").waitFor();
    assert.equal(await local.count(), 0, "an old review cannot open a replaced suggestion");
    await page.keyboard.press("Escape");
    await overview.filter({ hasText: route.title }).waitFor();
    await launch.press("Enter");
    await local.filter({ hasText: route.title }).waitFor();
    await page.keyboard.press("Escape");
    assert.deepEqual(changes.filter(op => !["source.matches", "source.activity", "source.suggest"].includes(op)), [],
      "opening a recommendation never edits work, sends a prompt or grants approval");
  } finally {
    page.off("request", observe);
  }
}
