import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

export async function verifyFilteredSources(page, fixture, lang) {
  const t = label => lang === "en" ? en[label] : label;
  const button = (root, label) => root.getByRole("button", { name: t(label), exact: true });
  const command = async (op, payload) => {
    const response = await page.request.post(fixture.url + "/super-kanban/api/command", {
      headers: { Origin: fixture.url }, data: { op, payload },
    });
    assert.ok(response.ok(), op + " " + response.status());
    return (await response.json()).data;
  };
  const project = await command("project.create", { name: "Proofing" });
  const source = await command("task.create", { title: "Scope confidential source", projectId: project.id,
    tags: ["later"], notes: "Hidden source body" });
  await command("project.update", { id: project.id, expectedUpdatedAt: project.updatedAt, patch: { memory: {
    action: "add", kind: "decision", text: "Hidden approved memory", source: {
      taskId: source.id, createdAt: source.createdAt, updatedAt: source.updatedAt,
    },
  } } });
  const file = "proof.pdf";
  const report = await command("task.create", { title: "Scope visible report", projectId: project.id, reportedFiles: [file] });
  const base = { id: report.id, expectedCreatedAt: report.createdAt, key: JSON.stringify(["reported", file]) };
  const first = await command("task.delivery", { ...base, action: "register", note: "Draft",
    expectedUpdatedAt: report.updatedAt, versionId: null });
  await command("task.delivery", { ...base, action: "revise", note: "Adjust margins",
    expectedUpdatedAt: first.updatedAt, versionId: first.deliverySeries[0].versions[0].id });
  await page.addInitScript(project => {
    localStorage.setItem("dsh-super-kanban:filters", JSON.stringify({
      project, query: "Scope", hiddenTags: ["later"], tools: ["dsh"],
    }));
    localStorage.setItem("dsh-super-kanban:view:page", "board");
  }, project.id);
  await page.setViewportSize({ width: lang === "en" ? 370 : 1240, height: 830 });
  await page.goto(fixture.url + "/?lang=" + lang);
  const memory = page.locator(".sk-memory");
  const hidden = memory.locator('[data-state="hidden"]');
  const assertHidden = async () => {
    await hidden.waitFor();
    assert.doesNotMatch(await memory.innerText(), /confidential|Hidden approved memory|Hidden source body/);
    assert.equal(await memory.locator('[aria-label*="Hidden"]').count(), 0);
    assert.equal(await button(memory, "转为手动记录").count(), 0);
    assert.equal(await button(memory, "编辑").count(), 0);
  };
  await page.locator(".sk-project-memory").waitFor();
  assert.equal(await page.locator('[data-sk-view="attention"] .sk-view-count').count(), 0);
  assert.doesNotMatch(await page.locator("body").innerText(), /proof\.pdf|Adjust margins/);
  await page.locator(".sk-project-memory").click();
  await assertHidden();
  await button(memory, "关闭").click();
  await page.locator('[data-sk-view="today"]').click();
  const brief = page.locator(".sk-brief");
  await brief.locator(":scope > summary").click();
  await brief.locator(".sk-brief-stats").waitFor();
  assert.ok(!(await brief.innerText()).includes(t("交付物需修改")));
  await button(brief, "项目记忆").click();
  await assertHidden();
  await button(hidden, "查看筛选").click();
  await page.locator(".sk-hidden-tags button").click();
  await page.keyboard.press("Escape");
  await button(brief, "项目记忆").click();
  await memory.locator('[data-state="active"]').getByText("Hidden approved memory", { exact: true }).waitFor();
  await memory.getByRole("checkbox").check();
  await memory.locator(".sk-modal-foot .primary").click();
  await memory.locator(".sk-memory-preview").getByText(/Hidden approved memory/).waitFor();
  await button(memory, "返回").click();
  await button(memory, "关闭").click();
  const trigger = button(brief, "查看待处理版本");
  assert.doesNotMatch(await page.locator(".sk-today-view").innerText(), /proof\.pdf/);
  await trigger.press("Enter");
  const queue = page.locator(".sk-version-queue");
  await queue.getByText(t("另有 {0} 个版本被工具筛选隐藏").replace("{0}", "1")).waitFor();
  assert.doesNotMatch(await queue.innerText(), /proof.pdf/);
  await button(queue, "仅本次显示这些版本").click();
  const entry = queue.locator(".sk-version-target");
  await entry.getByText(/proof.pdf/).waitFor();
  await entry.click();
  const review = page.locator(".sk-delivery-review");
  await review.getByText("Adjust margins", { exact: true }).waitFor();
  await review.getByText(t("文字引用，未核实"), { exact: false }).waitFor();
  await page.keyboard.press("Escape");
  await review.waitFor({ state: "hidden" });
  assert.ok(await entry.evaluate(el => document.activeElement === el));
  await page.keyboard.press("Escape");
  await queue.waitFor({ state: "hidden" });
  assert.ok(await trigger.evaluate(el => document.activeElement === el));
  const restored = await page.evaluate(() => JSON.parse(localStorage.getItem("dsh-super-kanban:filters")));
  assert.equal(restored.project, project.id);
  assert.equal(restored.query, "Scope");
  assert.deepEqual(restored.tools, ["dsh"]);
  await command("task.delete", { id: source.id, expectedUpdatedAt: source.updatedAt });
  await button(brief, "项目记忆").click();
  await button(memory.locator('[data-state="missing"]'), "转为手动记录").click();
  await button(memory, "确认转为手动记录").click();
  await memory.locator('[data-state="active"]').waitFor();
  assert.ok(!fixture.readState().projects[0].memories[0].source);
  await button(memory, "关闭").click();
  await page.locator(".sk-active-filters .sk-filter-pill").first().click();
  await page.locator("[data-sk-board-views] select").selectOption("artifacts");
  const search = page.getByRole("searchbox", { name: t("搜索文件、引用、路径或任务") });
  await search.fill("proof.pdf");
  const reference = page.locator('.sk-artifact-row[data-kind="reported"]');
  await reference.getByText(file, { exact: true }).waitFor();
  assert.equal(await reference.locator(".sk-artifact").count(), 0);
  await search.fill("not-here");
  await page.getByText(t("没有匹配的文件或引用"), { exact: true }).waitFor();
  await button(page, "清除文件筛选").click();
  await reference.waitFor();
  assert.ok(await search.evaluate(el => document.activeElement === el));
  // Registering a revision removes the old button from this filtered list.
  await search.fill("proof.pdf");
  const states = page.getByRole("combobox", { name: t("版本验收状态") });
  await states.selectOption("revise");
  await reference.locator(".sk-version-open").press("Enter");
  await button(review, "登记新版本").click();
  await review.getByRole("textbox", { name: t("版本说明") }).fill("Margins corrected");
  await button(review, "登记版本").click();
  await review.locator('[data-version="2"]').waitFor();
  await review.locator('[data-version="1"]').getByText("Adjust margins").waitFor();
  // The dialog renders the command result before the board list refreshes.
  // Exercise fallback focus only once the original trigger is actually gone.
  await reference.waitFor({ state: "detached" });
  await button(review, "关闭").click();
  await review.waitFor({state:"hidden"});
  await page.waitForFunction(() => document.activeElement?.matches(".sk-delivery-controls input[type=search]"));
  assert.equal(await search.inputValue(), "proof.pdf");
  assert.equal(await states.inputValue(), "revise");
  assert.equal(await reference.count(), 0);
  await states.selectOption("pending");
  await reference.waitFor();

  // A restored task with the same ID may not replace a draft's displayed source.
  await page.locator('[data-sk-view="board"]').click();
  await page.locator(".sk-project-memory").click();
  await button(memory, "新增记忆").click();
  const pick = memory.getByRole("combobox", {name:t("来源任务")});
  await pick.selectOption(report.id);
  const original = fixture.readState().tasks.find(task => task.id === report.id);
  await command("task.update", { id: report.id, expectedUpdatedAt: original.updatedAt, patch: {notes:"Updated report notes"} });
  await memory.getByRole("alert").first().waitFor();
  assert.equal(await pick.locator("option:checked").innerText(), t("来源有更新"));
  assert.ok(await button(memory, "保存记忆").isDisabled());
  await pick.selectOption(report.id);
  assert.ok(await button(memory, "保存记忆").isEnabled());
  const originalText = await memory.getByRole("textbox", {name:t("记忆内容")}).inputValue();
  assert.match(originalText, /Updated report notes/);
  const state = fixture.readState();
  const next = state.tasks.find(task => task.id === report.id);
  next.createdAt = new Date(Date.parse(report.createdAt) - 86400000).toISOString();
  next.title = "Scope replacement report";
  const backup = {state};
  await command("backup.restore", {backup, ...await command("backup.preview", {backup})});
  await memory.getByRole("alert").first().waitFor();
  assert.equal(await pick.locator("option:checked").innerText(), t("来源任务已不存在"));
  assert.ok(await button(memory, "保存记忆").isDisabled());
  assert.equal(await memory.getByRole("textbox", {name:t("记忆内容")}).inputValue(), originalText);
  await pick.selectOption(report.id);
  assert.equal(await pick.locator("option:checked").innerText(), next.title);
  assert.ok(await button(memory, "保存记忆").isDisabled(), "restoring a board also invalidates the original project revision");
}
