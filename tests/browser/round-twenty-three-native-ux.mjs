import assert from "node:assert/strict";

// Only the native shell is substituted. Both slot trees and the task drawer run the shipped bundle.
// Archive promises are controlled independently of the mounted session, as on an interrupted host.
function shell() {
  const React = window.React, h = React.createElement, slots = new Map();
  const listeners = new Set(), archiveListeners = new Set();
  const subscribe = set => listener => { set.add(listener); return () => set.delete(listener); };
  const notify = set => { for (const callback of set) callback(); };
  let panel = location.search.includes("board") ? "super-kanban" : null, mounted = "elsewhere", release;
  const archived = new Set(["fixture-session", "unbound-archived"]);
  const probe = window.nativeUX = { calls: [], allowPage:true,
    panel: () => panel, mounted: () => mounted,
    setPanel(value) { panel = value; notify(listeners); },
    mark(id, isArchived) { if (isArchived) archived.add(id); else archived.delete(id); notify(archiveListeners); },
    releaseRestore() { release?.(); }, };
  const services = {
    locale:{ getSnapshot:() => ({active:"zh"}) },
    layout:{ panelInfo:{getSnapshot:()=>({activePanelId:panel}),subscribe:subscribe(listeners)},
      selectPanel(id) { if (!probe.allowPage) throw Error("fixture unavailable"); probe.setPanel(id); } },
    sidebarRight:{ mounted:{getSnapshot:()=>mounted} },
    workspaces:{list:{getSnapshot:()=>({phase:"ready",state:"idle",archivedSessionIds:[...archived]}),subscribe:subscribe(archiveListeners)}},
    uiWorkspace:{
      openSession(id) { probe.calls.push(["open",id]); return false; },
      archiveSession(id) { probe.calls.push(["archive",id]); probe.mark(id,true); },
      async unarchiveSession(id) {
        probe.calls.push(["restore",id]);
        await new Promise(resolve => { release = resolve; });
        probe.mark(id,false); release = undefined;
      },
    },
  };
  window.__ModuleLoader__ = { load({factory}) {
    factory(() => React).apply({get:name=>services[name],effect:setup=>setup(),sidebarRightTabs:{register(){}},
      slots:{inject(_key,setup){const it=setup(); if(it?.next) Array.from(it);},register({name},render){slots.set(name,render);}}});
    function Shell() {
      const [,rerender] = React.useReducer(n=>n+1,0);
      React.useEffect(()=>subscribe(listeners)(rerender),[]);
      return h(React.Fragment,null,
        panel==="super-kanban" ? h("div",{id:"board",style:{height:"100vh"}},slots.get("main")({})) : h("div",null,"Host conversation"),
        slots.get("shell.overlay")({}));
    }
    ReactDOM.createRoot(document.getElementById("root")).render(h(Shell));
  }};
}
const hostRoute = route => route.fulfill({contentType:"application/javascript",body:"("+shell.toString()+")()"});
const button = (where,name) => where.getByRole("button",{name,exact:true});
const calls = page => page.evaluate(()=>window.nativeUX.calls);

export async function verifyFloatingChecklistHandoff(page, fixture) {
  await page.route("**/host.js", hostRoute);
  const initial = fixture.readState().tasks.find(task => task.id === "t_delivery");
  const response = await page.request.post(fixture.url + "/super-kanban/api/command", {
    headers: { Origin: fixture.url }, data: { op: "task.addSubtask", payload: {
      id: initial.id, text: "复核报告中的失败用例", expectedUpdatedAt: initial.updatedAt,
    } },
  });
  assert.ok(response.ok(), await response.text());
  const reviewed = fixture.readState().tasks.find(task => task.id === initial.id);
  await page.goto(fixture.url);
  await page.locator(".sk-float-trigger").click();
  const row = page.locator(".sk-float-row").filter({ hasText: "验证交付" });
  const review = button(row, "查看剩余 1 项子任务");
  await review.waitFor();
  assert.equal(await row.locator("button.primary").count(), 1);
  assert.equal(await button(row, "确认验收").count(), 0);
  await review.press("Enter");
  const drawer = page.locator(".sk-drawer");
  const checklist = drawer.getByRole("button", { name: "标记完成：复核报告中的失败用例", exact: true });
  await drawer.locator(".sk-subtask-toggle:focus").waitFor();
  assert.equal(await checklist.getAttribute("aria-pressed"), "false");
  assert.equal(fixture.readState().tasks.find(task => task.id === initial.id).updatedAt, reviewed.updatedAt);
  assert.deepEqual(await calls(page), []);
}

