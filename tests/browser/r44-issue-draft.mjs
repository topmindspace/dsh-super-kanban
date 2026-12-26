import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Real fixture board/command handling, synthetic native draft input. No model,
// transcript, source tree, real user workspace or third-party host is involved.
export async function verifyIssueDraft(page, fixture, lang = "zh") {
  const en = lang === "en", endpoint = fixture.url + "/super-kanban/api/command";
  const act = async (op, payload) => {
    const reply = await page.request.post(endpoint, { headers: { Origin: fixture.url }, data: { op, payload } });
    assert.equal(reply.status(), 200, await reply.text());
    return (await reply.json()).data;
  };
  const home = path.resolve(fixture.readState().localSources[0].directory);
  assert.equal(path.dirname(home), path.resolve(os.tmpdir()));
  assert.match(path.basename(home), /^kanban-browser-/);
  const ws = "fixture-ws";
  fs.writeFileSync(path.join(home, "storages", "workspace.json"), JSON.stringify({
    global: { workspaceIds: [ws] },
    tables: { workspaces: { [ws]: { title: "Draft workspace", path: home, sessionIds: ["draft-a", "draft-b"] } } },
  }), { flag: "wx" });
  const card = await act("task.create", { sessionId: "draft-a", title: "Check panel layout", notes: "private unrelated notes" });
  const selected = "Sidebar footer overlaps", sibling = "Unrelated navigation issue";
  await act("task.issue", { id: card.id, text: sibling });
  await act("task.issue", { id: card.id, text: selected });
  // Keep the displayed model frozen, as if another window resolved the issue
  // just before our board poll. The authoritative command still sees the edit.
  const state = await (await page.request.get(fixture.url + "/super-kanban/api/state")).json();
  await page.route("**/super-kanban/api/state*", route => route.fulfill({ json: state }));
  const calls = []; let legacy = false;
  await page.route("**/super-kanban/api/command", route => {
    const op = route.request().postDataJSON().op;
    calls.push(op);
    if (legacy && op === "task.continuePrompt") return route.fulfill({ json: { ok: true, data: { prompt: "private unrelated notes" } } });
    return route.continue();
  });
  await page.route("**/host.js", async route => {
    const response = await route.fetch(), original = await response.text();
    const probe = `window.__placements=[];window.__bindingReads=0;
      const issueServices={layout:{panelInfo:{getSnapshot:()=>({activePanelId:null})}},
        sidebarRight:{mounted:{getSnapshot:()=>"draft-a"}},
        uiWorkspace:{async openWorkspace(id,prepare){prepare("occupied");window.__leftBoard=true;}},
        sessions:{binding:id=>{++window.__bindingReads;return window.__holdBinding ? null : {id};}},conversation:{input:{requestDraftInitialization:(binding,draft)=>{
          if(binding.id==="occupied" && draft.whenDraftExists==="keep")return "preserved";
          window.__placements.push([binding.id,draft.prompt,draft.whenDraftExists]);return "applied";}}}};
    `;
    assert.ok(original.includes(" : undefined,"));
    await route.fulfill({ response, body: probe + original.replace(" : undefined,", " : issueServices[name],") });
  });
  await page.setViewportSize({ width: 1050, height: 850 });
  await page.goto(fixture.url + "/?lang=" + lang);
  const row = page.locator('.sk-card[data-task-id="'+card.id+'"] .sk-card-open');
  const modal = page.getByRole("dialog", { name: en ? "Draft a response" : "起草处理方案", exact: true });
  const entry = page.getByRole("button", { name: (en ? "Draft a response to: " : "起草处理方案：") + selected, exact: true });
  const draft = modal.locator(".sk-continue-textarea");
  const place = modal.getByRole("button", { name: en ? "Place in session" : "放入会话", exact: true });
  const button = (root, label) => root.getByRole("button", { name: label, exact: true });
  const open = async () => {
    await page.setViewportSize({ width: 1050, height: 850 });
    await row.click();
    await page.setViewportSize({ width: en ? 320 : 405, height: 850 });
    await entry.click();
    await page.waitForFunction(issue => document.querySelector(".sk-continue-textarea")?.value.includes(issue), selected);
  };
  await open();
  assert.doesNotMatch(await draft.inputValue(), /Unrelated navigation issue|private unrelated notes/);
  assert.equal(await modal.getByText(en ? "AI polish" : "AI 润色", { exact: true }).count(), 0);
  assert.deepEqual(await page.evaluate(()=>window.__placements), []);
  assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await draft.fill("Inspect the footer at 320 pixels.");
  await place.click(); await modal.waitFor({ state: "hidden" });
  assert.deepEqual(await page.evaluate(()=>window.__placements), [["draft-a", "Inspect the footer at 320 pixels.", "keep"]]);
  assert.deepEqual(calls, ["task.continuePrompt","task.continuePrompt"]);
  assert.ok(fixture.readState().tasks.find(t=>t.id===card.id).issues.some(issue=>issue.text===selected));

  await open(); await draft.fill("Preserve my proposed steps.");
  await act("task.issue", { id: card.id, text: selected, resolve: true });
  await place.click(); await modal.getByRole("status").filter({hasText:en ? "could not be verified" : "未能核实原问题"}).waitFor();
  assert.ok(await place.isDisabled()); assert.equal(await draft.inputValue(), "Preserve my proposed steps.");
  assert.equal((await page.evaluate(()=>window.__placements)).length,1);
  assert.deepEqual(calls, Array(4).fill("task.continuePrompt"));
  await button(modal, en ? "Cancel" : "取消").click(); await button(modal, en ? "Confirm discard" : "确认放弃草稿").click();
  await modal.waitFor({ state: "hidden" });
  legacy = true; await entry.click();
  await modal.getByRole("status").filter({hasText:en ? "could not be verified" : "未能核实原问题"}).waitFor();
  assert.ok(await place.isDisabled()); assert.equal(await modal.locator(".sk-continue-textarea").inputValue().then(x=>x.includes(selected)), true);
  assert.doesNotMatch(await draft.inputValue(), /private unrelated/);
  assert.equal((await page.evaluate(()=>window.__placements)).length,1);
  assert.deepEqual(calls, Array(5).fill("task.continuePrompt"));
  // Ordinary continuation uses the same boundary as an issue draft: while the
  // retained DSH input is not ready, another window can archive the source card.
  legacy = false;
  await page.unroute("**/super-kanban/api/state*");
  await page.setViewportSize({width:1180,height:850}); await page.reload();
  await row.click({button:"right"});
  await page.getByRole("menuitem",{name:en ? "Continue this task" : "继续此任务",exact:true}).click();
  const ordinary = page.getByRole("dialog",{name:en ? "Continue this task" : "继续此任务",exact:true});
  const ordinaryDraft = ordinary.locator(".sk-continue-textarea");
  const insert = button(ordinary,en ? "Place in session" : "放入会话");
  await insert.waitFor(); await ordinaryDraft.fill("preserve this handoff");
  await page.setViewportSize({width:320,height:640});
  await ordinary.locator(".sk-draft-to").click();
  const targets = ordinary.locator(".sk-continue-target button");
  await targets.last().click();
  await button(ordinary, en ? "Create and place" : "新建并放入").click();
  const notice = ordinary.locator(".sk-modal-foot [role=status]");
  await notice.waitFor();
  assert.match(await notice.innerText(), en ? /unsent draft/ : /已有未发送的草稿/);
  assert.ok(await notice.evaluate(el => {
    const box = el.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight &&
      el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1;
  }), "the preserved-draft warning must be fully visible without scrolling");
  assert.equal(await page.evaluate(() => window.__leftBoard), undefined);
  assert.equal(await ordinaryDraft.inputValue(), "preserve this handoff");
  await targets.first().click();
  assert.equal(await notice.count(), 0);
  await page.setViewportSize({width:1180,height:850});
  await page.evaluate(() => { window.__holdBinding=true; window.__bindingReads=0; });
  await insert.click(); await page.waitForFunction(() => window.__bindingReads>0);
  await act("task.archive",{id:card.id,archived:true});
  await ordinary.getByRole("status").filter({hasText:en ? "original task was archived" : "原任务已归档"}).waitFor();
  await page.evaluate(() => { window.__holdBinding=false; });
  await page.waitForFunction(() => !document.querySelector(".sk-continue-textarea").readOnly);
  assert.deepEqual(await page.evaluate(()=>window.__placements),[],"must not write after learning the source was archived");
  assert.ok(await insert.isDisabled()); assert.equal(await ordinaryDraft.inputValue(),"preserve this handoff");

}
