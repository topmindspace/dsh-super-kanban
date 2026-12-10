import assert from "node:assert/strict";

// Dense and sparse tasks both use the real drawer and an isolated, read-only fixture.
// Only the initial board selection is widened; the task itself is opened at the width under test.
export async function verifyDetailWorkFirst(page, fixture, lang) {
  const en = lang === "en", base = (await (await page.request.get(fixture.url + "/super-kanban/api/state")).json());
  const a = base.tasks[0], id = a.id, issues = Array.from({ length: 4 }, (_, i) => ({
    id:"i"+i, text:"Open finding "+i, severity:i === 0 ? "high" : "low" }));
  const payload = { ...a, attention:null, status:"blocked", title:"Audit release readiness", progress:67,
    goal:"Long-form context reserved for readers", notes:"Notes resolved last week",
    subtasks:[{id:"checked", text:"Source approved", done:true}, {id:"todo",text:"Check the signature",done:false}],
    issues, keyFacts:[{id:"f",kind:"note",text:"Receipt from the review"}], lockedFields:[] };
  let task = payload;
  const readModel=route=>route.fulfill({json:{...base,tasks:[task]}});
  const endpoint=/\/super-kanban\/api\/state(?:\?.*)?$/;
  const commands=[],watch=req=>{if(req.method()==="POST" && req.url().endsWith("/super-kanban/api/command")) commands.push(req.postDataJSON().op);};
  page.on("request",watch); await page.route(endpoint,readModel);
  const drawer=page.locator(".sk-drawer"), status=drawer.locator(".sk-drawer-at-a-glance");
  const go=async()=>{
    await page.setViewportSize({width:1280,height:800});
    await page.goto(fixture.url+"/?lang="+lang);
    await page.locator('.sk-card[data-task-id="'+id+'"] .sk-card-open').click();
    await page.setViewportSize({width:en?405:320,height:800});
    await status.waitFor();
  };
  try {
    await go();
    const statusSelect = status.getByRole("combobox", {name:en?"Status":"状态",exact:true});
    assert.equal(await statusSelect.inputValue(),"blocked");
    assert.equal(await statusSelect.locator("option:checked").innerText(),en?"Blocked":"受阻");
    assert.equal(await drawer.locator("..").locator(".sk-mask").getAttribute("data-window-drag-exclude"), "");
    assert.deepEqual(await statusSelect.evaluate(select => {
      const surface = select.closest(".sk-drawer");
      surface.style.setProperty("--sk-surface", "rgb(28, 30, 34)");
      surface.style.setProperty("--sk-ink", "rgb(230, 232, 235)");
      const style = getComputedStyle(select.options[0]);
      return [style.backgroundColor, style.color];
    }), ["rgb(28, 30, 34)", "rgb(230, 232, 235)"], "status options inherit the same dark surface and ink as the other board selectors");
    assert.equal(await status.locator(".sk-drawer-progress").innerText(),en?"Subtasks 1/2":"子任务 1/2");
    const panel=drawer.locator(".sk-work-issues"), summary=panel.locator(":scope > summary");
    assert.equal(await panel.evaluate(n=>n.open),true);
    assert.equal(await panel.locator(".sk-management-row").count(),3);
    assert.equal(await drawer.getByText("Open finding 0",{exact:true}).count(),1,"do not repeat the same blocker in a second summary");
    await panel.locator(".sk-issues-more").click();
    assert.equal(await panel.locator(".sk-management-row").count(),4);
    await panel.locator(".sk-issues-more").click();
    await summary.focus(); await page.keyboard.press("Enter"); assert.equal(await panel.evaluate(n=>n.open),false);
    const main=drawer.locator("footer .primary");
    assert.equal(await main.count(),1);assert.equal(await main.innerText(),en?"View issues":"查看问题");
    await main.focus(); await page.keyboard.press("Enter");
    await panel.locator("summary:focus").waitFor();
    assert.ok(await panel.evaluate(n=>n.open));
    assert.ok(await drawer.locator(".sk-work-checklist").evaluate(n=>
      Boolean(n.compareDocumentPosition(n.closest(".sk-drawer-body").querySelector(".sk-props-fold")) & Node.DOCUMENT_POSITION_FOLLOWING)));
    const prop=drawer.locator(".sk-props-fold");assert.equal(await prop.evaluate(n=>n.open),false);
    await prop.locator("summary").focus(); await page.keyboard.press("Enter");
    assert.equal(await prop.getByRole("combobox").count()>=2,true);
    assert.equal(await drawer.getByRole("combobox",{name:en?"Status":"状态",exact:true}).count(),1);
    const facts=drawer.locator("details").filter({has:page.getByText("Receipt from the review",{exact:true})});
    assert.equal(await facts.evaluate(n=>n.open),false);
    await facts.locator("summary").click(); await facts.getByText("Receipt from the review").waitFor();
    const scope=drawer.locator(".sk-context-fold");
    assert.equal(await scope.evaluate(n=>n.open),false); await scope.locator("summary").click(); await scope.getByText(payload.notes).waitFor();
    assert.ok(await drawer.evaluate(n=>n.scrollWidth<=n.clientWidth+1),"no horizontal overflow");
    task={...payload,status:"in_progress",attention:"acceptance",issues:[]};
    await go();
    const firstAction=drawer.locator(".sk-subtask-toggle").nth(1);
    assert.ok(await firstAction.evaluate(node=>{
      const r=node.getBoundingClientRect(), frame=node.closest(".sk-drawer-body").getBoundingClientRect();
      return r.top>=frame.top && r.bottom<=frame.bottom;
    }),"a remaining subtask is visible without scrolling past a properties form or provenance");
    task = { ...task, attention: null, subtasks: [
      ...Array.from({ length: 10 }, (_, index) => ({ id: "done-" + index, text: "Checked item " + index, done: true })),
      { id: "todo", text: "Check the signature", done: false },
    ] };
    await go();
    const progress = status.getByRole("button", { name: en ? "View checklist · Subtasks 10/11" : "查看子任务 · 子任务 10/11", exact: true });
    assert.equal(await drawer.locator(".sk-subtask-toggle").count(), 8);
    await progress.focus();
    await page.keyboard.press("Enter");
    const focused = drawer.locator(".sk-subtask-toggle:focus");
    await focused.waitFor();
    assert.equal(await focused.innerText(), "Check the signature");
    assert.equal(await focused.getAttribute("aria-pressed"), "false");
    for(const [value,text] of [[null,""],[0,en?"Progress 0%":"进度 0%"]]){
      task={...payload,issues:[],subtasks:[],progress:value,status:"in_progress",goal:null,notes:null};
      await go();
      assert.equal(await status.locator(".sk-drawer-progress").count(),text?1:0);
      if(text)assert.equal(await status.locator(".sk-drawer-progress").innerText(),text);
      assert.equal(await panel.evaluate(n=>n.open),false);
      assert.equal(await summary.innerText(),en?"Record an issue":"记录问题"); await summary.click();
      await panel.getByRole("textbox",{name:en?"New issue":"新增问题",exact:true}).waitFor();
      assert.ok(await panel.locator(".sk-issue-add").evaluate(form => {
        const input = form.querySelector("input").getBoundingClientRect();
        const add = form.querySelector('button[type="submit"]').getBoundingClientRect();
        return input.right <= add.left && input.bottom > add.top && add.bottom > input.top;
      }), "issue input and add button share a row");
    }
    assert.deepEqual(commands,[],"reading, expanding, and focusing must not mutate any task");
  } finally {page.off("request",watch);await page.unroute(endpoint,readModel);}
  await go();
  const edit = drawer.getByRole("button", { name: en ? "Edit" : "编辑", exact: true });
  await edit.focus();
  await page.keyboard.press("Enter");
  await drawer.locator('[data-planning-field="title"]:focus').waitFor();
  await drawer.locator("footer").getByRole("button", { name: en ? "Cancel" : "取消", exact: true }).click();
  assert.ok(await edit.evaluate(button => button === document.activeElement), "cancel returns to the edit trigger");
  const previous = fixture.readState().tasks.find(record => record.id === id);
  const [write] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith("/api/command") &&
      response.request().postDataJSON()?.op === "task.update"),
    status.getByRole("combobox", { name: en ? "Status" : "状态", exact: true }).selectOption("blocked"),
  ]);
  assert.ok(write.ok(), await write.text());
  assert.deepEqual(write.request().postDataJSON().payload, {
    id, patch: { status: "blocked" }, lockFields: ["status"], expectedUpdatedAt: previous.updatedAt,
  });
  await status.locator(".sk-dot.is-blocked").waitFor();
  assert.equal(fixture.readState().tasks.find(record => record.id === id).status, "blocked");
}
