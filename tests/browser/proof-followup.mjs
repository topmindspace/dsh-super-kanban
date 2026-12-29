import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

// A real isolated board and the two native draft surfaces. Neither fixture
// implements sending messages, reading conversations or a model.
export async function proofFollowup(page, url, language = "zh", mini = false, fixture) {
  const t = key => language === "en" ? en[key] : key;
  const api = url + "/super-kanban/api/";
  const state = async () => (await page.request.get(api + "state")).json();
  const command = async (op, payload) => {
    const response = await page.request.post(api + "command", { headers: { Origin: url }, data: { op, payload } });
    assert.ok(response.ok(), await response.text());
    return (await response.json()).data;
  };
  const printable = language === "en" ? "Print the guide" : "打印导览页";
  const fields = { title: "Private proof", status: "in_progress", notes: "Linux tests passed.\nWindows tests failed.\nPrivate note",
    acceptanceCriteria: "Linux tests pass\nWindows tests pass\n" + printable + "\nCheck private/guide.txt" };
  const card = mini ? await command("task.create", fields) :
    await command("task.update", { id: fixture.readState().tasks[0].id, patch: fields });
  const before = await command("task.issue", { id: card.id, text: "Private issue" });
  if (mini) {
    await page.addInitScript(() => {
      window.proofCalls = [];
      window.proofInbox = ["Keep me"];
      window.miniapp = { host: { composer: { append: async text => {
        window.proofCalls.push(text);
        if (window.proofCalls.length === 1) throw { code: "USER_CANCELLED" };
        window.proofInbox.push(text);
      } } } };
    });
  } else {
    await page.route("**/host.js", async route => {
      const response = await route.fetch(), original = await response.text();
      const probe = `window.proofCalls = []; window.proofInbox = ["Keep me"]; window.proofPanel = "super-kanban";
        const proofServices = {
          layout: { panelInfo: { getSnapshot: () => ({activePanelId:window.proofPanel}) } },
          uiWorkspace: { openSession: () => { window.proofPanel = null; window.leaveBoard(); } },
          sidebarRight: { mounted: { getSnapshot: () => "fixture-session" } },
          sessions: { binding: id => ({id}) },
          conversation: { input: { requestDraftInitialization(binding, draft) {
            window.proofCalls.push([binding.id, draft.prompt, draft.whenDraftExists]);
            if (window.proofInbox.length && draft.whenDraftExists === "keep") return "preserved";
            window.proofInbox.push(draft.prompt);
            return "applied";
          } } }
        };`;
      assert.ok(original.includes(" : undefined,"));
      // DSH's main slot is keyed by panel. Revealing the conversation
      // unmounts the board even if the exact session is already retained.
      await route.fulfill({ response, body: probe + original.replace(" : undefined,", " : proofServices[name],")
        .replace('window.ReactDOM.createRoot(document.getElementById("root")).render(render({}));',
          'const root = window.ReactDOM.createRoot(document.getElementById("root")); window.leaveBoard = () => root.render(null); root.render(render({}));') });
    });
  }
  const proof = page.locator(".sk-drawer .sk-acceptance-proof");
  const dialog = page.locator(".sk-proof-followup");
  const progress = page.locator(".sk-progress-dialog");
  const button = (root, name) => root.getByRole("button", { name: t(name), exact: true });
  const open = button(proof, "起草补验请求");
  const draft = dialog.getByRole("textbox", { name: t("补验请求"), exact: true });
  const preflight = button(dialog, "核对原卡后追加");
  const place = button(dialog, mini ? "追加到对话" : "放入会话");
  const requests = [];
  const observe = req => {
    if (!req.url().startsWith(api)) return;
    if (req.method() === "POST") requests.push(req.postDataJSON());
    if (req.url().startsWith(api + "session/")) requests.push("unexpected session read");
  };
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(url + (mini ? "" : "/?lang=" + language));
  if (mini) await page.locator("[data-sk-view=board]").click();
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { async writeText(value) { window.proofCopied = value; } } }));
  const hold = Promise.withResolvers();
  const match = "**/super-kanban/api/state*";
  let held = false;
  const delay = async route => {
    if (held || route.request().headers()["if-none-match"]) return route.continue();
    held = true;
    const response = await route.fetch();
    await page.evaluate(() => { window.proofWaiting = true; });
    await hold.promise;
    await route.fulfill({ response }).catch(() => {});
  };
  page.on("request", observe);
  try {
    await page.locator('.sk-card[data-task-id="' + card.id + '"] .sk-card-open').press("Enter");
    await page.setViewportSize({ width: 320, height: 690 });
    await proof.locator(":scope > summary").press("Enter");
    await open.press("Enter");
    const text = await draft.inputValue();
    assert.match(text, /Windows/);
    assert.doesNotMatch(text, /Linux|Private|guide|fixture|\.txt/i);
    if (language === "en") assert.doesNotMatch(text, /\p{Script=Han}/u);
    assert.ok(await draft.evaluate(node => document.activeElement === node));
    assert.ok(!text.includes(printable));
    await draft.fill(text + "\nInclude the build number.");
    await dialog.locator("summary").press("Enter");
    const row = dialog.locator("details p").filter({ hasText: printable });
    assert.equal(await dialog.locator("details p").filter({ hasText: /private/i }).locator("button").count(), 0);
    await button(row, "带入此要求").press("Enter");
    assert.ok(await button(row, "已在草稿中").isDisabled());
    const edited = await draft.inputValue();
    assert.equal(edited.split(printable).length, 2);
    assert.match(edited, /Include the build number\.$/);
    assert.doesNotMatch(edited, /private|\.txt|Linux/i);
    await page.keyboard.press("Escape");
    await button(dialog, "继续编辑").press("Enter");
    assert.equal(await draft.inputValue(), edited);
    await button(dialog, "复制补验请求").press("Enter");
    assert.equal(await page.evaluate(() => window.proofCopied), edited);
    assert.deepEqual(await page.evaluate(() => window.proofCalls), []);
    assert.ok(await dialog.evaluate(node => [node, ...node.querySelectorAll(".sk-modal-body,.sk-modal-foot,.sk-reply-place")]
      .every(section => section.scrollWidth <= section.clientWidth + 1)));
    if (mini) {
      await preflight.press("Enter");
      await place.waitFor();
      await draft.fill(edited + " Updated");
      await preflight.waitFor();
      await draft.fill(edited);
      await preflight.press("Enter");
      assert.deepEqual(await page.evaluate(() => window.proofCalls), []);
    } else {
      await place.press("Enter");
      await dialog.getByRole("status").filter({ hasText: /复制|copy/i }).filter({ hasText: /右侧|sidebar/i }).waitFor();
      assert.equal(await draft.inputValue(), edited);
      assert.deepEqual(await page.evaluate(() => [window.proofPanel, window.proofCalls]), ["super-kanban", []]);
      await page.evaluate(() => { window.proofPanel = null; });
    }
    await place.press("Enter");
    await dialog.getByText(t(mini ? "已取消追加，草稿仍在。" : "输入框已有草稿，已保留原草稿"), { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.proofInbox), ["Keep me"]);
    assert.equal(await draft.inputValue(), edited);
    if (mini) await preflight.press("Enter");
    else await page.evaluate(() => { window.proofInbox = []; });
    await place.evaluate(node => { node.click(); node.click(); });
    await dialog.getByText(t(mini ? "已追加到对话草稿，尚未发送。" : "已放入会话输入框，确认后发送"), { exact: true }).waitFor();
    const expected = mini ? edited : ["fixture-session", edited, "keep"];
    assert.deepEqual(await page.evaluate(() => window.proofCalls), [expected, expected]);
    assert.deepEqual(await page.evaluate(() => window.proofInbox), mini ? ["Keep me", edited] : [edited]);
    assert.deepEqual(requests, []);
    assert.equal((await state()).tasks[0].updatedAt, before.updatedAt);

    // The response is a separate, initially blank note. Only explicit preview
    // and confirmation may write anything to the original card.
    await button(dialog, "收到回复，补记到原卡").press("Enter");
    const note = progress.getByRole("textbox", { name: t("进展内容"), exact: true });
    assert.equal(await note.inputValue(), "");
    await note.fill("Guide awaits a second print.");
    await button(progress, "预览进展").press("Enter");
    assert.deepEqual(requests, []);
    await button(progress, "确认追加进展").press("Enter");
    await button(progress, "返回任务卡").click();
    assert.deepEqual(requests.map(row => row.op), ["task.update"]);
    assert.deepEqual(requests[0].payload.patch, { notes: fields.notes + "\n\nGuide awaits a second print." });
    const saved = (await state()).tasks[0];
    assert.equal(saved.id, card.id);
    assert.equal(saved.status, "in_progress");
    assert.equal(saved.issues.length, 1);
    assert.ok(!saved.acceptedAt);

    // A successful but delayed preflight must not revive a stale request.
    await open.press("Enter");
    await draft.fill("Keep my edits.");
    await page.route(match, delay);
    await (mini ? preflight : place).press("Enter");
    await page.waitForFunction(() => window.proofWaiting);
    await command("task.update", { id: card.id, patch: { acceptanceCriteria: "Linux tests pass" } });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await dialog.getByText(t("原卡或依据已变化，请返回重新核对。草稿仍可复制。")).waitFor();
    hold.resolve();
    await dialog.locator(".sk-modal-foot button:enabled").first().waitFor();
    assert.ok(await (mini ? preflight : place).isDisabled());
    assert.ok(await button(dialog, "收到回复，补记到原卡").isDisabled());
    await dialog.locator("summary").press("Enter");
    assert.ok(await button(row, "带入此要求").isDisabled());
    await page.unroute(match, delay);
    await command("task.delete", { id: card.id });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    const recovery = page.locator(".sk-drawer textarea[readonly]");
    await recovery.waitFor();
    assert.doesNotMatch(await recovery.inputValue(), /Keep my edits/);
    assert.equal(await draft.inputValue(), "Keep my edits.");
    assert.deepEqual(await page.evaluate(() => window.proofCalls), [expected, expected]);
    await page.keyboard.press("Escape");
    await button(dialog, "确认放弃草稿").press("Enter");
    await dialog.waitFor({ state: "hidden" });
  } finally {
    hold.resolve();
    page.off("request", observe);
    await page.unroute(match, delay);
  }
}
