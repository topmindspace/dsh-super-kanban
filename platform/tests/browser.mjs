import { verifyBriefDisable, verifyBriefClear } from "../../tests/browser/brief-controls.mjs";
import { verifyTodayAdvisor } from "./today-advisor.mjs";
import { selectView } from "./navigation.mjs";
// Exercise the packaged page and its real server. Only the desktop bridge is simulated.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEmptyState } from "../../server/store.mjs";
import { verifyRecoveryIsolation } from "../../tests/browser/recovery-isolation.mjs";
import { packagedHost } from "./packaged-host.mjs";
import { inboxAndBackup } from "./inbox-and-backup.mjs";
import { verifyAutomaticChecks } from "./session-follow.mjs";
import { verifyChatIdentity } from "./session-identity.mjs";
import { verifyExternalSessions } from "./external-sessions.mjs";
import { verifyProjectFocusUI } from "../../tests/browser/project-focus.mjs";
import { verifyProjectIntake } from "../../tests/browser/project-intake.mjs";
import { verifyProjectNext } from "../../tests/browser/project-next.mjs";
import { verifyProjectCheck } from "../../tests/browser/project-review.mjs";
import { verifyCardReply } from "../../tests/browser/progress-update.mjs";
import { handoffWait } from "../../tests/browser/handoff-wait.mjs";
import { handoffMemory } from "../../tests/browser/handoff-memory.mjs";
import { replyEvidence } from "../../tests/browser/reply-evidence.mjs";
import { replyPlacement } from "../../tests/browser/reply-placement.mjs";
import { projectAction } from "../../tests/browser/project-action.mjs";
import { projectRisk } from "../../tests/browser/project-risk.mjs";
import { progressReconcile } from "../../tests/browser/progress-reconcile.mjs";
import { lessonSuggestion } from "../../tests/browser/lesson-suggestion.mjs";
import { phaseResults } from "../../tests/browser/phase-results.mjs";
import { commitments } from "../../tests/browser/commitments.mjs";
import { acceptanceProof } from "../../tests/browser/acceptance-proof.mjs";
import { waitReconcile } from "../../tests/browser/wait-reconcile.mjs";
import { projectDigest } from "../../tests/browser/project-digest.mjs";
import { proofFollowup } from "../../tests/browser/proof-followup.mjs";
import { acceptanceLesson } from "../../tests/browser/acceptance-lesson.mjs";
import { caseDependencyImpact } from "../../tests/browser/dependency-impact.mjs";

const { chromium } = createRequire(new URL("../../tests/browser/package.json", import.meta.url))("playwright");

// The earlier history deletion deliberately prevents regeneration on the
// same day. Use a separate data grant so both rehearsals start independently.
async function verifyScheduledBriefs(browser, home) {
  const host = await packagedHost(await mkdtemp(join(home, "brief-")));
  try {
    for (const verify of [verifyBriefDisable, verifyBriefClear]) {
      const page = await browser.newPage({ locale: "en-US", colorScheme: "dark", extraHTTPHeaders: host.headers });
      page.setDefaultTimeout(8000);
      try {
        if (verify === verifyBriefDisable) {
          const created = await page.request.post(host.url + "/super-kanban/api/command", {
            headers: { Origin: host.url }, data: { op: "task.create", payload: { title: "Weekly check-in" } },
          });
          assert.equal(created.status(), 200);
        }
        await verify(page, host.url, "en");
      } finally { await page.close(); }
    }
  } finally { await host.dispose(); }
}

// Load a damaged board before the first permitted request to the lazy host.
async function verifyRecoveredBoard(browser, home) {
  const root = await mkdtemp(join(home, "recovery-"));
  const host = await packagedHost(root);
  try {
    const directory = join(root, "local", "super-kanban");
    await mkdir(directory, { recursive: true });
    const state = createEmptyState();
    const stamp = new Date().toISOString();
    state.tasks = [{ id: "t_0000000000000001", createdAt: stamp, updatedAt: stamp,
      origin: "manual", title: "Print", status: "backlog", subtasks: {} }];
    await writeFile(join(directory, "state.json"), JSON.stringify(state));
    const page = await browser.newPage({ locale: "zh-CN", colorScheme: "dark", extraHTTPHeaders: host.headers });
    page.setDefaultTimeout(8000);
    try { await verifyRecoveryIsolation(page, host.url, { archiveDir: directory }); }
    finally { await page.close(); }
  } finally { await host.dispose(); }
}

