import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import { SESSION_FILE_NAME } from "../../server/sessions.mjs";
import en from "../../locales/en.mjs";

const source = { id: "inbox-example", title: "Review desktop toolbar" };
const linked = { id: "fixture-session", title: "Review final delivery" };
const followup = { id: "inbox-other", title: "Check a second device" };

export function splitSessionCards(state) {
  const second = { id: "p_" + crypto.randomUUID(), name: "South hall", archived: false };
  state.projects.push(second);
  const [done, north, south] = state.tasks;
  for (const card of [done, north, south]) Object.assign(card, {
    createdAt: card.updatedAt, origin: "auto", primarySessionId: linked.id, sessions: [{ id: linked.id, inboxStamp: 10 }],
    title: "Review document", status: "in_progress", attention: null,
  });
  done.status = "done";
  south.projectId = second.id;
}

export async function verifySplitSession(page, url, fixture) {
  seedSessions(fixture);
  const before = fixture.readState().tasks;
  const writes = [];
  page.on("request", req => {
    if (req.url().endsWith("/api/command")) writes.push(req.postDataJSON());
  });
  await page.goto(url + "/?lang=zh");
  await page.locator("[data-sk-view=today]").click();
  await page.setViewportSize({ width: 320, height: 680 });
  const button = (root, name) => root.getByRole("button", { name, exact: true });
  await button(page.locator(".sk-today-view"), "会话收件箱").click();
  const inbox = page.getByRole("dialog", { name: "会话收件箱" });
  await button(inbox, "检查关联会话有没有更新").click();
  await inbox.getByText("已核对 1 个关联会话 · 1 个有更新", { exact: true }).waitFor();
  await inbox.getByRole("button", { name: /Review final delivery/ }).click();
  await inbox.getByText("选择要更新的原卡").waitFor();
  assert.equal(await inbox.locator(".sk-inbox-item").count(), 2);
  assert.equal(await button(inbox, "创建任务").count(), 0);
  assert.equal(await button(inbox, "更新任务").count(), 0);
  assert.ok(await inbox.locator(".sk-inbox-item").evaluateAll(rows => rows.every(row => row.scrollWidth <= row.clientWidth + 1)));
  await inbox.getByRole("button", { name: /South hall/ }).click();
  await inbox.getByRole("textbox", { name: "追加进展", exact: true }).fill("Confirmed for south hall only");
  await inbox.getByRole("textbox", { name: "下一步", exact: true }).fill("");
  assert.deepEqual(writes, []);
  await button(inbox, "更新任务").click();
  await inbox.waitFor({ state: "hidden" });
  const cards = fixture.readState().tasks;
  assert.deepEqual(cards.slice(0, 2), before.slice(0, 2));
  assert.equal(cards.length, 3);
  assert.equal(cards[2].notes, "Confirmed for south hall only");
  assert.equal(cards[2].projectId, before[2].projectId);
  assert.deepEqual(writes.map(item => [item.op, item.payload.id]), [["task.update", before[2].id]]);
}

// Seed the fixture's temporary DSH home, so discovery, transcript parsing,
// session ownership and task writes all go through the actual HTTP service.
export function seedSessions(fixture, withFollowup = false) {
  const home = fixture.temporaryHome;
  assert.equal(path.dirname(home), path.resolve(os.tmpdir()));
  assert.match(path.basename(home), /^kanban-browser-/);
  assert.equal(home, process.env.DSH_HOME);
  const write = (file, data) => {
    const dest = path.join(home, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, Buffer.isBuffer(data) ? data : JSON.stringify(data), { flag: "wx" });
  };
  const at = Date.now() - 10000;
  const sessions = withFollowup ? [source, linked, followup] : [source, linked];
  const workspace = { path: home, title: "Test workspace", sessionIds: sessions.map(item => item.id) };
  write("storages/workspace.json", { global: { workspaceIds: ["ws"] }, tables: { workspaces: { ws: workspace } } });
  for (const { id, title } of sessions) {
    const identity = { createdAt: at, cwd: home };
    const reply = id === source.id ? "Goal: Simplify the toolbar\nSummary: Updated the toolbar\nDue: 2030-05-06\nNext step: Verify keyboard access"
      : id === followup.id ? "Summary: Measured a second screen\nNext step: Inspect the narrow layout"
        : "Summary: Checked the exported file\nNext step: Collect delivery receipts";
    const events = [
      ["session", { id, ...identity }], ["session/title", { title, source: { kind: "provider" } }],
      ["user/message", { content: [{ type: "text", text: "Only in the conversation" }] }],
      ["turn/start", { turn: 1 }],
      ["assistant/message", { message: { content: [{ type: "text", text: reply }] } }],
      ["turn/end", { turn: 1, reason: { kind: "completed" } }],
    ].map(([type, data], i) => JSON.stringify({ type, seq: i + 1, time: at + i, data }));
    write(path.join("sessions", "ws", id, SESSION_FILE_NAME), zstdCompressSync(Buffer.from(events.join("\n") + "\n")));
    write("storages/session_projcache/sessions/" + id + ".json", { record: { identity,
      rows: { title: { val: title }, sessionStats: { val: { turns: 1 } }, timeContext: { val: { lastMessageTime: at + 5 } } },
    } });
  }
}

