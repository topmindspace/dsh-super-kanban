import assert from "node:assert/strict";
import { seedSessions } from "./session-inbox.mjs";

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

// A protocol response can say 200 while fetch sees 304. Observe the page's
// own result, including completion of the body on 200. Keep each receipt by
// request number so a later fetch cannot overwrite or satisfy an earlier one.
function observeStateReads() {
  const fetch = window.fetch.bind(window);
  let reads = 0;
  window.fetch = async (input, init) => {
    if (new URL(input?.url ?? input, location.href).pathname !== "/super-kanban/api/state") return fetch(input, init);
    const key = "data-state-read-" + ++reads;
    const record = result => document.documentElement.setAttribute(key, result);
    try {
      const response = await fetch(input, init);
      if (response.status === 200) {
        // Do not consume the application's stream or delay its delivery.
        response.clone().json().then(
          body => record(body?.ok !== true ? "200 with unsuccessful state" :
            Array.isArray(body.tasks) ? "200" : "200 without a task list"),
          () => record("200 with unreadable JSON"),
        );
      } else if (response.status === 304) {
        const conditional = new Headers(init?.headers ?? input?.headers).has("if-none-match");
        record(conditional ? "304" : "304 without a validator");
      } else record("HTTP " + response.status);
      return response;
    } catch (error) {
      record("fetch failed: " + error.name);
      throw error;
    }
  };
}

async function delivered(page, count) {
  const key = "data-state-read-" + count;
  const result = await page.locator(`html[${key}]`).getAttribute(key);
  assert.ok(result === "200" || result === "304", `/state read ${count}: ${result}`);
}

// Exercise the whole sidebar with the protocol reporting 200 while the
// page receives a bodyless 304 on the first conditional reconciliation.
export async function verifyHiddenSideSyncCache(page, url) {
  const statuses = [];
  page.on("response", response => {
    if (new URL(response.url()).pathname === "/super-kanban/api/state") statuses.push(response.status());
  });
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    let reads = 0;
    window.fetch = async (input, init) => {
      if (new URL(input?.url ?? input, location.href).pathname !== "/super-kanban/api/state" ||
          ++reads !== 2) return fetch(input, init);
      const headers = new Headers(init?.headers);
      if (!headers.has("if-none-match")) return fetch(input, init);
      headers.delete("if-none-match");
      const response = await fetch(input, { ...init, headers });
      if (response.status !== 200) return response;
      const body = await response.json();
      if (!body?.ok || !Array.isArray(body.tasks)) throw new Error("Invalid cache fixture response");
      const cached = new Response(null, { status: 304 });
      Object.defineProperty(cached, "url", { value: response.url });
      return cached;
    };
  });
  await verifyHiddenSideSync(page, url);
  assert.equal(statuses[1], 200);
  assert.equal(await page.locator("html").getAttribute("data-state-read-2"), "304");
}

export async function verifyHiddenSideSyncFailures(page, url) {
  await page.evaluate(() => {
    const replies = [
      () => new Response(null, { status: 503 }),
      () => new Response("{"),
      () => Response.json({ ok: false, tasks: [] }),
      () => Response.json({ ok: true }),
      () => new Response(null, { status: 304 }),
      () => { throw new TypeError("offline"); },
    ];
    window.fetch = async () => replies.shift()();
  });
  await page.evaluate(observeStateReads);
  const endpoint = url + "/super-kanban/api/state";
  const failures = ["HTTP 503", "unreadable JSON", "unsuccessful state", "without a task list", "without a validator"];
  await page.evaluate(async ([endpoint, count]) => {
    for (let i = 0; i < count; i++) await fetch(endpoint);
  }, [endpoint, failures.length]);
  await assert.rejects(page.evaluate(endpoint => fetch(endpoint), endpoint), /offline/);
  for (const [index, reason] of [...failures, "fetch failed"].entries()) {
    await assert.rejects(delivered(page, index + 1), error => error.code === "ERR_ASSERTION" && error.message.includes(reason));
  }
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
  const side = page.locator("#kept-side");
  // Every real SSE connection sends scan + changed(init). When this notification
  // races ahead of /state, it invalidates the first read. Hold the handshake so
  // the opening fetch and the follow-up reconciliation can be counted separately.
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 60_000)));
  await page.evaluate(observeStateReads);
  await page.evaluate(() => {
    window.EventSource = class extends EventSource {
      constructor(...args) {
        super(...args);
        this.addEventListener("changed", event => {
          if (JSON.parse(event.data).reason === "init") document.documentElement.dataset.streamReady = "true";
        }, { once: true });
      }
    };
  });
  const openAndSync = async (main, expected) => {
    const prior = reads, connect = Promise.withResolvers();
    await page.evaluate(() => { delete document.documentElement.dataset.streamReady; });
    await page.route("**/super-kanban/api/events", async route => {
      await connect.promise;
      await route.continue();
    }, { times: 1 });
    try {
      await show(true, main);
      await delivered(page, prior + 1);
      await expected.waitFor();
      assert.equal(reads, prior + 1, main ? "two simultaneous visible boards share a catch-up" : "one side catch-up");
    } finally { connect.resolve(); }
    await page.locator("html[data-stream-ready=true]").waitFor();
    await page.clock.runFor(200);
    await delivered(page, prior + 2);
    assert.equal(reads, prior + 2, "one shared reconciliation after the initial event pair");
  };
  await openAndSync(false, side.locator(".sk-card").first());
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
  await openAndSync(false, side.locator(".sk-card").getByText("收起期间新增的卡", { exact: true }));
  assert.equal(await draft.inputValue(), "收起前未提交的草稿");
  await side.getByRole("dialog", { name: "新建任务" }).getByRole("button", { name: "取消" }).click();
  await side.locator(".sk-card").getByText("收起期间新增的卡", { exact: true }).waitFor();

  await show(false);
  await openAndSync(true, page.locator("#visible-main .sk-card").first());
  await show(false, true);
  const mainOnly = reads;
  await page.clock.runFor(4_050);
  await delivered(page, mainOnly + 1);
  assert.equal(reads, mainOnly + 1, "collapsing side must not stop or duplicate the visible main poll");
}

