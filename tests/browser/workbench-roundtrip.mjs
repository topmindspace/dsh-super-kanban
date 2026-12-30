import assert from "node:assert/strict";
import en from "../../locales/en.mjs";
import { verifyIncompleteDate } from "./reviewed-inputs.mjs";

function testWorkspace(page, url, language) {
  const t = key => language === "en" ? en[key] : key;
  const button = (key, root = page) => root.getByRole("button", { name: t(key), exact: true }).first();
  const state = async () => (await page.request.get(url + "/super-kanban/api/state")).json();
  const view = name => page.locator('[data-sk-view="' + name + '"]').click();
  const fits = async root => assert.equal(await root.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
  return { t, button, state, view, fits };
}

// An example is an editable, unsaved draft. Switching entry points must not
// duplicate it, lose the date on Escape, or drop edits to the checklist.
export async function verifyDraftTransfer(page, url, language) {
  const { t, button, state, view, fits } = testWorkspace(page, url, language);
  await page.setViewportSize({ width: 340, height: 680 });
  await page.goto(url + "/?lang=" + language);
  const box = page.locator(".sk-personal-capture");
  await button("准备周日读书会", box).click();
  await button("明天", box).click();
  await fits(box);
  const title = await box.locator("input").inputValue();
  const lines = await box.locator("textarea").inputValue();
  const form = page.getByRole("dialog", { name: t("新建任务") });
  await button("写下第一件事").click();
  await fits(form);
  const date = await form.locator("input[type=date]").inputValue();
  assert.ok(date);
  const steps = form.getByLabel(t("计划步骤"));
  assert.equal(await steps.inputValue(), lines);
  await page.keyboard.press("Escape");
  await form.waitFor({ state: "hidden" });
  assert.equal(await box.locator("textarea").inputValue(), lines);
  assert.equal((await state()).tasks.length, 0);
  await button("写下第一件事").click();
  assert.equal(await form.locator("input[type=date]").inputValue(), date);
  await steps.fill("Same\nSame.");
  assert.ok(await button("创建任务", form).isDisabled());
  await steps.fill("Book room\nCheck access");
  await verifyIncompleteDate(page, form.locator("input[type=date]"), () => button("创建任务", form).click());
  await button("创建任务", form).click();
  await page.locator(".sk-card-open").filter({ hasText: title }).waitFor();
  await view("today");
  assert.equal(await box.locator("input").inputValue(), "");
  const board = await state();
  assert.equal(board.tasks.length, 1);
  assert.equal(board.tasks[0].dueDate, date);
  assert.deepEqual(board.tasks[0].subtasks.map(step => step.text), ["Book room", "Check access"]);

  // A paste is a source of notes, not proof of ownership or completion.
  await button("会话收件箱").click();
  await button("从其他工具建卡").click();
  const pi = page.getByRole("checkbox", { name: t("也查找 {0}").replace("{0}", "pi") });
  assert.equal(await pi.isChecked(), false);
  await pi.check();
  await button("粘贴回复建卡").click();
  const answer = language === "zh" ? "标题：" + title + "\n进展：确认了座位数量\n下一步：联系志愿者" :
    "Title: " + title + "\nProgress: Confirmed seat count\nNext: Call volunteers";
  await page.getByLabel(t("最终回复"), { exact: true }).fill(answer);
  await button("本地提取").click();
  await button("核对这张卡").click();
  await button("保存进展").click();
  await page.locator(".sk-drawer").waitFor();
  const updated = (await state()).tasks;
  assert.equal(updated.length, 1);
  assert.equal(updated[0].id, board.tasks[0].id);
  assert.equal(updated[0].status, "backlog");
  assert.equal(updated[0].externalRefs?.length || 0, 0);
  assert.ok(updated[0].notes.includes(language === "zh" ? "座位数量" : "seat count"));
  await button("继续此任务", page.locator(".sk-drawer")).click();
  await button("换工具续做").click();
  const handoff = page.getByLabel(t("交接草稿"), { exact: true });
  const text = await handoff.inputValue();
  assert.ok(text.includes(title) && text.includes("Book room"));
  assert.ok(!text.includes(board.tasks[0].id));
  await handoff.fill("Check with team");
  await button("返回原草稿").click();
  // This is a standalone personal card with no destination session.
  // Only the copy path is available. Reopening must recover our edit.
  await handoff.waitFor({ state: "hidden" });
  await button("换工具续做").click();
  assert.equal(await handoff.inputValue(), "Check with team");
  assert.equal((await state()).tasks[0].updatedAt, updated[0].updatedAt);
}

export async function verifyProjectPlanning(page, url, language) {
  const { t, button, state, view, fits } = testWorkspace(page, url, language);
  await page.setViewportSize({ width: 375, height: 700 });
  await page.goto(url + "/?lang=" + language);
  await view("projects");
  const before = await state();
  const planner = page.locator(".sk-planner");
  await page.locator(".sk-project-plan").first().click();
  await planner.locator(".sk-planner-goal").fill("Plan the reading club");
  await button("预览 AI 拆分").click();
  const summary = planner.locator(".sk-plan-confirmation");
  assert.ok((await summary.innerText()).includes("Plan the reading club"));
  assert.equal(await planner.locator("pre").isVisible(), false);
  await planner.locator(".sk-planner-source > summary").click();
  const prompt = await planner.locator("pre").innerText();
  assert.ok(prompt.includes("Plan the reading club"));
  assert.ok(!prompt.includes(before.projects[0].name));
  assert.ok(!prompt.includes(before.tasks[0].title));
  await button("发送这一次").click();
  const rows = planner.locator(".sk-planner-row");
  await rows.nth(1).waitFor();
  await fits(planner);
  assert.equal((await state()).tasks.length, before.tasks.length);
  await rows.first().locator("input[type=text]").fill("Confirm seating plan");
  await rows.nth(1).locator("input[type=checkbox]").uncheck();
  const details = rows.first().locator(".sk-planner-details");
  assert.equal(await details.evaluate(el => el.open), false);
  await details.locator("summary").press("Enter");
  const goal = details.getByLabel(t("任务目标 {0}").replace("{0}", "1"), { exact: true });
  const criteria = details.getByLabel(t("验收条件 {0}").replace("{0}", "1"), { exact: true });
  const goalText = "Keep the front row accessible", testText = "Verify aisle clearance\nConfirm ramp access";
  await goal.fill(goalText);
  await criteria.fill("x".repeat(601));
  assert.equal((await criteria.inputValue()).length, 601);
  assert.ok(await planner.getByRole("button", { name: t("确认添加 {0} 项任务").replace("{0}", "1") }).isDisabled());
  assert.match(await rows.first().getByRole("alert").innerText(), /600/);
  await criteria.fill(testText);
  await fits(details);
  await fits(planner);
  await verifyIncompleteDate(page, rows.first().locator("input[type=date]"), () =>
    planner.getByRole("button", { name: t("确认添加 {0} 项任务").replace("{0}", "1") }).click());
  await planner.getByRole("button", { name: t("确认添加 {0} 项任务").replace("{0}", "1") }).click();
  await planner.locator(".sk-brief-row").click();
  await page.locator(".sk-drawer").getByText("Check booking", { exact: true }).first().waitFor();
  const after = await state();
  assert.equal(after.tasks.length, before.tasks.length + 1);
  const task = after.tasks.find(item => item.title === "Confirm seating plan");
  assert.equal(task.projectId, before.projects[0].id);
  assert.equal(task.goal.text, goalText);
  assert.equal(task.acceptanceCriteria, testText);
  assert.deepEqual(task.subtasks.map(item => item.text), ["Confirm headcount", "Check booking"]);
  await page.keyboard.press("Escape");
  await view("board");
  await page.locator(".sk-view-picker select").selectOption("list");
  await button("按项目").click();
  const section = page.locator(".sk-workspace-group").filter({ hasText: task.title });
  assert.ok((await section.locator("summary").innerText()).includes(before.projects[0].name));
  await fits(section);

  // Opt in to just the saved task, excluding its steps and the other task.
  await view("projects");
  await page.locator(".sk-project-plan").first().click();
  await planner.locator(".sk-planner-goal").fill("Coordinate follow-up");
  await planner.locator(".sk-planner-context > summary").click();
  assert.equal(await planner.locator("[data-plan-kind] input:checked").count(), 0);
  await planner.locator("[data-plan-kind=task]").filter({ hasText: task.title }).locator("input").check();
  await button("预览 AI 拆分").click();
  assert.ok((await summary.innerText()).includes(task.title));
  await planner.locator(".sk-planner-source > summary").click();
  const selected = await planner.locator("pre").innerText();
  assert.ok(selected.includes(task.title));
  for (const privatePart of [task.id, task.projectId, before.tasks[0].title, "Check booking", "Confirm headcount",
    goalText, ...testText.split("\n")])
    assert.ok(!selected.includes(privatePart));
  await fits(planner);
  assert.equal((await state()).tasks.length, after.tasks.length);
}

export async function verifyCrossToolUpdates(page, url, language, beforePi) {
  const { t, button, state, view, fits } = testWorkspace(page, url, language);
  await page.setViewportSize({ width: 390, height: 750 });
  const before = await state();
  const club = before.projects.find(project => project.name === "Reading club");
  const target = before.tasks.find(item => item.title === "Event check-in" && (!club || item.projectId === club.id));
  const open = async () => {
    await page.goto(url + "/?lang=" + language);
    await view("projects");
    await page.locator(club ? '.sk-project-open[aria-label*="Reading club"]' : ".sk-project-open").first().click();
    await button("查看本地会话").click();
    await fits(page.locator(".sk-connection-tabs"));
  };
  const link = async () => {
    await button("核对这张卡").click();
    await button("关联并保存进展").click();
    await page.locator(".sk-drawer").waitFor();
    const current = await state();
    assert.equal(current.tasks.length, before.tasks.length);
    const task = current.tasks.find(item => item.id === target.id);
    assert.equal(task.status, target.status);
    assert.equal(task.title, target.title);
    return task;
  };
  await open();
  await button("新会话汇总").click();
  const combined = page.locator(".sk-combined-view");
  const choices = combined.locator(".sk-overview-session-title");
  await choices.nth(1).waitFor();
  assert.equal(await choices.count(), 2);
  assert.ok(!(await combined.innerText()).includes("Tested scanner"));
  await fits(page.locator(".sk-source-mode-tabs"));
  await choices.filter({ hasText: "Grok Build" }).click();
  await page.locator(".sk-source-row[data-chosen=true]").filter({ hasText: "Grok Build" }).waitFor();
  assert.equal((await state()).tasks.length, before.tasks.length);
  await button("粘贴回复提取").click();
  await page.getByLabel(t("最终回复"), { exact: true }).fill("Title: Event check-in\nProgress: Reviewed groups\nNext: Time the scanner");
  await button("本地提取").click();
  const first = await link();
  assert.deepEqual(first.externalRefs.map(ref => ref.tool), ["grok"]);
  await beforePi?.();

  await open();
  await button("新会话汇总").click();
  await choices.first().waitFor();
  assert.equal(await choices.count(), 1);
  await choices.filter({ hasText: "pi" }).click();
  await page.locator(".sk-source-row[data-chosen=true]").filter({ hasText: "pi" }).waitFor();
  await button("从正文提取").click();
  await button("梳理全部轮次").click();
  await button("只看最近一轮").waitFor();
  const task = await link();
  assert.deepEqual(task.externalRefs.map(ref => ref.tool).sort(), ["grok", "pi"]);
  assert.ok(task.notes.includes("Reviewed groups") && task.notes.includes("Tested scanner"));
  assert.deepEqual(task.nextSteps, ["Time the scanner", "Check manual entries"]);
  await button("继续此任务", page.locator(".sk-drawer")).click();
  await button("换工具续做").click();
  const handoff = await page.getByLabel(t("交接草稿"), { exact: true }).inputValue();
  assert.ok(handoff.includes("Grok Build") && handoff.includes("pi"));
  assert.ok(!handoff.includes("private-never-show"));
  for (const ref of task.externalRefs) assert.ok(!handoff.includes(ref.nativeId) && !handoff.includes(ref.directory));
}

// Move a personal task out of Today, then find and reschedule it without
// changing views. A partially edited date must cause no write.
export async function verifyReschedule(page, url, language) {
  const { t, button, state, fits } = testWorkspace(page, url, language);
  await page.setViewportSize({ width: 320, height: 690 });
  await page.goto(url + "/?lang=" + language);
  const title = "Collect reader feedback";
  const field = page.locator(".sk-personal-capture .sk-capture-line input");
  await field.fill(title);
  await field.press("Enter");
  const item = page.locator(".sk-today-row").filter({ hasText: title });
  await item.click();
  const drawer = page.locator(".sk-drawer");
  const date = drawer.locator(".sk-drawer-schedule");
  const choose = date.locator(".sk-date-trigger");
  const original = (await state()).tasks[0];
  await date.waitFor();
  assert.equal(await page.locator(".sk-toast-undo").count(), 0);
  await choose.click();
  const input = date.locator("input[type=date]");
  await input.press("Escape");
  assert.ok(await choose.evaluate(el => el === document.activeElement && el.getAttribute("aria-expanded") === "false"));
  await choose.click();
  await input.fill("2099-07-09");
  await fits(date);
  await button("取消", date).click();
  assert.equal((await state()).tasks[0].updatedAt, original.updatedAt);
  await choose.click();
  await input.fill("2099-07-09");
  await button("保存", date).click();
  await choose.filter({ hasText: "2099-07-09" }).waitFor();
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "hidden" });
  await page.locator(".sk-upcoming-toggle").click();
  await fits(page.locator(".sk-coming-up"));
  await page.locator(".sk-upcoming-row").filter({ hasText: title }).click();
  await button("今天", date).click();
  await drawer.locator('[data-urgency="today"]').waitFor();
  await choose.click();
  await fits(date);
  await button("清除到期日", date).click();
  await date.getByRole("button", { name: t("今天"), exact: true }).waitFor();
  const current = (await state()).tasks;
  assert.equal(current.length, 1);
  assert.equal(current[0].id, original.id);
  assert.ok(!current[0].dueDate);
  assert.equal(current[0].status, original.status);
  await page.keyboard.press("Escape");
  await item.waitFor();
  assert.equal(await page.locator(".sk-upcoming-toggle").count(), 0);
}

