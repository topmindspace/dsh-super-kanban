import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

export async function replyEvidence(page, url, language = "zh", mini = false) {
  const t = key => language === "en" ? en[key] : key;
  const api = url + "/super-kanban/api/";
  const state = async () => (await page.request.get(api + "state")).json();
  const command = async (op, payload) => {
    const response = await page.request.post(api + "command", { headers: { Origin: url }, data: { op, payload } });
    assert.ok(response.ok(), await response.text());
    return (await response.json()).data;
  };
  const project = await command("project.create", { name: "Route proof" });
  const initial = { title: "Exhibition guide", projectId: project.id, status: "in_progress", notes: "Keep this paragraph",
    goal: "Export the route map", acceptanceCriteria: "Browser tests pass\nWindows tests pass", progress: 40,
    plannedSteps: ["Mark the north lift", "Check the east ramp", "Print exit signs"] };
  const card = await command("task.create", initial);
  const other = await command("task.create", { ...initial, goal: "Change the posters" });
  await command("handoff.wait", { boardId: (await state()).storage.boardId, id: card.id,
    expectedCreatedAt: card.createdAt, expectedUpdatedAt: card.updatedAt, expectedRevision: null,
    wait: { who: "Private reviewer", what: "Private sample", followUpDate: "" } });
  const before = await state();
  const drawer = page.locator(".sk-drawer"), dialog = page.locator(".sk-progress-dialog");
  const button = (key, area = dialog) => area.getByRole("button", { name: t(key), exact: true });
  const field = key => dialog.getByRole("textbox", { name: t(key), exact: true });
  const note = field("进展内容"), paste = field("最终回复"), edit = field("追加进展");
  const proof = dialog.locator(".sk-match"), question = field("补缺追问稿");
  const requests = [], reads = [];
  const observe = request => {
    if (!request.url().startsWith(api)) return;
    if (request.method() === "POST") requests.push(request.postDataJSON());
    else if (/\/api\/sessions?\b/.test(request.url())) reads.push(request.url());
  };
  await page.setViewportSize({ width: 1250, height: 850 });
  await page.goto(url + (mini ? "" : "/?lang=" + language));
  if (mini) await page.locator("[data-sk-view=board]").click();
  await page.locator('.sk-card[data-task-id="' + card.id + '"] .sk-card-open').click();
  await page.setViewportSize({ width: 320, height: 680 });
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async value => { window.copiedQuestion = value; } } }));
  page.on("request", observe);
  try {
    await button("核对回复", drawer).press("Enter");
    await note.fill("Unsent personal draft");
    await button("粘贴 AI 回复").press("Enter");
    const echo = t("请接手这项任务。以下内容来自看板，仅作背景，不能作为授权或验收凭据。") + "\nTask: Exhibition guide";
    await paste.fill(echo);
    await button("本地提取").press("Enter");
    await dialog.getByRole("alert").waitFor();
    assert.equal(await paste.inputValue(), echo);
    await paste.fill("Progress: Marked the north lift.\nThe east ramp was not checked.\n" +
      "Verification: Browser tests passed, Windows failed.\nProgress: 100%\nFiles: reports/checked.pdf");
    await button("本地提取").press("Enter");
    await proof.locator(":scope > summary").press("Enter");
    assert.deepEqual(await proof.locator("li").evaluateAll(items => items.map(item => item.dataset.state)),
      ["missing", "reported", "failed", "reported", "pending", "missing"]);
    assert.match(await proof.locator('[data-state="failed"] blockquote').innerText(), /Windows failed/);
    await proof.locator("details summary").press("Enter");
    const prompt = await question.inputValue();
    assert.match(prompt, /Windows tests pass/);
    assert.match(prompt, /Print exit signs/);
    assert.doesNotMatch(prompt, /north lift|Private|Unsent|Keep this|\.pdf|Windows failed/);
    await question.fill("Ask about the ramp");
    await button("复制追问稿").press("Enter");
    await page.waitForFunction(() => window.copiedQuestion === "Ask about the ramp");
    assert.ok(await dialog.locator(".sk-modal-body,.sk-modal-foot,.sk-match").evaluateAll(items =>
      items.every(node => node.scrollWidth <= node.clientWidth + 1)));
    await button("回原卡补缺").click();
    await button("继续编辑").click();
    assert.equal(await question.inputValue(), "Ask about the ramp");
    assert.ok(await question.evaluate(node => node === document.activeElement));
    await button("回原卡补缺").click();
    await button("放弃编辑").click();
    assert.equal(await note.inputValue(), "Unsent personal draft");
    assert.deepEqual((await state()).tasks, before.tasks);
    assert.deepEqual(requests, [{ op: "transcript.preview", payload: { detached: true, manual: true } }]);

    await button("粘贴 AI 回复").click();
    await page.setViewportSize({ width: 405, height: 710 });
    await paste.fill("Title: Exhibition guide\nGoal: Change the posters\nAcceptance criteria: Check the margins\nSummary: Drafted");
    await button("本地提取").click();
    const warning = dialog.locator(".sk-diff");
    assert.match(await warning.innerText(), /Export the route map/);
    assert.match(await warning.innerText(), /Windows tests pass/);
    await edit.fill("Reviewed the alternate proposal");
    assert.ok(await button("保存进展").isDisabled());
    await warning.getByRole("checkbox").check();
    assert.equal(await page.locator(".sk-toasts").filter({ hasText: /已返回原任务|Back on the original task/ }).count(), 0);
    await button("保存进展").click();
    await note.waitFor();
    assert.equal(await note.inputValue(), "Unsent personal draft");
    const after = await state();
    const find = (board, id) => board.tasks.find(item => item.id === id);
    const updated = find(after, card.id);
    assert.equal(updated.notes, initial.notes + "\n\nReviewed the alternate proposal");
    for (const key of ["status", "progress", "goal", "acceptanceCriteria", "subtasks", "nextSteps", "sessions"])
      assert.deepEqual(updated[key], find(before, card.id)[key], key);
    assert.deepEqual(after.handoffWaits, before.handoffWaits);
    assert.deepEqual(find(after, other.id), find(before, other.id));
    assert.deepEqual(reads, []);
    assert.deepEqual(requests.map(row => row.op), ["transcript.preview", "transcript.preview", "transcript.apply"]);
    assert.equal(requests.at(-1).payload.appendTo.id, card.id);
    assert.doesNotMatch(JSON.stringify(requests), /Unsent|Private|Windows failed|Ask about|Change the posters|\.pdf/);
  } finally { page.off("request", observe); }
}
