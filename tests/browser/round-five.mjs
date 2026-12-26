import assert from "node:assert/strict";

async function sendBoardCommand(page, fixture, op, payload) {
  const response = await page.request.post(fixture.url + "/super-kanban/api/command", {
    headers: { Origin: fixture.url }, data: { op, payload },
  });
  assert.ok(response.ok(), await response.text());
  return (await response.json()).data;
}

export async function verifyIdeaPromotionRebases(page, fixture) {
  const text = "两个窗口测试转任务";
  const idea = await sendBoardCommand(page, fixture, "idea.add", { text });
  const other = await sendBoardCommand(page, fixture, "idea.add", { text: "准备被修改的便签" });
  await page.goto(fixture.url);
  await page.locator(".sk-idea-trigger").click();
  const row = page.locator(".sk-idea-row").filter({ hasText: text });
  await row.getByRole("button", { name: "将灵感转为任务", exact: true }).click();
  const form = page.getByRole("dialog", { name: "将灵感转为任务", exact: true });
  const title = form.getByLabel("标题", { exact: true });
  const prefilled = form.locator("textarea[data-planning-field=notes]");
  await prefilled.waitFor();
  assert.equal(await prefilled.inputValue(), text, "show the note for review before creating a card");
  const criteria = form.locator('textarea[placeholder="写下可检查的结果或验证步骤"]');
  await title.fill("保留自定义标题");
  await criteria.fill("保留已填验收内容");
  const originalIdea = fixture.readState().ideas.find(({ id }) => id === idea.id);
  await sendBoardCommand(page, fixture, "idea.update", { id: idea.id, expectedUpdatedAt: originalIdea.updatedAt, pinned: true });
  const submit = form.getByRole("button", { name: "创建任务", exact: true });
  const firstAttempt = page.waitForResponse((response) =>
    response.url().endsWith("/super-kanban/api/command") && response.request().postDataJSON()?.op === "idea.promote");
  await submit.click();
  const firstResult = await firstAttempt;
  if (firstResult.status() === 409) {
    // The second window can win before the pull result gets here. The form must stay usable.
    await page.waitForFunction(() => [...document.querySelectorAll(".sk-modal-foot button")].some(
      (button) => button.textContent.trim() === "创建任务" && !button.disabled));
    assert.equal(await title.inputValue(), "保留自定义标题");
    assert.equal(await criteria.inputValue(), "保留已填验收内容");
    await submit.click();
  } else assert.ok(firstResult.ok());
  await form.waitFor({ state: "hidden" });
  const saved = fixture.readState();
  assert.equal(saved.tasks.filter((task) => task.title === "保留自定义标题").length, 1);
  assert.equal(saved.tasks.find((task) => task.title === "保留自定义标题").acceptanceCriteria, "保留已填验收内容");

  await page.locator(".sk-idea-row").filter({ hasText: "准备被修改的便签" })
    .getByRole("button", { name: "将灵感转为任务", exact: true }).click();
  const notes = form.locator("textarea[data-planning-field=notes]");
  await notes.fill("只留当前手写备注");
  const editTarget = saved.ideas.find(({ id }) => id === other.id);
  await sendBoardCommand(page, fixture, "idea.update", { id: other.id, expectedUpdatedAt: editTarget.updatedAt, text: "另一个窗口发来的新版便签" });
  await form.getByRole("alert").getByText(/便签正文已更新/).waitFor();
  assert.equal(await notes.inputValue(), "只留当前手写备注");
  assert.ok(await form.getByRole("button", { name: "创建任务", exact: true }).isDisabled());
  await form.getByRole("button", { name: "采用新版便签", exact: true }).click();
  assert.equal(await title.inputValue(), "另一个窗口发来的新版便签");
  assert.equal(await notes.inputValue(), "只留当前手写备注");
  await form.getByRole("button", { name: "创建任务", exact: true }).click();
  await form.waitFor({ state: "hidden" });
  const task = fixture.readState().tasks.find((task) => task.title === "另一个窗口发来的新版便签");
  assert.equal(task?.notes, "只留当前手写备注");
}

