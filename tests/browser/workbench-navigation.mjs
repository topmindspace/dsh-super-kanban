import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

// Use real persisted tasks. A manual task stays current even when every event
// on its timeline predates the cutoff. Automatic tasks age out instead.
export function seedWorkbenchNavigation(state) {
  const now = Date.now(), old = now - 180 * 86_400_000;
  const project = name => ({ id: "p_" + crypto.randomUUID(), name, archived: false, createdAt: new Date(old).toISOString() });
  const billing = project("Billing"), budget = project("Budget"), prior = project("Previous quarter");
  const task = (owner, title, status, extra = {}, at = now) => ({
    id: "t_" + crypto.randomUUID(), projectId: owner.id, title, status, origin: "manual", priority: "P2",
    createdAt: new Date(at).toISOString(), updatedAt: new Date(at).toISOString(), lastActivityAt: at, ...extra,
  });
  state.projects = [billing, budget, prior];
  state.localSources = [];
  state.tasks = [
    task(billing, "Reconcile invoices", "in_progress", {
      attention: "acceptance", artifacts: [{ name: "invoice.md", path: "invoice.md", kind: "deliverable" }],
    }),
    task(billing, "Missing signature", "blocked"),
    task(billing, "Unresolved shipment", "blocked", { origin: "auto" }, old),
    task(budget, "Awaiting estimates", "blocked"),
    task(budget, "Prepare forecast", "backlog"),
    task(budget, "Renew subscription", "backlog", { dueDate: "2099-12-31" }),
    task(budget, "Approved receipt", "done", {
      completionBasis: "user", acceptedAt: new Date(now).toISOString(), nextSteps: ["Ask finance to review the receipt"],
    }),
    task(budget, "Archived receipt", "done", { archived: true }),
    task(budget, "Opening balance", "backlog", {
      history: [{ kind: "create", by: "user", at: new Date(old).toISOString() }],
    }, old),
    task(prior, "Closed account", "done", { origin: "auto" }, old),
  ];
}

