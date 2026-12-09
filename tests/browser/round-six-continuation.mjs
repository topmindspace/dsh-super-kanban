import assert from "node:assert/strict";

// The host, tasks and intercepted polish response are all disposable fixtures.
export async function verifyContinuationDraftExit(page, fixture) {
  await page.goto(fixture.url);
  await page.locator('.sk-card[data-task-id="t_delivery"] .sk-card-open').click();
  const drawer = page.locator(".sk-drawer");
  const trigger = drawer.getByRole("button", { name: "生成核验草稿" });
  const dialog = page.getByRole("dialog", { name: "继续此任务" });
  const draft = dialog.getByRole("textbox", { name: "继续任务的提示词" });
  const button = (name) => dialog.getByRole("button", { name, exact: true });
  const focused = (node) => node.evaluate((el) => document.activeElement === el);
  const open = async () => {
    await trigger.click();
    await page.waitForFunction(() => document.querySelector(".sk-continue-textarea")?.value.includes("核对交付报告"));
  };
  const writes = [];
  const onRequest = request => {
    if (request.url().endsWith("/super-kanban/api/command") && request.method() === "POST") {
      const op = request.postDataJSON()?.op;
      if (op === "task.linkSession" || op === "task.update") writes.push(op);
    }
  };
  // Hold only this synthetic asynchronous response in the test page. Installing
  // or tearing down a Playwright route can race a browser-aborted fetch.
  await page.evaluate(() => {
    const original = window.fetch;
    window.__testContinuationPolish = { release: null, original };
    window.fetch = function(input, init) {
      if (String(input).endsWith("/super-kanban/api/command") && init?.method === "POST" &&
          JSON.parse(init.body).op === "task.polishPrompt") {
        return new Promise(resolve => {
          window.__testContinuationPolish.release = () => resolve(Response.json({
            ok: true, data: { polished: true, prompt: "离线润色的验收草稿" },
          }));
        });
      }
      return original.call(window, input, init);
    };
  });
  page.on("request", onRequest);
  try {
    await open();
    const manual = "未写入卡片的核对步骤：逐项核对原报告和附录。";
    await draft.fill(manual);
    await page.keyboard.press("Escape");
    assert.ok(await focused(button("继续编辑")));
    await page.keyboard.press("Escape");
    assert.ok(await focused(draft));
    assert.equal(await draft.inputValue(), manual);

    await button("AI 润色").click();
    await page.waitForFunction(() => Boolean(window.__testContinuationPolish.release));
    await page.locator(".sk-modal-mask:has(> .sk-continue-modal)").click({ position: { x: 2, y: 2 } });
    assert.ok(await focused(button("继续编辑")));
    await page.evaluate(() => window.__testContinuationPolish.release());
    await button("继续编辑").click();
    assert.ok(await focused(draft));
    assert.equal(await draft.inputValue(), manual);
    assert.equal(await dialog.getByRole("textbox", { name: "AI 润色稿" }).inputValue(), "离线润色的验收草稿");

    await button("取消").click();
    await button("确认放弃草稿").click();
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await focused(trigger));
    await open();
    await page.keyboard.press("Escape"); // Unchanged template: no second step.
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await focused(trigger));
    assert.deepEqual(writes, []);
  } finally {
    page.off("request", onRequest);
    await page.evaluate(() => {
      const fake = window.__testContinuationPolish;
      if (fake) { fake.release?.(); window.fetch = fake.original; delete window.__testContinuationPolish; }
    });
  }
}