export async function verifyScopedChat(page, fixture) {
  const a = fixture.readState().projects[0];
  const b = await sendBoardCommand(page, fixture, "project.create", { name: "另一项目" });
  const requests = [];
  page.on("request", r => { if (r.url().endsWith("/api/chat")) requests.push(r.postDataJSON()); });
  await page.goto(fixture.url);
  const scope = page.getByLabel("按项目或工作区筛选", { exact: true });
  const chat = page.getByRole("dialog", { name: "快聊", exact: true });
  const button = name => chat.getByRole("button", { name, exact: true });
  const thread = chat.getByLabel("切换快聊");
  const open = () => page.getByRole("button", { name: "快聊", exact: true }).click();
  const input = chat.locator(".sk-chat-composer textarea");
  const send = async text => {
    await input.fill(text);
    await button("发送").click();
    await chat.locator(".sk-chat-turn:not(.is-live)").filter({ hasText: text }).waitFor();
  };
  await scope.selectOption(a.id);
  await open();
  await send("项目甲的私有问题");
  await chat.getByText("会带入 1 轮问答", { exact: true }).waitFor();
  await chat.getByText("保存到：" + a.name, { exact: true }).waitFor();
  await button("存为任务").click();
  await chat.getByText("已添加到「" + a.name + "」", { exact: true }).waitFor();
  await button("打开任务").click();
  const drawer = page.locator(".sk-drawer");
  await drawer.getByText("项目甲的私有问题", { exact: true }).first().waitFor();
  assert.equal(fixture.readState().tasks.find(task => task.title === "项目甲的私有问题")?.projectId, a.id);
  await drawer.getByRole("button", { name: "关闭任务详情", exact: true }).click();
  await scope.selectOption(b.id);
  await open();
  await chat.getByText("不带入之前的问答", { exact: true }).waitFor();
  assert.equal(await chat.locator(".sk-chat-turn").count(), 0);
  await send("项目乙的问题");
  assert.equal(requests[1].context, undefined);
  assert.ok(!JSON.stringify(requests[1]).includes("项目甲"));
  await input.fill("保留给乙的草稿");
  await thread.selectOption({ label: a.name });
  assert.equal(await input.inputValue(), "");
  await send("继续甲的问题");
  assert.deepEqual(requests[2].context.turns.map(turn => turn.input), ["项目甲的私有问题"]);
  await thread.selectOption({ label: b.name });
  assert.equal(await input.inputValue(), "保留给乙的草稿");
  await sendBoardCommand(page, fixture, "project.update", { id: a.id, patch: { archived: true } });
  await thread.selectOption({ label: a.name });
  const choose = chat.getByLabel("保存到项目", { exact: true });
  await choose.waitFor();
  assert.ok(await button("存为任务").isDisabled());
  await choose.selectOption({ label: b.name });
  await choose.selectOption({ label: "未归属" });
  assert.equal(await choose.inputValue(), "none");
  await choose.selectOption({ label: b.name });
  await Promise.all([page.waitForResponse(r => r.url().endsWith("/api/chat")), button("重新生成").click()]);
  await button("重新生成").waitFor();
  assert.equal(await choose.inputValue(), b.id);
  assert.deepEqual(requests[3], requests[2], "The save destination should not change the replay context");
  await button("存为任务").click();
  await chat.locator(".sk-chat-turn").last().getByRole("button", { name: "已保存" }).waitFor();
  await chat.locator(".sk-chat-turn").last().getByText("已添加到「" + b.name + "」", { exact: true }).waitFor();
  await chat.locator(".sk-chat-turn").first().getByText("已添加到「" + a.name + "」", { exact: true }).waitFor();
  assert.equal(fixture.readState().tasks.find(task => task.title === "继续甲的问题")?.projectId, b.id);
  await thread.selectOption({ label: "全局快聊" });
  assert.equal(await chat.locator(".sk-chat-turn").count(), 0);
  assert.equal(requests.length, 4);
}

export async function verifyQuickChatKeepsReference(page, fixture) {
  // Exercise attachment replacement within one thread. Cross-project isolation
  // is covered separately below.
  await sendBoardCommand(page, fixture, "task.create", { title: "另一个测试任务", status: "backlog",
    projectId: fixture.readState().projects[0].id, notes: "B-FIXTURE" });
  const requests = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/super-kanban/api/chat")) {
      requests.push(request.postDataJSON());
    }
  });
  await page.goto(fixture.url);
  const drawer = page.locator(".sk-drawer");
  const chat = page.getByRole("dialog", { name: "快聊", exact: true });
  const openChat = async (title) => {
    await page.locator(".sk-card").filter({ hasText: title }).locator(".sk-card-open").click();
    const direct = drawer.getByRole("button", { name: "就此任务快聊", exact: true });
    if (await direct.isVisible()) await direct.click();
    else {
      await drawer.getByRole("button", { name: "更多继续操作", exact: true }).click();
      await drawer.getByRole("menuitem", { name: "就此任务快聊", exact: true }).click();
    }
  };
  await openChat("验证交付");
  await chat.locator(".sk-chat-composer textarea").fill("这是给原任务的问题");
  await chat.getByRole("button", { name: "发送", exact: true }).click();
  await chat.getByRole("button", { name: "重新生成", exact: true }).waitFor();
  assert.equal(requests[0].reference.title, "验证交付");
  await chat.getByRole("button", { name: "关闭快聊", exact: true }).click();
  await drawer.getByRole("button", { name: "关闭任务详情", exact: true }).click();
  await openChat("另一个测试任务");
  const composer = chat.locator(".sk-chat-composer textarea");
  await composer.fill("我正在写新问题");
  await chat.getByRole("button", { name: "重新生成", exact: true }).click();
  await chat.getByRole("alert").getByText(/参考任务与原问题不一致/).waitFor();
  assert.equal(requests.length, 1, "Regenerate sent the old question with the new attachment");
  assert.equal(await composer.inputValue(), "我正在写新问题");
  await chat.getByRole("button", { name: "发送", exact: true }).click();
  await chat.locator(".sk-chat-turn:not(.is-live)").nth(1).waitFor();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].reference.title, "另一个测试任务");
}

export async function verifyBoundedAttention(page, fixture) {
  await page.goto(fixture.url);
  await page.getByRole("button", { name: /^等我处理(?:\s*\d+)?$/ }).click();
  const rows = page.locator(".sk-task-row-main");
  await rows.first().waitFor();
  assert.equal(await rows.count(), 50);
  const seen = new Set(await rows.allTextContents());
  const next = page.getByRole("button", { name: "等我处理下一页", exact: true });
  for (let i = 0; i < 7 && await next.isEnabled(); i++) {
    await next.click();
    const titles = await rows.allTextContents();
    assert.ok(titles.length <= 50);
    for (const title of titles) {
      assert.ok(!seen.has(title), "Paged attention rows repeated");
      seen.add(title);
    }
  }
  assert.ok(seen.size >= 300, "Did not reach all overdue fixture tasks");
}
