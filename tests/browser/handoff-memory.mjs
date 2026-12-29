import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

export async function handoffMemory(page, url, language = "zh", mini = false) {
  const t = key => language === "en" ? en[key] : key;
  const api = url + "/super-kanban/api/";
  const command = async (op, payload) => {
    const response = await page.request.post(api + "command", { headers: { Origin: url }, data: { op, payload } });
    assert.ok(response.ok(), await response.text());
    return (await response.json()).data;
  };
  const project = await command("project.create", { name: "Print room" });
  const make = title => command("task.create", { title, projectId: project.id, status: "in_progress" });
  const card = await make("Print leaflets"), source = await make("Exhibit map");
  const add = (p, memory) => command("project.update", { id: p.id, expectedUpdatedAt: p.updatedAt,
    patch: { memory: { action: "add", kind: "decision", ...memory } } });
  const linked = await add(project, { text: "Use the south entrance", source: {
    taskId: source.id, createdAt: source.createdAt, updatedAt: source.updatedAt } });
  const latest = await add(linked, { text: "Print both sides" });
  await add(await command("project.create", { name: "Elsewhere" }), { text: "Different event" });
  const modal = page.locator(".sk-continue-modal"), picker = modal.locator(".sk-handoff-memory");
  const button = key => modal.getByRole("button", { name: t(key), exact: true });
  const field = key => modal.getByLabel(t(key), { exact: true });
  const original = field("继续任务的提示词"), draft = field("交接草稿"), preview = field("交接稿预览");
  const manual = "Proofread the map\n  Keep this line.  ";
  const writes = [];
  const observe = request => {
    if (request.method() === "POST" && request.url().startsWith(api)) writes.push(request.postDataJSON());
  };
  await page.addInitScript(() => {
    window.copies = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async value => {
      if (window.stall) return new Promise((_, reject) => { window.rejectWrite = reject; });
      window.copies.push(value);
    } } });
    document.execCommand = () => false;
  });
  await page.setViewportSize({ width: 1250, height: 850 });
  await page.goto(url + (mini ? "" : "/?lang=" + language));
  if (mini) await page.locator("[data-sk-view=board]").click();
  await page.locator('.sk-card[data-task-id="' + card.id + '"] .sk-card-open').click();
  await page.setViewportSize({ width: 320, height: 720 });
  page.on("request", observe);
  try {
    await page.locator(".sk-drawer").getByRole("button", { name: t("继续此任务"), exact: true }).click();
    await original.fill("Private host draft");
    await button("换工具续做").press("Enter");
    await draft.fill(manual);
    await picker.locator("summary").press("Enter");
    await picker.getByRole("checkbox", { name: /Print both sides/ }).waitFor();
    assert.equal(await picker.getByRole("checkbox").count(), 2);
    assert.equal(await picker.locator(":checked").count(), 0);
    await picker.getByRole("checkbox", { name: /Print both sides/ }).press("Space");
    await picker.getByRole("checkbox", { name: /south entrance/ }).check();
    await button("预览交接稿").press("Enter");
    const reviewed = await preview.inputValue();
    assert.ok(reviewed.startsWith(manual + "\n\n"));
    assert.match(reviewed, /Print both sides[\s\S]*Use the south entrance/);
    assert.doesNotMatch(reviewed, /Different event|Private host draft/);
    assert.ok(await preview.evaluate(element => element.readOnly));
    assert.ok(await modal.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
    assert.deepEqual(await page.evaluate(() => window.copies), []);
    await button("返回修改").click();
    assert.equal(await draft.inputValue(), manual);
    await button("预览交接稿").click();
    await button("复制交接稿").click();
    await page.waitForFunction(() => window.copies.length === 1);
    assert.deepEqual(await page.evaluate(() => window.copies), [reviewed]);

    await page.evaluate(() => { window.stall = true; });
    await button("复制交接稿").click();
    await page.waitForFunction(() => !!window.rejectWrite);
    assert.ok(await button("返回原草稿").isDisabled());
    await page.evaluate(() => { window.stall = false; window.rejectWrite(new Error("denied")); });
    await page.waitForFunction(() => {
      const field = document.querySelector(".sk-continue-modal textarea");
      return field === document.activeElement && field.selectionStart === 0 && field.selectionEnd === field.value.length;
    });
    assert.equal(await preview.inputValue(), reviewed);
    await modal.getByText(t("浏览器拦截了剪贴板，请手动选择文本复制"), { exact: true }).waitFor();

    // Keep the rendered snapshot one poll behind the second window.
    const hold = route => route.request().headers()["if-none-match"] ? route.fulfill({ status: 304 }) : route.continue();
    await page.route("**/super-kanban/api/state*", hold);
    try {
      await command("task.update", { id: source.id, expectedCreatedAt: source.createdAt, expectedUpdatedAt: source.updatedAt,
        patch: { title: "New map" } });
      const fresh = await (await page.request.get(api + "state")).json();
      assert.equal(fresh.projects.find(p => p.id === project.id).updatedAt, latest.updatedAt);
      await button("复制交接稿").click();
      await modal.getByRole("alert").waitFor();
      assert.deepEqual(await page.evaluate(() => window.copies), [reviewed]);
      assert.equal(await draft.inputValue(), manual);
      await button("移除引用").click();
      await button("复制交接稿").click();
      await page.waitForFunction(() => window.copies.length === 2);
      assert.deepEqual(await page.evaluate(() => window.copies), [reviewed, manual]);
    } finally { await page.unroute("**/super-kanban/api/state*", hold); }
    await button("返回原草稿").click();
    assert.equal(await original.inputValue(), "Private host draft");
    assert.deepEqual(writes.filter(row => row.op !== "task.continuePrompt"), []);
    assert.doesNotMatch(JSON.stringify(writes), /south entrance|Proofread|Private host draft/);
  } finally { page.off("request", observe); }
}
