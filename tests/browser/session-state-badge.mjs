import assert from "node:assert/strict";

function liveShell() {
  const React = window.React, h = React.createElement;
  const statuses = new Map(["s-err", "s-int", "s-completed"].map((id) => [id, { running: false }]));
  const statusListeners = new Set();
  const archiveIds = new Set(["s-archived"]);
  const archiveListeners = new Set();
  let workspacesEpoch = 0;

  const emitStatus = () => { for (const fn of statusListeners) fn(); };
  const emitArchive = () => { for (const fn of archiveListeners) fn(); };

  window.__sessionProbe = {
    reads: 0,
    setStatus(id, value) {
      if (value) statuses.set(id, value);
      else statuses.delete(id);
      emitStatus();
    },
    setArchived(id, archived) {
      if (archived) archiveIds.add(id);
      else archiveIds.delete(id);
      emitArchive();
    },
    touchWorkspaceOnly() {
      workspacesEpoch += 1;
      emitArchive();
    },
  };

  window.__ModuleLoader__ = {
    load({ factory }) {
      const slots = new Map();
      const workspaces = {
        list: {
          getSnapshot: () => ({ phase: "ready", state: "idle", epoch: workspacesEpoch, archivedSessionIds: [...archiveIds] }),
          subscribe: (fn) => { archiveListeners.add(fn); return () => archiveListeners.delete(fn); },
        },
      };
      const services = {
        locale: { getSnapshot: () => ({ active: "zh" }) },
        workspaces,
        layout: { panelInfo: { getSnapshot: () => ({ activePanelId: "super-kanban" }) } },
        uiWorkspace: { openSession: () => true },
      };
      factory(() => React).apply({
        get: (name) => services[name],
        effect: (setup) => setup(),
        sidebarRightTabs: { register() {} },
        slots: {
          inject(_key, setup) { const it = setup(); if (it?.next) Array.from(it); },
          register({ name }, render) { slots.set(name, render); },
        },
      });
      const useSessionStatus = (select) => {
        const [, tick] = React.useState(0);
        React.useEffect(() => {
          const fn = () => tick((n) => n + 1);
          statusListeners.add(fn);
          return () => statusListeners.delete(fn);
        }, []);
        const snapshot = new Map(statuses);
        snapshot.get = key => {
          window.__sessionProbe.reads++;
          return Map.prototype.get.call(snapshot, key);
        };
        return select(snapshot);
      };
      function App() {
        return h("div", { style: { width: "100%", height: "100vh" } }, slots.get("main")({ useSessionStatus }));
      }
      window.ReactDOM.createRoot(document.getElementById("root")).render(h(App));
    },
  };
}

