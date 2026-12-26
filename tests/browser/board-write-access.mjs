import assert from "node:assert/strict";

export async function verifyBoardWriteAccess(page, url) {
  const writes = [];
  let writable = true;
  // Change only the advertised capability. A write would actually succeed, so
  // this catches requests that slipped past disabled controls or keyboard paths.
  await page.route("**/super-kanban/api/state*", async route => {
    const response = await page.request.get(route.request().url());
    const data = await response.json();
    data.storage.writable = writable;
    await route.fulfill({ json: data });
  });
  await page.request.post(url + "/super-kanban/api/command", {
    headers: { Origin: url }, data: { op: "idea.add", payload: { text: "只读前的便签" } },
  });
  page.on("request", request => {
    if (request.url().endsWith("/api/command") && request.method() === "POST") writes.push(request.postDataJSON().op);
  });
  await page.goto(url);
  const button = (root, name) => root.getByRole("button", { name, exact: true });
  const dialog = name => page.getByRole("dialog", { name, exact: true });
  const setWritable = async value => {
    writable = value;
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.locator(".sk-board-notice").filter({ hasText: "看板存储暂不可写" }).waitFor({ state: writable ? "hidden" : "visible" });
  };
  await page.locator(".sk-col-add").first().click();
  const column = page.locator(".sk-col-quickadd");
  const title = column.locator("input");
  await title.fill("未提交标题");
  await setWritable(false);
  assert.equal(await page.locator(".sk-col-add:enabled,.sk-btn-primary-v3:enabled").count(), 0);
  assert.ok(await button(column, "添加").isDisabled());
  assert.ok(await page.locator(".sk-scan-button").isDisabled(), "a scan could also create cards");
  await title.press("Enter");
  assert.equal(await title.inputValue(), "未提交标题");
  await title.blur();
  await page.keyboard.press("n");
  assert.equal(await dialog("新建任务").count(), 0);
  await setWritable(true);
  assert.equal(await title.inputValue(), "未提交标题");
  await page.locator(".sk-idea-trigger").click();
  await button(page, "将灵感转为任务").click();
  const form = dialog("将灵感转为任务");
  const ideaTitle = form.getByLabel("标题", { exact: true });
  await ideaTitle.fill("便签编辑保留");
  await setWritable(false);
  await ideaTitle.press("Control+Enter");
  assert.ok(await button(form, "创建任务").isDisabled());
  await button(form, "复制完整草稿").waitFor();
  await setWritable(true);
  assert.equal(await ideaTitle.inputValue(), "便签编辑保留");
  await button(form, "取消").click();
  await button(form, "确认放弃草稿").click();
  await page.keyboard.press("Escape");
  await button(page, "快聊").click();
  const chat = dialog("快聊");
  await chat.locator(".sk-chat-composer textarea").fill("离线问答");
  await button(chat, "发送").click();
  await button(chat, "存为任务").waitFor();
  await setWritable(false);
  assert.ok(await button(chat, "存为任务").isDisabled());
  await setWritable(true);
  await button(chat, "关闭快聊").click();
  if (await button(page, "设置").isVisible()) await button(page, "设置").click();
  else {
    await button(page, "更多看板操作").click();
    await page.getByRole("menuitem", { name: "设置", exact: true }).click();
  }
  const settings = dialog("看板设置");
  const auto = settings.getByRole("switch", { name: "自动扫描", exact: true });
  await auto.click();
  const edited = await auto.getAttribute("aria-checked");
  await setWritable(false);
  assert.ok(await button(settings, "保存设置").isDisabled());
  await button(settings, "取消").click();
  assert.ok(await button(dialog("有未保存的设置"), "保存并关闭").isDisabled());
  await button(dialog("有未保存的设置"), "继续编辑").click();
  await setWritable(true);
  assert.equal(await auto.getAttribute("aria-checked"), edited);
  assert.ok(await button(settings, "保存设置").isEnabled());
  await auto.click();
  await button(settings, "取消").click();
  assert.deepEqual(writes, []);
  await title.press("Enter");
  await page.locator(".sk-card").filter({ hasText: "未提交标题" }).waitFor();
  assert.deepEqual(writes, ["task.create"]);
}
