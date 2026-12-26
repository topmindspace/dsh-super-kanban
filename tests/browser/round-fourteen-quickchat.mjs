import assert from "node:assert/strict";

// Requires an offline fixture with a model selected (chatAnswer: "offline" is sufficient).
// Only the simulated response stream is held. Deliberately release chunks AFTER cancellation
// to test ownership of the window's newest conversation; a dismissed chat must not restart.
export async function verifyInterruptedQuickChat(page, fixture) {
  await page.setViewportSize({ width: 390, height: 740 });
  await page.goto(fixture.url);
  await page.evaluate(() => {
    const original = window.fetch, runs = [];
    window.__interruptedChat = { original, runs };
    window.fetch = function(url, options) {
      if (!String(url).endsWith("/super-kanban/api/chat")) return original.call(window, url, options);
      const encoder = new TextEncoder();
      const run = { body: JSON.parse(options.body), signal: options.signal, drained: false };
      runs.push(run);
      const stream = new ReadableStream({
        start(controller) {
          run.event = (data) => controller.enqueue(encoder.encode(JSON.stringify(data) + "\n"));
          run.event({ type: "start", provider: "fixture", model: "offline" });
        },
        cancel() { run.drained = true; },
      });
      return Promise.resolve(new Response(stream, { headers: { "Content-Type": "application/x-ndjson" } }));
    };
  });
  const chat = page.getByRole("dialog", { name: "快聊", exact: true });
  const open = () => page.getByRole("button", { name: "快聊", exact: true }).click();
  const button = name => chat.getByRole("button", { name, exact: true });
  const input = chat.getByRole("textbox");
  const finished = chat.locator(".sk-chat-turn:not(.is-live)");
  const full = "已完整生成的第一轮回答", partial = "模型已显示的第一段 🐈";
  const waitRun = n => page.waitForFunction(n => window.__interruptedChat.runs.length === n, n);
  const send = async (question, n) => { await input.fill(question); await button("发送").click(); await waitRun(n); };
  const emit = (index, text, done = false) => page.evaluate(({ index, text, done }) => {
    const run = window.__interruptedChat.runs[index];
    if (text) run.event({ type: "delta", text });
    if (done) run.event({ type: "done" });
  }, { index, text, done });
  const drained = index => page.waitForFunction(i => window.__interruptedChat.runs[i].drained, index);
  const aborted = index => page.waitForFunction(i => window.__interruptedChat.runs[i].signal.aborted, index);
  const done = async (index, answer) => { await emit(index, answer, true); await drained(index); };
  const reopen = async () => { await chat.waitFor({ state: "hidden" }); await open(); await input.waitFor(); };
  try {
    await open();
    await send("已完成的问题", 1); await done(0, full);
    await finished.getByText(full, { exact: true }).waitFor();
    await send("中途关闭的问题", 2); await emit(1, partial);
    await chat.locator(".is-live").getByText(partial, { exact: true }).waitFor();
    await page.keyboard.press("Escape"); await reopen(); await aborted(1);
    const interrupted = finished.filter({ hasText: "中途关闭的问题" });
    await interrupted.getByText(partial, { exact: true }).waitFor();
    assert.match(await interrupted.innerText(), /已停止/);
    assert.equal(await finished.count(), 2); await waitRun(2);
    await done(1, "取消后迟到的内容"); // terminal chunk after a new instance is already open
    assert.equal(await chat.getByText(/取消后迟到的内容/).count(), 0);
    assert.equal(await finished.count(), 2);

    await send("关闭后问下一个问题", 3);
    const followup = await page.evaluate(() => window.__interruptedChat.runs[2].body);
    assert.deepEqual(followup.context.turns, [{ input: "已完成的问题", answer: full }],
      "a stopped turn must not enter a follow-up's model context");
    await done(2, "完整回答，不能被未完成的新版本覆盖");
    await finished.getByText("完整回答，不能被未完成的新版本覆盖", { exact: true }).waitFor();
    await button("重新生成").click(); await waitRun(4); await emit(3, "不完整的替代版本");
    await chat.locator(".is-live").getByText("不完整的替代版本", { exact: true }).waitFor();
    await button("关闭快聊").click(); await reopen(); await aborted(3);
    await done(3, "旧请求的尾部");
    assert.equal(await finished.count(), 3);
    assert.equal(await chat.getByText(/不完整的替代版本|旧请求的尾部/).count(), 0);
    assert.equal(await finished.getByText("完整回答，不能被未完成的新版本覆盖", { exact: true }).count(), 1);

    const waiting = "尚未收到回答的问题";
    await send(waiting, 5); await chat.locator(".is-live").waitFor();
    await page.locator(".sk-modal-mask:has(> .sk-chat-modal)").click({ position: { x: 2, y: 2 } });
    await reopen(); await aborted(4); await done(4, "关闭后才到的第一段");
    assert.equal(await input.inputValue(), waiting);
    assert.equal(await finished.count(), 3); assert.equal(await chat.getByText("关闭后才到的第一段").count(), 0);

    await send("明确开始新对话", 6); await emit(5, "用户决定不保留的片段");
    await chat.locator(".is-live").getByText("用户决定不保留的片段").waitFor();
    await button("新对话").click(); await aborted(5);
    await button("关闭快聊").click(); await reopen(); await done(5, "不可复活");
    assert.equal(await chat.locator(".sk-chat-turn").count(), 0);
    assert.equal(await chat.getByText(/用户决定不保留的片段|不可复活/).count(), 0);
    await waitRun(6);
    for (let n = 7; n <= 13; n++) {
      await send("长对话问题 " + n, n);
      await done(n - 1, "长对话回答 " + n);
      await finished.getByText("长对话回答 " + n, { exact: true }).waitFor();
    }
    assert.equal(await finished.count(), 6);
    await input.fill("保留追问");
    await chat.locator(".sk-chat-earlier").click();
    assert.equal(await finished.count(), 7);
    assert.equal(await input.inputValue(), "保留追问");
    assert.equal(await finished.first().evaluate(el => el === document.activeElement), true);
    await button("重新生成").click(); await waitRun(14); await done(13, "最新修订回答");
    await finished.last().getByText("最新修订回答").waitFor();
    assert.equal(await finished.count(), 7);
  } finally {
    await page.evaluate(() => { const fake = window.__interruptedChat; window.fetch = fake.original; delete window.__interruptedChat; });
  }
}
