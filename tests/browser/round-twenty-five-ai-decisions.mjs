import assert from "node:assert/strict";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const stateUrl = "**/super-kanban/api/state*";
const commandUrl = "**/super-kanban/api/command";
const baseState = async (page, fixture) => (await page.request.get(fixture.url + "/super-kanban/api/state?maintenance=summary")).json();

// Mount the actual conversation menu and overlay without mounting a main board.
function conversationShell() {
  const React = window.React, slots = new Map();
  window.__ModuleLoader__ = { load({ factory }) {
    factory(() => React).apply({
      get: key => key === "locale" ? { getSnapshot: () => ({ active: "zh" }) } : undefined,
      effect: setup => setup(),
      slots: {
        inject(_, register) { const entries = register(); if (entries?.next) Array.from(entries); },
        register({name}, render) { slots.set(name, render); },
      },
    });
    window.ReactDOM.createRoot(document.getElementById("root")).render(React.createElement(React.Fragment, null,
      slots.get("conversation.session.header.utilities")({ sessionId: "local-fixture" }), slots.get("shell.overlay")({})));
  } };
}

export async function verifyOverlayAiRecovery(page, fixture) {
  const baseline = await baseState(page, fixture);
  const [a,b,c] = ["a","b","c"].map(id => ({provider:"fixture-" + id, model:"model-" + id}));
  let selected = a, picked = 0, requests = 0, settingsConflict = false;
  const bodies = [], dispatched = [];
  await page.route("**/host.js", r => r.fulfill({contentType:"application/javascript", body:"(" + conversationShell.toString() + ")()"}));
  await page.route(stateUrl, async r => {
    requests++;
    const [online, refreshed] = await page.evaluate(() => [
      window.__fixtureModelOnline === true, window.__fixtureModelRefresh === true,
    ]);
    if (refreshed) selected = a;
    return !online ? r.fulfill({status:503,json:{error:"offline",message:"offline fixture"}})
      : r.fulfill({json:{...baseline,settings:{...baseline.settings,aiProvider:selected.provider,aiModel:selected.model},aiRoute:{ok:true,...selected}}});
  });
  await page.route("**/super-kanban/api/ai/models*", r => r.fulfill({json:{catalogAvailable:true,
    providers:[a,b,c].map(v=>({id:v.provider})),models:[a,b,c].map(v=>({provider:v.provider,id:v.model}))}}));
  await page.route(commandUrl,r=>{
    if (r.request().postDataJSON()?.op !== "settings.model") return r.continue();
    picked++; settingsConflict = true;
    return r.fulfill({status:409,json:{error:"revision-conflict",message:"Synthetic concurrent settings edit"}});
  });
  await page.route("**/super-kanban/api/chat", r=>{
    const payload=r.request().postDataJSON(); bodies.push(payload);
    if (bodies.length===1) selected=b; // mirrored settings lag one deliberate click
    if (payload.expectedRoute && (payload.expectedRoute.provider!==selected.provider || payload.expectedRoute.model!==selected.model)) {
      return r.fulfill({status:409,json:{error:"route-changed",message:"模型已变更，未发送。请确认当前模型后再发送。"}});
    }
    dispatched.push(payload.input);
    return r.fulfill({contentType:"application/x-ndjson",body:[{type:"start",...selected},{type:"delta",text:"合成回答"},{type:"done"}]
      .map(value=>JSON.stringify(value)).join("\n")+"\n"});
  });
  const chat=page.getByRole("dialog",{name:"快聊",exact:true}), picker=page.getByRole("dialog",{name:"选择模型",exact:true});
  const open=async()=>{await button(page,"切换看板形态").click();await page.getByRole("menuitem",{name:"快聊",exact:true}).click();await chat.waitFor();};
  await page.goto(fixture.url);await open();
  const field=chat.locator(".sk-chat-composer textarea"), choose=button(chat,"切换模型");
  await field.fill("本地草稿，不能发给未确认的服务商");
  await field.press("Enter");
  assert.equal(await button(chat,"发送").isDisabled(),true,"without /state no recipient has been verified");
  assert.equal(await choose.isDisabled(),true); assert.equal(bodies.length,0);
  await page.keyboard.press("Escape");await chat.waitFor({state:"hidden"});await open();
  assert.equal(await field.inputValue(),"本地草稿，不能发给未确认的服务商");
  const reloadModel=button(chat,"重新读取模型");await reloadModel.waitFor();
  // Keep background refreshes offline until the retry click actually reaches the UI.
  await reloadModel.evaluate(button => button.addEventListener("click", () => {
    window.__fixtureModelOnline = true;
  }, { capture: true, once: true }));
  await reloadModel.click();await choose.filter({hasText:"model-a"}).waitFor();
  await field.press("Enter");await chat.getByRole("alert").filter({hasText:"未发送"}).waitFor();
  await choose.filter({hasText:"fixture-b / model-b"}).waitFor();
  assert.equal(await field.inputValue(),"本地草稿，不能发给未确认的服务商");
  assert.deepEqual(dispatched,[]);assert.deepEqual(bodies.map(x=>x.expectedRoute),[a]);
  await button(chat,"发送").click();await chat.getByText("合成回答",{exact:true}).waitFor();
  assert.deepEqual(dispatched,["本地草稿，不能发给未确认的服务商"]);assert.deepEqual(bodies.map(x=>x.expectedRoute),[a,b]);
  await choose.click();await picker.waitFor();
  const select=picker.getByRole("combobox"), value=v=>JSON.stringify([v.provider,v.model]);
  await select.selectOption(value(c));await button(picker,"应用模型").click();
  const manualRefresh=button(picker,"刷新模型设置"); await manualRefresh.waitFor();
  assert.ok(settingsConflict);
  // A 409 starts an automatic refresh. The button is visible but disabled
  // during that read. Only expose the next model on the user's retry click,
  // otherwise the automatic response can remove the button before the click.
  await manualRefresh.evaluate(button => button.addEventListener("click", () => {
    window.__fixtureModelRefresh = true;
  }, { capture: true, once: true }));
  const beforeRead=requests;
  await manualRefresh.click();await button(picker,"采用当前模型").waitFor();
  assert.ok(requests>beforeRead,"overlay conflict retry must actually read board settings");
  await button(picker,"采用当前模型").click(); assert.equal(await select.inputValue(),value(a));assert.equal(picked,1);
  assert.equal(await picker.getByText(/not a function/).count(),0);
  await button(picker,"取消").click();await chat.waitFor();await page.keyboard.press("Escape");
}

