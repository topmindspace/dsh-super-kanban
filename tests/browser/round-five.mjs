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
  await form.getByText("目标与验收条件", { exact: true }).click();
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

export async function verifyQuickChatKeepsReference(page, fixture) {
  await sendBoardCommand(page, fixture, "task.create", { title: "另一个测试任务", status: "backlog", notes: "B-FIXTURE" });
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
  await page.getByRole("button", { name: /^待处理(?:\s*\d+)?$/ }).click();
  const rows = page.locator(".sk-task-row-main");
  await rows.first().waitFor();
  assert.equal(await rows.count(), 50);
  const seen = new Set(await rows.allTextContents());
  const next = page.getByRole("button", { name: "待处理下一页", exact: true });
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
