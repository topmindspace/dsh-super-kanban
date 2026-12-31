import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import en from "../../locales/en.mjs";
import { createMiniMaxIndex } from "../helpers/minimax-index.mjs";
import { readLocalIndex } from "../../server/local-sources.mjs";
import { createStore } from "../../server/store.mjs";

export async function verifyIntakeRecovery(page, url, fixture, language) {
  const label = key => language === "en" ? en[key] : key;
  const file = path.join(createStore({ dshHome: fixture.temporaryHome }).dir, "intake-watch.json");
  const calls = [], before = fixture.readState();
  page.on("request", req => { if (req.url().endsWith("/api/command")) calls.push(req.postDataJSON()); });
  const modal = page.locator(".sk-recent-intake");
  const button = key => modal.getByRole("button", { name: label(key), exact: true });
  const open = async value => {
    writeFileSync(file, value);
    await page.goto(url + "/?lang=" + language);
    await page.locator(".sk-intake-open").first().click();
    await modal.getByText(label("本机跟踪记录无法读取，跟踪已暂停。"), { exact: true }).waitFor();
  };
  await open('{"version":999}');
  assert.equal(await button("重置跟踪记录").count(), 0);
  assert.equal(readFileSync(file, "utf8"), '{"version":999}');
  await open("damaged");
  await button("重置跟踪记录").click();
  await button("取消").click();
  assert.equal(readFileSync(file, "utf8"), "damaged");
  await button("重置跟踪记录").click();
  assert.ok(calls.every(call => call.op === "intake.discover"));
  await button("确认清除并关闭跟踪").click();
  await modal.getByText(label("已重置跟踪记录。若要继续跟踪，请重新授权。")).waitFor();
  await button("授权并自动跟踪所选工具").waitFor();
  const writes = calls.filter(call => call.op === "intake.watch");
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].payload.tools, []);
  assert.equal(writes[0].payload.recover, true);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).tools, []);
  assert.deepEqual(fixture.readState().tasks, before.tasks);
}

// Use the real title and turn readers on the same disposable index. No
// project selection, saved connection or model is needed to get to a reply.
export function crossToolIntake(language) {
  let home;
  const label = key => language === "en" ? en[key] : key;
  return {
    options: { extraTasks: 0, readSyntheticSource: input => {
      assert.ok(home);
      return input.tool === "minimax" ? readLocalIndex(input, { home, env: {} }) : { directories: [], rows: [] };
    } },
    async verify(page, url, fixture) {
      home = fixture.temporaryHome;
      const db = createMiniMaxIndex(home), now = Date.now() - 5000;
      for (let i = 0; i < 4; i++) {
        const id = db.add(path.join(home, "product-" + i), { title: "Fix onboarding " + i, at: now - i * 60000 });
        if (i === 3) db.addTurn(id, { request: "Fix onboarding 3", reply: "Progress: 60%\nTested the offline cache.\nNext step: Simulate reconnect" });
      }
      db.add(path.join(home, "product-5"), { title: "Review billing", at: now - 20 * 86400000 });
      db.close();
      const calls = [];
      page.on("request", req => { if (req.url().endsWith("/api/command")) calls.push(req.postDataJSON()); });
      await page.goto(url + "/?lang=" + language);
      await page.locator("[data-sk-view=board]").click();
      const modal = page.locator(".sk-recent-intake"), review = page.locator(".sk-turn-review");
      const button = (root, key) => root.getByRole("button", { name: label(key), exact: true });
      await button(page, "跨工具发现").click();
      await modal.locator(".sk-intake-tools summary").click();
      const tool = modal.getByRole("checkbox", { name: "MiniMax Code", exact: true });
      await tool.check();
      await button(modal, "查找所选工具").click();
      const rows = modal.locator(".sk-intake-row");
      await rows.nth(2).waitFor();
      assert.equal(await rows.count(), 3);
      const loaded = page.waitForResponse(r => r.url().endsWith("/api/command") && r.request().postDataJSON().payload.days === 30);
      await modal.getByLabel(label("查找时间范围")).selectOption("30");
      assert.ok((await loaded).ok());
      await rows.first().getByRole("checkbox").check();
      await button(modal, "加载更多会话").click();
      await rows.filter({ hasText: "Review billing" }).waitFor();
      assert.equal(await rows.count(), 5);
      assert.deepEqual(Object.keys(calls.at(-1).payload), ["next"]);
      assert.ok(calls.every(c => c.op === "intake.discover"));
      const target = rows.filter({ hasText: "Fix onboarding 3" });
      const extract = target.locator(".sk-intake-extract");
      await extract.click();
      await button(review, "梳理全部轮次").waitFor();
      assert.deepEqual(Object.keys(calls.at(-1).payload).sort(), ["intake", "manual", "token"]);
      await page.keyboard.press("Escape");
      await target.locator(".sk-intake-extract:focus").waitFor();
      await extract.click();
      await button(review, "创建任务").click();
      await modal.locator(".sk-intake-reviewed").waitFor();
      assert.equal(await rows.count(), 4);
      assert.ok(await rows.first().getByRole("checkbox").isChecked());
      const state = fixture.readState();
      assert.equal(state.tasks.length, 2);
      assert.equal(state.localSources.length, 1);
      const added = state.tasks.find(item => item.id !== "t_delivery");
      assert.equal(added.progress, 60);
      assert.ok(!added.externalRefs?.length && !added.sessions?.length);
      assert.deepEqual(calls.map(c => c.op).slice(-3), ["transcript.preview", "transcript.preview", "transcript.apply"]);
    },
  };
}

