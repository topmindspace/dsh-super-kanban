import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

export async function verifyDeliveryDecisions(page, fixture, language) {
  const command = async (op, payload) => {
    const res = await page.request.post(fixture.url + "/super-kanban/api/command", {
      headers: { Origin: fixture.url }, data: { op, payload },
    });
    assert.ok(res.ok(), op + " " + res.status());
    return (await res.json()).data;
  };
  const task = await command("task.create", { title: "Release copy", status: "backlog",
    acceptanceCriteria: "Check the copy", reportedFiles: ["report.pdf"] });
  const base = { id: task.id, expectedCreatedAt: task.createdAt, key: JSON.stringify(["reported", "report.pdf"]) };
  const first = await command("task.delivery", { ...base, expectedUpdatedAt: task.updatedAt, versionId: null, action: "register", note: "Draft" });
  const revised = await command("task.delivery", { ...base, expectedUpdatedAt: first.updatedAt,
    versionId: first.deliverySeries[0].versions[0].id, action: "revise", note: "Correct the caption" });
  const read = () => fixture.readState().tasks.find(t => t.id === task.id);
  if (language === "en") await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(fixture.url + "/?lang=" + language);
  const card = page.locator(".sk-card").filter({ hasText: task.title });
  const review = page.locator(".sk-delivery-review");
  await card.locator(".sk-card-accept button").click();
  await review.getByText("Correct the caption", { exact: false }).first().waitFor();
  await page.keyboard.press("Escape");
  await review.waitFor({ state: "hidden" });
  assert.equal(read().updatedAt, revised.updatedAt);
  await card.locator(".sk-card-open").click();
  const actions = page.locator(".sk-drawer .sk-version-actions");
  const accept = actions.getByRole("button", { name: language === "en" ? "Accept task only" : "仅验收整项", exact: true });
  assert.ok(await accept.isDisabled());
  await actions.getByRole("checkbox").check();
  const accepted = page.waitForResponse(r => r.url().endsWith("/api/command") && r.request().postDataJSON().op === "task.accept");
  await accept.click();
  assert.ok((await accepted).ok());
  assert.equal(read().status, "done");
  assert.deepEqual(read().deliverySeries, revised.deliverySeries);
  // The POST can finish before the board refresh. Opening the delivery
  // against the old revision would correctly invalidate it on refresh.
  await page.locator(".sk-drawer .sk-acceptance-summary.is-accepted").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".sk-drawer").waitFor({ state: "hidden" });
  await page.locator('[data-sk-view="today"]').click();
  const outstanding = page.locator(".sk-today-versions .sk-today-row").filter({ hasText: "report.pdf" });
  await outstanding.waitFor();
  assert.equal(await page.locator(".sk-today-empty").count(), 0);
  await outstanding.click();
  await review.locator("header").getByText(language === "en" ? en["整项已验收"] : "整项已验收").waitFor();
  await review.getByText("Correct the caption", { exact: false }).first().waitFor();
  assert.deepEqual(read().deliverySeries, revised.deliverySeries);
  const action = zh => review.getByRole("button", { name: language === "en" ? en[zh] : zh, exact:true });
  await action("登记新版本").click();
  await review.getByRole("textbox").fill("Corrected caption");
  await action("登记版本").click();
  await action("验收此版本").dblclick();
  await action("确认通过").waitFor();
  assert.ok(!read().deliverySeries[0].versions[1].decision);
  await page.waitForFunction(() => document.activeElement?.matches(".sk-delivery-review textarea"));
  await action("确认通过").click();
  await review.locator('[data-version="2"] .sk-version-verdict').waitFor();
  await review.locator('[data-version="1"]').getByText("Correct the caption").waitFor();
  await action("关闭").click();
  await page.locator(".sk-today-empty").waitFor();
  await page.waitForFunction(() => document.activeElement?.matches('[data-sk-view="today"]'));
  assert.equal(await page.locator(".sk-today-versions").count(), 0);
  assert.deepEqual(read().deliverySeries[0].versions.map(v => v.decision), ["revise", "accepted"]);
  assert.equal(read().status, "done");
}
