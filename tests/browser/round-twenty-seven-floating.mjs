import assert from "node:assert/strict";
import { fetchFixtureState } from "./fixture.mjs";

function floatingHost() {
  const React = window.React, slots = new Map();
  localStorage.setItem("dsh-super-kanban:prefs", JSON.stringify({version:2, floatSummaries:["running"]}));
  let statuses = new Map(); const listeners = new Set();
  let selected = null, mountedReads = 0;
  const subscribers = new Set();
  const layout = { selectPanel:id=>{window.selectedFloatPanel=id;}, panelInfo:{getSnapshot:()=>({activePanelId:null}),subscribe:()=>()=>{}} };
  const sidebar = {mounted:{getSnapshot:()=>{mountedReads++;return selected;},
    subscribe:fn=>{subscribers.add(fn);return ()=>subscribers.delete(fn);}}};
  window.setFloatForeground = id => { selected=id; subscribers.forEach(fn=>fn()); };
  window.floatForegroundCounts = () => ({reads:mountedReads,listeners:subscribers.size});
  // Only a provider's *reported* pending interaction is rendered; none of these tests answers it.
  window.setFloatApproval = value => {
    statuses = value ? new Map([["other", { pendingInteraction: { kind: "approval", key: "fixture",
      toolName: "read_file", reason: "Synthetic check", answerable: true, async answer() { throw Error("must not answer"); } } }]]) : new Map();
    listeners.forEach(fn => fn());
  };
  function useStatus(select) {
    return React.useSyncExternalStore(fn => { listeners.add(fn); return () => listeners.delete(fn); }, () => select(statuses));
  }
  window.__ModuleLoader__ = { load({factory}) {
    factory(() => React).apply({ get: name => name === "locale" ? { getSnapshot: () => ({ active: document.documentElement.lang }) } :
      name === "layout" ? layout : name === "sidebarRight" ? sidebar : undefined,
      effect: setup => setup(), sidebarRightTabs: {register() {}},
      slots:{ inject(_key,setup){const it=setup(); if(it?.next) Array.from(it);}, register({name},render){slots.set(name,render);} } });
    const hostTitlebar = React.createElement("div", { "data-window-drag": "", style: {
      position: "fixed", top: 0, left: 280, right: 0, height: 76, WebkitAppRegion: "drag",
    } });
    window.ReactDOM.createRoot(document.getElementById("root")).render(React.createElement(React.Fragment, null,
      hostTitlebar, slots.get("shell.overlay")({useSessionStatus:useStatus})));
  }};
}

