import assert from "node:assert/strict";

export async function verifyResponsiveTaskChoices(page, fixture, lang = "zh") {
  const en = lang === "en";
  const n = en ? {status:"Status", backlog:"To do", done:"Done", priority:"Priority", props:"Task properties",
    ask:"Chat about this task", more:"More continuation actions", close:"Close task details",
    settings:"Settings", form:"Board settings", auto:"Automatic scans", interval:"Scan interval",
    period:"Recent task range", cancel:"Cancel", discard:"Discard and close", subtask:"Add subtask"}
    : {status:"状态", backlog:"待办", done:"已完成", priority:"优先级", props:"任务属性", ask:"就此任务快聊",
      more:"更多继续操作", close:"关闭任务详情", settings:"设置", form:"看板设置", auto:"自动扫描",
      interval:"扫描间隔", period:"近期任务范围", cancel:"取消", discard:"放弃修改并关闭", subtask:"新增子任务"};
  const role=(scope,kind,name)=>scope.getByRole(kind,{name,exact:true});
  const writes=[], track=req=>{ if (req.method()==="POST" && req.url().endsWith("/api/command")) writes.push(req.postDataJSON()); };
  page.on("request",track);
  const width=w=>page.setViewportSize({width:w,height:800});
  try {
    await width(1320); await page.goto(fixture.url+"/?lang="+lang);
    const drawer=page.locator(".sk-drawer"), footer=drawer.locator("footer"), cardId="t_extra_0";
    await page.locator('.sk-card[data-task-id="'+cardId+'"] .sk-card-open').click();
    const status=role(drawer,"group",n.status);
    await status.waitFor(); assert.equal(await status.getByRole("button").count(),4);
    const statusLock=drawer.locator(".sk-status-protection");
    // Independent tasks still expose protection, but dates take the first row.
    const properties = drawer.locator(".sk-props-fold > summary");
    assert.equal(await statusLock.isVisible(),false);
    await properties.click();
    await statusLock.getByText(en?"Unlocked":"未固定",{exact:true}).waitFor();
    await properties.click();
    assert.equal(await role(status,"button",n.backlog).getAttribute("aria-pressed"),"true");
    assert.equal(await role(drawer,"combobox",n.status).count(),0);
    const direct=role(footer,"button",n.ask), more=role(footer,"button",n.more);
    await direct.waitFor();
    assert.equal(await footer.locator(".primary").count(),1);
    await more.click(); assert.equal(await role(drawer,"menuitem",n.ask).count(),0); await page.keyboard.press("Escape");
    // Opening a contextual AI tool may not discard a subtask draft or start a model call.
    await drawer.locator(".sk-checklist-start").click();
    const draft=drawer.locator(".sk-subtask-add input"); await draft.fill("Draft to preserve");
    await direct.click();
    assert.equal(await page.locator(".sk-chat-composer").count(),0);
    assert.ok(await draft.evaluate(el=>el===document.activeElement));
    assert.equal(await draft.inputValue(),"Draft to preserve"); await draft.fill("");
    // A cramped drawer gets one accessible picker. Focus follows across both replacements.
    await role(status,"button",n.backlog).focus(); await width(320);
    const compact=role(drawer,"combobox",n.status); await compact.waitFor();
    await page.waitForFunction(()=>document.activeElement?.matches(".sk-drawer-status select"));
    assert.equal(await compact.inputValue(),"backlog"); assert.equal(await status.count(),0);
    assert.equal(await direct.count(),0); await more.click();
    assert.equal(await role(drawer,"menuitem",n.ask).count(),1); await page.keyboard.press("Escape");
    await compact.focus(); await width(1320);
    await status.locator('button[aria-pressed="true"]:focus').waitFor();
    assert.deepEqual(writes,[], "reading, resizing and guarded chat must not issue writes");
    const revision = fixture.readState().tasks.find(t=>t.id===cardId).updatedAt;
    const [response]=await Promise.all([
      page.waitForResponse(res=>res.url().endsWith("/api/command")&&res.request().postDataJSON()?.op==="task.update"),
      role(status,"button",n.done).click(),
    ]);
    assert.ok(response.ok(),await response.text());
    assert.deepEqual(response.request().postDataJSON().payload,{id:cardId,patch:{status:"done"},lockFields:["status"],expectedUpdatedAt:revision});
    await status.locator('button[aria-pressed="true"]:not(:disabled)').filter({hasText:n.done}).waitFor();
    assert.equal(fixture.readState().tasks.find(t=>t.id===cardId).status,"done");
    await statusLock.getByText(en?"Status locked":"状态已固定",{exact:true}).waitFor();
    await role(statusLock,"button",en?"Unlock status":"取消固定").waitFor();
    assert.deepEqual(writes.map(w=>w.op),["task.update"],"a manual move to Done must not also accept this card");
    await direct.focus(); await width(320); await more.locator(":scope:focus").waitFor();
    await role(drawer,"button",n.close).click(); await width(1320);
    const settings=role(page,"button",n.settings);
    await settings.waitFor(); // The resized toolbar has settled and exposes Settings directly.
    await settings.click();
    const form=role(page,"dialog",n.form); await form.waitFor();
    const auto=role(form,"switch",n.auto);
    if(await auto.getAttribute("aria-checked")!=="true") await auto.click();
    const interval=role(form,"group",n.interval); await interval.waitFor();
    assert.equal(await interval.getByRole("button").count(),4);
    assert.equal(await role(form,"combobox",n.period).count(),1,"a seven-value list stays compact");
    const next=interval.locator('button[aria-pressed="false"]').first(); await next.click();
    const selected=await interval.locator('[aria-pressed="true"]').innerText();
    await interval.locator('[aria-pressed="true"]').focus(); await width(320);
    const narrowInterval=role(form,"combobox",n.interval); await narrowInterval.waitFor();
    await page.waitForFunction(()=>document.activeElement?.matches(".sk-setting-choice select"));
    assert.equal(await narrowInterval.locator("option:checked").innerText(),selected);
    await role(form,"button",n.cancel).click(); await role(page,"button",n.discard).click();
    assert.deepEqual(writes.map(w=>w.op),["task.update"],"changing a choice in settings only edits the draft");
  } finally { page.off("request",track); }
}
