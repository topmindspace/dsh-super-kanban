import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

// Exercise both hosts with their public commands, isolated state and keyboard.
export async function projectDigest(page, url, language = "zh", mini = false, fixture) {
  const t = key => language === "en" ? en[key] : key;
  const api = url + "/super-kanban/api/";
  const command = async (op, payload) => {
    const res = await page.request.post(api + "command", { headers: { Origin: url }, data: { op, payload } });
    assert.ok(res.ok(), await res.text());
    return (await res.json()).data;
  };
  const project = await command("project.create", { name: "Gallery tour" });
  const create = (title, fields) => command("task.create", { projectId: project.id, title, ...fields });
  const modify = (op, task, fields) => command(op, { id: task.id, expectedCreatedAt: task.createdAt,
    expectedUpdatedAt: task.updatedAt, ...fields });
  const [soon, late] = await page.evaluate(() => [2, 4].map(offset => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, "0")).join("-");
  }));
  const proof = await create("Color proof", { dueDate: late, notes: "Private print notes" });
  const print = await create("Wall poster", { dueDate: soon });
  await command("task.relate", { id: print.id, type: "depends_on", taskId: proof.id });
  await modify("task.accept", await create("Gallery map", { acceptanceCriteria: "Private criterion" }));
  await modify("task.move", await create("Gallery map"), { status: "done" });
  await modify("task.accept", await create("Private outside", { projectId: "" }));
  const requests = [];
  const observe = req => {
    if (req.method() === "POST" && req.url().startsWith(api))
      requests.push(req.url() === api + "command" ? req.postDataJSON().op : req.url().slice(api.length));
  };
  await page.addInitScript(() => {
    window.copied = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true,
      value: { writeText: async text => { window.copied.push(text); } } });
  });
  page.on("request", observe);
  try {
    await page.setViewportSize({ width: 1280, height: 840 });
    await page.goto(url + (mini ? "" : "/?lang=" + language));
    await page.locator("[data-sk-view=projects]").press("Enter");
    await page.locator(".sk-project-card").filter({ hasText: project.name }).locator(".sk-project-open").press("Enter");
    const fold = page.locator(".sk-project-strip-meta");
    if (await fold.getAttribute("aria-expanded") === "false") await fold.press("Enter");
    const home = page.locator(".sk-project-overview");
    const toggle = root => root.locator(":scope > summary").press("Enter");
    const section = home.locator(".sk-phase-results");
    await section.filter({ hasText: t("项目简报") }).waitFor();
    await home.locator(".sk-overview-next").filter({ hasText: proof.title }).waitFor();
    await toggle(section);
    const rows = section.locator(".sk-retro-check");
    await rows.nth(2).waitFor();
    assert.equal(await rows.count(), 3);
    assert.equal((await home.innerText()).split(proof.title).length, 2);
    assert.doesNotMatch(await section.innerText(), /Private/);
    assert.ok((await rows.first().innerText()).includes(late));
    assert.ok((await rows.first().innerText()).includes(soon));
    const query = page.getByLabel(t(mini ? "搜索任务或标签" : "搜索任务、会话或标签"), { exact: true });
    await query.fill(print.title);
    await rows.filter({ hasText: print.title }).waitFor();
    assert.doesNotMatch(await section.innerText(), /Color proof|Gallery map|Private/);
    assert.ok(!(await section.innerText()).includes(late));
    assert.ok((await section.innerText()).includes(t("前置任务待核实")));
    await query.fill("");
    await rows.filter({ hasText: proof.title }).waitFor();
    await page.locator(".sk-project-retro").press("Enter");
    const dialog = page.locator(".sk-retro"), digest = dialog.locator(".sk-phase-results");
    await page.setViewportSize({ width: 320, height: 740 });
    await toggle(digest);
    const row = digest.locator(".sk-retro-check").filter({ hasText: proof.title });
    await row.press("Enter");
    await page.locator(".sk-drawer .sk-date-trigger:focus").waitFor();
    await page.keyboard.press("Escape");
    await row.and(page.locator(":focus")).waitFor();
    await digest.getByRole("heading", { name: t("等你决定"), exact: true }).waitFor();
    const maps = digest.locator(".sk-retro-check").filter({ hasText: "Gallery map" });
    const labels = await maps.locator("strong").allTextContents();
    assert.deepEqual(labels.sort(), ["Gallery map · #1", "Gallery map · #2"]);
    const accepted = maps.filter({ hasText: t("已人工验收") });
    await accepted.press("Enter");
    await page.locator(".sk-drawer .sk-task-trace summary:focus").waitFor();
    await page.keyboard.press("Escape");
    await accepted.and(page.locator(":focus")).waitFor();
    const report = digest.locator(".sk-phase-copy");
    await toggle(report);
    const preview = await report.locator("pre").innerText();
    assert.equal(preview.split(proof.title).length, 2);
    assert.doesNotMatch(preview, /Private/);
    if (language === "en") assert.doesNotMatch(preview, /\p{Script=Han}/u);
    assert.deepEqual(await page.evaluate(() => window.copied), []);
    await report.locator("button").press("Enter");
    await dialog.getByRole("button", { name: t("复制提纲"), exact: true }).press("Enter");
    const [copy, outline] = await page.evaluate(() => window.copied);
    assert.equal(copy, preview);
    assert.doesNotMatch(outline, /Private|Color proof|Wall poster|Gallery map/);
    assert.deepEqual(await digest.locator("summary,.sk-digest-group,.sk-retro-check,pre").evaluateAll(
      nodes => nodes.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className)), []);
    assert.deepEqual(requests, []);
    if (fixture?.readState) assert.equal(fixture.readState().tasks.find(row => row.id === proof.id).dueDate, late);
  } finally { page.off("request", observe); }
}
