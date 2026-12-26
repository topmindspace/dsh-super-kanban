import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Delay only this page's next write; another synthetic client really advances
// the card revision. No real host, private board, or model is used.
export async function verifyTaskSavePending(page, fixture) {
  await page.goto(fixture.url);
  await page.locator('article[data-task-id="t_delivery"] .sk-card-open').click();
  const drawer = page.locator(".sk-drawer");
  await drawer.getByRole("button", { name: "编辑", exact: true }).click();
  await page.setViewportSize({ width: 430, height: 850 });
  const fields = drawer.locator(".sk-edit-fields");
  const title = drawer.getByLabel("标题", { exact: true });
  const notes = fields.locator('[data-planning-field="notes"]');
  await title.fill("本地提交标题");
  await notes.fill("本地两行备注\n都须保留");
  assert.ok(await fields.evaluate(node => node.getBoundingClientRect().right <= node.closest(".sk-drawer").getBoundingClientRect().right + 1));
  const original = fixture.readState().tasks.find(t => t.id === "t_delivery");
  const pattern = "**/super-kanban/api/command";
  const submissions = [];
  let unblock;
  const permit = new Promise(resolve => { unblock = resolve; });
  const inFlight = new Set();
  const isSave = req => req.url().endsWith("/super-kanban/api/command") && req.postDataJSON()?.op === "task.update";
  const intercept = route => {
    const pending = (async () => {
      if (isSave(route.request())) {
        submissions.push(route.request().postDataJSON().payload);
        if (submissions.length === 1) await permit;
      }
      await route.continue();
    })();
    inFlight.add(pending);
    return pending.finally(() => inFlight.delete(pending));
  };
  await page.route(pattern, intercept);
  try {
    // Keyboard submission exercises returning focus to the actual edited field.
    await Promise.all([page.waitForRequest(isSave), notes.press("Control+Enter")]);
    await drawer.getByRole("button", { name: "保存中…", exact: true }).waitFor();
    assert.equal(await fields.locator("input:enabled, textarea:enabled, select:enabled, button:enabled").count(),
      0, "the editor still accepts changes that are not part of the pending save");
    assert.equal(await fields.getAttribute("aria-busy"), "true");
    assert.ok(await drawer.getByRole("button", { name: "取消", exact: true }).isDisabled());
    await page.keyboard.type("unaccepted additional keystrokes");
    await page.keyboard.press("Control+Enter");
    assert.equal(await notes.inputValue(), "本地两行备注\n都须保留");
    assert.equal(submissions.length, 1);
    assert.equal(fixture.readState().tasks.find(t => t.id === original.id).title, original.title);
    const other = await page.request.post(fixture.url + "/super-kanban/api/command", {
      headers: { Origin: fixture.url }, data: { op: "task.update", payload: {
        id: original.id, expectedUpdatedAt: original.updatedAt, patch: { title: "另一个测试窗口修改" },
      } },
    });
    assert.ok(other.ok(), await other.text());
    const rejected = page.waitForResponse(res => isSave(res.request()));
    unblock();
    assert.equal((await rejected).status(), 409);
    const keep = drawer.getByRole("button", { name: "保留我的修改", exact: true });
    await keep.waitFor();
    assert.equal(await title.inputValue(), "本地提交标题");
    assert.equal(await notes.inputValue(), "本地两行备注\n都须保留");
    assert.ok(await notes.isEditable());
    assert.ok(await notes.evaluate(node => node === document.activeElement), "failed save should return focus to the edited field");
    assert.ok(await drawer.getByRole("button", { name: "保存", exact: true }).isDisabled());
    const act = name => drawer.getByRole("button", { name, exact:true });
    await page.setViewportSize({width:360,height:690});
    await act("核对修改").click();
    const comparison = drawer.locator('.sk-edit-conflict [data-field="title"]');
    assert.ok(await comparison.evaluate(node => node === document.activeElement &&
      node.getBoundingClientRect().bottom <= node.closest(".sk-drawer").querySelector("footer").getBoundingClientRect().top));
    assert.match(await comparison.innerText(), /另一个测试窗口修改/);
    await act("取消").click();
    assert.ok(await act("继续编辑").evaluate(node => node === document.activeElement));
    const downloading = page.waitForEvent("download");
    await act("另存为文本").click();
    const download = await downloading;
    try {
      assert.match(download.suggestedFilename(), /^task-draft-.*\.txt$/);
      const body = await readFile(await download.path(), "utf8");
      assert.match(body, /本地提交标题/);
      assert.match(body, /本地两行备注\n都须保留/);
      assert.doesNotMatch(body, /另一个测试窗口修改/);
    } finally { await download.delete(); }
    await page.keyboard.press("Escape");
    assert.equal(await notes.inputValue(), "本地两行备注\n都须保留");
    assert.equal(submissions.length, 1);
    await keep.click();
    assert.ok(await act("保存").evaluate(el => document.activeElement === el));
    const [accepted] = await Promise.all([page.waitForResponse(res => isSave(res.request())),
      drawer.getByRole("button", { name: "保存", exact: true }).click()]);
    assert.ok(accepted.ok());
    await fields.waitFor({ state: "detached" });
    const final = fixture.readState().tasks.find(t => t.id === original.id);
    assert.equal(final.title, "本地提交标题");
    assert.equal(final.notes, "本地两行备注\n都须保留");
    assert.equal(submissions.length, 2);
    assert.notEqual(submissions[0].expectedUpdatedAt, submissions[1].expectedUpdatedAt);
  } finally {
    unblock();
    // On a deliberately failing baseline, finish the held handler before
    // unroute can resume it itself and obscure the original assertion.
    await Promise.allSettled([...inFlight]);
    await page.unroute(pattern, intercept);
  }
}
