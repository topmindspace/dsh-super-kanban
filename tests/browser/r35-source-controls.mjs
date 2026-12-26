import assert from "node:assert/strict";

const terms = {
  zh: { settings: "设置", more: "更多看板操作", overview: "看板设置", manage: "管理连接", choose: "管理范围", back: "返回看板设置",
    scope: "按项目或工作区筛选", autoImport: "自动建为待办", autoRefresh: "自动刷新已关联会话", enable: "启用连接",
    projectDir: "项目目录", preview: "连接并预览", close: "关闭", autoScan: "自动扫描", editing: "继续编辑",
    autoDetect: "自动发现同目录工具", paused: "已暂停", conflict: "自动建卡归属冲突", cancel: "取消", add: "添加其他工具", import: "从工具导入项目" },
  en: { settings: "Settings", more: "More board actions", overview: "Board settings", manage: "Manage connection", choose: "Manage connections for",
    back: "Back to board settings", scope: "Filter by project or workspace", autoImport: "Auto-create to-dos",
    autoRefresh: "Auto-refresh linked sessions", enable: "Enable connection", projectDir: "Project directory", preview: "Connect and preview",
    close: "Close", autoScan: "Automatic scans", editing: "Keep editing", autoDetect: "Auto-detect tools in this folder",
    paused: "Paused", conflict: "Multiple auto-create destinations", cancel: "Cancel", add: "Add another tool", import: "Import from a local tool" },
};
const button = (root, name) => root.getByRole("button", { name, exact: true });
const checkbox = (root, name) => root.getByRole("checkbox", { name, exact: true });
const openFold = async fold => {
  await fold.waitFor({ state: "attached" });
  if (!await fold.evaluate(el => el.open)) await fold.locator(":scope > summary").press("Enter");
};
async function openSettings(page, n) {
  const direct = button(page, n.settings), more = button(page, n.more);
  await direct.or(more).first().waitFor();
  if (await direct.isVisible()) await direct.click();
  else { await more.click(); await page.getByRole("menuitem", { name: n.settings, exact: true }).click(); }
  const settings = page.getByRole("dialog", { name: n.overview, exact: true });
  await settings.waitFor(); return settings;
}

