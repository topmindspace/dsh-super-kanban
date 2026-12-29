import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { zstdCompressSync } from "node:zlib";
import { SESSION_FILE_NAME } from "../../server/sessions.mjs";

export async function awaitDone(fixture, startedAt) {
  for (let i = 0; i < 200; i++) {
    const state = fixture.readState();
    if (state.scan.startedAt === startedAt && state.scan.state === "done") return state;
    await pause(25);
  }
  assert.fail("the synthetic scan did not publish a terminal result");
}

// Repair a genuinely unreadable synthetic session through the latest scan's Retry button.
export async function verifyCachedFailureRetry(page, fixture) {
  const home = path.resolve(fixture.readState().localSources[0].directory);
  assert.equal(path.dirname(home), path.resolve(os.tmpdir()));
  assert.match(path.basename(home), /^kanban-browser-/);
  const ws = "scan-failure-workspace", id = "synthetic-unreadable-log";
  const registry = { global: { workspaceIds: [ws] }, tables: { workspaces: {
    [ws]: { path: home, title: "Synthetic scan workspace", sessionIds: [id] },
  } } };
  fs.writeFileSync(path.join(home, "storages", "workspace.json"), JSON.stringify(registry), { flag: "wx" });
  const file = path.join(home, "sessions", ws, id, SESSION_FILE_NAME);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "Intentionally invalid offline test stream", { flag: "wx" });

  const endpoint = fixture.url + "/super-kanban/api/command";
  const start = async () => {
    const res = await page.request.post(endpoint, { headers: { Origin: fixture.url },
      data: { op: "scan.start", payload: { mode: "incremental" } } });
    assert.ok(res.ok(), await res.text());
    return (await res.json()).data.startedAt;
  };
  await page.goto(fixture.url);
  const first = await start();
  assert.equal((await awaitDone(fixture, first)).scan.resultKind, "partial");
  const second = await start();
  const cached = await awaitDone(fixture, second);
  assert.notEqual(first, second);
  assert.equal(cached.scan.resultKind, "partial", "an unchanged unreadable session must not masquerade as a complete scan");
  assert.equal(cached.scanHistory.find(row => row.scan.startedAt === second).failures.length, 1);
  await page.reload();

  const notice = page.locator(".sk-scan-result[data-tone=warn]");
  await notice.getByText(/扫描未完成 · 1 个会话读取失败/).waitFor();
  assert.doesNotMatch(await notice.innerText(), /未失败|下次扫描继续|扫描范围可能已变/);
  const opIs = (r, op) => r.url() === endpoint && r.request().postDataJSON()?.op === op;
  const [details] = await Promise.all([
    page.waitForResponse(r => opIs(r, "scan.details")),
    notice.getByRole("button", { name: "查看明细", exact: true }).click(),
  ]);
  assert.equal(details.request().postDataJSON().payload.startedAt, second);
  const { failures } = (await details.json()).data;
  assert.deepEqual(failures.map(f => [f.id, f.phase]), [[id, "read"]]);

  const now = Date.now() - 120_000;
  const event = (type, seq, data) => ({ type, seq, time: now + seq, data });
  const rows = [
    event("session", 1, { id, createdAt: now, cwd: home }),
    event("user/message", 2, { content: [{ type: "text", text: "Check the synthetic release checklist" }] }),
    event("turn/start", 3, { turn: 1 }),
    event("assistant/message", 4, { message: { content: [{ type: "text", text: "Prepared the synthetic release checklist." }] } }),
    event("turn/end", 5, { turn: 1, reason: { kind: "completed" } }),
  ];
  fs.writeFileSync(file, zstdCompressSync(Buffer.from(rows.map(row => JSON.stringify(row)).join("\n") + "\n")));

  const dialog = page.getByRole("dialog", { name: "扫描明细" });
  const [retry] = await Promise.all([
    page.waitForResponse(r => opIs(r, "scan.retry")),
    dialog.getByRole("button", { name: "重试", exact: true }).click(),
  ]);
  assert.ok(retry.ok(), await retry.text());
  const { expectedScope, ...payload } = retry.request().postDataJSON().payload;
  assert.match(expectedScope, /^[a-f0-9]{64}$/);
  assert.deepEqual(payload, { id, startedAt: second, expectedRoute: null });
  const { startedAt } = (await retry.json()).data;
  const repaired = await awaitDone(fixture, startedAt);
  assert.equal(repaired.scan.resultKind, "complete");
  assert.equal(repaired.scan.retryOf, second);
  assert.equal(repaired.scanHistory.find(row => row.scan.startedAt === startedAt).failures.length, 0);
  assert.ok(repaired.tasks.some(task => task.primarySessionId === id), "retry should materialize the repaired task");
}
