import assert from "node:assert/strict";

const names = {
  zh: { settings: "设置", more: "更多看板操作", title: "看板设置", updates: "任务更新方式", ai: "AI 与数据",
    model: "使用 AI 分析会话", aiOff: /续做草稿的「AI 润色」不可用/, chat: /快聊（含「润色」模式）仍可单独调用模型/,
    polish: /只有点击「AI 润色」才会发送续做草稿/, manual: /仅手动扫描和重新分析会发送会话摘要/, global: /自动扫描和 AI 分析对整个看板生效/,
    budgetHelp: "额度说明", shared: /会话分析和续做草稿润色共用每日额度。每次分析或润色计 1 次/,
    auto: "自动扫描", interval: "扫描间隔", period: "近期任务范围", save: "保存设置", display: "提醒与外观", privacy: "数据与隐私", detail: /关闭 AI 分析时/,
    consent: /所选模型会收到会话摘要，以及当前关联卡片的标题和状态（如有）/, unavailable: /请检查 DSH 的版本和模型设置/,
    budget: "今日分析额度已用完", reset: "本机午夜重置", daily: "每日分析额度", scope: "扫描范围",
    usage: "用量明细", counters: /模型尝试/, cancelled: "取消", discard: "放弃修改并关闭", leave: "有未保存的设置" },
  en: { settings: "Settings", more: "More board actions", title: "Board settings", updates: "How tasks update", ai: "AI and data",
    model: "Use AI to analyze chats", aiOff: /Polish with AI is unavailable for continuation drafts/, chat: /Quick chat, including Polish mode, can still use the model independently/,
    polish: /Continuation drafts are sent only when you select Polish with AI/, manual: /Only manual scans and reanalysis send session summaries/, global: /apply to the entire board after you save/,
    budgetHelp: "How the budget works", shared: /Chat analysis and continuation draft polishing share the daily budget\. Each analysis or polish uses one unit/,
    auto: "Automatic scans", interval: "Scan interval", period: "Recent task range", save: "Save settings", display: "Notifications and appearance", privacy: "Data and privacy", detail: /With AI analysis off/,
    consent: /model receives the session summary and, if there is a linked card, its title and status/, unavailable: /Check your DSH version and model settings/,
    budget: "Daily analysis budget reached", reset: "Resets at local midnight", daily: "Daily analysis budget", scope: "Scan scope",
    usage: "Usage details", counters: /model attempts/, cancelled: "Cancel", discard: "Discard and close", leave: "Unsaved settings" },
};
const transition = async (summary, touch, key = "Enter") => {
  if (touch) await summary.tap();
  else { await summary.focus(); await summary.press(key); }
};
const b = (where, name) => where.getByRole("button", { name, exact: true });

