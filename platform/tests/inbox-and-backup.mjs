import { selectView } from "./navigation.mjs";
import { verifyScheduledBackup } from "../../tests/browser/sync-transfer.mjs";
import { verifyReviewAction, verifyDailyFollowUp } from "../../tests/browser/portfolio-review.mjs";
import { checkPackages } from "../../tests/browser/board-package.mjs";
import { verifyBrief, verifyMemory, verifyVersions } from "../../tests/browser/workspace-continuity.mjs";
import { verifyMultiLink } from "./multi-link.mjs";
import assert from "node:assert/strict";
import { join } from "node:path";

async function capture(page, name) {
  if (process.env.KANBAN_SCREENSHOTS) await page.screenshot({ animations: "disabled",
    path: join(process.env.KANBAN_SCREENSHOTS, name + ".png") });
}
import { checkDiscovery } from "./automatic-discovery.mjs";

// This is a separate browser context. It exercises the compiled Mini App and
// real storage while keeping the host sessions, agent and replies synthetic.
function conversations() {
  const calls = window.calls = { lists: 0, reads: [], observations: [], runs: [], permissions: [], cancellations: [] };
  const current = {
    sessionId: "synthetic-selected-session", title: "为展览制作海报", status: "idle", updatedAtMs: Date.now() - 30_000,
    lastAssistantText: "目标：完成海报初稿\n进展：已确定主色调\n截止日期：2030-05-06\n下一步：补齐活动日期",
  };
  window.offlineTurn = () => {
    current.lastAssistantText = "进展：完成印刷复核\n交付物：output/proof.pdf\n下一步：提交校样";
    current.updatedAtMs += 3000;
  };
  let observer;
  window.endObserver = () => observer.resolve();
  window.nextTurn = () => {
    const event = data => observer.onEvent({ sessionId: current.sessionId, title: current.title, ...data });
    event({ type: "turn.started" });
    current.lastAssistantText = "已完成海报排版。\n交付物：\x60output/poster.png\x60";
    current.updatedAtMs = Date.now();
    event({ type: "message.committed", text: "中间回复，尚在处理" });
    event({ type: "turn.finished", status: "finished", text: current.lastAssistantText });
  };
  window.interruptGlobal = status => {
    const event = data => observer.onEvent({ sessionId: current.sessionId, title: current.title, ...data });
    event({ type: "turn.started" });
    event({ type: "message.committed", text: "进展：中止的交付\n交付物：output/stale.png" });
    event({ type: "turn.finished", status });
  };
  window.miniapp = {
    session: {
      async list() {
        calls.lists++;
        const { sessionId, title, status, updatedAtMs } = current;
        return { sessions: [{ sessionId, title, status, updatedAtMs },
          { sessionId: "synthetic-other-session", title: "另一个项目", status: "idle", updatedAtMs: updatedAtMs - 1000 }] };
      },
      async get(id) {
        calls.reads.push(id);
        if (id === "synthetic-other-session") return { sessionId: id, title: "另一个项目", status: "idle",
          updatedAtMs: current.updatedAtMs - 1000, lastAssistantText: "进展：核对第二套尺寸" };
        if (id !== current.sessionId) throw { code: "SESSION_NOT_FOUND" };
        return { ...current };
      },
      observe(options, { onEvent }) {
        calls.observations.push(options);
        return new Promise(resolve => { observer = { requestId: options.requestId, onEvent, resolve }; });
      },
    },
    agent: {
      async run({ requestId, text }, { onEvent }) {
        calls.runs.push(text);
        if (text.includes("根据匿名样本比较项目进度")) return { status: "finished",
          text: "T1：确认下一步，完成后请交付校样。\nT1 再次确认\nT99 无效编号 [无效链接](https://invalid.example)" };
        if (text.includes("对照原记忆和一条当前依据")) return { status: "finished",
          text: JSON.stringify({ summary: "校对三种尺寸，包含横版。" }) };
        if (text.includes("精简为可复用")) return { status: "finished",
          text: JSON.stringify({ summary: "交付前核对两种海报尺寸" }) };
        if (!text.includes("仅提炼一张任务卡")) return { status: "finished", text: "**进展**\n\n1. 优先解决任务 1 的阻碍\n2. [待核对](https://example.org/test) <img src=x> 仅供核对" };
        onEvent({ type: "permission.requested", sessionId: "synthetic-agent", requestId });
        return { status: "finished", text: JSON.stringify({ title: "核对展览海报信息", goal: "确认主色调与活动时间",
          criteria: "日期与活动安排一致", summary: "主色调已定", nextSteps: ["补齐活动日期"],
          status: "done", artifacts: ["untrusted.png"] }) };
      },
      async reply(request) { calls.permissions.push(request.decision); },
      async cancel(id) {
        calls.cancellations.push(id);
        if (observer?.requestId === id) { observer.resolve(); observer = null; }
      },
    },
    host: { ui: { subscribe(callback) {
      callback({ language: "zh-Hans", theme: "light" });
      return { dispose() {} };
    } } },
  };
}

const button = (page, name) => page.getByRole("button", { name, exact: true });
const state = page => page.evaluate(async () => (await fetch("/super-kanban/api/state")).json());
const calls = page => page.evaluate(() => window.calls);
const nav = (page, name) => selectView(page, name);

