import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

// Use real commands and two clients on an isolated board. The clipboard is
// local to this page, including when running in the packaged Mini App.
export async function phaseResults(page, url, language = "zh", mini = false, fixture) {
  const t = key => language === "en" ? en[key] : key;
  const api = url + "/super-kanban/api/";
  async function command(op, payload) {
    const res = await page.request.post(api + "command", { headers: { Origin: url }, data: { op, payload } });
    assert.equal(res.status(), 200, await res.text());
    return (await res.json()).data;
  }
  const project = await command("project.create", { name: "Garden tour" });
  const create = (title, fields) => command("task.create", { title, projectId: project.id, ...fields });
  const change = (op, task, fields) => command(op, { id: task.id, expectedCreatedAt: task.createdAt,
    expectedUpdatedAt: task.updatedAt, ...fields });
  const accepted = await change("task.accept", await create("Riverside signs", {
    acceptanceCriteria: "Private address 123 Sample Street, 555 010 0000", notes: "Private notes",
  }));
  const moved = await change("task.move", await create("Visitor checklist"), { status: "done" });
  const text = "Private access problem";
  const issue = await change("task.issue", await create("Open entrance"), { text });
  const solved = await change("task.issue", issue, { text, resolve: true });
  const filename = "private-proof.pdf", key = JSON.stringify(["reported", filename]);
  const map = await create("Garden map", { reportedFiles: [filename] });
  const version = await change("task.delivery", map, { key, versionId: null, action: "register", note: "Private version" });
  await change("task.delivery", version, { key, versionId: version.deliverySeries[0].versions[0].id,
    action: "revise", note: "Private review" });
  await change("task.accept", await create("Hidden work", { projectId: "" }));
  const requests = [];
  const observe = req => {
    if (req.method() === "POST" && req.url().startsWith(api))
      requests.push(req.url() === api + "command" ? req.postDataJSON().op : req.url().slice(api.length));
  };
  await page.addInitScript(() => {
    window.copies = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true,
      value: { writeText: async text => {
        if (window.stall) return new Promise((_, reject) => { window.refuse = reject; });
        window.copies.push(text);
      } } });
    document.execCommand = () => { window.fallback = true; return false; };
  });
  page.on("request", observe);
  try {
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.goto(url + (mini ? "" : "/?lang=" + language));
    await page.locator("[data-sk-view=projects]").press("Enter");
    await page.locator(".sk-project-card").filter({ hasText: project.name }).locator(".sk-project-open").press("Enter");
    const fold = page.locator(".sk-project-strip-meta");
    if (await fold.getAttribute("aria-expanded") === "false") await fold.press("Enter");
    const overview = page.locator(".sk-project-overview .sk-phase-results");
    const row = (root, task) => root.locator(".sk-retro-check").filter({ hasText: task.title });
    const drawer = page.locator(".sk-drawer");
    const toggle = root => root.locator(":scope > summary").press("Enter");
    const query = page.getByLabel(t(mini ? "搜索任务或标签" : "搜索任务、会话或标签"), { exact: true });
    await overview.filter({ hasText: accepted.title }).waitFor();
    assert.equal(await overview.locator("button").count(), 0);
    await toggle(overview);
    await row(overview, moved).waitFor();
    assert.equal(await overview.locator(".sk-retro-check").count(), 4);
    await query.fill(solved.title);
    await row(overview, accepted).waitFor({ state: "detached" });
    assert.equal(await overview.locator(".sk-retro-check").count(), 1);
    await row(overview, solved).press("Enter");
    await drawer.locator(".sk-work-issues summary:focus").waitFor();
    await page.keyboard.press("Escape");
    await row(overview, solved).and(page.locator(":focus")).waitFor();
    await query.fill("");
    await row(overview, accepted).waitFor();

    const launch = page.locator(".sk-project-retro");
    await launch.press("Enter");
    const modal = page.locator(".sk-retro");
    const section = modal.locator(".sk-phase-results");
    await page.setViewportSize({ width: 320, height: 740 });
    await toggle(section);
    for (const [card, key] of [[accepted, "已人工验收"], [moved, "完成未验收"], [solved, "问题已解决"], [map, "版本退修"]])
      assert.ok((await row(section, card).innerText()).includes(t(key)));
    await row(section, accepted).press("Enter");
    await drawer.locator(".sk-task-trace summary:focus").waitFor();
    await page.keyboard.press("Escape");
    await row(section, accepted).and(page.locator(":focus")).waitFor();
    const report = section.locator(".sk-phase-copy");
    await toggle(report);
    const preview = await report.locator("pre").innerText();
    assert.equal(preview.match(/Riverside signs/g).length, 1);
    assert.equal(preview.split("\n").find(line => line.includes("Garden map")),
      language === "en" ? "• “Garden map” · Versions returned" : "• 「Garden map」版本退修");
    assert.match(preview, /\d{4}-\d\d-\d\d/);
    assert.doesNotMatch(preview, /555|private|Hidden work|\.pdf/i);
    if (language === "en") assert.doesNotMatch(preview, /\p{Script=Han}/u);
    assert.deepEqual(await modal.locator(".sk-modal-body,.sk-phase-results,.sk-retro-check,.sk-phase-copy,pre")
      .evaluateAll(nodes => nodes.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className)), []);
    const copy = report.getByRole("button", { name: t("复制阶段汇报"), exact: true });
    await copy.press("Enter");
    assert.deepEqual(await page.evaluate(() => window.copies), [preview]);
    await modal.getByRole("button", { name: t("复制提纲"), exact: true }).press("Enter");
    const outline = await page.evaluate(() => window.copies[1]);
    assert.doesNotMatch(outline, /555|private|Riverside|Open entrance|Garden map|Hidden work|\.pdf/i);
    await page.evaluate(() => { window.stall = true; });
    await copy.press("Enter");
    await change("task.archive", accepted, { archived: true });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await modal.getByRole("alert").waitFor();
    assert.equal(await section.count(), 0);
    await page.evaluate(() => window.refuse());
    assert.equal(await page.evaluate(() => window.fallback), undefined);
    await page.keyboard.press("Escape");
    await launch.and(page.locator(":focus")).waitFor();
    await launch.press("Enter");
    await toggle(section);
    assert.equal(await row(section, accepted).count(), 0);
    assert.deepEqual(requests, []);
    if (fixture?.readState) assert.equal(fixture.readState().tasks.find(row => row.id === moved.id).acceptedAt, undefined);
  } finally { page.off("request", observe); }
}
