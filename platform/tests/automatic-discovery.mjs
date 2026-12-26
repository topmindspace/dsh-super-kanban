import assert from "node:assert/strict";

// No explicit conversation has been linked on this page. Even touching the
// text getter is a disclosure, whether or not the text ends up on screen.
function installDiscoveryBridge(language) {
  const requests = window.requests = { lists: 0, reads: [], watches: [], cancelled: [], textAccesses: 0 };
  const listeners = [];
  const id = "unlinked-synthetic-chat";
  let current;
  window.turn = (index, revision, other = false) => {
    const sessionId = other ? "separate-synthetic-chat" : id;
    const title = "Exhibition logistics and venue accessibility " + revision;
    if (!other) current = { sessionId, title, status: "idle", updatedAtMs: Date.now(),
      lastAssistantText: "进展：Read explicitly " + revision };
    const emit = type => listeners[index].onEvent({
      type, sessionId, title: type === "turn.finished" ? title : "Working",
      status: type === "turn.finished" ? "finished" : undefined,
      get text() { requests.textAccesses++; return "Not for discovery"; },
    });
    emit("turn.started");
    emit("message.committed");
    emit("message.committed");
    emit("turn.finished");
  };
  window.miniapp = {
    session: {
      async list() { requests.lists++; return { sessions: [] }; },
      async get(sessionId) {
        requests.reads.push(sessionId);
        if (sessionId !== id) throw { code: "SESSION_NOT_FOUND" };
        return { ...current };
      },
      observe(options, { onEvent }) {
        requests.watches.push(options);
        // Keep the callback to simulate a late transport event after cancel.
        return new Promise(resolve => listeners.push({ onEvent, requestId: options.requestId, resolve }));
      },
    },
    agent: { async cancel(requestId) {
      requests.cancelled.push(requestId);
      listeners.find(row => row.requestId === requestId)?.resolve();
    } },
    host: { ui: { subscribe(fn) {
      fn({ language, theme: language === "en" ? "dark" : "light" });
      return { dispose() {} };
    } } },
  };
}

async function fit(page, selector, description) {
  const overflow = await page.locator(selector).evaluateAll(elements => elements.flatMap(el => {
    const box = el.getBoundingClientRect();
    if (!box.width || (box.x >= -1 && box.right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1)) return [];
    return [[el.className, box.x, box.right, el.clientWidth, el.scrollWidth]];
  }));
  assert.deepEqual(overflow, [], description);
}

