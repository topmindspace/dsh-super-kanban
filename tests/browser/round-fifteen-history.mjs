import assert from "node:assert/strict";
import { awaitDone } from "./round-fourteen-scan-failure.mjs";

// A scan can finish while the maintenance view is open in another client.
export async function verifyMaintenanceHistoryRefresh(page, fixture) {
  const endpoint = fixture.url + "/super-kanban/api/command";
  async function start() {
    const response = await page.request.post(endpoint, { headers: { Origin: fixture.url }, data: { op: "scan.start", payload: { mode: "incremental" } } });
    assert.ok(response.ok(), await response.text());
    return (await response.json()).data.startedAt;
  }
  const first = await start(); await awaitDone(fixture, first);
  await page.goto(fixture.url);
  await page.getByRole("button", { name: "更多看板操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "维护与备份", exact: true }).click();
  await page.getByText("最近扫描记录", { exact: true }).click();
  const history = page.locator("details").filter({ has: page.getByText("最近扫描记录", { exact: true }) });
  const rows = history.locator(".sk-management-row");
  await rows.first().waitFor();
  assert.equal(await rows.count(), 1);
  const second = await start(); await awaitDone(fixture, second);
  assert.notEqual(first, second);
  try { await rows.nth(1).waitFor({timeout: 4200}); }
  catch { assert.fail("open maintenance history did not add the newly completed scan"); }
  const isDetail = res => res.url() === endpoint && res.request().postDataJSON()?.op === "scan.details";
  const [detail] = await Promise.all([page.waitForResponse(isDetail), rows.first().getByRole("button", { name: "查看明细", exact: true }).click()]);
  assert.equal(detail.request().postDataJSON().payload.startedAt, second);
  assert.ok(detail.ok());
}
