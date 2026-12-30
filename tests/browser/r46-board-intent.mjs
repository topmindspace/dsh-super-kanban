import assert from "node:assert/strict";
import english from "../../locales/en.mjs";

const labels = language => (key, ...values) => (language === "en" ? english[key] : key).replace(/\{(\d+)\}/g, (_, i) => values[i]);

// Move the actual scroll container and wait for the browser's own scroll event.
// Raw headless wheel input can arrive before the compositor registers a just-expanded
// disclosure as scrollable. Testing native scroll here keeps that timing out of the menu contract.
async function scrollWithoutClicking(area) {
  await area.evaluate(el=>new Promise((resolve,reject)=>{
    const initial = el.scrollTop;
    if (el.scrollHeight <= el.clientHeight + initial) return reject(new Error("expected room to scroll"));
    el.addEventListener("scroll",event=>{
      if (!event.isTrusted || el.scrollTop <= initial) reject(new Error("expected a real scroll"));
      else requestAnimationFrame(resolve);
    },{once:true});
    el.scrollBy({top:140,behavior:"instant"});
  }));
}

// The header does not move when a reader scrolls the task's separate body.
export async function verifyAnchoredMenu(page, fixture, language) {
  const t = labels(language);
  await page.setViewportSize({width:language === "en" ? 320 : 1140,height:620});
  await page.goto(fixture.url + "/?lang=" + language);
  await page.locator('.sk-card[data-task-id="t_delivery"] .sk-card-open').press("Enter");
  const drawer = page.locator(".sk-drawer"), trigger = drawer.getByRole("button",{name:t("更多任务操作"),exact:true});
  const body = drawer.locator(".sk-drawer-body"), menu = drawer.getByRole("menu");
  await drawer.waitFor(); await drawer.evaluate(el=>Promise.allSettled(el.getAnimations().map(a=>a.finished)));
  await drawer.locator(".sk-task-trace > summary").press("Enter");
  await drawer.locator(".sk-field-protection > summary").press("Enter");
  await body.evaluate(el=>{el.scrollTop=0;});
  await trigger.press("Enter"); await menu.waitFor();
  const before = await trigger.boundingBox();
  await scrollWithoutClicking(body);
  assert.deepEqual(await trigger.boundingBox(),before,"the header stayed in place");
  assert.ok(await menu.isVisible(),"scrolling the task's body must not detach its anchored header menu");
  await page.keyboard.press("ArrowDown");
  await menu.getByRole("menuitem",{name:t("查看字段保护"),exact:true}).press("Enter");
  await drawer.locator(".sk-field-protection summary:focus").waitFor();
  await drawer.getByRole("button",{name:t("关闭任务详情"),exact:true}).press("Enter");
  if (language==="en") await page.locator(".sk-status-tabs [role=tab]").first().press("Enter");
  const row = page.locator('.sk-card[data-task-id^="t_extra_"]').first(), cardMenu = row.locator(".sk-quick-trigger");
  const list = row.locator(".."); // ColumnCards is the scroll owner, including on the narrow board.
  await row.waitFor(); await cardMenu.press("Enter"); await page.getByRole("menu").waitFor();
  const y0 = (await cardMenu.boundingBox()).y;
  await scrollWithoutClicking(list);
  await page.getByRole("menu").waitFor({state:"hidden"});
  assert.ok((await cardMenu.boundingBox()).y < y0, "moving the actual opener closes its menu");
  assert.ok(await cardMenu.evaluate(el=>el===document.activeElement), "keyboard focus returns to the original card");
  // A real viewport change after opening still invalidates the placement.
  await cardMenu.scrollIntoViewIfNeeded();
  await cardMenu.press("Enter");
  await page.getByRole("menu").waitFor();
  await page.setViewportSize({ ...page.viewportSize(), height: 580 });
  await page.getByRole("menu").waitFor({ state: "hidden" });
  await cardMenu.and(page.locator(":focus")).waitFor();
}

// A second client removes the last source card, then restores the original state.
// Reading a board or choosing a display filter must not create or change any task.
export async function verifyToolFilterIntent(page, fixture, language) {
  const t = labels(language), url = fixture.url, original = fixture.readState();
  const act = async (op,payload) => {
    const r = await page.request.post(url + "/super-kanban/api/command",{headers:{origin:url}, data:{op,payload}});
    assert.ok(r.ok(),await r.text()); return (await r.json()).data;
  };
  const restore = async state => {
    const backup = {state}; await act("backup.restore",{backup,...await act("backup.preview",{backup})});
  };
  const base = original.tasks[0], tool = {...structuredClone(base), id:"t_r46_tool", title:"Synthetic tool card",
    externalRefs:[{tool:"opencode",nativeId:"r46-tool",directory:"/synthetic/r46",title:"Synthetic source",at:Date.now()}]};
  const mixed = {...original,tasks:[...original.tasks,tool]};
  await restore(mixed);
  const writes = [];
  page.on("request",r=>{if(r.method()==="POST" && r.url().endsWith("/api/command")) writes.push(r.postDataJSON().op);});
  await page.setViewportSize({width:language==="en"?320:1140,height:680});
  await page.goto(url + "/?lang=" + language);
  const root = page.locator('[data-super-kanban="page"]'), card = id=>root.locator('.sk-card[data-task-id="'+id+'"]');
  const button = (area,name)=>area.getByRole("button",{name,exact:true}), byTool = root.getByRole("group",{name:t("按工具筛选"),exact:true});
  await card(tool.id).waitFor();
  const filters = button(root,t(language==="en"?"搜索与筛选任务":"筛选任务"));
  await filters.press("Enter"); await button(byTool,"OpenCode").press("Enter"); await page.keyboard.press("Escape");
  await card(base.id).waitFor({state:"hidden"}); await card(tool.id).waitFor();
  const remove = button(root,t("移除筛选：{0}",t("工具：{0}","OpenCode")));
  await remove.waitFor();
  await restore(original); await card(tool.id).waitFor({state:"detached"});
  await filters.press("Enter"); const panel = root.locator(".sk-filter-popover");
  await panel.getByText(t("匹配任务：{0}",0),{exact:true}).waitFor();
  assert.ok(await remove.isVisible() && await button(byTool,"OpenCode").getAttribute("aria-pressed") === "true");
  assert.equal(await card(base.id).count(),0,"a refresh must not broaden an explicit source filter");
  await page.keyboard.press("Escape"); await page.reload(); await remove.waitFor();
  if (language==="en") {
    // Recover directly from the empty board; no need to wait for an external card to return.
    await remove.press("Enter"); await card(base.id).waitFor();
    await restore(mixed); await card(tool.id).waitFor();
    await filters.press("Enter"); await button(byTool,"OpenCode").press("Enter"); await page.keyboard.press("Escape");
  } else {
    await restore(mixed);
  }
  await card(tool.id).waitFor(); assert.equal(await card(base.id).count(),0);
  await remove.press("Enter"); await card(base.id).waitFor(); await card(tool.id).waitFor();
  assert.deepEqual(writes,[]);
}
