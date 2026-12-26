import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const source = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const theme = readFileSync(new URL("../../platform/web/index.html", import.meta.url), "utf8")
  .match(/<style>([\s\S]*?)<\/style>/)[1];

export async function verifyAccessibility(page, url) {
  const issues = [];
  const audit = async stage => {
    await page.waitForFunction(() => {
      const drawer = document.querySelector(".sk-drawer");
      return !drawer || getComputedStyle(drawer).opacity === "1";
    });
    const findings = await page.evaluate(async () => {
      // Wait for the drawer's opening transition before sampling its colors.
      await Promise.allSettled(document.getAnimations().filter(item => item.effect?.getTiming().iterations !== Infinity)
        .map(item => item.finished));
      const result = await window.axe.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      });
      return result.violations.map(rule => ({
        rule: rule.id, count: rule.nodes.length, samples: rule.nodes.slice(0, 5)
          .map(node => [node.target.join(" "), node.failureSummary]),
      }));
    });
    if (findings.length) issues.push({ stage, findings });
  };
  // Match a dark initial shell. Applying the theme after mount audits mixed
  // transition colors, especially with inherited properties in WebKit.
  await page.route(url + "/?lang=en", async route => {
    const response = await route.fetch();
    const body = (await response.text()).replace('<html lang="en">', '<html lang="en" data-theme="dark">')
      .replace("<title>", "<style>" + theme + "</style><title>");
    await route.fulfill({ response, body });
  });
  for (const en of [false, true]) {
    const width = en ? 320 : 1280, label = en ? "narrow English dark" : "desktop Chinese light";
    await page.setViewportSize({ width, height: 850 });
    await page.goto(url + (en ? "/?lang=en" : "/"));
    const board = page.locator('.sk-page[data-root-width="' + width + '"]');
    const card = board.locator(".sk-card-open").first();
    await card.waitFor();
    await page.addScriptTag({ path: source });
    if (en) assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
    await audit(label + " board");
    await card.click();
    const drawer = page.locator(".sk-drawer");
    await drawer.waitFor();
    await audit(label + " details");
    await drawer.getByRole("button", { name: en ? "Edit" : "编辑", exact: true }).click();
    await drawer.locator("[data-planning-field=title]").waitFor();
    await audit(label + " editing");
  }
  assert.equal(issues.length, 0, JSON.stringify(issues, null, 2));
}
