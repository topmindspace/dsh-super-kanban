import assert from "node:assert/strict";

const button = (root, name) => root.getByRole("button", { name, exact: true });

// Real stored files and citations, not intercepted UI responses. A restore is confined to startFixture's temp board.
export async function verifyEvidenceAndArtifactTrail(page, fixture) {
  const state = fixture.readState();
  const pick = id => state.tasks.find(t => t.id === id);
  assert.equal(state.tasks.length, 56);
  for (const a of pick("art-050").artifacts) {
    a.name = a.name.replace(/\.md$/i, ".txt");
    a.path = a.path.replace(/\.md$/i, ".txt");
  }
  pick("art-051").artifacts = [];
  const lines = "第一项：完成\n第二项：完成\n第三项：完成\n第四项：验收失败";
  const wrap = "窄屏检查文字".repeat(16), brief = "原文简短";
  const ts = Date.now();
  // A restored card can only be reanalyzed when a native DSH source is actually attached.
  pick("art-055").primarySessionId = "synthetic-artifact-session";
  pick("art-055").sessions = [{ id: "synthetic-artifact-session", title: "Synthetic artifact session" }];
  pick("art-055").evidence = [lines, wrap, brief].map((text, i) => ({
    kind: "assistant", seq: 31 + i, time: ts + i, text, quote: text,
  }));
  const command = async (op, payload) => {
    const res = await page.request.post(fixture.url + "/super-kanban/api/command", {
      headers: { Origin: fixture.url }, data: { op, payload },
    });
    assert.ok(res.ok(), await res.text());
    return (await res.json()).data;
  };
  const preview = await command("backup.preview", { backup: { state } });
  await command("backup.restore", { backup: { state }, expectedSavedAt: preview.expectedSavedAt, backupHash: preview.backupHash });
  const setArchive = async (id, archived) => {
    const task = fixture.readState().tasks.find(t => t.id === id);
    await command("task.archive", { id, archived, expectedUpdatedAt: task.updatedAt });
  };
  const analysisPosts = [];
  const collect = request => {
    if (request.method() === "POST" && request.url().endsWith("/super-kanban/api/command") &&
      request.postDataJSON()?.op === "task.analyze") analysisPosts.push(request.postDataJSON().payload.id);
  };
  page.on("request", collect);
  try {
    await page.setViewportSize({ width: 1320, height: 870 });
    await page.goto(fixture.url);
    await page.locator("[data-sk-board-views] select").selectOption("artifacts");
    const types = page.getByRole("group", { name: "文件类型", exact: true });
    await button(types, ".md（216）").click();
    const rows = page.locator(".sk-artifact-row");
    await rows.nth(49).getByText("sample-049-00.md", { exact: true }).waitFor();
    await button(rows.nth(49), "来源任务").click();
    const drawer = page.locator(".sk-drawer");
    const at = n => drawer.getByRole("heading", { name: "Artifact sample " + n, exact: true }).waitFor();
    const next = button(drawer, "下一项任务"), back = button(drawer, "上一项任务");
    await at("049");
    // The next result is on page 2. Skip both the .txt-only card and the card with no files.
    await next.click(); await at("052");
    await setArchive("art-053", true);
    await button(types, ".md（212）").waitFor();
    await at("052"); await next.click(); await at("054");
    await back.click(); await at("052");
    await next.click(); await at("054");
    await next.click(); await at("055");
    assert.ok(await next.isDisabled(), "repeated files must not turn into repeated task stops");

    const evidence = drawer.getByRole("button", { name: /活动与证据/ });
    await evidence.click();
    const quote = text => drawer.locator(".sk-ev").filter({ has: page.getByText(text, { exact: true }) });
    const fixed = quote(lines), variable = quote(wrap);
    const toggle = row => row.locator(".sk-ev-more");
    for (const width of [1320, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await toggle(fixed).waitFor();
      assert.equal(await toggle(fixed).getAttribute("aria-expanded"), "false");
      const para = fixed.locator("p");
      assert.equal(await toggle(fixed).getAttribute("aria-controls"), await para.getAttribute("id"));
      assert.ok(await para.evaluate(el => el.scrollHeight > el.clientHeight + 1));
      await toggle(fixed).focus(); await page.keyboard.press("Enter");
      await fixed.locator('button[aria-expanded="true"]').waitFor();
      assert.equal(await para.textContent(), lines);
      assert.ok(await para.evaluate(el => el.scrollHeight <= el.clientHeight + 1), "the fourth result must be fully readable");
      await toggle(fixed).press("Space");
      await fixed.locator('button[aria-expanded="false"]').waitFor();
      assert.equal(await toggle(quote(brief)).count(), 0, "a fitting citation needs no disclosure");
      if (width === 1320) assert.equal(await toggle(variable).count(), 0);
      else await toggle(variable).waitFor(); // same 96 characters now wrap to > 3 lines
    }
    await page.setViewportSize({ width: 1320, height: 800 });
    await toggle(variable).waitFor({ state: "hidden" });
    await at("055");

    await setArchive("art-055", true);
    await button(types, ".md（208）").waitFor();
    await at("055"); // stale context can be read, but it must not select a different task
    assert.equal(await drawer.locator(".sk-drawer-pager button:enabled").count(), 0);
    await button(drawer, "更多任务操作").click();
    const menu = page.getByRole("menu", { name: "更多任务操作", exact: true });
    const analyze = menu.getByRole("menuitem", { name: "重新分析", exact: true });
    await analyze.waitFor(); assert.ok(await analyze.isDisabled());
    assert.ok(await menu.getByRole("menuitem", { name: "恢复任务", exact: true }).isEnabled());
    await analyze.evaluate(node => node.click());
    assert.deepEqual(analysisPosts, []);
    await menu.getByRole("menuitem", { name: "恢复任务", exact: true }).click();
    await button(types, ".md（212）").waitFor();
    await button(drawer, "更多任务操作").click();
    await menu.getByRole("menuitem", { name: "归档任务", exact: true }).waitFor();
    assert.ok(await analyze.isEnabled(), "explicit restoration re-enables analysis");
    await page.keyboard.press("Escape");
    await button(drawer, "关闭任务详情").click();
    // The initial deliverables page and its file type survive the entire inspection.
    await page.getByRole("navigation", { name: "交付文件分页" }).getByText("1–50 / 212", { exact: true }).waitFor();
    assert.equal(await button(types, ".md（212）").getAttribute("aria-pressed"), "true");
  } finally { page.off("request", collect); }
}
