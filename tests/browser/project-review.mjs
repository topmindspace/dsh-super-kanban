import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

export const pendingVerificationCase = {
  extraTasks: 1,
  prepareState({ tasks }) {
    for (const task of tasks) {
      const sessionId = "verify-" + task.id;
      Object.assign(task, { status: "backlog", attention: "review", acceptanceCriteria: "Inspect print",
        primarySessionId: sessionId, sessions: [{ id: sessionId }], sessionContext: { sessionId, verificationPending: true } });
    }
  },
};

export async function verifyMovedReview(page, url, fixture) {
  const [first, second] = fixture.readState().tasks;
  for (const [task, status] of [[first, "in_progress"], [second, "done"]]) {
    const res = await page.request.post(url + "/super-kanban/api/command", {
      headers: { Origin: url }, data: { op: "task.move", payload: { id: task.id, status } },
    });
    assert.equal(res.status(), 200);
    assert.equal((await res.json()).data.attention, null);
  }
  await page.goto(url);
  await page.locator("[data-sk-view=attention]").click();
  await page.getByRole("button", { name: "批量整理", exact: true }).click();
  await page.getByRole("checkbox", { name: "仅显示待确认（2）", exact: true }).waitFor();
  const moved = page.locator(".sk-task-row").filter({ hasText: second.title });
  await moved.getByRole("checkbox").check();
  await page.getByText("有任务尚待核实，请打开详情逐项验收。", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "批量验收", exact: true }).count(), 0);
  await moved.locator(".sk-task-row-main").click();
  await page.locator(".sk-drawer").getByRole("button", { name: "确认验收", exact: true }).click();
  await moved.waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await page.getByRole("checkbox", { name: "仅显示待确认（1）", exact: true }).waitFor();
  assert.equal(fixture.readState().tasks.filter(task => !!task.acceptedAt).length, 1);
}

