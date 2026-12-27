import assert from "node:assert/strict";
import { verifyIncompleteDate } from "./reviewed-inputs.mjs";
import { join } from "node:path";
import en from "../../locales/en.mjs";

// Both host harnesses: two active synthetic projects and at least one
// actionable card. Never press the send button on a host under test.
export async function verifyPortfolioReview(page, language = "zh", { captures } = {}) {
  const label = key => language === "en" ? en[key] : key;
  const dialog = page.getByRole("dialog", { name: label("跨项目复盘"), exact: true });
  const button = key => dialog.getByRole("button", { name: label(key), exact: true });
  const fit = async () => {
    const overflow = await dialog.locator(".sk-modal-body,.sk-modal-foot,.sk-portfolio-action,.sk-retro-prompt")
      .evaluateAll(nodes => nodes.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(overflow, []);
  };
  const views = page.locator("[data-sk-board-views]").first();
  await views.waitFor();
  if (!await page.locator(".sk-today-view").isVisible()) {
    const today = views.locator("[data-sk-view=today]");
    if (await today.isVisible()) await today.click();
    else await views.locator("select").selectOption("today");
  }
  const brief = page.locator(".sk-brief");
  await brief.waitFor();
  if (!await brief.evaluate(el => el.open)) await brief.locator(":scope > summary").click();
  const dates = brief.getByRole("combobox", { name: label("简报日期") });
  await dates.selectOption({ index: 1 });
  assert.equal(await brief.locator(".sk-portfolio-open").count(), 0);
  await dates.selectOption({ index: 0 });
  await brief.locator(".sk-portfolio-open").click();
  const first = dialog.locator(".sk-portfolio-action").first();
  await first.waitFor();
  const title = await first.locator("strong").innerText();
  assert.ok(title && await first.locator("b").innerText());
  await dialog.locator(".sk-portfolio-projects summary").click();
  assert.ok(await dialog.locator(".sk-portfolio-projects > div").count() >= 2);
  await fit();
  if (captures) await dialog.screenshot({ path: join(captures, "portfolio-review.png") });
  const preview = await button("预览 AI 复盘").isVisible();
  if (preview) {
    await button("预览 AI 复盘").click();
    const input = await dialog.locator(".sk-retro-prompt").innerText();
    assert.ok(input.includes("P2 · ") && input.includes("T1 · ") && input.length <= 4000);
    assert.ok(!input.includes(title));
    assert.doesNotMatch(input, /private-only|t_delivery|projectId|workspaceId|report\.md|private-local-only/);
    await button("确认发送并复盘").waitFor();
    await fit();
    await button("返回").click();
  } else await button("复制提纲").waitFor();
  await first.click();
  await dialog.waitFor({ state: "hidden" });
  const heading = page.locator(".sk-drawer-title-v3");
  assert.equal(await heading.innerText(), title);
  await page.keyboard.press("Escape");
  await heading.waitFor({ state: "hidden" });
  return { preview };
}

// Only called by isolated fixtures with a synthetic model and board.
export async function verifyReviewAction(page, dialog, language, kind, title) {
  const label = key => language === "en" ? en[key] : key;
  const button = key => dialog.getByRole("button", { name: label(key), exact: true });
  const create = dialog.locator(".sk-review-convert:visible").first();
  const editor = dialog.locator(".sk-review-editor");
  const requests = [];
  const listener = req => {
    if (!req.url().endsWith("/api/command")) return;
    const body = req.postDataJSON();
    if (body.op === "task.create") requests.push(body.payload);
  };
  page.on("request", listener);
  try {
    await create.click();
    await editor.waitFor();
    const destination = (await editor.locator("strong").first().innerText()).split(" · ").slice(1).join(" · ");
    const note = editor.getByLabel(label("行动说明"));
    assert.ok((await note.inputValue()).trim());
    if (kind === "ai") assert.match(await note.inputValue(), /Confirm release timing|确认下一步/);
    await button("返回").click();
    assert.equal(requests.length, 0);
    await create.click();
    const field = editor.getByLabel(label("行动标题"));
    await field.fill(" ");
    assert.ok(await button("确认创建行动").isDisabled());
    await field.fill(title);
    await note.fill("private-only action");
    await editor.getByLabel(label("验收标准")).fill("synthetic check");
    await editor.getByLabel(label("优先级")).selectOption("P1");
    await editor.getByLabel(label("截止日期")).fill("2030-10-02");
    await verifyIncompleteDate(page, editor.getByLabel(label("截止日期")), () => button("确认创建行动").click());
    assert.ok(await editor.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.equal(requests.length, 0);
    await button("确认创建行动").click();
    await dialog.locator(".sk-review-track").getByText(title, { exact: true }).waitFor();
    const receipt = dialog.locator(".sk-review-receipt");
    await receipt.getByRole("button", {name:label("打开任务"), exact:true}).waitFor();
    assert.ok(destination && (await receipt.innerText()).includes(label("已添加到「{0}」").replace("{0}", destination)));
    assert.ok(await receipt.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.equal(requests.length, 1);
    assert.equal(requests[0].reviewAction.kind, kind);
    assert.ok(requests[0].requestId);
    assert.equal(requests[0].priority, "P1");
    assert.equal(requests[0].dueDate, "2030-10-02");
    assert.equal(requests[0].acceptanceCriteria, "synthetic check");
    if (kind === "ai") {
      assert.equal(await dialog.locator(".sk-review-convert:visible").count(), 0);
      await dialog.locator(".sk-retro-answer").waitFor();
    }
    return requests[0].reviewAction.sourceId;
  } finally { page.off("request", listener); }
}

export async function verifyDailyFollowUp(page, title) {
  const card = page.locator(".sk-brief .sk-review-track").filter({ hasText: title });
  await card.locator(".sk-brief-row").click();
  assert.equal(await page.locator(".sk-drawer-title-v3").innerText(), title);
  await page.keyboard.press("Escape");
  await page.locator(".sk-drawer-title-v3").waitFor({ state: "hidden" });
}

// This second stage runs only in startFixture with a synthetic chatAnswer
// containing "T1: Check progress\nT1: Duplicate\nT99: Unknown".
export async function verifyPortfolioMock(page, fixture, language = "zh") {
  const label = key => language === "en" ? en[key] : key;
  const dialog = page.getByRole("dialog", { name: label("跨项目复盘"), exact: true });
  const button = key => dialog.getByRole("button", { name: label(key), exact: true });
  assert.equal(new URL(page.url()).origin, fixture.url);
  assert.equal(new URL(fixture.url).hostname, "127.0.0.1");
  const sent = [];
  const listener = request => {
    if (request.url() === fixture.url + "/super-kanban/api/chat") sent.push(request.postDataJSON());
  };
  page.on("request", listener);
  try {
    const { preview } = await verifyPortfolioReview(page, language);
    assert.ok(preview);
    assert.equal(sent.length, 0);
    await page.locator(".sk-portfolio-open").click();
    const title = await dialog.locator(".sk-portfolio-action strong").first().innerText();
    await button("预览 AI 复盘").click();
    const prompt = await dialog.locator(".sk-retro-prompt").innerText();
    await button("确认发送并复盘").click();
    await dialog.locator(".sk-retro-answer").waitFor();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].input, prompt);
    assert.equal(sent[0].context, undefined);
    assert.equal(sent[0].reference, undefined);
    const links = dialog.locator(".sk-portfolio-action:visible");
    assert.equal(await links.count(), 1);
    assert.equal(await links.locator("strong").innerText(), title);
    assert.equal(await dialog.locator(".sk-retro-answer a").count(), 0);
    const child = "Synthetic AI follow-up";
    const source = await verifyReviewAction(page, dialog, language, "ai", child);
    const persisted = fixture.readState().tasks.filter(task => task.tags?.includes("review:ai"));
    assert.equal(persisted.length, 1);
    assert.deepEqual(persisted[0].relations, [{ type: "parent", taskId: source }]);
    await links.click();
    assert.equal(await page.locator(".sk-drawer-title-v3").innerText(), title);
    await page.keyboard.press("Escape");
    await verifyDailyFollowUp(page, child);
    const update = await page.request.post(fixture.url + "/super-kanban/api/command", {
      headers: { Origin: fixture.url }, data: { op: "task.move", payload: { id: persisted[0].id,
        expectedUpdatedAt: persisted[0].updatedAt, status: "in_progress" } },
    });
    assert.ok(update.ok());
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.locator(".sk-brief .sk-review-track").filter({ hasText: child })
      .getByText(label("进行中"), { exact: false }).first().waitFor();
    await page.locator(".sk-portfolio-open").click();
    assert.equal(await dialog.locator(".sk-review-linked").count(), 1);
    await verifyReviewAction(page, dialog, language, "local", "Synthetic local follow-up");
    await button("预览 AI 复盘").click();
    assert.equal(await dialog.locator(".sk-retro-prompt").innerText(), prompt);
    await button("确认发送并复盘").waitFor();
    // Commit from a separate client. A visibility refresh can race SSE, so
    // both paths must see the same revision, even after the dialog closes.
    const projects = fixture.readState().projects.filter(project => !project.archived);
    assert.ok(projects.length);
    for (const project of projects) {
      const changed = await page.request.post(fixture.url + "/super-kanban/api/command", {
        headers: { Origin: fixture.url }, data: { op: "project.update", payload: {
          id: project.id, expectedUpdatedAt: project.updatedAt, patch: { archived: true },
        } },
      });
      assert.ok(changed.ok());
    }
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await dialog.getByRole("alert").waitFor();
    assert.equal(await button("确认发送并复盘").count(), 0);
    assert.equal(sent.length, 1);
  } finally { page.off("request", listener); }
}
