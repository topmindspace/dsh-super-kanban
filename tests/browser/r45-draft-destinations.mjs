import assert from "node:assert/strict";

// An independent synthetic owner restores board snapshots via the actual API.
// Exercise what the open editor *shows* as well as what the server writes.
export async function verifyDraftDestinations(page, fixture, language = "zh") {
  const en = language === "en", w = (zh, english) => en ? english : zh;
  const btn = (root, name) => root.getByRole("button", { name, exact: true });
  const act = async (op, payload) => {
    const response = await page.request.post(fixture.url + "/super-kanban/api/command",
      { headers: { Origin: fixture.url }, data: { op, payload } });
    assert.ok(response.ok(), await response.text()); return (await response.json()).data;
  };
  const restore = async state => {
    const backup = { state };
    await act("backup.restore", { backup, ...await act("backup.preview", { backup }) });
  };
  const original = fixture.readState(), p = original.projects[0];
  const ws = { id: "fixture-destination", title: "Destination", source: "discovered", path: "/synthetic/destination", included: true };
  original.workspaces = [ws]; original.tasks[0].evidence = [{ id: "quoted", kind: "assistant",
    text: "Compact summary", quote: "Kestrel green archive" }];
  await restore(original);
  const writes = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url().endsWith("/super-kanban/api/command")) {
      const {op} = request.postDataJSON(); if (["project.update","project.create","task.create"].includes(op)) writes.push(op);
    }
  });
  await page.setViewportSize({ width: 1220, height: 820 });
  await page.goto(fixture.url + "/?lang=" + language);
  const card = page.locator('.sk-card[data-task-id="t_delivery"] .sk-card-open');
  await card.waitFor();
  const search = page.getByRole("textbox", { name: w("搜索任务、会话或标签", "Search tasks, sessions or tags"), exact: true });
  await search.fill("not-on-any-fixture-card"); await card.waitFor({state:"hidden"});
  await search.fill("kestrel green"); await card.waitFor(); await search.fill("");

  const label = w("新建任务","New task");
  await btn(page, label).first().click();
  const newCard = page.getByRole("dialog", {name: label, exact: true});
  const title = newCard.getByLabel(w("标题","Title"), {exact:true});
  await title.fill("Retain this task draft"); await btn(newCard, "Destination").click();
  await newCard.getByText(w("项目、到期日与备注","Project, due date and notes"),{exact:true}).click();
  const projectSelect = newCard.getByLabel(w("项目","Project"),{exact:true});
  await projectSelect.selectOption(p.id);
  const gone = structuredClone(original); gone.projects = []; gone.workspaces = []; gone.localSources = [];
  for (const task of gone.tasks) task.projectId = null;
  await restore(gone);
  const saveCard = btn(newCard, w("创建任务","Create task"));
  await newCard.getByRole("alert").filter({hasText:w("原工作区已不可用","This workspace is no longer available")}).waitFor();
  assert.ok(await saveCard.isDisabled());
  const workspaceSelect = newCard.getByLabel(w("工作区（可选）","Workspace (optional)"),{exact:true});
  assert.equal(await workspaceSelect.inputValue(),ws.id);
  assert.equal(await projectSelect.inputValue(),p.id);
  await page.setViewportSize({width:320,height:730});
  assert.ok(await newCard.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await title.press("Enter");
  assert.deepEqual(writes,[]);
  assert.equal(await title.inputValue(),"Retain this task draft");
  await workspaceSelect.selectOption("");
  assert.ok(await saveCard.isDisabled());
  await projectSelect.selectOption(""); await saveCard.click(); await newCard.waitFor({state:"hidden"});
  const created = fixture.readState().tasks.find(task=>task.title==="Retain this task draft");
  assert.ok(created); assert.equal(created.workspaceId,null); assert.equal(created.projectId,null);
  assert.deepEqual(writes,["task.create"]);

  // Start a clean page for the next task (no previously opened card drawer).
  await restore(original); await page.setViewportSize({width:1220,height:820}); await page.reload();
  const projects = btn(page,w("项目","Projects")), more = page.getByRole("combobox",{name:w("更多视图","More views"),exact:true});
  await projects.or(more).first().waitFor();
  if (await projects.isVisible()) await projects.click(); else await more.selectOption("projects");
  const openEdit = async (name = p.name) => {
    await btn(page, w("更多项目操作：","Project actions: ")+name).click();
    await page.getByRole("menuitem",{name:w("编辑","Edit"),exact:true}).click();
  };
  await openEdit();
  const editor = page.getByRole("dialog",{name:w("编辑项目","Edit project"),exact:true});
  const notes = editor.getByLabel(w("项目备注","Project notes"),{exact:true});
  await notes.fill("Keep my draft when the project disappears");
  if (en) await page.setViewportSize({width:320,height:730});
  await restore(gone);
  const alert = editor.getByRole("alert").filter({hasText:w("草稿仍可复制","You can copy this draft")});
  await alert.waitFor();
  assert.equal(await notes.inputValue(),"Keep my draft when the project disappears");
  const saveProject = btn(editor,w("保存项目","Save project")); assert.ok(await saveProject.isDisabled());
  // Seeing the original project disappear is terminal even if the same ID reappears.
  const returned = structuredClone(original); returned.projects[0].notes = "Other owner's restored text"; returned.projects[0].name = "Returned project";
  await restore(returned); await btn(page,w("更多项目操作：","Project actions: ")+returned.projects[0].name).waitFor({state:"attached"});
  await editor.evaluate(form=>form.requestSubmit());
  assert.ok(await saveProject.isDisabled()); assert.ok(await alert.isVisible()); assert.deepEqual(writes,["task.create"]);
  assert.equal(await notes.inputValue(),"Keep my draft when the project disappears");
  assert.ok(await editor.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await btn(editor,w("取消","Cancel")).click(); await btn(editor,w("确认放弃草稿","Confirm discard")).click(); await editor.waitFor({state:"hidden"});
  await openEdit(returned.projects[0].name); assert.equal(await notes.inputValue(),returned.projects[0].notes);
  assert.ok(await saveProject.isEnabled());
}
