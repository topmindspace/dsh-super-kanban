// Only for the two disposable owner boards used by the cross-host harness.
import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const confirmSync = /^(合并 \d+ 项|保留本机 \d+ 项并确认|确认没有变动)/;
const click = (root, name) => button(root, name).click({ timeout: 15000 });

async function until(label, probe, timeout = 16000) {
  const end = Date.now() + timeout;
  do {
    const value = await probe();
    if (value) return value;
    await sleep(500);
  } while (Date.now() < end);
  assert.fail("Paired sync timed out during " + label);
}

function endpoint(view, request, host) {
  const panel = view.locator("details.sk-pair");
  async function read() {
    return until(host + " pair status", async () => {
      const reply = await request("paired-sync", { op: "read" });
      if (["busy", "storage-busy"].includes(reply.error || reply.reason)) return;
      assert.ok(reply.data?.state, host + " pair status unavailable");
      return reply.data;
    }, 5000);
  }
  // Ignore background UI polls when waiting for a particular user action.
  async function act(label, op) {
    const [response] = await Promise.all([
      view.waitForResponse(r => r.url().endsWith("/paired-sync") && r.request().method() === "POST" &&
        r.request().postDataJSON()?.op === op, { timeout: 20000 }),
      click(panel, label),
    ]);
    assert.equal(response.status(), 200, host + " " + op);
    const { data } = await response.json();
    assert.ok(data?.state, host + " " + op + " missing state");
    return data;
  }
  async function command(op, payload) {
    const result = await request("command", { op, payload });
    assert.ok(result.ok, host + " " + op);
    return result.data;
  }
  async function card(id) {
    const rows = (await request("export")).state.tasks.filter(row => row.id === id);
    assert.ok(rows.length <= 1, host + " duplicated the test card");
    return rows[0];
  }
  return { host, panel, read, act, command, card, refresh: () => act("刷新状态", "read"), run: () => act("现在同步", "run") };
}

async function pair(dsh, mini) {
  const permission = mini.panel.getByRole("switch", { name: "允许同机配对" });
  await permission.waitFor();
  assert.equal((await mini.read()).exchangeEnabled, false);
  assert.equal(await permission.getAttribute("aria-checked"), "false");
  assert.equal(await mini.panel.getByRole("checkbox").count(), 0);
  assert.equal(await button(mini.panel, "生成配对码").count(), 0);
  assert.equal(await button(mini.panel, "已有配对码").count(), 0);
  await permission.click();
  await click(mini.panel, "已有配对码");
  await mini.panel.getByLabel("配对码", { exact: true }).fill("discard");
  await mini.panel.getByRole("checkbox").check();
  await permission.click();
  await mini.panel.getByRole("checkbox").waitFor({ state: "hidden" });
  assert.equal((await mini.read()).exchangeEnabled, false);
  assert.equal(await mini.panel.locator("input").count(), 0);
  await permission.click();
  for (const end of [dsh, mini]) {
    assert.equal((await end.read()).state, "off", "Expected a fresh isolated host");
    assert.ok(await end.panel.evaluate(node => node.open), "Choosing sync opens the local connection directly");
    const consent = end.panel.getByRole("checkbox");
    await consent.waitFor();
    assert.ok(!await consent.isChecked());
    assert.ok(await button(end.panel, "生成配对码").isDisabled());
    assert.equal(await end.panel.locator('input[type="password"]').count(), 0);
  }
  assert.equal(await dsh.panel.getByRole("switch").count(), 0);
  assert.equal((await mini.read()).exchangeEnabled, true);
  const input = mini.panel.getByLabel("配对码", { exact: true });
  const connect = button(mini.panel, "连接 DSH");
  const consent = mini.panel.getByRole("checkbox");
  const page = mini.panel.page();
  const isJoin = req => req.url().endsWith("/paired-sync") && req.method() === "POST" && req.postDataJSON()?.op === "join";
  let joins = 0;
  const countJoin = req => { if (isJoin(req)) joins++; };
  page.on("request", countJoin);
  await button(mini.panel, "已有配对码").press("Enter");
  await input.and(page.locator(":focus")).waitFor();
  assert.equal(await input.inputValue(), "");
  await consent.check();
  assert.ok(await connect.isDisabled());
  await input.press("Enter");
  await input.fill("incomplete");
  await mini.panel.getByText("请复制并粘贴完整的配对码。").waitFor();
  assert.ok(await connect.isDisabled());
  await input.press("Enter");
  await click(mini.panel, "改为生成配对码");
  await click(mini.panel, "已有配对码");
  assert.equal(await input.inputValue(), "");
  assert.ok(await connect.isDisabled());
  await consent.uncheck();
  await dsh.panel.getByRole("checkbox").check();
  await dsh.act("生成配对码", "invite");
  assert.equal((await dsh.read()).state, "invited");
  // Never log, screenshot or return the invitation code, including on failure.
  const value = await dsh.panel.locator("input[readonly]").inputValue();
  assert.ok(value.length > 0, "Invitation missing");
  try { await input.fill(value); }
  catch { assert.fail("Could not enter the invitation"); }
  assert.ok(await connect.isDisabled(), "a code does not replace explicit consent");
  await input.press("Enter");
  await consent.and(page.locator(":focus")).waitFor();
  assert.equal(joins, 0, "empty, incomplete and unapproved codes must stay local");
  await consent.check();
  assert.ok(await connect.isEnabled());
  const [reply] = await Promise.all([
    page.waitForResponse(r => isJoin(r.request())),
    input.press("Enter"),
  ]);
  page.off("request", countJoin);
  assert.equal(joins, 1);
  assert.equal(reply.status(), 200);
  for (const end of [dsh, mini]) {
    // The other tab may be hidden, so do not rely on its five-second UI poll.
    assert.equal((await end.refresh()).state, "active");
    await button(end.panel, "暂停同步").waitFor({ timeout: 15000 });
    assert.equal(await end.panel.locator("input[readonly],input[type=password]").count(), 0);
  }
}