async function verifyProjectWork(browser, home) {
  const host = await packagedHost(await mkdtemp(join(home, "projects-")));
  try {
    const page = await browser.newPage({ locale: "zh-CN", extraHTTPHeaders: host.headers });
    page.setDefaultTimeout(8000);
    try {
      await verifyProjectIntake(page, host.url);
      const cmd = async (op, payload) => {
        const res = await page.request.post(host.url + "/super-kanban/api/command", {
          headers: { Origin: host.url }, data: { op, payload },
        });
        assert.ok(res.ok(), await res.text());
        return (await res.json()).data;
      };
      await page.unroute("**/super-kanban/api/state*");
      await page.setViewportSize({ width: 1280, height: 850 });
      await verifyProjectFocusUI(page, cmd, "zh", true);
    } finally { await page.close(); }
  } finally { await host.dispose(); }
  for (const verify of [verifyProjectNext, verifyProjectCheck, verifyCardReply, handoffWait, handoffMemory,
    caseDependencyImpact, replyEvidence, replyPlacement, projectAction, acceptanceLesson, progressReconcile, projectRisk, lessonSuggestion,
    phaseResults, commitments, acceptanceProof, waitReconcile, projectDigest, proofFollowup]) {
    const board = await host.newBoard(await mkdtemp(join(home, "project-case-")));
    try {
      const page = await browser.newPage({ locale: "zh-CN", colorScheme: "dark", extraHTTPHeaders: board.headers });
      page.setDefaultTimeout(8000);
      try { await verify(page, board.url, "zh", true); }
      finally { await page.close(); }
    } finally { await board.dispose(); }
  }
}

// Check focus inside the Mini App document, independently of the host window's toolbar.
async function verifyInboxFocus(page) {
  const inbox = page.getByRole("dialog", { name: "会话收件箱", exact: true });
  const picker = page.getByRole("dialog", { name: "从其他工具建卡", exact: true });
  const commands = [], misplaced = [];
  const observe = req => {
    if (req.url().endsWith("/api/command")) commands.push(req.postDataJSON().op);
  };
  page.on("request", observe);
  try {
    for (const keyboard of [false, true]) {
      const open = async (name, panel, parent = page) => {
        const trigger = parent.getByRole("button", { name, exact: true });
        if (keyboard) await trigger.press("Enter");
        else await trigger.click();
        await panel.waitFor();
        assert.ok(await panel.evaluate(el => el.contains(document.activeElement)), name);
        return async () => {
          if (keyboard) await page.keyboard.press("Escape");
          else await panel.getByRole("button", { name: "关闭", exact: true }).click();
          await panel.waitFor({ state: "hidden" });
          const result = await trigger.evaluate(el => {
            const active = document.activeElement;
            return active === el ? null : active?.getAttribute("aria-label") || active?.innerText?.slice(0, 60) || active?.tagName;
          });
          if (result !== null) misplaced.push({ via: keyboard ? "Escape" : "Click", expected: name, actual: result });
        };
      };
      const closeToday = await open("会话收件箱", inbox);
      const closePicker = await open("从其他工具建卡", picker, inbox);
      await closePicker();
      await closeToday();
      await selectView(page, "board");
      const closeBoard = await open("从会话挑选", inbox);
      await closeBoard();
      await selectView(page, "projects");
      const closeProjects = await open("从其他工具建卡", picker, page.locator(".sk-projects-head"));
      await closeProjects();
      await selectView(page, "today");
      await page.locator(".sk-today-view").waitFor();
      assert.deepEqual(await page.evaluate(() => window.calls), { read: 0, drafts: [] });
      assert.deepEqual(commands, []);
    }
    assert.deepEqual(misplaced, [], "Closing each dialog must restore its own trigger");
  } finally { page.off("request", observe); }
}

