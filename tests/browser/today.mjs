import { verifyBrief } from "./workspace-continuity.mjs";
import assert from "node:assert/strict";
import en from "../../locales/en.mjs";
import { drainFixtureRoutes, fetchFixtureState } from "./fixture.mjs";

// Force a state fetch to straddle route teardown. A reload is a browser
// round trip, so this does not depend on the polling interval or wall time.
export async function verifyTodayAdvisorRouteDrain(page, url) {
  let fulfilled = false;
  const release = Promise.withResolvers();
  const pattern = url + "/super-kanban/api/state?probe=drain";
  const expand = async route => {
    const response = await fetchFixtureState(route);
    assert.equal(response.status(), 200, "the conditional poll needs a body to rewrite");
    await page.evaluate(() => { document.documentElement.dataset.probeFetched = "true"; });
    await release.promise;
    await route.fulfill({ response, json: await response.json() });
    fulfilled = true;
  };
  await page.goto(url);
  await page.route(pattern, expand);
  let drained;
  try {
    await page.evaluate(endpoint => { void fetch(endpoint, { headers: { "If-None-Match": "*" } }); }, pattern);
    await page.locator("html[data-probe-fetched=true]").waitFor();
    drained = drainFixtureRoutes(page);
    await page.reload();
  } finally {
    release.resolve();
    await drained;
  }
  assert.ok(fulfilled, "the pending poll must finish before removing its handler");
}

// Use only synthetic in-browser rows. Deferring, restoring and opening the
// relevant section of a task must leave both the service and model idle.
export async function verifyTodayFollowUp(page, url) {
  const writes = [];
  const observe = request => {
    if (request.method() === "POST" && request.url().startsWith(url + "/super-kanban/api/")) writes.push(request.url());
  };
  const pattern = "**/super-kanban/api/state*";
  const at = new Date(Date.now() - 1000).toISOString();
  const expand = async route => {
    const response = await fetchFixtureState(route);
    if (response.status() !== 200) return route.fulfill({ response });
    const state = await response.json();
    state.projects = [{ id: "club", name: "Reading club" }, { id: "office", name: "Training" }];
    state.tasks = [
      { id: "urgent", title: "Order supplies", priority: "P0" },
      { id: "draft", title: "Check published addresses", status: "blocked" },
      { id: "list", title: "Invitation".repeat(8), projectId: "office", attention: "review",
        subtasks: [{ text: "Verify all addresses", done: false }] },
    ].map(task => ({ createdAt: at, updatedAt: at, origin: "manual", priority: "P2",
      projectId: "club", status: "in_progress", ...task }));
    await route.fulfill({ response, json: state });
  };
  page.on("request", observe);
  await page.route(pattern, expand);
  try {
    for (const lang of ["en", "zh"]) {
      const t = key => lang === "en" ? en[key] : key;
      await page.setViewportSize({ width: 1120, height: 800 });
      await page.goto(url + "/?lang=" + lang);
      await page.locator("[data-sk-view=today]").click();
      const root = page.locator(".sk-today-suggestions");
      const summary = root.locator("summary");
      const open = root.locator(".sk-suggest-open");
      const pause = root.locator(".sk-suggest-later");
      const restore = root.locator(".sk-suggest-restore");
      const fits = async () => assert.deepEqual(await root.locator("details,summary,li,button,.sk-suggest-foot")
        .evaluateAll(elements => elements.filter(el => el.scrollWidth > el.clientWidth + 1)
          .map(el => el.className || el.tagName)), []);
      assert.match(await summary.innerText(), /P0/);
      await summary.click();
      assert.equal(await open.count(), 3);
      assert.equal(await pause.count(), 2);
      assert.ok((await pause.first().innerText()).includes(t("明天再看")));
      for (const width of [1120, 390, 320, 294]) {
        await page.setViewportSize({ width, height: 760 });
        await page.locator('.sk-page[data-root-width="' + width + '"]').waitFor();
        await fits();
        await summary.click();
        await fits();
        await summary.click();
      }
      await pause.first().press("Enter");
      await root.locator("summary:focus").waitFor();
      await restore.waitFor();
      await fits();
      assert.equal(await open.count(), 2);
      assert.equal(await page.locator('.sk-today-row[data-task-id="draft"]').count(), 1);
      await page.reload();
      await summary.click();
      await restore.waitFor();
      assert.equal(await open.count(), 2);
      await restore.click();
      await open.nth(2).waitFor();
      assert.match(await open.nth(2).innerText(), /Training/);
      await open.nth(2).click();
      await page.locator(".sk-drawer").getByText("Verify all addresses", { exact: true }).first().waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".sk-drawer").waitFor({ state: "hidden" });
    }
    assert.deepEqual(writes, []);
  } finally {
    await drainFixtureRoutes(page);
    page.off("request", observe);
    await page.setViewportSize({ width: 1320, height: 900 });
  }
}

