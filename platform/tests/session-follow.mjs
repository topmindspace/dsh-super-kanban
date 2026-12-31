import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { packagedHost } from "./packaged-host.mjs";

// The desktop contract is synthetic. The packaged board, API, storage and
// recovery from an unmounted page are real. No test chat is in list().
export async function verifyAutomaticChecks(browser, home) {
  const host = await packagedHost(await mkdtemp(join(home, "follow-")));
  const page = await browser.newPage({ locale: "zh-CN", extraHTTPHeaders: host.headers });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", err => errors.push(err.message));
  const button = name => page.getByRole("button", { name, exact: true });
  const inbox = page.locator(".sk-session-inbox");
  const calls = () => page.evaluate(() => window.events);
  const state = () => page.evaluate(async () => (await fetch("/super-kanban/api/state")).json());
  const follow = action => page.waitForResponse(res => res.url().endsWith("/api/session-follow") &&
    res.request().postDataJSON().action === action);
  try {
    await page.addInitScript(() => {
      const events = window.events = [];
      const scenario = location.search;
      window.miniapp = { session: {
        async list() { events.push("list"); return { sessions: [] }; },
        async get(id) {
          events.push(id ?? "current");
          if (scenario === "?denied") throw { code: "PERMISSION_DENIED" };
          if (scenario === "?late") await new Promise(resolve => { window.deliver = resolve; });
          return { title: "印刷样张", sessionId: "fixture-outside-list", status: "idle",
            updatedAtMs: scenario ? 1900000005000 : 1900000000000,
            lastAssistantText: scenario ? "进展：已完成线下打样" : "进展：已确定主色调" };
        },
      } };
    });
    await page.goto(host.url);
    await button("会话收件箱").click();
    assert.deepEqual(await calls(), []);
    await button("提取当前会话").click();
    const opt = inbox.getByRole("checkbox", { name: "保存后自动补查此会话" });
    assert.equal(await opt.isChecked(), false);
    await opt.check();
    const [added] = await Promise.all([follow("add"), button("创建任务").click()]);
    assert.equal(added.status(), 200);
    await inbox.waitFor({ state: "hidden" });
    const original = (await state()).tasks;
    assert.equal(original.length, 1);
    assert.doesNotMatch(JSON.stringify(original), /fixture-outside-list/);
    await page.goto(host.url + "?next");
    await page.waitForFunction(() => window.events?.length);
    await button("会话收件箱").click();
    await inbox.getByRole("button", { name: /印刷样张.*有新进展/ }).waitFor();
    assert.deepEqual(await calls(), ["fixture-outside-list"]);
    assert.deepEqual((await state()).tasks, original);
    await inbox.locator("summary").filter({ hasText: "自动补查" }).click();
    await button("立即补查").click();
    await page.waitForFunction(() => window.events.length === 2);
    await inbox.getByText("已核对 1 个关联会话 · 1 个有更新", { exact: true }).waitFor();
    assert.equal(await inbox.locator(".sk-inbox-item").count(), 1);
    await page.goto(host.url + "?late");
    await page.waitForFunction(() => !!window.deliver);
    await button("会话收件箱").click();
    await inbox.locator("summary").filter({ hasText: "自动补查" }).click();
    await Promise.all([follow("remove"), button("停止补查").click()]);
    await page.evaluate(() => window.deliver());
    await inbox.locator("summary").filter({ hasText: "自动补查" }).waitFor({ state: "hidden" });
    assert.equal(await inbox.locator(".sk-inbox-item").count(), 0);
    await page.goto(host.url);
    await button("会话收件箱").click();
    await button("提取当前会话").click();
    await Promise.all([follow("add"), button("开启自动补查").click()]);
    await button("停止补查").waitFor();
    const [cleared] = await Promise.all([follow("clear"), page.goto(host.url + "?denied")]);
    assert.ok(cleared.ok());
    const [check] = await Promise.all([follow("list"), page.goto(host.url + "?again")]);
    assert.deepEqual((await check.json()).rows, []);
    await button("会话收件箱").click();
    assert.deepEqual(await calls(), []);
    assert.deepEqual((await state()).tasks, original);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    await host.dispose();
  }
}
