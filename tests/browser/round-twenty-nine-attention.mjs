import assert from "node:assert/strict";

// A synthetic read model with distinguishable session IDs, not the local DSH profile.
export async function verifyAttentionReading(page, fixture, language) {
  const en = language === "en", state = (await (await page.request.get(fixture.url + "/super-kanban/api/state")).json());
  const base = state.tasks.find(task => task.id === "t_delivery");
  const steps = Array.from({length: 10}, (_, i) => ({ id:"step-"+i, text:"Step "+i, done:i<8 }));
  const board = { ...state, tasks:[
    { ...base, id:"check", title:"Review missing steps", subtasks:steps },
    { ...base, id:"read", title:"Read before accepting", subtasks:[] },
    { ...base, id:"failed", title:"One failed session", status:"blocked", attention:null, priority:"P1", dueDate:"2032-04-03",
      primarySessionId:"unrelated", sessionContext:{ sessionId:"failed-source", lastTurnEnd:"error", isLive:false },
      issues:[{text:"Reopen the failed job", sessionId:"failed-source", severity:"high"}] },
    { ...base, id:"plain", title:"Plain task", status:"backlog", attention:null, priority:"P2",
      progress:null, subtasks:[], acceptanceCriteria:"", artifacts:[] },
    { ...base, id:"zero", title:"Real zero", status:"backlog", attention:null, priority:"P2",
      progress:0, subtasks:[], acceptanceCriteria:"", artifacts:[] },
  ] };
  const changes=[];
  page.on("request",request=>{
    if(request.method()==="POST" && request.url().endsWith("/api/command")) changes.push(request.postDataJSON().op);
  });
  await page.route(/\/super-kanban\/api\/state(?:\?.*)?$/,route=>route.fulfill({json:board}));
  await page.setViewportSize({width:en?320:1280,height:850});
  await page.addInitScript(() => localStorage.setItem("dsh-super-kanban:view:page","attention"));
  await page.goto(fixture.url+"/?lang="+language);
  const row=title=>page.locator(".sk-task-row").filter({has:page.getByText(title,{exact:true})});
  const lead=title=>row(title).locator(".sk-attention-actions .primary");
  const geometry=async title=>assert.ok(await row(title).locator(".sk-attention-actions").evaluate(el=>{
    const area=el.getBoundingClientRect();
    return [...el.querySelectorAll("button")].every(b=>{const r=b.getBoundingClientRect();return r.left>=area.left-1 && r.right<=area.right+1 && r.right<=innerWidth+1;});
  }));
  for(const [title,label] of [
    ["Review missing steps",en?"Review checklist (2 remaining)":"查看剩余 2 项子任务"],
    ["Read before accepting",en?"View deliverables":"查看交付物"],
    ["One failed session",en?"Open failed session":"打开失败会话"],
  ]){
    const button=lead(title);
    await button.waitFor();
    assert.equal(await button.count(),1);
    assert.equal(await button.innerText(),label);
    await geometry(title);
  }
  const receipt=lead("Read before accepting");
  assert.equal(await row("Read before accepting").getByRole("button",{name:en?"Accept":"确认验收",exact:true}).count(),1);
  await receipt.focus(); await receipt.press("Enter");
  await page.waitForFunction(()=>document.activeElement?.closest(".sk-overview-item")?.querySelector(".sk-artifact"));
  await page.keyboard.press("Escape"); assert.ok(await receipt.evaluate(el=>el===document.activeElement));
  const checklist=lead("Review missing steps");
  assert.equal(await row("Review missing steps").getByRole("button",{name:en?"Accept":"确认验收",exact:true}).count(),0);
  await checklist.focus(); await checklist.press("Enter");
  const focused=page.locator(".sk-drawer .sk-subtask-toggle:focus");
  await focused.waitFor(); assert.match(await focused.getAttribute("aria-label"), /Step 8$/);
  assert.equal(await focused.getAttribute("aria-pressed"),"false");
  await page.keyboard.press("Escape"); assert.ok(await checklist.evaluate(el=>el===document.activeElement));
  assert.deepEqual(changes,[]);
  // Replace the starting view before the fixture mounts, without depending on the narrow view picker.
  await page.route("**/host.js",async route=>{
    const res=await route.fetch();
    return route.fulfill({response:res,body:'localStorage.setItem("dsh-super-kanban:view:page","list");\n'+await res.text()});
  });
  await page.goto(fixture.url+"/?lang="+language);
  const meta=title=>row(title).locator(".sk-task-row-meta");
  await meta("Plain task").waitFor();
  assert.doesNotMatch(await meta("Plain task").innerText(),/P2|进度未知|Unknown progress|0%/i);
  assert.match(await meta("Real zero").innerText(),/0%/);
  if(en) assert.match(await meta("Read before accepting").innerText(),/1 deliverable\b(?!s)/);
  assert.match(await meta("One failed session").innerText(),/P1/);
  assert.match(await meta("One failed session").innerText(),/2032/);
  assert.deepEqual(changes,[]);
}
