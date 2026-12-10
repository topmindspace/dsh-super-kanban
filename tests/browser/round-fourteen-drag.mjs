import assert from "node:assert/strict";

// Use a real held mouse gesture, not synthetic drag events: accepting a
// card in another window can unmount the original DOM node during the drag.
export async function verifyDragRevision(page, fixture) {
  const endpoint = fixture.url + "/super-kanban/api/command";
  const id = "t_delivery";
  const card = page.locator('article[data-task-id="t_delivery"]');
  const persisted = () => fixture.readState().tasks.find(task => task.id === id);
  const column = (label) => page.locator(".sk-col").filter({
    has: page.getByRole("button", { name: "在「" + label + "」新建任务", exact: true }),
  }).locator(".sk-col-head");
  const send = async (op, payload) => {
    const r = await page.request.post(endpoint, { headers: { Origin: fixture.url }, data: { op, payload } });
    assert.ok(r.ok(), await r.text());
  };
  const held = async () => {
    await card.scrollIntoViewIfNeeded();
    const box = await card.boundingBox(); assert.ok(box);
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y); await page.mouse.down();
    await page.mouse.move(x + 16, y + 8, { steps: 6 });
    await page.mouse.move(x + 20, y + 15, { steps: 5 });
    await page.waitForFunction(() => document.querySelector('article[data-task-id="t_delivery"].dragging'));
  };
  const hover = async (label) => {
    // A remote status change can move/reflow multiple columns. Resolve the
    // actual target coordinates *after* that change, just as a user would.
    const box = await column(label).boundingBox(); assert.ok(box);
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x - 6, y, { steps: 10 });
    await page.mouse.move(x + 3, y + 4, { steps: 4 });
  };
  const drop = async label => { await hover(label); await page.mouse.up(); };
  const noFadedCard = () => page.waitForFunction(() => !document.querySelector("article.sk-card.dragging"));
  const isMove = req => req.url() === endpoint && req.method() === "POST" && req.postDataJSON()?.op === "task.move";
  const nextMove = () => page.waitForResponse(res => isMove(res.request()));
  const submitted = [];
  page.on("request", req => { if (isMove(req)) submitted.push(req.postDataJSON().payload); });

  await page.goto(fixture.url); await card.waitFor();
  const before = persisted();
  await held();
  await hover("受阻");
  await page.waitForFunction(() => document.querySelector(".sk-col.dragover"));
  await send("task.accept", { id, expectedUpdatedAt: before.updatedAt });
  const accepted = persisted();
  assert.equal(accepted.completionBasis, "user");
  await page.locator('article.is-done[data-task-id="t_delivery"]').waitFor();
  await page.getByText("任务已变化，本次拖动已取消。请核对最新状态后再拖动。", { exact: true }).waitFor();
  await noFadedCard();
  await page.waitForFunction(() => !document.querySelector(".sk-col.dragover"));
  await drop("受阻");
  assert.deepEqual(submitted, []);
  assert.equal(persisted().status, "done");
  assert.equal(persisted().completionBasis, "user");
  assert.equal(persisted().updatedAt, accepted.updatedAt);

  // A fresh gesture on the accepted version is legitimate. An unrelated
  // card's SSE revision shouldn't invalidate it, nor should the card stay faded.
  await held();
  const other = fixture.readState().tasks.find(task => task.id !== id);
  await send("task.update", { id: other.id, expectedUpdatedAt: other.updatedAt, patch: { title: "与拖动无关的修改" } });
  await page.locator('article[data-task-id="' + other.id + '"]').getByText("与拖动无关的修改", { exact: true }).waitFor();
  const success = nextMove(); await drop("受阻");
  assert.equal((await success).status(), 200);
  assert.equal(submitted[0].expectedUpdatedAt, accepted.updatedAt);
  assert.equal(persisted().status, "blocked");
  await page.locator('article.is-blocked[data-task-id="t_delivery"]').waitFor();
  await noFadedCard();

  // If the second client wins *after* drop (before the POST reaches the host),
  // the original revision still goes over the wire; the server rejects atomically.
  const blocked = persisted();
  await held();
  const race = async route => {
    if (isMove(route.request())) await send("task.update",
      { id, expectedUpdatedAt: blocked.updatedAt, patch: { title: "松手后另一窗口已保存" } });
    await route.continue();
  };
  await page.route(endpoint, race);
  try {
    const denial = nextMove(); await drop("进行中");
    assert.equal((await denial).status(), 409);
    assert.equal(submitted[1].expectedUpdatedAt, blocked.updatedAt);
    await card.getByText("松手后另一窗口已保存", { exact: true }).waitFor();
    await page.locator('article.is-blocked[data-task-id="t_delivery"]').waitFor();
    await noFadedCard();
    assert.equal(persisted().status, "blocked");
    assert.equal(persisted().title, "松手后另一窗口已保存");
  } finally { await page.unroute(endpoint, race); }
}
