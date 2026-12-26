import assert from "node:assert/strict";

// The named artifact on the card opens its existing record, not a host preview
// or an acceptance mutation. All records are fabricated in the disposable fixture.
export async function verifyDeliveryReview(page, fixture, lang = "zh") {
  const en = lang === "en";
  const state = await (await page.request.get(fixture.url + "/super-kanban/api/state")).json();
  const base = { ...state.tasks[0], status:"in_progress", attention:"acceptance" };
  const name = "signal-check-" + "1234567890".repeat(7) + ".md";
  const artifact = { kind:"deliverable", path:"reports/" + name, name };
  const ready = { ...base, artifacts:[artifact], primarySessionId:"review-session", sessions:[{id:"review-session",title:"Review session"}] };
  const board = { ...state, tasks:[
    { ...ready, id:"r29-linked", title:"Review linked report" },
    { ...ready, id:"r29-no-session", title:"Report without session", primarySessionId:null, sessions:[], sessionContext:null },
    { ...ready, id:"r29-reported", title:"Unverified output", artifacts:[], reportedFiles:["output/pending.md"] },
    { ...ready, id:"r29-missing", title:"Unreachable report", artifacts:[{ ...artifact, missing:true }] },
    { ...ready, id:"r29-changed", title:"Changed conditions", needsAcceptanceReview:true },
    { ...ready, id:"r29-unfinished", title:"Unfinished checklist", subtasks:[{id:"s1",text:"Read signoff",done:false,source:"manual"}] },
  ]};
  const writes = [];
  page.on("request", req => {
    if (req.method()==="POST" && req.url().endsWith("/api/command") && req.postDataJSON()?.op?.startsWith("task.")) writes.push(req.postDataJSON().op);
  });
  await page.route(/\/super-kanban\/api\/state(?:\?.*)?$/, route => route.fulfill({ json:board }));
  await page.setViewportSize({ width:en ? 320 : 1260, height:820 });
  await page.goto(fixture.url+"/?lang="+lang);
  const card = id => page.locator('.sk-card[data-task-id="r29-'+id+'"]');
  const review = c => c.getByRole("button",{ name:(en?"View deliverables · Ready to accept":"查看交付物 · 待验收")+" · "+name, exact:true });
  const drawer=page.locator(".sk-drawer");
  const linked=review(card("linked"));
  await linked.waitFor();
  const positions = await card("linked").locator(".sk-card-accept").evaluate(el=>{
    const [file,accept] = [...el.querySelectorAll("button")];
    const a=file.getBoundingClientRect(), b=accept.getBoundingClientRect();
    return {fileWidth:a.width,overlap:a.right-b.left,acceptRight:b.right,viewportWidth:innerWidth};
  });
  assert.ok(positions.fileWidth>28 && positions.overlap<=1 && positions.acceptRight<=positions.viewportWidth+1, JSON.stringify(positions));
  assert.ok((await linked.getAttribute("title")).includes(name),"full untruncated filename remains available");
  await linked.focus(); await page.keyboard.press("Enter");
  await drawer.locator(".sk-artifact:focus").waitFor();
  assert.equal(await drawer.locator(".sk-artifact:focus .sk-artifact-name").innerText(),name);
  await page.keyboard.press("Escape"); await drawer.waitFor({state:"detached"});
  assert.ok(await linked.evaluate(el=>document.activeElement===el));
  const noSession=review(card("no-session"));
  await noSession.click();
  await drawer.getByRole("heading",{name:en?"Primary deliverable":"主交付物",exact:true}).waitFor();
  assert.ok(await drawer.locator(".sk-artifact").isDisabled());
  assert.equal(await drawer.locator("h3:focus").innerText(),en?"Primary deliverable":"主交付物");
  await page.keyboard.press("Escape"); await drawer.waitFor({state:"detached"});
  assert.ok(await noSession.evaluate(el=>document.activeElement===el));
  for (const id of ["missing","changed","unfinished"]) assert.equal(await card(id).locator(".sk-card-delivery-link").count(),0);
  await card("changed").getByRole("button",{name:en?"Accept revised criteria: Changed conditions":"重新验收：Changed conditions",exact:true}).waitFor();
  await card("unfinished").locator(".sk-card-accept > button").click();
  await drawer.locator(".sk-subtask-toggle:focus").waitFor();
  assert.equal(await drawer.locator(".sk-subtask-toggle:focus").getAttribute("aria-pressed"),"false");
  await page.keyboard.press("Escape");
  const refs=card("reported").locator(".sk-card-delivery-link");
  assert.doesNotMatch(await card("reported").innerText(), /pending[.]md/);
  await refs.press("Enter");
  await drawer.locator("h4:focus").waitFor();
  await drawer.locator(".sk-reported").getByText("output/pending.md",{exact:true}).waitFor();
  await drawer.locator(".sk-references-jump").click();
  await drawer.locator("h4:focus").waitFor();
  const register=drawer.locator(".sk-reported").getByRole("button",{name:en?"Record version":"登记版本",exact:true});
  await register.click();
  const reviewDialog=page.locator(".sk-delivery-review");
  await reviewDialog.getByRole("textbox").waitFor();
  await page.keyboard.press("Escape");
  await reviewDialog.waitFor({state:"hidden"});
  assert.ok(await register.evaluate(el=>el===document.activeElement));
  await page.keyboard.press("Escape");
  await drawer.waitFor({state:"detached"});
  assert.ok(await refs.evaluate(el=>el===document.activeElement));
  assert.deepEqual(writes,[],"reviewing a record never accepts or changes the card");
}
