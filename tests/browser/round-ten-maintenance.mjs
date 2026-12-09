import assert from "node:assert/strict";

export async function verifyIgnoredSessionPages(page, fixture) {
  const api = fixture.url + "/super-kanban/api/";
  const mk = i => "9a8b7c6d-0000-4000-8000-" + String(i).padStart(12, "0");
  const get = async path => (await page.request.get(api + path)).json();
  const cmd = async (op, payload) => {
    const r = await page.request.post(api + "command", { headers: { Origin: fixture.url }, data: { op, payload } });
    assert.equal(r.status(), 200); return (await r.json()).data;
  };
  const backup = await get("export");
  backup.state.ignoredSessions = Array.from({ length: 12_000 }, (_, i) => mk(i));
  const ok = await cmd("backup.preview", { backup });
  await cmd("backup.restore", { backup, ...ok });
  const compact = page.waitForResponse(r => {
    const u = new URL(r.url()); return u.pathname.endsWith("/api/state") && u.searchParams.get("maintenance") === "summary";
  });
  await page.goto(fixture.url);
  const compactBody = await (await compact).json();
  assert.equal(compactBody.maintenance.ignoredSessionCount, 12_000);
  assert.ok(!("ignoredSessions" in compactBody.maintenance));
  await page.getByRole("button", { name: "更多看板操作" }).click();
  await page.getByRole("menuitem", { name: "维护与备份" }).click();
  const region = page.getByRole("region", { name: "忽略的会话" });
  const rows = region.locator(".sk-management-row");
  await region.getByText(mk(11999), { exact: true }).waitFor();
  assert.equal(await rows.count(), 50);
  assert.equal(await region.getByRole("button", { name: "恢复扫描", exact: true }).count(), 50);
  assert.ok(await region.locator("*").count() < 400);
  await region.getByRole("button", { name: "忽略的会话下一页" }).click();
  await region.getByText(mk(11949), { exact: true }).waitFor();
  assert.equal(await rows.count(), 50);
  const search = region.getByRole("searchbox", { name: "搜索会话" });
  // The old page cannot restore an unrelated ID while the last row is being found.
  const pattern = "**/super-kanban/api/maintenance/ignored-sessions?*";
  let fail = true;
  const fault = route => {
    if (fail && new URL(route.request().url()).searchParams.get("q") === mk(0)) {
      fail = false; return route.fulfill({ status: 503, json: { ok: false, message: "fixture request interrupted" } });
    }
    return route.continue();
  };
  await page.route(pattern, fault);
  try {
    await search.fill(mk(0));
    await region.getByRole("alert").waitFor();
    assert.equal(await region.getByRole("button", { name: "恢复扫描", exact: true }).count(), 0);
    await region.getByRole("button", { name: "重试" }).click();
    await region.getByText(mk(0), { exact: true }).waitFor();
    assert.equal(await rows.count(), 1);
    await region.getByRole("button", { name: "恢复扫描", exact: true }).click();
    await region.getByText("没有匹配的会话", { exact: true }).waitFor();
    const exported = (await get("export")).state.ignoredSessions;
    assert.equal(exported.length, 11999);
    assert.ok(!exported.includes(mk(0))); assert.ok(exported.includes(mk(1)));
    await region.getByRole("button", { name: "清除搜索" }).click();
    await region.getByText(mk(11999), { exact: true }).waitFor();
    assert.equal(await rows.count(), 50);
    assert.equal(await region.getByRole("heading").innerText(), "忽略的会话 (11999)");
  } finally { await page.unroute(pattern, fault); }
}