async function checkInbox(page) {
  const before = await state(page);
  const inbox = button(page, "会话收件箱");
  await inbox.click();
  const dialog = page.locator(".sk-session-inbox");
  assert.equal(await dialog.locator(".sk-inbox-start .primary").innerText(), "提取当前会话");
  assert.match(await dialog.innerText(), /授权覆盖所有对话.*本次允许.*本次运行期间/);
  assert.match(await dialog.locator(".sk-inbox-discovery").innerText(), /可随时暂停/);
  const resting = await calls(page);
  assert.deepEqual([resting.lists, resting.reads, resting.observations, resting.runs], [0, [], [], []]);
  await capture(page, "inbox-entry");
  await button(page, "发现最近会话").click();
  const conversation = page.getByRole("button", { name: /为展览制作海报/ });
  await conversation.waitFor();
  await capture(page, "session-list");
  const listed = await calls(page);
  assert.deepEqual([listed.lists, listed.reads, listed.observations, listed.runs], [1, [], [], []]);
  await conversation.click();
  await button(page, "跟踪此会话").click();
  const tracked = await calls(page);
  assert.deepEqual(tracked.reads, ["synthetic-selected-session"]);
  assert.deepEqual(tracked.observations.map(item => item.sessionId), tracked.reads);
  assert.ok(tracked.observations[0].requestId && !tracked.observations[0].all);

  await button(page, "AI 提炼").click();
  await button(page, "确认提炼").waitFor();
  assert.deepEqual((await calls(page)).runs, []);
  assert.match(await page.getByRole("dialog").last().innerText(), /已确定主色调/);
  const raw = dialog.locator("details pre");
  assert.ok(!await raw.isVisible());
  await dialog.getByText("查看会话资料原文", { exact: true }).click();
  const disclosed = JSON.parse(await raw.innerText());
  assert.deepEqual(await dialog.locator(".sk-inbox-summary p").allTextContents(), [disclosed.title, disclosed.reply]);
  await button(page, "确认提炼").click();
  await page.waitForFunction(() => Array.from(document.querySelectorAll('input, textarea'))
    .some(field => field.value === "核对展览海报信息"));
  const analysis = await calls(page);
  assert.deepEqual(analysis.permissions, ["deny"]);
  assert.equal(analysis.runs.length, 1);
  assert.match(analysis.runs[0], /已确定主色调/);
  assert.doesNotMatch(analysis.runs[0], /synthetic-|另一个项目/);
  await page.getByRole("checkbox", { name: "补齐活动日期", exact: true }).check();
  await page.getByRole("checkbox", { name: /2030-05-06/ }).check();
  const note = page.locator(".sk-inbox-note");
  assert.ok(await note.evaluate(el => el.scrollHeight <= el.clientHeight + 1), "the review message must be readable");
  await capture(page, "session-refine");
  assert.equal((await state(page)).tasks.length, before.tasks.length);
  await button(page, "创建任务").click();
  await page.getByRole("dialog").last().waitFor({ state: "hidden" });
  const created = await state(page);
  assert.equal(created.tasks.length, before.tasks.length + 1);
  const task = created.tasks.find(row => row.title === "核对展览海报信息");
  assert.equal(task.dueDate, "2030-05-06");
  assert.ok(task.subtasks.some(row => row.text === "补齐活动日期" && row.source === "manual"));
  assert.match(task.captureKey, /^[a-f0-9]{64}$/);
  assert.notEqual(task.status, "done");
  assert.doesNotMatch(JSON.stringify(created), /synthetic-|untrusted\.png|另一个项目|proof-v2\.txt|Updated margin|brief-schedule/);

  await inbox.locator(".sk-today-badge").filter({ hasText: /^1$/ }).waitFor();
  // This same turn was saved with reviewed AI wording. The original is
  // visible but must not silently be appended on a second visit.
  await inbox.click();
  await conversation.click();
  const changes = page.locator(".sk-review-write");
  const summary = changes.locator("summary");
  const include = page.getByRole("checkbox", { name: "追加提取的进展", exact: true });
  await include.waitFor();
  assert.equal(await include.isChecked(), false);
  assert.equal(await page.getByRole("textbox", { name: "追加进展", exact: true }).inputValue(), "已确定主色调");
  assert.ok(await button(page, "更新任务").isDisabled());
  assert.equal(await button(page, "更新并继续").count(), 0);
  await capture(page, "session-revisit");
  await page.evaluate(() => {
    const run = window.miniapp.agent.run;
    window.miniapp.agent.run = async () => {
      window.miniapp.agent.run = run;
      throw { code: "PERMISSION_DENIED", message: "permission_denied" };
    };
  });
  await button(dialog, "AI 提炼").click();
  await button(dialog, "确认提炼").click();
  const denied = dialog.getByRole("alert").filter({ hasText: "未发送给模型" });
  await denied.waitFor();
  assert.doesNotMatch(await denied.innerText(), /计费/);
  await capture(page, "session-agent-denied");
  assert.equal(await page.getByRole("textbox", { name: "追加进展", exact: true }).inputValue(), "已确定主色调");
  assert.ok(await button(page, "更新任务").isDisabled());
  await page.evaluate(() => {
    const run = window.miniapp.agent.run;
    window.miniapp.agent.run = async () => {
      window.miniapp.agent.run = run;
      return { status: "finished", text: "{}" };
    };
  });
  await button(dialog, "AI 提炼").click();
  await button(dialog, "确认提炼").click();
  await dialog.getByRole("alert").filter({ hasText: "可能已计费" }).waitFor();
  assert.ok(await button(page, "更新任务").isDisabled());
  assert.deepEqual((await state(page)).tasks, created.tasks);
  await include.check();
  // The reviewed wording changed both the goal and the note. Selecting
  // the original note alone does not acknowledge the goal conflict.
  const comparison = dialog.locator(".sk-progress-compare");
  const confirm = dialog.getByRole("checkbox", { name: "已核对冲突，仍要保存本次修改", exact: true });
  assert.ok(await button(page, "更新任务").isDisabled());
  assert.equal(await confirm.isChecked(), false);
  await comparison.locator("summary").click();
  const goal = comparison.locator('[data-state="conflict"]').filter({ hasText: "完成海报初稿" });
  assert.match(await goal.innerText(), /目标冲突.*确认主色调与活动时间/);
  await comparison.locator("summary").click();
  await confirm.check();
  assert.ok(await button(page, "更新任务").isEnabled());
  assert.match(await summary.innerText(), /新增备注 1 段/);
  await summary.click();
  assert.match(await changes.innerText(), /将追加\s+已确定主色调/);
  assert.match(await changes.innerText(), /原备注\s+主色调已定/);
  await include.uncheck();
  assert.ok(await button(page, "更新任务").isDisabled());
  await include.check();
  assert.equal(await confirm.isChecked(), false, "editing the selection requires a fresh conflict check");
  assert.ok(await button(page, "更新任务").isDisabled());
  await include.uncheck();
  assert.deepEqual((await state(page)).tasks, created.tasks);
  await button(page, "返回列表").click();
  await button(page, "放弃编辑").click();
  await button(page, "关闭").click();
  const revisited = (await calls(page)).reads;
  assert.deepEqual(revisited, [...tracked.reads, ...tracked.reads]);
  await page.evaluate(() => window.nextTurn());
  await inbox.locator(".sk-today-badge").filter({ hasText: /^2$/ }).waitFor();
  assert.deepEqual((await calls(page)).reads, revisited, "an event cannot trigger a conversation read");
  assert.deepEqual((await state(page)).tasks, created.tasks, "tracking proposes but never commits changes");
  await inbox.click();
  await conversation.filter({ hasText: "已有交付物，等待验收" }).waitFor();
  await conversation.click();
  await button(page, "更新任务").waitFor();
  const fileChoice = page.getByRole("checkbox", { name: "output/poster.png" });
  assert.ok(await fileChoice.isChecked());
  assert.match(await summary.innerText(), /状态仍为.+新增引用 1 条.+加入待验收/);
  await fileChoice.uncheck();
  assert.doesNotMatch(await summary.innerText(), /新增引用/);
  await fileChoice.check();
  const status = page.getByRole("combobox", { name: "状态", exact: true });
  await status.selectOption("blocked");
  assert.match(await summary.innerText(), /→/);
  await status.selectOption(task.status);
  assert.match(await summary.innerText(), /状态仍为.+新增引用 1 条/);
  await changes.evaluate(el => el.closest(".sk-modal-body").scrollTop = 0);
  await page.setViewportSize({ width: 360, height: 720 });
  const overflow = await page.locator(".sk-session-inbox, .sk-session-inbox .sk-modal-body, .sk-session-inbox .sk-modal-foot, .sk-inbox-line")
    .evaluateAll(elements => elements.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
  assert.deepEqual(overflow, [], "narrow inbox layout");
  await capture(page, "session-review-mobile");
  const turn = page.locator(".sk-reply-changes");
  await turn.locator("summary").click();
  assert.match(await turn.innerText(), /已确定主色调/);
  assert.match(await turn.innerText(), /本次未再提及/);
  assert.match(await turn.innerText(), /poster\.png/);
  await turn.evaluate(el => el.scrollIntoView({ block: "center" }));
  await capture(page, "turns");
  await turn.locator("summary").click();
  await changes.locator("summary").click();
  assert.match(await changes.innerText(), /output\/poster\.png/);
  await changes.evaluate(el => el.scrollIntoView({ block: "end" }));
  await capture(page, "delivery-review");
  await button(page, "更新任务").click();
  await page.getByRole("dialog").last().waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1180, height: 800 });
  const updated = await state(page);
  assert.equal(updated.tasks.length, created.tasks.length);
  const card = updated.tasks.find(item => item.id === task.id);
  assert.equal(card.captureKey, task.captureKey);
  assert.ok(card.captureStamp > task.captureStamp);
  assert.equal(card.attention, "acceptance");
  assert.equal(card.status, task.status, "reported delivery must not imply acceptance");
  assert.deepEqual(card.reportedFiles, ["output/poster.png"]);
  assert.deepEqual([card.sessions, card.artifacts], [[], []]);
  assert.deepEqual((await calls(page)).reads, [...revisited, ...tracked.reads]);
  assert.equal((await calls(page)).runs.length, 1);
  await inbox.click();
  await button(page, "暂停跟踪").click();
  assert.deepEqual((await calls(page)).cancellations, [tracked.observations[0].requestId]);
  // Global observers receive a final message before the end status. A
  // failed or aborted turn must not replace the previous valid comparison.
  await button(page, "开启自动发现").click();
  await button(page, "暂停跟踪").waitFor();
  for (const status of ["error", "aborted"]) {
    await page.evaluate(value => window.interruptGlobal(value), status);
    await conversation.filter({ hasText: status === "error" ? "最后一轮受阻" : "最后一轮被中止" }).waitFor();
  }
  await button(page, "暂停跟踪").click();
  assert.equal((await calls(page)).reads.length, 3);
  await conversation.click();
  await turn.locator("summary").click();
  assert.doesNotMatch(await turn.innerText(), /中止的交付|stale\.png/);
  assert.match(await turn.innerText(), /已确定主色调/);
  await button(page, "返回列表").click();
  await button(page, "清空并停止").click();
  await page.evaluate(() => window.offlineTurn());
  await button(page, "检查关联会话有没有更新").click();
  await page.locator(".sk-catchup").waitFor();
  assert.equal(await page.locator(".sk-inbox-item").count(), 1);
  assert.equal(await page.getByText("另一个项目").count(), 0);
  assert.equal((await calls(page)).reads.length, 4);
  await page.locator(".sk-catchup").scrollIntoViewIfNeeded();
  await capture(page, "catchup");
  await conversation.click();
  await page.getByText("与已保存的任务对比").click();
  assert.match(await turn.innerText(), /主色调已定/);
  assert.equal((await calls(page)).reads.length, 5);
  assert.deepEqual((await state(page)).tasks, updated.tasks);
  await button(page, "返回列表").click();
  await button(page, "关闭").click();
  await nav(page, "artifacts");
  const file = page.locator(".sk-artifact-row").filter({ hasText: "output/poster.png" });
  await file.waitFor();
  await page.getByLabel("文件类别").selectOption("reported");
  await page.getByRole("searchbox", { name: "搜索文件、引用、路径或任务" }).fill("海报 png");
  await page.locator(".sk-delivery-sheet summary").click();
  const manifest = await page.getByLabel("本页文件清单").inputValue();
  assert.match(manifest, /文字引用，未核实/);
  assert.match(manifest, /output\/poster.png/);
  assert.doesNotMatch(manifest, /synthetic-|untrusted|另一个项目/);
  await capture(page, "deliveries");
  await verifyVersions(page, file, "zh", process.env.KANBAN_SCREENSHOTS);
  const verdict = page.getByLabel("版本验收状态");
  await verdict.selectOption("action");
  assert.equal(await file.count(), 0);
  await verdict.selectOption("accepted");
  await file.waitFor();
  await verdict.selectOption("");
  assert.equal(await file.locator('a, img, iframe, video, .sk-artifact').count(), 0);
  assert.equal(await file.getByRole("button", { name: /打开|预览|定位|运行/ }).count(), 0);
  assert.equal(await button(file, "复制").count(), 1);
  await button(file, "来源任务").click();
  const drawer = page.getByRole("dialog").last();
  await drawer.getByText("output/poster.png", { exact: true }).waitFor();
  assert.equal(await drawer.locator(".sk-reported a, .sk-reported img").count(), 0);
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "hidden" });
  await nav(page, "today");
}

