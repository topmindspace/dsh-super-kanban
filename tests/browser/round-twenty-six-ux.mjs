import assert from "node:assert/strict";

const button = (root, name) => root.getByRole("button", { name, exact: true });

export async function verifyColumnDraftLifetime(page, fixture, language = "zh") {
  const en = language === "en", board = en ? "Tasks" : "任务";
  const project = fixture.readState().projects[0];
  const scope = page.getByRole("combobox", { name: en ? "Filter by project or workspace" : "按项目或工作区筛选" });
  const col = page.locator(".sk-col").first(), field = col.locator(".sk-col-quickadd input"), add = col.locator(".sk-col-add");
  // The actual service commits once; only the first HTTP acknowledgement is lost.
  await page.addInitScript(() => {
    const real = window.fetch.bind(window);
    const qa = window.__columnQA = { writes: [], drop: false, hold: false };
    window.fetch = async (url, options) => {
      const op = options?.method === "POST" && typeof options.body === "string" && JSON.parse(options.body);
      if (op?.op !== "task.create") return real(url, options);
      qa.writes.push(op.payload);
      const response = await real(url, options);
      if (qa.hold && response.ok) {
        qa.hold = false;
        await new Promise(resolve => { qa.release = resolve; });
      }
      if (!qa.drop || !response.ok) return response;
      qa.drop = false; await response.text(); throw new TypeError("Synthetic lost acknowledgement");
    };
  });
  await page.goto(fixture.url + "/?lang=" + language);
  await add.click(); const title = "Global draft " + language;
  await field.fill(title);
  const width = (n) => page.setViewportSize({ width: n, height: 900 });
  await width(540); await page.locator('[data-tier="narrow"]').waitFor();
  await page.getByRole("tab", { name: en ? /To do/ : /待办/ }).click();
  await button(page, en ? "Continue task draft" : "继续填写任务草稿").click();
  const form = page.getByRole("dialog", { name: en ? "New task" : "新建任务", exact: true });
  assert.equal(await form.getByLabel(en ? "Title" : "标题", { exact: true }).inputValue(), title);
  await page.keyboard.press("Escape"); await form.waitFor({ state: "hidden" });
  await width(1320); await add.waitFor();
  assert.equal(await field.count(), 1, "resizing the pane must not discard an unfinished quick add");
  assert.equal(await field.inputValue(), title);
  await page.locator("[data-sk-board-views] select").selectOption("list"); await button(page, board).click();
  assert.equal(await field.inputValue(), title, "same destination restores after changing views");
  await scope.selectOption(project.id); assert.equal(await field.count(), 0, "the editor cannot leak another scope's title");
  await add.click(); const scoped = "Project draft " + language; await field.fill(scoped);
  await scope.selectOption(""); assert.equal(await field.inputValue(), title);
  await page.evaluate(() => { window.__columnQA.drop = true; });
  await field.press("Enter");
  await page.waitForFunction(() => window.__columnQA.writes.length === 1 && !window.__columnQA.drop && !document.querySelector(".sk-col-quickadd input")?.readOnly);
  await page.locator("[data-sk-board-views] select").selectOption("list"); await button(page, board).click();
  assert.equal(await field.inputValue(), title);
  await field.press("Enter");
  await page.waitForFunction(() => window.__columnQA.writes.length === 2 && document.querySelector(".sk-col-quickadd input")?.value === "");
  const posted = await page.evaluate(() => window.__columnQA.writes);
  assert.equal(posted[0].requestId, posted[1].requestId);
  assert.ok(Object.hasOwn(posted[1], "ifMissingAt"));
  assert.equal(fixture.readState().tasks.filter(t => t.title === title).length, 1);
  await scope.selectOption(project.id); assert.equal(await field.inputValue(), scoped);
  await page.evaluate(() => { window.__columnQA.hold = true; });
  await field.press("Enter"); await page.waitForFunction(() => Boolean(window.__columnQA.release));
  await page.locator("[data-sk-board-views] select").selectOption("list"); await button(page, board).click();
  assert.ok(await field.evaluate(el => el.readOnly), "switching views can't start a second submit while the first is outstanding");
  await page.evaluate(() => window.__columnQA.release());
  await page.waitForFunction(() => window.__columnQA.writes.length === 3 && document.querySelector(".sk-col-quickadd input")?.value === "");
  assert.equal(fixture.readState().tasks.find(t => t.title === scoped)?.projectId, project.id);
  await field.fill("cancel this draft"); await button(col, en ? "Cancel" : "取消").click();
  await page.locator("[data-sk-board-views] select").selectOption("list"); await button(page, board).click(); await add.click();
  assert.equal(await field.inputValue(), "", "an explicitly discarded draft stays discarded");
}

export async function verifyExportResponse(page, fixture, language = "zh") {
  const en = language === "en", downloads = [];
  page.on("download", file => downloads.push(file));
  await page.goto(fixture.url + "/?lang=" + language);
  await button(page, en ? "More board actions" : "更多看板操作").click();
  await page.getByRole("menuitem", { name: en ? "Maintenance & backup" : "维护与备份" }).click();
  const action = button(page, en ? "Records only · Unencrypted, no files" : "只导出记录 · 明文，不含文件");
  const pattern = "**/super-kanban/api/export";
  const rejected = /未收到有效的看板备份|No valid board backup was received/;
  // A host fallback page or unrelated successful JSON response is not a usable backup.
  for (const [status, contentType, body] of [[200, "text/html", "<html>DSH shell</html>"],
    [200, "application/json", "<html>wrong MIME</html>"], [200, "application/json", '{"ok":true,"error":{"state":{}}}'],
    [200, "application/json", ""], [204, "application/json", ""]]) {
    await page.evaluate(() => { window.__exportPrev = document.querySelector(".sk-toasts .sk-toast:last-child"); });
    await page.route(pattern, route => route.fulfill({ status, contentType, body }));
    await action.click();
    await page.waitForFunction(() => {
      const toast = document.querySelector(".sk-toasts .sk-toast:last-child");
      return toast && toast !== window.__exportPrev;
    });
    assert.match(await page.locator(".sk-toasts .sk-toast").last().innerText(), rejected);
    assert.equal(await page.locator(".sk-toasts .sk-toast").filter({ hasText: rejected }).count(), 1,
      "repeat failures should refresh one notice instead of obscuring the controls");
    assert.equal(downloads.length, 0);
    await page.unroute(pattern);
  }
  const success = page.waitForEvent("download"); await action.click(); const file = await success;
  assert.match(file.suggestedFilename(), /^super-kanban-.*\.json$/);
  const chunks = []; for await (const chunk of await file.createReadStream()) chunks.push(chunk);
  const exported = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.ok(Array.isArray(exported.state.tasks)); assert.equal(exported.state.tasks.length, fixture.readState().tasks.length);
}
