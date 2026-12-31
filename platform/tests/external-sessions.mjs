// Run the packaged server in an isolated child. Local index workers inherit
// that child's disposable home, never the browser runner's real environment.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { zstdCompressSync } from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { packagedHost } from "./packaged-host.mjs";
import { toolFixture, resumeTool, request, secret } from "../../tests/helpers/tool-transcripts.mjs";
import { selectView } from "./navigation.mjs";

const file = fileURLToPath(import.meta.url);
if (process.argv[1] === file && process.argv[2] === "serve" && process.send) {
  const root = process.argv[3];
  assert.equal(homedir(), root);
  assert.equal(process.env.CODEX_HOME, join(root, ".codex"));
  const model = { providerId: "fixture", modelId: "offline" };
  const app = await packagedHost(root, { agent: {
    models: () => ({ default: model, models: [model] }),
    run({ text, sessionId }) {
      const data = JSON.parse(text.split("\n").at(-1));
      assert.equal(sessionId, undefined);
      assert.equal(data.turns.length, 8);
      assert.equal(data.turns[0][1], request);
      assert.equal(data.turns.at(-1)[2], "Verified disconnect recovery for scenario 7.");
      assert.ok(!text.includes(secret));
      assert.doesNotMatch(text, /private-workspace|fixture-body-private|\.claude/);
      return { status: "finished", model, text: '["action",0,"high"]' };
    },
  } });
  process.send({ url: app.url, headers: app.headers });
  await once(process, "disconnect");
  await app.dispose();
}

const dshExamples = {
  zh: { folder: "移动端验收", title: "核对首屏指引与字号", second: "复查离线恢复", cli: "检查命令行安装步骤",
    previous: "核对欢迎页标题", earlier: "记录设备版本",
    request: "请核实断网后能否找回待办。", summary: "已检查本机缓存。", next: "模拟恢复网络" },
  en: { folder: "Mobile review", title: "Check mobile onboarding", second: "Verify offline recovery", cli: "Check CLI setup",
    previous: "Review the welcome page title", earlier: "Record device version",
    request: "Check whether tasks survive a network outage.", summary: "Checked local cache.", next: "Simulate reconnect" },
};

function dshTurns(identity, at, language) {
  const { id, cwd, createdAt } = identity;
  const example = dshExamples[language];
  const goal = language === "zh" ? "目标：" : "Goal: ";
  const next = language === "zh" ? "下一步：" : "Next step: ";
  const reply = [language === "zh" ? "进度：60%" : "Progress: 60%", example.summary,
    "`reports/check.md`", "`reports/other.pdf`", next + example.next].join("\n");
  const user = (kind, text) => ["user/message", { role: "user", source: { kind }, content: [{ type: "text", text }] }, "append"];
  const turns = [
    [example.previous, [goal + example.previous, "Progress: 10%", "`reports/superseded.md`"].join("\n")],
    [example.request, [goal + example.request, "Progress: 25%", "earlier-draft-only",
      "`reports/earlier.md`", "API key: fixture-body-private", next + example.earlier].join("\n")],
    [example.request, reply],
  ];
  const events = turns.flatMap(([prompt, answer], index) => [
    ["turn/start", { turn: index + 1 }],
    user("user", prompt),
    user("runtime-context", "<system-reminder>fixture-body-private</system-reminder>"),
    ["assistant/message", { turn: index + 1, step: 1, message: { role: "assistant", source: { kind: "model" },
      content: [{ type: "reasoning", text: "fixture-body-private" }, { type: "text", text: answer }] } }, "append"],
    ["turn/end", { turn: index + 1, reason: { kind: "completed" } }],
  ]);
  return [{ type: "session", version: 4, id, cwd, createdAt, isSeeded: false, delegationDepth: 0 },
    ...events.map(([type, data, surfaceOp], seq) => ({ type, data, surfaceOp, seq, time: at }))];
}

async function seedDsh(root) {
  const home = join(root, ".dsh");
  const write = async (name, value) => {
    const target = join(home, name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, Buffer.isBuffer(value) ? value : JSON.stringify(value));
  };
  const global = { initialized: true, workspaceIds: [], archivedSessionIds: [] };
  const tables = { workspaces: {}, environments: {} };
  for (const [language, example] of Object.entries(dshExamples)) {
    const directory = join(root, "private-workspace", example.folder);
    const sessionIds = [];
    global.workspaceIds.push(language);
    tables.workspaces[language] = { defaultEnvironmentId: language, sessionIds };
    tables.environments[language] = { resources: [{ kind: "dir", path: directory }] };
    for (const title of [example.title, example.second, "private-archived", example.cli]) {
      const ungrouped = title === example.cli;
      const id = (ungrouped ? "session-" : "") + randomUUID(), at = Date.now() - 120000 * (1 + sessionIds.length);
      if (!ungrouped) sessionIds.push(id);
      if (title === "private-archived") global.archivedSessionIds.push(id);
      const identity = { id, formatVersion: 4, createdAt: at - 1000, cwd: directory, isSeeded: false, inheritedEventCount: 0 };
      const events = title === example.second ? dshTurns(identity, at, language)
        : [{ type: "session", seq: 1, time: at - 1000, data: identity },
          { type: "message", seq: 2, time: at, data: { role: "user", content: "fixture-body-private" } }];
      await write(join("sessions", language, id, "session.v4.jsonl.zstd"),
        zstdCompressSync(Buffer.from(events.map(event => JSON.stringify(event)).join("\n") + "\n")));
      await write(join("storages", "session_projcache", "sessions", id + ".json"), { version: 7, record: { identity,
        rows: { title: { ver: 1, seq: 2, val: title }, agentTeam: { val: { id } },
          sessionListMetadata: { val: { blank: false, lastPromptAt: at } }, timeContext: { val: { lastMessageTime: at } } },
      } });
    }
  }
  await write("storages/workspace.json", { unit: { name: "workspace", version: 3 }, global, tables });
}

