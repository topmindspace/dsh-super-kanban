import assert from "node:assert/strict";
import { buttonTab } from "./fixture.mjs";
import { overlayHost } from "./r42-side-overlays.mjs";

const btn = (root, name) => root.getByRole("button", { name, exact: true });
const texts = {
  zh: { settings:"设置", model:"选择模型", more:"更多看板操作" },
  en: { settings:"Settings", model:"Select model", more:"More board actions" },
};

// Resize the DSH slot independently of the browser. A button can fit within
// the toolbar while its label wraps vertically or its icon shrinks to zero.
export async function verifyToolbarSizing(page, url, lang) {
  await page.route("**/host.js", route => route.fulfill({
    contentType: "text/javascript", body: "(" + overlayHost.toString() + ")()",
  }));
  const state = await (await page.request.get(url + "/super-kanban/api/state")).json();
  let scan = state.scan;
  await page.route("**/super-kanban/api/state*", route => route.fulfill({ json: { ...state, scan } }));
  await page.setViewportSize({ width: 1700, height: 900 });
  const resize = async width => {
    await page.locator("#pane").evaluate((pane, w) => { pane.style.width = w + "px"; }, width);
    await page.locator('.sk-page[data-root-width="' + width + '"]').waitFor();
  };
  for (const surface of ["side", "page"]) {
    for (const variant of ["idle", "partial", "error"]) {
      scan = variant === "partial" ? { ...state.scan, state: "done", resultKind: "partial" }
        : { ...state.scan, state: variant };
      await page.goto(url + "/?lang=" + lang + "&surface=" + surface);
      const scanButton = page.locator(".sk-scan-button");
      await scanButton.waitFor();
      await page.locator('[data-sk-view="board"]').click();
      for (const width of [320, 620, 700, 1040, 1179, 1180, 1540, 405]) {
        await resize(width);
        const context = [lang, surface, variant, width].join(" ");
        assert.equal(Boolean(await scanButton.textContent()), variant !== "idle" || width >= 1180, context);
        const errors = await page.locator(".sk-page").evaluate(root => {
          const failures = [];
          for (const node of root.querySelectorAll(".sk-header-v3, .sk-header-actions button, .sk-col-head, .sk-title-v3")) {
            if (node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1)
              failures.push(node.className);
          }
          for (const btn of root.querySelectorAll(".sk-scan-button, .sk-capture")) {
            const icon = btn.querySelector("svg");
            const box = btn.getBoundingClientRect();
            const glyph = icon.getBoundingClientRect();
            if (glyph.width < Number(icon.getAttribute("width")) - 1) failures.push(btn.className + " icon");
            const label = btn.querySelector("span:not(.sk-idea-dot)");
            if (!label) continue;
            const range = document.createRange();
            range.selectNodeContents(label);
            const lines = range.getClientRects();
            if (lines.length !== 1 || lines[0].left < glyph.right - 1 || lines[0].right > box.right + 1 ||
                lines[0].top < box.top - 1 || lines[0].bottom > box.bottom + 1) failures.push(btn.className + " label");
          }
          return failures;
        });
        assert.deepEqual(errors, [], context);
      }
      await page.locator('[data-sk-view="projects"]').click();
      await resize(320);
      const stats = page.locator(".sk-stats-v3");
      await stats.getByText(lang === "en" ? /Workspaces/ : /工作区/).waitFor();
      assert.ok(await stats.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1),
        "project totals must stay readable in narrow panes");
    }
  }
}