async function checkBackup(page) {
  const maintenance = async () => {
    await button(page, "更多看板操作").click();
    await page.getByRole("menuitem", { name: "维护与备份" }).click();
  };
  await maintenance();
  const shelf = page.locator(".sk-archive-shelf");
  await shelf.locator("summary").click();
  await shelf.getByText("proof-v2.txt", { exact: true }).waitFor();
  await shelf.getByLabel("仅看未关联副本").check();
  await shelf.getByText("没有匹配的副本").waitFor();
  await shelf.getByLabel("仅看未关联副本").uncheck();
  await button(shelf, "移除副本").click();
  await button(shelf, "取消").click();
  const ready = page.waitForEvent("download");
  await button(shelf, "下载副本").click();
  const file = await ready;
  assert.equal(file.suggestedFilename(), "proof-v2.txt");
  const recovered = [];
  for await (const chunk of await file.createReadStream()) recovered.push(chunk);
  assert.equal(Buffer.concat(recovered).toString(), "Header\nUpdated margin\nAdd bleed\nFooter\n");
  await capture(page, "shelf");
  await checkPackages(page, process.env.KANBAN_SCREENSHOTS, "minimax");
  await verifyScheduledBackup(page, process.env.KANBAN_SCREENSHOTS);
  await button(page, "备份到文件").click();
  const downloadReady = page.waitForEvent("download");
  await button(page, "只导出记录 · 明文，不含文件").click();
  const download = await downloadReady;
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  const backup = JSON.parse(bytes);
  assert.equal(backup.format, "super-kanban/minimax-v1");
  assert.equal(backup.state.settings, undefined);
  assert.doesNotMatch(bytes.toString(), /synthetic-|untrusted\.png|另一个项目/);
  const count = backup.state.tasks.length;
  await nav(page, "today");
  await button(page, "新建任务").click();
  const draft = page.getByRole("dialog").last();
  await draft.getByLabel("标题", { exact: true }).fill("恢复前保留的修改");
  await button(draft, "创建任务").click();
  await draft.waitFor({ state: "hidden" });
  await maintenance();
  await button(page, "从备份恢复").click();
  await page.getByLabel("选择文件并预览").setInputFiles({
    name: download.suggestedFilename(), mimeType: "application/json", buffer: bytes,
  });
  const preview = page.locator(".sk-restore-preview");
  await preview.getByText("任务 " + (count + 1) + " → " + count, { exact: false }).waitFor();
  assert.equal((await state(page)).tasks.length, count + 1);
  await button(preview, "确认恢复").click();
  await preview.waitFor({ state: "hidden" });
  const restored = await state(page);
  assert.deepEqual(restored.tasks.map(task => task.id), backup.state.tasks.map(task => task.id));
  const captured = restored.tasks.find(task => task.captureKey);
  assert.equal(captured.attention, "acceptance");
  assert.equal(restored.projects[0].memories.length, 3);
  const expected = structuredClone(backup.state.projects[0].memories);
  for (const row of expected) {
    const source = backup.state.tasks.find(t => t.id === row.source?.taskId);
    if (source && source.updatedAt === row.source.updatedAt) row.source.updatedAt = restored.tasks.find(t => t.id === source.id).updatedAt;
  }
  assert.deepEqual(restored.projects[0].memories, expected);
  await shelf.locator("summary").click();
  await shelf.getByText("proof-v2.txt", { exact: true }).waitFor();
  await shelf.getByText(/ · v2/).waitFor();
  assert.deepEqual(captured.deliverySeries[0].versions.map(v => v.decision), ["revise", "accepted"]);
  assert.deepEqual(captured.reportedFiles, ["output/poster.png"]);
  await page.getByText("本机恢复点", { exact: true }).click();
  await button(page, "预览恢复").first().click();
  await preview.getByText("任务 " + count + " → " + (count + 1), { exact: false }).waitFor();
  await button(preview, "确认恢复").click();
  await preview.waitFor({ state: "hidden" });
  const rolledBack = await state(page);
  assert.equal(rolledBack.tasks.length, count + 1);
  assert.ok(rolledBack.tasks.some(task => task.title === "恢复前保留的修改"));
}