export async function verifyHiddenMaintenance(page, url) {
  await page.route("**/host.js", route => route.fulfill({
    contentType: "application/javascript", body: "(" + sideHost.toString() + ")()",
  }));
  const pair = "/paired-sync", summary = "/brief-schedule?summary=1";
  const reads = { [pair]: 0, [summary]: 0 };
  page.on("request", request => {
    for (const path of Object.keys(reads)) if (request.url().endsWith(path)) reads[path]++;
  });
  const next = path => page.waitForResponse(response => response.url().endsWith(path) && response.ok());
  await page.clock.install({ time: new Date("2026-02-01T00:00:01Z") });
  await page.goto(url);
  await page.waitForFunction(() => typeof window.fixtureSurfaces === "function");
  const show = flag => page.evaluate(value => window.fixtureSurfaces(value, false), flag);
  await show(true);
  const side = page.locator("#kept-side");
  await side.getByRole("button", { name: "更多看板操作" }).click();
  await page.getByRole("menuitem", { name: "维护与备份" }).click();
  await Promise.all([next(pair), side.getByRole("button", { name: "保持两边更新" }).click()]);
  assert.ok(await side.locator("details.sk-pair").evaluate(el => el.open));
  await side.getByRole("button", { name: "生成配对码" }).waitFor();
  assert.equal(reads[pair], 1);
  await show(false);
  await page.clock.fastForward(31_000);
  assert.equal(reads[pair], 1, "a collapsed pane stops paired sync UI polls");
  await Promise.all([next(pair), show(true)]);
  assert.equal(reads[pair], 2, "one paired sync catch-up");
  await side.locator(".sk-maint-bar button").click();
  const today = side.locator('[data-sk-view="today"]');
  const [initial] = await Promise.all([next(summary), today.click()]);
  const settings = (await initial.json()).data;
  const change = async data => {
    const response = await page.request.post(url + "/super-kanban/api/brief-schedule", { headers: { Origin: url }, data });
    const result = await response.json();
    assert.equal(response.status(), 200, result.message);
    return result.data;
  };
  const search = side.getByLabel("搜索任务、会话或标签", { exact: true });
  await search.fill("示例");
  await search.fill("");
  await side.locator('[data-sk-view="board"]').click();
  await today.click();
  await page.clock.runFor(1_000);
  assert.equal(reads[summary], 1, "typing and same-minute view switches reuse the summary");
  await show(false);
  const updated = await change({ op: "set", expectedRevision: settings.revision, time: "00:00", enabled: true, includeTitles: false });
  await page.clock.fastForward(61_000);
  assert.equal(reads[summary], 1, "a hidden Today view does not refresh the summary");
  await Promise.all([next(summary), show(true)]);
  await side.locator(".sk-brief-unread").waitFor();
  assert.equal(reads[summary], 2, "one summary catch-up");
  await change({ op: "seen", expectedRevision: updated.revision });
  await Promise.all([next(summary), page.clock.fastForward(61_000)]);
  await side.locator(".sk-brief-unread").waitFor({ state: "hidden" });
  assert.equal(reads[summary], 3, "a visible new minute picks up another window's changes");
  assert.equal(reads[pair], 2, "leaving maintenance disposes its timer");
  const history = "/brief-schedule";
  let histories = 0;
  page.on("request", req => { if (req.url().endsWith(history) && req.method() === "GET") histories++; });
  const brief = side.locator(".sk-brief>summary");
  await brief.click();
  await Promise.all([next(history), side.locator(".sk-brief-schedule>summary").click()]);
  const clear = side.getByRole("button", { name: "清除简报历史", exact: true });
  await clear.click();
  const confirm = side.getByRole("button", { name: "确认清除历史", exact: true });
  await confirm.waitFor();
  await brief.click();
  await confirm.waitFor({ state: "detached" });
  await Promise.all([next(summary), page.clock.fastForward(61_000)]);
  assert.equal(histories, 1, "folding the outer brief stops reading full history");
  await Promise.all([next(history), brief.click()]);
  await clear.waitFor();
  assert.equal(await confirm.count(), 0, "a folded destructive confirmation must be re-armed");
}

