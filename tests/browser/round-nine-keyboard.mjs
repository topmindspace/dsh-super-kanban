import assert from "node:assert/strict";

// The project count exposes the native project <select>. All records and browser state
// belong to the disposable fixture; no real keyboard, board, or OS session is touched.
export async function verifyDrawerKeyboardScope(page, fixture) {
  const endpoint = fixture.url + "/super-kanban/api/command";
  for (let i = 0; i < 5; i++) {
    const res = await page.request.post(endpoint, { headers: { Origin: fixture.url },
      data: { op: "project.create", payload: { name: "Keyboard project " + i } } });
    assert.ok(res.ok(), await res.text());
  }
  await page.goto(fixture.url);
  const cards = page.locator(".sk-col .sk-card-open");
  const first = (await cards.nth(0).innerText()).trim();
  const intercepted = await page.evaluate(() => {
    const editor = document.createElement("div"), caret = document.createElement("span");
    editor.setAttribute("role", "textbox");
    editor.append(caret);
    document.querySelector(".sk-page").append(editor);
    const handled = ["i", "n", "/"].filter(key => !caret.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true, bubbles: true })));
    editor.remove();
    return handled;
  });
  assert.deepEqual(intercepted, [], "board shortcuts must not intercept input in a host ARIA editor");
  const second = (await cards.nth(1).innerText()).trim();
  await cards.nth(0).click();
  const drawer = page.locator(".sk-drawer");
  const heading = name => drawer.getByRole("heading", { name, exact: true });
  const project = drawer.getByRole("combobox", { name: "所属项目", exact: true });
  const subtask = drawer.getByRole("textbox", { name: "新增子任务", exact: true });
  const reader = drawer.getByRole("button", { name: "关闭任务详情", exact: true });
  const writes = [];
  const watch = req => { if (req.method() === "POST" && req.url() === endpoint) writes.push(req.postDataJSON().op); };
  page.on("request", watch);
  try {
    await heading(first).waitFor();
    assert.ok(await drawer.getByRole("button", { name: "下一项任务", exact: true }).isEnabled());
    await drawer.locator(".sk-props-fold > summary").click();
    await project.focus();
    await project.press("Alt+ArrowDown"); // The OS may open a native option picker, but never a different card.
    await heading(first).waitFor();
    await page.keyboard.press("Enter"); // Accept the unchanged native option.
    await drawer.locator(".sk-checklist-start").click();
    await subtask.fill("未提交的合成子任务");
    await subtask.press("Alt+ArrowDown"); await heading(first).waitFor();
    assert.equal(await subtask.inputValue(), "未提交的合成子任务");
    await drawer.locator(".sk-subtask-add").getByRole("button", { name: "添加", exact: true }).focus();
    await page.keyboard.press("Alt+ArrowDown"); await heading(first).waitFor();
    assert.equal(await subtask.inputValue(), "未提交的合成子任务");
    await subtask.fill("");

    await reader.focus(); await page.keyboard.press("Alt+Shift+ArrowDown");
    await heading(first).waitFor();
    await reader.focus(); await page.keyboard.press("Alt+ArrowDown"); await heading(second).waitFor();
    await reader.focus(); await page.keyboard.press("Alt+ArrowUp"); await heading(first).waitFor();
    await drawer.getByRole("button", { name: "下一项任务", exact: true }).click(); await heading(second).waitFor();
    assert.deepEqual(writes, [], "browsing shortcuts must not issue a task or project update");
  } finally { page.off("request", watch); }
}
