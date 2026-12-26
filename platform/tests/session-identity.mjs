import assert from "node:assert/strict";
import { join } from "node:path";

function syntheticChats(language) {
  const events = window.bridgeEvents = { reads: [], runs: 0, wrongReplyReads: 0 };
  const stamp = Date.now() - 30000;
  const chats = ["a", "b"].map(name => ({
    title: "Poster", sessionId: "synthetic-" + name, status: "idle", updatedAtMs: stamp,
    workspaceDir: "/private-test-data/Project-" + name, isDefaultWorkspace: false,
  }));
  let observer, revision = 0;
  window.interrupt = status => {
    const emit = data => observer({ ...data, sessionId: chats[1].sessionId });
    emit({ type: "turn.started" });
    emit({ type: "message.committed", text: "Summary: interrupted proposal\nDeliverables: output/stale.png" });
    emit({ type: "turn.finished", status, text: "Summary: failed output" });
  };
  window.miniapp = {
    session: {
      async list() { return { sessions: chats }; },
      async get(id) {
        events.reads.push(id || "current");
        if (!id) return undefined;
        if (id === chats[0].sessionId) throw { code: "SESSION_NOT_FOUND" };
        if (window.wrongSession) return { ...chats[0], get lastAssistantText() {
          events.wrongReplyReads++; return "Wrong session";
        } };
        return { ...chats[1], updatedAtMs: stamp + ++revision, lastAssistantText: "Summary: Approved text " + revision };
      },
      observe({ sessionId }, { onEvent }) {
        events.observed = sessionId;
        observer = onEvent;
        return new Promise(() => {});
      },
    },
    agent: { run() { events.runs++; }, cancel() {} },
    host: { ui: { subscribe(callback) { callback({ language, theme: "light" }); } } },
  };
}

export async function verifyChatIdentity(browser, url) {
  for (const language of ["zh-Hans", "en"]) {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 }, locale: language });
    page.setDefaultTimeout(5000);
    const label = (zh, en) => language === "en" ? en : zh;
    const button = (zh, en) => page.getByRole("button", { name: label(zh, en), exact: true });
    const revision = () => page.evaluate(async () => (await (await fetch("/super-kanban/api/state")).json()).storage.savedAt);
    const shot = async stage => {
      if (process.env.KANBAN_SCREENSHOTS) await page.screenshot({ animations: "disabled",
        path: join(process.env.KANBAN_SCREENSHOTS, "identity-" + language + "-" + stage + ".png") });
    };
    try {
      await page.addInitScript(syntheticChats, language);
      await page.goto(url);
      const original = await revision();
      await button("会话收件箱", "Session inbox").click();
      await button("提取当前会话", "Extract current chat").click();
      await page.getByText(/未绑定对话|No chat is connected/).waitFor();
      await button("发现最近会话", "Find recent chats").click();
      const inbox = page.locator(".sk-session-inbox");
      const row = project => inbox.locator(".sk-inbox-item button").filter({ hasText: project });
      const b = row("Project-b");
      const same = label("同名会话 2", "Same title · 2");
      await b.filter({ hasText: same }).waitFor();
      assert.doesNotMatch(await inbox.innerText(), /synthetic-|private-test-data/);
      await shot("list");
      const missing = page.getByText(/会话已不可用|conversation is no longer available/);
      await row("Project-a").click();
      await missing.waitFor();
      const search = inbox.getByRole("searchbox");
      await search.fill("project-b");
      assert.equal(await inbox.locator(".sk-inbox-item").count(), 1);
      await page.evaluate(() => { window.wrongSession = true; });
      await b.click();
      await page.waitForFunction(() => window.bridgeEvents.reads.length === 3);
      await missing.waitFor();
      await shot("missing");
      await page.evaluate(() => { window.wrongSession = false; });
      await search.fill("");
      await b.click();
      await inbox.locator(".sk-inbox-summary").filter({ hasText: same }).waitFor();
      assert.equal(await inbox.getByLabel(label("标题", "Title"), { exact: true }).inputValue(), "Poster");
      await button("AI 提炼", "Refine with AI").click();
      const preview = await inbox.locator(".sk-inbox-summary").innerText();
      assert.match(preview, /Approved text 1/);
      assert.doesNotMatch(preview, /Project-b|synthetic-|private-test-data|同名会话|Same title/);
      await inbox.getByText(label("查看会话资料原文", "View session data as JSON"), { exact: true }).click();
      const payload = await inbox.locator(".sk-modal-body pre").innerText();
      assert.match(payload, /Approved text 1/);
      assert.doesNotMatch(payload, /Project-b|synthetic-|private-test-data|同名会话|Same title/);
      await button("取消", "Cancel").click();
      await button("跟踪此会话", "Track this chat").click();
      await button("返回列表", "Back to list").click();
      for (const status of ["aborted", "error"]) {
        await page.evaluate(value => window.interrupt(value), status);
        const reason = status === "error" ? /最后一轮受阻|last turn was blocked/ : /最后一轮被中止|last turn was aborted/;
        await b.filter({ hasText: reason }).waitFor();
        assert.ok((await b.innerText()).includes(same));
      }
      const fits = await b.locator("small").evaluate(meta =>
        meta.scrollHeight <= meta.clientHeight + 1 && meta.scrollWidth <= meta.clientWidth + 1);
      assert.ok(fits, "narrow rows must not clip the workspace, duplicate number or interruption status");
      await shot("interrupted");
      await b.click();
      const comparison = inbox.locator(".sk-reply-changes");
      await comparison.locator("summary").click();
      const text = await comparison.innerText();
      assert.match(text, /Approved text 1/);
      assert.match(text, /Approved text 2/);
      assert.doesNotMatch(text, /interrupted proposal|failed output|stale\.png/);
      await button("暂停跟踪", "Pause tracking").click();
      const events = await page.evaluate(() => window.bridgeEvents);
      assert.deepEqual(events, { reads: ["current", "synthetic-a", "synthetic-b", "synthetic-b", "synthetic-b"],
        runs: 0, wrongReplyReads: 0, observed: "synthetic-b" });
      assert.equal(await revision(), original);
    } finally { await page.close(); }
  }
}
