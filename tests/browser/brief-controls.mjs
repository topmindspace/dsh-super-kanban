import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

// The same real service and controls run in the DSH fixture and the packaged Mini App.
async function openSchedule(page, url, lang) {
  const endpoint = url + "/super-kanban/api/brief-schedule";
  const t = key => lang === "en" ? en[key] : key;
  const read = async () => (await (await page.request.get(endpoint)).json()).data;
  const setFromOtherWindow = async time => {
    const response = await page.request.post(endpoint, { headers: { Origin: url },
      data: { op: "set", expectedRevision: (await read()).revision, enabled: true, time, includeTitles: false } });
    assert.equal(response.status(), 200);
  };
  await setFromOtherWindow("00:00");
  await page.goto(url + "/?lang=" + lang);
  await page.locator("[data-sk-view=today]").click();
  await page.locator(".sk-brief>summary").press("Enter");
  const panel = page.locator(".sk-brief-schedule");
  await panel.locator("summary").press("Enter");
  await panel.locator(".sk-scheduled-report").waitFor();
  const writes = [];
  page.on("request", req => {
    if (req.url() === endpoint && req.method() === "POST") writes.push(req.postDataJSON());
  });
  const button = key => panel.getByRole("button", { name: t(key), exact: true });
  const field = key => panel.getByLabel(t(key), { exact: true });
  return { endpoint, t, panel, button, field, read, setFromOtherWindow, writes };
}

export async function verifyBriefDisable(page, url, lang) {
  await page.setViewportSize({ width: lang === "zh" ? 1280 : 320, height: 760 });
  const { endpoint, t, panel, button, field, read, setFromOtherWindow, writes } = await openSchedule(page, url, lang);
  const time = field("生成时间"), enabled = field("每天自动生成"), save = button("保存定时设置");
  await field("包含任务标题").check();
  await field("包含项目名称").check();
  await time.fill("");
  assert.ok(await save.isDisabled());
  await enabled.press("Space");
  assert.ok(await save.isEnabled(), "a cleared time cannot trap an enabled schedule");
  assert.equal(await time.inputValue(), "00:00");
  assert.equal(await field("包含任务标题").isChecked(), false);
  assert.ok(await panel.locator(".sk-schedule-notice").isVisible());
  assert.equal(writes.length, 0);
  const initial = (await read()).revision;
  await setFromOtherWindow("08:15");
  const fresh = (await read()).revision;
  await save.press("Enter");
  await panel.locator(".sk-schedule-conflict").waitFor();
  assert.equal((await read()).enabled, true);
  assert.equal(writes.length, 1);
  await button("保留我的修改").press("Enter");
  await panel.locator("button.primary:focus").waitFor();
  assert.equal(await time.inputValue(), "08:15");
  await page.route(endpoint, route => route.fulfill({ status: 503, json: { ok: false } }), { times: 1 });
  await save.press("Enter");
  await panel.getByRole("alert").waitFor();
  assert.ok(await save.isDisabled());
  assert.equal((await read()).enabled, true);
  await button("重新读取").press("Enter");
  await panel.locator("button.primary:enabled").waitFor();
  assert.equal(writes.length, 2, "retry reads only");
  await save.press("Enter");
  await panel.locator("summary").getByText(t("未启用"), { exact: true }).waitFor();
  const off = await read();
  assert.deepEqual([off.enabled, off.time, off.includeTitles, off.includeProjectNames], [false, "08:15", false, false]);
  assert.deepEqual(writes.map(write => write.expectedRevision), [initial, fresh, fresh]);
  await enabled.press("Space");
  assert.equal(await time.inputValue(), "08:15");
  await save.press("Enter");
  await panel.locator("summary").getByText(t("每天 {0}").replace("{0}", "08:15"), { exact: true }).waitFor();
  assert.equal((await read()).enabled, true);
  assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
}

export async function verifyBriefClear(page, url, lang) {
  await page.setViewportSize({ width: 320, height: 740 });
  const { panel, button, read, writes, setFromOtherWindow } = await openSchedule(page, url, lang);
  const trigger = button("清除简报历史"), cancel = button("取消"), confirm = button("确认清除历史");
  for (const key of ["Escape", "Enter"]) {
    await trigger.press("Enter");
    await cancel.waitFor();
    assert.ok(await cancel.evaluate(node => node === document.activeElement), "start on the safe action");
    await page.keyboard.press(key);
    await trigger.and(page.locator(":focus")).waitFor();
  }
  assert.equal(writes.length, 0);
  const before = await read();
  await trigger.press("Enter");
  await setFromOtherWindow("06:05");
  await confirm.press("Enter");
  await panel.getByRole("alert").filter({ hasText: lang === "zh" ? "重新载入" : en["重新载入"] }).waitFor();
  assert.deepEqual((await read()).history, before.history);
  await button("重新载入").press("Enter");
  await panel.locator("summary").filter({ hasText: "06:05" }).waitFor();
  await trigger.press("Enter");
  await confirm.press("Enter");
  await panel.locator(".sk-scheduled-report").waitFor({ state: "hidden" });
  assert.deepEqual(writes.map(row => row.op), ["clear", "clear"]);
  assert.equal(writes[0].expectedRevision, before.revision);
  const result = await read();
  assert.deepEqual([result.time, result.enabled, result.history.length], ["06:05", true, 0]);
}