// Only the disposable fixture may supply the offline ranking response.
export async function verifyTodayAdvisor(page, url, fixture) {
  assert.equal(url, fixture.url);
  assert.equal(new URL(url).hostname, "127.0.0.1");
  await verifyTodayFollowUp(page, url);
  const sent = [];
  page.on("request", request => {
    if (request.url() === url + "/super-kanban/api/chat") sent.push(request.postDataJSON());
  });
  await page.goto(url + "/?lang=zh");
  await page.locator("[data-sk-view=today]").click();
  const view = page.locator(".sk-today-view");
  const rank = view.getByRole("button", { name: "AI 帮我排序", exact: true });
  const dialog = page.getByRole("dialog", { name: "AI 帮我排序", exact: true });
  const submit = dialog.getByRole("button", { name: "确认发送并排序", exact: true });
  const adopt = dialog.getByRole("button", { name: "设为今日重点", exact: true });
  const chips = view.locator(".sk-today-chip");
  const before = fixture.readState().tasks;
  await rank.click();
  await dialog.locator(".sk-retro-index > summary").click();
  const titles = await dialog.locator(".sk-retro-key strong").allTextContents();
  assert.deepEqual([...titles].sort(), before.map(task => task.title).sort());
  assert.equal(await dialog.locator(".sk-retro-prompt").isVisible(), false);
  await dialog.locator(".sk-rank-input > summary").click();
  const prompt = await dialog.locator(".sk-retro-prompt").innerText();
  const factors = prompt.split("\n").slice(3);
  assert.equal(factors.length, titles.length);
  for (const [i, line] of factors.entries()) {
    const [label, ...fields] = line.split(" · ");
    assert.equal(label, "T" + (i + 1));
    assert.ok(fields.length);
    for (const field of fields) assert.match(field, /^(?:P[0-3]|2000-01-01|待办|进行中|待核对的结果)$/u);
  }
  for (const task of before) {
    for (const value of [task.title, task.id, task.projectId, task.acceptanceCriteria, ...task.tags || []])
      if (value) assert.ok(!prompt.includes(value));
  }
  assert.doesNotMatch(prompt, /测试项目|report\.md/);
  assert.equal(sent.length, 0, "opening the preview and local key must not contact a model");
  await submit.click();
  await adopt.waitFor();
  assert.deepEqual(sent, [{ mode: "ask", input: prompt, expectedRoute: { provider: "fixture", model: "offline" } }]);
  const expected = [titles[1], titles[0]];
  assert.deepEqual(await dialog.locator(".sk-rank-choices strong").allTextContents(), expected);
  assert.equal(await chips.count(), 0);
  await adopt.click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(await chips.evaluateAll(items => items.map(item => item.title)), expected);
  await view.locator(".sk-today-plan").click();
  const draft = await page.getByRole("dialog").getByRole("textbox").inputValue();
  assert.ok(draft.includes(expected[0]) && draft.indexOf(expected[1]) > draft.indexOf(expected[0]));
  assert.ok(!draft.includes(titles[2]));
  assert.doesNotMatch(draft, /先核实进度|随后确认时间/);
  await page.keyboard.press("Escape");
  assert.equal(sent.length, 1, "adopting a ranking and drafting must not send a plan");
  assert.deepEqual(fixture.readState().tasks, before);

  // A separate client changes a candidate after the answer is displayed.
  await view.getByRole("button", { name: "清空重点", exact: true }).click();
  await rank.click();
  await submit.click();
  await adopt.waitFor();
  const task = before.find(item => item.title === expected[0]);
  const update = await page.request.post(url + "/super-kanban/api/command", {
    headers: { Origin: url }, data: { op: "task.update", payload: {
      id: task.id, expectedUpdatedAt: task.updatedAt, patch: { title: "另一个窗口已调整任务" },
    } },
  });
  assert.ok(update.ok());
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await dialog.getByRole("alert").filter({ hasText: "请重新打开排序" }).waitFor();
  assert.equal(await adopt.count(), 0);
  await page.keyboard.press("Escape");
  await rank.waitFor();
  assert.equal(await chips.count(), 0);
  assert.equal(sent.length, 2);
}