// Both hosts use the real commands and a disposable project. The first
// twelve numbered tasks deliberately omit the last delivery.
export async function verifyProjectCheck(page, url, language = "zh", standalone = false) {
  const t = key => language === "en" ? en[key] : key;
  const endpoint = url + "/super-kanban/api/";
  const cmd = async (op, payload) => {
    const res = await page.request.post(endpoint + "command", { headers: { Origin: url }, data: { op, payload } });
    assert.equal(res.status(), 200, await res.text());
    return (await res.json()).data;
  };
  const scope = await cmd("project.create", { name: "Garden exhibition" });
  const create = (title, fields) => cmd("task.create", { title, projectId: scope.id, ...fields });
  const change = (op, task, fields) => cmd(op, { id: task.id, expectedCreatedAt: task.createdAt,
    expectedUpdatedAt: task.updatedAt, ...fields });
  const issue = await change("task.issue", await create("Venue checks"), { text: "Record second entrance" });
  const accepted = await change("task.accept", issue);
  const manual = await change("task.move", await create("Final handout", { acceptanceCriteria: "Read both sides" }), { status: "done" });
  const name = "map.pdf";
  const map = await create("Visitor map", { status: "in_progress", reportedFiles: [name] });
  const version = await change("task.delivery", map, { key: JSON.stringify(["reported", name]),
    versionId: null, action: "register", note: "Large print" });
  for (let i = 0; i < 13; i++) await create("Print card " + i, { dueDate: "2000-01-01" });
  const writes = [];
  page.on("request", req => {
    if (req.method() !== "POST" || !req.url().startsWith(endpoint)) return;
    if (req.url() === endpoint + "delivery-files" && req.postDataJSON()?.action === "list") return;
    writes.push(req.url() === endpoint + "command" ? req.postDataJSON().op : req.url().slice(endpoint.length));
  });
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto(url + (standalone ? "" : "/?lang=" + language));
  await page.locator('[data-sk-view="projects"]').click();
  await page.locator(".sk-project-card").filter({ hasText: scope.name }).locator(".sk-project-open").click();
  const open = page.locator(".sk-project-retro");
  await open.press("Enter");
  const dialog = page.locator(".sk-retro");
  const list = dialog.locator(".sk-retro-checks");
  const group = list.getByRole("combobox");
  const row = title => list.locator(".sk-retro-check").filter({ hasText: title });
  const drawer = page.locator(".sk-drawer");
  const action = (root, key) => root.getByRole("button", { name: t(key), exact: true });
  const back = async value => {
    await page.keyboard.press("Escape");
    await list.locator(":focus").waitFor();
    assert.equal(await group.inputValue(), value);
  };
  await list.waitFor();
  assert.equal(await list.locator(".sk-retro-check").count(), 0, "collapsed checks mount no duplicate task rows");
  assert.equal(await dialog.locator(".sk-retro-key li").count(), 12);
  assert.ok(!(await dialog.locator(".sk-retro-key").innerText()).includes(manual.title));
  await page.setViewportSize({ width: 320, height: 740 });
  await list.locator("summary").press("Enter");
  await list.locator(".sk-retro-check").nth(7).waitFor();
  assert.equal(await list.locator(".sk-retro-check").count(), 8);
  await list.locator("nav button").last().press("Enter");
  await row(manual.title).waitFor();
  await list.locator("summary").press("Enter");
  await list.locator(".sk-retro-check").first().waitFor({ state: "detached" });
  await list.locator("summary").press("Enter");
  await row(manual.title).waitFor();
  assert.ok((await row(manual.title).innerText()).includes(t("完成未验收")));
  assert.deepEqual(await dialog.locator(".sk-modal-body,.sk-modal-foot,.sk-retro-checks,.sk-retro-check")
    .evaluateAll(els => els.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className)), []);
  await row(manual.title).press("Enter");
  await drawer.locator(".sk-acceptance-heading h3:focus").waitFor();
  assert.deepEqual(writes, []);
  await action(drawer, "确认验收").click();
  await action(drawer, "已人工验收").waitFor();
  await back("all");
  await row(manual.title).and(page.locator(":focus")).waitFor();
  assert.ok((await row(manual.title).innerText()).includes(t("已人工验收")));
  await group.selectOption("blocked");
  assert.ok((await row(accepted.title).innerText()).includes(t("已人工验收")));
  await row(accepted.title).press("Enter");
  await drawer.locator(".sk-work-issues summary:focus").waitFor();
  await action(drawer, "标记解决").click();
  await drawer.getByText("Record second entrance", { exact: true }).waitFor({ state: "hidden" });
  await back("blocked");
  assert.equal(await list.locator(".sk-retro-check").count(), 0);
  await group.selectOption("pending");
  await row(version.title).press("Enter");
  await drawer.locator(".sk-version-actions button:focus").press("Enter");
  const review = page.locator(".sk-delivery-review");
  await action(review, "验收此版本").click();
  await action(review, "确认通过").click();
  await review.locator(".sk-version-verdict").waitFor();
  await action(review, "关闭").click();
  // This card has no criteria or native artifact. Its live, approved
  // revision permits a separate decision without accepting it implicitly.
  await action(drawer, "确认验收").click();
  await action(drawer, "已人工验收").waitFor();
  await back("pending");
  assert.equal(await list.locator(".sk-retro-check").count(), 0);
  await group.selectOption("accepted");
  assert.equal(await list.locator(".sk-retro-check").count(), 3);
  await row(accepted.title).press("Enter");
  await drawer.locator(".sk-task-trace summary:focus").waitFor();
  await back("accepted");
  await page.keyboard.press("Escape");
  await open.and(page.locator(":focus")).waitFor();
  assert.deepEqual(writes, ["task.confirmCompleted", "task.issue", "task.delivery", "task.accept"]);
  const { tasks } = await (await page.request.get(endpoint + "state")).json();
  const previous = tasks.find(row => row.id === accepted.id);
  assert.equal(previous.acceptedAt, accepted.acceptedAt);
  assert.equal(previous.issues.length, 0);
}
