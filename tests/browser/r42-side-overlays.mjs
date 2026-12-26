import assert from "node:assert/strict";

// The page viewport stays wide; only DSH's offset right-hand slot is resized.
export function overlayHost() {
  window.__ModuleLoader__ = { load({ factory }) {
    const slots = new Map(), R = window.React;
    factory(() => R).apply({
      get: key => key === "locale" ? { getSnapshot: () => ({ active: document.documentElement.lang }) } : undefined,
      effect: setup => setup(), slots: {
        inject(_n, r) { const it = r(); if (it?.next) Array.from(it); },
        register({ name }, fn) { slots.set(name, fn); },
      },
    });
    const side = !location.search.includes("surface=page");
    const frame = side ? { position:"absolute",right:"24px",top:"74px",width:"405px",height:"510px" } : {width:"100vw",height:"100vh"};
    window.ReactDOM.createRoot(document.getElementById("root")).render(R.createElement(R.Fragment,null,
      R.createElement("button",{id:"native",style:{position:"absolute",left:"22px",top:"14px"}},"Native session"),
      R.createElement("div",{id:"pane",style:frame},slots.get(side ? "sidebar.right.pane.tab" : "main")(
        side ? { sessionId:"fixture-session",useTabInfo:()=>({tab:{visible:true}}) } : {}))));
  }};
}

const inside = (inner, outer, message) => {
  assert.ok(inner && outer && inner.width > 0 && inner.height > 0 &&
    inner.x >= outer.x - 1 && inner.y >= outer.y - 1 &&
    inner.x + inner.width <= outer.x + outer.width + 1 && inner.y + inner.height <= outer.y + outer.height + 1,
    message + " " + JSON.stringify({inner,outer}));
};

