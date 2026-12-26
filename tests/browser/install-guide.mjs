import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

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
  await page.route("**/*", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/index.json") return route.fulfill({ json: index });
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
  await copy("复制包名", plugin.name);
  await page.getByRole("link", { name: "兼容范围" }).click();
  await page.locator("#dsh-market[open]").waitFor();
  await page.locator("#dsh-market summary").click();
  await page.getByRole("link", { name: "兼容范围" }).click();
  assert.ok(await page.locator("#dsh-market").evaluate(el => el.open), "a repeated hash must reopen the details");
  assert.equal(await page.locator("#dsh-range").textContent(), plugin.versions[0].engines.dsh);
  await copy("复制索引地址", "https://topmindspace.github.io/dsh-super-kanban/index.json");
  await page.setViewportSize({ width: 320, height: 720 });
  await copy("复制河畔夜市的三项任务", "核对公众号长文\n验收小红书图文\n精剪 B 站短片");
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error("Denied"); }; });
  await page.getByRole("button", { name: "复制剪辑反馈" }).click();
  await page.getByText("已选中，请手动复制").waitFor();
  assert.match(await page.evaluate(() => window.getSelection().toString()), /把开场压到 3 秒/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  assert.deepEqual(errors, []);
}