export async function verifyPairedSync({ page, pane, api, call, folder }) {
  for (const view of [page, pane]) {
    await click(view, "保持两边更新");
    assert.equal(await view.locator(".sk-manual-sync").evaluate(el => el.open), false);
    assert.equal(await button(view, "导出同步包").count(), 0);
  }
  const dsh = endpoint(page, api, "dsh"), mini = endpoint(pane, call, "minimax");
  const receiver = pending => pending.host === "dsh" ? mini : dsh;
  await pair(dsh, mini);

  // The previous manual file exchange has separate cursors. Establish both
  // directions and acknowledge any pre-existing protected synthetic records.
  async function settle() {
    const quiet = new Set();
    for (let round = 0; round < 18; round++) {
      const { pending } = await dsh.read();
      if (pending) {
        quiet.clear();
        const end = receiver(pending);
        const current = await end.refresh();
        if (current.pending?.packet !== pending.packet) continue;
        if (!current.pending.count) { await end.run(); continue; }
        const { preview } = await end.act("查看待处理", "review");
        if (preview.conflicts.length) await click(end.panel, "全部保留 " + (end === dsh ? "DSH" : "MiniMax Code") + " 的内容");
        await end.act(confirmSync, "resolve");
      } else {
        if (quiet.size === 2) return;
        const end = quiet.has(dsh) ? mini : dsh;
        if ((await end.refresh()).pending) { quiet.clear(); continue; }
        const result = await end.run();
        assert.ok(!result.issue, end.host + " exchange failed");
        if (!result.pending) quiet.add(end);
      }
    }
    assert.fail("Paired hosts did not reach an idle state");
  }
  await settle();

  // No manual run between creation and first delivery. Read the owner store
  // rather than relying on a possibly cached card in the other window.
  const initial = await dsh.read();
  const task = await dsh.command("task.create", { title: "后台传输校样", status: "backlog" });
  const automatic = await until("automatic DSH to MiniMax delivery", () => mini.card(task.id), 50000);
  assert.equal(automatic.title, task.title);
  assert.equal(automatic.createdAt, task.createdAt);
  assert.ok((await dsh.read()).sent.sequence > (initial.sent?.sequence || 0));
  await settle();
  const acknowledged = await dsh.refresh();
  assert.equal(acknowledged.peerReceived.sequence, acknowledged.sent.sequence);
  const transfer = dsh.panel.locator(".sk-pair-transfer");
  await transfer.filter({ hasText: "MiniMax Code 已处理本机的修改" }).waitFor();
  assert.doesNotMatch(await transfer.innerText(), /第 \d+ 包/);
  const history = dsh.panel.locator(".sk-pair-history");
  await history.locator("summary").click();
  await history.getByText(/最近发送第/).waitFor();
  await history.getByText("MiniMax Code 已处理第 " + acknowledged.sent.sequence + " 包").waitFor();
  await history.locator("summary").click();

  await dsh.act("暂停同步", "pause");
  assert.ok((await dsh.read()).paused && (await mini.read()).peerPaused);
  await mini.refresh();
  await mini.panel.getByText(/请先在 DSH 继续同步/).waitFor();
  await button(mini.panel, "暂停 MiniMax Code 的同步").waitFor();
  assert.equal(await button(mini.panel, "现在同步").count(), 0);
  const titles = { dsh: "桌面校样修订", minimax: "移动校样修订" };
  const notes = "保留桌面备注", acceptanceCriteria = "保留移动验收条件";
  for (const end of [dsh, mini]) {
    const local = await end.card(task.id);
    await end.command("task.update", { id: task.id, expectedUpdatedAt: local.updatedAt,
      patch: { title: titles[end.host], ...(end === dsh ? { notes } : { acceptanceCriteria }) } });
  }
  // Exercise one complete ten-second background interval while paused.
  await sleep(11000);
  assert.ok(!(await dsh.read()).pending);
  for (const end of [dsh, mini]) assert.equal((await end.card(task.id)).title, titles[end.host]);

  await dsh.act("继续同步", "resume");
  if (!(await dsh.refresh()).pending) await dsh.run();
  const queued = (await dsh.read()).pending;
  assert.ok(queued, "Expected a queued edit");
  const target = receiver(queued);
  if (!(await target.refresh()).pending?.count) await target.run();
  const pending = await until("conflict detection", async () => {
    const { pending } = await target.read();
    return pending?.count && pending;
  });
  assert.equal(pending.packet, queued.packet);
  const sender = target === dsh ? mini : dsh;
  const senderName = sender === dsh ? "DSH" : "MiniMax Code";
  const targetName = target === dsh ? "DSH" : "MiniMax Code";
  await sender.refresh();
  await sender.panel.locator(".sk-pair-transfer").filter({ hasText: "请在 " + targetName + " 核对 " + pending.count + " 处修改" }).waitFor();
  await target.refresh();
  const { preview } = await target.act("查看待处理", "review");
  const details = target.panel.locator(".sk-sync-details");
  await details.waitFor();
  assert.ok(preview.delta);
  assert.equal(preview.conflicts.length, 1);
  assert.equal((await target.card(task.id)).title, titles[target.host]);
  assert.ok(await button(target.panel, "请先选择冲突项").isDisabled());
  const conflict = details.locator("fieldset").filter({ hasText: titles.dsh }).filter({ hasText: titles.minimax });
  await target.panel.locator(".sk-pair-review:focus").waitFor();
  assert.ok(await conflict.evaluate(field => {
    const area = field.closest(".sk-maintenance").getBoundingClientRect();
    const rect = field.getBoundingClientRect();
    return rect.top >= area.top && rect.bottom <= area.bottom;
  }), "conflict is visible before Playwright scrolls the choice into view");
  const choice = conflict.getByRole("radio", { name: new RegExp("^" + senderName) });
  await button(details, "下一处未选").press("Enter");
  await conflict.and(details.page().locator(":focus")).waitFor();
  assert.equal(await choice.isChecked(), false);
  assert.equal(await conflict.getByRole("radio", { name: new RegExp("^" + targetName) }).isChecked(), false);
  await choice.check();
  await target.refresh();
  assert.ok(await choice.isChecked());
  await target.act("暂停同步", "pause");
  await details.waitFor({ state: "hidden" });
  await target.act("继续同步", "resume");
  await details.waitFor();
  assert.ok(await choice.isChecked(), "pausing the same packet preserves the draft choice");
  assert.equal((await target.card(task.id)).title, titles[target.host]);
  assert.ok(await details.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  if (folder) await details.screenshot({ path: join(folder, "paired-conflict.png") });
  await target.act(confirmSync, "resolve");
  await details.waitFor({ state: "hidden" });
  await target.panel.locator(".sk-pair-transfer").filter({ hasText: "本机已处理 " + senderName + " 的修改" }).waitFor();
  const received = target.panel.locator(".sk-pair-history");
  await received.locator("summary").click();
  await received.getByText("最近接收第 " + queued.sequence + " 包").waitFor();
  await received.locator("summary").click();
  await settle();
  for (const end of [dsh, mini]) {
    const merged = await end.card(task.id);
    assert.equal(merged.title, titles[pending.host]);
    assert.equal(merged.notes, notes);
    assert.equal(merged.acceptanceCriteria, acceptanceCriteria);
  }
  await click(dsh.panel, "断开配对");
  await dsh.act("确认断开", "unlink");
  assert.equal((await dsh.read()).state, "off");
  assert.equal((await mini.read()).state, "closed");
  return { automatic: true, paused: true, conflicts: preview.conflicts.length, merged: true, disconnected: true };
}