// The host resolves a running observer on revocation. It rejects new reads,
// including the title shortcut outside the inbox. Neither path should retry.
export async function checkChatRevocation(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1180, height: 800 }, locale: "zh-CN" });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.addInitScript(conversations);
    await page.goto(url);
    await page.locator(".sk-today-view").waitFor();
    await nav(page, "today");
    const before = await state(page);
    const inbox = button(page, "会话收件箱");
    const panel = page.locator(".sk-session-inbox");
    await inbox.click();
    await button(panel, "发现最近会话").click();
    await panel.getByRole("button", { name: /另一个项目/ }).click();
    const progress = panel.getByLabel("进展", { exact: true });
    await progress.fill("保留手动编辑");
    await button(panel, "跟踪此会话").click();
    await button(panel, "暂停跟踪").click();
    assert.equal(await progress.inputValue(), "保留手动编辑");
    await button(panel, "跟踪此会话").click();
    await button(panel, "AI 提炼").click();
    await button(panel, "确认提炼").waitFor();
    await page.evaluate(() => window.endObserver());
    const recovered = panel.getByLabel("未保存的任务草稿");
    await recovered.waitFor();
    assert.equal(await recovered.inputValue(), "保留手动编辑");
    assert.doesNotMatch(await panel.innerText(), /另一个项目|核对第二套尺寸|确认提炼|创建任务|跟踪此会话/);
    await capture(page, "session-access-lost");
    await button(panel, "关闭").click();
    await button(panel, "放弃编辑").click();
    await inbox.click();
    await button(panel, "发现最近会话").click();
    await panel.getByRole("button", { name: /另一个项目/ }).waitFor();
    await button(panel, "开启自动发现").click();
    await button(panel, "关闭").click();
    await page.evaluate(() => {
      window.miniapp.session.get = async () => { throw { code: "PERMISSION_DENIED" }; };
    });
    await button(page, "新建任务").click();
    await button(page, "填入当前对话标题").click();
    await page.getByText(/无法读取当前对话/).waitFor();
    await page.keyboard.press("Escape");
    await inbox.click();
    await button(panel, "开启自动发现").waitFor();
    assert.equal(await panel.locator(".sk-inbox-item").count(), 0);
    const log = await calls(page);
    assert.equal(log.lists, 2);
    assert.deepEqual(log.reads, ["synthetic-other-session"]);
    assert.deepEqual(log.runs, []);
    assert.deepEqual(log.cancellations, [log.observations[0].requestId, log.observations[2].requestId]);
    assert.deepEqual((await state(page)).tasks, before.tasks);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