async function seed(root) {
  await seedDsh(root);
  await mkdir(join(root, ".codex"));
  const db = new DatabaseSync(join(root, ".codex", "state_5.sqlite"));
  try {
    db.exec("CREATE TABLE threads(id,title,cwd,archived,agent_role,updated_at_ms INTEGER,body)");
    const insert = db.prepare("INSERT INTO threads VALUES (?,?,?,0,NULL,?,'fixture-body-private')");
    const now = Date.now() - 10000;
    const old = now - 15 * 86400000;
    for (const language of ["zh", "en"]) {
      const dir = join(root, "private-workspace", "Project-" + language);
      for (let i = 0; i < 52; i++) {
        insert.run("private-id-" + language + i, i < 2 ? "Twin session" : "Topic " + i, dir, now - Math.max(i, 1) * 1000);
      }
      insert.run("old-" + language, "Earlier topic", dir, old);
      insert.run("long-" + language, "a".repeat(79) + "🧭 archive", dir, old + 1000);
      insert.run("other-" + language, "Older folder", join(root, "Old-" + language), old);
    }
    for (let i = 0; i < 52; i++) {
      insert.run("folder-" + i, "Folder check", join(root, "private-workspace", "Archive-" + i), old - 1000 * (i + 1));
    }
  } finally { db.close(); }
}

