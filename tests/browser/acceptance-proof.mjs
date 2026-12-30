import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

export async function acceptanceProof(page, url, language = "zh", mini = false, fixture) {
  const t = key => language === "en" ? en[key] : key;
  const api = url + "/super-kanban/api/";
  const post = async (endpoint, data) => {
    const response = await page.request.post(api + endpoint, { headers: { Origin: url }, data });
    assert.equal(response.status(), 200, await response.text());
    return (await response.json()).data;
  };
  const command = (op, payload) => post("command", { op, payload });
  const location = "reports/guide.txt", key = JSON.stringify(["reported", location]);
  const task = await command("task.create", { title: "Exhibit guide", status: "in_progress",
    acceptanceCriteria: "Windows tests pass\nLinux tests pass\nPrint the guide\nDelivery to 123 Sample Street, 555 010 0000",
    notes: "Windows tests passed: 0 of 8\nLinux tests passed: 9/9\nPrivate notes", reportedFiles: [location] });
  const base = card => ({ id: task.id, expectedCreatedAt: task.createdAt, expectedUpdatedAt: card.updatedAt });
  const revised = await command("task.issue", { ...base(task), text: "Private issue" });
  const first = await command("task.delivery", { ...base(revised), key, versionId: null, action: "register", note: "Print the guide" });
  const versionId = first.deliverySeries[0].versions[0].id;
  const content = "Private copy <b>plain text</b>";
  await post("delivery-files", { ...base(first), key, versionId, action: "attach", name: "Original.txt",
    base64: Buffer.from(content).toString("base64") });
  const requested = [];
  const observe = req => {
    if (req.method() === "POST" && req.url().startsWith(api)) requested.push(req.postDataJSON());
  };
  const button = (root, name) => root.getByRole("button", { name: t(name), exact: true });
  const drawer = page.locator(".sk-drawer");
  const proof = drawer.locator(".sk-acceptance-proof");
  const entry = proof.locator(".sk-proof-file");
  const view = button(entry, "核验并查看副本");
  const summary = proof.locator("details").filter({ has: page.locator("textarea") });
  const actions = drawer.locator(".sk-version-actions");
  const gate = button(actions, "仅验收整项");
  const archive = "**/super-kanban/api/delivery-files";
  const hold = Promise.withResolvers();
  const delay = async route => {
    if (route.request().postDataJSON().action !== "read") return route.continue();
    await hold.promise;
    await route.continue().catch(() => {});
  };
  await page.setViewportSize({ width: 1280, height: 810 });
  await page.goto(url + (mini ? "" : "/?lang=" + language));
  if (mini) await page.locator("[data-sk-view=board]").click();
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { async writeText(text) { window.proofCopy = text; } } }));
  page.on("request", observe);
  try {
    await page.locator('.sk-card[data-task-id="' + task.id + '"] .sk-card-open').press("Enter");
    await page.setViewportSize({ width: 320, height: 690 });
    await proof.locator(":scope > summary").press("Enter");
    await view.waitFor();
    assert.ok(await gate.isDisabled());
    assert.deepEqual(await proof.locator("ol > li").evaluateAll(nodes => nodes.map(node => node.dataset.state)),
      ["pending", "reported", "missing", "missing"]);
    assert.match(await proof.locator("ol > li").nth(2).innerText(), /v1/);
    assert.equal(await entry.getAttribute("data-source"), "reported");
    assert.equal(await button(entry, "核对原文件").count(), 0);
    assert.equal(await button(entry, "在 DSH 中预览").count(), 0);
    assert.deepEqual(requested, []);
    await page.route(archive, route => route.fulfill({ status: 403, json: { ok: false } }), { times: 1 });
    await view.press("Enter");
    await entry.getByRole("status").filter({ hasText: t("无权限") }).waitFor();
    assert.equal(await entry.locator("pre").count(), 0);
    await view.press("Enter");
    await entry.locator("pre").waitFor();
    assert.equal(await entry.locator("pre").textContent(), content);
    assert.equal(await entry.locator("pre b").count(), 0);
    assert.deepEqual(requested.map(row => row.action), ["list", "list", "read"]);
    assert.equal(requested.at(-1).versionId, versionId);
    assert.ok(await gate.isDisabled());
    await summary.locator("summary").press("Enter");
    const value = await summary.locator("textarea").inputValue();
    assert.doesNotMatch(value, /555|Sample|Private|guide|Original|Windows|Linux/);
    assert.ok(value.includes(t("副本可读，校验一致")));
    if (language === "en") assert.doesNotMatch(value, /\p{Script=Han}/u);
    await button(summary, "复制核对摘要").press("Enter");
    assert.equal(await page.evaluate(() => window.proofCopy), value);
    assert.deepEqual(await drawer.locator(".sk-acceptance-proof,.sk-proof-review,.sk-proof-file,pre")
      .evaluateAll(nodes => nodes.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className)), []);
    await button(proof, "补充验证结果").press("Enter");
    await page.locator(".sk-progress-dialog").waitFor();
    await page.keyboard.press("Escape");
    await proof.locator("button:focus").waitFor();
    await button(entry, "收起副本").press("Enter");

    // A second owner registers a replacement while the old read is in flight.
    await actions.getByRole("checkbox").check();
    await page.route(archive, delay);
    const reading = page.waitForRequest(req => req.url() === api + "delivery-files" && req.postDataJSON()?.action === "read");
    await view.press("Enter");
    await reading;
    const replaced = await command("task.delivery", { ...base(first), key, versionId, action: "register", note: "Second edition" });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await entry.filter({ hasText: "Second edition" }).waitFor();
    hold.resolve();
    assert.ok(await gate.isDisabled());
    assert.equal(await actions.getByRole("checkbox").isChecked(), false);
    await view.press("Enter");
    await entry.getByRole("status").filter({ hasText: t("未保存副本") }).waitFor();
    assert.equal(await entry.locator("pre").count(), 0);
    assert.ok(requested.every(row => ["list", "read"].includes(row.action)));
    const state = fixture?.readState ? fixture.readState() : await (await page.request.get(api + "state")).json();
    const final = state.tasks.find(item => item.id === task.id);
    assert.equal(final.updatedAt, replaced.updatedAt);
    assert.equal(final.acceptedAt, undefined);
    assert.equal(final.issues.length, 1);
  } finally {
    hold.resolve();
    page.off("request", observe);
    await page.unroute(archive, delay);
  }
}
