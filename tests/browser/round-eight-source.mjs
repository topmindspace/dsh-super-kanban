import assert from "node:assert/strict";

// Actual board and source command handlers with only disposable fixture indexes.
export async function verifyDisconnectReviewed(page, fixture, language = "zh") {
  const en = language === "en";
  const names = en ? { sessions: "View local sessions", setup: /^Connections & sync/, disconnect: "Disconnect",
    title: "Disconnect this source?", keep: "Keep connection", confirm: "Confirm disconnect", recheck: "Review ignored sessions again" }
    : { sessions: "查看本地会话", setup: /^连接与同步/, disconnect: "断开连接", title: "断开此来源连接？",
      keep: "保留连接", confirm: "确认断开连接", recheck: "重新核对忽略记录" };
  const project = fixture.readState().projects[0];
  const source = fixture.readState().localSources[0];
  const key = { scope: source.scope, tool: source.tool, directory: source.directory };
  const other = { ...key, tool: "claude" };
  const command = async (op, payload) => {
    const res = await page.request.post(fixture.url + "/super-kanban/api/command",
      { headers: { Origin: fixture.url }, data: { op, payload } });
    assert.ok(res.ok(), await res.text()); return (await res.json()).data;
  };
  await command("source.preview", other);
  const read = await command("source.preview", key), nativeId = read.rows[0].nativeId;
  await command("source.apply", { action: "ignore", token: read.token, nativeId });
  const pick = (root, label) => root.getByRole("button", { name: label, exact: true });
  const sourceModal = page.locator(".sk-source-modal");
  const disconnect = pick(sourceModal.locator(".sk-source-conn-card").filter({ hasText: "OpenCode" }), names.disconnect);
  const review = page.getByRole("dialog", { name: names.title, exact: true });
  const keep = pick(review, names.keep), confirm = pick(review, names.confirm);
  const countLabel = n => en ? new RegExp("Ignored entries to remove: " + n) : new RegExp(n + " 条忽略记录");
  const focusIs = locator => locator.evaluate(node => document.activeElement === node);
  const writes = [];
  let race = false;
  const handle = async route => {
    const req = route.request().postDataJSON();
    if (req.op === "source.disconnect") {
      writes.push(req.payload);
      if (race) { race = false; await command("source.restoreIgnored", { ...key, nativeId }); }
    }
    await route.continue();
  };
  const commandPath = "**/super-kanban/api/command";
  await page.route(commandPath, handle);
  try {
    await page.goto(fixture.url + "/?lang=" + language);
    const projectButton = pick(page.locator(".sk-scope-bar"), project.name);
    const selector = page.getByRole("combobox", { name: en ? "Filter by project" : "按项目筛选", exact: true });
    await projectButton.or(selector).first().waitFor();
    if (await projectButton.isVisible()) await projectButton.click(); else await selector.selectOption(project.id);
    await pick(page, names.sessions).first().click();
    await sourceModal.getByRole("button", { name: names.setup }).click();

    await disconnect.click();
    await review.getByText(key.directory, { exact: true }).waitFor();
    await review.getByText(countLabel(1)).waitFor(); assert.ok(await focusIs(keep));
    await page.keyboard.press("Escape");
    await disconnect.waitFor(); assert.ok(await focusIs(disconnect));
    await disconnect.click();
    await page.locator(".sk-source-mask").click({ position: { x: 2, y: 2 } });
    await disconnect.waitFor(); assert.ok(await focusIs(disconnect));
    assert.deepEqual(writes, []); assert.deepEqual(fixture.readState().localSources[0].ignored, [nativeId]);

    await disconnect.click(); race = true;
    const rejected = page.waitForResponse(r => r.url().endsWith("/super-kanban/api/command") && r.status() === 409);
    await confirm.click(); await rejected;
    const recheck = pick(review, names.recheck); await recheck.waitFor();
    assert.equal(await confirm.count(), 0); assert.equal(writes.length, 1);
    assert.equal(fixture.readState().localSources.length, 2);
    await recheck.click(); await review.getByText(countLabel(0)).waitFor();
    assert.ok(await focusIs(keep)); assert.equal(writes.length, 1, "reviewing again does not disconnect");

    // Give the target a linked snapshot after review. It survives; unrelated activity need not invalidate the proof.
    const fresh = await command("source.preview", key);
    const linked = await command("source.apply", { action: "link", token: fresh.token, nativeId, id: "t_delivery" });
    const snapshot = linked.externalRefs;
    await confirm.click();
    await review.waitFor({ state: "hidden" });
    const final = fixture.readState();
    assert.deepEqual(final.localSources.map(s => s.tool), [other.tool]);
    assert.deepEqual(final.tasks.find(t => t.id === "t_delivery").externalRefs, snapshot);
    assert.deepEqual(writes, [{ ...key, expectedIgnored: [nativeId] }, { ...key, expectedIgnored: [] }]);
  } finally { await page.unroute(commandPath, handle); }
}