export async function inboxAndBackup(browser, url) {
  await checkChatRevocation(browser, url);
  const page = await browser.newPage({ viewport: { width: 1180, height: 800 }, locale: "zh-CN" });
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("response", response => { if (response.status() >= 400) errors.push(response.status() + " " + response.url()); });
  try {
    await page.addInitScript(conversations);
    await page.goto(url);
    await page.locator(".sk-today-view").waitFor();
    await nav(page, "projects");
    await button(page, "查看项目看板 工作台体验升级").click();
    await verifyMemory(page, "zh", process.env.KANBAN_SCREENSHOTS);
    const memory = page.locator(".sk-memory");
    await page.locator(".sk-project-memory").click();
    await button(memory, "提炼候选").click();
    const candidate = memory.locator(".sk-memory-candidate").filter({ hasText: "交付前需要核对两种海报尺寸" });
    await button(candidate, "审核").click();
    await button(memory, "预览 AI 提炼").click();
    const refine = await memory.locator("pre.sk-memory-preview").innerText();
    assert.match(refine, /交付前需要核对两种海报尺寸/);
    assert.doesNotMatch(refine, /private-local-only|工作台体验|补齐版本/);
    assert.deepEqual((await calls(page)).runs, []);
    await button(memory, "确认提炼").click();
    await button(memory, "采用文字").waitFor();
    assert.deepEqual((await calls(page)).runs, [refine]);
    assert.equal((await state(page)).projects[0].memories.length, 2);
    if (process.env.KANBAN_SCREENSHOTS) await memory.screenshot({ path: join(process.env.KANBAN_SCREENSHOTS, "refine.png") });
    await button(memory, "采用文字").click();
    assert.equal(await memory.getByLabel("记忆内容").inputValue(), "交付前核对两种海报尺寸");
    await button(memory, "保存记忆").click();
    await memory.getByText("交付前核对两种海报尺寸", { exact: true }).waitFor();
    await button(memory, "关闭").click();
    await button(page, "项目复盘").click();
    const review = page.locator(".sk-retro");
    await review.locator(".sk-retro-key").waitFor();
    if (process.env.KANBAN_SCREENSHOTS) await review.screenshot({
      animations: "disabled", path: join(process.env.KANBAN_SCREENSHOTS, "project-review.png"),
    });
    assert.equal(await review.locator(".sk-retro-key li").count(), 6);
    await button(review, "预览 AI 复盘").click();
    const anonymous = await review.locator(".sk-retro-prompt").innerText();
    assert.doesNotMatch(anonymous, /补齐版本|核对移动|工作台体验|活动日期|synthetic|private-local-only|交付前先复核|两种海报尺寸/);
    await button(review, "返回").click();
    await review.locator(".sk-retro-memories > summary").click();
    await review.getByRole("checkbox", { name: /交付前核对两种海报尺寸/ }).check();
    if (process.env.KANBAN_SCREENSHOTS) await review.screenshot({ path: join(process.env.KANBAN_SCREENSHOTS, "reference.png") });
    await button(review, "预览 AI 复盘").click();
    const prompt = await review.locator(".sk-retro-prompt").innerText();
    assert.match(prompt, /交付前核对两种海报尺寸/);
    assert.doesNotMatch(prompt, /补齐版本|核对移动|工作台体验|活动日期|synthetic|private-local-only|交付前先复核/);
    assert.deepEqual((await calls(page)).runs, [refine]);
    await button(review, "确认发送并复盘").click();
    await review.getByText("优先解决任务 1 的阻碍").waitFor();
    const result = review.locator(".sk-retro-answer");
    await result.getByText("进展", { exact: true }).waitFor();
    assert.equal(await result.locator(".sk-md-list li").count(), 2);
    assert.equal(await result.locator("a,img").count(), 0);
    await review.locator(".sk-retro-index > summary").filter({ hasText: "任务编号对照" }).click();
    assert.equal(await review.locator(".sk-retro-key li:visible").count(), 6);
    if (process.env.KANBAN_SCREENSHOTS) await review.screenshot({ path: join(process.env.KANBAN_SCREENSHOTS, "review-result.png") });
    assert.deepEqual((await calls(page)).runs, [refine, prompt]);
    assert.deepEqual((await calls(page)).reads, []);
    await button(review, "关闭").click();
    await page.goto(url);
    await nav(page, "today");
    await checkInbox(page);
    await verifyMultiLink(page, url);
    await nav(page, "today");
    await verifyBrief(page, "zh", process.env.KANBAN_SCREENSHOTS, true);
    await checkBackup(page);
    await checkCaptureControls(page);
    await checkPortfolioBridge(page);
    await checkMemoryUpdateBridge(page);
    await checkRetiredProposal(page);
    // One corrupted upload and one incorrect unlock attempt.
    assert.deepEqual(errors, Array(2).fill("400 " + new URL("/super-kanban/api/package/preview", url).href));
  } catch (error) {
    console.error(errors, (await page.locator("body").innerText().catch(() => "")).slice(-1400));
    throw error;
  } finally { await page.close(); }
  await checkDiscovery(browser, url);
}

