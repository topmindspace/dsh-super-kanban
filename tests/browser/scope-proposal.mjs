import assert from "node:assert/strict";
import { proposalKey, currentAcceptanceReceipt } from "../../server/acceptance.mjs";

export const scopeFixture = {
  extraTasks: 0, linkedContinuation: true,
  prepareState({ tasks: [task] }) {
    const at = task.updatedAt;
    const proposal = { sessionId: task.primarySessionId, seq: 14, engine: "llm", title: "申请展位",
      goal: "完成展位申请", nextSteps: ["邮寄资料"], subtasks: ["核对材料"] };
    Object.assign(task, { title: "登录修复", status: "done", completionBasis: "user", acceptedAt: at,
      createdAt: at, attention: null, lockedFields: ["status"], goal: { text: "登录修复", status: "done", source: "task" },
      history: [{ kind: "status", by: "user", action: "accept", at, to: "done" }],
      scopeProposal: { id: proposalKey(proposal), ...proposal } });
  },
};

export async function verifyScopeProposal(page, url, fixture, action) {
  const [choice, confirm] = { create: ["另建任务", "确认另建"], reopen: ["重开原任务", "确认重开"],
    ignore: ["忽略提案", "确认忽略"] }[action];
  if (action === "reopen") await page.setViewportSize({ width: 390, height: 780 });
  await page.goto(url);
  const card = page.locator('article[data-task-id="t_delivery"]');
  const collapsed = page.getByRole("button", { name: /^展开已完成 \d+ 项$/ });
  await card.or(collapsed).first().waitFor();
  if (await collapsed.isVisible()) await collapsed.click();
  await card.getByText(/新范围待核对/).first().waitFor();
  if (action === "ignore") {
    await page.locator("[data-sk-view=today]").click();
    const row = page.locator('.sk-today-row[data-task-id="t_delivery"]').first();
    await row.waitFor();
    assert.match(await row.innerText(), /原范围已验收/);
    assert.match(await row.innerText(), /新范围待核对/);
    await row.click();
  } else {
    if (action === "create") {
      await page.locator("[data-sk-view=projects]").click();
      await page.getByRole("button", { name: "查看项目看板 测试项目", exact: true }).click();
      await page.getByRole("button", { name: "项目复盘", exact: true }).click();
      const review = page.locator(".sk-retro");
      await review.getByText(/新范围待核对/).first().waitFor();
      assert.match(await review.innerText(), /原范围已验收/);
      const original = review.locator(".sk-retro-key li").filter({ hasText: "登录修复" });
      assert.equal(await review.locator(".sk-retro-checks").evaluate(node => node.open), false);
      await original.getByText(/新范围待核对.*原范围已验收/).waitFor();
      await original.locator(".sk-retro-open").click();
      await review.waitFor({ state: "hidden" });
    } else await card.locator(".sk-card-open").click();
  }
  const panel = page.locator(".sk-scope-proposal");
  const heading = panel.locator("h3:focus");
  await heading.waitFor();
  assert.ok(await heading.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= window.innerHeight;
  }));
  assert.match(await panel.locator(".sk-scope-original").innerText(), /原范围已验收[\s\S]*登录修复/);
  assert.match(await panel.locator(".sk-scope-incoming").innerText(), /申请展位/);
  assert.match(await panel.locator(".sk-scope-diff").innerText(), /目标有变/);
  const button = name => panel.getByRole("button", { name, exact: true });
  await panel.getByText("邮寄资料").waitFor();
  await panel.getByText("核对材料").waitFor();
  await button(choice).click();
  await button("取消").click();
  assert.ok(fixture.readState().tasks[0].scopeProposal);
  await button(choice).click();
  const [result] = await Promise.all([page.waitForResponse(r => r.url().endsWith("/api/command") &&
    r.request().postDataJSON()?.op === "task.resolveScope"), button(confirm).click()]);
  assert.ok(result.ok(), await result.text());
  await panel.waitFor({ state: "hidden" });
  const { tasks } = fixture.readState();
  assert.equal(tasks.length, action === "create" ? 2 : 1);
  const old = tasks.find(t => t.id === "t_delivery");
  assert.equal(old.scopeProposal, undefined);
  assert.equal(Boolean(currentAcceptanceReceipt(old)), action !== "reopen");
  assert.equal(old.goal.text, action === "reopen" ? "完成展位申请" : "登录修复");
  if (action !== "ignore") {
    const work = action === "create" ? tasks.find(t => t !== old) : old;
    assert.equal(currentAcceptanceReceipt(work), null);
    assert.notEqual(work.status, "done");
    assert.deepEqual(work.nextSteps, ["邮寄资料"]);
    assert.equal(work.subtasks.at(-1).done, false);
    if (action === "create") {
      const open = page.getByRole("button", { name: "打开新任务", exact: true });
      await open.waitFor();
      await open.click();
      await page.locator(".sk-drawer").getByText("申请展位", { exact: true }).first().waitFor();
      assert.equal(await page.locator(".sk-scope-result").count(), 0);
    }
  }
}

export const queueFixture = {
  ...scopeFixture,
  prepareState(state) {
    scopeFixture.prepareState(state);
    const task = structuredClone(state.tasks[0]);
    const sessionId = "another-fixture";
    const proposal = { ...task.scopeProposal, sessionId, title: "预约送货", goal: "安排送货时间" };
    state.tasks.push({ ...task, id: "t_second", title: "平台设置", primarySessionId: sessionId,
      sessions: [{ id: sessionId, title: "Fixture" }], scopeProposal: { ...proposal, id: proposalKey(proposal) } });
  },
};

export async function verifyScopeQueue(page, url) {
  await page.goto(url);
  await page.locator("[data-sk-view=attention]").click();
  await page.locator('[data-task-id="t_delivery"]').getByRole("button", { name: "核对提案" }).click();
  const panel = page.locator(".sk-scope-proposal");
  await panel.locator("h3:focus").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("combobox", { name: "更多视图" }).selectOption("list");
  const search = page.getByLabel("搜索任务、会话或标签", { exact: true });
  await search.fill("预约送货");
  await search.press("Enter");
  await page.getByText("只看新范围（1）").waitFor();
  await search.clear();
  await search.press("Enter");
  await page.getByRole("checkbox", { name: "只看新范围（2）" }).check();
  await page.setViewportSize({ width: 360, height: 700 });
  await page.locator('[data-task-id="t_delivery"] .sk-task-row-main').click();
  const ignore = async () => {
    await panel.locator("h3:focus").waitFor();
    await panel.getByRole("button", { name: "忽略提案" }).click();
    await panel.getByRole("button", { name: "确认忽略" }).click();
    await panel.waitFor({ state: "hidden" });
  };
  await ignore();
  const next = page.getByRole("button", { name: "继续核对下一条" });
  await next.waitFor();
  assert.equal(await page.locator(".sk-task-row").count(), 1);
  await next.press("Enter");
  await panel.getByText("预约送货", { exact: true }).waitFor();
  await ignore();
  assert.equal(await next.count(), 0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "退出新范围筛选" }).click();
  await page.locator(".sk-task-row").nth(1).waitFor();
  assert.equal(await page.locator(".sk-scope-filter").count(), 0);
}
