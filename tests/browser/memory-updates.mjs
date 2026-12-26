import assert from "node:assert/strict";

// Use the real board and store. The sole model reply is synthetic and local.
export async function verifyMemoryUpdate({ page, fixture, cmd, sourceTask, t, sent }) {
  const stored = () => fixture.readState().projects[0].memories.find(row => row.source?.taskId === sourceTask.id);
  const before = stored();
  const patch = { notes: "Decision: Keep both layouts.\nDecision: Keep  both layouts!\n" +
    "Decision: Check the second export.\nLesson: Unselected lesson." };
  const fresh = await cmd("task.update", { id: sourceTask.id, expectedUpdatedAt: before.source.updatedAt, patch });
  const memory = page.locator(".sk-memory");
  const button = key => memory.getByRole("button", { name: t(key), exact: true });
  await page.locator(".sk-project-memory").click();
  await button("仅看待核对").click({ timeout: 20000 });
  assert.equal(await memory.locator(".sk-memory-item").count(), 1);
  await button("核对更新").click();
  const select = memory.getByLabel(t("核对依据"), { exact: true });
  assert.equal(await select.locator("option").count(), 2);
  const evidence = "Check the second export.";
  await select.selectOption(evidence);
  assert.equal(await memory.locator(".sk-memory-evidence").innerText(), evidence);
  assert.ok((await memory.locator(".sk-memory-compare").innerText()).includes(before.text));
  assert.ok(await memory.locator(".sk-modal-body,.sk-memory-compare,.sk-modal-foot").evaluateAll(nodes =>
    nodes.every(node => node.scrollWidth <= node.clientWidth + 1)));
  await button("预览 AI 更新").click();
  const preview = await memory.locator("pre.sk-memory-preview").innerText();
  assert.deepEqual(JSON.parse(preview.split("\n").at(-1)), { original: before.text, evidence });
  assert.doesNotMatch(preview, /Keep both layouts|Unselected lesson|private-local-only|Check project decisions|taskId/);
  assert.equal(sent.length, 0);
  const summary = "Check both layouts and the second export.";
  await page.route("**/super-kanban/api/chat", route => route.fulfill({ contentType: "application/x-ndjson",
    body: [{ type: "start", model: "offline" }, { type: "delta", text: JSON.stringify({ summary }) }, { type: "done" }]
      .map(row => JSON.stringify(row)).join("\n") + "\n" }), { times: 1 });
  await button("确认生成建议").click();
  await button("采用文字").click();
  assert.equal(sent.length, 1);
  const request = sent.shift();
  assert.equal(request.input, preview);
  assert.deepEqual(Object.keys(request).sort(), ["expectedRoute", "input", "mode"]);
  assert.equal(await memory.getByLabel(t("记忆内容"), { exact: true }).inputValue(), summary);
  assert.deepEqual(stored(), before, "adoption only changes the draft");
  await button("还原原文").click();
  await button("确认有效并保存").click();
  await memory.locator('.sk-memory-item[data-state="active"]').filter({ hasText: before.text }).waitFor();
  assert.equal(await memory.locator(".sk-memory-queue").count(), 0);
  const saved = stored();
  assert.equal(saved.id, before.id);
  assert.equal(saved.text, before.text);
  assert.equal(saved.source.updatedAt, fresh.updatedAt);
  await button("关闭").click();
  await memory.waitFor({ state: "hidden" });
}