// The normal API, picker, deduplication, write and undo all run. Only the
// external indexes are synthetic; they live under this fixture's own home.
export function recentIntakeFixture() {
  let folders;
  const at = Date.now() - 1000;
  return {
    extraTasks: 0,
    chatAnswer: JSON.stringify([[1, "skip", 0, "May already be done"]]),
    async readSyntheticTurn({ turnRequest }) {
      assert.equal(turnRequest.row.title, "Update help");
      return { revision: "fixture", insight: { request: "Refresh the help center", reply: "Guide already published." } };
    },
    prepareState(state) {
      const root = state.localSources[0].directory;
      state.projects.push({ id: "p_" + crypto.randomUUID(), name: state.projects[0].name, archived: false });
      folders = { codex: root, claude: path.join(root, "mobile") };
    },
    async readSyntheticSource({ tool, discover, directory, page, matchDirectories }) {
      if (matchDirectories) return { directories: [] };
      if (tool === "workbuddy") throw new Error("locked");
      if (!Object.hasOwn(folders, tool)) return { directories: [], rows: [] };
      assert.ok(page.titlesOnly);
      if (discover) return { directories: [{ directory: folders[tool], at }] };
      const titles = tool === "codex" ? ["Fix layout", "Fix layout", ""] : ["Update help", "Daily notes"];
      return { rows: titles.map((title, index) => ({ tool, directory, nativeId: tool + index, at: at - index, title })) };
    },
  };
}