async function checkCaptureControls(page) {
  const before = await state(page);
  const original = before.tasks.find(item => item.captureKey);
  const manual = before.tasks.find(item => item.title === "恢复前保留的修改");
  await nav(page, "artifacts");
  const file = page.locator(".sk-artifact-row").filter({ hasText: "output/poster.png" });
  await button(file, "来源任务").click();
  const remove = button(page, "移除文件引用 output/poster.png");
  await remove.click();
  await button(page, "确认移除引用").waitFor();
  await page.keyboard.press("Escape");
  assert.deepEqual((await state(page)).tasks, before.tasks);
  await remove.click();
  await button(page, "确认移除引用").click();
  await remove.waitFor({ state: "hidden" });
  await button(page, "解除关联").click();
  await button(page, "确认解除关联").click();
  await button(page, "解除关联").waitFor({ state: "hidden" });
  const unlinked = (await state(page)).tasks.find(item => item.id === original.id);
  assert.ok(!unlinked.captureKey && !unlinked.attention && !unlinked.reportedFiles.length);
  assert.equal(unlinked.notes, original.notes);
  await page.keyboard.press("Escape");
  await nav(page, "today");
  await button(page, "会话收件箱").click();
  await page.evaluate(() => {
    window.miniapp.session.list = () => new Promise(resolve => { window.completeList = resolve; });
  });
  await button(page, "发现最近会话").click();
  await button(page, "取消读取").click();
  await page.evaluate(() => window.completeList({ sessions: [{ sessionId: "late", title: "Late delivery" }] }));
  assert.equal(await page.getByText("Late delivery").count(), 0);
  await page.getByRole("button", { name: /为展览制作海报/ }).click();
  const destination = page.getByRole("combobox", { name: "保存到" });
  const title = page.locator(".sk-session-inbox").getByLabel("标题", { exact: true });
  const match = page.locator(".sk-inbox-match");
  const prior = await state(page);
  const requests = await calls(page);
  await title.fill(manual.title);
  await match.filter({ hasText: manual.title }).waitFor();
  assert.equal(await destination.inputValue(), "");
  await capture(page, "inbox-match");
  await title.fill("本次独立建卡");
  assert.equal(await match.count(), 0);
  await title.fill(manual.title);
  await button(match, "选用已有任务").click();
  assert.equal(await destination.inputValue(), manual.id);
  assert.ok(await destination.evaluate(element => element === document.activeElement));
  assert.deepEqual((await state(page)).tasks, prior.tasks);
  assert.deepEqual(await calls(page), requests);
  await destination.selectOption("");
  assert.equal(await title.inputValue(), manual.title);
  await destination.selectOption(manual.id);
  await button(page, "关联并更新").click();
  await page.getByRole("dialog").last().waitFor({ state: "hidden" });
  const after = await state(page);
  assert.equal(after.tasks.length, before.tasks.length);
  const relinked = after.tasks.find(item => item.id === manual.id);
  assert.equal(relinked.title, manual.title);
  assert.equal(relinked.captureKey, original.captureKey);
  assert.equal(relinked.status, manual.status);
  assert.deepEqual(relinked.reportedFiles, ["output/proof.pdf"], "older delivery must not leak to a newly linked task");
  await page.evaluate(() => {
    window.miniapp.session.get = async id => ({
      sessionId: id || "synthetic-running", title: "In progress",
      status: window.replyStatus, updatedAtMs: Date.now(), lastAssistantText: window.replyText,
    });
    window.replyStatus = "running";
    window.replyText = "进展：Previously delivered\n交付物：output/previous.png";
  });
  await button(page, "会话收件箱").click();
  await button(page, "提取当前会话").click();
  await page.getByText(/本轮仍在生成/).waitFor();
  const progress = page.getByRole("textbox", { name: "进展", exact: true });
  const refresh = button(page, "查看新进展");
  const unavailable = async () => {
    await refresh.waitFor();
    assert.equal(await button(page, "创建任务").count(), 0);
    assert.equal(await button(page, "AI 提炼").count(), 0);
    assert.equal(await progress.inputValue(), "");
    assert.doesNotMatch(await page.locator(".sk-session-inbox").textContent(), /previous\.png|Previously delivered/);
  };
  await unavailable();
  for (const status of ["aborted", "error", "idle"]) {
    await page.evaluate(value => {
      window.replyStatus = value;
      if (value === "idle") window.replyText = "  ";
    }, status);
    await refresh.click();
    await page.getByText(/没有可确认的最终回复/).waitFor();
    await unavailable();
  }
  await page.evaluate(() => { window.replyText = "进展：完成尺寸复核"; });
  await refresh.click();
  await button(page, "创建任务").waitFor();
  assert.equal(await progress.inputValue(), "完成尺寸复核");
  const beforeContext = await calls(page);
  await page.getByText("粘贴前文补全", { exact: true }).click();
  await page.getByLabel("较早的回复").fill("标题：旧标题。 目标：交付海报。 进展：未开始。 下一步：校对配色。 验收条件：核实尺寸。");
  await button(page, "AI 提炼").click();
  await button(page, "确认提炼").waitFor();
  assert.doesNotMatch(await page.locator(".sk-inbox-summary").innerText(), /旧标题|校对配色|核实尺寸/);
  await button(page, "取消").click();
  await page.getByText("粘贴前文补全", { exact: true }).click();
  assert.match(await page.getByLabel("较早的回复").inputValue(), /旧标题/);
  await button(page, "补入以上内容").click();
  assert.equal(await page.getByLabel("目标", { exact: true }).inputValue(), "交付海报。");
  assert.equal(await page.getByLabel("验收条件", { exact: true }).inputValue(), "核实尺寸。");
  assert.equal(await progress.inputValue(), "完成尺寸复核");
  assert.equal(await page.getByLabel("标题", { exact: true }).inputValue(), "In progress");
  assert.deepEqual(await calls(page), beforeContext);
  await capture(page, "session-context");
  await page.keyboard.press("Escape");
  await button(page, "放弃编辑").click();
  await button(page, "清空并停止").click();
  await button(page, "关闭").click();
  assert.deepEqual((await state(page)).tasks, after.tasks);
}

