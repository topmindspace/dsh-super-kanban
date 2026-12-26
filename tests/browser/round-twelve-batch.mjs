import assert from "node:assert/strict";

// Race a real external command between the bulk activation and the host write.
// The list and the competing writer share only this disposable fixture.
export async function verifyBatchEditRevision(page, fixture) {
  const endpoint = fixture.url + "/super-kanban/api/command";
  const external = async (op, payload) => {
    const res = await page.request.post(endpoint, { headers: { Origin: fixture.url }, data: { op, payload } });
    assert.ok(res.ok(), await res.text());
    return (await res.json()).data;
  };
  const a = await external("task.create", { title: "批量操作：保留原优先级", priority: "P1" });
  const b = await external("task.create", { title: "批量操作：他窗也在修改", priority: "P2" });
  const db = id => fixture.readState().tasks.find(task => task.id === id);
  const revisions = () => Object.fromEntries([a.id, b.id].map(id => [id, db(id).updatedAt]));
  const checkbox = title => page.getByRole("checkbox", { name: "选择 " + title, exact: true });
  const bar = page.getByRole("region", { name: "批量操作" });
  const priority = bar.getByRole("group", { name: "批量优先级" }).getByRole("button", { name: "低 P3", exact: true });
  const archive = bar.getByRole("button", { name: "归档", exact: true });
  const isBatch = req => req.method() === "POST" && req.url() === endpoint && req.postDataJSON()?.op === "task.batch";
  const sent = [];
  const capture = req => { if (isBatch(req)) sent.push(req.postDataJSON().payload); };
  const raceCommand = async (button, beforeForward) => {
    let injected = false;
    const hold = async route => {
      if (!injected && isBatch(route.request())) {
        injected = true;
        await beforeForward();
      }
      await route.continue();
    };
    if (beforeForward) await page.route(endpoint, hold);
    try {
      const [response] = await Promise.all([
        page.waitForResponse(res => isBatch(res.request())), button.click(),
      ]);
      if (beforeForward) assert.ok(injected);
      return response.status();
    } finally { if (beforeForward) await page.unroute(endpoint, hold); }
  };
  await page.goto(fixture.url);
  await page.locator("[data-sk-board-views] select").selectOption("list");
  await checkbox(a.title).check(); await checkbox(b.title).check();
  page.on("request", capture);
  try {
    const reviewed = revisions();
    const revisedTitle = "批量操作：他窗已升到 P0";
    const status = await raceCommand(priority, () => external("task.update", {
      id: b.id, expectedUpdatedAt: reviewed[b.id], patch: { title: revisedTitle, priority: "P0" },
    }));
    assert.equal(status, 409, "a stale priority edit silently overwrote another window instead of rejecting the entire selection");
    assert.deepEqual(sent[0].revisions, reviewed);
    assert.deepEqual(sent[0].expectedCreatedAts, { [a.id]: a.createdAt, [b.id]: b.createdAt });
    assert.deepEqual(new Set(sent[0].ids), new Set([a.id, b.id]));
    assert.equal(db(a.id).priority, "P1", "uncontended member of a stale batch changed");
    assert.equal(db(a.id).updatedAt, reviewed[a.id]);
    assert.equal(db(b.id).priority, "P0");
    await page.getByText("所选任务已变化，未执行批量操作。请核对最新内容后重试。", { exact: true }).first().waitFor();
    await checkbox(revisedTitle).waitFor();
    assert.ok(await checkbox(a.title).isChecked()); assert.ok(await checkbox(revisedTitle).isChecked());
    assert.equal(sent.length, 1, "conflict must never replay automatically");

    const fresh = revisions();
    assert.notEqual(fresh[b.id], reviewed[b.id]);
    assert.equal(await raceCommand(priority), 200);
    assert.deepEqual(sent[1].revisions, fresh);
    assert.equal(db(a.id).priority, "P3"); assert.equal(db(b.id).priority, "P3");
    await bar.waitFor({ state: "hidden" });

    // If a member disappears in flight the remaining cards are still not archived.
    await checkbox(a.title).check(); await checkbox(revisedTitle).check();
    const beforeRemoval = revisions();
    assert.equal(await raceCommand(archive, () => external("task.delete", {
      id: b.id, expectedUpdatedAt: beforeRemoval[b.id],
    })), 404);
    await checkbox(revisedTitle).waitFor({ state: "hidden" });
    await bar.getByRole("button", { name: "取消选择 1 项", exact: true }).waitFor();
    assert.deepEqual(sent[2].revisions, beforeRemoval);
    assert.equal(db(a.id).archived, false); assert.equal(db(a.id).updatedAt, beforeRemoval[a.id]);
    assert.equal(db(b.id), undefined); assert.ok(await checkbox(a.title).isChecked());
    assert.equal(sent.length, 3);
  } finally { page.off("request", capture); }
}