export async function verifyFloatingLandingAndSearch(page, fixture) {
  await page.addInitScript(() => {
    localStorage.setItem("dsh-super-kanban:filters", JSON.stringify({ hiddenTags: ["later"], query: "unrelated" }));
    localStorage.setItem("dsh-super-kanban:filters:side", JSON.stringify({ hiddenTags: ["QA"] }));
  });
  await page.route("**/host.js", route => route.fulfill({contentType:"application/javascript",body:"("+floatingHost.toString()+")()"}));
  await page.route("**/super-kanban/api/state*", async route => {
    const response = await fetchFixtureState(route);
    const state = await response.json();
    state.tasks = [
      { id:"parked", title:"Photo parked", tags:["QA","later"], status:"in_progress", attention:"acceptance",
        review:{sessionId:"parked", at:Date.now()}, lastActivityAt:Date.now() },
      { id:"qa-a", title:"Photo export", tags:["QA"], status:"backlog", lastActivityAt:Date.now() },
      { id:"qa-b", title:"Photo labels", tags:["QA"], status:"backlog", lastActivityAt:Date.now() },
      { id:"other", title:"Inbox", status:"backlog", lastActivityAt:Date.now() },
      { id:"archived", title:"Photo archives", tags:["QA"], status:"backlog", archived:true, lastActivityAt:Date.now() },
    ];
    return route.fulfill({response,json:state});
  });
  await page.setViewportSize({width:1440,height:900});
  await page.goto(fixture.url+"/?lang=en");
  const trigger=page.locator(".sk-float-trigger"), dialog=page.locator(".sk-float-panel"), search=dialog.getByRole("searchbox");
  const pressed = () => dialog.locator(".sk-float-metrics button[aria-pressed=true]").innerText();
  await trigger.waitFor();
  const entry = await trigger.boundingBox();
  await page.mouse.move(entry.x + entry.width / 2, entry.y + entry.height / 2);
  await page.mouse.down();
  await page.mouse.move(1360, 44, { steps: 8 });
  await page.mouse.up();
  await trigger.click();
  await dialog.getByRole("button",{name:"Photo export",exact:true}).waitFor();
  assert.equal(await dialog.getByText("Photo parked", {exact:true}).count(), 0);
  assert.equal(await page.locator(".sk-pin-card").count(), 0, "muted reviews stay off the floating strip");
  const tools = dialog.locator(".sk-float-tools"), more = tools.getByRole("button", { name: "More floating board actions" });
  const pinned = tools.getByRole("button", { name: "Pin panel (keep open when clicking outside)", exact: true });
  const toolBox = await tools.boundingBox();
  assert.ok(toolBox.y >= 0 && toolBox.y + toolBox.height <= 76, "the panel opens at its moved position, over the host drag band");
  assert.equal(await dialog.getAttribute("data-window-drag-exclude"), "");
  assert.equal(await page.locator(".sk-floating").getAttribute("data-window-drag-exclude"), null);
  await pinned.click();
  await tools.locator('[aria-pressed="true"]').click();
  const menu = dialog.getByRole("menu", { name: "More floating board actions" });
  const dock = tools.getByRole("button", {name:"Dock beside conversation",exact:true});
  const full = tools.getByRole("button", {name:"Open full-page board",exact:true});
  const enlarge = tools.getByRole("button", {name:"Enlarge panel",exact:true});
  await dock.waitFor(); await full.waitFor(); await enlarge.waitFor();
  assert.equal(await more.count(),0,"do not put a lone size command behind a second menu on a roomy panel");
  assert.equal(await tools.getByRole("button").count(),6);
  await full.focus(); await page.setViewportSize({width:420,height:900}); await more.waitFor();
  await page.waitForFunction(()=>document.activeElement?.matches(".sk-float-tools .sk-quick-trigger"));
  assert.equal(await tools.getByRole("button").count(),4);
  await more.focus(); await more.press("Enter");
  await menu.getByRole("menuitem", { name: "Enlarge panel", exact: true }).waitFor();
  await menu.getByRole("menuitem",{name:"Dock beside conversation",exact:true}).waitFor();
  await menu.getByRole("menuitem",{name:"Open full-page board",exact:true}).waitFor();
  assert.equal(await menu.getAttribute("data-window-drag-exclude"), "");
  for (const surface of [page.locator(".sk-floating"), menu]) {
    assert.ok(await surface.evaluate((el) => !el.matches(":popover-open") ||
      getComputedStyle(el, "::backdrop").display === "none"), "a popover backdrop must not extend the native hit region");
    assert.ok(await surface.evaluate((el) => !CSS.supports("-webkit-app-region", "no-drag") ||
      getComputedStyle(el).getPropertyValue("-webkit-app-region") === "no-drag"));
  }
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  assert.ok(await more.evaluate((el) => el === document.activeElement));
  assert.ok(await dialog.isVisible());
  await more.click(); await menu.getByRole("menuitem", { name: "Enlarge panel", exact: true }).click();
  await page.locator(".sk-float-panel.is-large").waitFor();
  await more.click(); await menu.getByRole("menuitem", { name: "Restore panel size", exact: true }).click();
  await page.locator(".sk-float-panel.is-normal").waitFor();
  await more.focus(); await page.setViewportSize({width:1440,height:900}); await enlarge.waitFor();
  await page.waitForFunction(()=>document.activeElement?.matches(".sk-float-layout-tools [data-sk-reflow-default]"));
  await tools.getByRole("button", { name: "Collapse floating board", exact: true }).click();
  await trigger.waitFor();
  assert.equal(await trigger.getAttribute("data-window-drag-exclude"), "");
  assert.ok((await trigger.boundingBox()).y < 76, "collapse restores the moved entry");
  await page.setViewportSize({width:390,height:720});
  await trigger.click();
  assert.match(await pressed(), /Recent/);
  await page.evaluate(()=>window.setFloatApproval(true));
  await dialog.locator(".sk-float-metrics button").filter({hasText:/Attention.*1/i}).waitFor();
  assert.match(await pressed(), /Recent/, "live changes do not steal the selected view");
  await search.focus(); await search.press("Escape"); await trigger.click();
  await dialog.locator(".sk-float-approvals").waitFor(); assert.match(await pressed(), /Attention/i);
  await search.fill("photo QA");
  const elsewhere=dialog.getByRole("button",{name:/View matches in Recent/});
  assert.match(await elsewhere.innerText(), /\(2\)/, "exclude archived cards and match every search term");
  await elsewhere.waitFor(); await elsewhere.focus(); await elsewhere.press("Enter");
  await dialog.getByRole("button",{name:"Photo labels",exact:true}).waitFor();
  assert.match(await pressed(), /Recent/); assert.equal(await search.inputValue(),"photo QA");
  assert.equal(await search.evaluate(el=>el===document.activeElement),true);
  assert.equal(await dialog.locator(".sk-float-row").count(),2);
  assert.equal(await elsewhere.count(),0);
  await dialog.locator(".sk-float-metrics button").filter({hasText:/Running/i}).click();
  await search.fill("does-not-exist"); assert.equal(await elsewhere.count(),0);
  await search.fill("photo QA"); await elsewhere.waitFor();
  assert.equal(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,"narrow panel must not overflow");
  await page.setViewportSize({width:320,height:720});
  await more.waitFor();
  assert.ok(await tools.evaluate(group => {
    const panel = group.closest(".sk-float-panel").getBoundingClientRect();
    return [...group.querySelectorAll("button")].every(button => {
      const rect = button.getBoundingClientRect();
      return rect.left >= panel.left && rect.right <= panel.right && button.scrollHeight <= button.clientHeight + 1;
    });
  }), "quick chat and the close button fit the smallest floating header");
  await search.focus(); await search.press("Escape"); await trigger.click();
  assert.match(await pressed(), /Running/, "the user's explicit selection survives reopening even with a pending approval");
  // Successful create followed by a failed state read must still offer the acknowledged card.
  let writes = 0;
  await page.route("**/super-kanban/api/command", route => {
    const { op, payload } = route.request().postDataJSON();
    if (op !== "task.create") return route.fallback();
    writes++;
    return route.fulfill({ json: { ok: true, data: { ...payload, id: "t_" + payload.requestId, createdAt: "2030-01-01" } } });
  });
  await page.route("**/super-kanban/api/state*", route => writes
    ? route.fulfill({ json: { ok: false, message: "Fixture read unavailable" } }) : route.fallback());
  const quick = dialog.locator(".sk-float-add input");
  await quick.fill("Synthetic floating card");
  await quick.dispatchEvent("compositionstart");
  await quick.press("Enter");
  assert.equal(await quick.inputValue(), "Synthetic floating card");
  assert.equal(writes, 0);
  await quick.dispatchEvent("compositionend");
  await quick.press("Enter");
  const receipt = dialog.locator(".sk-float-notice");
  await receipt.getByText("Added to “To do”", {exact:true}).waitFor();
  await dialog.locator('[role="alert"]').first().waitFor();
  assert.equal(await quick.inputValue(), "");
  assert.doesNotMatch(await dialog.innerText(), /Save failed|Could not save/);
  await receipt.getByRole("button", {name:"Open task",exact:true}).click();
  await dialog.waitFor({state:"hidden"});
  assert.ok(await page.evaluate(()=>window.selectedFloatPanel));
  assert.equal(writes, 1);
}


export async function verifyFloatingForegroundEvents(page, fixture) {
  await page.route("**/host.js", route => route.fulfill({contentType:"application/javascript",body:"("+floatingHost.toString()+")()"}));
  await page.goto(fixture.url+"/?lang=en");
  await page.locator(".sk-float-trigger").waitFor();
  await page.waitForFunction(()=>window.floatForegroundCounts().listeners===1);
  await page.evaluate(()=>window.setFloatApproval(true));
  const background = page.locator(".sk-pin-card.is-approval");
  await background.waitFor();
  await page.evaluate(()=>window.setFloatForeground("other"));
  await background.waitFor({state:"hidden"}); // now belongs to the foreground conversation
  await page.evaluate(()=>window.setFloatForeground("a-different-session"));
  await background.waitFor(); // still actionable, now background
  // Observe for more than two old 600ms polling cycles without relying on
  // timing for the actual switch or waiting for another incoming event.
  const reads = await page.evaluate(()=>window.floatForegroundCounts().reads);
  await page.waitForTimeout(1350);
  assert.deepEqual(await page.evaluate(()=>window.floatForegroundCounts()), {reads,listeners:1});
}