// All sources and board data are private throwaway fixtures. The supported-host path uses actual command handlers.
export async function verifySourceControls(page, fixture, lang = "zh", legacy = false) {
  const n = terms[lang];
  const command = async (op, payload) => {
    const res = await page.request.post(fixture.url + "/super-kanban/api/command", { headers: { Origin: fixture.url }, data: { op, payload } });
    assert.ok(res.ok(), await res.text()); return (await res.json()).data;
  };
  const initial = fixture.readState(), project = initial.projects[0], key = initial.localSources[0];
  await command("source.autoRefresh", { ...key, enabled: true });
  const other = await command("project.create", { name: "Other source scope" });
  const otherScope = "project:" + other.id;
  const calls = [];
  page.on("request", req => {
    if (req.method() === "POST" && req.url().endsWith("/super-kanban/api/command")) calls.push(req.postDataJSON());
  });
  if (legacy) await page.route(/\/super-kanban\/api\/state(?:\?|$)/, async route => {
    // Simulate an older host's full response even when the browser sends its
    // cached ETag. A legitimate 304 has no JSON body to rewrite.
    const headers = { ...route.request().headers() };
    delete headers["if-none-match"]; delete headers["if-modified-since"];
    const response = await route.fetch({ headers }), state = await response.json();
    delete state.capabilities.sourceAutoImport;
    await route.fulfill({ response, json: state });
  });
  await page.addInitScript(() => localStorage.setItem("sk:project-discovery", "off"));
  await page.setViewportSize({ width: lang === "zh" ? 320 : 1150, height: 820 });
  await page.goto(fixture.url + "/?lang=" + lang);
  const settings = await openSettings(page, n), fold = settings.locator(".sk-source-scopes");
  await openFold(fold);
  const picker = fold.getByRole("combobox", { name: n.choose, exact: true });
  assert.equal(await picker.inputValue(), key.scope);
  await picker.selectOption(otherScope); await picker.selectOption(key.scope);
  const canScan = settings.getByRole("switch", { name: n.autoScan, exact: true });
  const previous = await canScan.getAttribute("aria-checked");
  await canScan.click(); await button(fold, n.manage).click();
  await button(page, n.editing).click();
  assert.notEqual(await canScan.getAttribute("aria-checked"), previous, "dirty board settings survive navigation cancellation");
  await canScan.click();
  await button(fold, n.manage).click();
  const source = page.locator(".sk-source-modal");
  const conn = source.getByRole("group", { name: [project.name, "OpenCode", key.directory].join(" · "), exact: true });
  await conn.waitFor();
  assert.deepEqual(calls.filter(r => r.op.startsWith("source.")), [], "choosing and managing a scope does not touch a tool index");
  assert.ok(await checkbox(conn, n.autoRefresh).isChecked());
  assert.ok(await conn.evaluate(el => el.getBoundingClientRect().width > 0 && el.scrollWidth <= el.clientWidth + 2));
  const optIn = checkbox(conn, n.autoImport);
  if (legacy) {
    assert.equal(await optIn.count(), 0, "no unsupported opt-in on an older server");
    await button(source, n.back).click(); await picker.waitFor(); return;
  }
  assert.equal(await optIn.isChecked(), false, "upgrading metadata sync does not grant automatic card creation");
  const write = async (op, action) => {
    const [response] = await Promise.all([page.waitForResponse(r => r.url().endsWith("/super-kanban/api/command") &&
      r.request().postDataJSON()?.op === op), action()]);
    assert.ok(response.ok(), await response.text());
  };
  await write("source.autoImport", () => optIn.click());
  await button(source, n.back).click();
  await picker.waitFor(); assert.equal(await picker.inputValue(), key.scope);
  const remembered = fixture.readState().localSources.find(c => c.scope === key.scope);
  assert.equal(remembered.autoImport, true); assert.equal(remembered.autoRefresh, true);
  // Another window changes the suggested project while the user reviews a new tool.
  // Moving back to the original suggestion must not resurrect the checkbox.
  await button(fold, n.import).click();
  await button(source, lang === "en" ? "Choose tools or enter a path" : "自选工具或输入路径").click();
  await source.locator('.sk-tool-picker input[value="claude"]').check();
  await source.getByLabel(n.projectDir, { exact: true }).fill(key.directory);
  const unsavedGrant = checkbox(source, n.autoImport);
  await unsavedGrant.check();
  const elsewhere = { scope: otherScope, tool: "claude", directory: key.directory };
  await command("source.preview", elsewhere);
  const rememberedText = source.getByText(lang === "en" ? "These tools are already connected. Their saved settings will be used." : "这些工具已连接，将沿用保存的设置。", { exact: true });
  await rememberedText.waitFor(); assert.equal(await unsavedGrant.count(), 0);
  await command("source.disconnect", { ...elsewhere, expectedIgnored: [] }); await unsavedGrant.waitFor();
  assert.equal(await unsavedGrant.isChecked(), false);
  await button(source, n.back).click(); await picker.waitFor();
  assert.equal(await picker.inputValue(), key.scope, "return to the originating settings scope after canceling import");
  // Same tool and folder in a second project is a distinct permission. Nothing is pre-authorized there.
  await picker.selectOption(otherScope); await button(fold, n.manage).click();
  await source.locator('.sk-tool-picker input[value="opencode"]').check();
  await source.getByLabel(n.projectDir, { exact: true }).fill(key.directory);
  assert.equal(await checkbox(source, n.autoImport).isChecked(), false);
  await write("source.preview", () => button(source, n.preview).click());
  await source.locator(".sk-source-results").waitFor(); await button(source, n.back).click();
  await picker.waitFor();
  assert.equal(fixture.readState().localSources.find(c => c.scope === otherScope).autoImport, undefined);
  await button(fold, n.manage).click();
  const otherConn = source.locator(".sk-source-conn-card");
  await write("source.autoImport", () => checkbox(otherConn, n.autoImport).click());
  await otherConn.getByText(n.conflict, { exact: true }).waitFor();
  await write("source.autoImport", () => checkbox(otherConn, n.autoImport).click());
  await button(source, n.back).click(); await picker.waitFor();
  // The project shortcut opens the same manager. Do not preflight, reconnect or reauthorize already saved choices.
  await button(settings, n.cancel).click();
  const filter = page.getByRole("combobox", { name: n.scope, exact: true });
  await filter.selectOption(project.id);
  const summary = page.locator(".sk-project-strip-meta");
  if (await summary.getAttribute("aria-expanded") === "false") await summary.press("Enter");
  const discovery = page.locator(".sk-project-discovery");
  await openFold(discovery);
  const before = calls.filter(r => ["source.preview", "source.connectSuggested", "source.autoImport"].includes(r.op)).length;
  await button(discovery, n.manage).click();
  await conn.waitFor(); assert.ok(await optIn.isChecked());
  assert.equal(calls.filter(r => ["source.preview", "source.connectSuggested", "source.autoImport"].includes(r.op)).length, before);
  await write("source.pause", () => checkbox(conn, n.enable).click());
  await conn.getByText(n.paused, { exact: true }).waitFor();
  assert.ok(await optIn.isChecked() && await optIn.isDisabled(), "pause keeps the selected behavior but prevents it from running");
  assert.ok(await checkbox(conn, n.autoRefresh).isDisabled());
  const sourceReads = calls.filter(r => ["source.preview", "source.connectSuggested"].includes(r.op));
  assert.equal(sourceReads.length, 1); assert.equal(sourceReads[0].payload.scope, otherScope);
  assert.equal(sourceReads[0].payload.autoImport, undefined);
  assert.ok(!calls.some(r => r.op === "source.apply"), "these controls never manually import a session");
  assert.ok(!calls.some(r => r.op.startsWith("ai.")));
}

export async function verifyEmptySourceEntry(page, fixture) {
  await page.goto(fixture.url);
  const n = terms.zh, settings = await openSettings(page, n), fold = settings.locator(".sk-source-scopes");
  await openFold(fold); await button(fold, n.import).click();
  await button(page.locator(".sk-source-modal"), "查找本机项目").waitFor();
  assert.equal(await page.locator(".sk-source-modal .sk-tool-picker").count(), 0);
  assert.equal(await page.locator(".sk-tool-picker input:checked").count(), 0);
  assert.equal(fixture.readState().localSources.length, 0);
  assert.equal(fixture.readState().tasks.length, 0);
}
