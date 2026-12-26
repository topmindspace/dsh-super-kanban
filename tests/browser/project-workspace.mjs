import { verifyMemory } from "./workspace-continuity.mjs";
import { verifyMemoryUpdate } from "./memory-updates.mjs";
import assert from "node:assert/strict";
import { overlayHost } from "./r42-side-overlays.mjs";
import en from "../../locales/en.mjs";

// Keep the actual board, storage and project mutations. Only the DSH pane
// shell is simulated, and its width is independent of the browser viewport.
export async function verifyProjectWorkspace(page, url, fixture, language = "zh") {
  const t = (key, value) => (language === "en" ? en[key] : key).replace("{0}", () => value);
  const button = (key, value) => page.getByRole("button", { name: t(key, value), exact: true });
  const cmd = async (op, payload) => {
    const response = await page.request.post(url + "/super-kanban/api/command", {
      headers: { Origin: url }, data: { op, payload },
    });
    assert.ok(response.ok(), await response.text());
    return (await response.json()).data;
  };
  const [project] = fixture.readState().projects;
  const date = "2000-04-03";
  await cmd("project.update", { id: project.id, patch: { dueDate: date } });
  // The legacy fixture has no creation timestamps. Only a task with a
  // verifiable identity may be selected as a durable memory source.
  const sourceTask = await cmd("task.create", { projectId: project.id, title: "Check project decisions", status: "backlog" });
  await cmd("project.create", { name: "Other" });
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const dueDate = [tomorrow.getFullYear(), tomorrow.getMonth() + 1, tomorrow.getDate()].map(n => String(n).padStart(2, "0")).join("-");
  await cmd("project.create", { name: "Soon", dueDate });
  await cmd("project.create", { name: "Archive", dueDate: date, archived: true });
  await page.route("**/host.js", route => route.fulfill({ contentType: "text/javascript", body: "(" + overlayHost.toString() + ")()" }));
  await page.goto(url + "/?surface=side&lang=" + language);
  await page.locator('[data-sk-view="projects"]').click();
  await page.locator("#pane").evaluate(el => { el.style.width = "294px"; });
  await page.locator('.sk-page[data-root-width="294"]').waitFor();
  const card = page.locator(".sk-project-card").filter({ has: page.getByRole("heading", { name: project.name, exact: true }) });
  const deadline = card.locator(".sk-project-deadline");
  await card.locator(".sk-project-attention").waitFor();
  assert.equal(await deadline.locator("time").getAttribute("datetime"), date);
  assert.equal(await deadline.getAttribute("data-deadline"), "overdue");
  assert.equal(await deadline.locator("strong").innerText(), t("已逾期"));
  assert.ok(await deadline.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  const tabs = page.locator(".sk-project-filters");
  const filter = key => tabs.getByRole("button", { name: t(key), exact: true }).click();
  const soon = page.getByRole("heading", { name: "Soon", exact: true });
  assert.ok(await tabs.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await filter("有风险");
  assert.equal(await card.count(), 1);
  assert.equal(await soon.count(), 0);
  assert.equal(await page.locator(".sk-project-archive").count(), 0);
  await filter("即将到期");
  assert.equal(await soon.count(), 1);
  assert.equal(await page.getByRole("heading", { name: "Other", exact: true }).count(), 0);
  await filter("待跟进");
  assert.equal(await card.locator(".sk-project-attention").count(), 1);
  assert.equal(await soon.count(), 0);
  await filter("全部");
  await deadline.click();
  await page.getByRole("dialog").getByLabel(t("项目名称"), { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.locator(".sk-project-archive summary").click();
  const archived = page.locator(".sk-project-archive .sk-project-deadline");
  await archived.waitFor();
  assert.equal(await archived.getAttribute("data-deadline"), null);
  const sent = [];
  page.on("request", req => { if (req.url().endsWith("/api/chat")) sent.push(req.postDataJSON()); });
  await button("查看项目看板 {0}", project.name).click();
  await verifyMemory(page, language, null, async () => {
    await cmd("task.update", { id: sourceTask.id, expectedUpdatedAt: sourceTask.updatedAt,
      patch: { notes: "Decision: Retain both layouts." } });
  });
  await verifyMemoryUpdate({ page, fixture, cmd, sourceTask, t, sent });
  // The narrow board mounts only the active status, initially In progress.
  await page.locator(".sk-status-tabs").getByRole("tab", { name: t("待办") }).click();
  await page.locator('.sk-card[data-task-id="' + sourceTask.id + '"] .sk-card-open').click();
  const suggestions = page.locator(".sk-task-memories");
  await suggestions.locator("summary").click();
  assert.equal(await suggestions.locator(".sk-memory-reason").innerText(), t("来自这项任务"));
  assert.doesNotMatch(await suggestions.innerText(), /private-local-only/);
  assert.ok(await suggestions.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await page.keyboard.press("Escape");
  await suggestions.waitFor({ state: "hidden" });
  await button("项目复盘").click();
  const retro = page.locator(".sk-retro");
  await retro.locator(".sk-retro-key").waitFor();
  const memories = retro.locator(".sk-retro-memories");
  await memories.locator("summary").click();
  assert.equal(await memories.locator(".sk-memory-count").innerText(), t("推荐 {0} 条", 1));
  assert.equal(await memories.locator("input:checked").count(), 0);
  const recommendation = memories.locator("label").filter({ has: page.locator(".sk-memory-reason") });
  assert.match(await recommendation.innerText(), /交付前先复核|Check both mobile layouts/);
  await recommendation.getByRole("checkbox").check();
  await retro.getByRole("button", { name: t("预览 AI 复盘") }).click();
  const chosen = await retro.locator(".sk-retro-prompt").innerText();
  assert.match(chosen, /交付前先复核|Check both mobile layouts/);
  assert.doesNotMatch(chosen, /Check project decisions|private-local-only|From Task|来自任务/);
  await retro.getByRole("button", { name: t("返回"), exact: true }).click();
  await memories.locator("summary").click();
  await recommendation.getByRole("checkbox").uncheck();
  await retro.getByRole("button", { name: t("预览 AI 复盘") }).click();
  const prompt = await retro.locator(".sk-retro-prompt").innerText();
  assert.doesNotMatch(prompt, /private-local-only|交付前先复核|Check both mobile layouts/);
  assert.ok(prompt.length && !prompt.includes(project.name));
  assert.equal(sent.length, 0);
  assert.ok(await retro.locator(".sk-modal-foot,.sk-modal-body").evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth + 1)));
  await retro.getByRole("button", { name: t("确认发送并复盘") }).click();
  await retro.getByText("Offline project findings", { exact: true }).waitFor();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].input, prompt);
  assert.equal(sent[0].context, undefined);
  assert.equal(sent[0].reference, undefined);
  await page.keyboard.press("Escape");
  await retro.waitFor({ state: "hidden" });
  await page.locator('[data-sk-view="projects"]').click();
  await button("更多项目操作：{0}", project.name).click();
  await page.getByRole("menuitem", { name: t("项目今日任务"), exact: true }).click();
  await page.locator('.sk-today-row[data-task-id="t_delivery"]').waitFor();
  assert.equal(await page.locator(".sk-slimbar > .sk-ws-picker select").first().inputValue(), project.id);
  await page.locator('[data-sk-view="projects"]').click();

  const search = page.getByRole("textbox", { name: t("搜索项目或工作区"), exact: true });
  const dialog = page.getByRole("dialog");
  await search.fill("no-such-project");
  await button("新建项目").click();
  await dialog.waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await search.inputValue(), "no-such-project");
  const create = async (name) => {
    await button("新建项目").click();
    await dialog.getByLabel(t("项目名称"), { exact: true }).fill(name);
    await button("保存项目").click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByRole("heading", { name, exact: true }).waitFor();
  };
  await create("First review");
  assert.equal(await search.inputValue(), "");
  await search.fill("Review");
  await create("Second review");
  assert.equal(await search.inputValue(), "Review");
  assert.equal(await page.locator(".sk-toast:not(.error)").last().evaluate(el => getComputedStyle(el).pointerEvents), "none");
  await button("更多项目操作：{0}", "Second review").click();
  await page.getByRole("menuitem", { name: t("编辑"), exact: true }).click();
  await dialog.getByLabel(t("项目名称"), { exact: true }).fill("Ready to ship");
  if (language === "en") {
    // An older list can arrive after a successful rename. It must not consume
    // the save notification while the old name still matches the search.
    const previous = await (await page.request.get(url + "/super-kanban/api/state")).json();
    const state = /\/super-kanban\/api\/state(?:\?.*)?$/;
    const stale = route => route.fulfill({ json: previous });
    await page.route(state, stale);
    try {
      const read = page.waitForResponse(state);
      await button("保存项目").click();
      await dialog.waitFor({ state: "hidden" });
      await (await read).finished();
      assert.equal(await search.inputValue(), "Review");
    } finally { await page.unroute(state, stale); }
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  } else await button("保存项目").click();
  await page.getByRole("heading", { name: "Ready to ship", exact: true }).waitFor();
  assert.equal(await search.inputValue(), "");
}
