import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

// All tool references, task details and host state are generated for this fixture.
export async function verifyTaskBrief(page, url, language) {
  const t = key => language === "en" ? en[key] : key;
  const base = await (await page.request.get(url + "/super-kanban/api/state")).json();
  const hasFile = {id:"file_1", name:"handoff.txt", size:7, tool:"antigravity", nativeId:"fake-id",
    sessionTitle:"Synthetic original", excerpt:"manual file excerpt"};
  const ref = {tool:"antigravity", nativeId:"test-session-identifier", directory:"/synthetic/private-folder",
    title:"Storyboard outline", at:Date.now()-3600000};
  const bare = { ...base.tasks[0], title:"Storyboard outline", creationSource:"local-tool", creationTrigger:"manual",
    primarySessionId:null, sessions:[], sessionContext:null, progress:null, status:"backlog", attention:null,
    acceptanceCriteria:"", artifacts:[], goal:null, issues:[], subtasks:[], keyFacts:[], nextSteps:[], evidence:[],
    localFiles:[], externalRefs:[ref], history:[], lockedFields:[], ai:null };
  let card=bare;
  const data=route=>route.fulfill({json:{...base,tasks:[card]}});
  const commands=[], watch=req=>{ if(req.method()==="POST" && req.url().endsWith("/api/command")) commands.push(req.postDataJSON().op); };
  const endpoint=/\/super-kanban\/api\/state(?:\?.*)?$/;
  await page.route(endpoint,data);page.on("request",watch);
  const drawer=page.locator(".sk-drawer"), foot=drawer.locator("footer"), lead=drawer.locator(".sk-drawer-lead"),
    source=drawer.locator(".sk-external-source"), tech=source.locator(".sk-source-connection"),
    input=drawer.getByRole("textbox",{name:t("新增子任务"),exact:true}), trace=drawer.locator(".sk-task-trace");
  const btn=(scope,key)=>scope.getByRole("button",{name:t(key),exact:true});
  async function open() {
    await page.setViewportSize({width:1280,height:800});
    await page.goto(url+"/?lang="+language);
    await page.locator('.sk-card[data-task-id="'+bare.id+'"] .sk-card-open').click();
    await page.setViewportSize({width:language==="en"?405:320,height:750});
    await lead.waitFor();
  }
  try {
    await open();
    await lead.getByText(t("这里只带入了会话标题和活动时间，没有导入对话正文。"),{exact:true}).waitFor();
    await lead.locator(".sk-source-jump").getByText(/Antigravity/i).waitFor();
    assert.equal(await lead.locator("time").getAttribute("datetime"),new Date(ref.at).toISOString(),"source activity is not a last-sync timestamp");
    assert.equal(await lead.locator(".sk-drawer-progress").count(),0,"missing progress is not 0%");
    assert.equal(await input.count(),0);
    assert.equal(await source.locator(".sk-source-row strong").isVisible(),false);
    assert.equal(await foot.locator(".primary").count(),1); assert.equal(await foot.locator(".primary").innerText(),t("补充任务目标"));
    assert.equal(await btn(foot,"继续此任务").count(),0);
    await foot.locator(".primary").press("Enter");
    const goal=drawer.getByRole("textbox",{name:t("目标"),exact:true});
    assert.ok(await goal.evaluate(node=>node===document.activeElement),"opens the goal, not the title field");
    assert.equal(await goal.inputValue(),"");
    await btn(foot,"取消").press("Enter"); assert.ok(await foot.locator(".primary").evaluate(node=>node===document.activeElement));
    await lead.locator(".sk-source-jump").press("Enter");
    assert.ok(await source.evaluate(el=>el.open)); assert.ok(await source.locator(":scope > summary").evaluate(el=>el===document.activeElement));
    assert.equal(await tech.evaluate(el=>el.open),false);
    assert.ok(!(await drawer.innerText()).includes(ref.nativeId) && !(await drawer.innerText()).includes(ref.directory));
    await tech.locator("summary").press("Enter");
    await tech.getByText(ref.directory,{exact:true}).waitFor(); await tech.getByText(ref.nativeId,{exact:true}).waitFor();
    await trace.locator(":scope > summary").press("Enter");
    await trace.getByText(t("从本地工具手动建卡"),{exact:true}).waitFor();
    assert.equal(await btn(trace,"重新分析").count(),0);
    await drawer.locator(".sk-checklist-start").press("Enter"); assert.ok(await input.evaluate(el=>el===document.activeElement));
    const overflow=await drawer.evaluate(el=>el.scrollWidth-el.clientWidth);assert.ok(overflow<=1);
    await btn(foot,"更多继续操作").click();
    await drawer.getByRole("menuitem",{name:t("在 DSH 中起草"),exact:true}).waitFor(); await page.keyboard.press("Escape");
    card={...bare, creationTrigger:undefined, creationSource:"manual", goal:{text:"Decide the first three scenes"}, localFiles:[hasFile]};
    await open(); await lead.locator(".sk-task-purpose").getByText(card.goal.text,{exact:true}).waitFor();
    assert.equal(await lead.getByText(t("这里只带入了会话标题和活动时间，没有导入对话正文。"),{exact:true}).isVisible(),false);
    await drawer.locator(".sk-drawer-files").getByText(hasFile.name,{exact:true}).waitFor();
    assert.equal(await foot.locator(".primary").innerText(),t("继续此任务"));
    await btn(foot,"更多继续操作").click();
    await drawer.getByRole("menuitem",{name:t("查看来源记录"),exact:true}).press("Enter");
    assert.ok(await source.evaluate(el=>el.open));
    assert.ok(await source.locator(":scope > summary").evaluate(el=>el===document.activeElement));
    await trace.locator(":scope > summary").press("Enter"); await trace.getByText(t("手动建卡"),{exact:true}).waitFor();
    card={...bare, goal:{text:"Decide the first three scenes"}};
    await open();
    assert.equal(await foot.locator(".primary").innerText(),t("继续此任务"));
    assert.deepEqual(commands,[],"opening, inspecting, and drafting a goal must not read a transcript, write a card, or call a model");
  } finally {page.off("request",watch); await page.unroute(endpoint,data);}
}