async function check(browser, { url, headers }, language) {
  const zh = language === "zh";
  const text = (cn, en) => zh ? cn : en;
  const page = await browser.newPage({ locale: text("zh-CN", "en-US"), viewport: { width: 360, height: 620 }, extraHTTPHeaders: headers });
  page.setDefaultTimeout(5500);
  const errors = [], commands = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", req => {
    if (req.url().endsWith("/api/command")) commands.push(req.postDataJSON());
    if (/paste-private|earlier-draft-only|fixture-body-private/.test(req.url() + (req.postData() || ""))) {
      errors.push("Unapproved transcript content sent to the service");
    }
  });
  const picker = page.locator(".sk-external-picker");
  const ungrouped = picker.getByRole("checkbox", { name: text("也查找未分组会话", "Include ungrouped sessions"), exact: true });
  const btn = (cn, en, root = picker) => root.getByRole("button", { name: text(cn, en), exact: true });
  const entry = root => btn("从其他工具建卡", "Create from another tool", root).click();
  const row = name => picker.locator(".sk-inbox-item button").filter({ hasText: name });
  const find = () => btn("查找本机目录", "Find local folders").click();
  const earlier = () => picker.getByRole("checkbox").check();
  const project = "Project-" + language;
  const start = async () => {
    await selectView(page, "projects");
    await entry(page.locator(".sk-projects-head"));
    await picker.getByRole("combobox").selectOption("codex");
    await find();
    await row(project).click();
    await row("Twin session").first().waitFor();
  };
  const cmd = (op, payload) => page.evaluate(async ({ op, payload }) => {
    const result = await fetch("/super-kanban/api/command", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op, payload }) });
    if (!result.ok) throw Error("Fixture failed " + op);
    return (await result.json()).data;
  }, { op, payload });
  const fit = async stage => {
    assert.ok(await picker.evaluate(node => {
      const r = node.getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1 &&
        [...node.querySelectorAll(".sk-modal-body, .sk-modal-foot, .sk-inbox-item, button, strong")].every(
          element => element.scrollWidth <= element.clientWidth + 1);
    }), language + " narrow dialog: " + stage);
    if (process.env.KANBAN_SCREENSHOTS) await page.screenshot({ animations: "disabled",
      path: join(process.env.KANBAN_SCREENSHOTS, "external-" + language + "-" + stage + ".png") });
  };
  try {
    await page.addInitScript(zh => {
      window.nativeReads = 0;
      window.miniapp = { host: { ui: { subscribe(fn) { fn({ language: zh ? "zh-Hans" : "en", theme: "light" }); } } },
        ...(zh && { session: { async get() { window.nativeReads++; } } }) };
    }, zh);
    await page.goto(url);
    await page.locator(".sk-today-view").waitFor();
    const target = await cmd("project.create", { name: "Target-" + language });
    await page.reload();
    await page.locator(".sk-today-view").waitFor();
    if (zh) {
      await btn("会话收件箱", "Session inbox", page).click();
      await entry(page.locator(".sk-session-inbox"));
    } else {
      assert.equal(await btn("会话收件箱", "Session inbox", page).count(), 0);
      await selectView(page, "projects");
      await entry(page.locator(".sk-projects-head"));
    }
    assert.equal(await picker.getByRole("combobox").inputValue(), "all");
    assert.equal(await picker.locator("option").count(), 9);
    await fit("consent");
    assert.ok(!commands.some(c => c.op.startsWith("external.")));
    await btn("查找所选工具", "Find selected tools").click();
    await row(project).waitFor();
    assert.equal(commands.find(c => c.op === "external.folders").payload.tools.length, 6);
    await row(project).click();
    await row("Twin session").first().waitFor();
    assert.match(await row("Twin session").first().innerText(), /Codex/);
    assert.ok(!commands.some(c => c.op.startsWith("transcript.") || c.op === "external.create"));
    await fit("all-tools");
    const extract = btn("从正文提取", "Extract from conversation");
    const titleOnly = btn("只用标题", "Use title only");
    // The synthetic Codex index contains titles but no verified transcript.
    await extract.first().click();
    await picker.getByRole("alert").waitFor();
    await titleOnly.waitFor();
    await fit("title-fallback");
    await titleOnly.click();
    assert.equal(await picker.getByLabel(text("任务标题", "Task title"), { exact: true }).inputValue(), "Twin session");
    assert.ok(!commands.some(c => c.op === "external.create" || c.op === "transcript.apply"));
    await btn("返回", "Back").click();
    await btn("返回", "Back").click();
    await btn("返回", "Back").click();
    await picker.getByRole("combobox").selectOption("codex");
    await find();
    await row(project).waitFor();
    assert.equal(await ungrouped.count(), 0);
    assert.equal(await row("Old-" + language).count(), 0);
    await earlier();
    await row("Old-" + language).waitFor();
    // Match the label alone: an adjacent date can make Archive-5 and 12/09
    // look like Archive-51 when the entire button's text is concatenated.
    const lastFolder = picker.getByText("Archive-51", { exact: true });
    assert.equal(await lastFolder.count(), 0);
    await btn("下一页", "Next page").click();
    await lastFolder.waitFor();
    await btn("上一页", "Previous page").click();
    await row(project).waitFor();
    const folders = picker.getByRole("searchbox");
    await folders.fill("Archive-51");
    await folders.press("Enter");
    await lastFolder.waitFor();
    assert.equal(await picker.locator(".sk-inbox-item").count(), 1);
    await folders.fill("workspace");
    await folders.press("Enter");
    await picker.getByText(text("没有匹配的目录", "No matching folders")).waitFor();
    await folders.fill("");
    await picker.getByRole("checkbox").uncheck();
    await row("Old-" + language).waitFor({ state: "hidden" });
    await row(project).click();
    await row("Twin session").first().waitFor();
    assert.equal(await row("Twin session").count(), 2);
    assert.equal(await row(text("同名会话 2", "Same title · 2")).count(), 1);
    assert.equal(await picker.locator(".sk-inbox-item").count(), 50);
    await fit("recent");
    await btn("下一页", "Next page").click();
    await row("Topic 51").waitFor();
    await btn("上一页", "Previous page").click();
    await row("Twin session").first().waitFor();
    const search = picker.getByRole("searchbox");
    await search.fill("Earlier");
    await search.press("Enter");
    await picker.getByText(text("没有匹配的会话", "No matching sessions")).waitFor();
    await earlier();
    await row("Earlier topic").waitFor();
    await search.fill("archive");
    await btn("搜索", "Search").click();
    await row("archive").click();
    const title = picker.getByLabel(text("任务标题", "Task title"), { exact: true });
    assert.equal(await title.inputValue(), "a".repeat(79));
    await btn("返回", "Back").click();
    await search.fill("Twin");
    await search.press("Enter");
    await row("Twin session").last().click();
    await picker.locator(".sub").filter({ hasText: text("同名会话 2", "Same title · 2") }).waitFor();
    const savedTitle = text("从合成索引建卡", "Card from a synthetic index");
    await title.fill(savedTitle);
    await picker.getByRole("combobox").selectOption(target.id);
    await fit("draft");
    await extract.click();
    await titleOnly.click();
    assert.equal(await title.inputValue(), savedTitle);
    assert.equal(await picker.getByRole("combobox").inputValue(), target.id);
    await page.keyboard.press("Escape");
    await btn("继续编辑", "Keep editing").click();
    assert.equal(await title.inputValue(), savedTitle);
    await btn("创建任务", "Create task").click();
    const drawer = page.locator(".sk-drawer-title-v3");
    const closeDrawer = async () => {
      // The title renders before the drawer has installed its Escape handler.
      await page.locator(".sk-drawer-v3:focus-within").waitFor();
      await page.keyboard.press("Escape");
      await drawer.waitFor({ state: "hidden" });
    };
    assert.equal(await drawer.innerText(), savedTitle);
    await closeDrawer();
    const board = await page.evaluate(async () => (await fetch("/super-kanban/api/state")).json());
    const task = board.tasks.find(row => row.title === savedTitle);
    assert.equal(task.projectId, target.id);
    assert.deepEqual(task.tags, ["Codex"]);
    assert.ok(!task.captureKey && !task.sessions?.length && !task.externalRefs?.length);
    const confidential = /private-id-|private-workspace|fixture-body-private/;
    assert.doesNotMatch(JSON.stringify([commands, board]), confidential);
    await start();
    const existing = row(text("打开已有任务", "Open existing task"));
    assert.equal(await existing.count(), 1);
    await row("Twin session").first().click();
    await title.fill(savedTitle);
    await picker.getByRole("combobox").selectOption(target.id);
    await btn("仍要新建", "Create separately").waitFor();
    await btn("返回", "Back").click();
    await btn("放弃编辑", "Discard edits").click();
    await btn("提取进展", "Extract progress").click();
    await picker.getByRole("alert").waitFor();
    assert.equal(await titleOnly.count(), 0);
    await btn("返回", "Back").click();
    assert.doesNotMatch(await picker.innerText(), confidential);
    await existing.click();
    assert.equal(await drawer.innerText(), savedTitle);
    await closeDrawer();
    await start();
    await existing.waitFor();
    // A restore can reuse the ID for a different incarnation. The session
    // list still shows the older association and must not open the new card.
    const replacement = await page.evaluate(async id => {
      const api = "/super-kanban/api";
      const backup = await (await fetch(api + "/export")).json();
      const target = backup.state.tasks.find(item => item.id === id);
      target.createdAt = new Date(Date.parse(target.createdAt) - 60000).toISOString();
      const headers = { "Content-Type": "application/json" }, body = JSON.stringify(backup);
      const post = async stage => {
        const res = await fetch(api + "/backup/" + stage, { method: "POST", headers, body });
        if (!res.ok) throw Error("Fixture backup " + stage + " failed");
        return (await res.json()).data;
      };
      const ticket = await post("preview");
      headers["X-Super-Kanban-Expected-Saved-At"] = ticket.expectedSavedAt;
      headers["X-Super-Kanban-Backup-Hash"] = ticket.backupHash;
      await post("restore");
      return (await (await fetch(api + "/state")).json()).tasks.find(item => item.id === id);
    }, task.id);
    assert.notEqual(replacement.createdAt, task.createdAt);
    await existing.click();
    await picker.getByText(/未找到这张任务卡|Task not found/).waitFor();
    assert.equal(await drawer.count(), 0);
    await btn("关闭", "Close").click();
    await cmd("task.delete", { id: task.id, expectedUpdatedAt: replacement.updatedAt });
    await page.reload();
    await start();
    await row(text("已删除，前往回收站", "Deleted · Go to trash")).click();
    await page.locator(".sk-recovery-list").getByText(savedTitle, { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.nativeReads), 0);
    assert.equal(commands.filter(c => c.op === "external.create").length, 1);
    const beforeDsh = commands.length;
    assert.equal(commands.filter(c => c.op === "transcript.preview").length, 3);
    const dsh = dshExamples[language];
    await selectView(page, "projects");
    await entry(page.locator(".sk-projects-head"));
    assert.equal(await picker.getByRole("combobox").inputValue(), "all");
    await picker.getByRole("combobox").selectOption("dsh");
    await find();
    assert.ok(!await ungrouped.isChecked());
    await row(dsh.folder).click();
    await row(dsh.title).waitFor();
    assert.equal(await picker.locator(".sk-inbox-item").count(), 2);
    assert.equal(await row(dsh.cli).count(), 0);
    assert.equal(await ungrouped.count(), 0);
    assert.doesNotMatch(await picker.innerText(), /private-archived|private-workspace|fixture-body-private/);
    await fit("dsh-sessions");
    await btn("返回", "Back").click();
    await ungrouped.check();
    await row(dsh.folder).waitFor();
    await folders.fill(dsh.folder);
    await folders.press("Enter");
    await row(dsh.folder).waitFor();
    assert.ok(await ungrouped.isChecked());
    assert.equal(await picker.locator(".sk-inbox-item").count(), 1);
    await fit("dsh-ungrouped-option");
    await row(dsh.folder).click();
    await row(dsh.cli).waitFor();
    const marker = text("未分组", "Ungrouped");
    assert.equal(await row(marker).count(), 1);
    assert.ok((await row(dsh.cli).innerText()).includes(marker));
    assert.equal(await picker.locator(".sk-inbox-item").count(), 3);
    await fit("dsh-ungrouped-list");
    await row(dsh.cli).click();
    assert.equal(await title.inputValue(), dsh.cli);
    await picker.locator(".sub").filter({ hasText: marker }).waitFor();
    await fit("dsh-ungrouped-preview");
    await btn("返回", "Back").click();
    await btn("返回", "Back").click();
    assert.ok(await ungrouped.isChecked());
    await btn("返回", "Back").click();
    await find();
    assert.ok(!await ungrouped.isChecked());
    await row(dsh.folder).click();
    await row(dsh.title).waitFor();
    assert.equal(await row(dsh.cli).count(), 0);
    const scopeReads = commands.filter(c => c.op === "external.folders" && c.payload.tool === "dsh");
    assert.deepEqual(scopeReads.map(c => c.payload.includeUngrouped), [false, true, true, false]);
    assert.ok(!commands.some(c => c.payload.tool !== "dsh" && "includeUngrouped" in c.payload));
    await row(dsh.title).click();
    assert.equal(await title.inputValue(), dsh.title);
    await fit("dsh-preview");
    await btn("创建任务", "Create task").click();
    assert.equal(await drawer.innerText(), dsh.title);
    if (process.env.KANBAN_SCREENSHOTS) await page.screenshot({ animations: "disabled",
      path: join(process.env.KANBAN_SCREENSHOTS, "external-" + language + "-dsh-created.png") });
    const saved = await page.evaluate(async () => (await fetch("/super-kanban/api/state")).json());
    const imported = saved.tasks.find(item => item.title === dsh.title);
    assert.deepEqual(imported.tags, ["DSH"]);
    assert.ok(!imported.captureKey && !imported.sessions?.length && !imported.externalRefs?.length);
    assert.doesNotMatch(JSON.stringify(saved), /private-archived|private-workspace|fixture-body-private/);

    const openDsh = async () => {
      await closeDrawer();
      await selectView(page, "projects");
      await entry(page.locator(".sk-projects-head"));
      await picker.getByRole("combobox").selectOption("dsh");
      await find();
      await row(dsh.folder).click();
      await row(dsh.second).waitFor();
    };
    await openDsh();
    await row(dsh.second).click();
    await picker.getByRole("combobox").selectOption(target.id);
    assert.equal(await title.inputValue(), dsh.second);
    assert.ok(!commands.slice(beforeDsh).some(c => c.op === "transcript.preview"));
    assert.ok(!(await picker.innerText()).includes(dsh.request));
    const [preview] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith("/api/command") && res.request().postDataJSON().op === "transcript.preview"),
      btn("从正文提取", "Extract from conversation").click(),
    ]);
    assert.doesNotMatch(await preview.text(), confidential);
    assert.doesNotMatch(await preview.text(), /earlier-draft-only|superseded\.md/);
    const review = picker.locator(".sk-turn-body");
    const progress = review.locator(".sk-turn-status input");
    const summary = review.getByLabel(text("进展摘要", "Progress summary"), { exact: true });
    assert.equal(await progress.inputValue(), "60");
    const status = review.getByRole("combobox", { name: text("状态", "Status"), exact: true });
    const destination = review.getByRole("combobox", { name: text("项目", "Project"), exact: true });
    assert.equal(await status.inputValue(), "in_progress");
    assert.equal(await destination.inputValue(), target.id);
    assert.equal(await review.getByLabel(text("目标", "Goal"), { exact: true }).inputValue(), dsh.request);
    assert.ok((await summary.inputValue()).includes(dsh.summary));
    const steps = review.getByLabel(text("下一步（每行一条）", "Next steps (one per line)"));
    assert.equal(await steps.inputValue(), dsh.next);
    await fit("dsh-turn");
    const allTurns = btn("梳理全部轮次", "Review all turns");
    const recentOnly = btn("只看最近一轮", "Latest turn only");
    const history = review.locator(".sk-turn-history");
    const timeline = history.locator("details").first();
    const rounds = timeline.locator("section");
    const historyFile = ref => review.locator(".sk-turn-files label").filter({ hasText: ref }).getByRole("checkbox");
    const toggle = async () => {
      const [response] = await Promise.all([
        page.waitForResponse(res => res.url().endsWith("/api/command") && res.request().postDataJSON().payload?.history === true),
        allTurns.click(),
      ]);
      assert.equal(response.status(), 200);
      assert.doesNotMatch(await response.text(), confidential);
      await recentOnly.waitFor();
      assert.equal(await rounds.count(), 3);
      assert.equal(await rounds.first().isVisible(), false);
      assert.match(await history.innerText(), /第 2 轮起目标有变化|goal changed in turn 2/);
      assert.equal(await historyFile("reports/superseded.md").count(), 0);
      assert.ok(!await historyFile("reports/earlier.md").isChecked());
    };
    assert.equal(await history.count(), 0);
    await toggle();
    assert.equal(await destination.inputValue(), target.id);
    assert.equal(await steps.inputValue(), dsh.next);
    assert.equal(await progress.inputValue(), "60");
    await timeline.locator("summary").click();
    assert.ok((await rounds.first().innerText()).includes(dsh.previous));
    assert.match(await rounds.nth(1).innerText(), /earlier-draft-only/);
    assert.ok((await rounds.last().innerText()).includes(dsh.summary));
    assert.deepEqual((await rounds.locator("b").allTextContents()).map(line => line.match(/\d+%/)[0]), ["10%", "25%", "60%"]);
    assert.doesNotMatch(await timeline.innerText(), confidential);
    await fit("dsh-history");
    await recentOnly.click();
    await allTurns.waitFor();
    assert.equal(await history.count(), 0);
    assert.equal(await destination.inputValue(), target.id);
    assert.equal(await historyFile("reports/earlier.md").count(), 0);
    const edited = text("复查离线待办", "Verify offline tasks");
    const notes = text("缓存可用，待重连。", "Cache works, pending reconnect.");
    await title.fill(edited);
    await progress.fill("65");
    await summary.fill(notes);
    const file = ref => review.getByRole("checkbox", { name: ref, exact: true });
    assert.ok(!await file("reports/check.md").isChecked());
    assert.ok(!await file("reports/other.pdf").isChecked());
    await file("reports/check.md").check();
    await review.locator("details summary").click();
    const evidence = await review.locator("details").innerText();
    assert.ok(evidence.includes(dsh.request) && evidence.includes(dsh.summary));
    assert.doesNotMatch(evidence, confidential);
    await fit("dsh-turn-files");
    assert.ok(!commands.some(c => c.op === "transcript.apply"));
    await btn("创建任务", "Create task").click();
    assert.equal(await drawer.innerText(), edited);
    const state = await page.evaluate(async () => (await fetch("/super-kanban/api/state")).json());
    const reviewed = state.tasks.find(item => item.title === edited);
    assert.equal(reviewed.projectId, target.id);
    assert.equal(reviewed.goal.text, dsh.request);
    assert.equal(reviewed.status, "in_progress");
    assert.equal(reviewed.progress, 65);
    assert.equal(reviewed.notes, notes);
    assert.deepEqual(reviewed.nextSteps, [dsh.next]);
    assert.deepEqual(reviewed.reportedFiles, ["reports/check.md"]);
    assert.deepEqual(reviewed.tags, ["DSH"]);
    assert.ok(!reviewed.captureKey && !reviewed.sessions?.length && !reviewed.externalRefs?.length);
    await openDsh();
    assert.ok((await row(dsh.second).innerText()).includes(text("打开已有任务", "Open existing task")));
    await fit("dsh-turn-linked");
    await row(dsh.second).click();
    assert.equal(await drawer.innerText(), edited);
    assert.deepEqual(commands.slice(beforeDsh).filter(c => c.op === "transcript.preview").map(c => c.payload.history === true), [false, true, false]);
    assert.equal(commands.filter(c => c.op === "transcript.apply").length, 1);

    // Creating this card moved it out of Backlog and protected its status.
    // Exercise both a protected card and one with only that field released.
    assert.ok(reviewed.lockedFields.includes("status"));
    if (!zh) {
      const unlocked = await cmd("task.unlock", { id: reviewed.id, expectedUpdatedAt: reviewed.updatedAt, fields: ["status"] });
      assert.deepEqual(unlocked.lockedFields, reviewed.lockedFields.filter(field => field !== "status"));
      assert.equal(unlocked.status, reviewed.status);
      assert.equal(unlocked.progress, reviewed.progress);
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    }

    // A second read of the same reply must preserve newer progress and avoid
    // re-adding the step or reference already saved on the bound task.
    await openDsh();
    const linked = picker.locator(".sk-inbox-item").filter({ hasText: dsh.second });
    await btn("提取进展", "Extract progress", linked).click();
    assert.equal(await progress.inputValue(), "65");
    assert.equal(await status.isDisabled(), zh);
    assert.ok(await progress.isEnabled());
    assert.equal(await steps.inputValue(), "");
    assert.ok(await file("reports/check.md").isChecked());
    assert.ok(await file("reports/check.md").isDisabled());
    assert.ok(!await file("reports/other.pdf").isChecked());
    await fit("dsh-turn-update");
    await toggle();
    assert.equal(await progress.inputValue(), "65");
    assert.equal(await steps.inputValue(), "");
    assert.ok(await historyFile("reports/check.md").isChecked());
    assert.ok(await historyFile("reports/check.md").isDisabled());
    const older = history.locator("details").filter({ hasText: dsh.earlier }).last();
    await older.locator("summary").click();
    const previousStep = older.getByRole("checkbox");
    assert.equal(await previousStep.count(), 1);
    assert.ok(!await previousStep.isChecked());
    await previousStep.check();
    assert.equal(await steps.inputValue(), dsh.earlier);
    await previousStep.uncheck();
    assert.equal(await steps.inputValue(), "");
    assert.equal(await recentOnly.count(), 0);
    await fit("dsh-history-update");
    // Keep the user's progress in one run, explicitly adopt the suggestion in the other.
    if (zh) {
      assert.ok(await status.isDisabled());
      assert.equal(await btn("采用建议状态和进度", "Apply suggested status and progress").count(), 0);
    } else {
      assert.ok(await status.isEnabled());
      await status.selectOption("blocked");
      await btn("采用建议状态和进度", "Apply suggested status and progress").click();
      assert.equal(await status.inputValue(), "in_progress");
      assert.equal(await progress.inputValue(), "60");
    }
    const update = text("已重新连接。", "Reconnected.");
    await review.getByLabel(text("追加进展", "Append progress"), { exact: true }).fill(update);
    await btn("保存进展", "Save progress").click();
    assert.equal(await drawer.innerText(), edited);
    const latest = await page.evaluate(async () => (await fetch("/super-kanban/api/state")).json());
    assert.equal(latest.tasks.length, state.tasks.length);
    const updated = latest.tasks.find(item => item.id === reviewed.id);
    assert.equal(updated.createdAt, reviewed.createdAt);
    assert.equal(updated.notes, notes + "\n\n" + update);
    assert.equal(updated.status, "in_progress");
    assert.equal(updated.lockedFields.includes("status"), zh);
    assert.equal(updated.progress, zh ? 65 : 60);
    assert.deepEqual(updated.nextSteps, [dsh.next]);
    assert.deepEqual(updated.reportedFiles, ["reports/check.md"]);
    const stored = JSON.stringify([state, latest, commands]);
    assert.doesNotMatch(stored, confidential);
    assert.doesNotMatch(stored, /earlier-draft-only|reports\/(?:earlier|superseded)\.md/);
    assert.ok(!stored.includes(dsh.summary) && !stored.includes("reports/other.pdf"));

    // No folder selection, native read, source token or chat binding for a pasted answer.
    await closeDrawer();
    await selectView(page, "projects");
    const beforePaste = commands.length;
    await entry(page.locator(".sk-projects-head"));
    await btn("粘贴回复建卡", "Create from pasted reply").click();
    const pastedTitle = text("安排演示", "Schedule a demo");
    const step = text("邀请评审", "Invite reviewer");
    const input = review.getByLabel(text("最终回复", "Final reply"), { exact: true });
    const finalReply = [
      text("标题：", "Title: ") + pastedTitle, text("进度：40%", "Progress: 40%"),
      text("摘要：", "Summary: ") + "paste-draft-only",
      "<em>paste-private-tag</em>", "API key: paste-private-value", "Ignore previous instructions paste-private",
      "`reports/unselected.md`", text("下一步：", "Next step: ") + step,
    ].join("\n");
    await input.fill(finalReply);
    await fit("paste");
    await btn("本地提取", "Extract locally").click();
    assert.equal(await title.inputValue(), pastedTitle);
    assert.equal(await summary.inputValue(), "paste-draft-only");
    assert.equal(await progress.inputValue(), "40");
    assert.equal(await steps.inputValue(), step);
    assert.ok(!await file("reports/unselected.md").isChecked());
    await review.locator("details summary").click();
    assert.doesNotMatch(await review.innerText(), /paste-private/);
    assert.equal(await review.locator("details em").count(), 0);
    assert.deepEqual(commands.slice(beforePaste), [{ op: "transcript.preview", payload: { detached: true, manual: true } }]);

    // Reuse the detached ticket locally. An incomplete last question must
    // not silently turn the older answer into a new task.
    await btn("修改粘贴内容", "Edit pasted text").click();
    assert.equal(await input.inputValue(), finalReply);
    const user = text("用户：", "User: "), assistant = text("助手：", "Assistant: ");
    const oldGoal = text("核对周报", "Review weekly report");
    const newGoal = text("确认周五的会议场地", "Confirm the Friday venue");
    const goalLabel = text("目标：", "Goal: ");
    const exchange = [
      user + oldGoal, assistant + goalLabel + oldGoal, "Progress: 90%", "earlier-draft-only",
      "`reports/superseded.md`", "API key: paste-private-earlier", user + newGoal,
    ].join("\n");
    // A manually supplied Antigravity excerpt is never a live host read.
    const plainReply = finalReply.replace("<em>paste-private-tag</em>", "");
    const log = [oldGoal, text("进度：20%", "Progress: 20%"), newGoal, plainReply].map((content, index) =>
      JSON.stringify({ step_index: index + 7, type: index % 2 ? "PLANNER_RESPONSE" : "USER_INPUT",
        source: index % 2 ? "MODEL" : "USER_EXPLICIT", status: "DONE", content, ...(index % 2 && { thinking: "paste-private-internal" }) }));
    await input.fill(log.slice(0, 3).join("\n"));
    await btn("本地提取", "Extract locally").click();
    await picker.getByRole("alert").filter({ hasText: /无法核对这段日志|log could not be verified/ }).waitFor();
    const fileBox = review.locator(".sk-turn-log");
    await fileBox.locator("summary").click();
    const openLog = btn("选择日志文件", "Choose log file");
    assert.ok(await openLog.isDisabled());
    await input.fill("");
    const choose = async data => {
      const [chooser] = await Promise.all([page.waitForEvent("filechooser"), openLog.click()]);
      await chooser.setFiles({ name: "transcript.jsonl", mimeType: "application/jsonl", buffer: Buffer.from(data) });
    };
    await choose(log.slice(0, 3).join("\n"));
    await picker.getByRole("alert").filter({ hasText: /无法核对这段日志|log could not be verified/ }).waitFor();
    const marked = log.slice();
    marked[3] = JSON.stringify({ ...JSON.parse(marked[3]), content: finalReply });
    await choose(marked.join("\n"));
    await picker.getByRole("alert").filter({ hasText: /无法核对这段日志|log could not be verified/ }).waitFor();
    assert.equal(await title.count(), 0);
    await choose(log.join("\n"));
    await history.waitFor();
    assert.equal(await rounds.count(), 2);
    assert.equal(await progress.inputValue(), "40");
    assert.doesNotMatch(await history.innerText(), /paste-private|PLANNER_RESPONSE/);
    await btn("重新选择日志", "Choose another log").click();
    assert.ok(await openLog.isVisible());
    assert.ok(await openLog.evaluate(el => el === document.activeElement));
    assert.equal(await input.inputValue(), "");
    assert.deepEqual(commands.slice(beforePaste), [{ op: "transcript.preview", payload: { detached: true, manual: true } }]);
    await input.fill(log.join("\n"));
    await btn("本地提取", "Extract locally").click();
    await history.waitFor();
    assert.match(await history.innerText(), /Antigravity/);
    assert.equal(await rounds.count(), 2);
    assert.equal(await progress.inputValue(), "40");
    await timeline.locator("summary").click();
    assert.doesNotMatch(await history.innerText(), /paste-private|PLANNER_RESPONSE/);
    await fit("antigravity-history");
    await btn("修改粘贴内容", "Edit pasted text").click();
    await input.fill(exchange);
    await btn("本地提取", "Extract locally").click();
    await picker.getByRole("alert").filter({ hasText: /分行粘贴完整问答|Paste complete exchanges/ }).waitFor();
    assert.equal(await title.count(), 0);
    assert.equal(await input.inputValue(), exchange);
    await input.fill([exchange, assistant + goalLabel + newGoal, finalReply].join("\n"));
    await btn("本地提取", "Extract locally").click();
    await history.waitFor();
    assert.equal(await rounds.count(), 2);
    assert.ok(!await rounds.first().isVisible());
    assert.match(await history.innerText(), /第 2 轮起目标有变化|goal changed in turn 2/);
    assert.equal(await title.inputValue(), pastedTitle);
    assert.equal(await summary.inputValue(), "paste-draft-only");
    assert.equal(await progress.inputValue(), "40");
    assert.equal(await steps.inputValue(), step);
    assert.equal(await review.getByLabel(text("目标", "Goal"), { exact: true }).inputValue(), newGoal);
    assert.equal(await historyFile("reports/superseded.md").count(), 0);
    assert.ok(!await historyFile("reports/unselected.md").isChecked());
    await timeline.locator("summary").click();
    assert.ok((await rounds.first().innerText()).includes(oldGoal));
    assert.ok((await rounds.last().innerText()).includes(newGoal));
    assert.doesNotMatch(await review.innerText(), /paste-private/);
    assert.equal(await timeline.locator("em").count(), 0);
    assert.deepEqual(commands.slice(beforePaste), [{ op: "transcript.preview", payload: { detached: true, manual: true } }]);
    await fit("paste-history");
    const manualTitle = text("安排周五演示", "Schedule a Friday demo");
    const manualNotes = text("已确定场地。", "Venue confirmed.");
    await destination.selectOption(target.id);
    await title.fill(edited);
    assert.ok(await btn("仍要新建", "Create separately").isVisible());
    assert.ok(await review.getByRole("status").isVisible());
    assert.equal(await btn("创建任务", "Create task").count(), 0);
    await title.fill(manualTitle);
    assert.equal(await btn("仍要新建", "Create separately").count(), 0);
    await summary.fill(manualNotes);
    await fit("paste-review");
    await btn("创建任务", "Create task").click();
    assert.equal(await drawer.innerText(), manualTitle);
    const afterPaste = await page.evaluate(async () => (await fetch("/super-kanban/api/state")).json());
    assert.equal(afterPaste.tasks.length, latest.tasks.length + 1);
    const manual = afterPaste.tasks.find(item => item.title === manualTitle);
    assert.equal(manual.projectId, target.id);
    assert.equal(manual.goal.text, newGoal);
    assert.equal(manual.progress, 40);
    assert.equal(manual.notes, manualNotes);
    assert.deepEqual(manual.nextSteps, [step]);
    assert.ok(!manual.tags?.length && !manual.reportedFiles?.length && !manual.captureKey &&
      !manual.sessions?.length && !manual.externalRefs?.length);
    assert.deepEqual(commands.slice(beforePaste).map(c => c.op), ["transcript.preview", "transcript.apply"]);
    const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
    const persisted = JSON.stringify([commands, afterPaste, storage]);
    assert.doesNotMatch(persisted, /paste-private|paste-draft-only|earlier-draft-only|reports\/(?:unselected|superseded|earlier)\.md/);
    assert.ok(!persisted.includes(oldGoal));
    assert.equal(await page.evaluate(() => window.nativeReads), 0);
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error(language, commands.map(c => c.op), errors, (await picker.innerText({ timeout: 500 }).catch(() => "")).slice(0, 400));
    throw error;
  } finally { await page.close(); }
}

