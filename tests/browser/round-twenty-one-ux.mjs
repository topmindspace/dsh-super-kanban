import assert from "node:assert/strict";

const button = (root,name) => root.getByRole("button",{name,exact:true});

export async function verifyIssueDraftIncarnation(page, fixture) {
  const endpoint = fixture.url + "/super-kanban/api/command";
  await page.goto(fixture.url);
  const card = page.locator('.sk-card[data-task-id="t_delivery"] .sk-card-open');
  await card.click();
  const drawer = page.locator(".sk-drawer");
  const panel = drawer.locator("details").filter({has:page.locator('input[aria-label="新增问题"]')});
  await drawer.getByText("记录问题",{exact:true}).click();
  const field = drawer.getByRole("textbox",{name:"新增问题",exact:true});
  const gate=Promise.withResolvers(), arrived=Promise.withResolvers(), ended=Promise.withResolvers();
  const hold = async route => {
    if (route.request().postDataJSON()?.op !== "task.issue") return route.continue();
    const response=await route.fetch(); arrived.resolve(response.status());
    await gate.promise; await route.fulfill({response}); ended.resolve();
  };
  await page.route(endpoint,hold);
  try {
    await field.fill("第一条问题交给看板"); await field.press("Enter");
    assert.equal(await arrived.promise,200);
    const next="保留我正在输入的第二条  ";
    await field.fill(next); await field.press("Enter");
    gate.resolve(); await ended.promise;
    await panel.locator(".sk-management-row").getByText("第一条问题交给看板",{exact:true}).waitFor();
    await page.waitForFunction(() => !document.querySelector('input[aria-label="新增问题"]')?.form?.querySelector('button[type="submit"]')?.disabled || document.querySelector('input[aria-label="新增问题"]')?.value === "");
    assert.equal(await field.inputValue(),next,"the first receipt erased the newer issue draft");
    await field.press("Escape"); assert.ok(await drawer.isVisible());
    await page.locator(".sk-mask").click({position:{x:2,y:2}});
    await button(drawer,"关闭任务详情").click();
    assert.equal(await field.inputValue(),next);
    const entry=fixture.readState().tasks.find(t=>t.id==="t_delivery");
    const remote=await page.request.post(endpoint,{headers:{Origin:fixture.url},data:{op:"task.delete",payload:{id:entry.id,expectedUpdatedAt:entry.updatedAt}}});
    assert.ok(remote.ok(),await remote.text());
    const recovery=drawer.getByRole("textbox",{name:"未保存的任务草稿",exact:true});
    await recovery.waitFor(); assert.ok((await recovery.inputValue()).endsWith("未添加的问题\n"+next));
    await recovery.press("Escape"); assert.ok(await recovery.isVisible());
  } finally {gate.resolve(); await page.unroute(endpoint,hold);}
}

// Two real React roots. Simulate old Cordis disposal, a new modal, then delayed unmount of the old one.
export async function verifyModalGenerationOverlap(page,fixture) {
  function shell() {
    window.__ModuleLoader__={load({factory}) {
      const shared=factory(()=>React);
      function install({fresh=false}={}) {
        const app=fresh?factory(()=>React):shared, effects=[];
        const element=document.createElement("section"); document.getElementById("root").appendChild(element);
        let main; app.apply({get:name=>name==="locale"?{getSnapshot:()=>({active:"zh"})}:undefined,
          effect(setup){const end=setup();if(typeof end==="function")effects.push(end);}, sidebarRightTabs:{register(){}},
          slots:{inject(_name,cb){const it=cb();if(it?.next)Array.from(it);},register({name},cb){if(name==="main")main=cb;}}});
        const root=ReactDOM.createRoot(element);root.render(main({}));
        return {element,stop(){for(const end of [...effects].reverse())end();},unmount(){root.unmount();element.remove();}};
      }
      window.modalProbe={install,old:install()};
    }};
  }
  const route=request=>request.fulfill({contentType:"text/javascript",body:"("+shell.toString()+")();"});
  await page.route("**/host.js",route);
  try {
    for(const fresh of [false,true]) {
      await page.goto(fixture.url);
      const card=page.locator('.sk-card[data-task-id="t_delivery"] .sk-card-open:visible');
      await card.waitFor();
      // A real host control can outlive both React roots; the retired modal must never refocus it.
      await page.evaluate(()=>{
        const native=document.createElement("button"); native.id="native-return"; document.body.appendChild(native);
        document.body.style.overflow="scroll";native.focus();
        window.modalProbe.old.element.querySelector(".sk-card-open").click();
      });
      await page.getByRole("dialog").waitFor();
      assert.equal(await page.evaluate(()=>document.body.style.overflow),"hidden");
      await page.evaluate(fresh=>{
        const h=window.modalProbe; h.old.stop(); h.old.element.hidden=true; h.current=h.install({fresh});
      },fresh);
      await card.click();
      const drawer=page.getByRole("dialog"), cursor=drawer.getByRole("textbox",{name:"新增子任务",exact:true});
      await drawer.locator(".sk-checklist-start").click();
      await cursor.focus(); assert.ok(await cursor.evaluate(el=>el===document.activeElement));
      await page.evaluate(()=>{window.modalProbe.old.unmount();window.modalProbe.old.stop();});
      assert.equal(await page.evaluate(()=>document.body.style.overflow),"hidden","a stale unmount unlocked the active modal");
      assert.ok(await cursor.evaluate(el=>el===document.activeElement),"old dialog stole the new editor focus");
      await cursor.press("Escape"); await drawer.waitFor({state:"hidden"});
      assert.equal(await page.evaluate(()=>document.body.style.overflow),"scroll");
      assert.ok(await card.evaluate(el=>el===document.activeElement),"legitimate close should still return focus");
      await page.evaluate(()=>{window.modalProbe.current.unmount();window.modalProbe.current.stop();});
    }
  } finally {await page.unroute("**/host.js",route);}
}
