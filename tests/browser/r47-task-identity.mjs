import assert from "node:assert/strict";

// Restore through an independent owner while the user remains in the live list.
// Same ID + new creation time is a different card; renaming the same card is not.
export async function verifyTaskSelectionIdentity(page, fixture, language) {
  const en = language === "en", w = (zh, english) => en ? english : zh;
  const button = (area, name) => area.getByRole("button", {name, exact:true});
  const act = async (op, payload) => {
    const r = await page.request.post(fixture.url + "/super-kanban/api/command",
      {headers:{Origin:fixture.url}, data:{op,payload}});
    assert.ok(r.ok(), await r.text()); return (await r.json()).data;
  };
  const restore = async state => {
    const backup = {state}; await act("backup.restore", {backup, ...await act("backup.preview", {backup})});
  };
  const original = fixture.readState(), [a,b] = original.tasks;
  a.createdAt = new Date(Date.now()-86400000).toISOString(); b.createdAt = a.createdAt;
  a.title = "Open design brief"; b.title = "Release checklist";
  await restore(original);
  const replacement = structuredClone(original);
  replacement.tasks[0].title = "Unrelated replacement";
  replacement.tasks[0].createdAt = new Date(Date.now()-2000).toISOString();
  replacement.tasks[1].title = "Edited checklist";
  const [nextA,nextB] = replacement.tasks;
  await page.setViewportSize({width:en?320:1180,height:780});
  await page.goto(fixture.url + "/?lang=" + language);
  const list = button(page,w("列表","List"));
  const more = page.getByRole("combobox",{name:w("更多视图","More views"),exact:true});
  await list.or(more).first().waitFor();
  if (await list.isVisible()) await list.click(); else await more.selectOption("list");
  const rows = page.locator(".sk-task-row"), drawer = page.locator(".sk-drawer");
  const row = id => rows.locator('xpath=self::*[@data-task-id="'+id+'"]');
  const check = id => row(id).getByRole("checkbox");
  const title = (id,v) => row(id).locator(".sk-task-row-title").filter({hasText:v}).waitFor();
  const actMenu = row(a.id).locator(".sk-quick-trigger");
  const bar = page.locator(".sk-batchbar.is-active");
  const posted = [];
  page.on("request", r=>{
    if (r.method()==="POST" && r.url().endsWith("/api/command")) posted.push(r.postDataJSON());
  });
  await check(a.id).check(); await check(b.id).check();
  const originalCheckbox = await check(a.id).elementHandle();
  await actMenu.press("Enter"); await page.getByRole("menu").waitFor();
  await restore(replacement); await title(a.id,nextA.title); await title(b.id,nextB.title);
  const observations = {menu:await page.getByRole("menu").count(),checkedA:await check(a.id).isChecked(),checkedB:await check(b.id).isChecked()};
  observations.retainedOldNode = await originalCheckbox.evaluate(el=>el.isConnected);
  if (observations.menu) await page.keyboard.press("Escape");
  await button(bar,w("归档","Archive")).click(); await bar.waitFor({state:"hidden"});
  observations.sent = posted.filter(p=>p.op==="task.batch").map(p=>p.payload.ids);
  observations.archivedReplacement = fixture.readState().tasks.find(t=>t.id===a.id).archived === true;
  const undo = button(page, w("撤销归档", "Undo archive"));
  await undo.waitFor();
  await restore(original); await title(a.id,a.title);
  assert.equal(await undo.count(), 0, "a restored board should drop the stale archive undo immediately");
  await row(a.id).locator(".sk-task-row-main").press("Enter"); await drawer.getByRole("heading",{name:a.title,exact:true}).waitFor();
  const rename = structuredClone(original); rename.tasks[0].title = "Renamed same card";
  await restore(rename); await drawer.getByRole("heading",{name:rename.tasks[0].title,exact:true}).waitFor();
  await restore(replacement); await title(a.id,nextA.title);
  observations.switchedDrawer = await drawer.count();
  assert.deepEqual(observations,{menu:0,checkedA:false,checkedB:true,retainedOldNode:false,sent:[[b.id]],archivedReplacement:false,switchedDrawer:0});
  // The new object can still be opened, but only by a fresh deliberate action.
  await row(a.id).locator(".sk-task-row-main").press("Enter");
  await drawer.getByRole("heading",{name:nextA.title,exact:true}).waitFor();
  await button(drawer,w("关闭任务详情","Close task details")).press("Enter"); await drawer.waitFor({state:"hidden"});
  await check(a.id).check(); await check(b.id).check();
  const before = fixture.readState(), revisions = Object.fromEntries(before.tasks.map(t=>[t.id,t.updatedAt]));
  const late = structuredClone(before);
  late.tasks.find(t=>t.id===a.id).createdAt = new Date(Date.now()+2000).toISOString();
  const endpoint = fixture.url + "/super-kanban/api/command";
  const batch = req=>req.method()==="POST" && req.url()===endpoint && req.postDataJSON()?.op==="task.batch";
  const intervene = async route=>{ if(batch(route.request())) await restore(late); await route.continue(); };
  await page.route(endpoint,intervene);
  try {
    const [res] = await Promise.all([page.waitForResponse(r=>batch(r.request())),button(bar,w("归档","Archive")).click()]);
    assert.equal(res.status(),409,"a restoration between activation and the actual write must reject the entire batch");
    assert.deepEqual(res.request().postDataJSON().payload.revisions,revisions);
    assert.ok(fixture.readState().tasks.every(t=>!t.archived));
  } finally {await page.unroute(endpoint,intervene);}
}