async function exercise(page, url, language) {
  const label = (zh, en) => language === "en" ? en : zh;
  const button = (zh, en) => page.getByRole("button", { name: label(zh, en), exact: true });
  const emit = (index, number, other) => page.evaluate(args => window.turn(...args), [index, number, other]);
  const row = revision => page.getByRole("button", { name: new RegExp("venue accessibility " + revision) });
  const counts = () => page.evaluate(() => window.requests);
  const revision = () => page.evaluate(async () => (await (await fetch("/super-kanban/api/state")).json()).storage.savedAt);
  const layout = stage => fit(page, ".sk-session-inbox, .sk-session-inbox .sk-modal-body, .sk-session-inbox .sk-modal-foot, " +
    ".sk-session-inbox .sk-btn, .sk-inbox-item, .sk-inbox-line, .sk-inbox-group, .sk-inbox-discovery, .sk-inbox-note", language + " 294px " + stage);

  await page.addInitScript(installDiscoveryBridge, language);
  await page.goto(url);
  await page.locator('[data-root-width="294"]').waitFor();
  const original = await revision();
  await fit(page, ".sk-header-v3, .sk-slimbar, .sk-today-view, .sk-today-header, .sk-today-inbox, .sk-today-actions, " +
    ".sk-today-actions button, .sk-today-group, .sk-today-row", language + " 294px today");
  await button("会话收件箱", "Session inbox").click();
  assert.deepEqual((await counts()).watches, []);
  const start = button("开启自动发现", "Start auto-discovery");
  const pause = button("暂停跟踪", "Pause tracking");
  await layout("before discovery");
  assert.ok(await page.locator(".sk-inbox-discovery").getByRole("button").isVisible());
  assert.equal(await page.locator(".sk-inbox-start .primary").innerText(), label("提取当前会话", "Extract current chat"));
  await start.click();
  await pause.waitFor();
  const [watch] = (await counts()).watches;
  assert.ok(watch.requestId && watch.all === true && !Object.hasOwn(watch, "sessionId"));
  await emit(0, 1);
  await row(1).waitFor();
  await emit(0, 2);
  await row(2).waitFor();
  assert.equal(await page.locator(".sk-inbox-item").count(), 1, "repeat turns update a single row");
  const discovered = await counts();
  assert.deepEqual([discovered.textAccesses, discovered.lists, discovered.reads], [0, 0, []]);
  await layout("discovery");
  await button("暂忽略", "Defer").click();
  await row(2).waitFor({ state: "hidden" });
  const deferred = page.getByRole("checkbox", { name: label("显示暂忽略的会话", "Show deferred chats") });
  await deferred.check();
  await row(2).waitFor();
  await deferred.uncheck();
  await row(2).waitFor({ state: "hidden" });
  await emit(0, 3);
  await row(3).waitFor();
  assert.equal(await deferred.count(), 0);
  assert.deepEqual((await counts()).reads, []);

  await row(3).click();
  const progress = page.getByRole("textbox", { name: label("进展", "Progress"), exact: true });
  await progress.waitFor();
  assert.equal(await progress.inputValue(), "Read explicitly 3");
  await progress.fill("Keep my draft");
  await emit(0, 4);
  const review = button("查看新进展", "Review new progress");
  await review.waitFor();
  assert.equal(await button("创建任务", "Create task").count(), 0);
  await layout("stale preview");
  await review.click();
  await button("继续编辑", "Keep editing").waitFor();
  await layout("discard confirmation");
  await button("继续编辑", "Keep editing").click();
  assert.equal(await progress.inputValue(), "Keep my draft");
  assert.deepEqual((await counts()).reads, ["unlinked-synthetic-chat"]);
  await review.click();
  await button("放弃编辑", "Discard edits").click();
  await button("创建任务", "Create task").waitFor();
  assert.equal(await progress.inputValue(), "Read explicitly 4");
  await layout("refreshed preview");
  await button("返回列表", "Back to list").click();
  await pause.click();
  assert.deepEqual((await counts()).cancelled, [watch.requestId]);
  await start.click();
  await emit(0, 5); // Late result from the retired observer.
  await emit(1, 6, true);
  await row(6).waitFor();
  assert.equal(await row(5).count(), 0);
  assert.equal(await row(4).count(), 1);
  assert.equal(await page.locator(".sk-inbox-item").count(), 2);
  await pause.click();
  const final = await counts();
  assert.equal(final.textAccesses, 0);
  assert.equal(final.lists, 0);
  assert.deepEqual(final.reads, ["unlinked-synthetic-chat", "unlinked-synthetic-chat"]);
  assert.equal(new Set(final.watches.map(item => item.requestId)).size, 2);
  assert.deepEqual(final.cancelled, final.watches.map(item => item.requestId));
  assert.equal(await revision(), original, "discovery, preview and cancellation cannot write to the board");
}

export async function checkDiscovery(browser, url) {
  for (const language of ["zh-Hans", "en"]) {
    const page = await browser.newPage({ viewport: { width: 294, height: 680 }, locale: language });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
      await exercise(page, url, language);
      assert.deepEqual(errors, []);
    } catch (error) {
      console.error(language, errors, (await page.locator(".sk-session-inbox").innerText({ timeout: 500 }).catch(() => "")));
      throw error;
    } finally { await page.close(); }
  }
}
