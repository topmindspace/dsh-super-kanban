import assert from "node:assert/strict";
import { join } from "node:path";

// Real packaged server and frontend. Only the MiniMax bridge and its model
// are simulated. Share the six project tasks created in browser.mjs.
export async function verifyTodayAdvisor(browser, url, captures) {
  for (const [width, theme, language] of [[1180, "light", "zh-Hans"], [320, "dark", "zh-Hans"], [390, "light", "en"]]) {
    const page = await browser.newPage({ viewport: { width, height: 820 } });
    page.setDefaultTimeout(5500);
    const errors = [], commands = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", req => { if (req.url().endsWith("/api/command")) commands.push(req.postDataJSON().op); });
    await page.addInitScript(display => {
      const state = window.rank = { calls: [], cancelled: [] };
      window.miniapp = {
        host: { ui: { subscribe(fn) { fn(display); return { dispose() {} }; } } },
        agent: {
          async run({ text, requestId }, { onEvent }) {
            state.calls.push({ text, requestId });
            if (state.mode === "wait") await new Promise(resolve => { state.done = resolve; });
            if (state.mode === "tool") onEvent({ type: "tool.started" });
            return { status: "finished", text: state.mode === "invalid" ? "T2 OK\nT88 X" :
              display.language === "en" ? "T2 Critical and due today\nT1 Overdue" :
                "T2 今天到期且优先级最高\nT1 已逾期，尽快跟进" };
          },
          async cancel(id) { state.cancelled.push(id); state.done?.(); },
        },
      };
    }, { language, theme });
    const fit = async label => {
      const overflow = await page.locator(".sk-today-header, .sk-today-actions, .sk-today-actions button, .sk-today-suggestions, " +
        ".sk-today-suggestions summary, .sk-today-focus, .sk-focus-item, .sk-today-rank, .sk-today-rank .sk-modal-body")
        .evaluateAll(els => els.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
      assert.deepEqual(overflow, [], label + " at " + width);
      if (captures) await page.screenshot({ animations: "disabled", path: join(captures, "rank-" + label + "-" + width + ".png") });
    };
    const modal = page.locator(".sk-today-rank");
    const start = page.locator(".sk-suggest-rank");
    const confirm = modal.locator(".sk-modal-foot .primary");
    const close = async () => {
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
    };
    try {
      const tasks = async () => (await (await page.request.get(url + "/super-kanban/api/state")).json()).tasks;
      const before = await tasks();
      await page.goto(url);
      await start.waitFor();
      await fit("today");
      await start.click();
      assert.equal(await modal.locator(".sk-retro-prompt").isVisible(), false);
      await fit("preview");
      await modal.locator(".sk-rank-input > summary").click();
      const input = await modal.locator(".sk-retro-prompt").innerText();
      assert.match(input, /^T2 · P0/m);
      assert.doesNotMatch(input, /确认本周|补齐版本|海报|移动端|工作台体验|private|https?:|[a-f\d]{8}-/i);
      await fit("payload");
      await modal.locator(".sk-retro-index > summary").click();
      assert.match(await modal.locator(".sk-retro-key").innerText(), /确认本周交付范围/);
      assert.equal(await page.evaluate(() => window.rank.calls.length), 0);
      await confirm.click();
      await modal.locator(".sk-rank-choices").waitFor();
      assert.equal(await page.evaluate(() => window.rank.calls[0].text), input);
      assert.equal(await page.locator(".sk-today-chip").count(), 0);
      assert.deepEqual(await modal.locator(".sk-rank-choices li strong").allInnerTexts(), ["确认本周交付范围", "补齐版本回归记录"]);
      await fit("result");
      await confirm.click();
      await modal.waitFor({ state: "hidden" });
      const selected = page.locator(".sk-today-chip");
      assert.equal(await selected.count(), 2);
      await fit("focus");
      await selected.first().click();
      assert.equal(await page.locator(".sk-drawer-title-v3").innerText(), "确认本周交付范围");
      await close();
      assert.equal(await selected.count(), 2);
      await page.locator(".sk-focus-go").first().click();
      await page.waitForFunction(() => document.querySelector(".sk-continue-draft-field textarea")?.value);
      assert.match(await page.locator(".sk-continue-draft-field textarea").inputValue(), /确认本周交付范围/);
      const footer = page.locator(".sk-continue-modal .sk-modal-foot");
      assert.equal(await footer.getByRole("button").count(), 2);
      const copy = language === "en" ? "Copy draft" : "复制草稿";
      assert.equal(await footer.locator(".primary").innerText(), copy);
      if (captures) await page.screenshot({ animations: "disabled", path: join(captures, "copy-draft-" + width + ".png") });
      await close();
      await page.locator(".sk-today-plan").click();
      const plan = await page.getByRole("dialog").getByRole("textbox").inputValue();
      assert.equal(await page.getByRole("dialog").locator(".sk-modal-foot .primary").innerText(), copy);
      assert.match(plan, /确认本周交付范围[\s\S]*补齐版本回归记录/);
      assert.doesNotMatch(plan, /等设计评审|复核新用户|优先级最高|Critical and due/);
      await close();
      await page.locator("button.sk-focus-index").press("Enter");
      assert.equal(await selected.first().getAttribute("title"), "补齐版本回归记录");
      assert.ok(await selected.first().evaluate(el => el === document.activeElement));
      await page.locator(".sk-today-plan").click();
      const reordered = await page.getByRole("dialog").getByRole("textbox").inputValue();
      assert.match(reordered, /补齐版本回归记录[\s\S]*确认本周交付范围/);
      await close();
      await page.locator(".sk-focus-remove").last().click();
      assert.equal(await selected.count(), 1);
      await page.locator(".sk-today-focus .sk-text").click();
      for (const mode of ["invalid", "tool", "wait"]) {
        await page.evaluate(value => { window.rank.mode = value; }, mode);
        await start.click();
        await confirm.click();
        if (mode === "wait") {
          await page.waitForFunction(() => window.rank.done !== undefined);
          await page.keyboard.press("Escape");
        }
        await modal.getByRole("alert").waitFor();
        assert.equal(await confirm.count(), 0);
        await close();
        assert.equal(await selected.count(), 0);
      }
      const { calls, cancelled } = await page.evaluate(() => ({ calls: window.rank.calls, cancelled: window.rank.cancelled }));
      assert.equal(calls.length, 4);
      assert.deepEqual(cancelled, calls.slice(2).map(call => call.requestId));
      assert.deepEqual(errors, []);
      assert.deepEqual(commands, ["task.continuePrompt"]);
      assert.deepEqual(await tasks(), before, "ranking, opening a card and drafting must leave all tasks intact");
    } finally { await page.close(); }
  }
}
