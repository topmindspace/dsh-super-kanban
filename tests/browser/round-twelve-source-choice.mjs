import assert from "node:assert/strict";
import path from "node:path";

// Normal project cards, directory matching and real preview writes to a temporary
// board. The disposable index knows Claude in A and WorkBuddy in B.
export async function verifySourceDirectoryChoice(page, fixture, language = "zh") {
  const en = language === "en";
  const s = en ? { projects: "Projects", more: "More views", folder: "Project directory", single: "Choose tools",
    choose: "+ Connect tools (2 folders)", connect: "Connect and preview", sync: "Auto-sync linked sessions (every 5 min)" }
    : { projects: "项目", more: "更多视图", folder: "项目目录", single: "自选工具", choose: "+ 接入工具（2 个目录）",
      connect: "连接并预览", sync: "自动同步已关联会话（每 5 分钟）" };
  const initial = fixture.readState(), project = initial.projects[0];
  const { scope, directory } = initial.localSources[0];
  const other = { tool: "antigravity", scope, directory: path.join(directory, "another-root", path.basename(directory)) };
  const cmd = async (op, payload) => {
    const r = await page.request.post(fixture.url + "/super-kanban/api/command", { headers: { Origin: fixture.url }, data: { op, payload } });
    assert.ok(r.ok(), await r.text()); return (await r.json()).data;
  };
  const sent = [];
  page.on("request", request => {
    if (request.method() !== "POST" || !request.url().endsWith("/super-kanban/api/command")) return;
    const data = request.postDataJSON();
    if (["source.preview", "source.connectSuggested"].includes(data?.op)) sent.push(data);
  });
  const btn = (root, name) => root.getByRole("button", { name, exact: true });
  await page.goto(fixture.url + "/?lang=" + language);
  const direct = btn(page, s.projects), more = page.getByRole("combobox", { name: s.more, exact: true });
  const card = page.locator(".sk-project-card").filter({ has: page.getByRole("heading", { name: project.name, exact: true }) });
  await card.or(direct).or(more).first().waitFor();
  if (!await card.isVisible()) {
    if (await direct.isVisible()) await direct.click(); else await more.selectOption("projects");
  }
  const single = btn(card, s.single), choose = btn(card, s.choose);
  const menu = page.getByRole("menu", { name: (en ? "Choose a source folder for " : "选择工具来源目录：") + project.name, exact: true });
  const setup = page.locator(".sk-source-modal");
  const selectedTools = () => setup.locator(".sk-tool-picker input:checked").evaluateAll(nodes => nodes.map(n => n.value));
  const field = setup.getByLabel(s.folder, { exact: true });
  await single.click(); await field.waitFor();
  assert.equal(await field.inputValue(), directory); assert.deepEqual(await selectedTools(), ["claude"]);
  assert.equal(await menu.count(), 0, "one matching folder directly opens setup");
  await page.keyboard.press("Escape"); await setup.waitFor({ state: "hidden" });
  assert.deepEqual(sent, []);

  await cmd("source.preview", other);
  await choose.press("Enter"); await menu.waitFor();
  const folderRow = dir => menu.getByRole("menuitem").filter({ has: page.getByText(dir, { exact: true }) });
  const first = folderRow(directory), second = folderRow(other.directory);
  assert.equal(await menu.getByRole("menuitem").count(), 2);
  assert.equal(await first.locator("strong").textContent(), "Claude Code");
  assert.equal(await second.locator("strong").textContent(), "WorkBuddy");
  assert.ok(await menu.evaluate(e => e.scrollWidth <= e.clientWidth + 1 &&
    e.getBoundingClientRect().right <= innerWidth + 1), "long paths must fit on a narrow screen");
  await page.keyboard.press("Escape"); await menu.waitFor({ state: "hidden" });
  assert.ok(await choose.evaluate(e => document.activeElement === e)); assert.deepEqual(sent, []);

  // A known directory disappears while its chooser is open: don't jump into A
  // or retain a stale B action. A remains a useful, direct, explicit choice.
  await choose.click(); await second.waitFor(); await cmd("source.disconnect", other);
  await single.waitFor(); await menu.waitFor({ state: "hidden" });
  assert.equal(await setup.count(), 0); assert.deepEqual(sent, []);
  await cmd("source.preview", other);
  await choose.press("Enter"); await menu.waitFor();
  await page.keyboard.press("End"); assert.ok(await second.evaluate(e => document.activeElement === e));
  await page.keyboard.press("Enter"); await field.waitFor();
  assert.equal(await field.inputValue(), other.directory); assert.deepEqual(await selectedTools(), ["workbuddy"]);
  assert.deepEqual(sent, [], "choosing a folder only prepares the explicit connection");
  await setup.getByRole("checkbox", { name: new RegExp(s.sync.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).uncheck();
  await btn(setup, s.connect).click();
  await setup.locator(".sk-source-results").waitFor();
  assert.equal(sent.length, 1); assert.equal(sent[0].op, "source.preview");
  assert.equal(sent[0].payload.directory, other.directory); assert.equal(sent[0].payload.scope, scope);
  assert.deepEqual(sent[0].payload.tools, ["workbuddy"]); assert.equal(sent[0].payload.autoRefresh, false);
  const saved = fixture.readState();
  assert.deepEqual(saved.localSources.filter(c => c.directory === directory).map(c => c.tool), ["opencode"]);
  assert.deepEqual(saved.localSources.filter(c => c.directory === other.directory).map(c => c.tool).sort(), ["antigravity", "workbuddy"]);
  assert.equal(saved.tasks.length, initial.tasks.length);
  await page.keyboard.press("Escape"); await setup.waitFor({ state: "hidden" }); await single.waitFor();
  const quick = btn(card, en ? "Link this tool" : "关联此工具");
  // Pending changes the button label before the second request is issued.
  // Wait for the acknowledged write and the removal of the entire offer.
  const committed = page.waitForResponse(response => response.request().method() === "POST" &&
    response.url().endsWith("/super-kanban/api/command") && response.request().postDataJSON()?.op === "source.connectSuggested");
  await quick.press("Enter");
  const receipt = await committed;
  assert.ok(receipt.ok(), await receipt.text());
  await card.locator(".sk-quick-link").waitFor({ state: "hidden" });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].op, "source.connectSuggested");
  assert.deepEqual(sent[1].payload.tools, ["claude"]);
  assert.equal(sent[1].payload.autoRefresh, false);
  assert.equal(sent[1].payload.autoImport, undefined);
  const state = fixture.readState();
  assert.deepEqual(state.localSources.filter(c => c.tool === "claude").map(c => c.directory), [directory]);
  assert.equal(state.tasks.length, initial.tasks.length);
}
