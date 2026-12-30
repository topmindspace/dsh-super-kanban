import assert from "node:assert/strict";

export async function verifyQuietStartupScan(page, url) {
  const state = await (await page.request.get(url + "/super-kanban/api/state")).json();
  const at = new Date(Date.now() - 2700).toISOString();
  let scan = {
    ...state.scan, state: "done", mode: "full", first: true, manual: false, trigger: "automatic",
    resultKind: "complete", startedAt: at, finishedAt: at, newTasks: 0, updatedTasks: 0,
    message: "首次自动扫描完成，已有任务均无变化",
  };
  const details = [];
  await page.route(/\/super-kanban\/api\/state(?:\?.*)?$/, route => route.fulfill({ json: { ...state, scan } }));
  await page.route("**/super-kanban/api/command", route => {
    const { op, payload } = route.request().postDataJSON();
    if (op !== "scan.details") return route.continue();
    details.push(payload);
    return route.fulfill({ json: { ok: true, data: { scan, createdIds: [], updatedIds: [], failures: [] } } });
  });
  await page.goto(url + "/?lang=zh");
  const receipt = page.getByRole("button", { name: "查看本次扫描明细", exact: true });
  const banner = page.locator(".sk-scan-result");
  await receipt.waitFor();
  assert.equal(await receipt.innerText(), "未发现变化");
  assert.equal(await banner.count(), 0);
  assert.equal(details.length, 0);
  await receipt.click();
  const dialog = page.getByRole("dialog", { name: "扫描明细", exact: true });
  await dialog.getByText(scan.message, { exact: true }).waitFor();
  assert.match(await dialog.locator(".sk-scan-detail-scope").innerText(), /自动扫描/);
  assert.deepEqual(details, [{ startedAt: at }]);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await receipt.waitFor();

  // The same automatic scan with an actual update still merits a banner.
  scan = { ...scan, updatedTasks: 1, message: "首次自动扫描已更新一项任务" };
  await page.reload();
  await banner.getByRole("button", { name: "查看明细", exact: true }).waitFor();
  assert.equal(await receipt.count(), 0);

  // A new installation with no conversations should lead with the task form.
  // Its successful 0/0 receipt is still available alongside the import actions.
  state.tasks = [];
  scan = { ...scan, updatedTasks: 0, processed: 0, total: 0, aiPending: 0, message: "扫描完成：0/0 个会话" };
  await page.reload();
  await page.locator("[data-sk-view=today]").click();
  await page.locator(".sk-start-scan summary").click();
  await receipt.waitFor();
  assert.equal(await banner.count(), 0);
  await receipt.click();
  await dialog.getByText(scan.message, { exact: true }).waitFor();
}

// A scoped external refresh is a scan mutation, not dismiss-and-forget navigation.
export async function verifyScopedScanReceipt(page, fixture) {
  const origin = fixture.url;
  const state = await (await page.request.get(origin + "/super-kanban/api/state")).json();
  const at = new Date(Date.now()-2700).toISOString(), workspaceId = "fixture-scan-scope";
  let scan = {
    ...state.scan, state:"done", mode:"incremental", manual:true, trigger:"manual",
    resultKind:"partial", startedAt:at,finishedAt:at,workspaceId,workspaceTitle:"Fixture scan scope",
    externalSourceIssues:[{tool:"opencode",status:"failed",reason:"permission",count:1}],
    message:"部分来源尚未刷新",
  };
  await page.route(/\/super-kanban\/api\/state(?:\?.*)?$/, r=>r.fulfill({json:{...state,scan}}));
  const gate = Promise.withResolvers(), posted = Promise.withResolvers();
  const calls = [];
  await page.route("**/super-kanban/api/command",async r=>{
    const {op,payload} = r.request().postDataJSON();
    if(op==="scan.details") return r.fulfill({json:{ok:true,data:{scan,createdIds:[],updatedIds:[],failures:[]}}});
    if(op!=="scan.start") return r.continue();
    calls.push(payload);
    if(calls.length===1){
      posted.resolve();
      await gate.promise;
      return r.fulfill({status:409,json:{ok:false,error:"busy",message:"测试：另一轮扫描正在进行"}});
    }
    scan={...scan,state:"running",finishedAt:null,resultKind:null,phase:"discover",startedAt:new Date().toISOString()};
    return r.fulfill({json:{ok:true,data:{accepted:true,workspaceId,startedAt:scan.startedAt}}});
  });
  await page.goto(origin);
  await page.locator(".sk-scan-result").getByRole("button",{name:"查看明细",exact:true}).click();
  const dialog = page.getByRole("dialog",{name:"扫描明细",exact:true});
  const rescan = dialog.getByRole("button",{name:"重新扫描此范围",exact:true});
  await rescan.waitFor();
  try {
    await rescan.evaluate(el=>{el.click();el.click();});
    await posted.promise;
    assert.equal(await dialog.isVisible(),true,"start receipt pending must not dismiss failure details");
    assert.equal(await rescan.isDisabled(),true);
    gate.resolve();
    await page.getByText(/另一轮扫描正在进行/).waitFor();
    assert.ok(await dialog.isVisible(),"rejected scoped refresh must retain the original scan details");
    assert.match(state.scanScope, /^[a-f0-9]{64}$/);
    const expected = {mode:"incremental",workspaceId,expectedScope:state.scanScope,expectedRoute:null};
    assert.deepEqual(calls,[expected]);
    await rescan.click();
    await dialog.waitFor({state:"hidden"});
    assert.deepEqual(calls,[expected,expected],"retry must never fall back to a full-board refresh");
    await page.locator(".sk-scan-banner.is-scanning").getByText("扫描 Fixture scan scope",{exact:true}).waitFor();
  }finally{gate.resolve();}
}

export async function verifyExternalCreationFilter(page, fixture) {
  const baseline = await (await page.request.get(fixture.url + "/super-kanban/api/state")).json();
  const source = baseline.tasks[0], now = Date.now();
  const card = (id, attrs) => ({
    ...source, id, title:id, status:"backlog", attention:null, artifacts:[], lastActivityAt:now,
    ...attrs,
  });
  const tasks = [
    card("r43-manual-import", {creationSource:"local-tool",creationTrigger:"manual",history:[{kind:"create",by:"user"}]}),
    card("r43-auto-import", {creationSource:"local-tool",history:[{kind:"create",by:"source"}]}),
    card("r43-ordinary-manual", {creationSource:"manual",history:[]}),
    card("r43-unknown", {creationSource:null,origin:"manual",history:[]}),
  ];
  await page.route(/\/super-kanban\/api\/state(?:\?.*)?$/,r=>r.fulfill({json:{...baseline,tasks}}));
  await page.goto(fixture.url);
  const ids = () => page.locator(".sk-card").evaluateAll(els => els.map(el=>el.dataset.taskId).sort());
  await page.locator(".sk-card").first().waitFor();
  assert.deepEqual(await ids(), tasks.map(t=>t.id).sort());
  const toolbar = page.getByRole("button",{name:"筛选任务",exact:true});
  await toolbar.click();
  const panel = page.locator(".sk-filter-popover");
  await panel.getByRole("button",{name:"手动",exact:true}).click();
  assert.deepEqual(await ids(),["r43-manual-import","r43-ordinary-manual"]);
  await panel.getByRole("button",{name:"自动建卡",exact:true}).click();
  assert.deepEqual(await ids(),["r43-auto-import"]);
  await panel.getByRole("button",{name:"全部",exact:true}).last().click();
  assert.deepEqual(await ids(),tasks.map(t=>t.id).sort(), "unknown legacy origin remains visible without inventing an origin");
}
