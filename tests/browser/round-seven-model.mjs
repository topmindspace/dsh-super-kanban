import assert from "node:assert/strict";

// Two real board surfaces use their normal command endpoint and a disposable
// store. The model catalog alone is synthetic; no provider is ever invoked.
export async function verifyModelRouteConflict(page, fixture, language = "zh") {
  const en = language === "en";
  const copy = en ? { open: "Select model", more: "More board actions", apply: "Apply model", adopt: "Use current model", keep: "Keep my choice" }
    : { open: "选择模型", more: "更多看板操作", apply: "应用模型", adopt: "采用当前模型", keep: "保留我的选择" };
  const other = await page.context().newPage();
  const pairs = ["alpha", "beta", "gamma"].map(id => ({ provider: "fixture-" + id, model: id }));
  const [a,b,c] = pairs;
  const value = p => JSON.stringify([p.provider, p.model]);
  const stored = () => { const s = fixture.readState().settings; return { provider: s.aiProvider, model: s.aiModel }; };
  const catalog = { ok: true, catalogAvailable: true,
    providers: pairs.map(p => ({ id: p.provider, name: p.provider })),
    models: pairs.map(p => ({ provider: p.provider, id: p.model, name: p.model })) };
  const catalogRoute = "**/super-kanban/api/ai/models*";
  const fakeCatalog = route => route.fulfill({ json: catalog });
  const commandRoute = "**/super-kanban/api/command";
  let race = false;
  const writes = [];
  const observe = async route => {
    const data = route.request().postDataJSON();
    if (data.op === "settings.model") {
      writes.push(data.payload);
      if (race) {
        race = false;
        const remote = await other.request.post(fixture.url + "/super-kanban/api/command", {
          headers: { origin: fixture.url }, data: { op: "settings.model", payload: { ...b, expectedRoute: c } },
        });
        assert.equal(remote.status(), 200);
      }
    }
    await route.continue();
  };
  const open = async tab => {
    const direct = tab.getByRole("button", { name: copy.open, exact: true });
    const more = tab.getByRole("button", { name: copy.more, exact: true });
    await direct.or(more).first().waitFor();
    if (await direct.isVisible()) await direct.click();
    else { await more.click(); await tab.getByRole("menuitem", { name: copy.open, exact: true }).click(); }
    const dialog = tab.getByRole("dialog", { name: copy.open });
    const select = dialog.getByRole("combobox");
    await select.locator("option", { hasText: "gamma" }).waitFor({ state: "attached" });
    const button = name => dialog.getByRole("button", { name, exact: true });
    return { dialog, select, button, apply: button(copy.apply) };
  };
  const waitValue = (tab, v) => tab.waitForFunction(s => document.querySelector(".sk-model-select")?.value === s, v);
  const chooseOther = async chosen => {
    const v = await open(other);
    await v.select.selectOption(value(chosen));
    await v.apply.click(); await v.dialog.waitFor({ state: "hidden" });
  };
  try {
    await Promise.all([page.route(catalogRoute, fakeCatalog), other.route(catalogRoute, fakeCatalog), page.route(commandRoute, observe)]);
    await Promise.all([page.goto(fixture.url + "/?lang=" + language), other.goto(fixture.url + "/?lang=" + language)]);
    let v = await open(page);
    assert.ok(await v.apply.isDisabled());
    await chooseOther(a);
    await waitValue(page, value(a));
    assert.ok(await v.apply.isDisabled(), "an untouched window cannot roll back the other provider");
    assert.deepEqual(writes, []);

    await v.select.selectOption(value(c)); await chooseOther(b);
    await v.button(copy.adopt).waitFor();
    assert.equal(await v.select.inputValue(), value(c));
    assert.ok(await v.apply.isDisabled());
    await v.button(copy.adopt).click(); await waitValue(page, value(b));
    assert.ok(await v.apply.isDisabled()); assert.deepEqual(writes, []);
    assert.ok(await v.select.evaluate(node => document.activeElement === node));

    await v.select.selectOption(value(c)); await chooseOther(a);
    await v.button(copy.keep).click(); assert.deepEqual(writes, [], "resolving the conflict does not apply a change");
    await v.apply.click(); await v.dialog.waitFor({ state: "hidden" });
    assert.deepEqual(writes, [{ ...c, expectedRoute: a }]); assert.deepEqual(stored(), c);

    v = await open(page); await v.select.selectOption(""); race = true;
    const rejected = page.waitForResponse(r => r.url().endsWith("/super-kanban/api/command") && r.status() === 409);
    await v.apply.click(); await rejected;
    await v.button(copy.adopt).waitFor(); assert.ok(await v.apply.isDisabled());
    assert.equal(await v.select.inputValue(), ""); assert.deepEqual(stored(), b);
    await v.button(copy.adopt).click(); await waitValue(page, value(b));
    assert.equal(writes.length, 2, "a 409 refresh must never replay a model change");
    assert.deepEqual(writes[1], { provider: "", model: "", expectedRoute: c });
  } finally {
    await page.unroute(commandRoute, observe);
    await page.unroute(catalogRoute, fakeCatalog);
    await other.close();
  }
}
