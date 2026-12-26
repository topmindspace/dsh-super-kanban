import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

// Run against the regular DSH fixture with { extraTasks: 0 }. No real
// transcript, agent, file chooser, or home directory is needed.
export async function verifyManualLog(page, url, language) {
  const t = s => language === "en" ? en[s] : s;
  const button = (root, key) => root.getByRole("button", { name: t(key), exact: true });
  const review = page.locator(".sk-turn-review");
  const field = key => review.getByLabel(t(key), { exact: true });
  const title = field("任务标题");
  const log = rows => rows.map(row => JSON.stringify(row)).join("\n");
  const file = rows => review.locator('input[type="file"]').setInputFiles({
    name: "synthetic.jsonl", mimeType: "application/jsonl", buffer: Buffer.from(log(rows)),
  });
  const text = text => ({ type: "text", text });
  const secret = "fixture-private-source";
  const request = "Check the phone layout";
  const summary = "Reviewed the mobile layout on a small screen.";
  const reply = "Summary: " + summary + "\nProgress: 64%\nNext step: Check tablet layout";
  const pi = [
    { type: "session", version: 3, id: "test", cwd: "/" + secret },
    { type: "message", id: "a", parentId: null, message: { role: "user", content: request } },
    { type: "message", id: "b", parentId: "a", message: { role: "assistant", stopReason: "stop", content: [text(secret)] } },
    { type: "message", id: "c", parentId: "a", message: { role: "assistant", stopReason: "stop",
      content: [{ type: "thinking", thinking: secret }, text(reply)] } },
  ];
  const cursor = [
    { role: "user", message: { content: [text("<user_query>\n" + request + "\n</user_query>")] } },
    { role: "assistant", message: { content: [text(reply)] } },
    { type: "turn_ended", status: "success" },
  ];
  const grok = [
    { sessionUpdate: "user_message_chunk", content: text(request) },
    { sessionUpdate: "agent_thought_chunk", content: text(secret) },
    { sessionUpdate: "agent_message_chunk", content: text(reply) },
    { sessionUpdate: "turn_completed", prompt_id: "turn", stop_reason: "end_turn" },
  ].map(update => ({ method: update.sessionUpdate === "turn_completed" ? "_x.ai/session/update" : "session/update",
    params: { sessionId: "test", update } }));
  const sent = [];
  const track = req => {
    if (req.method() === "POST" && req.url().endsWith("/api/command")) sent.push(req.postDataJSON());
  };
  const open = async () => {
    await button(page, "从工具导入项目").click();
    await button(page.locator(".sk-source-modal"), "粘贴回复建卡").click();
    await review.locator(".sk-turn-log > summary").click();
    await button(review, "选择日志文件").waitFor();
    assert.ok(await review.evaluate(el => [...el.querySelectorAll(".sk-turn-body,.sk-modal-foot")]
      .every(node => node.scrollWidth <= node.clientWidth + 1)));
  };
  await page.setViewportSize({ width: language === "zh" ? 360 : 390, height: 760 });
  await page.goto(url + "/?lang=" + language);
  const views = page.locator("[data-sk-board-views]");
  await views.waitFor();
  const projects = views.locator('[data-sk-view="projects"]');
  if (await projects.isVisible()) await projects.click();
  else await views.locator("select").selectOption("projects");
  page.on("request", track);
  try {
    await open();
    await file(pi.slice(0, 2));
    await review.getByRole("alert").waitFor();
    assert.equal(await title.count(), 0);
    await file(pi);
    await title.waitFor();
    assert.equal(await field("进度（%）").inputValue(), "64");
    assert.equal(await field("进展摘要").inputValue(), summary);
    assert.ok(!(await review.innerText()).includes(secret));
    const saved = "Renamed mobile QA";
    await title.fill(saved);
    await button(review, "创建任务").click();
    const drawer = page.locator(".sk-drawer");
    await drawer.getByRole("heading", { name: saved, exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden" });

    await open();
    await file(cursor);
    const duplicate = button(review, "仍要新建");
    await duplicate.waitFor();
    await review.getByRole("status").filter({ hasText: saved }).waitFor();
    await button(review, "重新选择日志").click();
    await field("最终回复").fill(log(grok));
    assert.ok(await button(review, "选择日志文件").isDisabled());
    await button(review, "本地提取").click();
    await duplicate.waitFor();
    assert.equal(await field("进展摘要").inputValue(), summary);
    assert.ok(!(await review.innerText()).includes(secret));
    const commands = sent.filter(r => r.op.startsWith("transcript."));
    assert.deepEqual(commands.map(r => r.op), ["transcript.preview", "transcript.apply", "transcript.preview"]);
    for (const c of [commands[0], commands[2]]) assert.deepEqual(c.payload, { detached: true, manual: true });
    assert.ok(!JSON.stringify(sent).includes(secret));
    assert.ok(!await page.evaluate(s => JSON.stringify([localStorage, sessionStorage]).includes(s), secret));
  } finally { page.off("request", track); }
}
