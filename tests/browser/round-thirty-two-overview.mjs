import assert from "node:assert/strict";

// Only the fixture read model is substituted. Opening a reported issue is navigation, never a command.
export async function verifyOverviewChoices(page, fixture, language) {
  const en = language === "en";
  const state = await (await page.request.get(fixture.url + "/super-kanban/api/state")).json();
  const source = state.tasks.find(task => task.id === "t_delivery"), projectId = source.projectId;
  const seed = { ...source, status:"in_progress", attention:null, subtasks:[], issues:[], progress:null, artifacts:[],
    sessions:[], primarySessionId:null, sessionContext:null, acceptanceCriteria:"", lastActivityAt:Date.now() };
  const steps = [{id:"s1",text:"Collected",done:true},{id:"s2",text:"Reviewed",done:false}];
  const issue = {id:"why",text:"Missing sign-off",severity:"high"};
  const records = [
    {id:"unknown",title:"No estimate yet"},
    {id:"zero",title:"Measured zero",progress:0},
    {id:"estimated",title:"Estimate",progress:38,ai:{engine:"llm"}},
    {id:"subtasks",title:"Checklist",progress:93,subtasks:steps},
    {id:"manual",title:"Manual override",progress:70,subtasks:steps,lockedFields:["progress"]},
    {id:"history",title:"Previous turn",sessionContext:{sessionId:"previous",pendingUserSeq:48},subtasks:steps},
    {id:"blocked",title:"Reported issue",status:"blocked",issues:[issue]},
    {id:"no-record",title:"No reported issue",status:"blocked",nextSteps:["Waiting for confirmation"]},
    {id:"done",title:"Finished",status:"done",completionBasis:"user",progress:100},
  ];
  const model = {...state,tasks:records.map(task => ({...seed,...task})),projects:[...state.projects,{id:"empty",name:"Empty scope"}]};
  await page.route(/\/super-kanban\/api\/state(?:\?.*)?$/, route => route.fulfill({json:model}));
  const writes = [];
  page.on("request", r => { if (r.method()==="POST" && r.url().endsWith("/api/command")) writes.push(r.postDataJSON().op); });
  let view = "board";
  await page.route("**/host.js",async route => {
    const original = await route.fetch();
    return route.fulfill({response:original,body:'localStorage.setItem("dsh-super-kanban:view:page",'+JSON.stringify(view)+');\n'+await original.text()});
  });
  await page.setViewportSize({width:en?320:1320,height:860});
  const go = async v => { view=v; await page.goto(fixture.url+"/?lang="+language); };
  const tab = async label => {
    const button = page.locator(".sk-status-tabs").getByRole("tab",{name:label});
    if(await button.count()) await button.click();
  };
  const card = id => page.locator('.sk-card[data-task-id="'+id+'"]');
  const row = id => page.locator('.sk-task-row[data-task-id="'+id+'"]');
  await go("board");
  await page.locator(".sk-card-open").first().waitFor();
  const create = page.locator(".sk-header-actions").getByRole("button", { name: en ? "New task" : "新建任务", exact: true });
  assert.equal(await create.innerText(), en ? "New" : "新建任务");
  assert.ok(await create.evaluate(button => {
    const rect = button.getBoundingClientRect();
    return rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth;
  }));
  await tab(en?/^In progress/i:/^进行中/);
  await card("zero").waitFor();
  const expected = [
    ["zero","0%","0"], ["estimated",en?"Estimated 38%":"估计 38%","38"],
    ["subtasks",en?"Subtasks 1/2":"子任务 1/2","50"], ["manual",en?"Manual 70%":"手动 70%","70"],
  ];
  for(const [id,label,value] of expected){
    const progress = card(id).getByRole("progressbar");
    assert.equal(await progress.innerText(),label); // no hover needed for either language
    assert.equal(await progress.getAttribute("aria-valuenow"),value);
    assert.equal(await progress.getAttribute("aria-valuetext"),label);
    assert.ok(await progress.evaluate(el => el.scrollWidth <= el.clientWidth+1));
  }
  assert.equal(await card("unknown").getByRole("progressbar").count(),0);
  assert.equal(await card("history").getByRole("progressbar").count(),0);
  await card("history").getByText(en?"Previous subtasks: 1/2":"历史子任务：1/2",{exact:true}).waitFor();
  assert.equal(await card("subtasks").getByText(en?"Subtasks 1/2":"子任务 1/2",{exact:true}).count(),1);
  await tab(en?/^Blocked/i:/^受阻/);
  await card("blocked").waitFor();
  assert.ok(await card("blocked").evaluate(el => {
    const css = getComputedStyle(el);
    return css.borderInlineStartWidth === css.borderInlineEndWidth &&
      css.borderInlineStartColor === css.borderInlineEndColor;
  }), "blocked tasks communicate through the issue text and action, not a colored edge");
  const issueName = en?"View issues":"查看问题";
  const jumpAndReturn = async link => {
    await link.focus(); await link.press("Enter");
    await page.locator(".sk-work-issues[open] > summary:focus").waitFor();
    await page.locator(".sk-work-issues").getByText("Missing sign-off",{exact:true}).waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await link.evaluate(el=>el===document.activeElement),"return to the issue trigger, not the card title");
  };
  await jumpAndReturn(card("blocked").getByRole("button",{name:issueName+" · Reported issue",exact:true}));
  assert.equal(await card("no-record").locator(".sk-card-issue-link").count(),0);

  await go("attention");
  await row("blocked").waitFor();
  const lead = row("blocked").locator(".sk-attention-actions .primary");
  assert.equal(await lead.count(),1);
  assert.equal(await lead.innerText(),issueName);
  await jumpAndReturn(lead);
  assert.equal(await row("no-record").getByRole("button",{name:issueName,exact:true}).count(),0);
  await go("list");
  await row("manual").waitFor();
  for(const [id,label] of expected) assert.ok((await row(id).locator(".sk-task-row-meta").innerText()).includes(label));
  assert.doesNotMatch(await row("history").locator(".sk-task-row-meta").innerText(),/1\/2|%/);
  assert.deepEqual(writes,[], "review navigation does not dispatch any commands");
  await go("projects");
  const project = name => page.locator(".sk-project-card").filter({has:page.getByRole("heading",{name,exact:true})});
  const populated = project(state.projects.find(p=>p.id===projectId).name), empty = project("Empty scope");
  await empty.waitFor();
  assert.equal(await empty.locator(".sk-project-ratio,.sk-project-progress").count(),0);
  await empty.getByText(en?"No tasks yet":"暂无任务",{exact:true}).waitFor();
  assert.equal(await populated.locator(".sk-project-ratio").innerText(),en?"1/9 done":"完成 1/9");
  assert.equal(await populated.locator(".sk-project-progress i").evaluate(el=>el.style.width),"11%");
  const attention = populated.locator(".sk-project-attention");
  await attention.getByText(/Reported issue|No reported issue/).waitFor();
  for (const colors of ["none", "active"]) {
    await page.emulateMedia({forcedColors: colors});
    for (const card of [populated, empty]) assert.ok(await card.evaluate(el => {
      const css = getComputedStyle(el);
      return css.borderInlineStartWidth === css.borderInlineEndWidth &&
        css.borderInlineStartColor === css.borderInlineEndColor && css.boxShadow === "none";
    }), "project state never changes the side borders");
    assert.ok(await attention.evaluate(el => {
      const r=el.getBoundingClientRect(), p=el.closest(".sk-project-card").getBoundingClientRect();
      return r.width>0 && r.x>=p.x && r.right<=p.right && el.scrollWidth<=el.clientWidth+1;
    }), "long reasons remain available without squeezing the action off a narrow card");
  }
  await page.emulateMedia({forcedColors:"none"});
  assert.equal(await empty.locator(".sk-project-attention").count(),0);
  await attention.focus();
  assert.ok(await attention.evaluate(el=>document.activeElement===el && getComputedStyle(el).outlineStyle!=="none"));
  await attention.press("Enter");
  await page.locator(".sk-work-issues[open] > summary:focus").waitFor();
  await page.locator(".sk-work-issues").getByText("Missing sign-off", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await attention.and(page.locator(":focus")).waitFor();
  assert.deepEqual(writes.filter(op => op !== "source.matches"),[], "project auto-discovery is read-only");
  // R47: the editable, bounded sample does not stand in for the full native checklist.
  for (const [id,coverage,done,total] of [["unknown","partial",1,1],["zero","clipped",12,13]]) {
    const record = model.tasks.find(task => task.id === id);
    Object.assign(record, {primarySessionId:"native", sessionContext:{sessionId:"native",todoCoverage:coverage,todoDone:done,todoTotal:total},
      subtasks:[{id:"shown",text:"Visible checkbox",source:"todo",sessionId:"native",done:true}], progress:coverage==="clipped"?92:null});
  }
  for (const id of ["subtasks","manual"]) {
    const task = model.tasks.find(task => task.id === id);
    Object.assign(task, {origin:"auto",primarySessionId:"native", sessionContext:{sessionId:"native",verificationPending:true},
      attention:id==="manual"?"acceptance":"review", artifacts:[{kind:"deliverable",name:"result.md",path:"result.md"}],
      lockedFields:id==="manual" ? ["progress","status"] : ["progress"],
      pinned:id==="manual", progress:id==="manual" ? 70 : null,
      subtasks:[{id:"checked",text:"Collected",source:"todo",sessionId:"native",done:true}]});
  }
  const pending = en?"Pending verification":"待验证", manual = en?"Manual 70%":"手动 70%";
  await go("board"); await tab(en?/^In progress/i:/^进行中/); await card("unknown").waitFor();
  assert.equal(await card("subtasks").getByRole("progressbar").count(),0);
  await card("subtasks").getByText(pending,{exact:true}).waitFor();
  assert.doesNotMatch(await card("subtasks").innerText(),/1\/1|%/);
  assert.equal(await card("manual").getByRole("progressbar").innerText(),manual);
  assert.ok(await card("manual").evaluate(node => {
    const title = node.querySelector(".sk-card-open");
    return title.clientWidth > node.clientWidth * 0.65 && node.scrollWidth <= node.clientWidth + 1;
  }), "pin and status lock leave room for the title and its keyboard target");
  for (const [id,label] of [["subtasks",pending],["manual",manual]]) {
    assert.equal(await card(id).locator(".sk-card-accept").count(),0);
    await card(id).locator(".sk-card-open").click();
    assert.equal(await page.locator(".sk-drawer-progress").innerText(),label);
    const drawer = page.locator(".sk-drawer");
    await drawer.getByText(en?"Finish verification and review the results":"补齐验证并核对结果",{exact:true}).first().waitFor();
    await drawer.getByText("result.md",{exact:true}).first().waitFor();
    await drawer.getByRole("button",{name:en?"Accept":"确认验收",exact:true}).waitFor();
    assert.equal(await drawer.locator(".sk-acceptance-summary").count(),0);
    assert.doesNotMatch(await drawer.locator("footer .primary").innerText(),/Accept|确认验收/);
    const shortcut = page.locator(".sk-status-protection");
    if (id==="manual") await shortcut.getByRole("button",{name:en?"Restore automatic status":"恢复自动判断",exact:true}).waitFor();
    else await shortcut.getByText(en?"Automatic":"自动判断",{exact:true}).waitFor();
    if (id==="subtasks") await page.locator(".sk-work-checklist").getByText(
      en?"All items are checked, but verification still needs confirmation":"待办已勾完，验证结果仍待确认",{exact:true}).waitFor();
    await page.keyboard.press("Escape");
  }
  assert.equal(await card("unknown").getByRole("progressbar").count(),0);
  assert.doesNotMatch(await card("unknown").innerText(),/1\/1|100%/);
  const clipped = card("zero").getByRole("progressbar");
  assert.equal(await clipped.getAttribute("aria-valuenow"),"92");
  const fullLabel = en?"Session checklist 12/13":"会话待办 12/13";
  assert.equal(await clipped.innerText(),fullLabel);
  await card("unknown").locator(".sk-card-open").click();
  await page.locator(".sk-drawer-progress").getByText(en?"Unknown progress":"进度未知",{exact:true}).or(
    page.locator(".sk-drawer-progress").filter({hasText: en ? /unknown/i : /进度未知/})).first().waitFor();
  await page.keyboard.press("Escape");
  await go("list"); await row("zero").waitFor();
  assert.ok((await row("subtasks").locator(".sk-task-row-meta").innerText()).includes(pending));
  assert.doesNotMatch(await row("subtasks").locator(".sk-task-row-meta").innerText(),/1\/1|%/);
  assert.ok((await row("manual").locator(".sk-task-row-meta").innerText()).includes(manual));
  await row("manual").getByText(en?/Status locked/:/状态已固定/).waitFor();
  assert.equal((await row("subtasks").innerText()).split(pending).length, 2);
  await row("subtasks").getByRole("checkbox").press("Space");
  const bar = page.locator(".sk-batchbar.is-active");
  await bar.getByRole("status").filter({hasText:en?/need verification/:/尚待核实/}).waitFor();
  assert.equal(await bar.getByRole("button",{name:en?"Accept selected tasks":"批量验收"}).count(),0);
  assert.ok((await row("zero").locator(".sk-task-row-meta").innerText()).includes(fullLabel));
  assert.doesNotMatch(await row("unknown").locator(".sk-task-row-meta").innerText(),/1\/1|100%/);

}
