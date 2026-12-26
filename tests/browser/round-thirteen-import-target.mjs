import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Real board, commands, registry and persistence, all under this test's disposable DSH home.
export async function verifyImportTargetOwnership(page, fixture, language = "zh") {
  const en = language === "en", state = fixture.readState(), a = state.projects[0], home = path.resolve(state.localSources[0].directory);
  assert.equal(path.dirname(home), path.resolve(os.tmpdir())); assert.match(path.basename(home), /^kanban-browser-/);
  const ws = "import-choice-fixture", wsDir = path.join(home, "workspace-folder"), registry = path.join(home, "storages", "workspace.json");
  await fs.mkdir(path.dirname(registry), { recursive: true }); await fs.mkdir(wsDir);
  await fs.writeFile(registry, JSON.stringify({ global: { workspaceIds: [ws] }, tables: { workspaces: {
    [ws]: { title: "Fixture workspace", path: wsDir, sessionIds: [] },
  } } }), { flag: "wx" });
  const s = en ? { projects: "Projects", more: "More views", import: "Import from a local tool", dir: "Project directory",
    name: "Project name", connect: "Connect and preview", create: "Create project and preview", close: "Close" }
    : { projects: "项目", more: "更多视图", import: "从工具导入项目", dir: "项目目录", name: "项目名称",
      connect: "连接并预览", create: "创建项目并预览", close: "关闭" };
  const command = async (op, payload) => {
    const res = await page.request.post(fixture.url + "/super-kanban/api/command", { headers: { Origin: fixture.url }, data: { op, payload } });
    assert.ok(res.ok(), await res.text()); return (await res.json()).data;
  };
  const b = await command("project.create", { name: "Explicit destination B" });
  const srcA = "project:" + a.id, srcB = "project:" + b.id;
  const writes = [];
  page.on("request", r => {
    if (r.method() === "POST" && r.url().endsWith("/super-kanban/api/command")) {
      const data = r.postDataJSON(); if (data?.op === "source.preview") writes.push(data.payload);
    }
  });
  // A non-secure LAN browser can still create a manually named import using getRandomValues.
  await page.addInitScript(() => Object.defineProperty(crypto, "randomUUID", { configurable: true, value: undefined }));
  await page.goto(fixture.url + "/?lang=" + language);
  const btn = (where, name) => where.getByRole("button", { name, exact: true });
  const start = btn(page, s.import), direct = btn(page, s.projects), more = page.getByRole("combobox", { name: s.more, exact: true });
  await start.or(direct).or(more).first().waitFor();
  if (!await start.isVisible()) { if (await direct.isVisible()) await direct.click(); else await more.selectOption("projects"); }
  const modal = page.locator(".sk-source-modal"), dir = modal.getByLabel(s.dir, { exact: true });
  const dest = modal.locator(".sk-source-fields select"), name = modal.getByLabel(s.name, { exact: true });
  const pick = key => modal.locator('.sk-tool-picker input[value="' + key + '"]').check();
  const action = btn(modal, s.connect), create = btn(modal, s.create);
  const close = async () => { await btn(modal, s.close).click(); await modal.waitFor({ state: "hidden" }); };
  const expectSelect = value => page.waitForFunction(v => document.querySelector(".sk-source-fields select")?.value === v, value);
  const previews = (scope, folder) => fixture.readState().localSources.filter(r => r.scope === scope && r.directory === folder).map(r => r.tool).sort();
  const open = async (tool, folder) => { await start.click(); await btn(modal, en ? "Choose tools or enter a path" : "自选工具或输入路径").click(); await pick(tool); await dir.fill(folder); };

  // A already owns this folder for OpenCode, so before the user's choice its suggestion is A.
  await open("claude", home);
  assert.equal(await dest.inputValue(), "__suggested"); assert.ok((await dest.locator("option:checked").textContent()).includes(a.name));
  await dest.selectOption(srcB); await pick("workbuddy"); await dir.fill(home + "/");
  assert.equal(await dest.inputValue(), srcB);
  await modal.getByRole("checkbox", { name: en ? "Auto-sync linked sessions (every 5 min)" : "自动同步已关联会话（每 5 分钟）", exact: true }).uncheck(); await action.click();
  await modal.locator(".sk-source-results").waitFor(); await close();
  assert.deepEqual(previews(srcB, home), ["claude", "workbuddy"]); assert.deepEqual(previews(srcA, home), ["opencode"]);
  assert.equal(fixture.readState().projects.length, 2);
  assert.deepEqual(writes.map(p => [p.scope, p.tools, p.autoRefresh]), [[srcB, ["claude", "workbuddy"], false]]);

  // A handwritten new-project name is not a computed basename. Neither path corrections nor
  // another matching tool silently turn New into an existing project or rewrite the name.
  await open("opencode", path.join(home, "draft-folder"));
  await name.fill("My deliberate import name"); assert.equal(await dest.inputValue(), "new");
  await dir.fill(home); await pick("antigravity");
  assert.equal(await dest.inputValue(), "new"); assert.equal(await name.inputValue(), "My deliberate import name");
  await create.click(); await modal.locator(".sk-source-results").waitFor(); await close();
  const created = fixture.readState().projects.filter(p => p.name === "My deliberate import name");
  assert.equal(created.length, 1); assert.deepEqual(previews("project:" + created[0].id, home), ["antigravity", "opencode"]);
  assert.equal(writes[1].scope, "new"); assert.equal(writes[1].name, created[0].name); assert.ok(writes[1].requestId);

  await open("claude", home); await dest.selectOption(srcB);
  await command("project.update", { id: b.id, patch: { archived: true } });
  await expectSelect(""); assert.ok(await action.isDisabled());
  await command("project.update", { id: b.id, patch: { archived: false } });
  await page.waitForFunction(value => [...document.querySelectorAll(".sk-source-fields select option")].some(o => o.value === value), srcB);
  assert.equal(await dest.inputValue(), ""); assert.ok(await action.isDisabled()); assert.equal(writes.length, 2);
  await dest.selectOption(srcB);
  // A saved connection is now presented as browsing, not as another authorization.
  assert.ok(await btn(modal, en ? "View local sessions" : "查看本地会话").isEnabled());
  assert.equal(writes.length, 2); await close();

  // An explicit workspace can only own its exact folder. Changing away and back must
  // not reroute to a custom project, create one, or silently resurrect the old selection.
  await open("workbuddy", wsDir);
  assert.ok((await dest.locator("option:checked").textContent()).includes("Fixture workspace"));
  await dest.selectOption("ws:" + ws); await dir.fill(path.join(home, "unbound"));
  await expectSelect(""); assert.ok(await action.isDisabled());
  await dir.fill(wsDir); await expectSelect(""); assert.ok(await action.isDisabled()); assert.equal(writes.length, 2);
  await dest.selectOption("__suggested"); await action.click();
  await modal.locator(".sk-source-results").waitFor(); await close();
  assert.equal(writes.length, 3); assert.equal(writes[2].scope, "ws:" + ws);
  assert.deepEqual(previews("ws:" + ws, wsDir), ["workbuddy"]);
  assert.equal(fixture.readState().projects.length, 3);
}
