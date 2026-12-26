import assert from "node:assert/strict";

// Only override the fixture's read model. Navigating to a checklist must not send
// a write (including accepting a card or accidentally checking a focused item).
export async function verifyCardDecisionFlow(page, fixture) {
  const state = (await (await page.request.get(fixture.url + "/super-kanban/api/state")).json());
  const now = Date.now(), base = { ...state.tasks[0], updatedAt:new Date(now).toISOString(), lastActivityAt:now };
  const items = Array.from({ length:10 }, (_,i)=>({ id:"s"+i, text:"Verified item "+i, source:"manual", done:i<8 }));
  const accept = { kind:"status", action:"accept", from:"in_progress", to:"done", by:"user" };
  const reopened = { kind:"status", from:"done", to:"in_progress", by:"user" };
  const manualDone = { kind:"status", from:"in_progress", to:"done", by:"user", note:"拖拽换列" };
  const board = {...state,tasks:[
    { ...base,id:"blocked",title:"Practical blocker",status:"blocked",priority:"P1",dueDate:"2031-10-21",
      attention:null,issues:[{text:"Need the signed receipt",severity:"high"}] },
    { ...base,id:"review",title:"Check the delivery",subtasks:items },
    { ...base,id:"auto-done",title:"Automatic finish",status:"done",completionBasis:"session_todos",attention:null },
    { ...base,id:"human-done",title:"Human finish",status:"done",completionBasis:"user",attention:null,
      history:[accept, {kind:"edit",by:"user"}] },
    { ...base,id:"manual-done",title:"Manually finished",status:"done",completionBasis:"user",attention:null,history:[] },
    { ...base,id:"later-manual",title:"Reopened then marked done",status:"done",completionBasis:"user",attention:null,
      history:[accept,reopened,manualDone] },
    { ...base,id:"plain",title:"No decorative placeholders",priority:"P2",lastActivityAt:0,status:"backlog",
      updatedAt:null,projectId:null,workspaceId:null,workspaceTitle:null,attention:null,artifacts:[],subtasks:[],issues:[] }
  ]};
  const url = /\/super-kanban\/api\/state(?:\?.*)?$/;
  const writes = [];
  page.on("request", req => {
    if (req.method()==="POST" && req.url().endsWith("/api/command")) {
      const op = req.postDataJSON()?.op; if (["task.accept","task.confirmCompleted","task.update","task.toggleSubtask"].includes(op)) writes.push(op);
    }
  });
  await page.route(url, route=>route.fulfill({ json:board }));
  await page.goto(fixture.url);
  const card = id => page.locator('.sk-card[data-task-id="'+id+'"]');
  await card("blocked").getByText("Need the signed receipt",{exact:true}).waitFor();
  assert.match(await card("blocked").innerText(),/2031/);
  assert.equal(await card("plain").locator(".sk-card-time,.sk-prio-text,.sk-card-ws-sep").count(),0);
  const collapsed = page.getByRole("button",{name:/^展开已完成 \d+ 项$/});
  if(await collapsed.count()) await collapsed.click();
  await card("auto-done").getByText("会话已完成，未经人工验收",{exact:true}).waitFor();
  await card("human-done").locator(".sk-card-receipt.is-accepted").filter({hasText:"已人工验收"}).waitFor();
  for (const id of ["manual-done","later-manual"]) {
    await card(id).getByText("手动标记完成",{exact:true}).waitFor();
    assert.equal(await card(id).locator(".sk-card-receipt.is-accepted").count(),0);
  }
  await card("later-manual").locator(".sk-card-open").click();
  const manualSummary=page.locator(".sk-drawer .sk-acceptance-summary");
  await manualSummary.getByText("手动标记完成",{exact:true}).waitFor();
  await manualSummary.getByRole("button",{name:"确认验收",exact:true}).waitFor();
  assert.equal(await manualSummary.getByRole("button",{name:"确认验收",exact:true}).count(),1);
  assert.equal(await manualSummary.locator(".is-accepted").count(),0);
  assert.equal(await manualSummary.getByText("已人工验收",{exact:true}).count(),0);
  await page.keyboard.press("Escape");
  assert.equal(await card("auto-done").getByRole("button",{name:/确认验收/}).count(),0,"an explanatory status is not a new write affordance");
  await card("auto-done").getByRole("button",{name:/^Automatic finish/}).click();
  const drawer = page.locator(".sk-drawer");
  await drawer.locator(".sk-acceptance-summary").getByText("会话已完成，未经人工验收").waitFor();
  await page.keyboard.press("Escape");
  const target = card("review").getByRole("button",{name:/查看未完成子任务/});
  await target.focus(); await page.keyboard.press("Enter");
  await drawer.locator(".sk-subtask-toggle:focus").waitFor();
  const focused=drawer.locator(".sk-subtask-toggle:focus");
  assert.match(await focused.getAttribute("aria-label"),/Verified item 8$/);
  assert.equal(await focused.getAttribute("aria-pressed"),"false");
  assert.equal(await drawer.locator(".sk-subtask-toggle").count(),10);
  assert.deepEqual(writes,[]);
  await page.keyboard.press("Escape");
  assert.equal(await target.evaluate(el=>el===document.activeElement),true);
  // Ordinary title opening preserves the user's reading position and the eight-item limit.
  await card("review").getByRole("button",{name:/^Check the delivery/}).click();
  await drawer.waitFor(); assert.equal(await drawer.locator(".sk-subtask-toggle").count(),8);
  await drawer.locator("footer").getByRole("button",{name:"查看剩余 2 项子任务"}).click();
  await drawer.locator(".sk-subtask-toggle:focus").waitFor();
  assert.equal(await drawer.locator(".sk-subtask-toggle").count(),10);
  assert.deepEqual(writes,[]);
}
