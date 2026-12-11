import assert from "node:assert/strict";

// Exercise the shipped bundle. A high-z hit shield stands in for Win32 caption hit
// testing, which a normal browser cannot perform. Geometry is checked separately
// so a top-layer popover cannot make an overlapping control falsely pass.
function shell() {
  const q = new URLSearchParams(location.search), surface = q.get("surface") || "page";
  const html = document.documentElement;
  html.toggleAttribute("data-windows-titlebar", true);
  html.style.setProperty("--dsh-windows-titlebar-height", "48px");
  const style = document.createElement("style");
  style.textContent = `
    html[data-windows-titlebar]{--dsh-frame-top-clearance:var(--dsh-windows-titlebar-height);--dsh-frame-chrome-top:var(--dsh-windows-titlebar-height)}
    html[data-windows-titlebar][data-fullscreen]{--dsh-frame-chrome-top:0px}
    #caption{position:fixed;inset:0 0 auto;height:var(--dsh-windows-titlebar-height);z-index:2147483647}
    html:not([data-windows-titlebar]) #caption,html[data-fullscreen] #caption{display:none}
  `;
  document.head.appendChild(style);
  const band = document.createElement("div");
  band.id = "caption"; document.body.appendChild(band);
  const React = window.React, h = React.createElement, slots = new Map();
  if (surface === "float") localStorage.setItem("dsh-super-kanban:prefs", JSON.stringify({ version: 2, floatOffset: Number(q.get("offset") || 2500) }));
  window.__ModuleLoader__ = { load({ factory }) {
    factory(() => React).apply({
      get: name => name === "locale" ? { getSnapshot: () => ({ active: "zh" }) } : undefined,
      effect: setup => setup(), sidebarRightTabs: { register() {} },
      slots: { inject(_key, setup) { const it = setup(); if (it?.next) Array.from(it); },
        register({ name }, render) { slots.set(name, render); } },
    });
    const statuses = new Map(), props = { useSessionStatus: select => select(statuses), useTabInfo: () => ({ tab: { visible: true } }) };
    const slot = { page: "main", side: "sidebar.right.pane.tab", float: "shell.overlay" }[surface];
    // A real page slot is padded below the native strip. Viewport-fixed plugin
    // overlays escape that padding; a partially covered header is still a bug.
    const box = surface === "side" ? { position:"fixed", top:80, right:0, bottom:0, width:700 } :
      { height:"100%", boxSizing:"border-box", paddingTop:"var(--dsh-frame-chrome-top,0px)" };
    window.ReactDOM.createRoot(document.querySelector("#root")).render(h("div",{ style:box }, slots.get(slot)(props)));
  } };
}

