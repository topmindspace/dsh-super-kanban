import assert from "node:assert/strict";

const button = (where, name) => where.getByRole("button", { name, exact: true });

// Only DSH's workspace/UI services and native-eligibility preview are scripted.
// Actual board commands, card storage, real React DOM and keyboard are used throughout.
export async function verifyNativeSessionReview(page, fixture) {
  function shell() {
    const archived = new Set(["fixture-session","fixture-alternate"]), listeners = new Set();
    const view = { panel:"super-kanban", mounted:null };
    const probe = window.archiveProbe = { calls:[], failOpen:true, view,
      setActive(id) { archived.delete(id); for (const listener of listeners) listener(); },
      backToBoard() { view.panel="super-kanban"; view.mounted=null; document.getElementById("root").hidden=false; } };
    const layout = { panelInfo:{getSnapshot:()=>({activePanelId:view.panel})} };
    const sidebar = { mounted:{getSnapshot:()=>view.mounted} };
    const workspace = { list: {
      getSnapshot:() => ({ phase:"ready",state:"idle",archivedSessionIds:[...archived] }),
      subscribe:fn => { listeners.add(fn); return () => listeners.delete(fn); },
    }};
    const change = (id,next) => {
      probe.calls.push([next ? "archive" : "restore",id]);
      if (next) archived.add(id); else archived.delete(id);
      for (const listener of listeners) listener();
    };
    const ui = { archiveSession:id=>change(id,true), unarchiveSession:id=>change(id,false), openSession(id) {
      probe.calls.push(["open",id]);
      if (probe.failOpen) return false;
      // rc.5 returns void. Only a visible conversation and its public mounted ID prove the handoff.
      view.panel=null; view.mounted=id; document.getElementById("root").hidden=true;
    } };
    window.__ModuleLoader__={load({factory}) {
      let main;
      const services={locale:{getSnapshot:()=>({active:"zh"})},workspaces:workspace,uiWorkspace:ui,layout,sidebarRight:sidebar};
      factory(()=>React).apply({get:name=>services[name],
        effect:setup=>setup(),sidebarRightTabs:{register(){}},
        slots:{inject(_key,setup){const it=setup();if(it?.next)Array.from(it);}, register({name},render){if(name==="main")main=render;}}});
      ReactDOM.createRoot(document.getElementById("root")).render(main({}));
    }};
  }
  const hostRoute = route=>route.fulfill({contentType:"text/javascript",body:"("+shell.toString()+")();"});
  let decision = async () => null;
  const preview = [];
  const endpoint=fixture.url+"/super-kanban/api/command";
  const apiRoute = async route=>{
    const data=route.request().postDataJSON();
    if(data?.op!=="task.nativeArchivePreview") return route.continue();
    preview.push(data.payload); const denied=await decision(data.payload);
    const {sessionId}=data.payload;
    return route.fulfill({json:{ok:true,data:{eligible:!denied,reason:denied,sessionId}}});
  };
  await page.route("**/host.js",hostRoute); await page.route(endpoint,apiRoute);
  const calls=()=>page.evaluate(()=>window.archiveProbe.calls);
  try {
    await page.goto(fixture.url);
    const card=page.locator('.sk-card[data-task-id="t_delivery"] .sk-card-open');
    await page.locator('.sk-card[data-task-id="t_delivery"]').getByRole("button",{name:/^任务操作：/}).click();
    await page.getByRole("menuitem",{name:"恢复并打开 DSH 会话",exact:true}).click();
    const drawer=page.locator(".sk-drawer"), recovery=page.getByRole("dialog",{name:"恢复并打开 DSH 会话",exact:true});
    await button(recovery,"取消").waitFor();
    assert.ok(await button(recovery,"取消").evaluate(el=>el===document.activeElement));
    await page.keyboard.press("Escape");
    assert.deepEqual(await calls(),[],"opening a recovery review must not restore the archived session");
    const source=drawer.locator(".sk-drawer-sec").filter({has:page.locator(".sk-session-line")});
    const restore=button(source,"恢复并打开 DSH 会话");
    await source.getByText("DSH 会话已归档",{exact:true}).waitFor();
    const draft=drawer.getByRole("textbox",{name:"新增子任务",exact:true});
    await drawer.locator(".sk-checklist-start").click();
    await draft.fill("不允许切换时丢掉这条草稿"); await restore.click();
    assert.equal(await recovery.count(),0); assert.equal(await draft.inputValue(),"不允许切换时丢掉这条草稿");
    await button(drawer,"清空子任务输入").click();
    assert.equal(await button(drawer,"核对主会话归档").count(),0,"the active card must not offer session-only archiving");
    await restore.click(); await button(recovery,"取消").waitFor();
    assert.ok(await button(recovery,"取消").evaluate(el=>el===document.activeElement)); await page.keyboard.press("Escape");
    assert.deepEqual(await calls(),[]);
    await restore.click(); await button(recovery,"确认恢复并打开").click();
    await recovery.getByText("会话已恢复，但未能打开。任务卡未改动。",{exact:true}).waitFor();
    assert.deepEqual(await calls(),[["restore","fixture-session"],["open","fixture-session"]]);
    assert.ok(!fixture.readState().tasks.find(t=>t.id==="t_delivery").archived);
    assert.deepEqual(await page.evaluate(()=>window.archiveProbe.view),{panel:"super-kanban",mounted:null});
    await page.evaluate(()=>{window.archiveProbe.failOpen=false;});
    await button(recovery,"只重试打开").click();
    await drawer.waitFor({state:"detached"}); // hiding the board alone must not pass this assertion
    assert.deepEqual(await calls(),[["restore","fixture-session"],["open","fixture-session"],["open","fixture-session"]]);
    assert.deepEqual(await page.evaluate(()=>window.archiveProbe.view),{panel:null,mounted:"fixture-session"});
    await page.evaluate(()=>window.archiveProbe.backToBoard());
    await card.click();
    await drawer.getByText("会话与任务关系",{exact:true}).click();
    const alt=drawer.locator(".sk-management-row").filter({hasText:"另一条测试会话"});
    await alt.getByText("DSH 会话已归档",{exact:true}).waitFor();
    await button(alt,"恢复并打开 DSH 会话").click();
    await recovery.getByText("fixture-alternate",{exact:true}).waitFor();
    await button(recovery,"取消").click();
    await button(drawer,"更多任务操作").click();
    await page.getByRole("menuitem",{name:"归档任务",exact:true}).click(); await drawer.waitFor({state:"hidden"});
    assert.ok(fixture.readState().tasks.find(t=>t.id==="t_delivery").archived);
    assert.equal((await calls()).length,3); assert.equal(preview.length,0,"ordinary card archiving is separate");
    await page.getByTitle("筛选任务",{exact:true}).click();
    await button(page.getByRole("group",{name:"筛选条件"}),"含归档").click(); await page.keyboard.press("Escape"); await card.click();
    const arm=button(drawer,"核对主会话归档"), review=page.getByRole("dialog",{name:"核对主会话归档",exact:true});
    const confirm=button(review,"确认归档主会话");
    decision=async()=>"shared"; await arm.click();
    await review.getByText("其他任务也关联了这个会话，不会在此归档。",{exact:true}).waitFor();
    assert.equal(await confirm.count(),0); await button(review,"关闭").click();

    decision=async()=>null; await arm.click(); await confirm.waitFor();
    // A new shared owner between the preview and final activation must veto the native write.
    decision=async()=>"shared"; await confirm.click();
    await review.getByText("其他任务也关联了这个会话，不会在此归档。",{exact:true}).waitFor();
    assert.equal((await calls()).length,3); await button(review,"关闭").click();

    decision=async()=>null; await arm.click(); await confirm.waitFor();
    const gate=Promise.withResolvers(), arrived=Promise.withResolvers(), delayed=Promise.withResolvers();
    decision=async()=>{arrived.resolve();await gate.promise;delayed.resolve();return null;};
    await confirm.click(); await arrived.promise;
    await button(review,"取消").click(); gate.resolve(); await delayed.promise;
    assert.equal((await calls()).length,3,"canceling final preflight must not archive the native session");

    decision=async()=>null; await arm.click(); await confirm.waitFor(); await confirm.click();
    await review.getByText("已归档 DSH 主会话，任务卡未改动。",{exact:true}).waitFor();
    assert.equal(preview.length,7);
    assert.ok(preview.every(p=>p.id==="t_delivery"&&p.sessionId==="fixture-session"&&p.expectedUpdatedAt));
    assert.deepEqual((await calls()).slice(3),[["archive","fixture-session"]]);
    await button(review,"关闭").click(); await source.getByText("DSH 会话已归档",{exact:true}).waitFor();
    await button(drawer,"更多任务操作").click();
    await page.getByRole("menuitem",{name:"恢复任务",exact:true}).click();
    await page.getByText("仅恢复任务卡，DSH 会话未改动。",{exact:true}).first().waitFor();
    assert.ok(!fixture.readState().tasks.find(t=>t.id==="t_delivery").archived); assert.equal((await calls()).length,4);

    await page.evaluate(()=>window.archiveProbe.setActive("fixture-session"));
    const taskRow = () => fixture.readState().tasks.find(t=>t.id==="t_delivery");
    const combined = page.getByRole("dialog",{name:"归档任务和主会话",exact:true});
    const archiveBoth = button(combined,"确认归档任务和主会话");
    const openCombined = async (where, menu) => {
      await where.getByRole("button",{name:menu}).click();
      await page.getByRole("menuitem",{name:"归档任务和主会话…",exact:true}).click();
      await archiveBoth.waitFor();
    };
    await openCombined(drawer,/^更多任务操作$/);
    await combined.getByText("验证交付",{exact:true}).waitFor();
    await combined.getByText("fixture-session",{exact:true}).waitFor();
    await button(combined,"取消").click();
    assert.equal(taskRow().archived,false);
    assert.equal((await calls()).length,4);

    await openCombined(drawer,/^更多任务操作$/);
    decision=async payload=>payload.withTask ? null : "active";
    await archiveBoth.click();
    await combined.getByRole("status").filter({hasText:"任务已归档，DSH 主会话归档未确认。"}).waitFor();
    assert.equal(taskRow().archived,true);
    assert.equal((await calls()).length,4,"a newly active session is preserved after the card write");
    assert.equal(preview.at(-1).expectedUpdatedAt,taskRow().updatedAt);
    assert.equal(preview.at(-1).withTask,undefined);

    await button(combined,"关闭").click();
    await button(drawer,"更多任务操作").click();
    await page.getByRole("menuitem",{name:"恢复任务",exact:true}).click();
    await drawer.getByRole("button",{name:"打开会话",exact:true}).waitFor();
    await page.keyboard.press("Escape");
    await drawer.waitFor({state:"detached"});
    decision=async()=>null;
    await openCombined(page.locator('.sk-card[data-task-id="t_delivery"]'),/^任务操作：/);
    await page.setViewportSize({width:320,height:640});
    assert.ok(await combined.evaluate(el=>{
      const rect=el.getBoundingClientRect();
      return rect.left>=0 && rect.right<=innerWidth && rect.top>=0 && rect.bottom<=innerHeight && el.scrollWidth<=el.clientWidth+1;
    }),"combined archive review must fit a narrow board");
    await archiveBoth.click();
    await combined.getByText("任务和 DSH 主会话已归档。",{exact:true}).waitFor();
    assert.equal(taskRow().archived,true);
    assert.deepEqual((await calls()).slice(4),[["archive","fixture-session"]]);
  } finally {await page.unroute(endpoint,apiRoute);await page.unroute("**/host.js",hostRoute);}
}