export async function verifyToolbarReach(page, fixture, lang = "zh") {
  const n = texts[lang], header = page.locator(".sk-header-actions"), tip = page.getByRole("tooltip");
  // Reproduce closing while the host pane is already narrow but the toolbar's
  // ResizeObserver delivery is still queued; no arbitrary sleeps or timing races.
  await page.addInitScript(() => {
    const Native = window.ResizeObserver;
    const gate = window.__toolbarResizeGate = { hold: false, pending: null };
    window.ResizeObserver = class extends Native {
      constructor(callback) { super((entries, observer) => {
        if (gate.hold && entries.some(({target}) => target.matches('[data-super-kanban="page"]'))) {
          gate.pending = () => callback(entries, observer); return;
        }
        callback(entries, observer);
      }); }
    };
  });
  await page.setViewportSize({width:1320,height:820});
  await page.goto(fixture.url + "/?lang=" + lang);
  const more = btn(header,n.more), settings = btn(header,n.settings), model = btn(header,n.model);
  await more.waitFor();
  await settings.waitFor();
  const nav=page.locator("[data-sk-board-views]");
  const setw=w=>page.locator("#root").evaluate((el,w)=>{el.style.width=w+"px";},w);
  const moreViews=nav.getByRole("combobox");
  await setw(320);
  await page.locator(".sk-narrow-views").waitFor();
  const title=page.locator(".sk-header-v3 h1");
  assert.ok(await title.evaluate(el=>el.scrollWidth<=el.clientWidth+1),"even the English default title is readable");
  await moreViews.selectOption("timeline"); await moreViews.focus();
  for (const [w, selector] of [[780,".sk-view-switch"],[405,".sk-narrow-views"]]) {
    await setw(w); await page.locator(selector).waitFor();
    assert.deepEqual(await nav.locator("button").evaluateAll(els=>els.map(el=>el.dataset.skView).slice(0,3)),["today","board","projects"]);
    assert.ok(await moreViews.evaluate(el=>document.activeElement===el));
    assert.equal(await moreViews.inputValue(),"timeline","a resize must not change the active layout");
    assert.equal(await nav.locator('[data-sk-view="board"]').getAttribute("aria-pressed"),"true");
  }
  await nav.locator('[data-sk-view="board"]').click(); await page.locator("#root").evaluate(el=>el.style.removeProperty("width"));
  await settings.waitFor();
  assert.equal(await header.locator("[data-sk-header-tool]").count(),4);
  const captures = header.locator(".sk-capture");
  assert.equal(await captures.count(),2);
  assert.ok((await captures.allTextContents()).every(v => v.trim()), "roomy capture controls have words, not just symbols");
  await settings.hover(); await tip.filter({hasText:n.settings}).waitFor();
  assert.equal(await settings.getAttribute("title"),null,"one visual hint, not a native/custom pair");
  const rect = await tip.boundingBox(); assert.ok(rect.x>=0 && rect.x+rect.width<=1320 && rect.y>=0);
  await more.click();
  const menu = page.getByRole("menu",{name:n.more,exact:true});
  assert.equal(await menu.getByRole("menuitem",{name:n.model,exact:true}).count(),0);
  await page.keyboard.press("Escape");
  await more.press(buttonTab(page, true));
  await tip.waitFor();
  assert.equal(await tip.textContent(),await page.evaluate(()=>document.activeElement.getAttribute("aria-label")));
  await page.keyboard.press("Escape"); await tip.waitFor({state:"hidden"});
  await model.focus(); await page.setViewportSize({width:320,height:660});
  await page.waitForFunction(() => document.activeElement?.matches(".sk-header-actions .sk-quick-trigger"));
  assert.equal(await header.locator("[data-sk-header-tool]").count(),0);
  await more.click();
  const settingsItem = menu.getByRole("menuitem",{name:n.settings,exact:true});
  await settingsItem.waitFor(); await settingsItem.click();
  const dialog = page.getByRole("dialog").last(); await dialog.waitFor();
  await page.keyboard.press("Escape"); await dialog.waitFor({state:"hidden"});
  assert.ok(await more.evaluate(el=>el === document.activeElement));
  await page.setViewportSize({width:780,height:760});
  await settings.waitFor(); await model.waitFor(); assert.equal(await header.locator("[data-sk-header-tool]").count(),2);
  assert.ok(await header.evaluate(el=>el.getBoundingClientRect().right <= innerWidth));
  // A focused button's dialog remains usable if its original shortcut folds away.
  await settings.click(); await dialog.waitFor();
  await page.evaluate(() => { window.__toolbarResizeGate.hold = true; });
  await page.setViewportSize({width:320,height:660});
  await page.waitForFunction(() => Boolean(window.__toolbarResizeGate.pending));
  assert.equal(await settings.count(), 1, "old inline launcher still exists while host layout is narrow");
  await page.keyboard.press("Escape"); await dialog.waitFor({state:"hidden"});
  await page.waitForFunction(() => document.activeElement?.matches(".sk-header-actions .sk-quick-trigger"));
  await page.evaluate(() => { const gate = window.__toolbarResizeGate; gate.hold = false; gate.pending(); gate.pending = null; });
  await settings.waitFor({state:"detached"});
  assert.ok(await more.evaluate(el => el === document.activeElement), "focus stays on the live action after resize commits");
}

// Real conversation header utility slot, inside a clipped simulated shell.
export async function verifySessionHeaderHint(page, fixture) {
  await page.route("**/host.js", route => route.fulfill({contentType:"application/javascript",body:"("+function(){
    window.__ModuleLoader__={load({factory}){
      let header;const cleanups=[];
      factory(()=>window.React).apply({
        get:name=>name==="locale"?{getSnapshot:()=>({active:"zh"})}:undefined,
        slots:{ inject(_name,run){const n=run();if(n?.next)Array.from(n);},register({name},r){if(name==="conversation.session.header.utilities")header=r;} },
        effect(setup){const cleanup=setup();if(typeof cleanup==="function")cleanups.push(cleanup);},
      });
      window.__disposeHeader=()=>cleanups.reverse().forEach(f=>f());
      const root=document.getElementById("root");root.style.cssText="position:fixed;right:2px;top:2px;overflow:hidden;width:60px;height:30px";
      window.ReactDOM.createRoot(root).render(header({sessionId:"test-session"}));
    }};
  }.toString()+")()"}));
  await page.setViewportSize({width:320,height:560});await page.goto(fixture.url);
  const target=btn(page,"切换看板形态"),tip=page.getByRole("tooltip");
  await target.hover();await tip.waitFor();assert.equal(await tip.innerText(),"切换看板形态");
  assert.equal(await target.getAttribute("title"),null);
  const rect=await tip.boundingBox();assert.ok(rect.y>=30 && rect.x>=0 && rect.x+rect.width<=320);
  assert.ok(await target.evaluate(el=>el.closest("[data-window-drag-exclude]")));
  await page.evaluate(()=>window.__disposeHeader());await tip.waitFor({state:"detached"});
  await page.mouse.move(0,80);await target.hover();
  assert.equal(await tip.count(),0,"disposal owns and removes the shared hint");
}