export async function verifySideInboxDraft(page, url, fixture) {
  seedSessions(fixture, true);
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async value => { window.testDraftCopy = value; } },
  }));
  await page.route("**/host.js", route => route.fulfill({
    contentType: "application/javascript", body: "(" + sideHost.toString() + ")()",
  }));
  const writes = [];
  page.on("request", r => { if (r.method() === "POST") writes.push(r.url()); });
  await page.goto(url);
  await page.waitForFunction(() => typeof window.fixtureSurfaces === "function");
  const show = flag => page.evaluate(value => window.fixtureSurfaces(value, false), flag);
  await show(true);
  await page.getByRole("button", { name: "更多看板操作" }).click();
  await page.getByRole("menuitem", { name: "会话收件箱" }).click();
  const dialog = page.getByRole("dialog", { name: "会话收件箱" });
  const button = name => dialog.getByRole("button", { name });
  await button("发现最近会话").click();
  const source = button(/Review desktop toolbar/);
  await source.press("Enter");
  await dialog.locator(".sk-inbox-summary strong:focus").waitFor();
  await page.keyboard.press("Tab");
  assert.ok(await dialog.evaluate(node => node.contains(document.activeElement)));
  await page.keyboard.press("Escape");
  await source.waitFor();
  assert.ok(await source.evaluate(node => node === document.activeElement));
  await source.press("Enter");
  const title = dialog.getByRole("textbox", { name: "标题", exact: true });
  const note = dialog.getByRole("textbox", { name: "进展", exact: true });
  const step = dialog.getByRole("checkbox", { name: "Verify keyboard access" });
  await title.fill("手写标题");
  await note.fill("请保留备注");
  await step.check();
  await show(false);
  await show(true);
  const kept = async () => {
    assert.equal(await title.inputValue(), "手写标题");
    assert.equal(await note.inputValue(), "请保留备注");
    assert.ok(await step.isChecked());
  };
  await kept();
  assert.equal(await button("创建任务").count(), 0);
  await button("复制草稿").click();
  const copied = await page.evaluate(() => window.testDraftCopy);
  assert.match(copied, /手写标题/);
  assert.match(copied, /请保留备注/);
  await button("查看新进展").click();
  await button("创建任务").waitFor();
  await kept();
  await page.keyboard.press("Escape");
  await button("继续编辑").click();
  await kept();
  assert.deepEqual(writes, []);
  // A rejected write allows a manual recheck. A revoked permission clears the source immediately.
  let attempts = 0;
  await page.route("**/api/command", route => route.fulfill(++attempts === 1
    ? { status: 503, json: { error: "storage-unavailable" } }
    : { status: 403, json: { error: "forbidden" } }));
  await button("创建任务").click();
  await button("查看新进展").click();
  await button("创建任务").waitFor();
  await kept();
  assert.equal(writes.length, 1);
  await button("创建任务").click();
  await title.waitFor({ state: "hidden" });
  assert.equal(await source.count(), 0);
  assert.equal(writes.length, 2);
  const recovery = dialog.getByRole("textbox", { name: "未保存的任务草稿", exact: true });
  assert.equal(await recovery.inputValue(), "手写标题\n\n请保留备注",
    "revoked access preserves only manually edited fields, never the original reply or selected steps");
  assert.ok(await recovery.evaluate(node => node.readOnly));
  await button("复制草稿").click();
  assert.equal(await page.evaluate(() => window.testDraftCopy), "手写标题\n\n请保留备注");
  await button("关闭").click();
  await button("放弃编辑").click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "更多看板操作" }).click();
  await page.getByRole("menuitem", { name: "会话收件箱" }).click();
  await button("发现最近会话").click();
  await source.press("Enter");
  await title.waitFor();
  assert.notEqual(await title.inputValue(), "手写标题");
  await show(false);
  await page.route("**/api/session/inbox-example?*", route => route.fulfill({ status: 403, json: { error: "forbidden" } }));
  await show(true);
  await button("查看新进展").click();
  await title.waitFor({ state: "hidden" });
  assert.equal(await source.count(), 0);
  assert.equal(writes.length, 2);
}
