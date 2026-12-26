import assert from "node:assert/strict";

export async function verifyChangedAcceptance(page, fixture) {
  const endpoint = fixture.url + "/super-kanban/api/command";
  const response = await page.request.post(endpoint, { headers: { Origin: fixture.url }, data: {
    op: "task.create", payload: { title: "版本验收测试", acceptanceCriteria: "初版验收条件", status: "in_progress" },
  } });
  assert.ok(response.ok(), await response.text());
  const { data: created } = await response.json();
  const withNextStep = await page.request.post(endpoint, { headers: { Origin: fixture.url }, data: {
    op: "task.update", payload: { id: created.id, expectedUpdatedAt: created.updatedAt, patch: { nextSteps: ["核对移动端结果"] } },
  } });
  assert.ok(withNextStep.ok());
  const db = () => fixture.readState().tasks.find(item => item.id === created.id);
  const receipts = () => db().history.filter(entry => entry.action === "accept");
  const card = page.locator('article[data-task-id="' + created.id + '"]');
  const drawer = page.locator(".sk-drawer");
  const drawerButton = label => drawer.getByRole("button", { name: label, exact: true });
  const board = page.getByRole("button", { name: "任务", exact: true });
  const opResponse = op => page.waitForResponse(r => r.url() === endpoint && r.request().method() === "POST" &&
    r.request().postDataJSON()?.op === op && r.request().postDataJSON()?.payload?.id === created.id);
  const updateTerms = async value => {
    await drawerButton("编辑").click();
    await drawer.getByRole("textbox", { name: "验收条件", exact: true }).fill(value);
    const [res] = await Promise.all([opResponse("task.update"), drawerButton("保存").click()]);
    assert.ok(res.ok()); await drawerButton("编辑").waitFor();
  };
  const revealDone = async () => {
    const collapsed = page.getByRole("button", { name: /^展开已完成 \d+ 项$/ });
    if (await collapsed.count()) await collapsed.click();
  };
  await page.goto(fixture.url);
  await card.locator(".sk-card-open").click();
  await drawerButton("确认验收").click();
  await drawerButton("已人工验收").waitFor();
  assert.equal(await drawer.locator(".sk-drawer-next").count(),0);
  const history = drawer.getByText("验收前的建议（1 项）", { exact: true });
  await history.click();
  await drawer.getByText("核对移动端结果", { exact: true }).waitFor();
  await history.click();
  const original = db();
  assert.deepEqual(original.nextSteps, ["核对移动端结果"]);
  assert.equal(original.status, "done"); assert.equal(receipts().length, 1);
  await updateTerms("在原有交付之外检查移动版");
  assert.notEqual(db().completionBasis, "user", "previous human acceptance still certifies different criteria");
  assert.equal(db().status, "done");
  assert.equal(db().progress, original.progress);
  assert.deepEqual(db().lockedFields, original.lockedFields);
  assert.equal(receipts().length, 1);
  // The editor closes when the write succeeds, before the board's follow-up
  // read publishes the updated receipt to the drawer.
  await drawerButton("重新验收").waitFor();
  assert.equal(await drawerButton("已人工验收").count(), 0);
  await drawerButton("关闭任务详情").click();
  await revealDone();
  await card.getByRole("button", { name: "重新验收：" + created.title, exact: true }).waitFor();
  await page.getByRole("button", { name: /^等我处理(?:\s*\d+)?$/ }).click();
  const pending = page.locator('li.sk-task-row[data-task-id="' + created.id + '"]');
  await pending.waitFor();
  assert.equal(await pending.count(), 1, "one revised Done card produces one actionable row");
  assert.ok(!db().primarySessionId && !db().artifacts.length, "this example has no live session or artifact");
  const current = db().updatedAt;
  const [accepted] = await Promise.all([opResponse("task.accept"), pending.getByRole("button", { name: "重新验收", exact: true }).click()]);
  assert.ok(accepted.ok()); assert.equal(accepted.request().postDataJSON().payload.expectedUpdatedAt, current);
  await pending.waitFor({ state: "hidden" });
  assert.equal(receipts().length, 2); assert.equal(db().completionBasis, "user");
  assert.equal(db().needsAcceptanceReview, undefined);

  // Clearing the only criterion is also a new version. An otherwise inactive
  // Done card can still be reviewed without inventing a deliverable or session.
  await board.click(); await revealDone();
  await card.locator(".sk-card-open").click();
  await updateTerms("");
  assert.equal(db().needsAcceptanceReview, true);
  const [empty] = await Promise.all([opResponse("task.accept"), drawerButton("重新验收").click()]);
  assert.ok(empty.ok()); await drawerButton("已人工验收").waitFor();
  assert.equal(db().acceptanceCriteria, ""); assert.equal(db().status, "done");
  assert.equal(receipts().length, 3); assert.equal(db().needsAcceptanceReview, undefined);

  // Moving a card back to Done records a manual status, not a second acceptance.
  // An old hot-reloaded host must reject promotion without faking a receipt.
  await drawerButton("关闭任务详情").click();
  for (const status of ["in_progress","done"]) {
    const moved = await page.request.post(endpoint,{headers:{Origin:fixture.url},data:{
      op:"task.move",payload:{id:created.id,status,expectedUpdatedAt:db().updatedAt}}});
    assert.ok(moved.ok(),await moved.text());
  }
  assert.equal(db().acceptedAt,undefined);
  await page.reload();
  await board.waitFor(); await revealDone(); await card.locator(".sk-card-open").click();
  const summary=drawer.locator(".sk-acceptance-summary");
  await summary.getByText("手动标记完成",{exact:true}).waitFor();
  const confirm=summary.getByRole("button",{name:"确认验收",exact:true});
  const prior=receipts().length, originalRevision=db().updatedAt;
  const guard = route => route.request().postDataJSON()?.op === "task.confirmCompleted"
    ? route.fulfill({status:400,json:{ok:false,error:"unknown-op",message:"unknown op"}}) : route.continue();
  await page.route(endpoint,guard);
  await confirm.click();
  await page.getByText(/当前版本不能记录这次验收/).waitFor();
  assert.equal(receipts().length,prior);
  assert.equal(db().updatedAt,originalRevision);
  await page.unroute(endpoint,guard);
  const [promoted]=await Promise.all([opResponse("task.confirmCompleted"),confirm.click()]);
  assert.ok(promoted.ok());assert.equal(promoted.request().postDataJSON().payload.expectedUpdatedAt,originalRevision);
  await drawerButton("已人工验收").waitFor();
  assert.equal(receipts().length,prior+1);assert.equal(db().acceptedAt,receipts().at(-1).at);
}