export function reviewedBatchIntake(language) {
  const fixture = recentIntakeFixture();
  const label = key => language === "en" ? en[key] : key;
  return {
    options: {
      ...fixture,
      chatAnswer: JSON.stringify([[1, "action", 0, "New request"], [2, "duplicate", 0, "Same request"]]),
      async readSyntheticSource(input) {
        if (input.tool !== "claude") return { directories: [], rows: [] };
        const page = await fixture.readSyntheticSource(input);
        if (page.rows?.length) page.rows[1].title = "Fix checkout";
        return page;
      },
      async readSyntheticTurn() {
        return { revision: "fixture", insight: { request: "Fix the checkout help page", reply: "The help page is missing." } };
      },
    },
    async verify(page, url, fixture) {
      await page.goto(url + "/?lang=" + language);
      await page.locator(".sk-intake-open").first().click();
      const modal = page.locator(".sk-recent-intake");
      const button = key => modal.getByRole("button", { name: label(key), exact: true });
      const tabs = modal.locator(".sk-intake-tabs button");
      await tabs.nth(1).click();
      await button("勾选推荐").click();
      await button("AI 研判").click();
      await button("读取正文并匹配任务").click();
      await button("发送这一次").click();
      const duplicate = modal.locator(".sk-intake-row").filter({ hasText: "Same request" });
      await duplicate.waitFor();
      assert.equal(await tabs.first().getAttribute("aria-pressed"), "true");
      assert.equal(await duplicate.getByRole("checkbox").isChecked(), false);
      assert.equal(await duplicate.locator(".sk-intake-tag").innerText(), label("疑似重复"));
      await tabs.nth(3).click();
      assert.equal(await button("勾选本组").count(), 0);
      assert.ok(await modal.locator(".sk-modal-foot .primary").isDisabled());
      // Clearing a stale AI verdict must not unmount the focused field
      // mid-keystroke or bring hidden selections into the create batch.
      await duplicate.locator(".sk-intake-edit").click();
      const input = modal.locator(".sk-intake-editor input");
      await input.pressSequentially(" version 2");
      assert.equal(await input.count(), 1);
      assert.match(await input.inputValue(), /version 2/);
      assert.ok(await modal.locator(".sk-modal-foot .primary").isDisabled());
      await input.press("Enter");
      assert.equal(await modal.locator(".sk-intake-editor").count(), 0);
      await tabs.first().click();
      await modal.locator(".sk-modal-foot .primary").click();
      await button("撤销本次").waitFor();
      const tasks = fixture.readState().tasks;
      assert.ok(tasks.some(item => item.title === "Update help"));
      assert.ok(!tasks.some(item => item.title.includes("checkout") || item.title.includes("version 2")));
    },
  };
}

