import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

export async function verifyOrientation(page, url, fixture, language) {
  const t = (key,...v) => (language === "en" ? en[key] : key).replace(/\{(\d+)\}/g,(_,i)=>v[i]);
  const by = (root,role,key,...v) => root.getByRole(role,{name:t(key,...v),exact:true});
  const k = fixture.readState().projects[0];
  const cmd = async (op,payload) => {
    const r=await page.request.post(url+"/super-kanban/api/command",{headers:{Origin:url},data:{op,payload}});
    assert.ok(r.ok(),await r.text()); return (await r.json()).data;
  };
  await cmd("project.create",{name:"Second board"});
  await cmd("project.create",{name:"Archived board",archived:true});
  const crashes=[]; page.on("pageerror",err=>crashes.push(err.message));
  await page.addInitScript(()=>localStorage.setItem("sk:project-discovery","off"));
  await page.setViewportSize({width:1320,height:865});
  if (language === "en") await page.route("**/host.js", async route => {
    const response = await route.fetch();
    await route.fulfill({response, body:'document.documentElement.lang = "en-GB";\n' + await response.text()});
  });
  await page.goto(url+"/?lang="+language);
  const root=page.locator('[data-super-kanban="page"]');
  const card=root.locator('.sk-card[data-task-id="t_extra_0"]'), within=by(root,"combobox","按项目或工作区筛选");
  await card.locator(".sk-card-ws").getByText(k.name,{exact:true}).or(card.getByText(k.name,{exact:true})).first().waitFor();
  const before=(await card.boundingBox()).height;
  await within.selectOption(k.id); await root.locator(".sk-title-v3").getByText(k.name,{exact:true}).or(root.getByRole("heading",{name:k.name,level:1})).first().waitFor();
  assert.equal(await card.locator(".sk-card-ws").count(),0,"a project is already named by the page and scope selector");
  assert.ok((await card.boundingBox()).height <= before-8,"plain scoped cards do not reserve a second row");
  const attention=root.locator('[data-task-id="t_delivery"]');
  assert.ok(await attention.getByRole("button",{name:/report\.md/}).isVisible(),"hiding redundant context never hides the deliverable");
  await within.selectOption(""); await card.getByText(k.name,{exact:true}).waitFor();

  const go=async mode=>{
    const direct=root.locator('[data-sk-view="'+mode+'"]'); if(await direct.isVisible()) await direct.press("Enter");
    else await by(root,"combobox","更多视图").selectOption(mode);
  };
  if (language === "en") assert.equal(await root.locator('[data-sk-view="projects"]').innerText(), "Projects");
  await go("projects");
  await root.getByRole("heading",{name:t("项目总览"),level:1,exact:true}).waitFor();
  await root.locator(".sk-stats-total").getByText(t("工作区 {0} · 在用项目 {1}",0,2),{exact:true}).waitFor();
  await page.keyboard.press("/"); const projectQuery=by(root,"textbox","搜索项目或工作区");
  assert.ok(await projectQuery.evaluate(el=>document.activeElement===el));
  await projectQuery.fill("Archived board");
  await root.locator(".sk-project-archive[open]").getByRole("heading",{name:"Archived board"}).waitFor();
  await by(root,"button","清除搜索").press("Enter"); assert.ok(await projectQuery.evaluate(el=>document.activeElement===el));
  await go("list"); await within.selectOption(k.id);
  const needle=by(root,"textbox","搜索任务、会话或标签"); assert.equal(await needle.inputValue(),"","project search never leaks into task filters");
  const review=root.locator(".sk-list-controls input[type=checkbox]").first(); await review.check();
  let trigger=by(root,"button","筛选任务"); await trigger.click();
  const panel=root.locator(".sk-filter-popover"), done=by(panel,"button","完成");
  await panel.getByText(t("匹配任务：{0}",1),{exact:true}).waitFor();
  await done.press("Enter"); await review.uncheck(); await go("board");

  // Short embedded DSH pane within a tall browser; the visible range is not 54vh.
  await page.setViewportSize({width:320,height:865});
  await page.addStyleTag({content:"#root{height:415px!important}"});
  trigger=by(root,"button","搜索与筛选任务"); await trigger.press("Enter");
  const search=by(panel,"textbox","搜索任务、会话或标签"); await search.fill("missing-card");
  await panel.getByText(t("匹配任务：{0}",0),{exact:true}).waitFor();
  const clear=by(panel,"button","清空筛选"); await clear.press("Enter");
  assert.ok(await search.evaluate(el=>el===document.activeElement));
  await panel.getByText(t("匹配任务：{0}",8),{exact:true}).waitFor();
  await panel.getByRole("button",{name:t("紧急")+" P0",exact:true}).press("Enter");
  await panel.getByText(t("匹配任务：{0}",0),{exact:true}).waitFor();
  await done.focus();
  const fit=await done.evaluate(el=>{const r=el.getBoundingClientRect(),page=el.closest(".sk-page"),body=el.closest(".sk-filter-popover").querySelector(".sk-filter-choices");
    return {hit:el===document.elementFromPoint(r.x+r.width/2,r.y+r.height/2),inside:r.bottom<page.getBoundingClientRect().bottom,outer:page.scrollTop,scrollable:body.scrollHeight>body.clientHeight};});
  assert.deepEqual(fit,{hit:true,inside:true,outer:0,scrollable:true});
  await page.keyboard.press("Escape"); await panel.waitFor({state:"hidden"}); assert.ok(await trigger.evaluate(el=>el===document.activeElement));
  const strip=by(root,"region","已启用筛选"); await by(strip,"button","清空筛选").press("Enter");
  assert.ok(await trigger.evaluate(el=>el===document.activeElement)); assert.equal(await within.inputValue(),k.id);

  // An explicitly chosen Connections panel owns its visit even if the
  // automatic first preview settles late. Returning to Recent still previews.
  const sourceModal=page.locator(".sk-source-modal"), gate=Promise.withResolvers();
  const endpoint="**/super-kanban/api/command"; let previews=0;
  const hold=async route=>{if(route.request().postDataJSON()?.op==="source.preview" && !previews++){await gate.promise;} await route.continue();};
  await page.route(endpoint,hold);
  try {
    const reading = page.waitForRequest(r => r.url().endsWith("/api/command") && r.postDataJSON()?.op === "source.preview");
    await by(root,"button","查看本地会话").first().click(); await reading;
    const tabs=sourceModal.locator(".sk-source-mode-tabs");
    const manage=by(tabs,"button","连接与同步（{0}）",1), recent=by(tabs,"button","近期会话");
    await manage.press("Enter"); await sourceModal.locator(".sk-source-conn-card").waitFor();
    const settled=page.waitForResponse(r=>r.url().endsWith("/api/command")&&r.request().postDataJSON()?.op==="source.preview");
    gate.resolve();await settled;await sourceModal.locator(".sk-source-conn-card input:not(:disabled)").first().waitFor();
    assert.equal(await manage.getAttribute("aria-pressed"),"true");assert.equal(await sourceModal.locator(".sk-source-results").count(),0);
    await recent.press("Enter"); await sourceModal.locator(".sk-source-row").first().waitFor(); assert.equal(await recent.getAttribute("aria-pressed"),"true");
  } finally {gate.resolve();await page.unroute(endpoint,hold);}
  await sourceModal.locator('.sk-source-results[aria-busy="false"]').waitFor();
  await page.keyboard.press("Escape"); await sourceModal.waitFor({state:"hidden"});

  // Second phase of the very same visit: the rows are ready but the board
  // readback is still pending. Navigation must never blink disabled between
  // pointer-down and click, while every settings write remains disabled.
  let armed = false; const readbackGate = Promise.withResolvers();
  const stateRoute = /\/super-kanban\/api\/state(?:\?|$)/;
  const delayState = async route => { if (armed) await readbackGate.promise; await route.continue(); };
  const armAfterPreview = async route => {
    if (route.request().postDataJSON()?.op !== "source.preview") return route.continue();
    const response = await route.fetch(); armed = true; await route.fulfill({response});
  };
  await page.route(stateRoute,delayState); await page.route(endpoint,armAfterPreview);
  try {
    const boardRead = page.waitForRequest(r => armed && stateRoute.test(r.url()));
    await by(root,"button","查看本地会话").first().click(); await boardRead;
    await sourceModal.locator('.sk-source-results[aria-busy="true"] .sk-source-row').first().waitFor();
    const manage=by(sourceModal.locator(".sk-source-mode-tabs"),"button","连接与同步（{0}）",1);
    assert.ok(await manage.isEnabled()); await manage.click();
    const binding=sourceModal.locator(".sk-source-conn-card").first(); await binding.waitFor();
    assert.ok(await binding.getByRole("checkbox").first().isDisabled()); assert.ok(await by(binding,"button","断开连接").isDisabled());
    if (language === "en") {
      assert.ok(await by(sourceModal,"button","关闭").isEnabled());
      await page.keyboard.press("Escape");
      await sourceModal.waitFor({state:"hidden"});
    } else {
      readbackGate.resolve(); await binding.locator("input:not(:disabled)").first().waitFor();
      assert.equal(await manage.getAttribute("aria-pressed"),"true");
    }
  } finally { readbackGate.resolve(); await page.unroute(endpoint,armAfterPreview); await page.unroute(stateRoute,delayState); }
  assert.deepEqual(crashes,[]);
}