// A second, read-only projection of this fixture exercises real filters,
// disclosure and the actual draft handoff without seeding personal data.
async function verifyTodayPreview(page, url) {
  await page.route("**/super-kanban/api/state*", async route => {
    const response = await fetchFixtureState(route);
    if (response.status() !== 200) return route.fulfill({ response });
    const state = await response.json();
    // One clock sample keeps fixture order stable across preemption or GC.
    const activity = Date.now();
    state.tasks.push(...Array.from({ length: 6 }, (_, i) => ({
      id: "t_undated_" + i, title: "Unscheduled " + i, status: "backlog", priority: "P2",
      origin: "manual", updatedAt: "2026-01-01T00:00:00.000Z", lastActivityAt: activity - i,
    })));
    await route.fulfill({ response, json: state });
  });
  for (const lang of ["zh", "en"]) {
    const t = key => lang === "en" ? en[key] : key;
    await page.setViewportSize({ width: 1180, height: 820 });
    await page.goto(url + "/?lang=" + lang);
    await page.locator("[data-sk-view=today]").click();
    const view = page.locator(".sk-today-view");
    const group = view.locator('.sk-today-group[data-group="undated"]');
    const toggle = group.locator(".sk-today-toggle");
    const rows = group.locator(".sk-today-row");
    await toggle.waitFor();
    assert.equal(await rows.count(), 3);
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    const plan = view.getByRole("button", { name: t("起草今日计划"), exact: true });
    const modal = page.getByRole("dialog", { name: t("起草今日计划"), exact: true });
    const readDraft = async () => {
      await plan.click();
      const input = await modal.getByRole("textbox").inputValue();
      await page.keyboard.press("Escape");
      await modal.waitFor({ state: "hidden" });
      return input;
    };
    const search = page.getByLabel(t("搜索任务、会话或标签"), { exact: true });
    const focusChip = view.locator(".sk-today-chip");
    // Auto-folding the inbox on query clear is not a user's request to drop a pick.
    await search.fill("Unscheduled 5");
    await group.locator(".sk-today-pick").first().press("Enter");
    await view.locator(".sk-today-chip:focus").waitFor();
    await search.fill("");
    assert.match(await focusChip.innerText(), /Unscheduled 5/);
    await page.reload();
    await focusChip.waitFor();
    assert.match(await focusChip.innerText(), /Unscheduled 5/);
    assert.equal(await view.locator('[data-task-id="t_undated_5"]').count(), 1);
    await view.getByRole("button", { name: t("为 1 项起草") }).click();
    const single = await page.getByRole("dialog").getByRole("textbox").inputValue();
    assert.match(single, /Unscheduled 5/);
    assert.doesNotMatch(single, /Unscheduled [0-4]/);
    await page.keyboard.press("Escape");
    await view.locator(".sk-focus-remove").click();
    await group.locator(".sk-today-pick").first().click();
    await view.locator(".sk-brief>summary").click();
    await view.locator(".sk-brief-schedule>summary").click();
    const enabled = view.locator(".sk-brief-schedule input[type=checkbox]").first();
    const time = view.locator(".sk-brief-schedule input[type=time]");
    await enabled.check();
    await time.fill("07:13");
    const summaries = [];
    const observe = request => { if (request.url().includes("/brief-schedule?summary")) summaries.push(request.url()); };
    page.on("request", observe);
    await search.fill("Unscheduled");
    assert.equal(await focusChip.count(), 1);
    await view.locator(".sk-today-plan").click();
    const focusedText = await page.getByRole("dialog").getByRole("textbox").inputValue();
    assert.match(focusedText, /Unscheduled 0/);
    assert.doesNotMatch(focusedText, /Unscheduled 1/);
    await page.keyboard.press("Escape");
    await group.locator(".sk-today-pick").first().click();
    await group.locator(".sk-today-pick").first().click();
    assert.equal(await focusChip.count(), 3);
    await search.fill("Unscheduled 1");
    assert.equal(await focusChip.count(), 1);
    const hidden = view.locator(".sk-today-hidden");
    assert.match(await hidden.innerText(), /2/);
    assert.doesNotMatch(await view.locator(".sk-today-focus").innerText(), /Unscheduled [02]/);
    await search.fill("Unscheduled 3");
    assert.equal(await focusChip.count(), 0);
    assert.match(await hidden.innerText(), /3/);
    assert.equal(await view.locator(".sk-today-plan").isDisabled(), true);
    await search.fill("");
    assert.equal(await view.locator(".sk-today-plan").isEnabled(), true);
    assert.deepEqual(await focusChip.evaluateAll(rows => rows.map(row => row.title)), ["Unscheduled 0", "Unscheduled 1", "Unscheduled 2"]);
    assert.equal(await time.inputValue(), "07:13");
    assert.ok(await enabled.isChecked());
    page.off("request", observe);
    assert.deepEqual(summaries, []);
    await view.locator(".sk-today-focus .sk-text").click();
    await page.locator("[data-sk-view=board]").click();
    await page.locator("[data-sk-view=today]").click();
    await view.locator(".sk-brief>summary").click();
    await view.locator(".sk-brief-schedule>summary").click();
    assert.equal(await time.inputValue(), "07:13");
    await view.getByRole("button", { name: t("放弃定时设置修改") }).click();
    await view.getByRole("button", { name: t("放弃定时设置修改") }).waitFor({ state: "hidden" });
    await page.reload();
    await group.waitFor();
    const preview = await readDraft();
    assert.match(preview, /Unscheduled 2/);
    assert.doesNotMatch(preview, /Unscheduled 3/);
    for (const width of [1180, 360, 294]) {
      await page.setViewportSize({ width, height: 820 });
      await page.locator('.sk-page[data-root-width="' + width + '"]').waitFor();
      const overflow = await view.locator(".sk-today-header,.sk-today-inbox,.sk-today-actions,.sk-today-group,.sk-today-row,.sk-today-toggle")
        .evaluateAll(elements => elements.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
      assert.deepEqual(overflow, [], lang + " width " + width);
    }
    await verifyBrief(page, lang);
    await toggle.press("Enter");
    assert.equal(await rows.count(), 5);
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    assert.match(await readDraft(), /Unscheduled 3/);
    const picks = group.locator(".sk-today-pick");
    await picks.nth(3).click();
    await picks.nth(1).click();
    await page.reload();
    await focusChip.first().waitFor();
    assert.deepEqual(await focusChip.evaluateAll(rows => rows.map(row => row.title)), ["Unscheduled 3", "Unscheduled 1"]);
    await view.getByRole("button", { name: t("为 {0} 项起草").replace("{0}", "2"), exact: true }).click();
    const focusedModal = page.getByRole("dialog", { name: t("起草重点计划"), exact: true });
    const focusedInput = focusedModal.getByRole("textbox");
    assert.ok(await focusedInput.evaluate(el => el.clientHeight >= 140));
    assert.ok(await focusedModal.locator(".sk-modal-foot").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    const focused = await focusedInput.inputValue();
    assert.match(focused, /Unscheduled 3[\s\S]+Unscheduled 1/);
    assert.doesNotMatch(focused, /Unscheduled [0245]/);
    await page.keyboard.press("Escape");
    await focusedModal.waitFor({ state: "hidden" });
    await picks.nth(2).click();
    assert.equal(await picks.nth(0).isDisabled(), true);
    assert.ok(await view.locator(".sk-today-focus,.sk-today-focus-row").evaluateAll(
      items => items.every(el => el.scrollWidth <= el.clientWidth + 1)));
    await view.locator(".sk-today-focus .sk-text").click();
    assert.equal(await view.locator(".sk-today-chip").count(), 0);
    await toggle.click();
    await group.locator("nav button").last().click();
    assert.equal(await rows.count(), 1);
    await picks.first().click();
    await toggle.click();
    assert.equal(await view.locator(".sk-today-plan").isEnabled(), true);
    assert.match(await focusChip.innerText(), /Unscheduled 5/);
    await view.locator(".sk-today-focus .sk-text").click();
    assert.equal(await plan.isEnabled(), true);
    assert.equal(await rows.count(), 3);
    assert.match(await rows.first().innerText(), /Unscheduled 0/);
  }
}

export async function verifyToday(page, url, fixture) {
  const before = fixture.readState().tasks;
  const writes = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url().includes("/super-kanban/api/")) {
      writes.push(new URL(request.url()).pathname);
    }
  });
  await page.goto(url + "/?lang=zh");
  const button = (root, name) => root.getByRole("button", { name, exact: true });
  await page.locator(".sk-card[data-task-id=t_delivery]").waitFor();
  const today = page.locator("[data-sk-view=today]");
  if (await today.isVisible()) await today.click();
  else await page.locator(".sk-view-picker select").selectOption("today");

  const view = page.locator(".sk-today-view");
  const delivery = view.locator("[data-task-id=t_delivery]");
  await delivery.click();
  const drawer = page.locator(".sk-drawer");
  await drawer.waitFor();
  assert.match(await drawer.innerText(), /验证交付/);
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "hidden" });

  const openPlan = button(view, "起草今日计划");
  const modal = page.getByRole("dialog", { name: "起草今日计划", exact: true });
  const draft = modal.getByRole("textbox", { name: "今日计划草稿" });
  const place = button(modal, "放入快聊");
  const chat = page.getByRole("dialog", { name: "快聊", exact: true });
  const composer = chat.locator(".sk-chat-composer textarea");
  await openPlan.click();
  const preview = await draft.inputValue();
  assert.match(preview, /验证交付/);
  assert.doesNotMatch(preview, /report\.md|核对交付报告/);
  await draft.fill("");
  assert.ok(await place.isDisabled());
  const edited = preview + "\n先确认可用时间。";
  await draft.fill(edited);
  await page.keyboard.press("Escape");
  const keep = button(modal, "继续编辑");
  await keep.waitFor();
  assert.ok(await keep.evaluate(el => document.activeElement === el));
  await page.keyboard.press("Escape");
  await draft.waitFor();
  assert.ok(await draft.evaluate(el => document.activeElement === el));
  assert.equal(await draft.inputValue(), edited);
  await place.click();
  await modal.waitFor({ state: "hidden" });
  await page.waitForFunction(value => document.querySelector(".sk-chat-composer textarea")?.value === value, edited);
  assert.equal(await composer.inputValue(), edited);
  await button(chat, "关闭快聊").click();
  await chat.waitFor({ state: "hidden" });

  // A second handoff must leave the unsent chat and the new draft intact.
  await openPlan.click();
  await draft.fill("另一份安排");
  await place.click();
  await modal.getByRole("status").filter({ hasText: "快聊里已有草稿" }).waitFor();
  assert.equal(await draft.inputValue(), "另一份安排");
  assert.ok(await place.isDisabled());
  await button(modal, "关闭").click();
  await keep.click();
  assert.equal(await draft.inputValue(), "另一份安排");
  await button(modal, "关闭").click();
  await button(modal, "确认放弃草稿").click();
  await modal.waitFor({ state: "hidden" });
  await button(page, "快聊").click();
  assert.equal(await composer.inputValue(), edited);
  await button(chat, "关闭快聊").click();
  await chat.waitFor({ state: "hidden" });

  const search = page.locator(".sk-header-actions input");
  await search.fill("no-match-today-fixture");
  await view.locator(".sk-today-empty").waitFor();
  assert.equal(await openPlan.count(), 0);
  await button(view, "清除关键词").press("Enter");
  await openPlan.waitFor();
  assert.equal(await search.inputValue(), "");
  await page.locator('[data-sk-view="board"]').click();
  await view.waitFor({ state: "hidden" });
  await page.locator(".sk-card[data-task-id=t_delivery]").waitFor();
  await verifyTodayPreview(page, url);
  assert.deepEqual(fixture.readState().tasks, before);
  assert.deepEqual(writes, [], "previewing a plan should never post a message or update a task");
}

