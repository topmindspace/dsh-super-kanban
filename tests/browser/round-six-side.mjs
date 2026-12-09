import assert from "node:assert/strict";

// Emulate DSH's actual slot contract: collapsing hides the same mounted side
// body; the main slot is independent. The bundle, React, HTTP and SSE are real.
function sideHost() {
  const React = window.React, h = React.createElement;
  window.__ModuleLoader__ = { load({ factory }) {
    const slots = new Map();
    factory(() => React).apply({
      get: (name) => name === "locale" ? { getSnapshot: () => ({ active: "zh" }) } : undefined,
      effect: (setup) => setup(), sidebarRightTabs: { register() {} },
      slots: { inject(_name, register) { const entries = register(); if (entries?.next) Array.from(entries); },
        register({ name }, component) { slots.set(name, component); } },
    });
    const snapshot = new Map(), useSessionStatus = (select) => select(snapshot);
    function Shell() {
      const [surfaces, set] = React.useState({ side: false, main: false });
      window.fixtureSurfaces = (side, main) => window.ReactDOM.flushSync(() => set({ side, main }));
      return h(React.Fragment, null,
        h("div", { id: "kept-side", hidden: !surfaces.side, style: { width: "1080px", height: "760px" } },
          slots.get("sidebar.right.pane.tab")({ useSessionStatus, useTabInfo: () => ({ tab: { visible: surfaces.side } }) })),
        surfaces.main ? h("div", { id: "visible-main", style: { width: "1080px", height: "760px" } },
          slots.get("main")({ useSessionStatus })) : null);
    }
    window.ReactDOM.createRoot(document.getElementById("root")).render(h(Shell));
  } };
}

export async function verifyHiddenSideSync(page, url) {
  let reads = 0;
  const isState = (value) => new URL(value).pathname === "/super-kanban/api/state";
  page.on("request", (request) => { if (isState(request.url())) reads++; });
  await page.route("**/host.js", (route) => route.fulfill({
    contentType: "application/javascript", body: "(" + sideHost.toString() + ")()",
  }));
  await page.clock.install();
  await page.goto(url);
  await page.waitForFunction(() => typeof window.fixtureSurfaces === "function");
  await page.clock.runFor(20_000);
  assert.equal(reads, 0, "initially collapsed side must not fetch");
  const show = (side, main = false) => page.evaluate(([s, m]) => window.fixtureSurfaces(s, m), [side, main]);
  const nextRead = () => page.waitForResponse((r) => isState(r.url()));
  await Promise.all([nextRead(), show(true)]);
  const side = page.locator("#kept-side");
  await side.getByRole("button", { name: "新建任务", exact: true }).click();
  const draft = side.getByRole("dialog", { name: "新建任务" }).getByLabel("标题", { exact: true });
  await draft.fill("收起前未提交的草稿");
  await show(false);
  const beforeIdle = reads;
  const saved = await page.evaluate(async () => {
    const response = await fetch("/super-kanban/api/command", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op: "task.create", payload: { title: "收起期间新增的卡" } }) });
    return response.ok;
  });
  assert.ok(saved);
  await page.clock.runFor(32_000);
  assert.equal(reads, beforeIdle, "a visible DSH window with only a collapsed side must be quiet");
  await Promise.all([nextRead(), show(true)]);
  assert.equal(reads, beforeIdle + 1);
  assert.equal(await draft.inputValue(), "收起前未提交的草稿");
  await side.getByRole("dialog", { name: "新建任务" }).getByRole("button", { name: "取消" }).click();
  await side.locator(".sk-card").getByText("收起期间新增的卡", { exact: true }).waitFor();

  await show(false);
  const prior = reads;
  await Promise.all([nextRead(), show(true, true)]);
  await page.locator("#visible-main .sk-card").first().waitFor();
  assert.equal(reads, prior + 1, "two simultaneous visible boards share a catch-up");
  await show(false, true);
  const mainOnly = reads;
  await Promise.all([nextRead(), page.clock.runFor(4_050)]);
  assert.equal(reads, mainOnly + 1, "collapsing side must not stop or duplicate the visible main poll");
}
