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
    window.ReactDOM.createRoot(document.getElementById("root")).render(slots.get("shell.overlay")({useSessionStatus:useStatus}));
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
  await page.setViewportSize({width:390,height:720});
  await page.goto(fixture.url+"/?lang=en");
  const trigger=page.locator(".sk-float-trigger"), dialog=page.locator(".sk-float-panel"), search=dialog.getByRole("searchbox");
  const pressed = () => dialog.locator(".sk-float-metrics button[aria-pressed=true]").innerText();
  await trigger.click();
  await dialog.getByRole("button",{name:"Photo export",exact:true}).waitFor();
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