export async function verifyRecentIntake(page, url, fixture, language) {
  const label = key => language === "en" ? en[key] : key;
  const calls = [], model = [];
  page.on("request", request => {
    if (request.url().endsWith("/api/command")) calls.push(request.postDataJSON());
    if (request.url().endsWith("/api/chat")) model.push(request.postDataJSON());
  });
  await page.goto(url + "/?lang=" + language);
  await page.locator("[data-sk-view=today]").click();
  const modal = page.locator(".sk-recent-intake");
  const button = key => modal.getByRole("button", { name: label(key), exact: true });
  const open = () => page.getByRole("button", { name: label("发现近期任务"), exact: true }).click();
  const rows = modal.locator(".sk-intake-row");
  const checked = modal.locator(".sk-intake-row :checked[type=checkbox]");
  const search = modal.getByRole("searchbox");
  const submit = modal.locator(".sk-modal-foot .primary");
  await open();
  await rows.nth(4).waitFor();
  assert.deepEqual(calls.map(item => item.op), ["intake.discover"]);
  assert.deepEqual(calls[0].payload.tools, ["codex", "opencode", "claude", "workbuddy", "antigravity"]);
  await modal.getByText(label("部分工具未能检查")).waitFor();
  assert.equal(await modal.locator(".sk-intake-tag[data-recommended]").count(), 2);
  assert.equal(await checked.count(), 0);
  assert.equal(await rows.getByRole("textbox").count(), 0);
  assert.equal(await rows.getByRole("combobox").count(), 0);
  assert.ok(await submit.isDisabled());
  const before = fixture.readState();
  const categories = modal.locator(".sk-intake-tabs button");
  for (const index of [2, 3]) {
    await categories.nth(index).click();
    await button("勾选本组").click();
    assert.equal(await checked.count(), 1, "only visible, titled items in this group");
    await button("清空选择").click();
  }
  await categories.first().click();
  await button("勾选推荐").click();
  assert.equal(await checked.count(), 2);
  const source = modal.getByRole("combobox", { name: label("按工具筛选") });
  await source.selectOption("claude");
  assert.equal(await checked.count(), 1);
  await button("AI 研判").click();
  assert.equal(model.length, 0);
  assert.deepEqual(await modal.locator(".sk-retro-key strong").allTextContents(), ["Update help"]);
  await page.keyboard.press("Escape");
  assert.equal(model.length, 0);
  await button("AI 研判").click();
  await button("读取正文并匹配任务").click();
  await modal.getByText(/Guide already published/).first().waitFor();
  assert.equal(model.length, 0);
  await button("发送这一次").click();
  await rows.getByText(/May already be done/).waitFor();
  assert.equal(model.length, 1);
  assert.match(model[0].input, /Update help/);
  assert.match(model[0].input, /Refresh the help center/);
  assert.match(model[0].input, /Guide already published/);
  assert.doesNotMatch(JSON.stringify(model[0]), /Fix layout|Daily notes|mobile|claude|codex|测试项目|private/i);
  assert.equal(await checked.count(), 0, "skip must not enter the batch the user is about to create");
  assert.ok(await submit.isDisabled());
  assert.equal(await rows.locator(".sk-intake-tag[data-recommended]").count(), 0);
  assert.equal((await categories.nth(1).innerText()).split(" ").at(-1), "0");
  assert.equal(await rows.filter({ hasText: "Update help" }).locator(".sk-intake-tag").innerText(), label("待确认"));
  assert.equal(await button("勾选推荐").count(), 0);
  await rows.filter({ hasText: "Update help" }).getByRole("checkbox").check();
  assert.ok(await submit.isEnabled(), "a person may deliberately reselect a skipped item");
  await modal.getByRole("button", { name: label("取消勾选 AI 建议跳过或重复的 {0} 项").replace("{0}", "1") }).click();
  assert.equal(await checked.count(), 0);
  await rows.filter({ hasText: "Update help" }).getByRole("checkbox").check();
  await source.selectOption("");
  assert.equal(await checked.count(), 2);
  assert.deepEqual(fixture.readState().tasks, before.tasks);
  const bulk = modal.getByRole("combobox", { name: label("批量归入项目") });
  const labels = await bulk.locator("option").allTextContents();
  assert.notEqual(labels.at(-2), labels.at(-1));
  const projectId = before.projects[1].id;
  await bulk.selectOption(projectId);
  await search.fill("mobile");
  assert.equal(await rows.count(), 2);
  assert.equal(await checked.count(), 1);
  assert.ok((await submit.innerText()).includes("1"));
  await rows.first().locator(".sk-intake-edit").click();
  await rows.first().getByRole("textbox").fill("Update mobile help");
  assert.equal(await rows.locator(".sk-intake-advice").count(), 0);
  await page.keyboard.press("Escape");
  await button("继续编辑").click();
  assert.equal(await search.inputValue(), "mobile");
  await modal.locator(".sk-modal-foot .sk-text").click();
  assert.equal(await checked.count(), 2);
  await page.setViewportSize({ width: 320, height: 680 });
  assert.equal(await rows.nth(1).getByRole("textbox").inputValue(), "Update mobile help");
  await modal.getByRole("checkbox", { name: /Fix layout.*2/ }).check();
  await rows.filter({ hasText: label("疑似重复") }).locator(".sk-intake-edit").click();
  await rows.filter({ hasText: label("疑似重复") }).getByRole("combobox").selectOption(projectId);
  assert.equal(await checked.count(), 3);
  assert.ok(await modal.locator(".sk-intake-row,.sk-modal-body,.sk-modal-foot").evaluateAll(items =>
    items.every(item => item.scrollWidth <= item.clientWidth + 1)));
  await submit.click();
  await button("撤销本次").waitFor();
  const after = fixture.readState();
  assert.equal(after.tasks.length, before.tasks.length + 2);
  assert.deepEqual(after.tasks.filter(item => item.projectId === projectId).map(item => item.title).sort(),
    ["Fix layout", "Update mobile help"]);
  await modal.getByText(label("已跳过"), { exact: true }).waitFor();
  await modal.getByText(label("同一项目已有同名任务，可修改标题或项目。")).waitFor();
  await button("关闭").click();
  await button("放弃编辑").click();
  await page.setViewportSize({ width: 1100, height: 850 });
  await page.locator("[data-sk-view=projects]").click();
  await open();
  await rows.nth(2).waitFor();
  assert.equal(await rows.count(), 3);
  await button("撤销本次").click();
  await button("撤销本次").waitFor({ state: "hidden" });
  assert.deepEqual(fixture.readState().tasks, before.tasks, "undo still works after reopening from Projects");
  await modal.locator(".sk-intake-tools summary").click();
  const extra = modal.getByRole("checkbox", { name: "pi", exact: true });
  assert.ok(!(await extra.isChecked()));
  await extra.check();
  assert.equal(calls.filter(item => item.op === "intake.discover").length, 2);
  assert.equal(await submit.count(), 0, "never submit stale candidates after changing tools");
  await button("查找所选工具").click();
  await button("勾选推荐").click();
  assert.ok(calls.filter(item => item.op === "intake.discover").at(-1).payload.tools.includes("pi"));
  await rows.filter({ hasText: "Daily notes" }).locator(".sk-intake-title").click();
  assert.equal(await checked.count(), 2);
  await search.fill("Fix layout");
  assert.equal(await checked.count(), 1);
  await submit.click();
  await button("撤销本次").waitFor();
  assert.equal(calls.filter(row => row.op === "intake.create").at(-1).payload.items.length, 1);
  assert.equal(fixture.readState().tasks.length, before.tasks.length + 1);
  await search.fill("");
  assert.equal(await checked.count(), 1, "the hidden selection was neither written nor lost");
  await button("清空选择").click();
  const blank = rows.filter({ hasText: label("请补充标题") });
  await blank.getByRole("checkbox").check();
  assert.ok(await submit.isDisabled());
  await blank.getByRole("textbox").fill("Fix layout");
  await submit.click();
  await modal.getByText(label("已跳过"), { exact: true }).waitFor();
  assert.equal(await button("撤销本次").count(), 0, "an all-skipped batch cannot undo the previous batch");
  const skipped = rows.filter({ hasText: label("已跳过") });
  await skipped.getByRole("checkbox").check();
  await skipped.locator(".sk-intake-edit").click();
  await skipped.getByRole("textbox").fill("New title");
  let expired = false;
  await page.route("**/api/command", async route => {
    const { op } = route.request().postDataJSON();
    if (op === "intake.create") return route.fulfill({ status: 503, json: { ok: false } });
    if (op !== "intake.discover") return route.continue();
    const response = await route.fetch(), body = await response.json();
    if (!expired) body.data.expiresAt = Date.now() - 1000;
    else body.data.rows = [];
    expired = true;
    return route.fulfill({ response, json: body });
  });
  await submit.click();
  await modal.getByText(label("没能确认写入结果，请先核对看板，再重新查找。")).waitFor();
  assert.equal(await submit.count(), 0);
  // Projects also checks its own folder matches when first opened.
  assert.deepEqual(calls.map(item => item.op).filter(op => op !== "source.matches"),
    ["intake.discover", "transcript.preview", "intake.create", "intake.discover", "intake.undo", "intake.discover",
      "intake.create", "intake.create", "intake.create"]);
  await button("重新查找").click();
  await button("放弃编辑").click();
  await modal.getByText(label("候选已过期，请重新查找。")).waitFor();
  assert.equal(await submit.count(), 0);
  await button("重新查找").click();
  await modal.getByText(label("可读取的会话中没有新候选。")).waitFor();
  await modal.locator(".sk-source-warnings summary").click();
  await button("重试").waitFor();
  assert.equal(calls.filter(item => item.op === "intake.create").length, 4, "no automatic writes when refreshing expired results");
}

