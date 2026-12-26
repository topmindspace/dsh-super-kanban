import assert from "node:assert/strict";
import path from "node:path";
import en from "../../locales/en.mjs";

// Only synthetic indexes. Identical tool, session title, and leaf folder should
// still let a user choose the right row without opening both folders to inspect.
export function sourceHandoffCase(language) {
  const t = (key, ...args) => (language === "en" ? en[key] : key).replace(/\{(\d+)\}/g, (_, i) => args[i] ?? "");
  const btn = (root, key, ...args) => root.getByRole("button", { name: t(key, ...args), exact: true });
  const at = Date.now();
  let readGate;
  const options = { extraTasks: 0, beforeStateRead: () => readGate?.promise, readSyntheticSource: async ({ tool, directory, page = {}, ids, matchOnly, matchDirectories }) => {
    if (matchOnly) return { matched: false };
    if (matchDirectories) return { directories: [] };
    const folder = path.basename(path.dirname(directory || ""));
    const n = folder === "alpha" ? 103 : ["beta", "gamma"].includes(folder) ? 1 : 0;
    const entries = Array.from({ length: n }, (_, i) => ({ tool, directory, nativeId: folder + "-" + i,
      title: i ? "Alpha note " + String(i).padStart(3, "0") : "Shared handoff", at: at - 2 * i - (folder === "alpha" ? 0 : 1) }));
    const rows = entries.filter(r => (!ids || ids.includes(r.nativeId)) && !page.ignored?.includes(r.nativeId) &&
      (page.filter === "new" ? !page.owned?.includes(r.nativeId) : page.filter !== "linked" || page.owned?.includes(r.nativeId)) &&
      (!page.query || (r.title + " " + r.nativeId).toLowerCase().includes(page.query.toLowerCase())));
    return { rows: rows.slice(page.offset || 0, (page.offset || 0) + 50), more: rows.length > (page.offset || 0) + 50 };
  } };
  return { options, verify: async (page, url, fixture) => {
    const cmd = async (op, payload) => {
      const r = await page.request.post(url + "/super-kanban/api/command", { headers: { Origin: url }, data: { op, payload } });
      assert.ok(r.ok(), await r.text()); return (await r.json()).data;
    };
    const state = fixture.readState(), project = state.projects[0], key = state.localSources[0], tool = key.tool;
    const alpha = { scope: key.scope, tool, directory: path.join(key.directory, "alpha", "work") };
    const beta = { ...alpha, directory: path.join(key.directory, "beta", "work") };
    const gamma = { ...alpha, directory: path.join(key.directory, "gamma", "work") };
    await cmd("source.pause", { ...key, paused: true }); await cmd("source.preview", alpha); await cmd("source.preview", beta); await cmd("source.preview", gamma);
    const elsewhere = await cmd("project.create", { name: "Other board" });
    const other = await cmd("source.preview", { ...beta, scope: "project:" + elsewhere.id });
    const owner = await cmd("source.apply", { action: "create", token: other.token, nativeId: "beta-0" });
    await cmd("task.update", { id: owner.id, patch: { title: "Review workspace" } });
    const writes = [];
    page.on("request", r => { if (r.method() === "POST" && r.url().endsWith("/super-kanban/api/command") && r.postDataJSON()?.op === "source.apply") writes.push(r.postDataJSON().payload); });
    await page.addInitScript(() => localStorage.setItem("sk:project-discovery", "off"));
    await page.setViewportSize({ width: language === "zh" ? 320 : 1100, height: 820 });
    await page.goto(url + "/?lang=" + language);
    await page.getByRole("combobox", { name: t("按项目或工作区筛选"), exact: true }).selectOption(project.id);
    const strip = page.locator(".sk-project-strip"), dialog = page.locator(".sk-source-modal"), feed = page.locator(".sk-project-activity");
    await strip.locator(".sk-project-strip-meta").press("Enter");
    const sameTitles = feed.locator("li").filter({ has: page.getByText("Shared handoff", { exact: true }) });
    await sameTitles.nth(1).waitFor();
    assert.match(await sameTitles.first().innerText(), /alpha\/work/); assert.match(await sameTitles.last().innerText(), /gamma\/work/);
    assert.equal(await feed.getByText("beta/work", { exact: false }).count(), 0, "elsewhere-owned rows are never offered");
    assert.ok(await feed.evaluate(e => e.scrollWidth <= e.clientWidth + 1 && e.getBoundingClientRect().right <= innerWidth + 1));
    // Browse all is the single home for existing links, including another board's owner.
    await btn(strip, "查看本地会话").press("Enter");
    await dialog.getByRole("button", { name: "OpenCode · " + beta.directory, exact: true }).click();
    const elsewhereRow = dialog.locator(".sk-source-row").filter({ hasText: "Shared handoff" });
    await elsewhereRow.getByRole("button", { name: /Other board.*Review workspace/ }).waitFor();
    assert.equal(await btn(elsewhereRow, "建为待办").count(), 0);
    await elsewhereRow.getByRole("button", { name: /Other board.*Review workspace/ }).press("Enter");
    const drawer = page.locator(".sk-drawer"); await drawer.getByRole("heading", { name: "Review workspace" }).waitFor();
    await page.keyboard.press("Escape"); await drawer.waitFor({ state: "hidden" });
    // Open alpha from its actual activity row and confirm a link inside Joinable;
    // the linked row disappears from this filter, but its receipt should still open the right task.
    await sameTitles.first().getByText("Shared handoff", { exact: true }).click();
    const row = dialog.locator(".sk-source-row").filter({ has: page.getByText("Shared handoff", { exact: true }) });
    await row.waitFor(); await btn(dialog, "可加入").press("Enter"); await btn(row, "关联已有任务").press("Enter");
    await row.getByRole("combobox", { name: t("选择已有任务") }).selectOption("t_delivery");
    await btn(row, "确认关联").press("Enter"); await row.waitFor({ state: "detached" });
    await dialog.locator('.sk-source-results[aria-busy="false"] .sk-source-row').first().waitFor();
    const receipt = btn(dialog, "查看任务：{0}", "验证交付");
    await receipt.waitFor(); assert.ok(await receipt.evaluate(e => e === document.activeElement), "link receipt takes keyboard focus");
    assert.equal(writes.length, 1); assert.equal(writes[0].id, "t_delivery");
    await receipt.press("Enter"); await page.locator(".sk-drawer").getByRole("heading", { name: "验证交付" }).waitFor();
    await page.keyboard.press("Escape"); await page.locator(".sk-drawer").waitFor({ state: "hidden" });
    await btn(strip, "查看本地会话").click(); await dialog.locator(".sk-source-row").first().waitFor();
    await btn(dialog, "可加入").press("Enter"); await row.waitFor({ state: "detached" });
    const nav = dialog.getByRole("navigation", { name: t("本地会话分页") });
    const next = btn(nav, "下一页"), prev = btn(nav, "上一页");
    const deny = op => route => route.request().postDataJSON()?.op === op
      ? route.fulfill({ status: 409, json: { ok: false, message: "Fixture conflict" } }) : route.continue();
    const endpoint = "**/super-kanban/api/command", failPage = deny("source.list");
    await page.route(endpoint, failPage);
    await next.press("Enter");
    const retry = btn(dialog, "重试读取"); await retry.waitFor(); assert.ok(await retry.evaluate(e => e === document.activeElement));
    await page.unroute(endpoint, failPage);
    await retry.press("Enter"); await nav.getByText(t("第 {0} 页", 2), { exact: true }).waitFor();
    assert.ok(await next.evaluate(e => e === document.activeElement), "paged forward; next remains reachable without traversing fifty rows");
    await next.press("Enter"); await nav.getByText(t("第 {0} 页", 3), { exact: true }).waitFor();
    assert.ok(await prev.evaluate(e => e === document.activeElement), "land on the remaining control on the last page");
    // A rejected write is not a success and a read-only retry must never replay it.
    const last = dialog.locator(".sk-source-row").filter({ has: page.getByText("Alpha note 102", { exact: true }) });
    const failCreate = deny("source.apply"), before = writes.length;
    await page.route(endpoint, failCreate); await btn(last, "建为待办").press("Enter");
    await retry.waitFor(); assert.ok(await retry.evaluate(e => e === document.activeElement));
    assert.equal(await dialog.locator(".sk-source-receipt").count(), 0);
    assert.equal(fixture.readState().tasks.length, state.tasks.length + 1);
    await page.unroute(endpoint, failCreate); await retry.press("Enter"); await btn(last, "建为待办").waitFor();
    assert.equal(writes.length, before + 1, "re-reading never repeats a rejected create");
    // Supersede the write's first board read with another window's change.
    // Let the filtered list settle before the replacement board arrives.
    const create = btn(last, "建为待办");
    if (language === "en") {
      readGate = Promise.withResolvers();
      try {
        const firstRead = page.waitForRequest(r => writes.length === before + 2 &&
          new URL(r.url()).pathname === "/super-kanban/api/state");
        await create.press("Enter");
        await firstRead;
        await cmd("project.create", { name: "Concurrent window" });
        await last.waitFor({ state: "detached" });
        await dialog.locator('.sk-source-results[aria-busy="false"]').waitFor();
      } finally { readGate.resolve(); }
    } else await create.press("Enter");
    const created = btn(dialog, "查看任务：{0}", "Alpha note 102");
    await created.waitFor();
    await page.waitForFunction(() => document.activeElement?.closest(".sk-source-receipt"));
    const task = fixture.readState().tasks.find(task => task.externalRefs?.some(ref => ref.nativeId === "alpha-102")); assert.ok(task);
    // Another window removes the association. Do not leave an actionable stale receipt.
    await cmd("task.delete", { id: task.id }); await created.waitFor({ state: "hidden" });
    await dialog.getByText(t("看板上暂未找到这条关联，可刷新来源核对。"), { exact: true }).waitFor();
    assert.equal(writes.length, before + 2);
    await page.keyboard.press("Escape"); await dialog.waitFor({ state: "hidden" });
    assert.equal(fixture.readState().tasks.length, state.tasks.length + 1, "only the explicitly created remaining card exists");
  } };
}
