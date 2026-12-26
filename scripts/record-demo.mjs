// Local only. The CLI builds both boards in temporary homes, never an installed profile.
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openBoards } from "./demo/hosts.mjs";
import { record } from "./demo/scenes.mjs";
import { compose } from "./demo/compose.mjs";
const { chromium } = createRequire(new URL("../tests/browser/package.json", import.meta.url))("playwright");
const dir = mkdtempSync(join(tmpdir(), "sk-capture-"));
let browser;
try {
  browser = await chromium.launch({ channel: process.env.KANBAN_CHROMIUM_CHANNEL || undefined });
  const hosts = await openBoards();
  let takes;
  try { takes = await record(browser, hosts.urls, dir); }
  finally { await hosts.close(); }
  await compose(browser, dir, takes);
} finally {
  try { await browser?.close(); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}