// A due date cannot consume a live request, even if it is overdue itself.
export async function verifyUrgentToday(page, url) {
  await page.route("**/super-kanban/api/state*", async route => {
    const response = await fetchFixtureState(route);
    if (response.status() !== 200) return route.fulfill({ response });
    const state = await response.json();
    state.tasks = Array.from({length: 21}, (_, i) => ({
      ...state.tasks[0], id: "due-" + i, title: "Deadline " + i, status: "backlog", attention: null,
      dueDate: "2001-01-01", priority: "P2", sessionContext: null, issues: [], relations: [],
      pendingSessions: i === 20 ? [{ id: "confirm", label: "Review", title: "Confirm access" }] : [],
    }));
    await route.fulfill({ response, json: state });
  });
  for (const width of [320, 1280]) {
    await page.setViewportSize({width, height: 680});
    await page.goto(url + (width === 320 ? "/?lang=en" : "/?lang=zh"));
    await page.locator("[data-sk-view=today]").click();
    const request = page.locator('.sk-today-group[data-group="reply"] [data-task-id="due-20"]');
    await request.waitFor();
    assert.ok(await request.evaluate(el => {
      const box = el.getBoundingClientRect(), view = el.closest(".sk-today-view").getBoundingClientRect();
      return box.top >= view.top && box.bottom <= view.bottom + 1 && box.bottom <= innerHeight;
    }), "the live request is visible without scrolling");
    assert.equal(await page.locator('.sk-today-row[data-task-id="due-20"]').count(), 1);
    const quick = page.locator("[data-sk-view=attention]");
    assert.match(await quick.innerText(), /21/);
    await quick.click();
    await page.locator('.sk-task-row[data-task-id="due-20"]').waitFor();
  }
}

