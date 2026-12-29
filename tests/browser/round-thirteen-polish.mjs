import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";

async function until(predicate, explanation) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await predicate()) return;
    await pause(40);
  }
  assert.fail(explanation);
}

// Run the actual UI, fetch abort, HTTP handler and synthetic native model.
export async function verifyDiscardCancelsPolish(page, fixture, detached = false) {
  const endpoint = fixture.url + "/super-kanban/api/command";
  const cancellations = [];
  page.on("request", event => {
    if (event.url() === endpoint && event.postDataJSON()?.op === "task.cancelPolish") cancellations.push(event.postDataJSON().payload);
  });
  // A desktop bridge can cancel the renderer request while keeping its
  // own HTTP connection to the plugin alive.
  if (detached) await page.addInitScript(() => {
    const send = window.fetch;
    window.fetch = (url, init) => {
      if (init?.body && String(url).endsWith("/command") && JSON.parse(init.body).op === "task.polishPrompt") {
        const { signal, ...forwarded } = init;
        return Promise.race([send(url, forwarded), new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }))]);
      }
      return send(url, init);
    };
  });
  const requestScan = () => page.request.post(endpoint, {
    headers: { Origin: fixture.url },
    data: { op: "scan.start", payload: { mode: "incremental" } },
  });
  await page.goto(fixture.url);
  await page.locator('.sk-card[data-task-id="t_delivery"] .sk-card-open').click();
  const drawer = page.locator(".sk-drawer");
  const dialog = page.getByRole("dialog", { name: "继续此任务" });
  const draft = dialog.getByRole("textbox", { name: "继续任务的提示词" });
  const button = name => dialog.getByRole("button", { name, exact: true });
  await drawer.getByRole("button", { name: "起草检查清单" }).click();
  await page.waitForFunction(() => document.querySelector(".sk-continue-textarea")?.value.includes("核对交付报告"));
  const note = "离线测试：在真机再次对照验收。";
  await draft.fill(note);
  await dialog.getByText(/当前草稿发送给 fixture \/ offline/).waitFor();
  const dispatch = page.waitForRequest(r => r.url() === endpoint && r.postDataJSON()?.op === "task.polishPrompt");
  await button("AI 润色").click();
  const request = (await dispatch).postDataJSON().payload;
  assert.deepEqual(request.expectedRoute, { provider: "fixture", model: "offline" });
  await until(() => fixture.polishRuns.length === 1, "the fake provider was not called");
  const run = fixture.polishRuns[0];
  assert.equal((await requestScan()).status(), 409, "the running polish should own the mutex");

  await button("取消").click();
  await button("继续编辑").click();
  assert.equal(run.signal.aborted, false, "staying in the editor must not cancel the request");
  assert.equal(await draft.inputValue(), note);
  await page.keyboard.press("Escape");
  await button("确认放弃草稿").click();
  await dialog.waitFor({ state: "hidden" });
  await until(() => run.signal.aborted, "closing the draft aborted the browser fetch but not the host model");
  if (detached) {
    assert.match(request.cancelToken, /^[0-9a-f-]{36}$/);
    assert.deepEqual(cancellations, [{ cancelToken: request.cancelToken }]);
  }
  await until(async () => {
    const response = await requestScan();
    if (response.status() === 409) return false;
    assert.equal(response.status(), 200, await response.text());
    return true;
  }, "the cancelled polish did not release the scan mutex");
}