export async function verifyWindowCaption(page, fixture) {
  await page.route("**/host.js", route => route.fulfill({contentType:"application/javascript",body:"("+shell.toString()+")()"}));
  const go = surface => page.goto(fixture.url + "/?surface=" + surface);
  const bounds = el => el.evaluate(node => { const {top,bottom}=node.getBoundingClientRect(); return [top,bottom]; });
  const drawer = page.locator(".sk-drawer"), mask = page.locator(".sk-mask");
  const back = drawer.getByRole("button", {name:"关闭任务详情",exact:true});
  const more = drawer.getByRole("button", {name:"更多任务操作",exact:true});
  const open = () => page.locator(".sk-card-open").first().click();
  const checkDrawer = async top => {
    await back.waitFor();
    for (const [name, el] of [["drawer",drawer],["mask",mask]]) {
      const [y] = await bounds(el);
      assert.ok(Math.abs(y-top)<1, name+" starts at "+y+", expected "+top);
    }
    for (const el of [back, more]) {
      const [y, end] = await bounds(el);
      assert.ok(y>=top && end>y, "the full button must clear the caption");
      await el.hover();
      assert.ok(await el.evaluate(node => node.matches(":hover")));
    }
    await more.click(); const menu=page.getByRole("menu",{name:"更多任务操作"});
    await menu.getByRole("menuitem",{name:"删除任务",exact:true}).click();
    await menu.getByRole("menuitem",{name:"确认删除任务",exact:true}).waitFor();
    await page.keyboard.press("Escape"); await menu.waitFor({state:"detached"});
    await back.click(); await drawer.waitFor({state:"detached"});
  };
  await page.setViewportSize({width:1920,height:1080});
  await go("page"); await open(); await checkDrawer(48);
  // Heights are synthetic DPI/theme values, not guesses baked into production.
  await page.setViewportSize({width:1280,height:760});
  await page.evaluate(() => document.documentElement.style.setProperty("--dsh-windows-titlebar-height","63px"));
  await open(); await checkDrawer(63);
  await open();
  await page.evaluate(() => document.documentElement.setAttribute("data-fullscreen",""));
  await checkDrawer(0);
  await page.evaluate(() => {
    const r=document.documentElement; r.removeAttribute("data-fullscreen");
    r.removeAttribute("data-windows-titlebar"); r.style.setProperty("--dsh-frame-top-clearance","48px");
  });
  await open(); await checkDrawer(0);
  // Short windows pressure BOTH ends: reserving the caption must not push
  // footer controls off the bottom. Geometry, not only Chromium's top-layer
  // hit test, matters because an OS caption owns the strip before the DOM.
  await page.setViewportSize({width:1050,height:455}); await go("page");
  const setCaption = px => page.evaluate(v=>document.documentElement.style.setProperty("--dsh-windows-titlebar-height",v+"px"),px);
  const safeInWindow = async (el,cap) => {
    const [y,end] = await bounds(el), h=page.viewportSize().height;
    assert.ok(y>=cap-1 && end<=h+1 && end>y, "control outside usable window: "+JSON.stringify({y,end,cap,h}));
  };
  const checkModal = async (dialog,cap) => {
    await dialog.waitFor();
    // The mask also carries a native no-drag exclusion. Do not cover the
    // title bar with it, even when the dialog's content appears centered.
    assert.ok(Math.abs((await bounds(dialog.locator("..")))[0]-cap)<1, "modal mask covers native caption");
    await safeInWindow(dialog,cap);
    await safeInWindow(dialog.locator("h3").first(),cap);
  };
  const chat=page.locator(".sk-chat-modal"), settings=page.locator(".sk-settings-panel");
  await page.getByRole("button",{name:"快聊",exact:true}).click();
  await checkModal(chat,48);
  const closeChat=chat.getByRole("button",{name:"关闭快聊"}), switchModel=chat.getByRole("button",{name:"切换模型"});
  await safeInWindow(closeChat,48); await safeInWindow(switchModel,48); await safeInWindow(chat.locator(".sk-chat-composer"),48);
  await setCaption(63); await checkModal(chat,63);
  await page.evaluate(()=>document.documentElement.setAttribute("data-fullscreen","")); await checkModal(chat,0);
  await page.evaluate(()=>document.documentElement.removeAttribute("data-fullscreen")); await checkModal(chat,63);
  await closeChat.click(); await chat.waitFor({state:"hidden"});
  await page.getByRole("button",{name:"设置",exact:true}).click(); await checkModal(settings,63);
  await safeInWindow(settings.locator(".sk-modal-foot").last(),63);
  await settings.locator(".sk-source-scopes > summary").click();
  await settings.getByRole("button",{name:"管理连接",exact:true}).click();
  const connections=page.locator(".sk-source-modal"); await checkModal(connections,63);
  await safeInWindow(connections.locator(".sk-modal-foot").last(),63);
  await page.keyboard.press("Escape"); await settings.waitFor();
  await page.keyboard.press("Escape"); await settings.waitFor({state:"hidden"});
  await open(); await page.setViewportSize({width:1050,height:296}); await more.click();
  const drawerMenu=page.getByRole("menu",{name:"更多任务操作"}); await drawerMenu.waitFor();
  await safeInWindow(drawerMenu,63);
  const edit=drawerMenu.getByRole("menuitem",{name:"编辑详情",exact:true});
  await edit.click(); await page.getByRole("dialog").filter({has:page.getByRole("textbox")}).last().waitFor();
  await page.setViewportSize({width:1280,height:760});
  await go("side"); await open(); await checkDrawer(80);
  const sideActions=page.getByRole("button",{name:"更多看板操作",exact:true});
  const sideSettings=page.getByRole("button",{name:"设置",exact:true});
  if (await sideSettings.isVisible()) await sideSettings.click();
  else { await sideActions.click(); await page.getByRole("menuitem",{name:"设置",exact:true}).click(); }
  await checkModal(settings,80); await page.keyboard.press("Escape"); await settings.waitFor({state:"hidden"});
  await go("float");
  const entry=page.locator(".sk-float-trigger"), panel=page.locator(".sk-float-panel");
  const aboveCap = async el => { const [y]=await bounds(el); assert.ok(y>=48,"floating control overlaps caption at "+y); };
  await entry.waitFor(); await aboveCap(entry); await entry.click();
  const tools=panel.locator(".sk-float-tools");
  await tools.waitFor(); await aboveCap(tools);
  for (const name of ["停靠到会话右侧","打开全局看板","放大面板"]) {
    const target=tools.getByRole("button",{name,exact:true}); await target.waitFor(); await aboveCap(target);
  }
  await tools.getByRole("button",{name:"放大面板",exact:true}).click();
  await page.locator(".sk-float-panel.is-large").waitFor(); await aboveCap(tools);
  await page.setViewportSize({width:820,height:450});
  await aboveCap(tools);
  // From a conversation the standalone chat and its top-layer host are not
  // descendants of a .sk-page. They need the same bounds, not a pane inset.
  await tools.locator(".sk-float-chat").click();
  const standalone = page.locator(".sk-overlay-host .sk-chat-modal");
  await checkModal(standalone,48); await safeInWindow(standalone.locator(".sk-chat-composer"),48);
  await standalone.getByRole("button",{name:"关闭快聊"}).click(); await standalone.waitFor({state:"hidden"});
  assert.ok((await bounds(panel))[1] <= 450, "the enlarged panel still fits below the caption");
  await page.evaluate(() => document.documentElement.setAttribute("data-fullscreen",""));
  assert.ok((await bounds(tools))[0] < 48, "fullscreen reclaims the former caption strip");
  await page.evaluate(() => document.documentElement.removeAttribute("data-fullscreen"));
  await aboveCap(tools);
  await tools.getByRole("button",{name:"收起悬浮看板"}).click(); await aboveCap(entry);
  // A normal stored bottom offset remains draggable; do not pin every Windows
  // entry to the top boundary just to avoid its caption buttons.
  await go("float&offset=40"); await entry.waitFor();
  const start=await entry.boundingBox(), x=start.x+start.width/2, y=start.y+start.height/2;
  await page.mouse.move(x,y); await page.mouse.down();
  await page.mouse.move(x,y-90,{steps:6}); await page.mouse.up();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("dsh-super-kanban:prefs")).floatOffset > 100);
  const end=await entry.boundingBox();
  assert.ok(start.y-end.y>70 && end.y>=48, "drag moves within the usable window area");
}
