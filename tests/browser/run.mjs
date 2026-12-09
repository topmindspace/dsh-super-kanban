import { createRequire } from "node:module";
import { startFixture } from "./fixture.mjs";
import { verifyBoard, verifyFirstUse } from "./workflows.mjs";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");
const engine = process.env.KANBAN_BROWSER_ENGINE === "webkit" ? webkit : chromium;
const browser = await engine.launch(process.env.KANBAN_CHROMIUM_CHANNEL && engine === chromium
  ? { channel: process.env.KANBAN_CHROMIUM_CHANNEL } : {});
try {
  const run = async (options, verify) => {
    const fixture = await startFixture(options);
    try {
      const context = await browser.newContext({ viewport: { width: 1320, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        await verify(page, fixture.url);
      } finally { await context.close(); }
    } finally { await fixture.close(); }
  };
  if (engine === chromium) await run({}, async (page, url) => {
    await page.goto(url);
    await verifyBoard(page);
    console.log("Passed navigation, idea promotion, continuation review, delivery acceptance, session linking and backup recovery.");
  });
  await run({ empty: true }, verifyFirstUse);
  console.log("Passed bilingual onboarding, failed-load recovery and first task creation.");
} finally { await browser.close(); }
