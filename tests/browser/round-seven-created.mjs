import assert from "node:assert/strict";

export async function verifyCreatedTaskReceipt(page, fixture) {
  const origin = fixture.url;
  const send = async (op,payload) => {
    const response = await page.request.post(origin + "/super-kanban/api/command", { headers:{ Origin:origin }, data:{ op,payload } });
    assert.ok(response.ok(), await response.text()); return (await response.json()).data;
  };
  const filters = () => page.evaluate(() => JSON.parse(localStorage.getItem("dsh-super-kanban:filters")));
  const route = async (fs,mode,lang) => {
    await page.evaluate(({ fs,mode }) => {
      localStorage.setItem("dsh-super-kanban:filters",JSON.stringify(fs));
      localStorage.setItem("dsh-super-kanban:view:page",mode);
    },{ fs,mode });
    await page.goto(origin + "/?lang=" + lang);
  };
  const name = "Receipt twin";
  await page.goto(origin);
  const project = await send("project.create",{ name:"Receipt QA" });
  const old = await send("task.create",{ title:name, projectId:project.id, priority:"P0", goal:"Old twin only" });
  await page.setViewportSize({ width:390,height:740 });
  // First prove a normal, narrow create stays in its column without an extra modal/banner.
  const clean = await send("project.create",{ name:"Empty receipt project" });
  await route({ project:clean.id, activity:"recent" },"board","zh");
  const createZh = async (text,goal) => {
    await page.getByRole("button",{ name:"新建任务",exact:true }).first().click();
    const dialog = page.getByRole("dialog",{ name:"新建任务",exact:true });
    await dialog.getByLabel("标题",{ exact:true }).fill(text);
    if (goal) {
      await dialog.getByText("备注、目标与验收条件",{ exact:true }).click();
      await dialog.getByLabel("目标 / 说明（可选）",{ exact:true }).fill(goal);
    }
    await dialog.getByRole("button",{ name:"创建任务",exact:true }).click();
    await dialog.waitFor({ state:"hidden" });
  };
  await page.clock.install();
  await createZh("First visible task");
  await page.locator(".sk-card-open").filter({ hasText:"First visible task" }).waitFor();
  assert.equal(await page.locator(".sk-create-receipt").count(),0);
  const receipt = page.locator(".sk-toast").filter({ hasText: clean.name });
  assert.match(await receipt.innerText(), /First visible task/);
  const open = receipt.getByRole("button", { name: "打开任务" });
  await open.focus();
  await page.clock.fastForward(6000);
  assert.ok(await open.isVisible(), "a receipt must not time out while its action has focus");
  await open.press("Enter");
  await page.locator(".sk-drawer").getByRole("heading", { name: "First visible task", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  const prefs = { project:project.id, activity:"history", query:"only-previous-results", priority:"P0" };
  await route(prefs,"board","zh"); await createZh(name,"Exact newly created twin");
  const notice = page.locator(".sk-create-receipt");
  await notice.getByText(`「${name}」已加入「${project.name}」，不在当前筛选结果中。`, { exact: true }).waitFor();
  const go = notice.getByRole("button",{ name:"打开任务",exact:true });
  assert.equal(await page.getByRole("dialog").count(),0);
  assert.ok((await notice.innerText()).includes(project.name));
  assert.equal(await page.locator(".sk-toast").filter({ hasText: project.name }).count(), 0,
    "a persistent receipt must not compete with a second toast");
  assert.ok(await notice.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await go.scrollIntoViewIfNeeded();
  assert.ok(await go.evaluate(b => { const r=b.getBoundingClientRect(); return r.left>=0 && r.right<=innerWidth; }));
  await go.focus(); await page.keyboard.press("Enter");
  const drawer = page.locator(".sk-drawer[role=dialog]");
  await drawer.locator(".sk-task-purpose").getByText("Exact newly created twin",{ exact:true }).waitFor();
  assert.equal(await drawer.getByText("Old twin only",{ exact:true }).count(),0);
  await drawer.getByRole("button",{ name:"关闭任务详情",exact:true }).click();
  await drawer.waitFor({ state:"hidden" }); await go.waitFor();
  for (const [k,v] of Object.entries(prefs)) assert.equal((await filters())[k],v);
  const twins = fixture.readState().tasks.filter(t => t.title===name);
  assert.equal(twins.length,2); assert.ok(twins.find(t => t.id!==old.id && t.goal?.text==="Exact newly created twin"));
  await notice.getByRole("button",{name:"关闭创建提示",exact:true}).click(); await notice.waitFor({state:"hidden"});

  // Inline capture under a P0 filter writes a P2 task. The new action must not steal the next title.
  await page.setViewportSize({width:1200,height:810});
  await route({ project:project.id, activity:"all", priority:"P0" },"board","en");
  const col=page.locator(".sk-col").filter({has:page.getByRole("button",{name:"Create task in “To do”", exact:true})});
  await col.locator(".sk-col-add").click();
  const fast=col.locator(".sk-col-quickadd input");
  await fast.fill("Hidden inline capture"); await fast.press("Enter");
  await notice.getByText(/Added “Hidden inline capture” to “Receipt QA”. Your filters hide this task/).waitFor();
  assert.ok(await fast.evaluate(n=>n===document.activeElement));
  await fast.fill("Keep typing"); assert.equal(await fast.inputValue(),"Keep typing");
  await notice.getByRole("button",{name:"Open task",exact:true}).click();
  await drawer.getByRole("heading",{name:"Hidden inline capture",exact:true}).waitFor();
  await drawer.getByRole("button",{name:"Close task details",exact:true}).click();
  await drawer.waitFor({state:"hidden"});
  assert.equal((await filters()).priority,"P0"); assert.equal(await fast.inputValue(),"Keep typing");

  // With the default large fixture the new P0 sorts on page one, while the reader stays on page two.
  if (fixture.readState().tasks.length > 50) {
    await route({ activity:"all" },"list","en");
    const pager=page.locator(".sk-collection-pager");
    await pager.getByRole("button",{name:/next page/i}).click();
    const range=await pager.locator("span").innerText();
    await page.getByRole("button",{name:"New task",exact:true}).first().click();
    const dialog=page.getByRole("dialog",{name:"New task",exact:true});
    await dialog.getByLabel("Title",{exact:true}).fill("Created on another page");
    await dialog.locator(".sk-new-extras summary").click();
    await dialog.getByRole("button",{name:"Urgent P0",exact:true}).click();
    await dialog.getByRole("button",{name:"Create task",exact:true}).click();
    await dialog.waitFor({state:"hidden"});
    await notice.getByText(/This task is not on the current page/i).waitFor();
    assert.equal((await pager.locator("span").innerText()).split("–")[0],range.split("–")[0]);
    // The footer may gain one total/row; it must not navigate back to the newly sorted first page.
    assert.ok(await pager.getByRole("button",{name:/previous page/i}).isEnabled());
  }
}