// A generic chat title contains no clue about the destination. The real
// index, transcript and matching code identify it from the exchange.
export function watchIntake(language) {
  let home;
  const label = key => language === "en" ? en[key] : key;
  return {
    options: {
      extraTasks: 0, chatAnswer: JSON.stringify([[1, "update", 1, "Matching goal with new progress"]]),
      prepareState(state) {
        Object.assign(state.tasks[0], { title: "Checkout stability", progress: 25,
          createdAt: new Date(Date.now() - 86400000).toISOString(), attention: null,
          goal: { text: "Restore offline checkout", status: "active", source: "task" } });
      },
      async readSyntheticSource(input) {
        return input.tool === "minimax" ? readLocalIndex(input, { home, env: {} }) : { directories: [], rows: [] };
      },
    },
    async verify(page, url, fixture) {
      home = fixture.temporaryHome;
      const db = createMiniMaxIndex(home);
      try {
        const id = db.add(home, { title: "Wednesday notes", at: Date.now() - 9000 });
        db.addTurn(id, { request: "Test checkout stability after disconnect", reply: "Offline checkout restored.\nNext step: Verify reconnect" });
        db.addTurn(id, { request: "Continue", reply: "Reconnect test started.", at: Date.now() - 3000 });
        const calls = [], model = [];
        page.on("request", req => {
          if (req.url().endsWith("/api/command")) calls.push(req.postDataJSON());
          if (req.url().endsWith("/api/chat")) model.push(req.postDataJSON());
        });
        await page.goto(url + "/?lang=" + language);
        const modal = page.locator(".sk-recent-intake");
        const open = () => page.locator(".sk-intake-open").first().click();
        const button = key => modal.getByRole("button", { name: label(key), exact: true });
        await open();
        await modal.locator(".sk-intake-tools summary").click();
        const choices = modal.locator(".sk-intake-tools input");
        await modal.getByRole("checkbox", { name: "MiniMax Code", exact: true }).waitFor();
        for (const option of await choices.all()) if (await option.isChecked()) await option.uncheck();
        await modal.getByRole("checkbox", { name: "MiniMax Code", exact: true }).check();
        await button("授权并自动跟踪所选工具").click();
        await page.locator(".sk-intake-count").filter({ hasText: /^1$/ }).first().waitFor();
        assert.deepEqual(calls.find(c => c.op === "intake.watch").payload.tools, ["minimax"]);
        await button("关闭").click();
        await open();
        const row = modal.locator(".sk-intake-row").filter({ hasText: "Wednesday notes" });
        const tabs = modal.locator(".sk-intake-tabs button");
        await tabs.nth(2).click();
        await row.getByRole("checkbox").check();
        await button("AI 研判").click();
        assert.equal(calls.filter(c => c.op === "transcript.preview").length, 0);
        await button("读取正文并匹配任务").click();
        await modal.locator(".sk-retro-key").getByText(/Checkout stability/).waitFor();
        assert.equal(model.length, 0);
        await button("发送这一次").click();
        await row.getByText(/Matching goal/).waitFor();
        assert.deepEqual((await tabs.allTextContents()).map(text => Number(text.split(" ").pop())), [1, 0, 0, 0, 1]);
        assert.equal(model.length, 1);
        assert.match(model[0].input, /Offline checkout restored/);
        assert.match(model[0].input, /Reconnect test started/);
        assert.match(model[0].input, /Restore offline checkout/);
        assert.doesNotMatch(model[0].input, /t_delivery|mm-1|kanban-browser|report\.md/);
        assert.equal(await modal.locator(".sk-modal-foot .primary").count(), 1);
        assert.ok((await modal.locator(".sk-modal-foot .primary").innerText()).includes(label("核对更新")));
        await row.locator(".sk-intake-extract").click();
        const review = page.locator(".sk-turn-review");
        await review.locator(".sk-turn-pick").getByText(/Checkout stability/).first().waitFor();
        assert.ok(calls.at(-1).payload.adviceTicket);
        assert.equal(calls.some(c => c.op === "transcript.apply"), false);
        await review.getByRole("button", { name: label("保存进展"), exact: true }).click();
        await modal.locator(".sk-intake-reviewed").waitFor();
        assert.equal(fixture.readState().tasks.length, 1);
        assert.match(fixture.readState().tasks[0].notes, /Reconnect test started/);
        assert.equal(fixture.readState().tasks[0].progress, 25);
        assert.equal(calls.some(c => c.op === "intake.create"), false);
        db.addTurn(id, { request: "Check again", reply: "Reconnect verified.", at: Date.now() });
        await button("立即检查").click();
        await page.locator(".sk-intake-count").filter({ hasText: /^1$/ }).first().waitFor();
        await button("查看动态").click();
        await row.getByText(/Checkout stability/).waitFor();
        await row.getByRole("checkbox").check();
        assert.equal(await row.locator("input.sk-input").count(), 0);
        await button("标为看过").click();
        await row.waitFor({ state: "detached" });
        await modal.locator(".sk-intake-tools summary").click();
        await button("关闭并清除跟踪记录").click();
        await modal.locator(".sk-intake-monitor").waitFor({ state: "detached" });
        assert.equal(model.length, 1);
      } finally { db.close(); }
    },
  };
}