const home = await mkdtemp(join(tmpdir(), "sk-board-"));
const captures = process.env.KANBAN_SCREENSHOTS;
let app, chromiumHost, page;
try {
  app = await packagedHost(home);
  const { url } = app;
  chromiumHost = await chromium.launch({ channel: process.env.KANBAN_CHROMIUM_CHANNEL || undefined });
  const browser = { newPage: options => chromiumHost.newPage({ ...options, extraHTTPHeaders: app.headers }) };
  page = await browser.newPage({ viewport: { width: 1180, height: 800 }, locale: "zh-CN" });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("response", res => { if (res.status() >= 400) errors.push(res.url() + " " + res.status()); });
  await page.addInitScript(() => {
    window.calls = { read: 0, drafts: [] };
    window.miniapp = {
      session: { async get(...args) {
        window.calls.read++;
        if (args.length) throw Error("unexpected lookup");
        if (window.denied) throw { code: "PERMISSION_DENIED" };
        if (window.unbound) return undefined;
        return { title: "核对移动端交互", sessionId: "private-id", lastAssistantText: "private-answer" };
      } },
      host: {
        ui: { subscribe(fn) { window.displayState = fn; fn({ language: "zh-Hans", theme: "light" }); return { dispose() {} }; } },
        composer: { async append(text) {
          window.calls.drafts.push(text);
          if (window.failure) throw { code: window.failure };
        } },
      },
    };
  });
  const date = offset => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, "0")).join("-");
  };
  const button = (name, parent = page) => parent.getByRole("button", { name, exact: true });
  const click = (name, parent) => button(name, parent).click();
  const nav = (name) => selectView(page, name);
  const dialog = page.getByRole("dialog").last();
  const row = page.locator(".sk-today-row").filter({ hasText: "核对移动端交互" });
  await page.goto(url);
  await page.locator(".sk-today-view").waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(), /DSH|扫描|研判|快聊|本地工具/);
  await verifyInboxFocus(page);
  await click("更多看板操作");
  await page.getByRole("menuitem", { name: "维护与备份" }).click();
  const recoveryHeading = page.getByRole("heading", { name: "回收站与合并记录", exact: true });
  await recoveryHeading.first().waitFor();
  assert.equal(await recoveryHeading.count(), 1);
  await nav("today");
  await click("管理项目");
  await button("新建项目").waitFor();
  await click("用示例项目体验复盘");
  await page.locator(".sk-retro-key").waitFor();
  assert.equal(await page.locator(".sk-retro-key li").count(), 3);
  assert.equal(await button("预览 AI 复盘").count(), 0);
  await page.keyboard.press("Escape");
  await nav("today");
  await click("新建任务");
  assert.deepEqual(await page.evaluate(() => window.calls), { read: 0, drafts: [] });
  await page.evaluate(() => { window.denied = true; });
  await click("填入当前对话标题");
  await page.getByText(/无法读取当前对话.*下次询问/).waitFor();
  await page.evaluate(() => { window.denied = false; window.unbound = true; });
  await click("填入当前对话标题");
  await dialog.getByText(/未绑定对话.*手动填写.*添加标签页/).waitFor();
  await page.evaluate(() => { window.unbound = false; });
  await click("填入当前对话标题");
  const title = dialog.getByLabel("标题", { exact: true });
  assert.equal(await title.inputValue(), "核对移动端交互");
  assert.ok(await button("填入当前对话标题").isDisabled());
  await dialog.getByText("备注、目标与验收条件", { exact: true }).click();
  await dialog.getByLabel("验收条件（可选）").fill("窄屏表单不溢出");
  const due = dialog.locator('[data-planning-field="dueDate"]');
  await click("明天", dialog);
  assert.equal(await due.inputValue(), date(1));
  await click("今天", dialog);
  assert.equal(await due.inputValue(), date(0));
  await click("清除日期", dialog);
  assert.equal(await due.inputValue(), "");
  await click("创建任务", dialog);
  await row.waitFor();
  const snapshot = () => page.evaluate(async () => (await fetch("/super-kanban/api/state")).json());
  const state = await snapshot();
  assert.equal(state.tasks.length, 1);
  assert.doesNotMatch(JSON.stringify(state), /private-id|private-answer/);
  assert.equal(await page.evaluate(() => window.calls.read), 3);
  await click("起草今日计划");
  const draft = dialog.getByLabel("今日计划草稿");
  assert.match(await draft.inputValue(), /核对移动端交互/);
  assert.deepEqual(await page.evaluate(() => window.calls.drafts), []);
  await draft.fill("检查移动端，再安排今天的工作");
  await page.evaluate(() => { window.failure = "TARGET_UNAVAILABLE"; });
  await click("追加到对话", dialog);
  await dialog.getByText(/未绑定对话.*复制草稿.*添加标签页/).waitFor();
  assert.equal(await dialog.locator(".sk-modal-foot .primary").innerText(), "复制草稿");
  assert.ok(await button("追加到对话", dialog).isEnabled());
  assert.equal(await draft.inputValue(), "检查移动端，再安排今天的工作");
  await page.evaluate(() => { window.failure = "RESULT_UNKNOWN"; });
  await click("追加到对话", dialog);
  await dialog.getByText(/追加结果未知/).waitFor();
  assert.ok(await button("追加到对话", dialog).isDisabled());
  await click("关闭", dialog);
  await click("继续编辑", dialog);
  assert.equal(await draft.inputValue(), "检查移动端，再安排今天的工作");
  assert.ok(await button("追加到对话", dialog).isDisabled());
  await page.keyboard.press("Escape");
  await click("确认放弃草稿", dialog);
  await row.click();
  await dialog.getByText("窄屏表单不溢出", { exact: true }).waitFor();
  assert.doesNotMatch(await dialog.innerText(), /DSH|工作区|快聊|研判/);
  await click("继续此任务", dialog);
  const prompt = dialog.getByLabel("继续任务的提示词");
  await page.waitForFunction(() => document.querySelector(".sk-continue-draft-field textarea")?.value);
  assert.match(await prompt.inputValue(), /核对移动端交互/);
  assert.doesNotMatch(await prompt.inputValue(), /DSH|private-/);
  await prompt.fill("请先复核移动端的验收条件。");
  await page.evaluate(() => { window.failure = "USER_CANCELLED"; });
  await click("追加到对话", dialog);
  await dialog.getByText(/已取消追加/).waitFor();
  await page.evaluate(() => { window.failure = null; });
  await click("追加到对话", dialog);
  await page.getByRole("dialog").last().waitFor({ state: "hidden" });
  assert.deepEqual(await page.evaluate(() => window.calls.drafts), [
    "检查移动端，再安排今天的工作", "检查移动端，再安排今天的工作", "请先复核移动端的验收条件。", "请先复核移动端的验收条件。",
  ]);
  assert.equal((await snapshot()).tasks[0].status, "backlog");
  // Manual progress uses the stored field flags. The standalone UI has
  // no automatic status changes or lock-management interface.
  const own = (await snapshot()).tasks[0];
  const updated = await page.request.post(url + "/super-kanban/api/command", {
    headers: { Origin: url }, data: { op: "task.update", payload: {
      id: own.id, expectedUpdatedAt: own.updatedAt, patch: { status: "in_progress" },
    } },
  });
  assert.equal(updated.status(), 200, await updated.text());
  assert.ok((await snapshot()).tasks[0].lockedFields.includes("status"));
  await page.reload();
  await row.waitFor();
  assert.doesNotMatch(await row.innerText(), /状态已固定/);
  await row.click();
  await dialog.getByText("窄屏表单不溢出", { exact: true }).waitFor();
  assert.equal(await dialog.locator(".sk-lock-badge,.sk-status-protection").count(), 0);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await nav("projects");
  await click("新建项目");
  await dialog.getByLabel("项目名称").fill("工作台体验升级");
  await click("保存项目");
  await page.getByText("工作台体验升级", { exact: true }).first().waitFor();
  const projectId = (await snapshot()).projects[0].id;
  await nav("today");
  for (const payload of [
    { title: "补齐版本回归记录", notes: "决定：交付前需要核对两种海报尺寸", priority: "P1", dueDate: date(-1) },
    { title: "确认本周交付范围", priority: "P0", dueDate: date(0) },
    { title: "复核新用户的第一次建卡流程", status: "in_progress", dueDate: date(0) },
    { title: "等设计评审确认图标", status: "blocked" },
    { title: "整理新版本使用说明", status: "in_progress", priority: "P1" },
    { title: "列出下一次访谈的问题" },
  ]) {
    const res = await page.request.post(url + "/super-kanban/api/command", {
      headers: { Origin: url }, data: { op: "task.create", payload: { projectId, ...payload } },
    });
    assert.equal(res.status(), 200, await res.text());
  }
  await page.reload();
  await page.locator(".sk-today-group[data-group=overdue]").waitFor();
  assert.equal(await page.locator(".sk-today-row").count(), 7);
  assert.equal(await page.locator(".sk-activity-picker").count(), 0);
  await nav("projects");
  await click("查看项目看板 工作台体验升级");
  await click("展开项目概览");
  await page.locator(".sk-overview-next").waitFor();
  await click("项目今日任务");
  await page.locator(".sk-today-view").waitFor();
  assert.equal(await page.locator(".sk-today-row").count(), 6);
  await page.locator(".sk-suggest-review").click();
  const projectReview = page.getByRole("dialog", { name: "项目复盘", exact: true });
  await projectReview.waitFor();
  assert.equal(await projectReview.locator(".sk-retro-key li").count(), 6);
  if (captures) await page.screenshot({ animations: "disabled", path: join(captures, "today-review.png") });
  await projectReview.locator(".sk-retro-open").filter({ hasText: "补齐版本回归记录" }).click();
  assert.equal(await page.locator(".sk-drawer-title-v3").innerText(), "补齐版本回归记录");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await click("起草今日计划");
  assert.doesNotMatch(await draft.inputValue(), /核对移动端交互/);
  await click("关闭", dialog);
  await page.getByLabel("按项目筛选", { exact: true }).selectOption("");
  await row.waitFor();
  if (captures) await mkdir(captures, { recursive: true });
  for (const [width, theme, language] of [[1180, "light", "zh-Hans"], [360, "dark", "zh-Hans"], [390, "light", "en"]]) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate(state => window.displayState(state), { theme, language });
    await page.locator('[data-root-width="' + width + '"]').waitFor();
    await page.getByText(language === "en" ? "Draft a plan" : "起草今日计划", { exact: true }).waitFor();
    const overflow = await page.locator(".sk-header-v3,.sk-slimbar,.sk-today-view,.sk-today-header,.sk-today-group,.sk-today-row")
      .evaluateAll(elements => elements.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(overflow, [], "layout overflow at " + width);
    if (captures) await page.screenshot({ path: join(captures, "today-" + width + ".png") });
    const suggestions = page.locator(".sk-today-suggestions");
    await suggestions.locator("summary").click();
    assert.equal(await suggestions.locator("li").count(), 3);
    assert.ok((await suggestions.locator("li").first().innerText()).includes("补齐版本回归记录"));
    assert.ok(await suggestions.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    if (captures) await page.screenshot({ path: join(captures, "suggestions-" + width + ".png") });
    await suggestions.locator(".sk-suggest-use").click();
    assert.equal(await page.locator(".sk-today-chip").count(), 3);
    assert.ok(await page.locator(".sk-today-plan").evaluate(el => el === document.activeElement));
    await page.locator(".sk-today-plan").click();
    const shortlist = await dialog.getByRole("textbox").inputValue();
    assert.match(shortlist, /补齐版本回归记录/);
    assert.doesNotMatch(shortlist, /等设计评审确认图标|列出下一次访谈的问题/);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.locator(".sk-today-focus .sk-text").click();
    const pick = title => page.locator(".sk-today-focus-row").filter({ hasText: title }).locator(".sk-today-pick");
    await pick("确认本周交付范围").click();
    await pick("补齐版本回归记录").click();
    assert.equal(await page.locator(".sk-today-chip").count(), 2);
    if (captures) await page.screenshot({ path: join(captures, "focus-" + width + ".png") });
    await page.locator(".sk-today-plan").click();
    const focusedDraft = await dialog.getByRole('textbox').inputValue();
    assert.ok(focusedDraft.includes("确认本周交付范围"));
    assert.ok(focusedDraft.indexOf("补齐版本回归记录") > focusedDraft.indexOf("确认本周交付范围"));
    assert.doesNotMatch(focusedDraft, /核对移动端交互/);
    await page.keyboard.press("Escape");
    await page.locator(".sk-today-focus .sk-text").click();
  }
  assert.equal(await page.evaluate(() => window.calls.read), 0);
  await page.setViewportSize({ width: 1080, height: 760 });
  for (const key of ["board", "attention", "list", "timeline", "projects", "today"]) {
    await nav(key);
    if (["list", "timeline"].includes(key)) assert.equal(await page.locator("[data-sk-board-views] select").inputValue(), key);
    else await page.locator('[data-sk-view="' + key + '"][aria-pressed=true]').waitFor();
    assert.doesNotMatch(await page.locator("body").innerText(), /DSH|Scan sessions|Local tools/);
  }
  assert.equal(await page.locator(".sk-suggest-rank").count(), 0, "host with no agent keeps local suggestions");
  await verifyTodayAdvisor(browser, url, captures);
  const fallback = await browser.newPage({ locale: "en-US" });
  await fallback.goto(url);
  await fallback.locator(".sk-today-view").waitFor({ timeout: 5000 });
  await click("Draft a plan", fallback);
  assert.equal(await fallback.getByRole("dialog").getByRole("button").count(), 2);
  await fallback.route("**/super-kanban/api/state*", route => route.fulfill({ status: 401 }));
  await fallback.reload();
  await fallback.getByRole("alert").filter({ hasText: /Workspace connection expired/ }).waitFor({ timeout: 5000 });
  assert.doesNotMatch(await fallback.locator("body").innerText(), /retry/i);
  await fallback.close();

  // Compatibility stubs can exist on a host that explicitly reports the
  // capability unavailable. Manual entry and copying must still work.
  const limited = await browser.newPage({ locale: "en-US" });
  limited.setDefaultTimeout(5000);
  await limited.addInitScript(() => {
    window.unexpectedBridgeCalls = 0;
    const unsupported = () => { window.unexpectedBridgeCalls++; };
    window.miniapp = { capabilities: { has: () => false }, session: { get: unsupported, list: unsupported },
      host: { composer: { append: unsupported }, ui: { subscribe: unsupported } } };
  });
  await limited.goto(url);
  await limited.locator(".sk-today-view").waitFor();
  assert.equal(await button("Session inbox", limited).count(), 0);
  await click("New task", limited);
  await limited.getByRole("dialog").waitFor();
  assert.equal(await button("Use current chat title", limited).count(), 0);
  await limited.keyboard.press("Escape");
  await click("Draft a plan", limited);
  await limited.getByLabel("Daily plan draft", { exact: true }).waitFor();
  assert.equal(await button("Add to chat", limited).count(), 0);
  assert.equal(await limited.evaluate(() => window.unexpectedBridgeCalls), 0);
  await limited.close();

  const stale = await browser.newPage({ locale: "zh-CN" });
  stale.setDefaultTimeout(5000);
  await stale.goto(url);
  await click("新建任务", stale);
  const localTitle = stale.getByRole("dialog").getByLabel("标题", { exact: true });
  await localTitle.fill("失联时保留当前输入");
  let attempts = 0;
  await stale.route("**/super-kanban/api/command", route => { attempts++; return route.fulfill({ status: 401 }); });
  await click("创建任务", stale);
  await stale.locator(".sk-banner").filter({ hasText: "工作台连接已失效" }).waitFor();
  assert.equal(await localTitle.inputValue(), "失联时保留当前输入");
  assert.ok(await button("创建任务", stale).isDisabled());
  await button("复制完整草稿", stale).waitFor();
  await localTitle.press("Control+Enter");
  assert.doesNotMatch(await stale.locator("body").innerText(), /重试|未收到创建确认/);
  assert.equal(attempts, 1);
  await stale.close();
  assert.deepEqual(errors, []);
  await inboxAndBackup(browser, url);
  await verifyChatIdentity(browser, url);
  await verifyAutomaticChecks(chromiumHost, home);
  await verifyRecoveredBoard(chromiumHost, home);
  await verifyProjectWork(chromiumHost, home);
  await verifyScheduledBriefs(chromiumHost, home);
  await verifyExternalSessions(chromiumHost);
  console.log("Mini App browser workflows, draft safeguards, session inbox and backup recovery passed.");
} catch (error) {
  if (page) console.error((await page.locator("body").innerText().catch(() => "")).slice(0, 900));
  throw error;
} finally {
  await chromiumHost?.close();
  await app?.dispose();
  await rm(home, { recursive: true, force: true });
}
