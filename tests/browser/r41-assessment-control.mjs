import assert from "node:assert/strict";
import english from "../../locales/en.mjs";

function labels(language) {
  const t = key => language === "en" ? english[key] : key;
  return {t, button:(root,key) => root.getByRole("button",{name:t(key),exact:true})};
}

// Normal DSH HTTP handlers, temporary fixture state. Only gate a click to reproduce a second window editing.
export async function verifyFieldProtection(page, url, language) {
  const {t,button} = labels(language);
  const endpoint = url + "/super-kanban/api/command", id = "t_delivery";
  const write = async (op,payload) => {
    const r = await page.request.post(endpoint,{headers:{origin:url},data:{op,payload}});
    assert.ok(r.ok(),await r.text()); return (await r.json()).data;
  };
  const read = async () => (await (await page.request.get(url + "/super-kanban/api/state")).json()).tasks.find(x=>x.id === id);
  const initial = await write("task.update",{id,patch:{},lockFields:["title","progress"]});
  const writes = [], lockGate = Promise.withResolvers(), conflictGate = Promise.withResolvers();
  let waiting = null;
  await page.route("**/super-kanban/api/command",async r => {
    const cmd = r.request().postDataJSON();
    if (["task.update","task.unlock","task.analyze"].includes(cmd.op)) {
      writes.push(cmd);
      if (writes.length === 1) { waiting?.(); await lockGate.promise; }
      if (writes.length === 2) { waiting?.(); await conflictGate.promise; }
    }
    return r.continue();
  });
  const root = page.locator('[data-super-kanban="page"]'), drawer = page.locator(".sk-drawer");
  const trace = drawer.locator(".sk-task-trace"), controls = trace.locator(".sk-field-protection");
  const shortcut = drawer.locator(".sk-status-protection");
  const card = root.locator('.sk-card[data-task-id="' + id + '"]');
  const lock = button(shortcut,"保持我选的状态"), unlock = button(shortcut,"允许重新分析时改状态");
  const box = key => controls.getByRole("checkbox",{name:t(key),exact:true});
  const receipt = controls.locator(".sk-field-lock-receipt");
  try {
    await page.setViewportSize({width:language === "en" ? 320 : 1320,height:740});
    await page.goto(url + "/?lang=" + language);
    await card.locator(".sk-card-open").press("Enter");
    await shortcut.getByText(t("重新分析时允许改状态"),{exact:true}).waitFor();
    assert.equal(await card.locator(".sk-card-lock[data-status-locked]").count(),0);
    await drawer.locator(".sk-props-fold > summary").press("Enter");
    await drawer.locator(".sk-lock-badge").press("Enter");
    await controls.locator("summary:focus").waitFor();
    assert.ok(await trace.evaluate(n=>n.open)); assert.ok(await controls.evaluate(n=>n.open));
    assert.deepEqual(writes,[],"the lock badge opens an explanation; it must never release fields");
    assert.equal(await box("标题").isChecked(),true); assert.equal(await box("进度").isChecked(),true);
    assert.ok(await controls.evaluate(n=>n.scrollWidth <= n.clientWidth + 1));
    let clicked = new Promise(resolve=>{waiting=resolve;});
    await box("标题").press("Space"); await clicked;
    await box("进度").evaluate(n=>n.click());
    assert.equal(await lock.getAttribute("aria-disabled"),"true");
    await lock.evaluate(n=>n.click());
    assert.deepEqual(writes,[{op:"task.unlock",payload:{id,expectedUpdatedAt:initial.updatedAt,fields:["title"]}}]);
    lockGate.resolve();
    await receipt.getByText(t("已取消「{0}」的保护。").replace("{0}",t("标题")),{exact:true}).waitFor();
    assert.deepEqual((await read()).lockedFields,["progress"]);
    assert.equal(await box("标题").isChecked(),false); assert.equal(await box("进度").isChecked(),true);
    clicked = new Promise(resolve=>{waiting=resolve;});
    await box("进度").press("Space"); await clicked;
    await write("task.update",{id,patch:{notes:"Concurrent human edit"}});
    conflictGate.resolve();
    await receipt.getByText(t("卡片已变化，请核对当前保护设置。"),{exact:true}).waitFor();
    assert.deepEqual((await read()).lockedFields,["progress"]); assert.equal(await box("进度").isChecked(),true);
    await box("优先级").press("Space");
    await receipt.getByText(t("已保护「{0}」。").replace("{0}",t("优先级")),{exact:true}).waitFor();
    assert.deepEqual((await read()).lockedFields.sort(),["priority","progress"]);
    assert.deepEqual(writes.map(w=>w.op),["task.unlock","task.unlock","task.update"]);
    await controls.locator("summary").press("Enter"); await button(drawer,"更多任务操作").press("Enter");
    await page.getByRole("menuitem",{name:t("查看字段保护"),exact:true}).press("Enter");
    await controls.locator("summary:focus").waitFor();
    assert.equal(writes.length,3,"inspection and readback do not rerun a model or write the card");
    const before = await read();
    await page.setViewportSize({width:320,height:740});
    await lock.press("Enter");
    await shortcut.getByText(t("重新分析不会改动状态"),{exact:true}).waitFor();
    await card.locator(".sk-card-lock[data-status-locked]").filter({hasText:t("状态已固定")}).waitFor();
    assert.ok(await box("状态").isChecked());
    const pinned = await read();
    assert.equal(pinned.status,before.status);
    assert.deepEqual(pinned.lockedFields.sort(),["priority","progress","status"]);
    assert.deepEqual(writes[3],{op:"task.update",payload:{id,patch:{},lockFields:["status"],expectedUpdatedAt:before.updatedAt}});
    assert.ok(await shortcut.evaluate(node=>node.scrollWidth<=node.clientWidth+1 &&
      node.parentElement.scrollWidth<=node.parentElement.clientWidth+1),"the full shortcut fits a 320px drawer");
    await unlock.press("Enter");
    await shortcut.getByText(t("重新分析时允许改状态"),{exact:true}).waitFor();
    await card.locator(".sk-card-lock[data-status-locked]").waitFor({state:"detached"});
    assert.equal(await box("状态").isChecked(),false);
    const restored = await read();
    assert.equal(restored.status,before.status);
    assert.deepEqual(restored.lockedFields.sort(),["priority","progress"]);
    assert.deepEqual(writes.slice(4),[{op:"task.unlock",payload:{id,fields:["status"],expectedUpdatedAt:pinned.updatedAt}}],
      "allowing reassessment changes only that lock without starting an assessment");
  } finally { lockGate.resolve(); conflictGate.resolve(); }
}