// Only the browser clock is advanced. The real service stores the chosen
// date and the reviewed links. No host clock, private source or model is used.
export async function verifyMultiDay(page, url, language) {
  const { t, button, state, view, fits } = testWorkspace(page, url, language);
  const advance = async day => {
    const stamp = await page.evaluate(n => new Date(2026, 11, n, 10).getTime(), day);
    await page.clock.setFixedTime(stamp);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  };
  await advance(28);
  const before = await state();
  const clubId = before.projects.find(project => project.name === "Reading club").id;
  const owner = before.tasks.find(task => task.title === "Event check-in" && task.projectId === clubId);
  const copy = before.tasks.find(task => task.title === owner.title && task.projectId !== clubId);
  await verifyCrossToolUpdates(page, url, language, () => advance(29));
  await advance(31);
  await page.goto(url + "/?lang=" + language);
  await view("today");
  await page.getByLabel(t("按项目或工作区筛选"), { exact: true }).selectOption("");
  const today = page.locator(".sk-today-view");
  const row = id => today.locator('.sk-today-row[data-task-id="' + id + '"]');
  const drawer = page.locator(".sk-drawer");
  const field = drawer.locator(".sk-followup-trigger");
  const close = async () => {
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden" });
  };
  await row(owner.id).click();
  await field.click();
  const date = drawer.getByLabel(t("跟进日期"), { exact: true });
  assert.equal(await date.inputValue(), "2027-01-01");
  await fits(drawer.locator(".sk-drawer-schedule"));
  await button("明天提醒", drawer).click();
  await field.filter({ hasText: "2027-01-01" }).waitFor();
  await close();
  await row(owner.id).locator("..").locator(".sk-today-pick").click();
  await today.locator(".sk-today-chip").waitFor();
  await advance(32);
  const previous = today.locator(".sk-focus-previous");
  await previous.locator("summary").click();
  assert.ok((await previous.innerText()).includes("Reading club"));
  await fits(previous);
  // After a weekend we still need to make an explicit choice. A focus
  // carry-over must not swallow the other project's due or blocked card.
  await advance(35);
  await today.locator('time[datetime="2027-01-04"]').first().waitFor();
  await previous.locator("summary").click();
  assert.ok((await previous.innerText()).includes("2026-12-31"));
  await fits(today);
  assert.equal(await today.locator('[data-group=followup] .sk-today-row').count(), 2);
  assert.equal(await row(copy.id).count(), 1);
  assert.equal(await row(owner.id).count(), 1);
  assert.ok((await row(copy.id).innerText()).includes("Training"));
  assert.ok((await row(copy.id).innerText()).includes(t("跟进提醒")));
  assert.equal(await today.locator(".sk-today-row").filter({ hasText: "Send invitation" }).count(), 1);
  assert.equal(await today.locator(".sk-today-row").filter({ hasText: "Archive old venue" }).count(), 0);
  await button("加入今天，保留原到期日", previous).click();
  const focus = today.locator(".sk-today-chip");
  await focus.waitFor();
  assert.equal(await row(owner.id).count(), 0);
  assert.ok((await focus.innerText()).includes("Reading club"));
  await focus.click();
  await button("已跟进", drawer).click();
  await field.filter({ hasText: t("提醒我跟进") }).waitFor();
  await close();
  await advance(36);
  await page.reload();
  await view("today");
  await row(owner.id).waitFor();
  assert.equal(await today.locator('[data-group=followup] .sk-today-row').count(), 1);
  assert.equal(await today.locator('[data-group=overdue] .sk-today-row').filter({ hasText: "Training" }).count(), 1);
  const after = await state();
  const task = after.tasks.find(task => task.id === owner.id);
  assert.equal(task.followUpDate, null);
  assert.ok(!task.dueDate && task.status === owner.status);
  assert.deepEqual(task.externalRefs.map(ref => ref.tool).sort(), ["grok", "pi"]);
  assert.deepEqual(after.tasks.find(item => item.id === copy.id), copy);
  assert.equal(after.tasks.length, before.tasks.length);
  await fits(today);
}