export function automaticIntake(language) {
  let home;
  const label = key => language === "en" ? en[key] : key;
  return {
    options: {
      extraTasks: 0, chatAnswer: '["action",0,"high"]',
      prepareState(state) { state.settings.aiEnabled = true; },
      readSyntheticSource(input) {
        return input.tool === "minimax" ? readLocalIndex(input, { home, env: {} }) : { directories: [], rows: [] };
      },
    },
    async verify(page, url, fixture) {
      home = fixture.temporaryHome;
      const db = createMiniMaxIndex(home), calls = [];
      try {
        page.on("request", req => { if (req.url().endsWith("/api/command")) calls.push(req.postDataJSON()); });
        await page.goto(url + "/?lang=" + language);
        await page.locator(".sk-intake-open").first().click();
        const modal = page.locator(".sk-recent-intake");
        const button = key => modal.getByRole("button", { name: label(key), exact: true });
        const options = modal.locator(".sk-intake-tools");
        await options.locator("summary").click();
        for (const option of await options.locator("input").all()) if (await option.isChecked()) await option.uncheck();
        await options.getByRole("checkbox", { name: "MiniMax Code", exact: true }).check();
        const mode = options.locator("select");
        assert.equal(await mode.inputValue(), "track");
        await mode.selectOption("suggest");
        await button("授权自动研判").waitFor();
        await mode.selectOption("apply");
        await options.getByText(/fixture \/ offline/).waitFor();
        assert.ok(!calls.some(c => c.op === "intake.watch"));
        const quota = options.getByRole("spinbutton", { name: label("每天最多处理") });
        const unlimited = options.getByRole("checkbox", { name: label("不限制条数") });
        assert.equal(await quota.inputValue(), "12");
        for (const amount of ["0", "", "1.5", "-1"]) {
          await quota.fill(amount);
          assert.ok(await button("授权自动研判和写卡").isDisabled());
        }
        await quota.fill("36");
        assert.ok(!calls.some(c => c.op === "intake.watch"));
        await button("授权自动研判和写卡").click();
        await modal.locator(".sk-intake-status").getByText(label("高把握自动写卡")).waitFor();
        const grant = calls.find(c => c.op === "intake.watch").payload;
        assert.deepEqual(grant.automation, { mode: "apply", provider: "fixture", model: "offline", dailyLimit: 36, evidenceMode: "excerpts" });
        assert.deepEqual(grant.tools, ["minimax"]);
        const id = db.add(home, { title: "支付排查" });
        db.addTurn(id, { request: "请修复离线结算崩溃", reply: "已定位崩溃原因，下一步补充回归测试" });
        db.addTurn(id, { request: "继续", reply: "已补充离线结算测试，正在验证恢复流程" });
        await button("立即检查").click();
        await modal.locator(".sk-intake-status").filter({ hasText: /1\/36/ }).waitFor();
        await modal.locator(".sk-intake-status").filter({ hasText: /已建 1|1 created/ }).waitFor();
        assert.ok(fixture.readState().tasks.some(task => task.title === "修复离线结算崩溃"));
        await modal.locator(".sk-intake-log summary").click();
        await modal.locator(".sk-intake-log button").filter({ hasText: "修复离线结算崩溃" }).click();
        await page.locator(".sk-drawer").waitFor();
        await page.keyboard.press("Escape");
        await page.locator(".sk-drawer").waitFor({ state: "hidden" });
        await page.locator(".sk-intake-open").first().click();
        await options.locator("summary").click();
        assert.equal(await quota.inputValue(), "36");
        await unlimited.check();
        assert.ok(await quota.isDisabled());
        await button("保存每日额度").click();
        await modal.locator(".sk-intake-status").filter({ hasText: /今日处理 1 条，不限条数|Processed today 1 · No item limit/ }).waitFor();
        assert.equal(calls.filter(c => c.op === "intake.watch").at(-1).payload.automation.dailyLimit, 0);
        await options.locator("summary").click();
        assert.ok(await unlimited.isChecked());
        await mode.selectOption("track");
        await button("关闭 AI，仅保留跟踪").click();
        await modal.locator(".sk-intake-status").waitFor({state:"detached"});
        await modal.locator(".sk-intake-monitor").waitFor();
        assert.ok(!calls.some(c => c.op === "intake.create" || c.op === "transcript.apply"));
      } finally { db.close(); }
    },
  };
}
