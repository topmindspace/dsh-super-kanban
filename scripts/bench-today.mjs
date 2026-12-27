// Opt-in, offline Chromium measurement. Run after building client.js.
// Exercise React's real input to commit path. Layout, paint and the time
// Playwright spends driving the page are outside the measured interval.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { startFixture } from "../tests/browser/fixture.mjs";
import { seedLargeWorkbench } from "../tests/browser/workbench-scale.mjs";

const { chromium } = createRequire(new URL("../tests/browser/package.json", import.meta.url))("playwright");
const warmup = 3, samples = 20;
const queries = ["资料", "资料 49", "资料 4999", "NoMatch", ""];
const fixture = await startFixture({ prepareState(state) {
  seedLargeWorkbench(state);
  const today = new Date();
  const stamp = days => new Date(today.getFullYear(), today.getMonth(), today.getDate() - days, 0).toISOString();
  state.tasks.forEach((task, i) => Object.assign(task, {
    id: "card-" + i, createdAt: stamp(10), updatedAt: stamp(0), status: i % 3 ? "in_progress" : "done",
    lastActivityAt: Date.parse(stamp(i % 7)), notes: "Synthetic planning checklist. ".repeat(5),
    history: [1, 3, 5].map(offset => ({ kind: "edit", by: "user", at: stamp((i + offset) % 7) })),
  }));
} });
let browser;
try {
  browser = await chromium.launch({ channel: process.env.KANBAN_CHROMIUM_CHANNEL || undefined });
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  await page.addInitScript(() => localStorage.setItem("dsh-super-kanban:view:page", "today"));
  await page.goto(fixture.url + "/?lang=zh");
  await page.locator(".sk-today-group .sk-today-row").first().waitFor();
  const rows = await page.evaluate(async ({ queries, rounds }) => {
    const field = document.querySelector(".sk-search-v3 input");
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    const rows = [];
    for (let i = 0; i < rounds; i++) {
      for (const query of queries) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        const start = performance.now();
        set.call(field, query);
        field.dispatchEvent(new Event("input", { bubbles: true }));
        await Promise.resolve();
        const ms = performance.now() - start;
        const count = Number(document.querySelector(".sk-header-main").textContent.match(/\d+/)?.[0]);
        rows.push({ ms, count, summary: document.querySelector(".sk-brief>summary").textContent });
      }
    }
    return rows;
  }, { queries, rounds: warmup + samples });
  const expected = rows.slice(0, queries.length).map(row => row.summary);
  assert.deepEqual(expected.map(summary => summary.match(/\d+/)?.[0] || ""), ["2855", "143", "1", "", "2858"]);
  for (const [i, row] of rows.entries()) {
    assert.equal(row.count, [4996, 248, 1, 0, 3333][i % queries.length]);
    assert.equal(row.summary, expected[i % queries.length]);
  }
  const timed = rows.slice(warmup * queries.length);
  const stats = times => {
    times.sort((a, b) => a - b);
    const percentile = p => Number(times[Math.ceil(p * times.length) - 1].toFixed(2));
    return { p50: percentile(0.5), p95: percentile(0.95) };
  };
  console.log(JSON.stringify({ node: process.version, chromium: browser.version(), warmup, samples,
    cards: 5000, projects: 200, queries, expected,
    cycleMs: stats(Array.from({ length: samples }, (_, i) => timed.slice(i * queries.length, (i + 1) * queries.length)
      .reduce((sum, row) => sum + row.ms, 0))), inputMs: stats(timed.map(row => row.ms)) }));
} finally {
  try { await browser?.close(); } finally { await fixture.close(); }
}
