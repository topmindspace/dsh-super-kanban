import assert from "node:assert/strict";
import { buttonTab } from "./fixture.mjs";

// One permanent idea deletion. The two windows communicate only through the disposable host.
export async function verifyIdeaDeleteReview(page, fixture) {
  const endpoint = fixture.url + "/super-kanban/api/command";
  const external = async (op, payload) => {
    const res = await page.request.post(endpoint, { headers: { Origin: fixture.url }, data: { op, payload } });
    assert.ok(res.ok(), await res.text());
    return (await res.json()).data;
  };
  const latest = id => fixture.readState().ideas.find(idea => idea.id === id);
  const { id, createdAt } = await external("idea.add", { text: "R13 初稿" });
  const other = await external("idea.add", { text: "R13 另一条" });
  const edit = (key, text) => external("idea.update", { id: key, text, expectedUpdatedAt: latest(key).updatedAt });
  await page.setViewportSize({ width: 390, height: 740 });
  await page.goto(fixture.url);
  await page.locator(".sk-idea-trigger").click();
  const pad = page.locator(".sk-idea-pad");
  const ideaRow = text => pad.locator(".sk-idea-row").filter({ has: page.getByRole("button", { name: text, exact: true }) });
  const row = text => pad.getByRole("button", { name: text, exact: true });
  const del = text => ideaRow(text).getByRole("button", { name: "删除灵感", exact: true });
  const confirm = pad.getByRole("button", { name: "确认删除", exact: true });
  const composer = pad.getByRole("textbox", { name: "记一条灵感", exact: true });
  const warning = pad.getByRole("status").filter({ hasText: "删除确认已取消" });
  const draft = "不要清掉还没保存的草稿";
  await composer.fill(draft);

  const isDelete = req => req.url() === endpoint && req.method() === "POST" && req.postDataJSON()?.op === "idea.delete";
  const sent = [];
  const record = req => { if (isDelete(req)) sent.push(req.postDataJSON().payload); };
  page.on("request", record);
  try {
    await del("R13 初稿").focus();
    await page.keyboard.down("Enter"); await confirm.waitFor();
    try { await page.keyboard.down("Enter"); } finally { await page.keyboard.up("Enter"); }
    assert.equal(await confirm.count(), 1, "key repeat must not double-confirm");
    assert.deepEqual(sent, []);
    await page.keyboard.press("Escape");
    await del("R13 初稿").dblclick();
    // On a narrow row the second click can physically land on Cancel as the buttons change
    // width. Either outcome is safe; neither may dispatch the delete.
    assert.deepEqual(sent, [], "a double click is not a separate review and confirmation");
    assert.ok(latest(id));
    if (!(await confirm.count())) await del("R13 初稿").click();
    await confirm.focus();
    await edit(other.id, "R13 不相关的修改"); await row("R13 不相关的修改").waitFor();
    assert.equal(await confirm.count(), 1, "another idea's edit must not cancel this review");
    await edit(id, "R13 已在另一窗口更新"); await row("R13 已在另一窗口更新").waitFor();
    assert.equal(await confirm.count(), 0, "the new revision must not inherit the old confirmation");
    await warning.waitFor();
    assert.ok(await del("R13 已在另一窗口更新").evaluate(el => el === document.activeElement));
    assert.equal(await composer.inputValue(), draft);
    assert.deepEqual(sent, []); assert.ok(latest(id));

    // Cancel using the keyboard without losing the row or the draft.
    await page.keyboard.press("Enter"); await confirm.waitFor();
    await page.keyboard.press(buttonTab(page));
    assert.ok(await ideaRow("R13 已在另一窗口更新").getByRole("button", { name: "取消", exact: true }).evaluate(el => el === document.activeElement));
    await page.keyboard.press("Escape");
    assert.equal(await confirm.count(), 0);
    assert.ok(await del("R13 已在另一窗口更新").evaluate(el => el === document.activeElement));
    const reviewed = latest(id).updatedAt;
    await page.keyboard.press("Enter"); await confirm.waitFor();
    const race = async route => {
      if (isDelete(route.request())) await edit(id, "R13 请求在途时又变了");
      await route.continue();
    };
    await page.route(endpoint, race);
    try {
      const [res] = await Promise.all([page.waitForResponse(res => isDelete(res.request())), confirm.click()]);
      assert.equal(res.status(), 409);
    } finally { await page.unroute(endpoint, race); }
    await row("R13 请求在途时又变了").waitFor(); await warning.waitFor();
    assert.equal(await confirm.count(), 0);
    assert.deepEqual(sent, [{ id, expectedUpdatedAt: reviewed, expectedCreatedAt: createdAt }]);
    assert.equal(latest(id).text, "R13 请求在途时又变了");
    assert.equal(await composer.inputValue(), draft);
    const fresh = latest(id).updatedAt;
    assert.notEqual(fresh, reviewed);
    await del("R13 请求在途时又变了").click(); await confirm.waitFor();
    const [res] = await Promise.all([page.waitForResponse(res => isDelete(res.request())), confirm.click()]);
    assert.equal(res.status(), 200);
    assert.deepEqual(sent, [{ id, expectedUpdatedAt: reviewed, expectedCreatedAt: createdAt }, { id, expectedUpdatedAt: fresh, expectedCreatedAt: createdAt }]);
    await row("R13 请求在途时又变了").waitFor({ state: "hidden" });
    assert.equal(latest(id), undefined); assert.ok(latest(other.id));
    assert.equal(await composer.inputValue(), draft);
    assert.ok(await composer.evaluate(el => el === document.activeElement));

    // A replacement restored using the same ID and title must not inherit an open editor.
    await row("R13 不相关的修改").click();
    const editor = pad.getByRole("textbox",{name:"编辑灵感",exact:true});
    await editor.fill("Keep this independent draft");
    await external("idea.delete",{id:other.id});
    const replacement = await external("idea.add",{requestId:other.id,text:"R13 不相关的修改"});
    assert.notEqual(replacement.createdAt,other.createdAt);
    await row("R13 不相关的修改").waitFor(); // Replacement is independently visible.
    assert.equal(await editor.inputValue(),"Keep this independent draft");
    assert.equal(await composer.inputValue(),draft);
    await pad.getByRole("button",{name:"存为新便签",exact:true}).click();
    await row("Keep this independent draft").waitFor();
    assert.equal(latest(other.id).text,"R13 不相关的修改");
    assert.equal(fixture.readState().ideas.length,2);

  } finally { page.off("request", record); }
}