export async function verifyFloatingArchivedSource(page,fixture) {
  await page.route("**/host.js",hostRoute);
  // Present two real board rows with fresh review signals. Only the first actually links the archived session.
  const signalAt = Date.now();
  await page.route("**/super-kanban/api/state*", async route => {
    const response = await route.fetch();
    if (response.status() === 304) return route.fulfill({response});
    const state = await response.json();
    for (const task of state.tasks) {
      const sessionId = task.id === "t_delivery" ? "fixture-session" : "unbound-archived";
      task.review = {sessionId,seq:3,at:signalAt,kind:"completed"};
    }
    await route.fulfill({response,json:state});
  });
  await page.goto(fixture.url);
  const pins = page.getByRole("group",{name:"待查看的会话结果"});
  const pin = button(pins,"打开会话：验证交付");
  await button(pins,"打开会话：示例待办 0").click();
  assert.deepEqual(await calls(page),[],"an archived ID without an exact card link is not a native Open");
  await page.getByText("DSH 会话已归档，请在 DSH 中核对。",{exact:true}).waitFor();
  assert.equal(await page.locator(".sk-drawer").count(),0);
  await page.evaluate(()=>{window.nativeUX.allowPage=false;});
  await pin.click();
  assert.deepEqual(await calls(page),[]);
  assert.ok(await pin.isVisible(),"a failed handoff must not mark this session as the current conversation");
  assert.equal(await page.locator(".sk-pin-check.is-floating").count(),0);
  await page.evaluate(()=>{window.nativeUX.allowPage=true;});
  const drawer = page.locator(".sk-drawer"), openPanel = () => page.locator(".sk-float-trigger").click();
  await pin.click(); await drawer.getByRole("heading",{name:"验证交付",exact:true}).waitFor();
  assert.deepEqual(await calls(page),[],"review strip hands off to the exact card; no restore or open");
  async function leaveBoard() {
    await button(drawer,"关闭任务详情").click(); await page.evaluate(()=>window.nativeUX.setPanel(null)); await pin.waitFor();
  }
  await leaveBoard();
  for (const entry of ["source", "modified-title"]) {
    await openPanel();
    const panel = page.locator(".sk-float-panel");
    await panel.getByRole("button",{name:/^(近期|最近)/}).click();
    const row = panel.locator(".sk-float-row").filter({hasText:"验证交付"});
    if (entry === "source") await button(row,"打开会话").click();
    else await button(row,"验证交付").click({modifiers:["Alt"]});
    await drawer.getByRole("heading",{name:"验证交付",exact:true}).waitFor();
    assert.deepEqual(await calls(page),[],entry+" must review the original card without a host write");
    await leaveBoard();
  }
  await page.evaluate(()=>window.nativeUX.mark("fixture-session",false));
  await pin.click();
  assert.deepEqual(await calls(page),[["open","fixture-session"]]);
  assert.ok(await pin.isVisible(),"an unconfirmed navigation must not temporarily tuck away the review");
  assert.equal(await page.evaluate(()=>window.nativeUX.mounted()),"elsewhere");
}

export async function verifyNativeWaitingExit(page,fixture) {
  await page.route("**/host.js",hostRoute);
  await page.goto(fixture.url+"?board");
  const drawer = page.locator(".sk-drawer"), review = page.getByRole("dialog",{name:"恢复并打开 DSH 会话",exact:true});
  await page.locator('.sk-card[data-task-id="t_delivery"] .sk-card-open').click();
  const source = drawer.locator(".sk-drawer-sec").filter({has:page.locator(".sk-session-line")});
  await button(source,"恢复并打开 DSH 会话").click(); await button(review,"确认恢复并打开").click();
  await page.waitForFunction(()=>window.nativeUX.calls.length===1);
  await page.keyboard.press("Escape");
  assert.equal(await review.isVisible(),false,"a pending host request must not trap the entire drawer");
  assert.equal(await drawer.getAttribute("inert"),null);
  await page.getByText("已返回任务卡。DSH 可能仍在处理，请在会话列表核对结果。",{exact:true}).first().waitFor();
  await button(source,"恢复并打开 DSH 会话").click(); await button(review,"确认恢复并打开").click();
  await review.getByText("这条会话正在处理其他操作，请稍后重新核对。",{exact:true}).waitFor();
  assert.deepEqual(await calls(page),[["restore","fixture-session"]],"opening another review does not send a duplicate");
  await button(review,"关闭").click();
  await page.evaluate(()=>window.nativeUX.releaseRestore());
  await button(source,"打开会话").waitFor();
  assert.deepEqual(await calls(page),[["restore","fixture-session"]],"a dismissed review must never navigate after a late restore");
  assert.ok(await drawer.isVisible());
  assert.equal(await page.evaluate(()=>window.nativeUX.mounted()),"elsewhere");
  assert.ok(!fixture.readState().tasks.find(t=>t.id==="t_delivery").archived);
}
