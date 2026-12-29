import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

// Use only the draft interfaces. No session history or model fixture is needed.
export async function replyPlacement(page, url, language = "zh", mini = false) {
  const t = key => language === "en" ? en[key] : key;
  const api = url + "/super-kanban/api/";
  const command = async (op, payload) => {
    const response = await page.request.post(api + "command", { headers: { Origin: url }, data: { op, payload } });
    assert.ok(response.ok(), await response.text());
    return (await response.json()).data;
  };
  if (mini) {
    const project = await command("project.create", { name: "Print" });
    await command("task.create", { title: "Fold the proof", projectId: project.id, acceptanceCriteria: "Check the folded edge" });
    await page.addInitScript(() => {
      window.calls = [];
      window.inbox = ["Existing text"];
      window.miniapp = { host: { composer: { append: async text => {
        window.calls.push(text);
        if (window.calls.length === 1) throw { code: "USER_CANCELLED" };
        if (window.calls.length === 3) throw { code: "RESULT_UNKNOWN" };
        await new Promise(resolve => { window.release = resolve; });
        window.inbox.push(text);
      } } } };
    });
  } else {
    await page.route("**/host.js", async route => {
      const response = await route.fetch(), original = await response.text();
      const probe = `window.inbox = ["Existing text"]; window.calls = []; window.moves = []; window.current = "fixture-session";
        const testDraft = {
          layout: { panelInfo: { getSnapshot: () => ({activePanelId:null}) } },
          sidebarRight: { mounted: { getSnapshot: () => window.current } },
          uiWorkspace: { openSession: id => { window.moves.push(id); window.current = id; } },
          sessions: { binding: id => { window.bound = true; return window.hold ? null : {id}; } },
          conversation: { input: { requestDraftInitialization(binding, draft) {
            window.calls.push([binding.id,draft.prompt,draft.whenDraftExists]);
            if (window.inbox.length && draft.whenDraftExists === "keep") return "preserved";
            window.inbox.push(draft.prompt);return "applied";
          } } }
        };`;
      assert.ok(original.includes(" : undefined,"));
      await route.fulfill({ response, body: probe + original.replace(" : undefined,", " : testDraft[name],")
        .replace('name === "main"', 'name === "sidebar.right.pane.tab"') });
    });
  }
  const state = async () => (await page.request.get(api + "state")).json();
  const before = await state();
  const card = before.tasks[0];
  const dialog = page.locator(".sk-progress-dialog");
  const button = key => dialog.getByRole("button", { name: t(key), exact: true });
  const field = key => dialog.getByRole("textbox", { name: t(key), exact: true });
  const notes = field("进展内容"), question = field("补缺追问稿");
  const place = button(mini ? "追加到对话" : "放入会话");
  const prompt = "Can you confirm the paper size?";
  await page.goto(url + (mini ? "" : "/?lang=" + language));
  if (mini) await page.locator("[data-sk-view=board]").click();
  await page.locator('.sk-card[data-task-id="' + card.id + '"] .sk-card-open').click();
  await page.locator(".sk-add-progress").click();
  await notes.fill("Private progress draft");
  async function extract() {
    await button("粘贴 AI 回复").click();
    await field("最终回复").fill("Progress: Prepared samples");
    await button("本地提取").click();
    await dialog.locator(".sk-match>summary").press("Enter");
    await dialog.locator(".sk-match details summary").press("Enter");
    await field("下一步（每行一条）").fill("");
  }
  await extract();
  await question.fill(prompt);
  assert.deepEqual(await page.evaluate(() => window.calls), []);
  await page.setViewportSize({ width: 320, height: 720 });
  const summary = field("追加进展");
  await summary.fill("");
  for (const action of ["打开任务", "保存进展"]) {
    if (action === "保存进展") await summary.fill("Prepared samples");
    await button(action).click();
    assert.equal(await button("继续编辑").count(), 1, action);
    await button("继续编辑").press("Enter");
    assert.equal(await question.inputValue(), prompt);
    assert.ok(await question.evaluate(node => document.activeElement === node));
    assert.deepEqual((await state()).tasks, before.tasks);
  }
  const select = dialog.getByLabel(t("目标会话"), { exact: true });
  if (!mini) {
    await select.selectOption("fixture-alternate");
    await place.press("Enter");
    // Switching away from this sidebar can dispose the unsaved progress
    // underneath the question. Only the foreground session can receive it.
    await dialog.getByRole("status").filter({ hasText: /复制|copy/i }).filter({ hasText: /右侧|sidebar/i }).waitFor();
    assert.deepEqual(await page.evaluate(() => [window.moves, window.calls]), [[], []]);
    assert.equal(await question.inputValue(), prompt);
    await page.evaluate(() => { window.current = "fixture-alternate"; });
    await place.press("Enter");
    await dialog.getByText(t("输入框已有草稿，已保留原草稿"), { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.calls), [["fixture-alternate", prompt, "keep"]]);
    assert.deepEqual(await page.evaluate(() => window.inbox), ["Existing text"]);
    // Change the foreground session while DSH is waiting for a binding.
    await page.evaluate(() => { window.current = "fixture-session"; window.inbox = []; window.bound = false; window.hold = true; });
    await select.selectOption("fixture-session");
    await place.press("Enter");
    await page.waitForFunction(() => window.bound);
    await page.evaluate(() => { window.current = "unrelated"; window.hold = false; });
    await dialog.getByText(t("原目标已不可用，请重新选择。"), { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.inbox), []);
    await page.evaluate(() => { window.current = "fixture-alternate"; });
    await select.selectOption("fixture-alternate");
  } else {
    await place.press("Enter");
    await dialog.getByText(t("已取消追加，草稿仍在。"), { exact: true }).waitFor();
  }
  assert.equal(await question.inputValue(), prompt);
  await place.evaluate(node => { node.click(); node.click(); });
  if (mini) {
    await page.waitForFunction(() => !!window.release);
    await page.evaluate(() => window.release());
  }
  const success = dialog.getByText(t(mini ? "已追加到对话草稿，尚未发送。" : "已放入会话输入框，确认后发送"), { exact: true });
  await success.waitFor();
  assert.deepEqual(await page.evaluate(() => window.inbox), mini ? ["Existing text", prompt] : [prompt]);
  assert.equal(await page.evaluate(() => window.calls.length), 2);
  assert.ok(await place.isDisabled());
  if (!mini) {
    await select.selectOption("fixture-session");
    assert.equal(await success.count(), 0);
    await select.selectOption("fixture-alternate");
    assert.ok(await place.isDisabled());
  }
  await question.fill(prompt + " And the fold?");
  assert.equal(await success.count(), 0);
  assert.ok(await place.isEnabled());
  if (mini) {
    await place.press("Enter");
    await dialog.getByText(t("追加结果未知，请先检查对话输入框，避免重复。"), { exact: true }).waitFor();
    await question.fill("Another draft");
    assert.ok(await place.isDisabled());
    assert.equal(await page.evaluate(() => window.calls.length), 3);
  }
  assert.ok(await dialog.locator(".sk-match").evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  await button("回原卡补缺").click();
  await button("放弃编辑").click();
  assert.equal(await notes.inputValue(), "Private progress draft");
  assert.deepEqual((await state()).tasks, before.tasks);

  // The template and the exact text already copied or placed need no extra click.
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async value => { window.copiedQuestion = value; } } }));
  for (const mode of ["template", "copy", "place", "edit"]) {
    await extract();
    if (mode !== "template") await question.fill(prompt);
    if (mode === "copy" || mode === "edit") {
      await button("复制追问稿").click();
      await dialog.getByText(t("追问稿已复制，未发送。")).waitFor();
      assert.equal(await page.evaluate(() => window.copiedQuestion), prompt);
    }
    if (mode === "place") {
      await page.evaluate(() => { window.inbox = []; window.release = null; });
      if (!mini) await select.selectOption("fixture-alternate");
      await place.click();
      if (mini) {
        await page.waitForFunction(() => !!window.release);
        await page.evaluate(() => window.release());
      }
      await success.waitFor();
    }
    if (mode === "edit") {
      await question.fill(prompt + " Private addition");
      await summary.fill("Prepared samples");
      await button("保存进展").click();
      await button("放弃追问稿").click();
    } else {
      await summary.fill("");
      await button("打开任务").click();
    }
    assert.equal(await notes.inputValue(), "Private progress draft");
  }
  const after = await state();
  assert.match(after.tasks.find(row => row.id === card.id).notes, /Prepared samples/);
  assert.doesNotMatch(JSON.stringify(after), /Private progress draft|confirm the paper size|Private addition/);
}
