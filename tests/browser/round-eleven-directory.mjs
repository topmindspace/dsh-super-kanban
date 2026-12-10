import assert from "node:assert/strict";

// Real project page, SSE, tokens and source commands; only the index is a fixture.
// Hold a completed *old* lookup to prove even a transport ignoring abort is safe.
export async function verifyProjectDirectoryChanges(page, fixture, language = "zh") {
  const en = language === "en";
  const s = en ? { scope: "Filter by project", directory: "Project directory", find: "Find matching tools",
    auto: "Auto-detect tools in this folder", sync: "Auto-sync linked sessions (every 5 min)", connect: "Connect selected (1)" }
    : { scope: "按项目筛选", directory: "项目目录", find: "查找同目录工具", auto: "自动发现同目录工具",
      sync: "自动同步已关联会话（每 5 分钟）", connect: "接入所选工具（1）" };
  const state = fixture.readState(), project = state.projects[0];
  const { scope, directory, tool } = state.localSources[0];
  const a = { scope, tool, directory }, b = { scope, tool: "claude", directory: directory + "/fixture-b" };
  const c = { scope, tool: "antigravity", directory: directory + "/fixture-c" };
  const command = async (op, payload) => {
    const r = await page.request.post(fixture.url + "/super-kanban/api/command", { headers: { Origin: fixture.url }, data: { op, payload } });
    assert.ok(r.ok(), await r.text()); return (await r.json()).data;
  };
  await command("source.preview", b);
  await page.addInitScript(() => {
    localStorage.setItem("sk:project-discovery", "off");
    const nativeFetch = window.fetch.bind(window);
    const v = window.__directoryVisit = { reads: [], writes: [], hold: null, release: null };
    window.fetch = async (input, options) => {
      const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
      const req = path.endsWith("/super-kanban/api/command") && options?.method === "POST" ? JSON.parse(options.body) : null;
      if (req?.op === "source.connectSuggested") v.writes.push(req.payload);
      if (req?.op !== "source.suggest") return nativeFetch(input, options);
      const response = await nativeFetch(input, options), body = await response.json();
      v.reads.push({ ...req.payload, token: body.data?.token, tools: body.data?.tools });
      if (v.hold === req.payload.directory) {
        v.hold = null;
        await new Promise(resolve => { v.release = resolve; });
        v.release = null;
      }
      return Response.json(body, { status: response.status });
    };
  });
  const btn = (node, name) => node.getByRole("button", { name, exact: true });
  const commandTrace = () => page.evaluate(() => ({ reads: window.__directoryVisit.reads, writes: window.__directoryVisit.writes }));
  const section = page.locator(".sk-project-discovery");
  const select = section.getByRole("combobox", { name: s.directory, exact: true });
  const find = btn(section, s.find), connect = btn(section, s.connect);
  const offers = section.locator(".sk-discovery-body");
  const work = offers.getByRole("checkbox", { name: "WorkBuddy", exact: true });
  const claude = offers.getByRole("checkbox", { name: "Claude Code", exact: true });
  const open = async details => {
    await details.waitFor({ state: "attached" });
    if (!await details.evaluate(e => e.open)) await details.locator(":scope > summary").press("Enter");
  };
  const optionsInclude = async (dir, value) => page.waitForFunction(({ dir, value }) =>
    [...document.querySelectorAll(".sk-project-discovery select option")].some(o => o.value === dir) === value, { dir, value });
  try {
    await page.goto(fixture.url + "/?lang=" + language);
    const scopeButton = btn(page.locator(".sk-scope-bar"), project.name), scopePicker = page.getByRole("combobox", { name: s.scope, exact: true });
    await scopeButton.or(scopePicker).first().waitFor();
    if (await scopeButton.isVisible()) await scopeButton.click(); else await scopePicker.selectOption(project.id);
    const toggle = page.locator(".sk-project-strip-meta");
    if (await toggle.getAttribute("aria-expanded") === "false") await toggle.press("Enter");
    await open(section);
    assert.equal(await select.inputValue(), a.directory);
    await select.selectOption(b.directory); await find.click(); await work.waitFor();
    await command("source.preview", c); await optionsInclude(c.directory, true);
    assert.equal(await select.inputValue(), b.directory); assert.ok(await work.isChecked());
    await command("source.disconnect", c); await optionsInclude(c.directory, false);
    assert.equal(await select.inputValue(), b.directory); assert.equal((await commandTrace()).reads.length, 1);

    await select.selectOption(a.directory); await find.waitFor(); assert.equal(await work.count(), 0);
    await page.evaluate(dir => { window.__directoryVisit.hold = dir; }, a.directory);
    await find.click(); await page.waitForFunction(() => Boolean(window.__directoryVisit.release));
    await command("source.disconnect", a);
    const single = section.locator(".sk-discovery-directory");
    await single.filter({ hasText: b.directory }).waitFor();
    assert.equal(await single.textContent(), b.directory); assert.equal(await select.count(), 0);
    assert.equal((await commandTrace()).reads.length, 2, "opt-out must not auto-read the replacement directory");
    await find.click(); await work.waitFor();
    await page.evaluate(() => window.__directoryVisit.release());
    await page.waitForFunction(() => !window.__directoryVisit.release);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.ok(await work.isChecked()); assert.equal(await claude.count(), 0);
    assert.equal(await section.getByRole("alert").count(), 0);
    await offers.getByRole("checkbox", { name: s.sync, exact: true }).uncheck();
    await connect.click();
    await page.waitForFunction(() => !document.querySelector(".sk-project-discovery").open);
    const trace = await commandTrace();
    assert.deepEqual(trace.reads.map(r => [r.directory, r.tools]), [
      [b.directory, ["workbuddy"]], [a.directory, ["claude"]], [b.directory, ["workbuddy"]],
    ]);
    assert.deepEqual(trace.writes, [{ token: trace.reads[2].token, tools: ["workbuddy"], autoRefresh: false }]);
    assert.ok(!fixture.readState().localSources.some(row => row.directory === a.directory));
    assert.ok(fixture.readState().localSources.some(row => row.directory === b.directory && row.tool === "workbuddy" && !row.autoRefresh));

    // A returning later is available to choose again, not a reason to jump back.
    await command("source.preview", a);
    await open(section); await optionsInclude(a.directory, true);
    assert.equal(await select.inputValue(), b.directory);
    await section.getByRole("checkbox", { name: s.auto, exact: true }).check();
    await page.waitForFunction(dir => window.__directoryVisit.reads.some(r => r.directory === dir && !r.refresh), b.directory);
    await select.selectOption(a.directory); await claude.waitFor(); assert.ok(await claude.isChecked());
    assert.equal((await commandTrace()).writes.length, 1);
  } finally { await page.evaluate(() => window.__directoryVisit?.release?.()); }
}
