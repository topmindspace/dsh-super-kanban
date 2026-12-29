import assert from "node:assert/strict";
import { seedSessions } from "./session-inbox.mjs";
import en from "../../locales/en.mjs";

// Real board and commands on each host, simulated desktop composer only.
export async function verifyProjectIntake(page, url, fixture, language = "zh") {
  const mini = !fixture;
  const t = (key, value) => (language === "en" ? en[key] : key).replace("{0}", () => value);
  const button = (root, key, value) => root.getByRole("button", { name: t(key, value), exact: true });
  const api = url + "/super-kanban/api/";
  const cmd = async (op, payload) => {
    const res = await page.request.post(api + "command", { headers: { Origin: url }, data: { op, payload } });
    assert.ok(res.ok(), await res.text());
    return (await res.json()).data;
  };
  const project = await cmd("project.create", { name: "Intake fixture" });
  const reads = [];
  page.on("request", request => {
    if (request.url().startsWith(api + "session")) reads.push(request.url().slice(api.length));
  });
  if (mini) await page.addInitScript(() => {
    window.calls = { reads: 0, placements: [] };
    window.miniapp = {
      session: { async get() {
        window.calls.reads++;
        if (window.denied) throw { code: "PERMISSION_DENIED" };
        return { sessionId: "fake-intake", title: "Review desktop toolbar", updatedAtMs: 1723000000000, status: "idle",
          lastAssistantText: "Summary: Updated the toolbar\nNext step: Verify keyboard access" };
      } },
      host: { composer: { async append(text) { window.calls.placements.push(text); } } },
    };
  });
  else {
    seedSessions(fixture);
    await page.route("**/host.js", async route => {
      const response = await route.fetch();
      const original = await response.text();
      const probe = `window.calls = { placements: [] };
        const services = { layout:{panelInfo:{getSnapshot:()=>({activePanelId:null})}},
          sidebarRight:{mounted:{getSnapshot:()=>"inbox-example"}}, sessions:{binding:id=>({id})},
          conversation:{input:{requestDraftInitialization:(binding,draft)=>{
            if (binding.id!=="inbox-example" || draft.whenDraftExists!=="keep") throw Error("wrong target");
            if(window.occupied) return "preserved";
            window.calls.placements.push(draft.prompt); return "applied";
          }}} };`;
      await route.fulfill({ response, body: probe + original.replace(" : undefined,", " : services[name],") });
    });
  }
  await page.setViewportSize({ width: 1260, height: 810 });
  await page.goto(url + (mini ? "" : "/?lang=" + language));
  await page.locator("[data-sk-view=projects]").click();
  // Adding a manual plan to the same project must not request session access.
  await page.locator(".sk-project-card").filter({ hasText: project.name }).locator(".sk-project-plan").click();
  await page.setViewportSize({ width: 360, height: 780 });
  const planner = page.locator(".sk-planner");
  const heading = t("拆分项目") + " · " + project.name;
  assert.equal(await planner.locator("h3").innerText(), heading);
  await planner.locator(".sk-planner-goal").fill("Inspect signs\nCheck the entrance");
  await button(planner, "逐行列任务").click();
  assert.equal(await planner.locator("h3").innerText(), heading);
  const details = planner.locator(".sk-planner-details").nth(1);
  await details.locator("summary").click();
  await details.getByLabel(t("任务目标 {0}", 2), { exact: true }).fill("Step-free route");
  await details.getByLabel(t("验收条件 {0}", 2), { exact: true }).fill("Confirm ramp width");
  assert.ok(await details.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await button(planner, "确认添加 {0} 项任务", 2).click();
  await planner.locator(".sk-brief-row").nth(1).waitFor();
  const planned = (await (await page.request.get(api + "state")).json()).tasks.filter(row => row.projectId === project.id);
  assert.deepEqual(planned.map(row => [row.title, row.goal.text, row.acceptanceCriteria]),
    [["Inspect signs", "", ""], ["Check the entrance", "Step-free route", "Confirm ramp width"]]);
  await button(planner, "关闭").click();
  await page.setViewportSize({ width: 1260, height: 810 });
  // The viewport can change before the board consumes its ResizeObserver entry.
  await page.waitForFunction(() => {
    const root = document.querySelector(".sk-page");
    return root?.dataset.tier === "wide" && Number(root.dataset.rootWidth) === root.clientWidth;
  });
  await button(page, "更多项目操作：{0}", project.name).press("Enter");
  // Deliver the late notification deterministically, after keyboard focus
  // entered the menu. The viewport is already the size used at placement.
  const menu = page.getByRole("menu", { name: t("更多项目操作：{0}", project.name), exact: true });
  await menu.locator('[role="menuitem"]:focus').waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event("resize")));
  await page.getByRole("menuitem", { name: t("从会话建卡"), exact: true }).press("Enter");
  const inbox = page.getByRole("dialog", { name: t("会话收件箱"), exact: true });
  await inbox.getByText(project.name, { exact: false }).waitFor();
  assert.deepEqual(reads, []);
  await page.setViewportSize({ width: 360, height: 780 });
  if (mini) {
    assert.equal(await page.evaluate(() => window.calls.reads), 0);
    await button(inbox, "提取当前会话").click();
  } else {
    await button(inbox, "发现最近会话").click();
    await inbox.getByRole("button", { name: /Review desktop toolbar/ }).click();
  }
  assert.equal(await inbox.getByRole("combobox", { name: t("项目"), exact: true }).inputValue(), project.id);
  await inbox.getByRole("checkbox", { name: "Verify keyboard access", exact: true }).check();
  const [written] = await Promise.all([page.waitForResponse(r => r.url() === api + "command" &&
    r.request().postDataJSON().op === "task.create"), button(inbox, "创建任务").click()]);
  const card = (await written.json()).data;
  assert.equal(card.projectId, project.id);
  await inbox.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1260, height: 810 });
  await page.locator(".sk-project-card").filter({ hasText: project.name }).locator(".sk-project-open").click();
  await button(page.locator(".sk-project-strip-actions"), "从会话建卡").waitFor();
  await page.locator('.sk-card[data-task-id="' + card.id + '"] .sk-card-open').click();
  await page.setViewportSize({ width: 360, height: 780 });
  const entry = button(page, "只续办这一项「{0}」", "Verify keyboard access");
  const modal = page.getByRole("dialog", { name: t("只续办这一项"), exact: true });
  const draft = modal.locator(".sk-continue-textarea");
  const place = button(modal, mini ? "追加到对话" : "放入会话");
  await entry.press("Enter");
  await page.waitForFunction(() => document.querySelector(".sk-continue-textarea")?.value.includes("Verify keyboard access"));
  assert.doesNotMatch(await draft.inputValue(), /Updated the toolbar|inbox-example|fake-intake/);
  assert.equal(await button(modal, "AI 润色").count(), 0);
  assert.ok(await modal.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await draft.fill("Review shortcuts at 360px.");
  if (!mini) {
    await page.evaluate(() => { window.occupied = true; });
    await place.click();
    await modal.getByRole("status").filter({ hasText: language === "en" ? /draft/i : /保留原草稿/ }).waitFor();
    await page.evaluate(() => { window.occupied = false; });
  }
  assert.deepEqual(await page.evaluate(() => window.calls.placements), []);
  await place.click();
  await modal.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1260, height: 810 });
  await page.locator('.sk-card[data-task-id="' + card.id + '"] .sk-card-open').click();
  await page.setViewportSize({ width: 360, height: 780 });
  await entry.click();
  await page.waitForFunction(() => document.querySelector(".sk-continue-textarea")?.value.includes("Verify keyboard access"));
  await draft.fill("My edited draft");
  // Hold this view at the reviewed revision. Another window finishes the step.
  const snapshot = await (await page.request.get(api + "state")).json();
  await page.route("**/super-kanban/api/state*", route => route.fulfill({ json: snapshot }));
  await cmd("task.toggleSubtask", { id: card.id, subtaskId: card.subtasks[0].id, done: true });
  await place.click();
  await modal.getByText(t("未能核实这项子任务是否仍待办。可复制草稿，请重新打开任务核对。")).waitFor();
  assert.equal(await draft.inputValue(), "My edited draft");
  assert.deepEqual(await page.evaluate(() => window.calls.placements), ["Review shortcuts at 360px."]);
}
