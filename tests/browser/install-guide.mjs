import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ROOT, miniMaxPublicVersion } from "../../scripts/check-docs.mjs";

export async function verifyInstallGuide(page, url) {
  const docs = new URL("../../docs/", import.meta.url);
  const index = JSON.parse(readFileSync(new URL("index.json", docs)));
  const plugin = index.plugins.find(p => p.name === "dsh-super-kanban");
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async text => { window.copied = text; } },
  }));
  // Exercise the public page locally, with no external traffic or media playback.
  let attempts = 0;
  const pending = Promise.withResolvers();
  await page.route("**/*", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/index.json") {
      attempts++;
      if (attempts === 1) return pending.promise.then(() => route.fulfill({ status: 503 }));
      if (attempts === 2) return route.fulfill({ json: {} });
      return route.fulfill({ json: index });
    }
    if (path === "/index.html") return route.fulfill({
      contentType: "text/html", body: readFileSync(new URL("index.html", docs)),
    });
    return route.abort();
  });
  await page.goto(new URL("/index.html#install", url).href);
  const copy = async (name, expected) => {
    await page.getByRole("button", { name, exact: true }).click();
    assert.equal(await page.evaluate(() => window.copied), expected);
  };
  const pinned = plugin.name + "@" + plugin.versions[0].version;
  const copyName = page.getByRole("button", { name: "复制包名", exact: true });
  const retry = page.getByRole("button", { name: "重新获取版本", exact: true });
  try {
    assert.ok(await copyName.isDisabled());
    assert.equal(await page.evaluate(() => window.copied), undefined);
  } finally { pending.resolve(); }
  await retry.waitFor();
  assert.ok(await copyName.isDisabled());
  await retry.click();
  await page.waitForFunction(() => document.querySelector("[data-copy='复制包名'] [role=status]")?.textContent.includes("无效"));
  assert.ok(await copyName.isDisabled());
  await retry.click();
  await page.locator("#install [data-copy='复制包名'] code").filter({ hasText: pinned }).waitFor({ timeout: 3000 });
  await copy("复制包名", pinned);
  const repository = "https://github.com/topmindspace/dsh-super-kanban";
  const mini = JSON.parse(readFileSync(new URL("../platform/minimax/.minimax-plugin/plugin.json", docs)));
  const source = repository + "/tree/minimax-dist/" + mini.name;
  const link = name => page.getByRole("link", { name, exact: true });
  assert.match(await page.locator("#install").textContent(), /轻应用 →「创建」旁的下拉箭头 → 从 Git 仓库导入/);
  assert.equal(await link("查看成品目录").getAttribute("href"), source);
  assert.equal(await link("下载 ZIP").getAttribute("href"),
    repository + "/releases/download/minimax-v" + miniMaxPublicVersion(ROOT, mini.version) + "/" + mini.name + ".zip");
  await copy("复制导入链接", source);
  await page.locator("#agent-install summary").click();
  const request = await page.locator("#agent-install code").textContent();
  assert.ok(request.includes(repository));
  assert.match(request, /备份.*确认/);
  await copy("复制安装请求", request);
  await page.getByRole("link", { name: "兼容范围" }).click();
  await page.locator("#dsh-market[open]").waitFor();
  await page.locator("#dsh-market summary").click();
  await page.getByRole("link", { name: "兼容范围" }).click();
  assert.ok(await page.locator("#dsh-market").evaluate(el => el.open), "a repeated hash must reopen the details");
  assert.equal(await page.locator("#dsh-range").textContent(), plugin.versions[0].engines.dsh);
  await copy("复制索引地址", "https://topmindspace.github.io/dsh-super-kanban/index.json");
  await page.setViewportSize({ width: 320, height: 720 });
  await copy("复制三项任务（河畔夜市）", "核对公众号长文\n验收小红书图文\n精剪 B 站短片");
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error("Denied"); }; });
  await page.getByRole("button", { name: "复制导入链接" }).click();
  assert.equal(await page.evaluate(() => window.getSelection().toString()), source);
  await page.getByRole("button", { name: "复制剪辑反馈" }).click();
  await page.locator("[data-reply]").getByText("已选中，请手动复制").waitFor();
  assert.match(await page.evaluate(() => window.getSelection().toString()), /把开场压到 3 秒/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  assert.deepEqual(errors, []);
}
