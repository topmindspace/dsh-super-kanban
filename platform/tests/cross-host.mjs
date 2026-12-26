// Exercise the two real HTTP services without touching an installed profile.
// Run this entry as its own process because the exchange is scoped to the OS home.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startFixture } from "../../tests/browser/fixture.mjs";
import { verifyDailyWork } from "../../tests/browser/daily-work.mjs";
import { verifySyncTransfer } from "../../tests/browser/sync-transfer.mjs";
import { verifyPairedSync } from "../../tests/browser/paired-sync.mjs";
import { packagedHost } from "./packaged-host.mjs";

const { chromium } = createRequire(new URL("../../tests/browser/package.json", import.meta.url))("playwright");
const home = resolve(await mkdtemp(join(tmpdir(), "sk-cross-host-")));
const profile = process.platform === "win32" ? "USERPROFILE" : "HOME";
const original = process.env[profile];
let browser, dsh, mini;
try {
  browser = await chromium.launch({ channel: process.env.KANBAN_CHROMIUM_CHANNEL || undefined });
  process.env[profile] = home;
  assert.ok(resolve(homedir()) === home, "Exchange requires a temporary home");
  dsh = await startFixture({ empty: true });
  mini = await packagedHost(home);
  const errors = [];
  async function open(url, width) {
    const page = await browser.newPage({ viewport: { width, height: 800 }, locale: "zh-CN",
      extraHTTPHeaders: url === mini.url ? mini.headers : undefined });
    page.setDefaultTimeout(8000);
    page.on("pageerror", e => errors.push(e.name));
    await page.goto(url + "/?lang=zh");
    await page.getByRole("button", { name: "更多看板操作" }).click();
    await page.getByRole("menuitem", { name: "维护与备份" }).click();
    const request = async (path, data) => {
      const endpoint = url + "/super-kanban/api/" + path;
      const response = data === undefined ? await page.request.get(endpoint)
        : await page.request.post(endpoint, { headers: { Origin: url }, data });
      return response.json();
    };
    return { page, request };
  }
  const work = await browser.newPage({ locale: "zh-CN" });
  work.setDefaultTimeout(8000);
  work.on("pageerror", e => errors.push(e.name));
  const accepted = await verifyDailyWork(work, dsh, "zh");
  await work.close();
  const left = await open(dsh.url, 1180), right = await open(mini.url, 360);
  const hosts = { page: left.page, pane: right.page, api: left.request, call: right.request };
  // Only real writes carry the portable identity, revision and provenance fields.
  for (let i = 0; i < 8; i++) {
    const reply = await hosts.api("command", { op: "task.create", payload: { title: "Sample " + i, status: "backlog" } });
    assert.ok(reply.ok);
  }
  assert.ok((await verifySyncTransfer(hosts)).roundTrip);
  console.log("Passed encrypted and incremental cross-host exchange with conflict review.");
  const received = (await hosts.call("export")).state;
  const copies = received.tasks.filter(item => item.id === accepted.id || item.title === accepted.title);
  assert.equal(copies.length, 1, "Sync must not duplicate the task created from a chat");
  const [copy] = copies;
  for (const field of ["id", "title", "projectId", "status", "acceptanceCriteria", "completionBasis", "acceptedAt"])
    assert.equal(copy[field], accepted[field], "Imported task diverged on " + field);
  assert.ok(copy.acceptedAt);
  assert.equal(received.projects.find(item => item.id === copy.projectId).name, "网站改版");
  assert.equal(copy.sessions?.length || 0, 0);
  assert.ok(!copy.captureKey && !copy.primarySessionId);
  assert.doesNotMatch(JSON.stringify(copy), /Only in the conversation|Review desktop toolbar|inbox-example/);
  console.log("Passed same-card project, receipt and private session boundary after cross-host transfer.");
  assert.ok((await verifyPairedSync(hosts)).disconnected);
  assert.deepEqual(errors, []);
  console.log("Passed automatic delivery, pause, divergent edits, review and disconnection.");
} finally {
  try {
    await browser?.close();
    await Promise.all([dsh?.close(), mini?.dispose()]);
  } finally {
    if (original === undefined) delete process.env[profile];
    else process.env[profile] = original;
    await rm(home, { recursive: true, force: true });
  }
}