export async function verifyQuietAiOutcome(page, url, language) {
  const {t,button} = labels(language);
  const root = page.locator('[data-super-kanban="page"]');
  const baseline = await (await page.request.get(url + "/super-kanban/api/state")).json();
  const at = n => new Date(Date.now() + n).toISOString();
  const message = language === "en" ? "The provider was unavailable; remaining sessions used local rules." : "模型服务不可用，其余会话使用本地规则。";
  let current = {...baseline.scan,mode:"incremental",state:"done",resultKind:"complete",startedAt:at(-1000),finishedAt:at(-400),
    first:false,manual:false,trigger:"automatic",message,newTasks:0,updatedTasks:0,aiCalls:0,aiDue:1,aiPending:1,aiFallbackReason:"provider-unavailable"};
  const manual = {...current,manual:true,trigger:undefined,aiFallbackReason:null,aiDue:0,aiPending:0,
    newTasks:1,aiCalls:1,aiAttempts:2,message:"Earlier manual scan",startedAt:at(-3000),finishedAt:at(-2200)};
  const attempted = {...manual,aiAttempts:2,aiCalls:0,aiFailures:1,trigger:"manual",startedAt:at(-6000),finishedAt:at(-5500)};
  const old = {...manual,manual:false,aiAttempts:0,aiCalls:0,startedAt:at(-9000),finishedAt:at(-8200)};
  const writes = [], details = []; let preflight = "";
  await page.route(/\/super-kanban\/api\/state(?:\?.*)?$/,r=>r.fulfill({json:{...baseline,
    settings:{...baseline.settings,aiEnabled:true,autoScan:true,dailyAiCallLimit:10},scan:current,lastManualScan:manual,
    ...(preflight ? {aiRoute:{ok:preflight !== "offline",reason:preflight === "offline" ? "provider-unavailable" : null},
      usage:{...baseline.usage,budgetUsed:preflight === "quota" ? 10 : 0},
      tasks:baseline.tasks.map(task=>task.id === "t_delivery" ? {...task,primarySessionId:"test-session",sessions:[{id:"test-session"}]} : task)} : {})}}));
  await page.route("**/super-kanban/api/command",r=>{
    const cmd = r.request().postDataJSON();
    if (cmd.op === "scan.history") return r.fulfill({json:{ok:true,data:[current,manual,old,attempted]}});
    if (cmd.op === "scan.details") {
      details.push(cmd.payload.startedAt);
      const scan = [current,manual,old,attempted].find(x=>x.startedAt === cmd.payload.startedAt);
      assert.ok(scan); return r.fulfill({json:{ok:true,data:{scan,createdIds:[],updatedIds:[],
        failures:scan === current ? [{id:"synthetic-split",title:"Split task",reason:"split-subject-unmatched"}] : []}}});
    }
    writes.push(cmd.op); return r.continue();
  });
  await page.setViewportSize({width:language === "en" ? 320 : 1320,height:760});
  await page.goto(url + "/?lang=" + language);
  const chip = button(root,"查看自动扫描的分析问题"), dialog = page.getByRole("dialog",{name:t("扫描明细"),exact:true});
  await chip.waitFor(); assert.equal(await chip.innerText(),t("分析未完成"));
  assert.equal(await root.locator(".sk-scan-result").count(),0,"no repetitive full-width automatic banner or stale manual result");
  assert.equal(await page.locator(".sk-toasts").getByText(message).count(),0);
  await chip.press("Enter"); await dialog.getByText(message,{exact:true}).waitFor();
  assert.ok((await dialog.locator(".sk-scan-detail-scope").innerText()).includes(t("自动扫描")));
  await dialog.getByText(t("研判结果无法对应到具体卡片，原卡未改。可从任务详情单独重判。"),{exact:false}).waitFor();
  assert.ok((await dialog.locator(".sk-scan-detail-scope").innerText()).includes(t("未调用模型")));
  assert.deepEqual(details,[current.startedAt]);
  await button(dialog,"查看分析设置").press("Enter");
  const form = page.getByRole("dialog",{name:t("看板设置"),exact:true});
  const header = form.locator("[data-sk-ai-settings]:focus");
  await header.waitFor(); const bounds = await header.boundingBox(); assert.ok(bounds && bounds.y >= 0 && bounds.y < 740);
  await form.getByText(t("自动扫描也可调用模型；验收由你确认。"),{exact:false}).waitFor();
  await button(form,"取消").press("Enter");
  await button(root,"更多看板操作").press("Enter"); await page.getByRole("menuitem",{name:t("维护与备份"),exact:true}).press("Enter");
  const history = root.locator("details").filter({has:page.getByText(t("最近扫描记录"),{exact:true})});
  await history.locator("summary").press("Enter");
  const rows = history.locator(".sk-management-row"); await rows.nth(2).waitFor();
  assert.ok((await rows.nth(0).innerText()).includes(t("自动扫描"))); assert.ok((await rows.nth(1).innerText()).includes(t("手动扫描")));
  assert.ok(!(await rows.nth(2).innerText()).includes(t("自动扫描")));
  await button(rows.nth(2),"查看明细").press("Enter"); await dialog.getByText(t("触发方式未记录"),{exact:false}).waitFor();
  assert.ok(!(await dialog.locator(".sk-scan-detail-scope").innerText()).includes(t("未调用模型")),"unknown old counts do not prove no call");
  await button(dialog,"关闭").press("Enter"); await button(rows.nth(1),"查看明细").press("Enter");
  await dialog.getByText(t("收到 {0} 次模型研判").replace("{0}","1"),{exact:false}).waitFor();
  await button(dialog,"关闭").press("Enter"); await button(rows.nth(3),"查看明细").press("Enter");
  await dialog.getByText(t("模型已尝试 {0} 次，未返回研判").replace("{0}","2"),{exact:false}).waitFor();
  await button(dialog,"关闭").press("Enter");
  // A zero-work automatic scan must stay quiet even with an unavailable model.
  current = {...current,startedAt:at(-350),finishedAt:at(-300),aiDue:0,aiPending:0,newTasks:0,updatedTasks:0};
  await root.locator(".sk-maint-bar button").press("Enter");
  for (preflight of ["quota","offline"]) {
    await page.goto(url + "/?lang=" + language);
    await button(root,"从近期会话整理任务").waitFor(); assert.equal(await chip.count(),0);
    await root.locator('.sk-card[data-task-id="t_delivery"] .sk-card-open').press("Enter");
    const drawer = page.locator(".sk-drawer"), trace = drawer.locator(".sk-task-trace");
    await trace.locator(":scope > summary").press("Enter");
    await trace.getByText(t(preflight === "quota" ? "今日分析额度已用完。当前仅可用本地规则；不会代为验收。" :
      "当前模型不可用。仅可用本地规则；不会代为验收。"),{exact:true}).waitFor();
    await button(drawer,"关闭任务详情").press("Enter");
  }
  assert.deepEqual(writes,[],"inspection and switching views must not run a scan, spend a model call or save settings");
}
