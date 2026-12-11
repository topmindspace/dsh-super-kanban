import assert from "node:assert/strict";

// Real HTTP handler and temporary on-disk board. Only the delivery of selected
// responses is simulated. No actual DSH board, model call or external request.
export async function verifyProjectCreateRetry(page, fixture, language = "zh") {
  const en = language === "en";
  const s = en ? { projects: "Projects", more: "More views", create: "New project", field: "Project name",
    notes: "Project notes", save: "Save project", retry: "Check and retry creation", leave: "Return to project list" }
    : { projects: "项目", more: "更多视图", create: "新建项目", field: "项目名称", notes: "项目备注",
      save: "保存项目", retry: "核对并重试创建", leave: "返回项目列表核对" };
  const btn = (where, name) => where.getByRole("button", { name, exact: true });
  const openProjects = async tab => {
    await tab.goto(fixture.url + "/?lang=" + language);
    const create = btn(tab, s.create), direct = btn(tab, s.projects), more = tab.getByRole("combobox", { name: s.more, exact: true });
    await create.or(direct).or(more).first().waitFor();
    if (!await create.isVisible()) {
      if (await direct.isVisible()) await direct.click(); else await more.selectOption("projects");
    }
    await create.waitFor();
  };
  const openDraft = async (tab, title, notes) => {
    await btn(tab, s.create).click();
    const d = tab.getByRole("dialog", { name: s.create, exact: true });
    const field = d.getByLabel(s.field, { exact: true }), body = d.locator("textarea.sk-textarea");
    await field.fill(title); await body.fill(notes);
    return { d, field, body, save: btn(d, s.save), retry: btn(d, s.retry), leave: btn(d, s.leave) };
  };
  const matches = name => fixture.readState().projects.filter(p => p.name === name);
  const command = async (op, payload) => {
    const r = await page.request.post(fixture.url + "/super-kanban/api/command", { headers: { Origin: fixture.url }, data: { op, payload } });
    assert.ok(r.ok(), await r.text()); return (await r.json()).data;
  };
  // Intercept delivery in the page *after* native fetch has completed. This
  // keeps the actual POST and SQLite-free board writes intact and, unlike a
  // suspended Playwright route, cannot be resumed twice during teardown.
  const install = (tab, legacy) => tab.addInitScript(({ legacy }) => {
    const nativeFetch = window.fetch.bind(window);
    const control = window.__testProjectReceipt = { next: "after", release: null, writes: [] };
    if (!legacy) Object.defineProperty(crypto, "randomUUID", { configurable: true, value: undefined });
    window.fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
      if (legacy && path.endsWith("/super-kanban/api/state")) {
        const real = await nativeFetch(input, init);
        if (real.status !== 200) return real;
        const body = await real.json();
        if (legacy === "receipts-only") delete body.capabilities.projectCreateMissingGuard;
        else delete body.capabilities;
        return Response.json(body);
      }
      const data = path.endsWith("/super-kanban/api/command") && init?.method === "POST" ? JSON.parse(init.body) : null;
      if (!["project.create", "project.retryCreate"].includes(data?.op)) return nativeFetch(input, init);
      if (data.op === "project.retryCreate" && !Object.hasOwn(data.payload, "ifMissingAt")) throw new Error("missing retry guard");
      control.writes.push(data.payload);
      const kind = control.next; control.next = null; control.release = null;
      if (kind === "after") {
        const actual = await nativeFetch(input, init);
        if (!actual.ok) return actual;
        await actual.text();
        if (!legacy) await new Promise(resolve => { control.release = resolve; });
        throw new TypeError("fixture lost the response after persistence");
      }
      if (kind === "before") throw new TypeError("fixture did not send the request");
      if (kind === "invalid") return Response.json({ ok: false, error: "invalid-input", message: "fixture validation" }, { status: 400 });
      return nativeFetch(input, init);
    };
  }, { legacy });
  const writes = (tab = page) => tab.evaluate(() => window.__testProjectReceipt.writes);
  const guardedReplay = ([first, retry]) => {
    const { ifMissingAt, ...original } = retry;
    assert.ok(Number.isFinite(Date.parse(ifMissingAt)), "retry carries the initial board revision");
    assert.deepEqual(original, first, "the first create had no guard, and the retry used the exact same intent");
  };
  const failNext = next => page.evaluate(kind => { window.__testProjectReceipt.next = kind; }, next);
  await install(page, false);
  try {
    await openProjects(page);
    const title = "Intent retry fixture", notes = "Original notes";
    let v = await openDraft(page, title, notes);
    await v.save.click(); await page.waitForFunction(() => Boolean(window.__testProjectReceipt.release));
    assert.ok(await v.field.isDisabled()); assert.ok(await v.body.isDisabled());
    const existing = matches(title); assert.equal(existing.length, 1);
    await v.d.evaluate(el => el.requestSubmit()); assert.equal((await writes()).length, 1);
    await page.keyboard.press("Escape"); assert.ok(await v.d.isVisible());
    await page.evaluate(() => window.__testProjectReceipt.release()); await v.retry.waitFor();
    assert.ok(await v.field.isDisabled()); await page.keyboard.press("Escape"); assert.ok(await v.d.isVisible());
    assert.equal(await v.body.inputValue(), notes);
    await command("project.update", { id: existing[0].id, patch: { notes: "Edited in another window" } });
    await v.retry.click(); await v.d.waitFor({ state: "hidden" });
    assert.equal(matches(title).length, 1); assert.equal(matches(title)[0].notes, "Edited in another window");
    const first = await writes(); guardedReplay(first); assert.equal(existing[0].id, "p_" + first[0].requestId);

    // A fresh intentionally identical form is a different project, not a title-based merge.
    v = await openDraft(page, title, notes); await v.save.click(); await v.d.waitFor({ state: "hidden" });
    assert.equal(matches(title).length, 2); assert.notEqual((await writes())[2].requestId, first[0].requestId);

    await failNext("before"); v = await openDraft(page, "Never reached host", notes); await v.save.click();
    await v.retry.waitFor(); assert.equal(matches("Never reached host").length, 0);
    await v.retry.click(); await v.d.waitFor({ state: "hidden" });
    assert.equal(matches("Never reached host").length, 1); const retried = await writes(); guardedReplay(retried.slice(3, 5));
    await failNext("invalid"); v = await openDraft(page, "Rejected fixture", notes); await v.save.click();
    await v.d.getByRole("alert").filter({ hasText: "fixture validation" }).waitFor();
    assert.equal(await v.field.isDisabled(), false); await v.field.fill("Corrected fixture"); await v.save.click();
    await v.d.waitFor({ state: "hidden" }); assert.equal(matches("Corrected fixture").length, 1);
    const corrected = await writes(); assert.notEqual(corrected[5].requestId, corrected[6].requestId);

    // The owner restored an earlier board while the first success reply was in flight.
    const backup = { state: fixture.readState() }, baseline = backup.state.savedAt;
    await failNext("after"); v = await openDraft(page, "Restored away", notes); await v.save.click();
    await page.waitForFunction(() => Boolean(window.__testProjectReceipt.release));
    await command("backup.restore", { backup, ...await command("backup.preview", { backup }) });
    assert.equal(matches("Restored away").length, 0);
    await page.evaluate(() => window.__testProjectReceipt.release()); await v.retry.click();
    await v.d.getByRole("alert").filter({ hasText: en ? "Nothing will be resubmitted" : "不会再次提交" }).waitFor();
    assert.equal(await v.retry.count(), 0);
    assert.equal((await writes()).at(-1).ifMissingAt, baseline);
    assert.equal(matches("Restored away").length, 0, "a stale retry does not recreate the project");
    await v.leave.click(); await v.d.waitFor({ state: "hidden" });

    // Both pre-receipt and receipts-without-guard hosts still create normally;
    // neither can safely retry a missing project when confirmation was lost.
    for (const legacy of [true, "receipts-only"]) {
      const old = await page.context().newPage();
      try {
        await install(old, legacy);
        await openProjects(old);
        const lostTitle = "Old host lost " + legacy, knownTitle = "Old host acknowledged " + legacy;
        const lost = await openDraft(old, lostTitle, notes); await lost.save.click(); await lost.leave.waitFor();
        assert.equal(await lost.retry.count(), 0); await old.keyboard.press("Escape"); assert.ok(await lost.d.isVisible());
        await lost.leave.click(); await lost.d.waitFor({ state: "hidden" }); assert.equal(matches(lostTitle).length, 1);
        const known = await openDraft(old, knownTitle, notes); await known.save.click(); await known.d.waitFor({ state: "hidden" });
        assert.equal(matches(knownTitle).length, 1);
        assert.ok((await writes(old)).every(payload => Object.hasOwn(payload, "requestId") === (legacy === "receipts-only")));
      } finally { await old.close(); }
    }
  } finally { await page.evaluate(() => window.__testProjectReceipt?.release?.()); }
}