export async function verifySessionInbox(page, url, fixture, language = "zh") {
  seedSessions(fixture, true);
  const t = key => language === "en" ? en[key] : key;
  const button = (root, key) => root.getByRole("button", { name: t(key), exact: true });
  const inbox = page.getByRole("dialog", { name: t("会话收件箱"), exact: true });
  const launcher = button(page.locator(".sk-today-view"), "会话收件箱");
  const reads = [], writes = [];
  const api = url + "/super-kanban/api/";
  page.on("request", request => {
    if (!request.url().startsWith(api)) return;
    const route = request.url().slice(api.length);
    if (request.method() === "GET" && /^sessions?(?:\?|\/|$)/.test(route)) reads.push(route);
    if (request.method() === "POST") writes.push(route === "command" ? request.postDataJSON() : { op: route });
  });
  const initial = fixture.readState().tasks;
  const open = async () => {
    await page.setViewportSize({ width: 1180, height: 820 });
    await page.goto(url + "/?lang=" + language);
    await page.locator("[data-sk-view=today]").click();
    await page.setViewportSize({ width: 294, height: 615 });
    await page.locator('.sk-page[data-root-width="294"]').waitFor();
    await launcher.click();
    await inbox.waitFor();
    await inbox.getByText(t("先选 DSH 会话，或从其他工具导入。选中后再读取回复。"), { exact: true }).waitFor();
    await button(inbox, "从其他工具建卡").waitFor();
    await button(inbox, "发现最近会话").waitFor();
  };
  const fits = async () => {
    const overflow = await inbox.locator(".sk-modal-body,.sk-modal-foot,.sk-inbox-item,.sk-inbox-line,.sk-field")
      .evaluateAll(elements => elements.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(overflow, [], "session inbox overflow at 294px");
  };
  const discover = async () => {
    const [response] = await Promise.all([page.waitForResponse(r => r.url() === api + "sessions?q="),
      button(inbox, "发现最近会话").click()]);
    const list = await response.json();
    assert.deepEqual(list.sessions.map(item => item.id).sort(), [linked.id, source.id, followup.id].sort());
    assert.ok(list.sessions.every(item => item.lastActivityAt > 0));
  };
  const select = async (session, action) => {
    await inbox.getByRole("button", { name: new RegExp(session.title) }).click();
    const confirm = button(inbox, action);
    await confirm.waitFor();
    assert.equal(reads.at(-1), "session/" + session.id + "?limit=180");
    return confirm;
  };
  const save = async (confirm, op, stay = false) => {
    const [response] = await Promise.all([page.waitForResponse(r => r.url() === api + "command" && r.request().postDataJSON()?.op === op),
      confirm.click()]);
    const result = await response.json();
    assert.equal(result.ok, true);
    if (stay) {
      await inbox.locator(".sk-inbox-receipt").filter({ hasText: result.data.title }).waitFor();
      await inbox.locator(".sk-inbox-item[data-unread] button:focus").waitFor();
      await fits();
    } else await inbox.waitFor({ state: "hidden" });
    return result.data;
  };

  await open();
  assert.deepEqual(reads, [], "the workspace and inbox must not request session metadata on open");
  await discover();
  const search = inbox.getByRole("searchbox");
  await search.fill("Test workspace");
  assert.equal(await inbox.locator(".sk-inbox-item").count(), 3);
  await search.fill("unrelated workspace");
  assert.equal(await inbox.locator(".sk-inbox-item").count(), 0);
  await search.fill("");
  const filters = inbox.locator(".sk-inbox-filters");
  await filters.getByRole("button", { name: t("已关联") }).click();
  assert.equal(await inbox.getByRole("button", { name: new RegExp(source.title) }).count(), 0);
  assert.equal(await inbox.getByRole("button", { name: new RegExp(linked.title) }).count(), 1);
  await filters.getByRole("button", { name: t("全部") }).click();
  await inbox.getByRole("searchbox").fill("toolbar");
  assert.equal(await inbox.getByRole("button", { name: new RegExp(linked.title) }).count(), 0);
  await fits();
  assert.deepEqual(reads, ["sessions?q="], "discovery requests titles only");
  await select(source, "创建任务");
  assert.equal(await button(inbox, "创建并继续").count(), 0, "no other visible match");
  await page.keyboard.press("Escape");
  await inbox.getByRole("searchbox").fill("");
  await select(source, "创建任务");
  await fits();
  const title = inbox.getByRole("textbox", { name: t("标题"), exact: true });
  assert.equal(await title.inputValue(), source.title);
  await title.fill("Check toolbar shortcuts");
  await page.keyboard.press("Escape");
  await button(inbox, "继续编辑").click();
  assert.equal(await title.inputValue(), "Check toolbar shortcuts");
  const createReads = ["sessions?q=", "session/" + source.id + "?limit=180", "session/" + source.id + "?limit=180"];
  assert.deepEqual(reads, createReads);
  assert.deepEqual(writes, []);
  assert.deepEqual(fixture.readState().tasks, initial);
  await inbox.getByRole("checkbox", { name: "Verify keyboard access", exact: true }).check();
  await inbox.getByRole("checkbox", { name: /2030-05-06/ }).check();
  await fits();
  const created = await save(button(inbox, "创建并继续"), "task.create", true);
  assert.deepEqual(reads, createReads, "continuing never reads another conversation");
  await button(inbox, "关闭").click();
  const after = fixture.readState().tasks;
  assert.equal(after.length, initial.length + 1);
  const card = after.find(item => item.id === created.id);
  assert.ok(card.subtasks.some(item => item.text === "Verify keyboard access" && item.source === "manual"));
  assert.equal(card.dueDate, "2030-05-06");
  assert.equal(card.primarySessionId, source.id);
  assert.ok(card.sessions.find(x => x.id === source.id).inboxStamp > 0);
  assert.equal(card.title, "Check toolbar shortcuts");
  assert.equal(card.goal.text, "Simplify the toolbar");
  assert.match(card.notes, /Verify keyboard access/);
  assert.notEqual(card.status, "done");
  assert.deepEqual(after.find(item => item.id === "t_delivery"), initial[0]);
  assert.doesNotMatch(JSON.stringify(writes), /Only in the conversation|Collect delivery receipts/);

  // A new page has no in-memory proposals. Re-discovery must match the
  // existing task rather than producing another card with the same session.
  await open();
  assert.equal(reads.length, createReads.length);
  await discover();
  await select(linked, "更新任务");
  assert.deepEqual(writes.map(item => item.op), ["task.create"]);
  await inbox.getByRole("checkbox", { name: "Collect delivery receipts", exact: true }).check();
  await inbox.locator(".sk-review-write").locator("summary").click();
  assert.match(await inbox.locator(".sk-review-write").innerText(), /Collect delivery receipts/);
  const updated = await save(button(inbox, "更新并继续"), "task.update", true);
  assert.equal(updated.id, "t_delivery");
  const final = fixture.readState().tasks;
  assert.equal(final.length, after.length);
  assert.deepEqual(final.find(item => item.id === created.id), card);
  const delivery = final.find(item => item.id === updated.id);
  assert.ok(delivery.subtasks.some(item => item.text === "Collect delivery receipts"));
  assert.equal(delivery.title, initial[0].title);
  assert.equal(delivery.primarySessionId, linked.id);
  assert.ok(delivery.sessions.find(x => x.id === linked.id).inboxStamp > 0);
  assert.equal(delivery.acceptanceCriteria, initial[0].acceptanceCriteria);
  assert.equal(delivery.status, initial[0].status);
  assert.match(delivery.notes, /Collect delivery receipts/);
  assert.deepEqual(delivery.lockedFields, initial[0].lockedFields);
  assert.deepEqual(writes.map(item => item.op), ["task.create", "task.update"]);
  assert.equal(writes[1].payload.expectedUpdatedAt, initial[0].updatedAt);
  assert.deepEqual(reads.slice(createReads.length), ["sessions?q=", "session/" + linked.id + "?limit=180"]);
  assert.doesNotMatch(JSON.stringify(writes), /Only in the conversation/);

  // One user confirmation binds this second source and applies only the
  // reviewed changes. The existing source stays primary and keeps its clock.
  await select(followup, "创建任务");
  const target = inbox.getByRole("combobox", { name: t("保存到"), exact: true });
  assert.equal(await target.inputValue(), "");
  await target.selectOption(created.id);
  assert.equal(await button(inbox, "关联并继续").count(), 0, "last unread source");
  await inbox.getByText(t("保留原有关联，各会话分别核对进展。"), { exact: true }).waitFor();
  await inbox.getByRole("checkbox", { name: "Inspect the narrow layout", exact: true }).check();
  await fits();
  assert.deepEqual(fixture.readState().tasks, final);
  const combined = await save(button(inbox, "关联并更新"), "task.captureSession");
  assert.equal(combined.id, created.id);
  assert.equal(combined.primarySessionId, source.id);
  assert.deepEqual(combined.sessions.map(item => item.id), [source.id, followup.id]);
  assert.equal(combined.sessions[0].inboxStamp, card.sessions[0].inboxStamp);
  assert.ok(combined.sessions[1].inboxStamp > 0);
  assert.ok(combined.subtasks.some(item => item.text === "Inspect the narrow layout"));
  assert.match(combined.notes, /Measured a second screen/);
  assert.match(combined.notes, /Verify keyboard access/);
  assert.equal(fixture.readState().tasks.length, final.length);
  assert.deepEqual(writes.map(item => item.op), ["task.create", "task.update", "task.captureSession"]);
  assert.doesNotMatch(JSON.stringify(writes), /Only in the conversation/);
  await open();
  await button(inbox, "检查关联会话有没有更新").click();
  await inbox.locator(".sk-catchup").waitFor();
  assert.equal(await inbox.locator(".sk-inbox-item").count(), 0);
  assert.deepEqual(reads.slice(-2), ["session/" + followup.id + "?limit=180", "sessions?q="]);
  await inbox.locator(".sk-inbox-filters").getByRole("button", { name: t("全部") }).click();
  const duplicate = await select(followup, "更新任务");
  assert.ok(await duplicate.isDisabled());
  await inbox.getByText(t("这条进展已保存。可继续编辑或返回列表。")).waitFor();
  const note = inbox.getByRole("textbox", { name: t("追加进展"), exact: true });
  await note.fill("Manual update after reading");
  assert.ok(await duplicate.isEnabled());
  // Another editor changes the card between preview and commit.
  await page.route(api + "command", async route => {
    const response = await page.request.post(api + "command", { headers: { Origin: url },
      data: { op: "task.update", payload: { id: combined.id, expectedUpdatedAt: combined.updatedAt,
        patch: { notes: combined.notes + "\n\nConcurrent edit" } } } });
    assert.equal(response.status(), 200);
    await route.continue();
  }, { times: 1 });
  await duplicate.click();
  await button(inbox, "重新核对任务").click();
  await button(inbox, "更新任务").waitFor();
  assert.equal(await note.inputValue(), "Manual update after reading");
  assert.equal(writes.length, 4, "reading fresh state must not submit the draft");
  const merged = await save(button(inbox, "更新任务"), "task.update");
  assert.match(merged.notes, /Concurrent edit\n\nManual update after reading/);
  assert.equal(fixture.readState().tasks.length, final.length);

  // The server commits, but the response loses its source receipt. Recovery
  // may refresh or open the card, never repeat the update.
  await launcher.click();
  const last = await select(followup, "更新任务");
  await note.fill("Check the actual commit");
  await page.route(api + "command", async route => {
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    await route.fulfill({ json: { ok: true, data: { id: merged.id } } });
  }, { times: 1 });
  await last.click();
  await inbox.getByText(t("未确认保存结果。请核对关联任务「{0}」。").replace("{0}", merged.title)).waitFor();
  assert.equal(await last.count(), 0);
  assert.equal(await button(inbox, "更新并继续").count(), 0);
  await button(inbox, "打开任务").click();
  await button(inbox, "放弃编辑").click();
  await page.locator(".sk-drawer").waitFor();
  assert.equal(writes.filter(item => item.op === "task.update").length, 4);
  assert.match(fixture.readState().tasks.find(item => item.id === merged.id).notes, /Check the actual commit/);
}
