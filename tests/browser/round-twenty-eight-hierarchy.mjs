import assert from "node:assert/strict";

export async function verifyReadingHierarchy(page, fixture, lang) {
  const en = lang === "en";
  const cmd = async (op, payload) => {
    const response = await page.request.post(fixture.url + "/super-kanban/api/command",
      { headers:{ Origin:fixture.url }, data:{ op, payload } });
    assert.ok(response.ok(), await response.text());
    return (await response.json()).data;
  };
  const initial = fixture.readState().tasks.find(task => task.id === "t_delivery");
  await cmd("task.addSubtask", { id:initial.id, text:"Checklist item to review", expectedUpdatedAt:initial.updatedAt });
  const project = await cmd("project.create", { name:"Review project with an intentionally very long name whose tail does not fit" });
  await page.setViewportSize({ width:en ? 320 : 1260, height:800 });
  await page.goto(fixture.url + "/?lang=" + lang);
  const card = page.locator('.sk-card[data-task-id="t_delivery"] .sk-card-open');
  await card.click();
  const drawer = page.locator(".sk-drawer");
  const main = drawer.locator("footer .primary");
  await main.waitFor();
  assert.equal(await drawer.getAttribute("data-window-drag-exclude"), "");
  assert.equal(await main.count(),1);
  assert.equal((await main.innerText()).trim(), en ? "Review checklist (1 remaining)" : "查看剩余 1 项子任务");
  assert.ok(await main.evaluate(el => { const r=el.getBoundingClientRect();return r.left>=0 && r.right<=innerWidth && r.bottom<=innerHeight; }));
  assert.ok(await drawer.locator(".sk-acceptance-summary").evaluate(el =>
    Boolean(el.compareDocumentPosition(el.closest(".sk-drawer-body").querySelector(".sk-drawer-inline-props")) & Node.DOCUMENT_POSITION_FOLLOWING)));
  assert.equal(await drawer.getByText(en ? "No key facts yet" : "暂无关键事实",{exact:true}).count(),0);
  assert.equal(await drawer.getByRole("button",{name:en ? "Open session" : "打开会话",exact:true}).count(),1);
  await main.focus(); await page.keyboard.press("Enter");
  await drawer.locator(".sk-subtask-toggle:focus").waitFor();
  assert.equal(await drawer.locator(".sk-subtask-toggle:focus").getAttribute("aria-pressed"),"false");
  await drawer.locator(".sk-props-fold > summary").click();
  const selector = drawer.getByRole("combobox",{ name: en ? "Project" : "所属项目", exact:true });
  await selector.selectOption(project.id);
  await page.waitForFunction(id => [...document.querySelectorAll(".sk-drawer-prop-row select")].some((el) => el.value === id && !el.disabled),project.id);
  assert.equal(fixture.readState().tasks.find(task=>task.id===initial.id).projectId,project.id);
  const priority = drawer.getByRole("combobox", { name: en ? "Priority" : "优先级", exact: true });
  if (en) {
    await priority.selectOption("P1");
    await page.waitForFunction(() => [...document.querySelectorAll(".sk-drawer-prop-row select")].some((el) => el.value === "P1" && !el.disabled));
  } else {
    const field = drawer.getByRole("group", { name: "优先级", exact: true });
    await field.getByRole("button", { name: "高 P1", exact: true }).click();
    await field.locator('button[aria-pressed="true"]:not(:disabled)').filter({ hasText: /^高 P1$/ }).waitFor();
  }
  assert.equal(fixture.readState().tasks.find(task=>task.id===initial.id).priority,"P1");
  assert.ok(await selector.evaluate((el) => {
    const frame = el.closest(".sk-drawer").getBoundingClientRect();
    return [...el.closest(".sk-drawer-inline-props").querySelectorAll("select,input")].every((field) => {
      const box = field.getBoundingClientRect();
      return box.left >= frame.left && box.right <= frame.right;
    });
  }));
  await page.keyboard.press("Escape");
  await drawer.waitFor({state:"detached"});
  const originalScope=initial.projectId;
  for(const mode of ["board","list"]){
    await page.evaluate(({id,mode})=>{
      localStorage.setItem("dsh-super-kanban:view:page",mode);
      localStorage.setItem("dsh-super-kanban:filters",JSON.stringify({ project:id, activity:"all", query:"impossible-search-value" }));
    },{id:originalScope,mode});
    await page.goto(fixture.url+"/?lang="+lang);
    const empty=page.locator(".sk-task-empty");
    await empty.getByRole("heading",{ name:en ? "No matching tasks" : "没有匹配的任务", exact:true }).waitFor();
    const clear=empty.getByRole("button",{ name:en ? "Clear search term" : "清除关键词", exact:true });
    assert.equal(await empty.getByRole("button").count(),1);
    assert.match(await empty.innerText(),en ? /Try a different search/ : /换个关键词/);
    await clear.focus(); await page.keyboard.press("Enter");
    await page.waitForFunction(()=>document.activeElement?.matches(".sk-card-open,.sk-task-row-main"));
    const filters=await page.evaluate(()=>JSON.parse(localStorage.getItem("dsh-super-kanban:filters")));
    assert.equal(filters.project,originalScope);
    assert.equal(filters.activity,"all");
    assert.equal(filters.query,"");
  }
}
