import assert from "node:assert/strict";

export async function verifyScheduledWork(page,fixture) {
  let reads=0, histories=0;
  const endpoint="**/super-kanban/api/native-schedules?**";
  await page.route(endpoint, async route => {
    const url=new URL(route.request().url()); assert.equal(route.request().method(),"GET");
    if(url.searchParams.has("id")) {
      histories++; assert.equal(url.searchParams.get("id"),"series-a");
      return route.fulfill({json:{ok:true,availability:"ready",limited:true,records:[1,2,3].map(i=>({
        messageId:"m"+i,sessionId:"s"+i,deliveredAt:"2030-01-0"+i+"T08:00:00.000Z"}))}});
    }
    reads++; return route.fulfill({json:{ok:true,availability:"ready",hasNext:false,page:1,entries:[
      {id:"series-a",title:"周一巡检",status:"active",repeat:true,nextAt:"2030-01-07T08:00:00.000Z",lastAt:null,sessionBusy:true},
      {id:"series-b",title:"周一巡检",status:"paused",repeat:true,nextAt:null,lastAt:null}]}});
  });
  await page.goto(fixture.url);
  await page.locator("[data-sk-board-views] select").selectOption("list");
  await page.getByRole("button",{name:"按到期日",exact:true}).click();
  const view=page.locator("details.sk-native-schedules"), toggle=view.locator(":scope > summary");
  await toggle.waitFor(); assert.equal(reads,0); assert.equal(histories,0);
  await toggle.focus(); await page.keyboard.press("Enter");
  const a=view.getByRole("button",{name:/周一巡检/});
  await a.first().waitFor(); assert.equal(await a.count(),2); assert.equal(reads,1); assert.equal(histories,0);
  assert.equal(await view.getByText("投递会话尚未空闲",{exact:true}).count(),1);
  await a.first().click();
  await view.getByText("投递表示消息已送入会话；完成情况请看该次会话。").waitFor();
  assert.equal(await view.getByRole("button",{name:"打开此次投递的会话"}).count(),3);
  assert.equal(await view.getByText("已暂停",{exact:true}).count(),1); assert.equal(histories,1);
  await toggle.click(); await view.getByText("投递表示消息已送入会话；完成情况请看该次会话。").waitFor({state:"detached"});
  await page.unroute(endpoint);
  await toggle.click(); await view.getByText("当前 DSH 未提供定时任务读取接口。").waitFor();
  assert.equal(fixture.readState().tasks.some(t=>t.title==="周一巡检"),false);
}

// A read can finish after the user has already left the list. Only restore a focus we still own.
export async function verifyScheduleReadFocus(page,fixture) {
  const requests=[];
  let gate=null, nextBody=null;
  await page.route("**/super-kanban/api/native-schedules?**",async route=>{
    const u=new URL(route.request().url()), n=u.searchParams.get("page");
    assert.equal(route.request().method(),"GET"); requests.push(u.search);
    if (gate) await gate.promise;
    return route.fulfill({json:nextBody || (n ? {ok:true,availability:"ready",page:Number(n),hasNext:n==="1",
      entries:[{id:"s"+n,title:"Scheduled "+n,status:"active",repeat:true}]} :
      {ok:true,availability:"ready",records:[{messageId:"m",sessionId:"s",deliveredAt:"2030-01-01T00:00:00.000Z"}]})});
  });
  const hold=()=>{let release;const promise=new Promise(r=>{release=r;});gate={promise,release};return ()=>{const g=gate;gate=null;g.release();};};
  await page.goto(fixture.url+"/?lang=en"); await page.locator("[data-sk-board-views] select").selectOption("list");
  await page.getByRole("button",{name:"By due date",exact:true}).click();
  const list=page.locator(".sk-native-schedules"), outer=list.locator("summary"), next=list.getByRole("button",{name:"Next page"}),
    refresh=list.locator(".sk-native-refresh"), retry=list.locator(".sk-native-retry");
  assert.equal(requests.length,0);await outer.click();
  await next.waitFor(); let release=hold();
  await next.press("Enter"); await list.getByRole("status").waitFor();
  assert.ok(await list.locator(".sk-native-series").evaluate(el=>el===document.activeElement));
  release();const second=list.getByRole("button",{name:/Scheduled 2/});await second.waitFor();
  assert.ok(await second.evaluate(el=>el===document.activeElement)); await list.getByText("Page 2",{exact:true}).waitFor();
  nextBody={ok:true,availability:"error"};
  await refresh.press("Enter");await retry.waitFor(); assert.ok(await retry.evaluate(el=>el===document.activeElement));
  nextBody=null;await retry.press("Enter");await refresh.waitFor();assert.ok(await refresh.evaluate(el=>el===document.activeElement));
  nextBody={ok:true,availability:"error"};await second.click();await retry.waitFor();
  nextBody=null; await retry.press("Enter");const delivery=list.locator(".sk-native-receipts button");await delivery.waitFor();
  assert.ok(await delivery.evaluate(el=>el===document.activeElement));
  release=hold();const prev=list.getByRole("button",{name:"Previous page"});await prev.press("Enter");
  await list.getByRole("status").waitFor();await outer.focus();release();
  await list.getByRole("button",{name:/Scheduled 1/}).waitFor();
  assert.ok(await outer.evaluate(el=>el===document.activeElement),"finishing a read must not steal focus");
  assert.equal(requests.filter(q=>q.includes("id=")).length,2,"read a history only when opened or retried");
}
