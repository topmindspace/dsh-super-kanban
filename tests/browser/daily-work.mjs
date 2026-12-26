import assert from "node:assert/strict";
import en from "../../locales/en.mjs";
import { seedSessions } from "./session-inbox.mjs";

// Stay on the same board throughout. A fresh page between views would mask
// lost intent, stale project selectors and plan drafts that silently expand.
export async function verifyDailyWork(page, fixture, lang) {
  seedSessions(fixture, true);
  const t = (key, ...values) => (lang === "en" ? en[key] : key).replace(/\{(\d+)\}/g, (_, i) => values[i]);
  const button = (key, root = page) => root.getByRole("button", { name: t(key), exact: true });
  const nav = view => page.locator("[data-sk-view=" + view + "]").click();
  const project = "网站改版", fromChat = "核对首页导航", manual = "安排移动端走查", second = "整理评审记录";
  const criteria = "键盘可以访问导航中的每个链接";
  const search = page.getByLabel(t("搜索项目或工作区"), { exact: true });
  const open = page.getByRole("button", { name: t("查看项目看板 {0}", project), exact: true });
  const task = title => fixture.readState().tasks.find(item => item.title === title);
  async function capture(title) {
    const dialog = page.getByRole("dialog", { name: t("新建任务"), exact: true });
    await dialog.getByLabel(t("标题"), { exact: true }).fill(title);
    await button("创建任务", dialog).click();
    await dialog.waitFor({ state: "hidden" });
  }

  await page.setViewportSize(lang === "zh" ? { width: 360, height: 720 } : { width: 1280, height: 800 });
  await page.goto(fixture.url + "/?lang=" + lang);
  await nav("projects");
  await button("新建项目").click();
  await page.getByLabel(t("项目名称"), { exact: true }).fill(project);
  await button("保存项目").click();
  await open.waitFor();
  await search.fill("网站");
  await page.getByRole("button", { name: t("在项目「{0}」新建任务", project), exact: true }).click();
  await capture(manual);
  assert.equal(await search.inputValue(), "网站");
  const projectId = fixture.readState().projects.find(item => item.name === project).id;
  assert.equal(task(manual).projectId, projectId);

  await open.click();
  await nav("today");
  await button("会话收件箱", page.locator(".sk-today-view")).click();
  const inbox = page.getByRole("dialog", { name: t("会话收件箱") });
  await button("发现最近会话", inbox).click();
  await inbox.getByRole("button", { name: /Review desktop toolbar/ }).click();
  await inbox.getByRole("textbox", { name: t("标题"), exact: true }).fill(fromChat);
  await button("创建任务", inbox).click();
  await inbox.waitFor({ state: "hidden" });
  assert.equal(task(fromChat).projectId, projectId);
  await nav("board");
  await button("新建任务").first().click();
  await capture(second);
  assert.equal(task(second).projectId, projectId);

  await nav("today");
  await page.getByRole("button", { name: t("选为今日重点（最多 3 项）") + " " + fromChat, exact: true }).click();
  await nav("projects");
  assert.equal(await search.inputValue(), "网站");
  await nav("today");
  const plan = page.locator(".sk-today-plan");
  await page.locator(".sk-today-chip").filter({ hasText: fromChat }).waitFor();
  await plan.click();
  const draft = await page.getByRole("dialog").getByRole("textbox").inputValue();
  assert.ok(draft.includes(fromChat));
  assert.ok(!draft.includes(manual) && !draft.includes(second));
  assert.doesNotMatch(draft, /\bP[0-3]\b/);
  await page.keyboard.press("Escape");

  await nav("board");
  await page.locator(".sk-card-open").filter({ hasText: fromChat }).first().click();
  const drawer = page.locator(".sk-drawer");
  await button("继续此任务", drawer).click();
  await page.waitForFunction(title => document.querySelector(".sk-continue-textarea")?.value.includes(title), fromChat);
  await page.keyboard.press("Escape");
  await button("编辑", drawer).click();
  await drawer.getByLabel(t("验收条件"), { exact: true }).fill(criteria);
  await button("保存", drawer).click();
  await button("编辑", drawer).waitFor();
  await button("确认验收", drawer).first().click();
  await drawer.getByText(t("已人工验收"), { exact: true }).first().waitFor();
  const accepted = task(fromChat);
  assert.equal(accepted.acceptanceCriteria, criteria);
  assert.equal(accepted.completionBasis, "user");
  assert.equal(accepted.status, "done");
  assert.equal(accepted.history.filter(entry => entry.action === "accept").length, 1);
  await page.keyboard.press("Escape");
  await nav("today");
  await page.locator(".sk-today-removed").waitFor();
  assert.ok(await plan.isDisabled());
  await button("改用当前列表", page.locator(".sk-today-focus")).click();
  assert.ok(await plan.isEnabled());
  await page.waitForFunction(() => document.activeElement.matches(".sk-today-plan"));
  await page.keyboard.press("Enter");
  const remaining = await page.getByRole("dialog").getByRole("textbox").inputValue();
  assert.ok(remaining.includes(manual) && remaining.includes(second) && !remaining.includes(fromChat));
  await page.keyboard.press("Escape");
  return accepted;
}

// A project can span workspaces. A suggestion must follow a changed project,
// but choosing a workspace explicitly must still allow a cross-workspace task.
export async function verifyProjectTaskDestination(page, fixture) {
  seedSessions(fixture);
  const createProject = async payload => {
    const response = await page.request.post(fixture.url + "/super-kanban/api/command", {
      headers: { Origin: fixture.url }, data: { op: "project.create", payload },
    });
    assert.ok(response.ok());
    return (await response.json()).data;
  };
  const a = await createProject({ name: "客户网站", workspaceId: "ws" });
  const b = await createProject({ name: "每周例会" });
  await page.goto(fixture.url + "/?lang=zh");
  await page.locator("[data-sk-view=projects]").click();
  const dialog = page.getByRole("dialog", { name: "新建任务", exact: true });
  const select = dialog.getByLabel("项目", { exact: true });
  const group = dialog.getByRole("group", { name: "工作区（可选）" });
  async function start(project) {
    await page.getByRole("button", { name: "在项目「" + project.name + "」新建任务", exact: true }).click();
    await dialog.locator(".sk-new-extras > summary").click();
    assert.equal(await select.inputValue(), project.id);
    assert.equal(await group.getByRole("button", { name: "Test workspace" }).getAttribute("aria-pressed"),
      String(project === a));
  }
  async function save(title, projectId, workspaceId) {
    await dialog.getByLabel("标题", { exact: true }).fill(title);
    await dialog.getByRole("button", { name: "创建任务", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    const task = fixture.readState().tasks.find(item => item.title === title);
    assert.equal(task.projectId || null, projectId);
    assert.equal(task.workspaceId || null, workspaceId);
    assert.ok(!task.sessions?.length);
  }
  await start(a);
  await select.selectOption(b.id);
  await save("发出议程", b.id, null);
  await start(b);
  await select.selectOption(a.id);
  await save("检查导航", a.id, "ws");
  await start(b);
  await group.getByRole("button", { name: "Test workspace" }).click();
  await select.selectOption(a.id);
  await select.selectOption(b.id);
  await save("跨项目沟通", b.id, "ws");
  await start(a);
  await select.selectOption("");
  await save("稍后分类", null, null);
}