export async function verifyManualAiScanAndQuota(page,fixture) {
  const baseline=await baseState(page,fixture);
  const settings={...baseline.settings,aiEnabled:true,autoScan:false,dailyAiCallLimit:10};
  const aiRoute={ok:false,reason:"provider-unavailable",message:"Synthetic provider unavailable"};
  const receiptText="本次仅使用规则：所选模型服务商不可用。", early=new Date(Date.now()-5000).toISOString();
  let scan={...baseline.scan,state:"done",manual:true,first:false,mode:"incremental",resultKind:"complete",startedAt:early,finishedAt:early,
    aiDue:0,aiPending:0,aiBudgetUsed:0,aiFallbackReason:"provider-unavailable",newTasks:0,updatedTasks:0,message:"没有需要处理的会话"}, writes=0;
  await page.route(stateUrl,r=>r.fulfill({json:{...baseline,aiRoute,settings,scan,usage:{...baseline.usage,budgetUsed:10,calls:1}}}));
  await page.route(commandUrl, r=>{
    if (r.request().postDataJSON()?.op!=="scan.start") {writes++;return r.continue();}
    const now=new Date().toISOString();
    scan={...baseline.scan,state:"done",manual:true,first:false,mode:"incremental",resultKind:"complete",startedAt:now,finishedAt:now,
      newTasks:0,updatedTasks:0,aiDue:1,aiPending:1,aiCalls:0,aiFallbackReason:"provider-unavailable",message:receiptText};
    return r.fulfill({json:{ok:true,data:{}}});
  });
  await page.goto(fixture.url);
  const scanButton=page.locator(".sk-scan-button");
  await scanButton.waitFor();assert.equal(await scanButton.getAttribute("aria-label"),"从近期会话整理任务");
  await scanButton.hover();
  await page.getByRole("tooltip").filter({ hasText: /只用本地规则，不调用模型。.*Synthetic provider unavailable/ }).waitFor();
  assert.equal(await page.locator(".sk-scan-result").count(),0);
  await scanButton.click();
  const receipt=page.locator(".sk-scan-result");await receipt.getByText(receiptText,{exact:true}).waitFor();
  assert.equal(await receipt.getAttribute("data-tone"),"warn");
  await button(receipt,"选择模型").click();
  const model=page.getByRole("dialog",{name:"选择模型",exact:true});await button(model,"取消").click();
  await button(receipt,"收起提示").click();await receipt.waitFor({state:"hidden"});
  const direct=button(page,"设置");
  if(await direct.isVisible()) await direct.click();
  else {await button(page,"更多看板操作").click();await page.getByRole("menuitem",{name:"设置",exact:true}).click();}
  const form=page.getByRole("dialog",{name:"看板设置",exact:true});await form.getByText("今日分析额度已用完",{exact:true}).click();
  const usage=form.locator(".sk-usage"), limit=form.getByRole("combobox",{name:"每日分析额度",exact:true});
  const counts=()=>usage.locator(".sk-usage-row").first().innerText();
  assert.match(await counts(),/10\s*\/\s*10/);assert.match(await counts(),/剩余\s*0/);
  await limit.selectOption("50");
  assert.match(await counts(),/10\s*\/\s*10/);assert.match(await counts(),/剩余\s*0/);
  await usage.getByText(/保存后.*50.*40/).waitFor();assert.doesNotMatch(await usage.innerText(),/明日继续/);
  assert.equal(writes,0,"reviewing a possible budget must not change it");
}
