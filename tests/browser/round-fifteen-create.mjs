import assert from "node:assert/strict";

// Real board and writes; only simulate what a browser observes if the network
// drops the HTTP response. No live DSH profile, host session or model.
export async function verifyManualTaskCreateRetry(page, fixture, language = "zh") {
  const en = language === "en";
  const words = en ? { form: "New task", title: "Title", create: "Create task", retry: "Check and retry creation", full: "Full form" }
    : { form: "新建任务", title: "标题", create: "创建任务", retry: "核对并重试创建", full: "完整表单" };
  const btn = (root, name) => root.getByRole("button", { name, exact: true });
  const matching = title => fixture.readState().tasks.filter(t => t.title === title);
  const open = async (tab, title) => {
    await btn(tab, words.form).first().click();
    const dialog = tab.getByRole("dialog", { name: words.form, exact: true });
    await dialog.getByLabel(words.title, { exact: true }).fill(title);
    return dialog;
  };
  const install = (tab, legacy = false) => tab.addInitScript(({ legacy }) => {
    const fetchReal = window.fetch.bind(window);
    const control = window.__manualTaskQA = { drop: true, writes: [] };
    window.fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
      if (legacy && path.endsWith("/super-kanban/api/state")) {
        const real = await fetchReal(input, init);
        if (real.status !== 200) return real;
        const json = await real.json(); delete json.capabilities.taskCreateReceipts;
        return Response.json(json);
      }
      const op = path.endsWith("/super-kanban/api/command") && init?.method === "POST" && JSON.parse(init.body);
      if (op?.op !== "task.create") return fetchReal(input, init);
      control.writes.push(op.payload);
      if (!control.drop) return fetchReal(input, init);
      control.drop = false;
      const real = await fetchReal(input, init); if (!real.ok) return real;
      await real.text(); throw new TypeError("Synthetic connection lost after disk persistence");
    };
  }, { legacy });
  const goto = async tab => {
    await tab.goto(fixture.url + "/?lang=" + language);
    await btn(tab, words.form).first().waitFor();
  };
  const drop = () => page.evaluate(() => { window.__manualTaskQA.drop = true; });
  const writes = (tab = page) => tab.evaluate(() => window.__manualTaskQA.writes);
  await install(page); await goto(page);
  const base = "Retry receipt " + language;
  let d = await open(page, base);
  await btn(d, words.create).click(); await btn(d, words.retry).waitFor();
  const [saved] = matching(base); assert.ok(saved); assert.equal(matching(base).length, 1);
  const editedTitle = base + " changed by owner";
  const edit = await page.request.post(fixture.url + "/super-kanban/api/command", {
    headers: { Origin: fixture.url }, data: { op: "task.update", payload: { id: saved.id, patch: { title: editedTitle } } },
  });
  assert.ok(edit.ok());
  await btn(d, words.retry).click(); await d.waitFor({ state: "hidden" });
  const [first, again] = await writes(); assert.equal(first.requestId, again.requestId);
  assert.ok(Object.hasOwn(again, "ifMissingAt")); assert.equal(matching(base).length, 0);
  assert.equal(matching(editedTitle)[0].id, saved.id);
  // Leaving one form and intentionally opening a new one is a new intention.
  d = await open(page, base); await btn(d, words.create).click(); await d.waitFor({ state: "hidden" });
  assert.notEqual((await writes())[2].requestId, first.requestId); assert.equal(matching(base).length, 1);

  const col = page.locator(".sk-col").filter({ has: page.getByRole("button", { name: en ? "Create task in “To do”" : "在「待办」新建任务", exact: true }) });
  await col.locator(".sk-col-add").click();
  const field = col.locator(".sk-col-quickadd input");
  const quick = base + " quick";
  await drop(); await field.fill(quick); await field.press("Enter");
  await page.waitForFunction(name => window.__manualTaskQA.writes.some(p => p.title === name), quick);
  const promote = btn(col, words.full);
  await promote.click(); d = page.getByRole("dialog", { name: words.form, exact: true });
  await btn(d, words.retry).click(); await d.waitFor({ state: "hidden" });
  let posts = (await writes()).filter(p => p.title === quick);
  assert.equal(posts.length, 2); assert.equal(posts[0].requestId, posts[1].requestId); assert.equal(matching(quick).length, 1);

  // A deliberate change to a failed column draft must allocate a new receipt.
  if (!await field.isVisible()) await col.locator(".sk-col-add").click();
  const changed = base + " changed draft";
  await drop(); await field.fill(quick + " original"); await field.press("Enter");
  await page.waitForFunction(name => window.__manualTaskQA.writes.some(p => p.title === name), quick + " original");
  await field.fill(changed); await field.press("Enter");
  await page.waitForFunction(() => document.querySelector(".sk-col-quickadd input")?.value === "");
  posts = await writes(); assert.notEqual(posts.at(-1).requestId, posts.at(-2).requestId);
  assert.equal(matching(changed).length, 1); assert.equal(matching(quick + " original").length, 1);

  const old = await page.context().newPage();
  try {
    await install(old, true); await goto(old);
    const oldTitle = base + " old host";
    const legacy = await open(old, oldTitle);
    await btn(legacy, words.create).click(); await legacy.getByRole("alert").waitFor();
    assert.ok(await btn(legacy, words.create).isDisabled()); await legacy.getByLabel(words.title, { exact: true }).press("Control+Enter");
    assert.equal((await writes(old)).length, 1); assert.equal(matching(oldTitle).length, 1);
    assert.ok(!Object.hasOwn((await writes(old))[0], "requestId"));
  } finally { await old.close(); }
}
