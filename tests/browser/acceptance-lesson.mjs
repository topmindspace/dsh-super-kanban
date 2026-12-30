import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

export async function acceptanceLesson(page, url, language = "zh", mini = false) {
  const t = key => language === "en" ? en[key] : key;
  const api = url + "/super-kanban/api/";
  const command = async (op, payload) => {
    const res = await page.request.post(api + "command", { headers: { Origin: url }, data: { op, payload } });
    assert.equal(res.status(), 200, await res.text());
    return (await res.json()).data;
  };
  const read = async () => (await page.request.get(api + "state")).json();
  const project = await command("project.create", { name: "Folding workshop" });
  const create = (title, fields) => command("task.create", { projectId: project.id, title, status: "in_progress", ...fields });
  const criteria = "Both folded edges must align";
  const source = await create("Invitation proof", { acceptanceCriteria: criteria, notes: "private proof notes" });
  await command("task.move", { id: source.id, status: "done", expectedUpdatedAt: source.updatedAt });
  const target = await create("Print another batch");
  await command("project.update", { id: project.id, expectedUpdatedAt: project.updatedAt,
    patch: { memory: { action: "add", kind: "decision", text: "Keep a sample." } } });
  const writes = [];
  const observe = req => {
    if (req.method() !== "POST" || !req.url().startsWith(api)) return;
    if (req.url() === api + "delivery-files" && req.postDataJSON()?.action === "list") return;
    writes.push(req.url() === api + "command" ? req.postDataJSON() : { op: req.url().slice(api.length) });
  };
  const button = (root, key) => root.getByRole("button", { name: t(key), exact: true });
  const checks = page.locator(".sk-retro-checks");
  const row = task => checks.locator(".sk-retro-check").filter({ hasText: task.title });
  const drawer = page.locator(".sk-drawer");
  const open = drawer.locator(".sk-lesson-open");
  const editor = page.locator(".sk-lesson");
  const text = editor.getByLabel(t("记忆内容"), { exact: true });
  const expiry = editor.getByLabel(t("记忆有效期"), { exact: true });
  const save = button(editor, "确认保存到项目记忆");
  const lesson = "Fold a test copy before the full print run.";
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto(url + (mini ? "" : "/?lang=" + language));
  await page.locator("[data-sk-view=projects]").click();
  await page.locator(".sk-project-card").filter({ hasText: project.name }).locator(".sk-project-open").click();
  page.on("request", observe);
  try {
    await page.locator(".sk-project-retro").press("Enter");
    await page.setViewportSize({ width: 320, height: 740 });
    await checks.locator("summary").press("Enter");
    await row(source).waitFor();
    assert.equal(await checks.locator(".sk-review-lesson").count(), 0);
    await row(source).press("Enter");
    await button(drawer, "确认验收").waitFor();
    assert.equal(await open.count(), 0);
    await button(drawer, "确认验收").press("Enter");
    await open.waitFor();
    await page.keyboard.press("Escape");
    await checks.locator(".sk-review-lesson").press("Enter");
    await drawer.locator(".sk-lesson-open:focus").press("Enter");
    await editor.locator("textarea:focus").waitFor();
    assert.ok((await text.inputValue()).includes(criteria));
    assert.ok((await editor.innerText()).includes(source.title));
    assert.doesNotMatch(await editor.innerText(), /private proof/);
    assert.equal(await button(editor, "预览 AI 提炼").count(), 0);
    await page.keyboard.press("Escape");
    await drawer.locator(".sk-lesson-open:focus").press("Enter");
    await text.fill("Keep A  sample!");
    await editor.getByText(t("已有相同记忆，请核对后再保存。")).waitFor();
    assert.ok(await save.isDisabled());
    await text.fill("Proof at sample@example.org");
    assert.ok(await save.isDisabled());
    await text.fill(lesson);
    await expiry.fill("2000-01-01");
    assert.ok(await save.isDisabled());
    await expiry.fill("2099-02-05");
    await page.keyboard.press("Escape");
    await button(editor, "继续编辑").press("Enter");
    assert.equal(await text.inputValue(), lesson);
    assert.deepEqual(writes.map(write => write.op), ["task.confirmCompleted"]);

    // A different window edits the accepted card without invalidating the
    // receipt. Retain the user's wording, but require a fresh review.
    const card = (await read()).tasks.find(item => item.id === source.id);
    const updated = await command("task.update", { id: card.id, expectedCreatedAt: card.createdAt,
      expectedUpdatedAt: card.updatedAt, patch: { notes: "private new notes" } });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    const review = button(editor, "按最新依据重新核对");
    await review.waitFor();
    assert.ok(await save.isDisabled());
    assert.deepEqual(await editor.locator(".sk-modal-body,.sk-modal-foot,.sk-memory-form,.sk-memory-check")
      .evaluateAll(nodes => nodes.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className)), []);
    await review.press("Enter");
    assert.equal(await text.inputValue(), lesson);
    assert.equal(await expiry.inputValue(), "2099-02-05");
    await save.press("Enter");
    await editor.waitFor({ state: "detached" });
    await drawer.locator(".sk-task-memories").waitFor();
    const state = await read();
    const memories = state.projects.find(item => item.id === project.id).memories;
    assert.equal(memories.length, 2);
    const saved = memories.find(item => item.kind === "lesson");
    assert.equal(saved.text, lesson);
    assert.deepEqual(saved.source, { taskId: updated.id, createdAt: updated.createdAt, updatedAt: updated.updatedAt });
    assert.equal(saved.expiresOn, "2099-02-05");
    assert.equal(state.tasks.find(item => item.id === source.id).updatedAt, updated.updatedAt);

    await page.keyboard.press("Escape");
    await checks.locator(".sk-review-lesson:focus").waitFor();
    await row(target).press("Enter");
    await button(drawer, "继续此任务").press("Enter");
    const handoff = page.locator(".sk-continue-modal");
    await button(handoff, "换工具续做").press("Enter");
    const draft = handoff.getByLabel(t("交接草稿"), { exact: true });
    await draft.fill("Prepare the next print run.");
    const picker = handoff.locator(".sk-handoff-memory");
    await picker.locator("summary").press("Enter");
    const choice = picker.getByRole("checkbox", { name: /Fold a test copy/ });
    await choice.waitFor();
    assert.equal(await picker.locator(":checked").count(), 0);
    await choice.press("Space");
    await button(handoff, "预览交接稿").press("Enter");
    const preview = await handoff.getByLabel(t("交接稿预览"), { exact: true }).inputValue();
    assert.ok(preview.endsWith(lesson));
    assert.doesNotMatch(preview, /private|Both folded edges|Invitation proof|Keep a sample/);
    assert.deepEqual(writes.map(write => write.op).filter(op => op !== "task.continuePrompt"),
      ["task.confirmCompleted", "project.update"]);
    assert.doesNotMatch(JSON.stringify(writes), /private|Both folded edges|Invitation proof|Prepare the next/);
  } finally { page.off("request", observe); }
}
