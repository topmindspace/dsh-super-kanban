import assert from "node:assert/strict";
import { join } from "node:path";
import en from "../../locales/en.mjs";
import { readLocalIndex } from "../../server/local-sources.mjs";
import { createMiniMaxIndex } from "../helpers/minimax-index.mjs";

// Exercise the real SQLite reader, DSH command handlers and packaged client.
// Neither the fixture nor the adapter inherits a developer's data locations.
export function miniMaxSourceCase(language) {
  const t = key => language === "en" ? en[key] : key;
  const button = (root, label) => root.getByRole("button", { name: t(label), exact: true });
  const reads = [];
  let home;
  const options = {
    extraTasks: 0,
    readSyntheticSource: async input => {
      assert.ok(home, "only the temporary home may be queried");
      reads.push(input);
      return readLocalIndex(input, { home, env: {} });
    },
  };
  return { options, verify: async (page, url, fixture) => {
    home = fixture.temporaryHome;
    const source = createMiniMaxIndex(home);
    try {
      const dir = join(home, "Release proofs");
      const title = "Check narrow layout";
      const chosen = source.add(dir, { title, extra: { privateText: "secret-message-body" } });
      const stale = source.add(dir, { title: "Hide after preview" });
      const ignored = source.add(dir, { title: "Set aside" });
      const request = "Prepare launch notes in English.";
      source.addTurn(ignored, { request, reply: [
        "标题：核对发布说明", "目标：明确交付内容", "进度：65%", "已完成初稿。",
        "下一步：请同事核对", "验收条件：通过人工复核", "交付物：reports/launch.md",
        "~~~", "excluded-private-value", "~~~",
      ].join("\n") });
      source.add(dir, { title: "Hidden session", visibility: "hidden" });
      source.add(dir, { title: "Archived session", archived: 1 });
      source.add(dir, { title: "Agent child", parent_session_id: chosen });
      source.add(join(home, "Hidden folder"), { title: "Hidden only", visibility: "hidden" });
      source.add(home, { title: "Another project" });
      const initial = fixture.readState();
      const errors = [];
      const turnActions = [];
      page.on("request", req => {
        if (req.method() !== "POST" || !req.url().endsWith("/api/command")) return;
        const { op } = req.postDataJSON();
        if (op.startsWith("transcript.")) turnActions.push(op);
      });
      page.on("pageerror", err => errors.push(err.message));
      await page.addInitScript(() => localStorage.setItem("sk:project-discovery", "on"));
      await page.setViewportSize({ width: language === "zh" ? 320 : 360, height: 700 });
      await page.goto(url + "/?lang=" + language);
      const command = op => page.waitForResponse(res => res.url().endsWith("/api/command") &&
        res.request().postDataJSON().op === op);
      const discovery = command("source.matches");
      const views = page.locator("[data-sk-board-views]");
      await views.waitFor();
      const projects = views.locator('[data-sk-view="projects"]');
      if (await projects.isVisible()) await projects.click();
      else await views.locator("select").selectOption("projects");
      assert.ok((await discovery).ok());
      assert.ok(reads.some(input => input.matchDirectories));
      const dialog = page.locator(".sk-source-modal,.sk-turn-review");
      const fit = async stage => {
        assert.ok(await dialog.evaluate(node => {
          const rect = node.getBoundingClientRect();
          return rect.left >= 0 && rect.right <= innerWidth + 1 && rect.top >= 0 && rect.bottom <= innerHeight + 1 &&
            [...node.querySelectorAll(".sk-modal-body,.sk-tool-picker,.sk-directory,.sk-source-row,.sk-turn-status,.sk-turn-files,.sk-turn-history,.sk-modal-foot")].every(
              el => el.scrollWidth <= el.clientWidth + 1);
        }), language + " source dialog overflow " + stage);
        if (process.env.KANBAN_SCREENSHOTS) await page.screenshot({ animations: "disabled",
          path: join(process.env.KANBAN_SCREENSHOTS, "dsh-minimax-" + language + "-" + stage + ".png") });
      };
      await button(page, "从工具导入项目").click();
      await fit("finder");
      const search = button(dialog, "查找本机项目");
      assert.ok(await search.isEnabled());
      assert.equal(await dialog.locator(".sk-tool-picker").count(), 0);
      await search.click();
      const include = dialog.getByRole("checkbox", { name: t("也查找 MiniMax Code"), exact: true });
      await include.check();
      assert.ok(!reads.some(input => input.tool === "minimax"));
      assert.equal(new Set(reads.filter(input => input.discover).map(input => input.tool)).size, 5);
      await search.click();
      const smartFolder = dialog.locator(".sk-directory").filter({ hasText: "Release proofs" });
      await smartFolder.waitFor(); await fit("matched");
      await smartFolder.click();
      await button(dialog, "创建项目并预览").waitFor();
      await fit("target");
      assert.equal(await dialog.locator(".sk-tool-picker").count(), 0);
      assert.deepEqual(fixture.readState().localSources, initial.localSources);
      assert.deepEqual(turnActions, []);
      await button(dialog, "修改工具和同步设置").click();
      assert.deepEqual(await dialog.locator(".sk-tool-picker input:checked").evaluateAll(inputs => inputs.map(c => c.value)), ["minimax"]);
      assert.ok(!await dialog.getByRole("checkbox", { name: t("自动同步已关联会话（每 5 分钟）"), exact: true }).isChecked());
      await button(dialog, "返回智能查找").click();
      assert.ok(!await include.isChecked());
      await button(dialog, "自选工具或输入路径").click();
      const manualReads = reads.length;
      const check = dialog.locator('.sk-tool-picker input[value="minimax"]');
      assert.equal(await check.isChecked(), false);
      const find = button(dialog, "查找近期目录");
      assert.ok(await find.isDisabled());
      await check.check();
      await dialog.getByText(/共用数据目录的账号无法区分|Accounts sharing a data folder/).waitFor();
      assert.equal(reads.length, manualReads);
      await fit("consent");
      await find.click();
      const folder = dialog.locator(".sk-directory").filter({ hasText: "Release proofs" });
      await folder.waitFor();
      assert.equal(await dialog.locator(".sk-directory").count(), 2);
      assert.doesNotMatch(await dialog.innerText(), /Hidden folder|secret-message-body/);
      assert.deepEqual(reads.slice(manualReads).filter(input => input.discover).map(input => input.tool), ["minimax"]);
      await folder.click();
      const auto = dialog.getByRole("checkbox", { name: t("自动同步已关联会话（每 5 分钟）"), exact: true });
      await auto.uncheck();
      await button(dialog, "创建项目并预览").click();
      const row = name => dialog.locator(".sk-source-row").filter({ hasText: name });
      await row(title).waitFor();
      assert.equal(await dialog.locator(".sk-source-row").count(), 3);
      assert.doesNotMatch(await dialog.innerText(), /Hidden session|Archived session|Agent child|Another project|secret-message-body/);
      assert.equal(fixture.readState().tasks.length, initial.tasks.length);
      const saved = fixture.readState().localSources.filter(item => item.tool === "minimax");
      assert.equal(saved.length, 1);
      assert.equal(saved[0].directory, dir);
      assert.ok(!saved[0].autoRefresh && !saved[0].autoImport);
      await fit("preview");

      // Hide the selected conversation in the originating app before the
      // click. The old ticket must not authorize a new card or be replayed.
      source.db.prepare("UPDATE local_runtime_sessions SET visibility='hidden' WHERE session_id=?").run(stale);
      const rejected = command("source.apply");
      await button(row("Hide after preview"), "建为待办").click();
      assert.equal((await rejected).status(), 409);
      assert.deepEqual(reads.at(-1).ids, [stale]);
      assert.equal(fixture.readState().tasks.length, initial.tasks.length);
      await button(dialog, "重试读取").click();
      await row(title).waitFor();
      assert.equal(await row("Hide after preview").count(), 0);

      await button(row("Set aside"), "忽略").click();
      await row("Set aside").waitFor({ state: "detached" });
      assert.deepEqual(fixture.readState().localSources.find(item => item.tool === "minimax").ignored, [ignored]);
      await dialog.getByRole("button", { name: t("已忽略") + " 1", exact: true }).click();
      await button(row("Set aside"), "恢复").click();
      await button(dialog, "未忽略").click();
      await row("Set aside").waitFor();
      const created = command("source.apply");
      await button(row(title), "建为待办").click();
      assert.ok((await created).ok());
      await dialog.locator(".sk-source-receipt").getByText(t("已加入项目看板"), { exact: true }).waitFor();
      const final = fixture.readState();
      assert.equal(final.tasks.length, initial.tasks.length + 1);
      const task = final.tasks.find(item => item.title === title);
      assert.equal("project:" + task.projectId, saved[0].scope);
      assert.equal(task.externalRefs.length, 1);
      assert.equal(task.externalRefs[0].tool, "minimax");
      assert.equal(task.externalRefs[0].nativeId, chosen);
      assert.equal(task.externalRefs[0].directory, dir);
      assert.ok(!task.primarySessionId && !task.sessions?.length);
      assert.doesNotMatch(JSON.stringify(final), /secret-message-body/);
      await fit("created");
      assert.deepEqual(turnActions, [], "discovery, ignore, restore and a title-only import must not read messages");
      assert.ok(!(await dialog.innerText()).includes(request));

      const field = label => dialog.getByLabel(t(label), { exact: true });
      const progress = dialog.locator(".sk-turn-status input");
      const status = dialog.locator(".sk-turn-status select");
      const file = name => dialog.getByRole("checkbox", { name, exact: true });
      const drawer = page.locator(".sk-drawer");
      const reviewed = "Reviewed release notes";
      const privateText = /Prepare launch notes|excluded-private-value|已完成初稿|private-second-request/;
      const checkStorage = async () => {
        const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
        assert.doesNotMatch(stored, privateText);
      };
      const opened = drawer.getByRole("heading", { name: reviewed, exact: true });
      const save = async label => {
        const response = command("transcript.apply");
        await button(dialog, label).click();
        assert.ok((await response).ok());
        await opened.waitFor();
      };
      const linkedTask = () => {
        const board = fixture.readState();
        assert.equal(board.tasks.length, initial.tasks.length + 2);
        const linked = board.tasks.filter(item => item.externalRefs?.some(ref =>
          ref.tool === "minimax" && ref.nativeId === ignored && ref.directory === dir));
        assert.equal(linked.length, 1);
        const [card] = linked;
        assert.equal(card.title, reviewed);
        assert.equal(card.projectId, task.projectId);
        assert.equal(card.goal.text, "明确交付内容");
        assert.equal(card.acceptanceCriteria, "通过人工复核");
        assert.ok(!card.primarySessionId && !card.sessions?.length && !card.acceptedAt);
        assert.doesNotMatch(JSON.stringify(board), privateText);
        return card;
      };
      await button(row("Set aside"), "从正文提取").click();
      assert.equal(await field("任务标题").inputValue(), "核对发布说明");
      assert.equal(await field("目标").inputValue(), "明确交付内容");
      assert.equal(await field("验收条件").inputValue(), "通过人工复核");
      assert.equal(await field("下一步（每行一条）").inputValue(), "请同事核对");
      assert.equal(await progress.inputValue(), "65");
      assert.equal(await status.inputValue(), "in_progress");
      assert.equal(await file("reports/launch.md").isChecked(), false);
      await fit("review");
      await dialog.locator(".sk-turn-body summary").click();
      assert.ok((await dialog.innerText()).includes(request));
      assert.doesNotMatch(await dialog.innerText(), /excluded-private-value/);
      await checkStorage();
      await field("任务标题").fill(reviewed);
      await field("进展摘要").fill("Ready for review");
      await file("reports/launch.md").check();
      await page.keyboard.press("Escape");
      await button(dialog, "继续编辑").click();
      assert.equal(await field("任务标题").inputValue(), reviewed);
      assert.ok(await file("reports/launch.md").isChecked());
      assert.equal(fixture.readState().tasks.length, final.tasks.length);
      await save("创建任务");
      const first = linkedTask();
      assert.equal(first.progress, 65);
      assert.equal(first.status, "in_progress");
      assert.equal(first.notes, "Ready for review");
      assert.deepEqual(first.reportedFiles, ["reports/launch.md"]);
      assert.deepEqual(first.nextSteps, ["请同事核对"]);
      await page.keyboard.press("Escape");
      await opened.waitFor({ state: "hidden" });

      // A new reply is a suggestion. Updating the same card preserves the
      // reviewed title and progress unless explicitly changed by the user.
      source.addTurn(ignored, { request: "private-second-request", at: Date.now(),
        reply: "进度：80%\n已核对移动端。\n下一步：核对桌面版\n交付物：reports/launch.md\n交付物：reports/mobile.md" });
      const project = page.locator(".sk-project-card").filter({ hasText: "Release proofs" });
      await project.locator('.sk-project-foot [aria-haspopup="menu"]').click();
      await page.getByRole("menuitem", { name: t("查看本地会话"), exact: true }).click();
      await button(row("Set aside"), "提取进展").click();
      assert.equal(await field("下一步（每行一条）").inputValue(), "核对桌面版");
      assert.equal(await progress.inputValue(), "65");
      assert.match(await dialog.innerText(), /80%/);
      assert.ok(await file("reports/launch.md").isDisabled());
      assert.ok(await file("reports/launch.md").isChecked());
      assert.equal(await file("reports/mobile.md").isChecked(), false);
      await fit("progress");
      await progress.fill("100");
      await dialog.getByRole("alert").waitFor();
      assert.ok(await button(dialog, "保存进展").isDisabled());
      assert.equal(linkedTask().progress, 65);
      await progress.fill("80");
      await field("追加进展").fill("Mobile layout verified");
      await save("保存进展");
      const updated = linkedTask();
      assert.equal(updated.id, first.id);
      assert.equal(updated.progress, 80);
      assert.match(updated.notes, /Ready for review[\s\S]+Mobile layout verified/);
      assert.deepEqual(updated.nextSteps, ["请同事核对", "核对桌面版"]);
      assert.deepEqual(updated.reportedFiles, ["reports/launch.md"]);
      assert.deepEqual(turnActions, ["transcript.preview", "transcript.apply", "transcript.preview", "transcript.apply"]);
      await button(drawer, "继续此任务").click();
      await page.waitForFunction(title => document.querySelector(".sk-continue-textarea")?.value.includes(title), reviewed);
      const draft = await page.locator(".sk-continue-textarea").inputValue();
      assert.match(draft, /核对桌面版/);
      assert.doesNotMatch(draft, privateText);
      assert.ok(!draft.includes("reports/mobile.md"));
      await checkStorage();
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await opened.waitFor({ state: "hidden" });

      // Disable unrelated project suggestions, then verify that a pasted
      // answer needs neither a tool selection nor any local index access.
      await page.locator('.sk-projects-guide input[type="checkbox"]').uncheck();
      const beforePaste = fixture.readState();
      const readCount = reads.length;
      const sent = [];
      page.on("request", req => {
        if (req.method() === "POST" && req.url().endsWith("/api/command")) sent.push(req.postDataJSON());
      });
      await button(page, "从工具导入项目").click();
      await button(dialog, "粘贴回复建卡").waitFor();
      assert.equal(await dialog.locator(".sk-tool-picker :checked").count(), 0);
      await button(dialog, "粘贴回复建卡").click();
      const pasted = field("最终回复");
      await pasted.waitFor();
      assert.ok(await button(dialog, "本地提取").isDisabled());
      await pasted.fill([
        "标题：unapproved-paste-title", "目标：检查通用回复", "进度：45%", "已完成移动端初查。",
        "下一步：复核导出内容", "交付物：unapproved-paste-file.txt", "~~~", "private-pasted-block", "~~~",
      ].join("\n"));
      await button(dialog, "本地提取").click();
      assert.equal(await field("任务标题").inputValue(), "unapproved-paste-title");
      assert.equal(await progress.inputValue(), "45");
      await fit("paste");
      const pastedTitle = "Independent export check";
      await field("任务标题").fill(pastedTitle);
      await field("进展摘要").fill("Reviewed independently");
      await dialog.getByRole("combobox", { name: t("项目"), exact: true }).selectOption(task.projectId);
      assert.equal(fixture.readState().tasks.length, beforePaste.tasks.length);
      await button(dialog, "创建任务").click();
      await drawer.getByRole("heading", { name: pastedTitle, exact: true }).waitFor();
      const afterPaste = fixture.readState();
      assert.equal(afterPaste.tasks.length, beforePaste.tasks.length + 1);
      assert.deepEqual(afterPaste.localSources, beforePaste.localSources);
      const independent = afterPaste.tasks.find(item => item.title === pastedTitle);
      assert.equal(independent.projectId, task.projectId);
      assert.equal(independent.notes, "Reviewed independently");
      assert.equal(independent.goal.text, "检查通用回复");
      assert.deepEqual(independent.nextSteps, ["复核导出内容"]);
      assert.equal(independent.progress, 45);
      assert.ok(!independent.externalRefs?.length && !independent.sessions?.length && !independent.primarySessionId);
      assert.ok(!independent.reportedFiles?.length);
      assert.equal(reads.length, readCount);
      assert.ok(!sent.some(({ op }) => op.startsWith("source.")));
      const actions = sent.filter(({ op }) => op.startsWith("transcript."));
      assert.deepEqual(actions.map(({ op }) => op), ["transcript.preview", "transcript.apply"]);
      assert.deepEqual(actions[0].payload, { detached: true, manual: true });
      const unsaved = /private-pasted-block|已完成移动端初查|unapproved-paste-/;
      assert.doesNotMatch(JSON.stringify([sent, afterPaste]), unsaved);
      assert.doesNotMatch(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])), unsaved);
      await page.keyboard.press("Escape");
      await drawer.waitFor({ state: "hidden" });

      // One conversation changes goals. A second has a failed historical
      // turn, followed by a complete answer that can be read independently.
      const at = Date.now() - 1000;
      const changedGoals = source.add(dir, { title: "Two goals", at });
      source.addTurn(changedGoals, { request: "整理供应商名单", at,
        reply: "目标：整理供应商名单\n进度：25%\n下一步：给供应商打电话\n交付物：reports/suppliers.md\n~~~\nprivate-history-block\n~~~" });
      source.addTurn(changedGoals, { request: "检查网站配色", at: at + 5,
        reply: "标题：检查网站配色\n目标：检查网站配色\n进度：60%\n已调整页脚颜色。\n下一步：核对文字大小\n交付物：reports/footer.md" });
      source.addTurn(changedGoals, { request: "检查网站配色", at: at + 10,
        reply: "标题：检查网站配色\n目标：检查网站配色\n进度：75%\n已调整导航配色。\n下一步：核对对比度\n交付物：reports/contrast.md" });
      const interrupted = source.add(dir, { title: "Interrupted history", at });
      const failedId = source.addTurn(interrupted, { request: "failed-request", reply: "failed-reply", at });
      source.db.prepare("UPDATE local_runtime_turn_ingress SET status='failed' WHERE turn_id=?").run(failedId);
      source.addTurn(interrupted, { request: "检查页面加载", at: at + 20,
        reply: "标题：核对页面加载\n进度：55%\n下一步：验证缓存" });
      const openReview = async name => {
        await project.locator('.sk-project-foot [aria-haspopup="menu"]').click();
        await page.getByRole("menuitem", { name: t("查看本地会话"), exact: true }).click();
        await button(row(name), "从正文提取").click();
        await field("任务标题").waitFor();
      };
      const allTurns = button(dialog, "梳理全部轮次");
      const latestOnly = button(dialog, "只看最近一轮");
      const timeline = dialog.locator(".sk-turn-history");
      const next = field("下一步（每行一条）");
      const modes = id => sent.filter(({ op, payload }) => op === "transcript.preview" && payload.nativeId === id)
        .map(({ payload }) => !!payload.history);
      const saveReviewed = async name => {
        await field("任务标题").fill(name);
        await button(dialog, "创建任务").click();
        await drawer.getByRole("heading", { name, exact: true }).waitFor();
        return fixture.readState().tasks.find(item => item.title === name);
      };
      await openReview("Two goals");
      assert.deepEqual(modes(changedGoals), [false]);
      assert.equal(await timeline.count(), 0);
      assert.doesNotMatch(await dialog.textContent(), /供应商|private-history-block/);
      await allTurns.click();
      await timeline.waitFor();
      assert.deepEqual(modes(changedGoals), [false, true]);
      const historyDetails = timeline.locator("details").first();
      await historyDetails.locator("summary").click();
      assert.match(await historyDetails.innerText(), /25%[\s\S]+供应商[\s\S]+60%[\s\S]+配色[\s\S]+75%/);
      assert.equal(await timeline.locator("section").count(), 3);
      assert.equal(await dialog.getByRole("checkbox", { name: /reports\/suppliers\.md/ }).count(), 0);
      assert.equal(await dialog.getByRole("checkbox", { name: /reports\/footer\.md/ }).isChecked(), false);
      assert.doesNotMatch(await dialog.textContent(), /private-history-block/);
      assert.equal(await progress.inputValue(), "75");
      assert.equal(await next.inputValue(), "核对对比度");
      await fit("history");
      await latestOnly.click();
      await allTurns.waitFor();
      assert.equal(await timeline.count(), 0);
      assert.equal(await field("目标").inputValue(), "检查网站配色");
      assert.doesNotMatch(await dialog.textContent(), /供应商/);
      await allTurns.click();
      await timeline.waitFor();
      assert.deepEqual(modes(changedGoals), [false, true, false, true]);
      assert.equal(fixture.readState().tasks.length, afterPaste.tasks.length);
      await historyDetails.locator("summary").click();
      await button(historyDetails, "补入这条进展").click();
      const earlier = timeline.locator("details").filter({ hasText: "核对文字大小" }).last();
      await earlier.locator("summary").click();
      const earlierStep = earlier.getByRole("checkbox", { name: /核对文字大小/ });
      assert.equal(await earlierStep.isChecked(), false);
      await earlierStep.check();
      assert.equal(await next.inputValue(), "核对对比度\n核对文字大小");
      const reviewedHistory = await saveReviewed("Color contrast review");
      assert.equal(reviewedHistory.externalRefs[0].nativeId, changedGoals);
      assert.equal(reviewedHistory.projectId, task.projectId);
      assert.equal(reviewedHistory.progress, 75);
      assert.deepEqual(reviewedHistory.nextSteps, ["核对对比度", "核对文字大小"]);
      assert.match(reviewedHistory.notes, /已调整页脚颜色[\s\S]+已调整导航配色/);
      assert.ok(!reviewedHistory.reportedFiles?.length);
      assert.doesNotMatch(JSON.stringify(reviewedHistory), /给供应商打电话|private-history-block/);
      await page.keyboard.press("Escape");
      await drawer.waitFor({ state: "hidden" });

      await openReview("Interrupted history");
      assert.equal(await next.inputValue(), "验证缓存");
      const failedRead = command("transcript.preview");
      await allTurns.click();
      assert.equal((await failedRead).status(), 400);
      await dialog.getByRole("alert").waitFor();
      assert.equal(await timeline.count(), 0);
      assert.doesNotMatch(await dialog.textContent(), /failed-request|failed-reply/);
      await fit("history-failed");
      await latestOnly.click();
      assert.equal(await progress.inputValue(), "55");
      assert.deepEqual(modes(interrupted), [false, true, false]);
      const currentTurn = await saveReviewed("Page loading check");
      assert.equal(currentTurn.externalRefs[0].nativeId, interrupted);
      assert.deepEqual(currentTurn.nextSteps, ["验证缓存"]);
      await page.keyboard.press("Escape");
      await drawer.waitFor({ state: "hidden" });
      const missing = source.add(dir, { title: "Collect survey results" });
      await project.locator('.sk-project-foot [aria-haspopup="menu"]').click();
      await page.getByRole("menuitem", { name: t("查看本地会话"), exact: true }).click();
      await button(row("Collect survey results"), "从正文提取").click();
      await dialog.getByRole("alert").waitFor();
      await fit("title-only");
      const fallback = command("source.apply");
      await button(dialog, "按标题建卡并关联").click();
      assert.ok((await fallback).ok());
      const imported = fixture.readState().tasks.filter(item => item.externalRefs?.some(ref => ref.nativeId === missing));
      assert.equal(imported.length, 1);
      assert.equal(imported[0].title, "Collect survey results");
      assert.equal(imported[0].status, "backlog");
      assert.equal(imported[0].projectId, task.projectId);
      assert.doesNotMatch(JSON.stringify([sent, fixture.readState()]), /private-history-block|failed-request|failed-reply/);
      assert.deepEqual(errors, []);
    } finally { source.close(); }
  } };
}
