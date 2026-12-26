import assert from "node:assert/strict";

const button = (where,name) => where.getByRole("button",{name,exact:true});

// Keep the real right-pane slot mounted while the shell switches its current conversation.
function sideHost() {
  const React = window.React, h = React.createElement;
  const sessionRows = {"draft-a":{title:"合成会话 A"},"draft-b":{title:"合成会话 B"}};
  window.__ModuleLoader__ = {load({factory}) {
    let side;
    const services = {locale:{getSnapshot:()=>({active:"zh"})},sessions:{list:{getSnapshot:()=>({phase:"ready",byId:sessionRows})}}};
    factory(()=>React).apply({get:key=>services[key],effect:setup=>setup(),slots:{
      inject(_key,setup){const it=setup();if(it?.next)Array.from(it);},
      register({name},render){if(name==="sidebar.right.pane.tab")side=render;}}});
    function Shell() {
      const [sessionId,setSession] = React.useState("draft-a");
      window.draftSession = id => ReactDOM.flushSync(()=>setSession(id));
      return h("div",{id:"side","data-session":sessionId,style:{height:"100vh",width:"620px"}},
        side({sessionId,useTabInfo:()=>({tab:{visible:true}})}));
    }
    ReactDOM.createRoot(document.getElementById("root")).render(h(Shell));
  }};
}
export async function verifyTaskDraftSource(page,fixture) {
  await page.route("**/host.js",route=>route.fulfill({contentType:"text/javascript",body:"("+sideHost.toString()+")()"}));
  const posted=[];
  page.on("request",req=>{
    if(req.method()==="POST"&&req.url().endsWith("/super-kanban/api/command")&&req.postDataJSON()?.op==="task.create")
      posted.push(req.postDataJSON().payload);
  });
  await page.goto(fixture.url);
  const side=page.locator("#side"), form=side.getByRole("dialog",{name:"新建任务",exact:true});
  const title=form.getByLabel("标题",{exact:true}), notes=form.locator('[data-planning-field="notes"]');
  const link=form.getByRole("checkbox",{name:"关联会话：合成会话 A",exact:true});
  await button(side,"新建任务").first().click();
  await title.fill("在原会话写好的草稿");
  await form.getByText("备注、目标与验收条件",{exact:true}).click(); await notes.fill("要给 A，不要给 B");
  await page.evaluate(()=>window.draftSession("draft-b"));
  const displayedOriginal = await link.count()===1 && await link.isChecked();
  // A typed session-reader refusal is not a lost write. Keep the draft editable,
  // including the reviewed source, and let the user submit the same task normally.
  await page.evaluate(() => {
    const original = window.fetch.bind(window);
    let refused = false;
    window.fetch = (url, init) => {
      if (!refused && init?.method === "POST" && JSON.parse(init.body).op === "task.create") {
        refused = true;
        return Promise.resolve(Response.json({ok:false, error:"session-read-unavailable", message:"暂时无法读取会话，请稍后重试。"}, {status:503}));
      }
      return original(url, init);
    };
  });
  await button(form,"创建任务").click();
  await side.getByText("创建失败：暂时无法读取会话，请稍后重试。", {exact:true}).waitFor();
  assert.equal(fixture.readState().tasks.some(task => task.title === "在原会话写好的草稿"), false);
  assert.equal(await notes.inputValue(),"要给 A，不要给 B");
  await link.uncheck(); await link.check();
  await button(form,"创建任务").click(); await form.waitFor({state:"detached"});
  const first=fixture.readState().tasks.find(task=>task.title==="在原会话写好的草稿");
  assert.equal(first?.primarySessionId,"draft-a","a reused sidebar must not silently attach an existing draft to the next conversation");
  assert.ok(displayedOriginal); assert.equal(first.notes,"要给 A，不要给 B");
  assert.deepEqual(posted.map(x=>x.sessionId),["draft-a"]);

  await page.evaluate(()=>window.draftSession("draft-a"));
  await button(side,"新建任务").first().click(); await title.fill("同一份草稿改为独立任务");
  await form.getByText("备注、目标与验收条件",{exact:true}).click(); await notes.fill("不需要返回外层重填");
  await link.uncheck();
  assert.equal(await title.inputValue(),"同一份草稿改为独立任务"); assert.equal(await notes.inputValue(),"不需要返回外层重填");
  await button(form,"创建任务").click(); await form.waitFor({state:"detached"});
  const cards=fixture.readState().tasks;
  const independent=cards.find(task=>task.title==="同一份草稿改为独立任务");
  assert.ok(independent); assert.equal(independent.primarySessionId,null); assert.deepEqual(independent.sessions,[]);
  assert.equal(independent.notes,"不需要返回外层重填"); assert.equal(cards.filter(t=>t.primarySessionId==="draft-a").length,1);
  assert.equal(posted.length,2); assert.equal(posted[1].sessionId,undefined);
  // A successful linked write can look lost on the wire. Keep its source locked and replay exactly once.
  await page.evaluate(()=>{
    window.draftSession("draft-b");
    const original = window.fetch.bind(window); let dropped = false;
    window.fetch = async (url,opts) => {
      if (!dropped && opts?.method === "POST" && typeof opts.body === "string" &&
          JSON.parse(opts.body)?.op === "task.create") {
        const response = await original(url,opts); if (!response.ok) return response;
        await response.text(); dropped=true; throw new TypeError("Synthetic acknowledgement loss");
      }
      return original(url,opts);
    };
  });
  await button(side,"新建任务").first().click(); await title.fill("收到相同回执的会话卡");
  await button(form,"创建任务").click();
  const retry=button(form,"核对并重试创建"); await retry.waitFor();
  const originalSource=form.getByRole("checkbox",{name:"关联会话：合成会话 B",exact:true});
  assert.ok(await originalSource.isChecked()); assert.ok(await originalSource.isDisabled());
  await retry.click(); await form.waitFor({state:"detached"});
  assert.equal(posted.length,4); assert.equal(posted[2].requestId,posted[3].requestId);
  assert.equal(posted[3].sessionId,"draft-b");
  assert.equal(fixture.readState().tasks.filter(t=>t.primarySessionId==="draft-b").length,1);

}

