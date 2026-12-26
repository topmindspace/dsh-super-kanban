import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";

// Exercise the real floating slot without opening a real host session.
function floatingFixtureHost() {
  window.__ModuleLoader__ = { load({ factory }) {
    let render;
    factory(() => window.React).apply({
      get: name => name === "locale" ? { getSnapshot: () => ({ active: "zh" }) } : undefined,
      effect: setup => setup(), sidebarRightTabs: { register() {} },
      slots: {
        inject(_name, setup) { const value = setup(); if (value?.next) Array.from(value); },
        register({ name }, component) { if (name === "shell.overlay") render = component; },
      },
    });
    window.ReactDOM.createRoot(document.getElementById("root")).render(render({}));
  } };
}

export async function verifyContinuationSourceLoss(page, fixture) {
  const request = async (op, fields = {}) => {
    const res = await page.request.post(fixture.url + "/super-kanban/api/command", {
      headers: { Origin: fixture.url }, data: { op, payload: { id: "t_delivery", ...fields } },
    });
    assert.ok(res.ok(), await res.text());
  };
  const dialog = page.getByRole("dialog", { name: "继续此任务" });
  const draft = dialog.getByRole("textbox", { name: "继续任务的提示词" });
  const button = name => dialog.getByRole("button", { name, exact: true });
  const notice = dialog.getByText(/^原任务已归档或移除/);
  const open = async entry => {
    await page.goto(fixture.url);
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
      value: { writeText: async value => { window.fixtureCopiedText = value; } } }));
    if (entry === "drawer") {
      await page.getByRole("button", { name: "任务", exact: true }).click();
      await page.locator('.sk-card[data-task-id="t_delivery"] .sk-card-open').click();
      await page.locator(".sk-drawer").getByRole("button", { name: "起草检查清单" }).click();
    } else if (entry === "floating") {
      await page.locator(".sk-float-trigger").click();
      const panel = page.locator(".sk-float-panel");
      await panel.getByRole("button", { name: "更多交付操作", exact: true }).click();
      await panel.getByRole("menuitem", { name: "起草检查清单", exact: true }).click();
    } else {
      await page.getByRole("button", { name: /^等我处理(?:\s*\d+)?$/ }).click();
      await page.getByRole("button", { name: "继续", exact: true }).click();
    }
    await page.waitForFunction(() => document.querySelector(".sk-continue-textarea")?.value.includes("核对交付报告"));
    assert.ok(await button("放入会话").isEnabled(), "the fixture exposes a valid destination before source loss");
  };
  const assertRecovery = async text => {
    await notice.waitFor();
    assert.equal(await draft.inputValue(), text);
    assert.ok(await button("放入会话").isDisabled());
    assert.ok(await button("AI 润色").isDisabled());
    assert.ok(await button("复制草稿").isEnabled());
    await draft.press("Control+Enter");
    await button("复制草稿").click();
    assert.equal(await page.evaluate(() => window.fixtureCopiedText), text);
    await button("取消").click();
    await button("继续编辑").click();
    assert.equal(await draft.inputValue(), text);
    await button("取消").click();
    await button("确认放弃草稿").click();
    await dialog.waitFor({ state: "hidden" });
  };
  const writes = [];
  page.on("request", req => {
    if (req.method() === "POST" && req.url().endsWith("/super-kanban/api/command")) {
      const op = req.postDataJSON()?.op;
      if (op === "task.linkSession" || op === "task.update") writes.push(op);
    }
  });
  // A host SSE update should keep the hand-written text and release a running
  // AI polish without accepting late output. Restoring the old row cannot retarget it.
  await open("attention");
  const attentionText = "仅合成：从待处理入口写下的核对步骤";
  await draft.fill(attentionText);
  await button("AI 润色").click();
  for (let n = 0; !fixture.polishRuns.length && n < 100; n++) await pause(30);
  assert.equal(fixture.polishRuns.length, 1);
  await request("task.archive", { archived: true });
  await notice.waitFor();
  for (let n = 0; !fixture.polishRuns[0].signal.aborted && n < 100; n++) await pause(30);
  assert.ok(fixture.polishRuns[0].signal.aborted);
  await request("task.archive", { archived: false });
  await page.getByRole("button", { name: "继续", exact: true }).waitFor();
  await assertRecovery(attentionText);

  const floating = route => route.fulfill({ contentType: "application/javascript", body: "(" + floatingFixtureHost.toString() + ")()" });
  await page.route("**/host.js", floating);
  try {
    await open("floating");
    const text = "仅合成：退回模板前的唯一一份浮窗草稿";
    await draft.fill(text);
    await button("恢复模板").click();
    await page.waitForFunction(() => document.querySelector(".sk-continue-textarea")?.value.includes("核对交付报告"));
    await request("task.archive", { archived: true });
    await notice.waitFor();
    await button("撤销替换").click();
    await assertRecovery(text);
  } finally {
    await page.unroute("**/host.js", floating);
  }

  await request("task.archive", { archived: false });
  await open("drawer");
  const drawerText = "仅合成：来源详情被删除时保留放弃确认";
  await draft.fill(drawerText);
  await button("取消").click();
  await button("确认放弃草稿").waitFor();
  await request("task.delete");
  await page.locator(".sk-drawer").waitFor({ state: "hidden" });
  await button("继续编辑").click();
  await assertRecovery(drawerText);
  assert.deepEqual(writes, [], "no destination write after the source disappeared");
}