// Narrow native controls, optional help, and visible consent/quota. No model request or host setting is written.
export async function verifySettingsDecisions(page, fixture) {
  const state = await (await page.request.get(fixture.url + "/super-kanban/api/state")).json();
  for (const [language, width, touch] of [["en", 405, false], ["zh", 320, true]]) {
    const context = touch ? await page.context().browser().newContext({ hasTouch: true, viewport: { width, height: 780 } }) : null;
    try {
      const surface = context ? await context.newPage() : page, n = names[language];
      await surface.setViewportSize({ width, height: 780 });
      await surface.emulateMedia({ colorScheme: touch ? "dark" : "light" });
      const writes = [];
      surface.on("request", r => { if (r.method() === "POST" && r.url().endsWith("/api/command")) writes.push(r.postDataJSON()?.op); });
      await surface.route(/\/super-kanban\/api\/state(?:\?.*)?$/, r => r.fulfill({ json: { ...state,
        aiRoute: { ok: false, reason: "llm-unavailable", message: "snapshot_in_another_language" },
        settings: { ...state.settings, aiEnabled: true, autoScan: true, initialDays: 21, scanIntervalSeconds: 75, dailyAiCallLimit: 37 },
        usage: { ...state.usage, budgetUsed: 37, calls: 0, attempts: 0 },
      } }));
      await surface.goto(fixture.url + "/?lang=" + language);
      const form = surface.getByRole("dialog", { name: n.title, exact: true });
      const open = async () => {
        const settings = b(surface, n.settings), more = b(surface, n.more);
        await settings.or(more).first().waitFor();
        if (await settings.isVisible()) await settings.click();
        else { await more.click(); await surface.getByRole("menuitem", { name: n.settings, exact: true }).click(); }
        await form.waitFor();
      };
      await open();
      assert.deepEqual(await form.locator("section > h4").allTextContents(), [n.updates, n.ai]);
      assert.ok(await form.getByText(n.global).isVisible());
      const ai = form.getByRole("switch", { name: n.model, exact: true });
      const consentText = () => ai.evaluate(el => document.getElementById(el.getAttribute("aria-describedby"))?.textContent);
      await ai.click();
      assert.match(await consentText(), n.aiOff);
      assert.match(await consentText(), n.chat);
      assert.equal(await form.getByText(n.budget, { exact: true }).count(), 0);
      await ai.click();
      assert.match(await consentText(), n.polish);
      assert.deepEqual(writes, []);
      assert.equal(await form.getByRole("combobox", { name: n.period }).inputValue(), "21");
      assert.equal(await form.getByRole("combobox", { name: n.interval }).inputValue(), "75");
      assert.equal(await form.locator(".sk-btn.primary:visible").count(), 1);
      assert.ok(await form.getByText(n.consent).isVisible()); assert.ok(await form.getByText(n.unavailable).isVisible());
      assert.ok(await form.getByText(n.budget, { exact: true }).isVisible());
      assert.ok(await form.getByText(n.reset, { exact: true }).isVisible());
      assert.equal(await form.getByRole("combobox", { name: n.daily }).count(), 0);
      const summary = form.locator(".sk-settings-help > summary").filter({ hasText: n.privacy }), note = form.getByText(n.detail);
      assert.equal(await note.isVisible(), false); await transition(summary, touch); await note.waitFor();
      await transition(summary, touch, "Space"); await note.waitFor({ state: "hidden" });
      if (!touch) assert.ok(await summary.evaluate(el => document.activeElement === el), "collapsing does not steal keyboard focus");
      assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth && [...el.querySelectorAll(".sk-settings-section")].every(s => s.scrollWidth <= s.clientWidth)));
      const rects = await form.locator(".sk-setting-choice:visible").evaluateAll(rows => rows.map(row => {
        const label = row.firstElementChild.getBoundingClientRect(), input = row.lastElementChild.getBoundingClientRect();
        return label.right <= input.left && label.bottom >= input.top && label.top <= input.bottom;
      }));
      assert.ok(rects.length === 2 && rects.every(Boolean), "value stays beside the setting at a narrow width");
      await b(form, n.cancelled).click(); await form.waitFor({ state: "hidden" });
      assert.equal(await surface.getByRole("dialog", { name: n.leave }).count(), 0, "reading help is not a form edit");
      await open();
      const auto = form.getByRole("switch", { name: n.auto, exact: true });
      await auto.click(); assert.equal(await form.getByRole("combobox", { name: n.interval }).count(), 0);
      assert.match(await consentText(), n.manual);
      assert.match(await consentText(), n.polish);
      await auto.click(); assert.equal(await form.getByRole("combobox", { name: n.interval }).inputValue(), "75");
      const quota = form.locator("summary").filter({ hasText: n.budget });
      await transition(quota, touch); const daily = form.getByRole("combobox", { name: n.daily });
      const budgetHelp = form.locator(".sk-settings-help > summary").filter({ hasText: n.budgetHelp });
      await transition(budgetHelp, touch); assert.ok(await form.getByText(n.shared).isVisible());
      await transition(budgetHelp, touch);
      const usage = form.locator(".sk-settings-help > summary").filter({ hasText: n.usage });
      const counters = form.getByText(n.counters);
      assert.equal(await counters.isVisible(), false);
      await transition(usage, touch); await counters.waitFor();
      await transition(usage, touch); await counters.waitFor({ state: "hidden" });
      assert.equal(await daily.inputValue(), "37"); await daily.selectOption("50");
      assert.ok(await form.getByText(n.budget, { exact: true }).isVisible(), "raising an unsaved limit must not clear exhaustion");
      await b(form, n.cancelled).click(); const leave = surface.getByRole("dialog", { name: n.leave, exact: true }); await leave.waitFor();
      await b(leave, n.discard).click(); await leave.waitFor({ state: "hidden" }); assert.deepEqual(writes, []);
      // A failed save must be on screen, even when complex preferences filled the viewport.
      const failed = "fixture: settings temporarily unavailable";
      await surface.route("**/super-kanban/api/command", r => r.request().postDataJSON()?.op === "settings.update"
        ? r.fulfill({ status: 503, json: { ok: false, error: "fixture-busy", message: failed } }) : r.continue());
      await surface.setViewportSize({ width, height: 475 }); await open();
      await form.getByRole("combobox", { name: n.period }).selectOption("30");
      await form.locator("summary").filter({ hasText: n.display }).click();
      assert.ok(await form.locator(".sk-modal-body").evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop > 40; }));
      await b(form, n.save).click(); const error = form.getByRole("alert").filter({ hasText: failed }); await error.waitFor();
      const box = await error.boundingBox();
      assert.ok(box && box.y >= 0 && box.y + box.height <= 475, "the outcome must not sit outside the scrolled viewport");
      assert.deepEqual(writes, ["settings.update"]);
    } finally { if (context) await context.close(); }
  }
}