// Two windows edit the same schedule. A 409 can refresh settings but only
// the user can resolve it, then save against the reviewed revision.
export async function verifyScheduleConflict(page, url) {
  const endpoint = url + "/super-kanban/api/brief-schedule";
  const read = async () => (await (await page.request.get(endpoint)).json()).data;
  // Both windows share the clock. Ordinary conflict reads stay in one minute.
  await page.clock.setFixedTime(new Date("2026-01-01T12:00:15Z"));
  const other = await page.context().newPage();
  other.setDefaultTimeout(10000);
  try {
    for (const [lang, keep, crossMinute, localTime, remoteTime] of [
      ["zh", true, false, "07:13", "08:34"],
      ["en", false, false, "09:22", "10:46"],
      ["zh", false, true, "11:23", "12:47"],
      ["en", false, true, "13:24", "14:48"],
    ]) {
      const t = key => lang === "en" ? en[key] : key;
      const edit = async (target, time, titles, names) => {
        await target.goto(url + "/?lang=" + lang);
        await target.locator("[data-sk-view=today]").click();
        await target.locator(".sk-brief>summary").click();
        const root = target.locator(".sk-brief-schedule");
        await root.locator("summary").click();
        const field = key => root.getByLabel(t(key), { exact: true });
        await field("每天自动生成").check();
        await field("生成时间").fill(time);
        await field("包含任务标题").setChecked(titles);
        if (titles) await field("包含项目名称").setChecked(names);
        return { root, field, button: key => root.getByRole("button", { name: t(key), exact: true }) };
      };
      await page.setViewportSize({ width: 320, height: 720 });
      const { root, field, button } = await edit(page, localTime, !keep, !keep);
      const remote = await edit(other, remoteTime, true, keep);
      const rev = (await read()).revision;
      await remote.button("保存定时设置").click();
      const daily = time => t("每天 {0}").replace("{0}", time);
      await remote.root.locator("summary").getByText(daily(remoteTime), { exact: true }).waitFor();
      const latest = (await read()).revision;
      assert.notEqual(latest, rev);
      const writes = [];
      let reads = 0;
      const observe = route => {
        const req = route.request();
        if (req.method() === "POST") writes.push(req.postDataJSON());
        else if (++reads === 1 && keep) return route.fulfill({ status: 503, json: { ok: false } });
        return route.continue();
      };
      await page.route(endpoint, observe);
      const save = button("保存定时设置");
      const time = field("生成时间");
      await save.click();
      if (keep) {
        await root.getByRole("alert").filter({ hasText: t("未读到最新设置，已保留你的修改。") }).waitFor();
        assert.equal(await time.inputValue(), localTime);
        assert.ok(await save.isDisabled());
        assert.equal(writes.length, 1);
        await button("重新读取").click();
      }
      const review = root.locator(".sk-schedule-conflict");
      await review.waitFor();
      const summary = (label, value, content) => [t(label), daily(value), t(content)].join(" · ");
      await review.getByText(summary("已保存", remoteTime, keep ? "含标题和项目名称" : "仅含任务标题"), { exact: true }).waitFor();
      await review.getByText(summary("我的草稿", localTime, keep ? "不含标题和项目名称" : "含标题和项目名称"), { exact: true }).waitFor();
      assert.ok(await review.evaluate(el => el.ownerDocument.activeElement === el));
      assert.equal(await time.inputValue(), localTime);
      assert.ok(await save.isDisabled());
      assert.equal(await button("放弃定时设置修改").count(), 0);
      assert.ok(await root.locator(".sk-schedule-body,.sk-schedule-controls,.sk-brief-bar").evaluateAll(
        nodes => nodes.every(el => el.scrollWidth <= el.clientWidth + 1)));
      assert.deepEqual(writes, [{ op: "set", expectedRevision: rev, enabled: true, time: localTime,
        includeTitles: !keep, includeProjectNames: !keep }]);
      const conflictReads = keep ? 2 : 1;
      assert.equal(reads, conflictReads);
      const choice = button(keep ? "保留我的修改" : "采用已保存设置");
      if (crossMinute) {
        // Advance on the click itself, before React drops the draft. A render
        // between a separate clock change and the click could consume the tick.
        await choice.evaluate(el => el.addEventListener("click", () => {
          const nextMinute = Date.now() + 60_000;
          Date.now = () => nextMinute;
        }, { capture: true, once: true }));
      }
      const refresh = crossMinute && page.waitForResponse(r => r.url() === endpoint && r.request().method() === "GET");
      await choice.click();
      if (refresh) {
        const response = await refresh;
        assert.equal(response.status(), 200);
        assert.equal((await response.json()).data.revision, latest);
      }
      await review.waitFor({ state: "hidden" });
      await root.locator(keep ? "button.primary:focus" : "input[type=checkbox]:focus").waitFor();
      const persisted = await read();
      assert.equal(persisted.time, remoteTime);
      assert.equal(persisted.revision, latest);
      assert.equal(writes.length, 1);
      assert.equal(reads, conflictReads + Number(crossMinute));
      if (keep) {
        assert.ok(await save.isEnabled());
        await save.click();
        await root.locator("summary").getByText(daily(localTime), { exact: true }).waitFor();
      } else {
        assert.equal(await time.inputValue(), remoteTime);
        assert.ok(await field("包含任务标题").isChecked());
        assert.equal(await field("包含项目名称").isChecked(), false);
        assert.ok(await save.isDisabled());
      }
      assert.deepEqual(writes.map(row => row.expectedRevision), keep ? [rev, latest] : [rev]);
      const result = await read();
      assert.equal(result.revision === latest, !keep);
      assert.equal(result.time, keep ? localTime : remoteTime);
      assert.equal(result.includeTitles, !keep);
      assert.equal(result.includeProjectNames, false);
      await page.unroute(endpoint, observe);
    }
  } finally { await other.close(); }
}