export async function verifySessionStateBadges(page, fixture) {
  const state = await (await page.request.get(fixture.url + "/super-kanban/api/state")).json();
  const now = Date.now();
  const base = {
    ...state.tasks[0],
    updatedAt: new Date(now).toISOString(),
    lastActivityAt: now,
    status: "in_progress",
    attention: null,
    archived: false,
    artifacts: [],
    subtasks: [],
    issues: [],
    relations: [],
    externalRefs: [],
  };
  const board = {
    ...state,
    writeOverlaps: [{ path: "src/shared.js", sessions: [{ id: "s-run-1", at: now, seq: 3 }, { id: "s-run-2", at: now, seq: 4 }] }],
    tasks: [
      { ...base, id: "t-overlap", title: "Parallel refactor card", primarySessionId: "s-run-1",
        sessions: [{ id: "s-run-1", title: "Worker A" }], sessionContext: { sessionId: "s-run-1", title: "Worker A", isLive: true, lastActivityAt: now } },
      { ...base, id: "t-multi-run", title: "Multi worker card", primarySessionId: "s-run-2",
        sessions: [{ id: "s-run-2", title: "Worker B" }, { id: "s-run-3", title: "Worker C" }, { id: "s-run-4", title: "Worker D" }],
        sessionContext: { sessionId: "s-run-2", title: "Worker B", isLive: true, lastActivityAt: now } },
      { ...base, id: "t-pending", title: "Needs approval card", primarySessionId: "s-pend",
        sessions: [{ id: "s-pend", title: "Deploy check" }], sessionContext: { sessionId: "s-pend", title: "Deploy check", isLive: false, lastActivityAt: now } },
      { ...base, id: "t-error", title: "Failed turn card", status: "blocked", primarySessionId: "s-err",
        sessions: [{ id: "s-err", title: "Broken test" }], sessionContext: { sessionId: "s-err", title: "Broken test", isLive: false, lastTurnEnd: "error", lastActivityAt: now } },
      { ...base, id: "t-int", title: "Interrupted turn card", primarySessionId: "s-int",
        sessions: [{ id: "s-int", title: "Stopped run" }], sessionContext: { sessionId: "s-int", title: "Stopped run", isLive: false, lastTurnEnd: "interrupted", lastActivityAt: now } },
      { ...base, id: "t-arch-mix", title: "Archived primary with live helper", primarySessionId: "s-archived",
        sessions: [{ id: "s-archived", title: "Archived primary" }, { id: "s-helper", title: "Live helper" }],
        sessionContext: { sessionId: "s-archived", title: "Archived primary", isLive: false, lastActivityAt: now } },
      { ...base, id: "t-completed", title: "Completed turn card", primarySessionId: "s-completed",
        sessions: [{ id: "s-completed", title: "Prior turn" }], sessionContext: { sessionId: "s-completed", title: "Prior turn", isLive: false, lastTurnEnd: "completed", lastActivityAt: now } },
      { ...base, id: "t-idle", title: "Idle session card", primarySessionId: "s-idle",
        sessions: [{ id: "s-idle", title: "Quiet chat" }], sessionContext: null },
      { ...base, id: "t-ext", title: "External tool only card", status: "backlog", primarySessionId: null,
        sessions: [], sessionContext: null,
        externalRefs: [{ tool: "codex", nativeId: "cx-1", directory: "/demo", title: "External", at: now }] },
    ],
  };

  await page.route("**/host.js", (route) => route.fulfill({ contentType: "application/javascript", body: "(" + liveShell.toString() + ")();" }));
  await page.route(/\/super-kanban\/api\/state(?:\?.*)?$/, (route) => route.fulfill({ json: board }));
  await page.goto(fixture.url);
  await page.waitForFunction(() => Boolean(window.__sessionProbe));

  // Push live statuses via host channel
  await page.evaluate(() => {
    window.__sessionProbe.setStatus("s-run-1", { running: true });
    window.__sessionProbe.setStatus("s-run-2", { running: true });
    window.__sessionProbe.setStatus("s-run-3", { running: true });
    window.__sessionProbe.setStatus("s-run-4", { running: true });
    window.__sessionProbe.setStatus("s-helper", { running: true });
    window.__sessionProbe.setStatus("s-pend", { running: true, pendingInteraction: { kind: "approval", toolName: "shell" } });
  });

  const card = (id) => page.locator(`.sk-card[data-task-id="${id}"]`);
  const badge = (id) => card(id).locator(".sk-card-v3-head .sk-session-badge");

  // 1. Running icon survives write-overlap urgent signal; no duplicate sk-run-label
  await card("t-overlap").locator(".sk-session-badge.is-running").waitFor();
  assert.equal(await badge("t-overlap").getAttribute("data-session-state"), "running");
  assert.match(await card("t-overlap").innerText(), /可能同时修改/);
  assert.equal(await card("t-overlap").locator(".sk-run-label").count(), 0);

  // 2. Multi-session count, pending, terminal turns, missing baseline and external-only cards
  assert.equal(await badge("t-multi-run").getAttribute("data-session-state"), "running");
  assert.equal(await badge("t-multi-run").locator(".sk-session-badge-count").innerText(), "3");
  assert.equal(await badge("t-pending").getAttribute("data-session-state"), "pending");
  assert.equal(await badge("t-error").getAttribute("data-session-state"), "error");
  assert.equal(await badge("t-int").getAttribute("data-session-state"), "interrupted");
  assert.equal(await badge("t-completed").getAttribute("data-session-state"), "completed");
  await badge("t-completed").hover();
  assert.ok(await badge("t-completed").evaluate(el => el.matches(":hover")), "the card's hit area leaves its session tooltip reachable");
  assert.match(await badge("t-completed").getAttribute("title"), /上一轮已完成 · Prior turn/);
  assert.equal(await badge("t-idle").getAttribute("data-session-state"), "unknown");
  assert.equal(await badge("t-ext").count(), 0);

  // Native events update the existing card without a scan or a column change.
  const transition = async (status, kind, label) => {
    await page.evaluate(value => window.__sessionProbe.setStatus("s-idle", value), status);
    await card("t-idle").locator(".sk-session-badge.is-" + kind).waitFor();
    assert.equal(await badge("t-idle").getAttribute("aria-label"), label);
    assert.ok((await card("t-idle").locator(".sk-card-open").getAttribute("aria-label")).includes(label));
    assert.equal(await card("t-idle").locator(".sk-card-v3-head .sk-dot.is-in_progress").count(), 1);
  };
  await transition({ running: false, completionUnread: true }, "idle", "会话空闲");
  await transition({ running: true }, "running", "会话运行中");
  await transition({ running: true, pendingInteraction: { kind: "question" } }, "pending", "待回答");
  await transition({ running: false, completionFailed: true }, "error", "上一轮出错");
  await transition(null, "unknown", "会话状态未知");
  await transition({ running: false }, "idle", "会话空闲");

  // The clock still refreshes relative times, but the native map is already
  // current until its subscription fires. Do not re-project it on every tick.
  const beforeTick = await page.evaluate(() => {
    const { reads } = window.__sessionProbe;
    window.__sessionProbe.reads = 0;
    const tick = document.querySelector(".sk-page").dataset.tick;
    requestAnimationFrame(() => window.dispatchEvent(new Event("focus")));
    return { reads, tick };
  });
  assert.ok(beforeTick.reads > 0);
  await page.waitForFunction(tick => document.querySelector(".sk-page").dataset.tick !== tick, beforeTick.tick);
  assert.equal(await page.evaluate(() => window.__sessionProbe.reads), 0);

  // 3. Geometry: header badge sits cleanly between title and quick-trigger with zero overlap
  const rects = await card("t-overlap").evaluate((el) => {
    const pick = (sel) => el.querySelector(sel)?.getBoundingClientRect().toJSON();
    return {
      dot: pick(".sk-card-v3-head .sk-dot"),
      title: pick(".sk-card-v3-head .sk-card-title-v3"),
      badge: pick(".sk-card-v3-head .sk-session-badge"),
      menu: pick(".sk-card-v3-head .sk-quick-trigger"),
    };
  });
  assert.ok(rects.badge.width >= 14 && rects.badge.height >= 14, "badge icon has visible 14px box");
  assert.ok(rects.dot.right <= rects.title.left + 1);
  assert.ok(rects.title.right <= rects.badge.left + 1, "title does not overlap session badge");
  assert.ok(rects.badge.right <= rects.menu.left + 1, "session badge does not overlap quick menu");

  // 4. Reduced-motion disables running pulse animation in real CSS
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const animOn = await badge("t-overlap").locator(".sk-session-badge-icon").evaluate((el) => getComputedStyle(el).animationName);
  assert.equal(animOn, "skPulse");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const animOff = await badge("t-overlap").locator(".sk-session-badge-icon").evaluate((el) => getComputedStyle(el).animationName);
  assert.equal(animOff, "none");
  await page.emulateMedia({ reducedMotion: "no-preference" });

  // 5. Live archive event updates idle card immediately without reloading /state; unrelated workspace touches stay quiet
  await page.evaluate(() => window.__sessionProbe.setArchived("s-idle", true));
  await card("t-idle").locator(".sk-session-badge.is-archived").waitFor();
  assert.equal(await badge("t-idle").getAttribute("data-session-state"), "archived");
  await page.evaluate(() => window.__sessionProbe.touchWorkspaceOnly());
  assert.equal(await badge("t-idle").getAttribute("data-session-state"), "archived");
  await page.evaluate(() => window.__sessionProbe.setArchived("s-idle", false));
  await card("t-idle").locator(".sk-session-badge.is-idle").waitFor();

  // 6. Drawer shows per-session state: primary session is archived while secondary helper is running
  await card("t-arch-mix").locator(".sk-card-open").click();
  const drawer = page.locator(".sk-drawer");
  await drawer.waitFor();
  assert.equal(await drawer.locator(".sk-session-line .sk-session-badge").getAttribute("data-session-state"), "archived");
  await drawer.locator(".sk-session-meta").getByText("DSH 会话已归档", { exact: true }).waitFor();
  await drawer.locator("summary", { hasText: "会话与任务关系" }).click();
  await drawer.locator(".sk-management-session .sk-session-badge").first().waitFor();
  const linkedStates = await drawer.locator(".sk-management-session .sk-session-badge").evaluateAll((els) =>
    els.map((el) => el.getAttribute("data-session-state")),
  );
  assert.deepEqual(linkedStates, ["archived", "running"]);
  await page.keyboard.press("Escape");

  // 7. List view renders labeled session badges cleanly
  await page.locator("[data-sk-board-views] select").selectOption("list");
  const listRunBadge = page.locator(".sk-task-row-meta .sk-session-badge.is-running").first();
  await listRunBadge.waitFor();
  assert.match(await listRunBadge.innerText(), /运行中/);

  // 8. Dark theme + narrow viewport keeps badge visible without overlapping controls
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 420, height: 820 });
  await page.getByRole("button", { name: "任务", exact: true }).click();
  await page.getByRole("tab", { name: /进行中/ }).click();
  await badge("t-overlap").waitFor();
  const narrowRects = await card("t-overlap").evaluate((el) => ({
    title: el.querySelector(".sk-card-v3-head .sk-card-title-v3").getBoundingClientRect().toJSON(),
    badge: el.querySelector(".sk-card-v3-head .sk-session-badge").getBoundingClientRect().toJSON(),
    menu: el.querySelector(".sk-card-v3-head .sk-quick-trigger").getBoundingClientRect().toJSON(),
  }));
  assert.ok(narrowRects.badge.width >= 14 && narrowRects.title.right <= narrowRects.badge.left + 1 && narrowRects.badge.right <= narrowRects.menu.left + 1);
}
