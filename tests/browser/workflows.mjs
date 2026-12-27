import assert from "node:assert/strict";

export async function verifyFirstUse(page, url) {
  const boardState = /\/super-kanban\/api\/state(?:\?.*)?$/;
  const firstResponse = Promise.withResolvers();
  let phase = "offline";
  const simulateLoadFailure = async (route) => {
    if (phase === "ready") return route.continue();
    if (phase === "incomplete") return route.fulfill({ json: { ok: true } });
    await firstResponse.promise;
    return route.abort("failed");
  };
  await page.route(boardState, simulateLoadFailure);
  await page.setViewportSize({ width: 320, height: 630 });
  await page.goto(url + "/?lang=en");
  try {
    await page.locator(".sk-skeleton-narrow").waitFor();
    await page.keyboard.press("n");
  } finally { firstResponse.resolve(); }
  await page.getByText("Could not load board", { exact: true }).waitFor();
  await page.getByRole("alert").filter({ hasText: "Could not connect to the board. Try again." }).waitFor();
  phase = "incomplete";
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "The board response is missing its task list. Try again." }).waitFor();
  phase = "ready";
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await page.unroute(boardState, simulateLoadFailure);
  const start = page.locator(".sk-start-card");
  const heading = start.getByRole("heading", { name: "No tasks yet" });
  await heading.waitFor();
  if (!await heading.evaluate(el => el === document.activeElement)) throw new Error("Focus did not land on the recovered board");
  if (await page.getByRole("dialog").count()) throw new Error("A shortcut from the loading screen opened a dialog after recovery");
  const scan = start.getByRole("button", { name: "Scan recent sessions" });
  assert.equal(await scan.count(), 0, "batch scanning is disclosed separately from the first task");
  assert.equal(await page.locator(".sk-header-v3 .sk-btn-primary-v3, .sk-start-card .primary").count(), 1);
  assert.equal(await page.locator(".sk-search-v3, .sk-slimbar .sk-view-picker").count(), 0);
  await start.getByRole("button", { name: "Add your first task" }).waitFor();
  await page.keyboard.press("/");
  assert.equal(await page.locator(".sk-filter-popover,.sk-search-v3").count(), 0, "no hidden filter shortcuts on a new board");
  for (const width of [320, 390, 1320]) {
    await page.setViewportSize({ width, height: 630 });
    if (!await start.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return el.scrollWidth <= el.clientWidth + 1 && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
    })) throw new Error("First-use actions overflow at " + width);
  }
  await start.locator(".sk-start-scan summary").click();
  await start.getByText(/may automatically create or update tasks/).waitFor();
  await scan.click();
  await start.getByText("This scan found no sessions to turn into tasks.").waitFor();
  await page.goto(url);
  await start.getByRole("heading", { name: "看板还没有任务" }).waitFor();
  await page.setViewportSize({ width: 360, height: 680 });
  await start.getByRole("button", { name: "写下第一件事", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新建任务" });
  const field = dialog.getByLabel("标题", { exact: true });
  await field.waitFor();
  await page.waitForFunction(() => document.activeElement?.matches("[data-sk-initial-focus]"));
  assert.equal(await dialog.locator(".sk-new-extras[open]").count(), 0);
  assert.equal(await dialog.getByLabel("项目", { exact: true }).count(), 0, "no one-option project picker on an empty board");
  assert.ok(await dialog.getByRole("button", { name: "明天" }).evaluate(el => {
    const bounds = el.getBoundingClientRect(), body = el.closest(".sk-modal-body").getBoundingClientRect();
    return bounds.bottom <= body.bottom + 1 && bounds.left >= 0 && bounds.right <= innerWidth;
  }));
  await field.fill("开始使用看板");
  await field.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
  assert.equal(await dialog.isVisible(), true);
  const tomorrow = dialog.getByRole("button", { name: "明天", exact: true });
  await tomorrow.click();
  assert.equal(await tomorrow.getAttribute("aria-pressed"), "true");
  await dialog.getByRole("button", { name: "创建任务", exact: true }).click();
  await page.locator(".sk-card").getByText("开始使用看板", { exact: true }).waitFor();
  await start.waitFor({ state: "hidden" });
  await page.locator(".sk-card-open:focus").waitFor();
  await page.locator(".sk-toast").getByRole("button", { name: "打开任务" }).click();
  await page.locator(".sk-drawer").getByRole("heading", { name: "开始使用看板", exact: true }).waitFor();
}

async function verifyContinuation(page, drawer) {
  const viewport = page.viewportSize();
  const commandRoute = "**/super-kanban/api/command";
  const response = Promise.withResolvers();
  const fakePolish = async (route) => {
    if (route.request().postDataJSON()?.op !== "task.polishPrompt") return route.continue();
    await response.promise;
    await route.fulfill({ status: 200, json: { ok: true, data: { polished: true, prompt: "核对原始报告并逐项汇报。" } } });
  };
  await page.route(commandRoute, fakePolish);
  try {
    await page.setViewportSize({ width: 360, height: 660 });
    const acceptance = drawer.getByRole("region", { name: "交付与验收" });
    const confirm = drawer.getByRole("button", { name: "确认验收", exact: true });
    if (!await acceptance.getByText("核对交付报告", { exact: true }).isVisible() ||
        !await acceptance.getByText("report.md", { exact: true }).isVisible() ||
        !await confirm.evaluate((el) => el.matches(".sk-drawer-foot .primary") && el.getBoundingClientRect().bottom <= innerHeight)) {
      throw new Error("Delivery, acceptance criteria and the primary action must be visible on a narrow screen");
    }
    const trigger = drawer.getByRole("button", { name: "起草检查清单" });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "继续此任务" });
    const draft = dialog.getByRole("textbox", { name: "继续任务的提示词" });
    await page.waitForFunction(() => document.querySelector(".sk-continue-textarea")?.value.includes("核对交付报告"));
    const options = dialog.locator(".sk-continue-options");
    if (await options.evaluate((el) => el.open)) throw new Error("A known destination should keep continuation options collapsed");
    await draft.fill("手动补充验收要求");
    await options.locator("summary").click();
    await options.getByRole("button", { name: "整理交接", exact: true }).click();
    if (await draft.inputValue() !== "手动补充验收要求") throw new Error("Changing the purpose lost the edited draft");
    const polish = dialog.getByRole("button", { name: "AI 润色", exact: true });
    await polish.click();
    await dialog.getByRole("button", { name: "润色中…" }).waitFor();
    await draft.fill("我刚补充的新验收要求");
    response.resolve();
    const preview = dialog.getByRole("textbox", { name: "AI 润色稿" });
    await preview.waitFor();
    if (await draft.inputValue() !== "我刚补充的新验收要求") throw new Error("AI replaced newer edits");
    await dialog.getByRole("button", { name: "查看润色稿" }).click();
    if (!await preview.evaluate((el) => el === document.activeElement)) throw new Error("Review did not focus the proposal");
    await dialog.getByRole("button", { name: "使用润色稿" }).click();
    if (await draft.inputValue() !== "核对原始报告并逐项汇报。") throw new Error("AI proposal was not applied");
    await dialog.getByRole("button", { name: "撤销替换" }).click();
    if (await draft.inputValue() !== "我刚补充的新验收要求") throw new Error("Undo lost the edited draft");
    await dialog.getByRole("button", { name: "恢复模板" }).click();
    await page.waitForFunction(() => document.querySelector(".sk-continue-textarea")?.value.includes("核对交付报告"));
    if (!await dialog.evaluate((el) => {
      const body = el.querySelector(".sk-modal-body");
      const foot = el.querySelector(".sk-modal-foot").getBoundingClientRect();
      return body.scrollWidth <= body.clientWidth + 1 && foot.bottom <= innerHeight;
    })) throw new Error("Continuation dialog overflows the narrow viewport");
    // Restoring the template leaves the edited prompt in Undo.
    await page.keyboard.press("Escape");
    const keep = dialog.getByRole("button", { name: "继续编辑", exact: true });
    if (!await keep.evaluate((el) => el === document.activeElement)) throw new Error("Discard did not default to keeping the editable draft");
    await dialog.getByRole("button", { name: "确认放弃草稿", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    if (!await trigger.evaluate((el) => el === document.activeElement)) throw new Error("Continuation dialog lost focus on close");
  } finally {
    response.resolve();
    await page.unroute(commandRoute, fakePolish);
    await page.setViewportSize(viewport);
  }
}

async function verifyNavigation(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const search = page.getByRole("textbox", { name: "搜索任务、会话或标签" });
  const deliveryCard = page.locator('.sk-card[data-task-id="t_delivery"]');
  await deliveryCard.waitFor();
  await button("筛选任务").click();
  const filterPanel = page.getByRole("group", { name: "筛选条件" });
  const tags = filterPanel.getByRole("combobox", { name: "按标签筛选" });
  await tags.selectOption("tag-48");
  await deliveryCard.waitFor({ state: "hidden" });
  await filterPanel.getByRole("button", { name: "清空筛选", exact: true }).click();
  await filterPanel.getByRole("button", { name: "完成", exact: true }).click();
  await deliveryCard.waitFor();
  await search.fill("示例待办");
  await deliveryCard.waitFor({ state: "hidden" });
  const scope = page.getByRole("combobox", { name: "按项目或工作区筛选" });
  await scope.selectOption({ label: "测试项目" });
  if (await search.inputValue() !== "示例待办") throw new Error("Switching scope lost the search");
  await scope.selectOption("");

  const viewport = page.viewportSize();
  try {
    for (const width of [320, 390, 700, 900]) {
      await page.setViewportSize({ width, height: 630 });
      await button("项目").waitFor();
      await page.getByRole("combobox", { name: "更多视图" }).waitFor();
      await button("今日").waitFor();
      const filter = button(width < 700 ? "搜索与筛选任务" : "筛选任务");
      await filter.click();
      const panel = page.getByRole("group", { name: "筛选条件" });
      if (!await panel.evaluate((el) => {
        const box = el.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
      })) throw new Error("Filter controls extend beyond the viewport at " + width);
      await panel.getByRole("button", { name: "完成", exact: true }).click();
    }
    await page.setViewportSize({ width: 390, height: 720 });
    await button("更多看板操作").click();
    await page.getByRole("menuitem", { name: "选择模型" }).click();
    const model = page.getByRole("dialog", { name: "选择模型" });
    await model.waitFor();
    await page.keyboard.press("Escape");
    await model.waitFor({ state: "hidden" });
    if (!await button("更多看板操作").evaluate((el) => el === document.activeElement)) throw new Error("Model picker lost its menu trigger");
    await page.getByRole("tab", { selected: true, name: /^待办/ }).waitFor();
  } finally { await page.setViewportSize(viewport); }
  await button("清除搜索").click();
  try {
    await page.setViewportSize({ width: 390, height: 720 });
    await page.getByRole("tab", { selected: true, name: /^进行中/ }).waitFor();
    await deliveryCard.locator(".sk-card-open").click();
    const drawer = page.locator(".sk-drawer");
    await drawer.getByText("核对交付报告", { exact: true }).waitFor();
    if (await drawer.locator(".sk-drawer-pager button:enabled").count()) throw new Error("Drawer navigation escaped the active status tab");
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden" });
  } finally { await page.setViewportSize(viewport); }

  await button("在「待办」新建任务").click();
  const title = page.getByRole("textbox", { name: "在「待办」快速新建任务" });
  await title.fill("保留快建标题");
  await button("完整表单").click();
  const form = page.getByRole("dialog", { name: "新建任务" });
  if (await form.getByLabel("标题", { exact: true }).inputValue() !== "保留快建标题") throw new Error("Quick add lost its title");
  await form.getByRole("button", { name: "取消" }).click();
  if (await title.inputValue() !== "保留快建标题") throw new Error("Cancelling the form lost the quick draft");
  await title.press("Enter");
  await page.waitForFunction(() => document.querySelector(".sk-col-quickadd input")?.value === "");
  if (!await title.evaluate((el) => el === document.activeElement)) throw new Error("Quick add lost focus after saving");
  await page.keyboard.type("Next task");
  if (await title.inputValue() !== "Next task") throw new Error("Could not type the next title without clicking");
  await page.locator(".sk-col-quickadd").getByRole("button", { name: "取消" }).click();

  await page.locator("[data-sk-board-views] select").selectOption("list");
  const review = page.getByRole("checkbox", { name: /仅显示待确认/ });
  await review.check();
  const rows = page.locator(".sk-task-row-main");
  for (const group of ["平铺", "按工作区", "按到期日"]) {
    await button(group).click();
    if (await rows.count() !== 1) throw new Error("The review filter changed when switching to " + group);
    await rows.click();
    const drawer = page.locator(".sk-drawer");
    await drawer.getByText("核对交付报告", { exact: true }).waitFor();
    if (await drawer.locator(".sk-drawer-pager button:enabled").count()) throw new Error("Drawer navigation escaped the filtered list");
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden" });
  }
  await button("更多看板操作").click();
  await page.getByRole("menuitem", { name: "维护与备份" }).click();
  await button("返回列表").click();
  if (!await review.isChecked() || await button("按到期日").getAttribute("aria-pressed") !== "true" || await rows.count() !== 1)
    throw new Error("Returning from maintenance lost the list filter or grouping");
  await button("任务").click();
}

// This function runs against a disposable fixture. Keep selectors on the user-facing controls.
export async function verifyBoard(page) {
  await verifyNavigation(page);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const trigger = page.locator(".sk-idea-trigger");
  await trigger.waitFor();
  if (!(await trigger.getAttribute("aria-label"))?.startsWith("灵感便签")) throw new Error("Missing Idea pad label");
  await trigger.focus();
  await page.keyboard.press("i");
  const pad = page.locator(".sk-idea-pad");
  const compose = pad.getByRole("textbox", { name: "记一条灵感" });
  await compose.fill("验证便签转任务");
  await compose.press("Enter");
  await pad.getByRole("button", { name: "将灵感转为任务" }).click();
  const create = page.getByRole("dialog", { name: "将灵感转为任务" });
  if (await create.getByLabel("标题", { exact: true }).inputValue() !== "验证便签转任务") throw new Error("Missing idea title");
  await create.getByRole("button", { name: /^创建(任务)?$/ }).click();
  await pad.getByRole("button", { name: /查看已完成/ }).click();
  await pad.getByRole("button", { name: "清空已完成灵感" }).click();

  const second = await page.context().newPage();
  try {
    await second.goto(page.url());
    await second.locator(".sk-idea-trigger").click();
    const other = second.locator(".sk-idea-pad");
    await other.locator("textarea").fill("另一窗口的便签");
    await other.locator("textarea").press("Enter");
    await other.locator(".sk-idea-row").filter({ hasText: "另一窗口的便签" }).getByRole("button", { name: "勾选为已完成" }).click();
    await other.locator(".sk-idea-row").filter({ hasText: "另一窗口的便签" }).waitFor({ state: "hidden" });
    await pad.getByRole("button", { name: "确认清理（1）" }).click();
    await pad.locator(".sk-idea-row.is-done").filter({ hasText: "另一窗口的便签" }).waitFor();
    await pad.locator(".sk-idea-row").filter({ hasText: "验证便签转任务" }).waitFor({ state: "hidden" });
    await compose.fill("双窗口编辑");
    await compose.press("Enter");
    await pad.getByRole("button", { name: "双窗口编辑", exact: true }).click();
    const edit = pad.getByRole("textbox", { name: "编辑灵感" });
    await edit.fill("本窗口草稿");
    await other.getByRole("button", { name: "双窗口编辑", exact: true }).click();
    await other.getByRole("textbox", { name: "编辑灵感" }).fill("另一窗口的新文本");
    await other.getByRole("button", { name: "保存", exact: true }).click();
    await other.getByRole("button", { name: "另一窗口的新文本", exact: true }).waitFor();
    // Force a server conflict if the first window has not polled yet.
    if (await pad.getByRole("button", { name: "保存", exact: true }).isEnabled()) await edit.press("Enter");
    await pad.getByText("另一窗口的新文本", { exact: true }).waitFor();
    if (await edit.inputValue() !== "本窗口草稿") throw new Error("Idea draft was overwritten");
    await pad.getByRole("button", { name: "保留我的修改" }).click();
    await edit.press("Enter");
    await pad.getByRole("button", { name: "本窗口草稿", exact: true }).waitFor();

    await pad.getByRole("button", { name: "本窗口草稿", exact: true }).click();
    await edit.fill("重建便签草稿");
    await edit.press("Escape");
    const keep = pad.getByRole("button", { name: "继续编辑" });
    if (!await keep.evaluate((el) => el === document.activeElement)) throw new Error("Discard must default to keeping the idea draft");
    await page.keyboard.press("Escape");
    if (await edit.inputValue() !== "重建便签草稿" || !await edit.evaluate(el => el === document.activeElement)) throw new Error("Lost idea draft on Escape");
    await pad.getByRole("button", { name: "关闭", exact: true }).click();
    await keep.click();
    const targetRow = other.locator(".sk-idea-row").filter({ hasText: "本窗口草稿" });
    await targetRow.getByRole("button", { name: "删除灵感" }).click();
    await targetRow.getByRole("button", { name: "确认删除" }).click();
    await other.getByRole("button", { name: "本窗口草稿", exact: true }).waitFor({ state: "hidden" });
    // Enter would submit the draft if the deletion arrived between the check and the key press.
    await page.bringToFront();
    const saveAsNew = pad.getByRole("button", { name: "存为新便签", exact: true });
    await saveAsNew.waitFor({ state: "visible" });
    assert.equal(await edit.inputValue(), "重建便签草稿", "Lost idea draft after deletion in the other window");
    await saveAsNew.click();
    const rebuilt = pad.getByRole("button", { name: "重建便签草稿", exact: true });
    await rebuilt.waitFor();
    assert.equal(await rebuilt.count(), 1, "Expected exactly one rebuilt idea");
    await rebuilt.click();
    await edit.fill("放弃这段编辑");
    await pad.getByRole("button", { name: "取消", exact: true }).click();
    await pad.getByRole("button", { name: "确认放弃草稿", exact: true }).click();
    await pad.getByRole("button", { name: "重建便签草稿", exact: true }).waitFor();
  } finally { await second.close(); }
  await page.keyboard.press("Escape");
  if (!await page.locator(".sk-idea-trigger").evaluate((el) => el === document.activeElement)) throw new Error("Lost dialog focus");
  await page.locator('.sk-card[data-task-id="t_delivery"] .sk-card-open').click();
  const drawer = page.locator(".sk-drawer");
  await drawer.getByText("核对交付报告", { exact: true }).waitFor();
  await drawer.getByText("report.md", { exact: true }).first().waitFor();
  await verifyContinuation(page, drawer);
  await drawer.getByRole("button", { name: "确认验收", exact: true }).click();
  const accepted = drawer.getByRole("button", { name: "已人工验收" });
  await accepted.waitFor();
  if (!await accepted.evaluate((el) => document.activeElement === el)) throw new Error("Acceptance lost keyboard focus");
  await page.keyboard.press("Escape");
  const delivery = page.locator('.sk-card[data-task-id="t_delivery"]');
  await page.locator('.sk-card.is-done[data-task-id="t_delivery"]').waitFor();
  const commandRoute = "**/super-kanban/api/command";
  const updateBeforeMove = async (route) => {
    const body = route.request().postDataJSON();
    if (body?.op !== "task.move") return route.continue();
    if (!body.payload.expectedUpdatedAt) throw new Error("Drag did not send the card revision");
    const origin = new URL(page.url()).origin;
    const update = await page.request.post(origin + "/super-kanban/api/command", {
      headers: { Origin: origin },
      data: { op: "task.update", payload: { id: body.payload.id, patch: { status: "in_progress" } } },
    });
    if (!update.ok()) throw new Error("Concurrent card update failed");
    await route.continue();
  };
  await page.route(commandRoute, updateBeforeMove);
  try {
    const blocked = page.locator(".sk-col").filter({ has: page.getByRole("button", { name: "在「受阻」新建任务" }) });
    await delivery.dragTo(blocked.locator(".sk-col-head"));
    await page.getByText(/移动失败.*任务已更新/).waitFor();
    await page.locator('.sk-card.is-in_progress[data-task-id="t_delivery"]').waitFor();
  } finally { await page.unroute(commandRoute, updateBeforeMove); }
  await page.getByRole("combobox", { name: "按项目或工作区筛选" }).selectOption({ label: "测试项目" });
  await page.setViewportSize({ width: 405, height: 780 });
  await button("更多看板操作").click();
  await page.getByRole("menuitem", { name: "选择模型" }).waitFor();
  await page.keyboard.press("Escape");
  await button("查看本地会话").first().click();
  const sources = page.locator(".sk-source-modal");
  const row = sources.locator(".sk-source-row").filter({ hasText: "回归会话" });
  await row.waitFor();
  const requestedPages = [];
  const failFirstSearch = async (route) => {
    const request = route.request();
    const body = request.method() === "POST" && request.postDataJSON();
    if (body?.op === "source.list") {
      requestedPages.push(body.payload);
      if (requestedPages.length === 1) {
        await route.fulfill({ status: 409, json: { ok: false, error: "busy", message: "会话列表已变化，请重新查看此页" } });
        return;
      }
    }
    await route.continue();
  };
  await page.route("**/super-kanban/api/command", failFirstSearch);
  try {
    const search = sources.getByRole("searchbox", { name: "搜索会话", exact: true });
    await search.fill("回归");
    await search.press("Enter");
    await sources.getByRole("alert").getByText("会话列表已变化，请重新查看此页").waitFor();
    for (const name of ["建为待办", "关联已有任务", "忽略"]) {
      const oldAction = row.getByRole("button", { name, exact: true });
      if (await oldAction.count() && await oldAction.isEnabled()) {
        throw new Error("Old source row remains actionable after a failed search: " + name);
      }
    }
    if (await search.inputValue() !== "回归") throw new Error("Failed search lost its query");
    const retried = page.waitForResponse((response) => response.ok() && response.url().endsWith("/command") &&
      response.request().method() === "POST" && response.request().postDataJSON()?.op === "source.list");
    await sources.getByRole("button", { name: "重试读取" }).click();
    await retried;
    if (requestedPages.length !== 2 || requestedPages[1].query !== "回归" ||
        JSON.stringify(requestedPages[0]) !== JSON.stringify(requestedPages[1])) {
      throw new Error("Retry did not preserve the submitted search");
    }
    await row.getByRole("button", { name: "关联已有任务" }).waitFor();
  } finally { await page.unroute("**/super-kanban/api/command", failFirstSearch); }

  await row.getByRole("button", { name: "关联已有任务" }).click();
  const taskSearch = row.getByRole("searchbox", { name: "搜索可关联的任务" });
  const focused = (locator) => locator.evaluate((el) => document.activeElement === el);
  if (!await focused(taskSearch)) throw new Error("Task search did not receive keyboard focus");
  await row.getByRole("button", { name: "取消", exact: true }).click();
  const link = row.getByRole("button", { name: "关联已有任务" });
  if (!await focused(link)) throw new Error("Cancel did not restore focus to the link action");
  await link.click();
  const taskSelect = row.getByLabel("选择已有任务");
  if (await taskSelect.locator("option").count() > 51) throw new Error("Unbounded task picker");
  await taskSearch.fill("验证交付");
  if (await taskSelect.locator("option").count() !== 2) throw new Error("Task search did not filter options");
  await taskSelect.selectOption("t_delivery");
  await row.getByRole("button", { name: "确认关联" }).click();
  await row.getByRole("button", { name: "查看任务：验证交付" }).waitFor();
  if (!await sources.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.left >= 0 && r.right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1;
  })) throw new Error("Source dialog overflows at 405px");

  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "展开项目概览" }).click();
  const activity = page.getByRole("region", { name: "可加入看板的会话" });
  await activity.getByText("近期没有可加入的会话。", { exact: true }).waitFor();
  if (await activity.getByText("回归会话", { exact: true }).count()) throw new Error("Already linked session is still offered");
  await button("查看本地会话").click();
  await row.getByRole("button", { name: "查看任务：验证交付", exact: true }).click();
  await drawer.getByRole("heading", { name: "验证交付" }).waitFor();
  await page.keyboard.press("Escape");
  await button("更多看板操作").click();
  await page.getByRole("menuitem", { name: "维护与备份" }).click();
  const input = page.getByLabel("选择文件并预览");
  // Exercise the same export users keep, rather than recreating the file from an API response.
  const downloadReady = page.waitForEvent("download");
  await button("只导出记录 · 明文，不含文件").click();
  const download = await downloadReady;
  if (!download.suggestedFilename().endsWith(".json")) throw new Error("Board backup is missing its JSON filename");
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const snapshot = Buffer.concat(chunks).toString("utf8");
  const upload = (name, contents) => input.setInputFiles(
    { name, mimeType: "application/json", buffer: Buffer.from(contents) }, { timeout: 45000 });
  await button("从备份恢复").click();
  await upload("board-test.json", snapshot);
  const confirm = button("确认恢复");
  await confirm.waitFor();
  await upload("broken.json", "{");
  await page.getByRole("alert").getByText("备份文件不是有效的 JSON").waitFor();
  await confirm.waitFor({ state: "hidden" });
  await upload("board-test.json", snapshot);
  await confirm.waitFor();
  const createTask = await page.evaluate(async () => {
    const result = await fetch("/super-kanban/api/command", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op: "task.create", payload: { title: "预览后的新任务" } }),
    });
    return result.ok;
  });
  if (!createTask) throw new Error("Could not mutate board after backup preview");
  await confirm.click();
  await page.getByText("看板已变化，已刷新预览，请再次确认", { exact: true }).waitFor();
  await confirm.click();
  await page.getByText("备份已恢复，已保留恢复前的快照", { exact: true }).waitFor();

  // A real exported document over both old limits (15 MiB picker / 16 MiB command),
  // without making the test fixture render thousands of cards. Whitespace is valid JSON.
  const large = JSON.parse(snapshot);
  const marker = "已核对大文件恢复后的备注";
  large.state.tasks.find((task) => task.id === "t_delivery").notes = marker;
  const expectBackupResponse = (op) => page.waitForResponse((response) =>
    response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/backup/" + op),
    { timeout: 45000 });
  // Observe both promises immediately so a failed upload is reported before
  // context teardown rejects the outstanding response waiter.
  const [largePreview] = await Promise.all([
    expectBackupResponse("preview"),
    upload("board-large.json", " ".repeat(16 * 1024 * 1024) + JSON.stringify(large)),
  ]);
  if (!largePreview.ok()) throw new Error("Large backup preview failed: " + largePreview.status());
  const [largeRestore] = await Promise.all([expectBackupResponse("restore"), confirm.click()]);
  if (!largeRestore.ok()) throw new Error("Large backup confirmation failed: " + largeRestore.status());
  const persistedNotes = await page.evaluate(async () => {
    const board = await (await fetch("/super-kanban/api/state")).json();
    return board.tasks.find((task) => task.id === "t_delivery")?.notes;
  });
  if (persistedNotes !== marker) throw new Error("Large backup lost the card edit during restore");

  // Prepare a legitimate changed relationship after the old parent was deleted.
  // The restore itself is the user-visible recovery action in the narrow viewport.
  const ids = await page.evaluate(async () => {
    async function command(op, payload) {
      const response = await fetch("/super-kanban/api/command", { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op, payload }) });
      const body = await response.json();
      if (!response.ok) throw new Error(op + ": " + body.message);
      return body.data;
    }
    const old = await command("task.create", { title: "供恢复的旧父卡" });
    const current = await command("task.create", { title: "保留的新父卡" });
    const child = await command("task.create", { title: "已重新归属的子卡" });
    await command("task.relate", { id: child.id, type: "parent", taskId: old.id });
    await command("task.delete", { id: old.id });
    await command("task.relate", { id: child.id, type: "parent", taskId: current.id });
    return { old: old.id, current: current.id, child: child.id };
  });
  const restoredCard = page.waitForResponse((response) => response.request().method() === "POST" &&
    new URL(response.url()).pathname.endsWith("/command") &&
    response.request().postDataJSON()?.op === "task.restoreReviewed");
  const recoveryRow = page.locator(".sk-management-row").filter({ hasText: "供恢复的旧父卡" });
  await recoveryRow.getByRole("button", { name: "恢复", exact: true }).click();
  const response = await restoredCard;
  if (!response.ok() || (await response.json()).data.skippedRelations !== 1) {
    throw new Error("Recovering the card did not report its superseded relationship");
  }
  await page.getByText("已恢复任务，1 条关系因冲突或目标不存在而跳过。", { exact: true }).waitFor();
  const retained = await page.evaluate(async ({ old, current, child }) => {
    const { tasks } = await (await fetch("/super-kanban/api/state")).json();
    const links = tasks.find((task) => task.id === child)?.relations || [];
    return tasks.some((task) => task.id === old) && links.some((link) => link.type === "parent" && link.taskId === current) &&
      links.every((link) => link.type !== "parent" || link.taskId !== old);
  }, ids);
  if (!retained) throw new Error("Recovering the old parent replaced the child's newer parent");
}
