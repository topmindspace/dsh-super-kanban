import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

export async function lessonSuggestion(page, url, language = "zh", mini = false) {
  const english = language === "en";
  const t = key => english ? en[key] : key;
  const api = url + "/super-kanban/api/";
  const read = async () => (await page.request.get(api + "state")).json();
  const command = async (op, payload) => {
    const res = await page.request.post(api + "command", { headers: { Origin: url }, data: { op, payload } });
    assert.ok(res.ok(), op + " " + res.status());
    return (await res.json()).data;
  };
  const project = await command("project.create", { name: "Print studio" });
  const create = (title, fields) => command("task.create", { projectId: project.id, status: "in_progress", title, ...fields });
  const original = await create("Spring poster", { acceptanceCriteria: "Inspect the printed colors", notes: "private source" });
  const prior = await command("task.accept", { id: original.id, expectedUpdatedAt: original.updatedAt });
  const target = await create(english ? "Publish poster" : "发布海报");
  const { storage } = await read();
  const add = (p, memory) => command("project.update", { id: p.id, expectedUpdatedAt: p.updatedAt,
    boardId: storage.boardId, patch: { memory } });
  const source = { taskId: prior.id, createdAt: prior.createdAt, updatedAt: prior.updatedAt };
  const lesson = english ? "Check poster dimensions" : "海报要核对像素";
  const linked = await add(project, { action: "fromAcceptance", kind: "lesson", source, acceptedAt: prior.acceptedAt, text: lesson });
  const other = await add(linked, { action: "add", kind: "lesson", source, text: english ? "Publish jobs" : "发布招聘信息" });
  await add(other, { action: "add", kind: "decision", text: "Save a matte sample" });
  const before = await read();
  const drawer = page.locator(".sk-drawer"), modal = page.locator(".sk-continue-modal");
  const button = (root, key) => root.getByRole("button", { name: t(key), exact: true });
  const action = key => button(modal, key).press("Enter");
  const field = key => modal.getByLabel(t(key), { exact: true });
  const draft = field("交接草稿"), prompt = field("继续任务的提示词");
  const picker = modal.locator(".sk-handoff-memory"), offered = picker.locator(".sk-lesson-suggestion");
  const checkbox = offered.getByRole("checkbox");
  const manual = "Proofread\n  Preserve these spaces  ";
  const writes = [];
  const observe = req => {
    if (req.method() === "POST" && req.url().startsWith(api)) writes.push(req.postDataJSON());
  };
  await page.addInitScript(() => {
    window.copies = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async value => { window.copies.push(value); },
    } });
  });
  await page.setViewportSize({ width: 1250, height: 850 });
  await page.goto(url + (mini ? "" : "/?lang=" + language));
  if (mini) await page.locator("[data-sk-view=board]").click();
  await page.locator('.sk-card[data-task-id="' + target.id + '"] .sk-card-open').click();
  page.on("request", observe);
  try {
    // Even if all revisions match, switching boards must prevent a
    // previously displayed single memory from reaching the clipboard.
    const related = drawer.locator(".sk-task-memories");
    await related.locator("summary").press("Enter");
    const otherBoard = route => route.request().headers()["if-none-match"] ? route.continue() :
      route.fulfill({ json: { ...before, storage: { ...storage, boardId: "another-board" } } });
    await page.route("**/super-kanban/api/state*", otherBoard);
    try {
      await button(related, "复制这条记忆").press("Enter");
      await related.getByRole("status").filter({ hasText: t("无法核对最新记忆，未复制。请刷新后重试。") }).waitFor();
      assert.deepEqual(await page.evaluate(() => window.copies), []);
    } finally { await page.unroute("**/super-kanban/api/state*", otherBoard); }
    await page.setViewportSize({ width: 320, height: 720 });
    await button(drawer, "继续此任务").press("Enter");
    await prompt.fill("Private host draft");
    await action("换工具续做");
    await checkbox.waitFor();
    assert.equal(await checkbox.isChecked(), false);
    assert.ok((await offered.innerText()).includes(t("本次交接引用这条经验")));
    assert.ok((await offered.innerText()).includes(prior.title));
    assert.ok((await offered.innerText()).includes(lesson));
    assert.match(await offered.locator(".sk-memory-reason").innerText(), english ? /Task title.*poster/ : /任务标题.*海报/);
    assert.doesNotMatch(await offered.innerText(), /private|printed colors|Publish jobs|招聘/);
    assert.ok(!((await draft.inputValue()).includes(lesson)));
    await draft.fill(manual);
    await action("复制交接稿");
    await page.waitForFunction(() => window.copies.length === 1);
    assert.deepEqual(await page.evaluate(() => window.copies), [manual]);

    await picker.locator("summary").press("Enter");
    const decision = picker.getByRole("checkbox", { name: /matte sample/ });
    await decision.waitFor();
    assert.equal(await picker.getByRole("checkbox", { name: new RegExp(lesson) }).count(), 1);
    await decision.press("Space");
    await checkbox.press("Space");
    assert.equal(await draft.inputValue(), manual);
    assert.ok(await picker.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await action("预览交接稿");
    const preview = await field("交接稿预览").inputValue();
    assert.ok(preview.startsWith(manual + "\n\n"));
    assert.ok(preview.includes("matte sample") && preview.endsWith(lesson));
    assert.equal(preview.split(lesson).length, 2);
    assert.doesNotMatch(preview, /private|Private|Spring poster|printed colors|Publish jobs|招聘|任务标题|Task title/);
    await action("复制交接稿");
    await page.waitForFunction(() => window.copies.length === 2);
    assert.deepEqual(await page.evaluate(() => window.copies), [manual, preview]);
    await command("task.move", { id: prior.id, expectedUpdatedAt: prior.updatedAt, status: "in_progress" });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await modal.getByRole("alert").waitFor();
    assert.equal(await button(modal, "复制交接稿").count(), 0);
    await action("移除引用");
    assert.equal(await draft.inputValue(), manual);
    assert.equal(await offered.count(), 0);
    await action("返回原草稿");
    assert.equal(await prompt.inputValue(), "Private host draft");
    assert.deepEqual(writes.filter(row => row.op !== "task.continuePrompt"), []);
    assert.doesNotMatch(JSON.stringify(writes), /private|Private|Spring poster|Check poster|像素|Proofread/);
    assert.deepEqual((await read()).projects, before.projects);
  } finally { page.off("request", observe); }
}