export async function verifyPaneOverlays(page, url, language = "en") {
  const en = language === "en", view = { width:1450,height:860 };
  await page.route("**/host.js", r=>r.fulfill({contentType:"text/javascript",body:"("+overlayHost.toString()+")()"}));
  await page.setViewportSize(view);
  const open = async (surface) => {
    await page.goto(url+"/?lang="+language+"&surface="+surface);
    await page.locator(".sk-header-actions").waitFor();
  };
  const board = page.locator(".sk-page"), pane = page.locator("#pane");
  const settings = board.locator(".sk-settings-panel"), source = board.locator(".sk-source-modal");
  const mask = board.locator(".sk-source-mask");
  const more = board.getByRole("button",{name:en?"More board actions":"更多看板操作",exact:true});
  const settingsButton = board.getByRole("button",{name:en?"Settings":"设置",exact:true});
  const managerLabel = en ? "Manage connection" : "管理连接";
  const manager = settings.getByRole("button",{name:managerLabel,exact:true});
  const openSettings = async () => {
    if (await settingsButton.isVisible()) await settingsButton.click();
    else { await more.click(); await board.getByRole("menuitem",{name:en?"Settings":"设置",exact:true}).click(); }
    await settings.waitFor();
  };
  const openSource = async () => {
    await settings.locator(".sk-source-scopes > summary").click();
    await manager.click(); await source.waitFor();
  };
  const geometry = async (dialog) => {
    const bounds = await pane.boundingBox(), m = await dialog.locator("..").boundingBox();
    inside(m,bounds,"mask escaped the right slot"); inside(bounds,m,"mask left holes in the right slot");
    inside(await dialog.boundingBox(),bounds,"dialog escaped the right slot");
    const foot = dialog.locator(".sk-modal-foot:visible").last();
    inside(await foot.boundingBox(),bounds,"dialog controls outside the right slot: "+await dialog.evaluate(el=>JSON.stringify([el,...el.children].map(e=>[e.className,e.getBoundingClientRect().y,e.getBoundingClientRect().height,e.scrollTop,getComputedStyle(e).flex,getComputedStyle(e).display,getComputedStyle(e).minHeight,getComputedStyle(e).maxHeight]))));
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth+1), "horizontal clipping in dialog");
    assert.ok(await dialog.locator(".sk-modal-body:visible").first().evaluate(el => el.scrollWidth <= el.clientWidth+1), "horizontal clipping in scrollable content");
    assert.ok(await page.locator("#native").evaluate(el=>{const r=el.getBoundingClientRect();return el===document.elementFromPoint(r.x+3,r.y+3);}),"modal blocked unchanged DSH window");
  };
  const resize = async (w,h) => {
    await pane.evaluate((el,[w,h])=>{el.style.width=w+"px";el.style.height=h+"px";},[w,h]);
    await page.waitForFunction(w=>Number(document.querySelector(".sk-page").dataset.rootWidth)===w,w);
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  };
  await open("side");
  await more.click();
  const menu = board.getByRole("menu",{name:en?"More board actions":"更多看板操作"});
  inside(await menu.boundingBox(),await pane.boundingBox(),"menu escaped its opening pane");
  await resize(320,360);
  inside(await menu.boundingBox(),await pane.boundingBox(),"menu lost its pane during resize");
  await page.keyboard.press("Escape");
  assert.ok(await more.evaluate(el=>document.activeElement===el),"menu did not restore its trigger");
  await resize(405,510);
  await openSettings(); await geometry(settings);
  await openSource();
  // Measure scrolling only after the dialog's entry transform has settled.
  await source.evaluate(el => Promise.allSettled(el.getAnimations()
    .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
    .map(animation => animation.finished)));
  await geometry(source);
  assert.equal(await mask.evaluate(el=>el.hasAttribute("popover")),false,"pane dialog must not enter the top layer");
  assert.equal(await source.getAttribute("aria-modal"),"false","the sibling session is not modal");
  for(const [w,h] of [[320,330],[905,490],[405,390]]) {
    await resize(w,h); await geometry(source);
    if(w === 905) assert.ok((await source.boundingBox()).width <= 682,"wide sidebar stretched a reading dialog");
    const foot = source.locator(".sk-modal-foot"), before = await foot.boundingBox();
    const scroll = await source.locator(".sk-modal-body").evaluate(el=>{el.scrollTop=el.scrollHeight;return [el.scrollTop,el.clientHeight,el.scrollHeight];});
    assert.ok(scroll[1]>20 && (scroll[2] <= scroll[1]+1 || scroll[0]>0),"reader cannot reach the rest of the form");
    assert.ok(Math.abs((await foot.boundingBox()).y-before.y)<2,"scrolling moved the dialog actions");
  }
  assert.notEqual(await page.evaluate(()=>document.body.style.overflow),"hidden","pane dialog locked the whole host");
  await page.locator("#native").click();
  // WebKit does not focus a native host button on pointer activation.
  await page.locator("#native").focus(); await page.keyboard.press("Escape");
  assert.ok(await source.isVisible() && await page.locator("#native").evaluate(el=>document.activeElement===el),"side dialog intercepted unrelated DSH focus/Escape");
  const back = source.locator(".sk-modal-foot button").first(); await back.focus();
  await page.keyboard.press("Escape"); await settings.waitFor(); await geometry(settings);
  assert.ok(await manager.evaluate(el=>el===document.activeElement),"Return from Connections missed the originating scope");
  await page.keyboard.press("Escape"); await settings.waitFor({state:"hidden"});
  assert.ok(await more.evaluate(el=>el===document.activeElement),"side settings did not return to its toolbar trigger");
  const create = board.getByRole("button",{name:en?"New task":"新建任务",exact:true}).first();
  await create.click();
  const form = board.locator(".sk-modal:visible").last(); await geometry(form);
  await page.keyboard.press("Escape"); await form.waitFor({state:"hidden"});
  assert.ok(await create.evaluate(el=>el===document.activeElement),"new task did not return to the board");
  await open("page"); await openSettings(); await openSource();
  assert.equal(await mask.evaluate(el=>el.matches(":popover-open")),true,"global Connections lost its intentional top layer");
  assert.equal(await source.locator(".sk-toasts[role=status]").count(), 1, "notices need to be in the top layer and focus scope");
  assert.equal(await board.locator(".sk-toasts").count(), 1, "announcements must not be duplicated");
  assert.equal(await source.getAttribute("aria-modal"),"true");
  const b = await mask.boundingBox();assert.ok(Math.abs(b.width-view.width)<2 && Math.abs(b.height-view.height)<2,"global mask became pane-sized");
  const s = await source.boundingBox();assert.ok(Math.abs(s.x+s.width/2-view.width/2)<2,"global Connections is not centered");
}
