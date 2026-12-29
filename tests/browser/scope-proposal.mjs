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
      await page.keyboard.press("Escape");
      await review.waitFor({ state: "hidden" });
      if (await collapsed.isVisible()) await collapsed.click();
    }
    await card.locator(".sk-card-open").click();
  }
  const panel = page.locator(".sk-scope-proposal");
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
  }
}
