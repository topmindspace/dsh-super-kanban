import assert from "node:assert/strict";
import path from "node:path";
import en from "../../locales/en.mjs";

// The normal API, picker, deduplication, write and undo all run. Only the
// external indexes are synthetic; they live under this fixture's own home.
export function recentIntakeFixture() {
  let folders;
  const at = Date.now() - 1000;
  return {
    extraTasks: 0,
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

export async function verifyRecentIntake(page, url, fixture, language) {
  const label = key => language === "en" ? en[key] : key;
  const calls = [];
  page.on("request", request => {
    if (request.url().endsWith("/api/command")) calls.push(request.postDataJSON());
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
  await button("勾选推荐").click();
  assert.equal(await checked.count(), 2);
  const bulk = modal.getByRole("combobox", { name: label("批量归入项目") });
  const labels = await bulk.locator("option").allTextContents();
  assert.notEqual(labels.at(-2), labels.at(-1));
  const projectId = before.projects[1].id;
  await bulk.selectOption(projectId);
  await search.fill("mobile");
  assert.equal(await rows.count(), 2);
  assert.equal(await checked.count(), 1);
  assert.ok((await submit.innerText()).includes("1"));
  await rows.first().getByRole("button").click();
  await rows.first().getByRole("textbox").fill("Update mobile help");
  await page.keyboard.press("Escape");
  await button("继续编辑").click();
  assert.equal(await search.inputValue(), "mobile");
  await modal.locator(".sk-modal-foot .sk-text").click();
  assert.equal(await checked.count(), 2);
  await page.setViewportSize({ width: 320, height: 680 });
  assert.equal(await rows.nth(1).getByRole("textbox").inputValue(), "Update mobile help");
  await modal.getByRole("checkbox", { name: /Fix layout.*2/ }).check();
  await rows.filter({ hasText: label("疑似重复") }).getByRole("button").click();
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
  await skipped.getByRole("button").click();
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
    ["intake.discover", "intake.create", "intake.discover", "intake.undo", "intake.discover",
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
