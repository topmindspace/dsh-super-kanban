import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export async function verifyContinuationDestination(page, fixture) {
  const home = path.resolve(fixture.readState().localSources[0].directory);
  assert.equal(path.dirname(home), path.resolve(os.tmpdir()));
  assert.match(path.basename(home), /^kanban-browser-/);
  const registry = path.join(home, "storages", "workspace.json");
  const keep = "workspace-kept", picked = "workspace-picked";
  for (const id of [keep, picked]) fs.mkdirSync(path.join(home, id));
  const write = (workspaceIds) => fs.writeFileSync(registry, JSON.stringify({ global: { workspaceIds }, tables: {
    workspaces: Object.fromEntries(workspaceIds.map(id => [id, { title: id, path: path.join(home, id), sessionIds: [] }])),
  } }));
  const state = fixture.readState();
  state.tasks[0].sessions[0].title = state.tasks[0].sessions[1].title = "本周报告";
  const backup = { state };
  const command = async (op, payload) => {
    const res = await page.request.post(fixture.url + "/super-kanban/api/command", {
      headers: { Origin: fixture.url }, data: { op, payload },
    });
    assert.ok(res.ok(), op);
    return (await res.json()).data;
  };
  await command("backup.restore", { backup, ...await command("backup.preview", { backup }) });
  write([keep, picked]);
  await page.goto(fixture.url);
  await page.locator('.sk-card[data-task-id="t_delivery"] .sk-card-open').click();
  await page.locator(".sk-drawer").getByRole("button", { name: "起草检查清单" }).click();
  const dialog = page.getByRole("dialog", { name: "继续此任务" });
  const draft = dialog.getByRole("textbox", { name: "继续任务的提示词" });
  const place = dialog.getByRole("button", { name: "放入会话", exact: true });
  const waitEnabled = button => button.and(dialog.locator("button:enabled")).waitFor();
  await page.waitForFunction(() => document.querySelector(".sk-continue-textarea")?.value.includes("核对交付报告"));
  const edited = (await draft.inputValue()) + "\n保留我的修改";
  assert.doesNotMatch(edited, /当前续做目标/);
  await draft.fill(edited);
  const destination = dialog.locator(".sk-draft-to");
  await destination.click();
  const select = dialog.locator("select").filter({ has: page.locator('option[value="fixture-session"]') });
  await page.waitForFunction(() => document.activeElement?.tagName === "SELECT");
  const names = await select.locator("option").allInnerTexts();
  assert.equal(new Set(names).size, 2, "same-name sessions must be distinguishable");
  await select.selectOption("fixture-alternate");
  assert.ok((await destination.innerText()).includes(names[1]));
  assert.equal(await draft.inputValue(), edited);
  const text = "仅限指定会话的合成续做内容";
  await draft.fill(text);
  await waitEnabled(place);
  const url = fixture.url + "/super-kanban/api/command";
  const response = await page.request.post(url, { headers: { Origin: fixture.url }, data: {
    op: "task.linkSession", payload: { id: "t_delivery", sessionId: "fixture-alternate", remove: true },
  } });
  assert.ok(response.ok(), await response.text());
  await page.waitForFunction(() => ![...document.querySelectorAll(".sk-continue-options option")].some(el => el.value === "fixture-alternate"));
  assert.equal(await draft.inputValue(), text, "manual text remains intact");
  assert.ok(await place.isDisabled(), "the draft must not silently target a surviving session");
  await dialog.getByText("原目标已不可用，请重新选择。", { exact: true }).waitFor();
  await select.selectOption("fixture-session");
  await waitEnabled(place);
  assert.equal(await draft.inputValue(), text);

  // With two available workspaces, choose one; a live registry update leaves
  // one remaining destination but the already-reviewed input must not move.
  await dialog.getByRole("group", { name: "提示词放入位置" }).getByRole("button", { name: /^新会话/ }).click();
  const workspaces = dialog.locator("select").filter({ has: page.locator('option[value="workspace-kept"]') });
  await workspaces.selectOption(picked);
  const create = dialog.getByRole("button", { name: "新建并放入", exact: true });
  await waitEnabled(create);
  write([keep]);
  await page.waitForFunction(id => ![...document.querySelectorAll(".sk-continue-options option")].some(el => el.value === id), picked);
  assert.ok(await create.isDisabled(), "one remaining workspace is not a new reviewed choice");
  write([keep, picked]);
  await workspaces.locator('option[value="' + picked + '"]').waitFor({ state: "attached" });
  assert.ok(await create.isDisabled(), "a restored workspace does not re-arm the old choice");
  await workspaces.selectOption(keep);
  await waitEnabled(create);
  assert.equal(await draft.inputValue(), text);
}
