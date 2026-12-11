import assert from "node:assert/strict";

// The disposable shell drives host-effect disposal and real ReactDOM unmount separately,
// the ordering that caused the production white screen. Board HTTP and EventSource are real.
export async function verifyHostFirstBoardUnmount(page, fixture) {
  // Reuse the fixture's scripts, React, extension entry and HTTP service. Only expose the shell's lifecycle.
  const shell = () => {
    window.__ModuleLoader__ = {load({factory}) {
      const plugin = factory(() => window.React), app = document.getElementById("root");
      function install() {
        const effects = [], surfaces = new Map();
        plugin.apply({ get: name => name === "locale" ? {getSnapshot: () => ({active:"zh"})} : undefined,
          effect(setup) { const dispose = setup(); if (typeof dispose === "function") effects.push(dispose); },
          sidebarRightTabs: {register() {}},
          slots: {inject(_name, callback) {const result = callback(); if (result?.next) Array.from(result);},
            register({name}, render) {surfaces.set(name, render);} } });
        const rootNode = document.createElement("section"); app.appendChild(rootNode);
        const root = ReactDOM.createRoot(rootNode); root.render(surfaces.get("main")({}));
        return {stopHost() { for (const dispose of [...effects].reverse()) dispose(); },
          unmount() { root.unmount(); rootNode.remove(); } };
      }
      window.boardReloadFixture = {old: install(), install};
    }};
  };
  const route = request => request.fulfill({contentType: "text/javascript", body: "(" + shell.toString() + ")();"});
  // Keep the old catalog response in flight across Cordis disposal. The new owner's
  // choices must come from a fresh read, not from the old React surface or its cache.
  const pending = Promise.withResolvers();
  let catalogReads = 0;
  const catalogPath = "**/super-kanban/api/ai/models*";
  const catalogRoute = async r => {
    const old = ++catalogReads === 1, id = old ? "retired-model" : "current-model";
    if (old) await pending.promise;
    await r.fulfill({json:{ok:true,catalogAvailable:true,providers:[{id,name:id}],models:[{provider:id,id,name:id}]}});
  };
  await page.route(catalogPath,catalogRoute);
  const errors = [];
  const capture = err => errors.push(String(err));
  page.on("pageerror", capture); await page.route("**/host.js", route);
  try {
    await page.goto(fixture.url);
    const card = page.locator('.sk-card[data-task-id="t_delivery"] .sk-card-open');
    await card.waitFor();
    const modelButton = page.getByRole("button",{name:"选择模型",exact:true});
    const firstRead = page.waitForRequest(r => r.url().includes("/api/ai/models"));
    await modelButton.click(); await firstRead;
    await page.evaluate(() => window.boardReloadFixture.old.stopHost());
    const finished = page.waitForResponse(r => r.url().includes("/api/ai/models"));
    pending.resolve(); await (await finished).finished();
    // Let the old JSON body and React effects finish before remounting.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.evaluate(() => {
      const h = window.boardReloadFixture;
      h.old.unmount(); // React cleanup runs after its owner stopped the shared transport.
      h.current = h.install();
    });
    await card.waitFor(); await modelButton.click();
    const options = page.locator(".sk-model-select option");
    await options.filter({hasText:"current-model"}).waitFor({state:"attached"});
    assert.equal(await options.filter({hasText:"retired-model"}).count(),0);
    assert.equal(catalogReads,2,"a replacement owner reads its own provider catalog");
    await page.keyboard.press("Escape"); await page.locator(".sk-model-modal").waitFor({state:"hidden"});
    const current = fixture.readState().tasks.find(t => t.id === "t_delivery");
    const response = await page.request.post(fixture.url + "/super-kanban/api/command", {headers:{Origin:fixture.url},
      data:{op:"task.update",payload:{id:current.id,expectedUpdatedAt:current.updatedAt,patch:{title:"热重载后仍能同步"}}}});
    assert.ok(response.ok(), await response.text());
    await card.filter({hasText:"热重载后仍能同步"}).waitFor();
    // The old Cordis callbacks can run again, even after the next view's triggers exist.
    await page.evaluate(() => window.boardReloadFixture.old.stopHost());
    await card.click();
    await page.getByRole("dialog").getByRole("heading", {name:"热重载后仍能同步",exact:true}).waitFor();
    assert.ok(await page.locator('style[data-plugin-css="dsh-super-kanban/style.css"]').count());
    await page.evaluate(() => { const h=window.boardReloadFixture; h.current.unmount(); h.current.stopHost(); });
    assert.deepEqual(errors, []);
  } finally {pending.resolve();await page.unroute(catalogPath,catalogRoute);await page.unroute("**/host.js",route);page.off("pageerror",capture);}
}