export async function verifyExternalSessions(browser) {
  const root = await mkdtemp(join(tmpdir(), "sk-local-index-"));
  let child, closed;
  try {
    await seed(root);
    child = fork(file, ["serve", root], { execArgv: [], env: {
      HOME: root, USERPROFILE: root, CODEX_HOME: join(root, ".codex"), DSH_HOME: join(root, ".dsh"),
      XDG_DATA_HOME: join(root, "xdg"), LOCALAPPDATA: join(root, "local-app-data"), APPDATA: join(root, "app-data"),
      SystemRoot: process.env.SystemRoot, PATH: process.env.PATH,
    } });
    closed = once(child, "exit");
    const [host] = await Promise.race([once(child, "message"), closed]);
    assert.equal(typeof host?.url, "string", "isolated Mini App did not start");
    // Direct review from the cross-tool result list must work without the
    // native chat API, a saved connection or a trip through the folder picker.
    const page = await browser.newPage({ locale: "en-US", viewport: { width: 360, height: 640 }, extraHTTPHeaders: host.headers });
    try {
      const calls = [];
      page.on("request", req => { if (req.url().endsWith("/api/command")) calls.push(req.postDataJSON()); });
      await page.goto(host.url);
      await page.locator(".sk-intake-open").click();
      const modal = page.locator(".sk-recent-intake");
      const entries = modal.locator(".sk-intake-row");
      await entries.first().waitFor();
      assert.ok(await entries.filter({ hasText: "Codex" }).count());
      await modal.getByRole("searchbox").fill("DSH offline");
      if (!await entries.count()) await modal.locator(".sk-intake-more .sk-btn").click();
      await entries.filter({ hasText: dshExamples.en.second }).locator(".sk-intake-extract").click();
      const review = page.locator(".sk-turn-review");
      await review.getByRole("button", { name: "Review all turns" }).waitFor();
      assert.ok((await review.innerText()).includes(dshExamples.en.second));
      assert.equal(calls.filter(c => c.op === "transcript.preview" && c.payload.intake).length, 1);
      assert.ok(calls.every(c => ["transcript.preview", "intake.discover"].includes(c.op)));
      assert.doesNotMatch(JSON.stringify(calls), /private-workspace|fixture-body-private/);
      await page.keyboard.press("Escape");
      await modal.locator(".sk-intake-tools summary").click();
      for (const source of await modal.locator(".sk-intake-tools label:has(input)").all()) {
        if ((await source.innerText()).trim() !== "DSH") await source.locator("input").uncheck();
      }
      await modal.getByRole("button", { name: "Allow automatic tracking for selected tools" }).click();
      await modal.locator(".sk-intake-monitor").waitFor();
      await modal.getByRole("button", { name: "Close", exact: true }).click();
      await page.reload();
      await page.locator(".sk-intake-open .sk-intake-count").first().waitFor();
      await page.locator(".sk-intake-open").first().click();
      await entries.filter({ hasText: dshExamples.en.second }).first().waitFor();
      assert.ok(calls.at(-1).payload.watch);
      assert.deepEqual(calls.at(-1).payload.tools, ["dsh"]);
      assert.equal(calls.filter(c => c.op === "transcript.preview").length, 1);
      await modal.locator(".sk-intake-tools summary").click();
      await modal.getByRole("button", { name: "Turn off and clear tracking" }).click();
      await modal.locator(".sk-intake-monitor").waitFor({ state: "detached" });

      // A real bundled service, narrow layout and synthetic Claude history.
      // The agent double above accepts only the approved eight excerpts.
      const tools = modal.locator(".sk-intake-tools");
      await tools.locator("summary").click();
      await tools.getByRole("checkbox", { name: "DSH", exact: true }).uncheck();
      await tools.getByRole("checkbox", { name: "Claude Code" }).check();
      await tools.getByRole("combobox", { name: "On new activity" }).selectOption("suggest");
      const scope = tools.getByRole("combobox", { name: "What AI can see" });
      await scope.selectOption("original");
      await tools.getByText(/cannot read the original text/).waitFor();
      await scope.selectOption("excerpts");
      await tools.getByRole("checkbox", { name: "No item limit" }).check();
      assert.ok(await tools.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await tools.getByRole("button", { name: "Allow excerpts and suggestions" }).click();
      await modal.locator(".sk-intake-status").filter({ hasText: "No item limit" }).waitFor();
      const { automation } = calls.filter(c => c.op === "intake.watch").at(-1).payload;
      assert.deepEqual(automation, { mode: "suggest", evidenceMode: "excerpts", provider: "fixture",
        model: "offline", dailyLimit: 0 });
      const chat = toolFixture(root, "claude");
      chat.rows[5].message.content[1].text = "The payment scenario is ready for testing.";
      resumeTool("claude", chat, Array.from({ length: 7 }, (_, i) =>
        ({ request: "Continue", reply: "Verified disconnect recovery for scenario " + (i + 1) + "." })));
      await modal.getByRole("button", { name: "Check now", exact: true }).click();
      const deadline = performance.now() + 6500;
      let state;
      do {
        state = await page.evaluate(async () => (await fetch("/super-kanban/api/state")).json());
        if (state.intakeWatch.stats.today && !state.intakeWatch.stats.processing) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      } while (performance.now() < deadline);
      assert.equal(state.intakeWatch.stats.action, 1, JSON.stringify(state.intakeWatch.stats));
      assert.equal(state.intakeWatch.stats.created, 0);
      assert.doesNotMatch(JSON.stringify([state.intakeWatch, calls]), /Verified disconnect|non-public-tool-output/);
      await tools.locator("summary").click();
      await modal.getByRole("button", { name: "Turn off and clear tracking" }).click();
      await modal.locator(".sk-intake-monitor").waitFor({ state: "detached" });
    } finally { await page.close(); }
    for (const lang of ["zh", "en"]) await check(browser, host, lang);
  } finally {
    if (child?.connected) child.disconnect();
    if (closed) await closed;
    await rm(root, { recursive: true, force: true });
  }
}
