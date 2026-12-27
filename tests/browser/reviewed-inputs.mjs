import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import en from "../../locales/en.mjs";

// Chromium exposes a partially edited date as "" + badInput. Other date
// widgets may not support editing a single segment with the keyboard.
export async function verifyIncompleteDate(page, field, submit) {
  if (page.context().browser()?.browserType().name() !== "chromium") return;
  const before = await field.inputValue();
  if (!before) await field.fill("2031-02-03");
  await field.press("Backspace");
  assert.deepEqual(await field.evaluate(input => [input.value, input.validity.badInput]), ["", true]);
  await submit();
  assert.ok(await field.evaluate(input => input === document.activeElement && input.validity.badInput));
  await field.fill(before || "2031-02-03");
  if (!before) await field.fill("");
}

export function translatedCard(state) {
  Object.assign(state.tasks[0], {
    notes: "原始备注", dueDate: "2030-12-23",
    issues: [{ text: "Check", severity: "low" }, { text: "需要核对", severity: "high" }],
  });
}

export async function verifyReviewedInputs(page, url, fixture) {
  await writeFile(join(fixture.temporaryHome, "storages", "super-kanban", "translations.en.json"),
    JSON.stringify({ "原始备注": "Initial note", "需要核对": "Check", Check: "Double check" }));
  await page.goto(url + "/?lang=en");
  await page.locator('article[data-task-id="t_delivery"] .sk-card-open').click();
  const drawer = page.locator(".sk-drawer");
  const button = name => drawer.getByRole("button", { name: en[name], exact: true });
  const rows = drawer.locator(".sk-work-issues .sk-management-row");
  await rows.nth(1).waitFor();
  assert.deepEqual(await rows.locator("> span").allTextContents(), ["Check", "Double check"]);
  const receipt = page.waitForResponse(res => res.url().endsWith("/api/command") && res.request().postDataJSON()?.op === "task.issue");
  await rows.first().locator(".sk-btn").click();
  assert.ok((await receipt).ok());
  await rows.nth(1).waitFor({ state: "hidden" });
  const original = () => fixture.readState().tasks[0];
  assert.deepEqual(original().issues.map(issue => issue.text), ["Check"]);
  assert.deepEqual(original().resolvedIssues, ["需要核对"]);
  await button("编辑").click();
  const notes = drawer.locator('[data-planning-field="notes"]');
  assert.equal(await notes.inputValue(), "原始备注");
  const date = drawer.locator('[data-planning-field="dueDate"]');
  await verifyIncompleteDate(page, date, () => button("保存").click());
  await verifyIncompleteDate(page, date, () => notes.press("Control+Enter"));
  assert.equal(original().dueDate, "2030-12-23");
  await button("清除日期").click();
  await button("保存").click();
  await notes.waitFor({ state: "hidden" });
  assert.equal(original().dueDate, null);
  assert.equal(original().notes, "原始备注");

  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 320, height: 800 });
  await page.locator('.sk-page[data-root-width="320"]').waitFor();
  const direct = page.getByRole("button", { name: "Settings", exact: true });
  if (await direct.isVisible()) await direct.click();
  else {
    await page.getByRole("button", { name: "More board actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  }
  const settings = page.locator(".sk-settings-panel");
  await settings.getByRole("button", { name: "Backup and transfer", exact: true }).waitFor();
  assert.ok(await settings.evaluate(panel => {
    const box = panel.getBoundingClientRect();
    return [...panel.querySelectorAll(".sk-modal-foot button")].every(item => {
      const button = item.getBoundingClientRect();
      return button.left >= box.left && button.right <= box.right;
    });
  }));
}
