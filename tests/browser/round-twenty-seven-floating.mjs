import assert from "node:assert/strict";

function floatingHost() {
  const React = window.React, slots = new Map();
  localStorage.setItem("dsh-super-kanban:prefs", JSON.stringify({version:2, floatSummaries:["running"]}));
  let statuses = new Map(); const listeners = new Set();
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
    factory(() => React).apply({ get: name => name === "locale" ? { getSnapshot: () => ({ active: document.documentElement.lang }) } : undefined,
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
  await page.route("**/host.js", route => route.fulfill({contentType:"application/javascript",body:"("+floatingHost.toString()+")()"}));
  await page.route("**/super-kanban/api/state*", async route => {
    const response = await route.fetch();
    if (response.status() === 304) return route.fulfill({response});
    const state = await response.json();
    state.tasks = [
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
  const tools = dialog.locator(".sk-float-tools"), more = tools.getByRole("button", { name: "More floating board actions" });
  const pinned = tools.getByRole("button", { name: "Pin panel (keep open when clicking outside)", exact: true });
  const toolBox = await tools.boundingBox();
  assert.ok(toolBox.y >= 0 && toolBox.y + toolBox.height <= 76, "the panel opens at its moved position, over the host drag band");
  assert.equal(await dialog.getAttribute("data-window-drag-exclude"), "");
  assert.equal(await page.locator(".sk-floating").getAttribute("data-window-drag-exclude"), null);
  await pinned.click();
  await tools.locator('[aria-pressed="true"]').click();
  const menu = dialog.getByRole("menu", { name: "More floating board actions" });
  assert.equal(await tools.getByRole("button").count(), 4);
  await more.focus(); await more.press("Enter");
  await menu.getByRole("menuitem", { name: "Enlarge panel", exact: true }).waitFor();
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
  await search.focus(); await search.press("Escape"); await trigger.click();
  assert.match(await pressed(), /Running/, "the user's explicit selection survives reopening even with a pending approval");
}
