import assert from "node:assert/strict";

// Seed only the disposable DSH fixture. The Mac's actual profile, preferences and board are never opened.
export async function verifyArchiveEmptyRecovery(page, fixture) {
  const send = async (op, payload) => {
    const res = await page.request.post(fixture.url + "/super-kanban/api/command", {
      headers: { Origin: fixture.url }, data: { op, payload },
    });
    assert.ok(res.ok(), await res.text());
    return (await res.json()).data;
  };
  await page.setViewportSize({ width:390, height:740 });
  await page.goto(fixture.url);
  if (!fixture.readState().tasks.length) {
    await page.getByRole("heading", { name:"看板还没有任务" }).waitFor();
    assert.equal(await page.getByRole("button", { name:/显示归档任务/ }).count(), 0);
  }
  const project = await send("project.create", { name:"Archive project" });
  const outside = await send("project.create", { name:"Unrelated project" });
  for (const [p, name, priority] of [[project,"Handoff chosen","P1"],[project,"Other archive","P2"],[outside,"Handoff outside","P1"]]) {
    const task = await send("task.create", { projectId:p.id, title:name, priority, tags:["handoff-tag"] });
    await send("task.archive", { id:task.id, archived:true, expectedUpdatedAt:task.updatedAt });
  }
  const pick = async (filters, mode, lang) => {
    await page.evaluate(({ filters, mode }) => {
      localStorage.setItem("dsh-super-kanban:filters", JSON.stringify(filters));
      localStorage.setItem("dsh-super-kanban:view:page", mode);
    }, { filters, mode });
    await page.goto(fixture.url + "/?lang=" + lang);
  };
  const enabled = () => page.evaluate(() => JSON.parse(localStorage.getItem("dsh-super-kanban:filters")));
  const filters = { project:project.id, activity:"recent", query:"Handoff", priority:"P1", tag:"handoff-tag" };
  await pick(filters,"board","zh");
  await page.locator(".sk-empty-v3").filter({ hasText:"当前范围内匹配的任务都已归档。" }).waitFor();
  const reveal = page.getByRole("button", { name:"显示归档任务（1）", exact:true });
  await reveal.scrollIntoViewIfNeeded();
  const fits = await reveal.evaluate(n => {
    const r = n.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.width > 0;
  });
  assert.ok(fits, "archive action must fit a 390px panel");
  await reveal.focus(); await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.activeElement?.classList.contains("sk-card-open"));
  assert.match(await page.locator(":focus").innerText(), /Handoff chosen/);
  assert.equal(await page.locator(".sk-card-open").count(), 1);
  assert.equal((await enabled()).showArchived, true);
  for (const [key, value] of Object.entries(filters)) assert.equal((await enabled())[key], value);
  await page.setViewportSize({ width:1120, height:800 });
  await pick({ project:project.id, activity:"all" },"list","en");
  await page.getByRole("button", { name:"Show archived tasks (2)", exact:true }).click();
  await page.locator(".sk-task-row-main").filter({ hasText:"Other archive" }).waitFor();
  assert.equal(await page.locator(".sk-task-row-main").count(), 2);
  assert.equal(await page.getByText("Handoff outside", { exact:true }).count(), 0);
}