export async function verifyWorkbenchNavigation(page, fixture, language) {
  const t = (key, ...values) => (language === "en" ? en[key] : key).replace(/\{(\d+)\}/g, (_, i) => values[i]);
  const root = page.locator('[data-super-kanban="page"]');
  const button = (name, area = root) => area.getByRole("button", { name: t(name), exact: true });
  const combo = name => root.getByRole("combobox", { name: t(name), exact: true });
  const scope = combo("按项目或工作区筛选"), range = combo("任务时间范围");
  const input = root.getByLabel(t("搜索任务、会话或标签"), { exact: true });
  const search = async term => { await input.fill(term); await input.press("Enter"); };
  const nav = async mode => {
    const direct = root.locator(`[data-sk-view="${mode}"]`);
    if (await direct.isVisible()) await direct.click();
    else await combo("更多视图").selectOption(mode);
  };
  const badge = root.locator('[data-sk-view="attention"] .sk-view-count');
  const expectMatches = async count => {
    const expected = t("匹配 {0} 项", count);
    assert.equal((await root.locator(".sk-stats-total").innerText()).trim(), expected);
    await button("筛选任务").click();
    assert.equal((await root.locator(".sk-filter-result").innerText()).trim(), expected);
    await page.keyboard.press("Escape");
  };
  const rows = root.locator(".sk-task-row-title");
  const expectRows = async (...titles) => {
    await rows.filter({ hasText: titles[0] }).first().waitFor();
    assert.deepEqual((await rows.allInnerTexts()).map(text => text.trim()).sort(), titles.sort());
  };
  const before = fixture.readState().tasks;
  const [billing, budget] = fixture.readState().projects;
  await page.setViewportSize({ width: 1320, height: 850 });
  await page.goto(fixture.url + "/?lang=" + language);
  await root.locator(".sk-card-open").first().waitFor();
  assert.equal((await badge.innerText()).trim(), "3");

  // File search is independent. Its attention badge still predicts the
  // destination after the saved task search is restored.
  await search("Reconcile invoices");
  await nav("artifacts");
  await root.getByText("invoice.md", { exact: true }).first().waitFor();
  assert.equal((await badge.innerText()).trim(), "1");
  await nav("attention");
  await expectRows("Reconcile invoices");
  assert.equal(await input.inputValue(), "Reconcile invoices");

  // A match omitted from a specialist view must be recoverable without
  // changing the query, project, or time range.
  await scope.selectOption(budget.id);
  await search(budget.name);
  await expectRows("Awaiting estimates");
  await expectMatches(5);
  assert.equal((await badge.innerText()).trim(), "1", "Other search results cannot inflate the action queue");
  for (const [view, title] of [["attention", "Prepare forecast"], ["today", "Approved receipt"]]) {
    await nav(view);
    await search(title);
    await expectMatches(1);
    assert.equal(await badge.count(), 0);
    const preview = root.locator(".sk-match-open").filter({ hasText: title });
    await preview.press("Enter");
    await page.locator(".sk-drawer").getByRole("heading", { name: title, exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await preview.and(page.locator(":focus")).waitFor();
    await root.locator(".sk-other-matches .sk-show-matches").press("Enter");
    await expectRows(title);
    await root.locator(".sk-task-row-main:focus").waitFor();
    if (title === "Approved receipt") {
      const row = root.locator(".sk-task-row-main").filter({ hasText: title });
      assert.ok((await row.innerText()).includes(t("已人工验收")));
      assert.doesNotMatch(await row.innerText(), /Ask finance to review the receipt/,
        "The list must retire earlier next steps after acceptance");
    }
    assert.equal(await combo("更多视图").inputValue(), "list");
    assert.equal(await input.inputValue(), title);
    assert.equal(await scope.inputValue(), budget.id);
    assert.equal(await range.inputValue(), "recent");
  }

  // Today omits archives. An explicit link to future tasks cannot silently
  // return to an archived-only board, even after reopening the page.
  await search("");
  await nav("board");
  await button("筛选任务").click();
  await button("含归档", root.locator(".sk-filter-popover")).click();
  await page.keyboard.press("Escape");
  await button("只看归档").click();
  await root.locator(".sk-card-open").filter({ hasText: "Archived receipt" }).waitFor();
  await nav("today");
  await root.locator(".sk-today-deferred").waitFor();
  assert.equal(await badge.count(), 0);
  await root.locator(".sk-today-deferred").click();
  const future = root.locator(".sk-card-open").filter({ hasText: "Renew subscription" });
  await future.waitFor();
  assert.equal(await scope.inputValue(), budget.id);
  await page.reload();
  await future.waitFor();
  assert.equal(await scope.inputValue(), budget.id);
  await nav("today");
  await search("Archived receipt");
  await root.getByRole("button", { name: t("在列表查看归档匹配（{0}）", 1), exact: true }).click();
  await expectRows("Archived receipt");
  assert.equal(await input.inputValue(), "Archived receipt");
  assert.equal(await scope.inputValue(), budget.id);

  // An explicit history link includes completed cards even when the last
  // list used the due-date layout, which only displays open tasks.
  await button("按到期日").click();
  await nav("projects");
  await root.locator(".sk-project-card").filter({ hasText: "Previous quarter" })
    .getByRole("button", { name: t("查看历史任务（{0}）", 1), exact: true }).click();
  await expectRows("Closed account");
  assert.equal(await range.inputValue(), "history");
  await page.reload();
  await expectRows("Closed account");

  // Project totals may describe the whole project, but the action shown by
  // the overview must lead to exactly the visible work and retain its scope.
  await nav("board");
  await scope.selectOption(billing.id);
  const action = root.locator(".sk-overview-attention");
  for (const [period, term, expected] of [
    ["history", "", "Unresolved shipment"], ["recent", "Reconcile", "Reconcile invoices"],
  ]) {
    await range.selectOption(period);
    await search(term);
    assert.equal((await badge.innerText()).trim(), "1");
    assert.equal((await action.innerText()).trim(), t("{0} 项待处理", 1));
    await action.click();
    await expectRows(expected);
    assert.equal(await scope.inputValue(), billing.id);
    assert.equal(await range.inputValue(), period);
    assert.equal(await input.inputValue(), term);
    await nav("board");
  }

  await scope.selectOption(budget.id);
  await search("Opening balance");
  await nav("timeline");
  await root.locator(".sk-timeline").waitFor();
  assert.equal(await root.locator(".sk-stats-total").count(), 0);
  assert.equal(await root.locator(".sk-timeline-task").count(), 0);
  await range.selectOption("history");
  await root.locator(".sk-timeline-task").filter({ hasText: "Opening balance" }).waitFor();
  assert.equal(await root.locator(".sk-stats-total").count(), 0);

  // Supply pending sessions through the fixture shell. No decision is sent.
  await nav("board");
  await scope.selectOption("");
  await range.selectOption("recent");
  await search("");
  await nav("attention");
  await page.route("**/host.js", async route => {
    const response = await route.fetch();
    const shell = (await response.text()).replace("render({})", `render({
      useSessionStatus: select => select(statuses)
    })`);
    await route.fulfill({ response, body: `
      const statuses = new Map(["first", "second"].map(id => [id, { pendingInteraction: {
        key: id, kind: "approval", toolName: "fixture", reason: "Review " + id, answerable: true,
        answer: () => { throw Error("Unexpected decision"); }
      }}]));
      ${shell}` });
  });
  await page.reload();
  await expectRows("Reconcile invoices", "Missing signature", "Awaiting estimates");
  assert.equal((await badge.innerText()).trim(), "5");
  assert.equal((await root.locator(".sk-stats-total").innerText()).trim(), t("{0} 项任务 · {1} 条会话", 3, 2));
  assert.deepEqual(fixture.readState().tasks, before, "Changing views and filters must not write tasks");
}