// The real storage and review dialog must agree, even if a newer turn
// arrives first or the host continues returning an old delivery.
async function checkRetiredProposal(page) {
  const panel = page.locator(".sk-session-inbox");
  const open = async () => {
    await page.reload();
    await nav(page, "today");
    await page.evaluate(() => {
      const get = window.miniapp.session.get;
      window.miniapp.session.get = async () => ({ ...await get("synthetic-selected-session"),
        updatedAtMs: Date.now(), lastAssistantText: "已交付海报。交付物：output/poster.png" });
    });
    await button(page, "会话收件箱").click();
    await button(page, "提取当前会话").click();
  };
  for (const sent of [false, true]) {
    await open();
    await button(panel, "跟踪此会话").click();
    await button(panel, "AI 提炼").click();
    await button(panel, "确认提炼").waitFor();
    if (sent) {
      await page.evaluate(() => {
        window.miniapp.agent.run = options => new Promise(resolve => { window.delayed = { resolve, id: options.requestId }; });
      });
      await button(panel, "确认提炼").click();
      await page.waitForFunction(() => !!window.delayed);
    }
    await page.evaluate(() => window.nextTurn());
    await button(panel, "查看新进展").waitFor();
    if (sent) await page.evaluate(() => {
      if (!window.calls.cancellations.includes(window.delayed.id)) throw new Error("uncancelled");
      window.delayed.resolve({ status: "finished", text: '{"summary":"late response"}' });
    });
    assert.equal(await panel.locator(".sk-inbox-ai").count(), 0);
    assert.equal(await button(panel, "确认提炼").count(), 0);
    assert.equal(await button(panel, "撤回提炼").count(), 0);
    assert.deepEqual((await calls(page)).runs, []);
  }
  for (const archived of [false, true]) {
    const task = (await state(page)).tasks.find(item => item.title === "恢复前保留的修改");
    const op = archived ? "task.archive" : "task.update";
    const payload = { id: task.id, expectedUpdatedAt: task.updatedAt, ...(archived ? { archived } : { patch: { status: "done" } }) };
    const response = await page.evaluate(async data => (await fetch("/super-kanban/api/command", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
    })).status, { op, payload });
    assert.equal(response, 200);
    const before = await state(page);
    await open();
    await panel.getByText(archived ? "任务已归档" : "任务已完成", { exact: true }).waitFor();
    assert.doesNotMatch(await panel.innerText(), /等待验收|AI 提炼|更新任务|创建任务|请返回列表核对/);
    assert.equal(await panel.locator("input,textarea,select").count(), 0);
    await panel.getByText("查看提取依据", { exact: true }).click();
    assert.match(await panel.locator("pre").innerText(), /交付海报/);
    await capture(page, archived ? "session-archived" : "session-completed");
    await button(panel, "打开任务").click();
    await page.locator(".sk-drawer-title-v3").filter({ hasText: task.title }).waitFor();
    assert.deepEqual((await state(page)).tasks, before.tasks);
    assert.deepEqual((await calls(page)).runs, []);
  }
}

