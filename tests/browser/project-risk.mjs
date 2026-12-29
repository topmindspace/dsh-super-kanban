import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

// Use the same disposable board and public commands in both hosts.
// Only the second client changes a check-in or completes a prerequisite.
export async function projectRisk(page, url, language = "zh", mini = false) {
  const t = key => language === "en" ? en[key] : key;
  const api = url + "/super-kanban/api/";
  const command = async (op, payload) => {
    const result = await page.request.post(api + "command", { headers: { Origin: url }, data: { op, payload } });
    assert.ok(result.ok(), await result.text());
    return (await result.json()).data;
  };
  const state = async () => (await page.request.get(api + "state")).json();
  const [start, next, late, milestone, rollover] = await page.evaluate(() => [0, 1, 2, 15, 8].map(offset => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    d.setHours(12, 0, 0, 0);
    return offset === 0 || offset === 8 ? d.getTime() :
      [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, "0")).join("-");
  }));
  const project = (name, dueDate) => command("project.create", { name, dueDate });
  const create = (group, title, fields) => command("task.create", { projectId: group.id, title, ...fields });
  const update = (task, patch) => command("task.update", {
    id: task.id, expectedCreatedAt: task.createdAt, expectedUpdatedAt: task.updatedAt, patch,
  });
  const print = await project("Print desk");
  const proof = await create(print, "Check color proof", { dueDate: late });
  const poster = await create(print, "Publish poster", { dueDate: next });
  await command("task.relate", { id: poster.id, type: "depends_on", taskId: proof.id });
  const guide = await project("Guide", next);
  const call = await create(guide, "Confirm route");
  await update(call, { followUpDate: late });
  const stall = await project("Stall", milestone);
  const permit = await create(stall, "Check permit", { dueDate: next });
  await command("handoff.wait", { boardId: (await state()).storage.boardId, id: permit.id,
    expectedCreatedAt: permit.createdAt, expectedUpdatedAt: permit.updatedAt, expectedRevision: null,
    wait: { who: "Private crew", what: "Private reply", followUpDate: late } });
  const venue = await project("Main hall", milestone);
  const room = await create(venue, "Room layout", { status: "in_progress" });
  const normal = await project("Audio guide");
  await create(normal, "Record introduction", { status: "in_progress", dueDate: next });
  const before = await state();
  const go = view => page.locator('[data-sk-view="' + view + '"]').press("Enter");
  const riskFilter = page.locator(".sk-project-filters").getByRole("button", { name: t("有风险"), exact: true });
  const search = page.locator(".sk-projects-head input");
  const card = group => page.locator(".sk-project-card").filter({ has: page.getByRole("heading", { name: group.name, exact: true }) });
  const alert = group => card(group).locator(".sk-project-attention[data-early-risk]");
  const drawer = page.locator(".sk-drawer");
  const refresh = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  const inspect = async (trigger, task, focus) => {
    await trigger.press("Enter");
    await drawer.getByRole("heading", { name: task.title, exact: true }).waitFor();
    await drawer.locator(focus + ":focus").waitFor();
    await page.keyboard.press("Escape");
    await trigger.and(page.locator(":focus")).waitFor();
  };
  const writes = [];
  const observe = req => {
    if (req.method() === "POST" && req.url().startsWith(api))
      writes.push(req.url() === api + "command" ? req.postDataJSON().op : req.url().slice(api.length));
  };
  page.on("request", observe);
  try {
    await page.clock.setFixedTime(start);
    await page.setViewportSize({ width: 1280, height: 840 });
    await page.goto(url + (mini ? "" : "/?lang=" + language));
    await go("projects");
    await alert(print).filter({ hasText: proof.title }).waitFor();
    const icon = group => card(group).locator(".sk-project-attention svg").first().evaluate(svg => ({
      color: getComputedStyle(svg).color, shape: svg.innerHTML,
      neutral: getComputedStyle(svg.parentElement.querySelector(".sk-project-attention-chevron")).color,
    }));
    const routine = await icon(normal), conflict = await icon(print);
    assert.equal(routine.color, routine.neutral);
    assert.notEqual(conflict.color, routine.color);
    assert.notEqual(conflict.shape, routine.shape);
    assert.equal(await alert(normal).count(), 0);
    assert.equal(await riskFilter.locator("span").innerText(), "3");
    await riskFilter.press("Enter");
    await page.setViewportSize({ width: 320, height: 740 });
    await page.locator('.sk-page[data-root-width="320"]').waitFor();
    for (const group of [print, guide, stall]) {
      const copy = await alert(group).innerText();
      assert.ok(copy.includes(next) && copy.includes(late));
      assert.doesNotMatch(copy, /Private/);
      if (language === "en") assert.doesNotMatch(copy, /[\u4e00-\u9fff]/);
    }
    assert.ok((await alert(print).innerText()).includes(poster.title));
    assert.deepEqual(await page.locator(".sk-project-card,.sk-project-attention,.sk-project-attention-preview")
      .evaluateAll(rows => rows.filter(row => row.scrollWidth > row.clientWidth + 1 ||
        row.scrollHeight > row.clientHeight + 1).map(row => row.className)), []);
    await inspect(alert(print), proof, ".sk-date-trigger");
    await inspect(alert(stall), permit, ".sk-handoff-wait strong");
    await inspect(alert(guide), call, ".sk-followup-trigger");
    assert.deepEqual((await state()).tasks, before.tasks);
    assert.deepEqual((await state()).handoffWaits, before.handoffWaits);
    await search.fill(guide.name);
    await alert(guide).press("Enter");
    await drawer.locator(".sk-followup-trigger:focus").waitFor();
    await update(before.tasks.find(task => task.id === call.id), { followUpDate: next });
    await refresh();
    await page.locator(".sk-projects .sk-empty-v3").waitFor();
    await page.keyboard.press("Escape");
    await riskFilter.and(page.locator(":focus")).waitFor();
    assert.equal(await search.inputValue(), guide.name);
    await search.fill(print.name);
    await card(print).locator(".sk-project-open").press("Enter");
    const fold = page.locator(".sk-project-strip-meta");
    if (await fold.getAttribute("aria-expanded") === "false") await fold.press("Enter");
    const overview = page.locator(".sk-project-overview .sk-overview-next");
    await overview.filter({ hasText: proof.title }).waitFor();
    await inspect(overview, proof, ".sk-date-trigger");
    await update(before.tasks.find(task => task.id === proof.id), { status: "done" });
    await refresh();
    await overview.locator("strong").filter({ hasText: poster.title }).waitFor();
    assert.doesNotMatch(await overview.innerText(), /Check color proof/);
    await go("projects");
    await search.fill(venue.name);
    await page.locator(".sk-projects .sk-empty-v3").waitFor();
    await page.clock.setFixedTime(rollover);
    await refresh();
    await alert(venue).filter({ hasText: milestone }).waitFor();
    await inspect(alert(venue), room, ".sk-add-progress");
    assert.deepEqual(writes.filter(op => !["source.matches", "source.activity", "source.suggest"].includes(op)), [],
      "no date edits, model requests or notifications while reviewing risks");
  } finally { page.off("request", observe); }
}
