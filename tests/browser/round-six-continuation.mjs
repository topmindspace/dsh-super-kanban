import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

export async function verifyDetachedDraft(page, url, fixture, lang) {
  const t = key => lang === "en" ? en[key] : key;
  await page.route("**/host.js", async route => {
    const response = await route.fetch(), body = await response.text();
    const probe = `window.panel = "super-kanban"; window.writes = []; window.inbox = "";
      const native = {
        layout: { panelInfo: { getSnapshot: () => ({ activePanelId: window.panel }) } },
        sidebarRight: { mounted: { getSnapshot: () => "fixture-session" } },
        uiWorkspace: { openSession() { window.panel = null; window.switchPanel(); } },
        sessions: { binding: id => ({ sessionId: id }) },
        conversation: { input: { requestDraftInitialization(binding, draft) {
          window.writes.push([binding.sessionId, draft.whenDraftExists]);
          if (window.blocked) return "blocked";
          if (window.inbox) return "preserved";
          window.inbox = draft.prompt;
          return "applied";
        } } }
      };`;
    await route.fulfill({ response, body: probe + body.replace(" : undefined,", " : native[name],")
      .replace('window.ReactDOM.createRoot(document.getElementById("root")).render(render({}));',
        'const root = window.ReactDOM.createRoot(document.getElementById("root")); window.switchPanel = () => window.ReactDOM.flushSync(() => root.render(window.panel ? render({}) : null)); window.switchPanel();') });
  });
  const before = fixture.readState().tasks, sent = [];
  page.on("request", req => { if (req.method() === "POST") sent.push(req.postData() || ""); });
  await page.goto(url + "/?lang=" + lang);
  const dialog = page.locator(".sk-continue-modal"), editor = dialog.locator(".sk-continue-textarea");
  const button = name => dialog.getByRole("button", { name: t(name), exact: true });
  async function open() {
    await page.locator('.sk-card[data-task-id="t_delivery"]').click({ button: "right" });
    await page.getByRole("menuitem", { name: t("继续此任务"), exact: true }).click();
    await dialog.locator("textarea:not([readonly])").waitFor();
  }
  async function place(prompt, count) {
    await editor.fill(prompt);
    await button("放入会话").click();
    await dialog.waitFor({ state: "detached" });
    await page.waitForFunction(n => window.writes.length === n, count);
    await page.evaluate(() => { window.panel = "super-kanban"; window.switchPanel(); });
    await open();
  }
  await open();
  await place("Private draft A", 1);
  assert.notEqual(await editor.inputValue(), "Private draft A");
  await place("Private draft B", 2);
  assert.equal(await page.evaluate(() => window.inbox), "Private draft A");
  assert.equal(await editor.inputValue(), "Private draft B");
  assert.match(await dialog.innerText(), /已有草稿|already has a draft/i);
  await page.evaluate(() => { window.inbox = ""; window.blocked = true; });
  await place("Private draft C", 3);
  assert.equal(await editor.inputValue(), "Private draft C");
  await page.evaluate(() => { window.blocked = false; });
  await place("Private draft C", 4);
  assert.notEqual(await editor.inputValue(), "Private draft C");
  assert.deepEqual(await page.evaluate(() => window.writes), Array(4).fill(["fixture-session", "keep"]));
  assert.equal(await page.evaluate(() => window.inbox), "Private draft C");
  assert.equal(await button("AI 润色").isDisabled(), true);
  assert.match(await dialog.innerText(), /设置.*使用 AI 分析会话|settings.*Use AI to analyze chats/i);
  assert.deepEqual(fixture.readState().tasks, before);
  assert.ok(!sent.some(text => /Private draft|task\.polishPrompt/.test(text)));
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])), /Private draft/);
}

// The host, tasks and intercepted polish response are all disposable fixtures.
export async function verifyContinuationDraftExit(page, fixture) {
  await page.goto(fixture.url);
  await page.locator('.sk-card[data-task-id="t_delivery"] .sk-card-open').click();
  const drawer = page.locator(".sk-drawer");
  const trigger = drawer.getByRole("button", { name: "起草检查清单" });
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
