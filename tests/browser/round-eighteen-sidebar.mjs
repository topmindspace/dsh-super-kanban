import assert from "node:assert/strict";

// Offline DSH shell: global panels and conversations mount different trees, as in the desktop.
// Retaining the selected conversation and mounting its sidebar are independently controlled.
function sidebarShell() {
  const React = window.React, h = React.createElement;
  window.__ModuleLoader__ = { load({ factory }) {
    let panel = "super-kanban", retained, mounted, activeTab, navigation, deny = false;
    const tabs = [], switched = [], panelListeners = new Set(), mountListeners = new Set(), changed = new Set();
    const sub = set => cb => { set.add(cb); return () => set.delete(cb); };
    const notify = set => { for (const cb of set) cb(); };
    const layout = {
      panelInfo: { getSnapshot: () => ({ activePanelId: panel }), subscribe: sub(panelListeners) },
      selectPanel(id) {
        navigation?.abort(); panel = id; switched.push(id);
        if (id) { mounted = undefined; activeTab = undefined; notify(mountListeners); }
        notify(panelListeners); notify(changed);
      },
      beginNavigation() { navigation?.abort(); navigation = new AbortController(); return navigation.signal; },
    };
    const services = { layout, locale: { getSnapshot: () => ({ active: "zh" }) }, sessions: { list: {
      getSnapshot: () => ({ phase: "ready", byId: retained ? { [retained]: { id: retained, retainedBy: { mainView: 1 } } } : {} }),
    } }, sidebarRight: {
      mounted: { getSnapshot: () => mounted, subscribe: sub(mountListeners) },
      openTab(kind, options) {
        if (!mounted) throw new Error("sidebarRight: no session surface is mounted");
        if (deny) throw new Error("tab unavailable");
        if (options?.params?.sessionId !== mounted || kind !== "super-kanban") throw new Error("wrong conversation");
        tabs.push(mounted); activeTab = mounted; notify(changed);
      },
    } };
    const slots = new Map();
    factory(() => React).apply({ get: name => services[name], effect: setup => setup(), sidebarRightTabs: { register() {} },
      slots: { inject(_name, register) { const entries = register(); if (entries?.next) Array.from(entries); },
        register({ name }, render) { slots.set(name, render); } },
    });
    window.sidebarFixture = {
      retain(id) { retained = id; }, mount(id) { mounted = id; notify(mountListeners); notify(changed); },
      select: id => layout.selectPanel(id), deny: value => { deny = value; }, log: () => ({ panel, tabs, switched }),
    };
    function Shell() {
      const [, rerender] = React.useReducer(n => n + 1, 0);
      React.useEffect(() => sub(changed)(rerender), []);
      return h(React.Fragment, null, panel === "super-kanban"
        ? h("div", { id: "global-board", style: { height: "100vh" } }, slots.get("main")({}))
        : h("div", { id: "host-conversation" }, panel || "conversation", activeTab
          ? h("div", { id: "side-board", style: { height: "80vh" } }, slots.get("sidebar.right.pane.tab")({ sessionId: activeTab })) : null),
        h("div", { id: "fixture-overlay" }, slots.get("shell.overlay")({})));
    }
    window.ReactDOM.createRoot(document.getElementById("root")).render(h(Shell));
  } };
}

export async function verifySidebarHandoff(page, fixture) {
  await page.route("**/host.js", route => route.fulfill({
    contentType: "application/javascript", body: "(" + sidebarShell.toString() + ")()",
  }));
  await page.clock.install();
  await page.goto(fixture.url);
  const global = page.locator("#global-board");
  // This fixture runs at desktop width and remounts the board between handoffs.
  const chooseSide = () => global.getByRole("button", { name: "打开右侧看板", exact: true }).click();
  const message = page.getByText("无法打开右侧看板。请先打开一个会话，再重试。", { exact: true });
  await chooseSide();
  await message.waitFor();
  assert.equal(await global.isVisible(), true);
  assert.deepEqual(await page.evaluate(() => window.sidebarFixture.log().switched), []);

  await page.evaluate(() => window.sidebarFixture.retain("kept"));
  await chooseSide();
  await page.locator("#host-conversation").waitFor();
  await page.clock.runFor(500); // beyond the old single 280ms blind retry
  assert.deepEqual(await page.evaluate(() => window.sidebarFixture.log().tabs), []);
  await page.evaluate(() => window.sidebarFixture.mount("kept"));
  await page.locator("#side-board .sk-page").waitFor();
  assert.deepEqual(await page.evaluate(() => window.sidebarFixture.log().tabs), ["kept"]);

  await page.evaluate(() => window.sidebarFixture.select("super-kanban"));
  await chooseSide();
  await page.locator("#host-conversation").waitFor();
  await page.evaluate(() => { window.sidebarFixture.select("other-panel"); window.sidebarFixture.mount("kept"); });
  await page.clock.runFor(2300);
  const latest = await page.evaluate(() => window.sidebarFixture.log());
  assert.equal(latest.panel, "other-panel"); assert.deepEqual(latest.tabs, ["kept"]);

  await page.evaluate(() => window.sidebarFixture.select("super-kanban"));
  await chooseSide();
  await page.locator("#host-conversation").waitFor();
  await page.clock.runFor(2200); // valid selection, but its sidebar never mounts
  await global.waitFor();
  await message.waitFor();
  assert.deepEqual(await page.evaluate(() => window.sidebarFixture.log().tabs), ["kept"]);
  await message.locator("..").getByRole("button", { name: "关闭提示" }).click();
  await page.evaluate(() => window.sidebarFixture.deny(true));
  await chooseSide();
  await page.locator("#host-conversation").waitFor();
  await page.evaluate(() => window.sidebarFixture.mount("kept"));
  await global.waitFor();
  await message.waitFor();
  assert.deepEqual(await page.evaluate(() => window.sidebarFixture.log().tabs), ["kept"]);
}
