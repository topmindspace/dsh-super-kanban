import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

export function browseSourceCase(language) {
  const t = s => language === "en" ? en[s] : s;
  const btn = (root, key) => root.getByRole("button", { name: t(key), exact: true });
  let locked = false, absent = false;
  const reads = [];
  const options = { extraTasks: 0, readSyntheticSource: async ({ tool, directory, ids, page, matchOnly }) => {
    reads.push({ tool, directory, ids, page });
    if (locked && tool === "opencode") throw new Error("locked");
    if (matchOnly) return { matched: true };
    const r = { tool, directory, title: "Notebook " + tool, nativeId: "id-" + tool, at: Date.now() };
    const hidden = page?.ignored?.includes(r.nativeId) || (ids && !ids.includes(r.nativeId));
    return { rows: absent || hidden ? [] : [r], more: false };
  } };
  return { options, verify: async (page, url, fixture) => {
    const cmd = async (op, payload) => {
      const r = await page.request.post(url + "/super-kanban/api/command", { headers: { Origin: url }, data: { op, payload } });
      assert.ok(r.ok(), await r.text()); return (await r.json()).data;
    };
    const state = fixture.readState(), project = state.projects[0], key = state.localSources[0];
    const second = { ...key, tool: "claude" };
    await cmd("source.preview", second); await cmd("source.pause", { ...key, paused: true }); reads.length = 0;
    const requests = [];
    page.on("request", r => {
      if (r.method() === "POST" && r.url().endsWith("/super-kanban/api/command")) requests.push(r.postDataJSON());
    });
    // Discovery has a separate opt-in. Isolate only the project feed and explicit browser reads.
    await page.addInitScript(() => localStorage.setItem("sk:project-discovery", "off"));
    await page.clock.install();
    await page.setViewportSize({ width: language === "en" ? 1150 : 320, height: 820 });
    await page.goto(url + "/?lang=" + language);
    await page.getByRole("combobox", { name: t("按项目或工作区筛选"), exact: true }).selectOption(project.id);
    const strip = page.locator(".sk-project-strip"), fold = strip.locator(".sk-project-strip-meta");
    const dialog = page.locator(".sk-source-modal"), feed = page.locator(".sk-project-activity");
    await fold.waitFor(); assert.equal(await fold.getAttribute("aria-expanded"), "false");
    await page.clock.fastForward(65_000);
    assert.equal(requests.filter(r => r.op === "source.activity").length, 0, "no feed or minute timer under a collapsed project");
    await btn(strip, "查看本地会话").press("Enter");
    const row = dialog.locator(".sk-source-row");
    await row.getByText("Notebook claude", { exact: true }).waitFor();
    assert.deepEqual(reads.map(r => r.tool), ["claude"], "generic browse never chooses an earlier paused source");
    await page.keyboard.press("Escape"); await dialog.waitFor({ state: "hidden" });
    await fold.press("Enter"); await feed.getByText("Notebook claude", { exact: true }).waitFor();
    const beforeFold = requests.filter(r => r.op === "source.activity").length;
    await fold.press("Enter"); await feed.waitFor({ state: "detached" });
    await page.clock.fastForward(65_000);
    assert.equal(requests.filter(r => r.op === "source.activity").length, beforeFold, "closing the feed cancels its poll");

    await cmd("source.pause", { ...second, paused: true });
    const manage = btn(strip, "管理连接");
    await manage.waitFor(); const count = reads.length; await manage.click();
    const conn = dialog.getByRole("group", { name: [project.name, "OpenCode", key.directory].join(" · "), exact: true });
    await conn.waitFor(); assert.equal(reads.length, count, "all paused opens connection management without an index read");
    assert.equal(await conn.getByRole("checkbox", { name: t("启用连接"), exact: true }).isChecked(), false);
    // The user may explicitly browse a paused source without restarting its automatic behavior.
    await btn(conn, "近期会话").press("Enter"); await row.getByText("Notebook opencode", { exact: true }).waitFor();
    // The results can render before the async read releases its busy state.
    // Keyboard.press has no enabled-state auto-wait. Wait for the actual control.
    const pressRowAction = async name => {
      const action = btn(row, name);
      await action.and(row.locator("button:enabled")).waitFor();
      await action.press("Enter");
    };
    await pressRowAction("忽略");
    const ignored = dialog.getByRole("button", { name: t("已忽略") + " 1", exact: true });
    await ignored.waitFor(); locked = true; await ignored.click();
    const warning = dialog.getByText(t("暂时读不到标题，仍可按会话 ID 搜索或恢复。"), { exact: true });
    await warning.waitFor(); await row.getByText("id-opencode", { exact: true }).waitFor();
    assert.equal(await row.getByText(t("本次索引中未查到会话标题"), { exact: true }).count(), 0, "a locked index does not establish absence");
    assert.ok(await btn(row, "恢复").isEnabled());
    const search = dialog.getByRole("searchbox", { name: t("搜索会话"), exact: true });
    await search.fill("Notebook"); await search.press("Enter");
    await dialog.getByText(t("没有匹配的会话 ID"), { exact: true }).waitFor(); await warning.waitFor();
    const beforeRetry = requests.filter(r => r.op === "source.apply" || r.op === "source.restoreIgnored").length;
    locked = false; await btn(dialog, "重试读取").press("Enter");
    await row.getByText("Notebook opencode", { exact: true }).waitFor();
    assert.equal(await search.inputValue(), "Notebook");
    assert.equal(await search.evaluate(e => e === document.activeElement), true, "successful retry restores focus to the same search");
    assert.equal(requests.filter(r => r.op === "source.apply" || r.op === "source.restoreIgnored").length, beforeRetry);
    // A successful read with no data is distinct from a failed read; both keep the saved ID restorable.
    absent = true; await search.fill("id-opencode"); await search.press("Enter");
    await row.getByText(t("本次索引中未查到会话标题"), { exact: true }).waitFor();
    locked = true; await search.press("Enter"); await warning.waitFor(); await pressRowAction("恢复");
    await dialog.getByRole("button", { name: t("已忽略") + " 0", exact: true }).waitFor();
    assert.ok(fixture.readState().localSources.every(c => c.paused));
    await page.keyboard.press("Escape"); await dialog.waitFor({ state: "hidden" });

    await cmd("source.pause", { ...key, paused: false }); await btn(strip, "查看本地会话").waitFor();
    await fold.press("Enter"); await feed.getByText(t("暂时无法读取近期会话"), { exact: true }).waitFor();
    const retry = btn(feed, "刷新来源"); assert.ok(await retry.isVisible(), "total failure has an immediately available retry");
    assert.equal(await feed.getByText(t("近期没有可加入的会话。"), { exact: true }).count(), 0);
    locked = false; absent = false; await retry.press("Enter"); await feed.getByText("Notebook opencode", { exact: true }).waitFor();
    const failRead = async route => {
      if (route.request().postDataJSON()?.op === "source.activity") {
        await route.fulfill({ status: 503, json: { ok: false, message: "Temporary read failed" } }); return;
      }
      await route.continue();
    };
    await page.route("**/super-kanban/api/command", failRead);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await feed.getByText(t("未能刷新，以下是上次读取的动态。"), { exact: true }).waitFor();
    assert.ok(await feed.getByText("Notebook opencode", { exact: true }).isVisible());
    assert.equal(await btn(feed, "建为待办").count(), 0, "no write actions on stale activity");
    await page.unroute("**/super-kanban/api/command", failRead);
    // An empty first ten connections says nothing about the eleventh. Use the real bounded handler.
    await fold.press("Enter"); absent = true;
    for (let n = 1; n <= 10; n++) await cmd("source.preview", { scope: key.scope, tool: "opencode", directory: key.directory + "/demo-" + n });
    await fold.press("Enter"); const coverage = t("概览已检查 {0}/{1} 个连接，其余可按连接查看。").replace("{0}", "10").replace("{1}", "11");
    await feed.getByText(coverage, { exact: true }).waitFor();
    assert.equal(await feed.getByText(t("近期没有可加入的会话。"), { exact: true }).count(), 0);
    assert.ok(await feed.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1));
    assert.equal(fixture.readState().tasks.length, state.tasks.length, "inspecting and recovering sources never creates a card");
  } };
}