export async function verifyBatchFilterSelection(page,fixture) {
  await page.goto(fixture.url); await page.locator("[data-sk-board-views] select").selectOption("list");
  const rows=page.locator(".sk-task-row"), search=page.getByRole("textbox",{name:"搜索任务、会话或标签"});
  const bar=page.getByRole("region",{name:"批量操作"}), pager=page.getByRole("navigation",{name:"列表分页"});
  await rows.first().waitFor();
  const names=await rows.locator(".sk-task-row-title").allTextContents();
  const a=names.find(x=>x.length>0&&!names.some(y=>y!==x&&y.includes(x)));
  const b=names.find(x=>x!==a);
  const check=name=>page.getByRole("checkbox",{name:"选择 "+name,exact:true});
  await check(a).check(); await check(b).check(); await button(pager,"列表下一页").click();
  await button(bar,"取消选择 2 项").waitFor();
  const c=await rows.first().locator(".sk-task-row-title").innerText();
  assert.ok(c!==a&&c!==b); await check(c).check(); await button(pager,"列表上一页").click();
  await button(bar,"取消选择 3 项").waitFor();
  await search.fill(a); await button(bar,"取消选择 1 项").waitFor(); await search.fill("");
  await check(b).waitFor(); assert.ok(await check(a).isChecked());
  assert.equal(await check(b).isChecked(),false,"a card hidden by the user's filter must not silently join a later batch");
  await button(bar,"取消选择 1 项").waitFor();
  const req=page.waitForRequest(r=>r.method()==="POST"&&r.url().endsWith("/super-kanban/api/command")&&r.postDataJSON()?.op==="task.batch");
  await button(bar,"归档").click(); await bar.waitFor({state:"hidden"});
  const data=fixture.readState().tasks, id=name=>data.find(t=>t.title===name).id;
  assert.deepEqual((await req).postDataJSON().payload.ids,[id(a)]);
  assert.equal(data.find(t=>t.title===a).archived,true);
  for(const other of [b,c]) assert.equal(Boolean(data.find(t=>t.title===other).archived),false);
}
