import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Test the shipped stylesheet in the browser. The dark theme is loaded once
// using MiniMax's root selector and once using the DSH body selector.
const shell = readFileSync(new URL("../../platform/web/index.html", import.meta.url), "utf8");
const theme = shell.match(/<style>([\s\S]*?)<\/style>/)[1];

export async function verifyThemeContrast(page, url) {
  await page.goto(url);
  await page.locator(".sk-card-open").first().waitFor();
  const results = await page.evaluate(theme => {
    const style = document.createElement("style");
    document.head.append(style);
    const board = document.querySelector(".sk-page");
    const luminance = rgb => {
      const values = rgb.match(/\d+/g).map(v => Number(v) / 255);
      if (values.length !== 3) throw new Error("Expected an opaque sRGB color, received " + rgb);
      const [r, g, b] = values.map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (className, parent = "") => {
      // Use the actual component selectors without needing a live approval,
      // accepting a task, or creating throwaway user-visible records.
      const holder = document.createElement("div"), item = document.createElement("span");
      holder.className = parent;
      item.className = className;
      holder.append(item);
      board.append(holder);
      const css = getComputedStyle(item);
      const bgColor = css.backgroundColor === "rgba(0, 0, 0, 0)" ? getComputedStyle(board).backgroundColor : css.backgroundColor;
      const fg = luminance(css.color), bg = luminance(bgColor);
      if (className === "sk-status-tab-count" && css.opacity !== "1") throw new Error("Unexpected faded status count");
      holder.remove();
      return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
    };
    const measure = () => ({
      badge: contrast("sk-float-count"), approval: contrast("sk-float-count is-approval"),
      pin: contrast("sk-pin-check is-floating"), idea: contrast("sk-idea-check-mark", "sk-idea-row is-done"),
      subtask: contrast("sk-subtask-box", "sk-subtask done"), primary: contrast("sk-btn primary"),
      notice: contrast("sk-toast"), error: contrast("sk-toast error"),
      count: contrast("sk-status-tab-count", "sk-status-tab"), add: contrast("sk-narrow-add"),
    });
    const dshLight = measure();
    style.textContent = theme.replace(":root[data-theme=dark]", "body[data-ds-dark-theme]");
    document.body.setAttribute("data-ds-dark-theme", "");
    const dshDark = measure();
    style.textContent = style.textContent.replace(/--dsw-alias-state-[^;]+;/g, "");
    const dshPartialDark = measure();
    document.body.removeAttribute("data-ds-dark-theme");
    style.textContent = theme;
    const miniLight = measure();
    document.documentElement.dataset.theme = "dark";
    const miniDark = measure();
    style.remove();
    delete document.documentElement.dataset.theme;
    return { dshLight, dshDark, dshPartialDark, miniLight, miniDark };
  }, theme);
  for (const [name, controls] of Object.entries(results)) {
    for (const [control, ratio] of Object.entries(controls)) {
      assert.ok(ratio >= 4.5, name + " " + control + " contrast " + ratio.toFixed(2));
    }
  }
  return results;
}