// Uses the packaged Mini App and its synthetic bridge above. No real agents.
async function checkPortfolioBridge(page) {
  await page.evaluate(async () => {
    const cmd = async (op, payload) => {
      const response = await fetch("/super-kanban/api/command", { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op, payload }) });
      if (!response.ok) throw new Error("portfolio-test-setup");
      return (await response.json()).data;
    };
    const p = await cmd("project.create", { name: "独立校样项目" });
    await cmd("task.create", { title: "检查合成校样", projectId: p.id, status: "blocked", notes: "private-only" });
  });
  await page.setViewportSize({ width: 390, height: 810 });
  await page.reload();
  await page.locator(".sk-today-view").waitFor();
  const scope = page.getByLabel("按项目筛选", { exact: true });
  if (await scope.isVisible()) await scope.selectOption("");
  const brief = page.locator(".sk-brief");
  if (!await brief.evaluate(el => el.open)) await brief.locator(":scope > summary").click();
  await brief.locator(".sk-portfolio-open").click();
  const dialog = page.getByRole("dialog", { name: "跨项目复盘" });
  const first = await dialog.locator(".sk-portfolio-action strong").first().innerText();
  const before = await state(page);
  await button(dialog, "预览 AI 复盘").click();
  const input = await dialog.locator(".sk-retro-prompt").innerText();
  assert.match(input, /P2 · /);
  assert.match(input, /T1 · /);
  assert.doesNotMatch(input, /private-only|独立校样|检查合成校样|工作台体验|synthetic|审批|报告路径/);
  assert.deepEqual((await calls(page)).runs, []);
  await button(dialog, "确认发送并复盘").click();
  await dialog.locator(".sk-retro-answer").waitFor();
  const sent = await calls(page);
  assert.deepEqual(sent.runs, [input]);
  assert.deepEqual(sent.reads, []);
  assert.equal(await dialog.locator(".sk-retro-answer a").count(), 0);
  const linked = dialog.locator(".sk-portfolio-action:visible");
  assert.equal(await linked.count(), 1);
  if (process.env.KANBAN_SCREENSHOTS) await dialog.screenshot({ path: join(process.env.KANBAN_SCREENSHOTS, "portfolio-synthetic.png") });
  const title = "AI 合成复盘行动";
  const source = await verifyReviewAction(page, dialog, "zh", "ai", title);
  await linked.click();
  assert.equal(await page.locator(".sk-drawer-title-v3").innerText(), first);
  const after = await state(page);
  const child = after.tasks.find(row => row.title === title);
  assert.deepEqual(child.relations, [{ type: "parent", taskId: source }]);
  assert.deepEqual(child.tags, ["review:ai"]);
  assert.deepEqual(after.tasks.filter(row => row.id !== child.id), before.tasks);
  await page.keyboard.press("Escape");
  await verifyDailyFollowUp(page, title);
  await brief.locator(".sk-portfolio-open").click();
  await dialog.locator(".sk-review-linked").first().waitFor();
  const local = "本机合成复盘行动";
  await verifyReviewAction(page, dialog, "zh", "local", local);
  await button(dialog, "关闭").click();
  await verifyDailyFollowUp(page, local);
  assert.deepEqual((await calls(page)).runs, [input]);
}

async function checkMemoryUpdateBridge(page) {
  const original = "只需核对两种尺寸。";
  const evidence = "核对三种尺寸，包含横版。";
  const projectId = await page.evaluate(async ({ original, evidence }) => {
    const cmd = async (op, payload) => {
      const response = await fetch("/super-kanban/api/command", { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op, payload }) });
      if (!response.ok) throw new Error("memory-update-setup");
      return (await response.json()).data;
    };
    const project = await cmd("project.create", { name: "记忆更新样本" });
    const task = await cmd("task.create", { title: "核对校样", projectId: project.id });
    await cmd("project.update", { id: project.id, expectedUpdatedAt: project.updatedAt, patch: {
      memory: { action: "add", kind: "decision", text: original, source: {
        taskId: task.id, createdAt: task.createdAt, updatedAt: task.updatedAt,
      } },
    } });
    await cmd("task.update", { id: task.id, expectedUpdatedAt: task.updatedAt,
      patch: { notes: "决定：" + evidence + "\n经验：private-local-only" } });
    return project.id;
  }, { original, evidence });
  await page.reload();
  await page.locator(".sk-today-view").waitFor();
  await nav(page, "projects");
  await button(page, "查看项目看板 记忆更新样本").click();
  await page.locator(".sk-project-memory").click();
  const memory = page.locator(".sk-memory");
  const saved = async () => (await state(page)).projects.find(p => p.id === projectId).memories[0];
  await button(memory, "核对更新").click();
  await button(memory, "预览 AI 更新").click();
  const input = await memory.locator("pre.sk-memory-preview").innerText();
  assert.deepEqual(JSON.parse(input.split("\n").at(-1)), { original, evidence });
  assert.doesNotMatch(input, /记忆更新样本|核对校样|private-local-only|taskId/);
  assert.deepEqual((await calls(page)).runs, []);
  await button(memory, "确认生成建议").click();
  await button(memory, "采用文字").waitFor();
  if (process.env.KANBAN_SCREENSHOTS) await memory.screenshot({ path: join(process.env.KANBAN_SCREENSHOTS, "memory-update.png") });
  await button(memory, "采用文字").click();
  assert.equal((await saved()).text, original);
  await button(memory, "确认有效并保存").click();
  await memory.locator('.sk-memory-item[data-state="active"]').waitFor();
  assert.equal((await saved()).text, "校对三种尺寸，包含横版。");
  const log = await calls(page);
  assert.deepEqual(log.runs, [input]);
  assert.deepEqual(log.reads, []);
  await button(memory, "关闭").click();
}
