import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import { SESSION_FILE_NAME } from "../../server/sessions.mjs";
import { awaitDone } from "./round-fourteen-scan-failure.mjs";

// Scan a completed turn and then append a real user request before its turn/start.
export async function verifyPendingTurnProgress(page, fixture) {
  const home = path.resolve(fixture.readState().localSources[0].directory);
  assert.equal(path.dirname(home), path.resolve(os.tmpdir()));
  assert.match(path.basename(home), /^kanban-browser-/);
  const ws = "progress-fixture-workspace", id = "pending-turn-fixture";
  fs.writeFileSync(path.join(home, "storages", "workspace.json"), JSON.stringify({
    global: { workspaceIds: [ws] }, tables: { workspaces: {
      [ws]: { path: home, title: "Synthetic progress workspace", sessionIds: [id] },
    } },
  }), { flag: "wx" });
  const file = path.join(home, "sessions", ws, id, SESSION_FILE_NAME);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const now = Date.now() - 90_000;
  const ev = (type, seq, data) => ({ type, seq, time: now + seq * 1000, data });
  const user = text => ({ content: [{ type: "text", text }] });
  const write = rows => zstdCompressSync(Buffer.from(rows.map(row => JSON.stringify(row)).join("\n") + "\n"));
  fs.writeFileSync(file, write([
    ev("session", 1, { id, createdAt: now, cwd: home }),
    ev("user/message", 2, user("Verify the draft checklist and report results")),
    ev("turn/start", 3, { turn: 1 }),
    ev("assistant/message", 4, { message: user("Verified the two original items.") }),
    ev("todo/write", 5, { todos: [
      { content: "Check the first synthetic item", status: "completed" },
      { content: "Check the second synthetic item", status: "completed" },
    ] }),
    ev("turn/end", 6, { turn: 1, reason: { kind: "completed" } }),
  ]), { flag: "wx" });

  const endpoint = fixture.url + "/super-kanban/api/command";
  const scan = async () => {
    const res = await page.request.post(endpoint, { headers: { Origin: fixture.url },
      data: { op: "scan.start", payload: { mode: "incremental" } } });
    assert.ok(res.ok(), await res.text());
    return await awaitDone(fixture, (await res.json()).data.startedAt);
  };
  const version = data => data.tasks.find(task => task.primarySessionId === id);
  const original = version(await scan());
  assert.equal(original?.status, "done", "the baseline turn genuinely completed");
  assert.equal(original?.progress, 100);
  assert.equal(original?.completionBasis, "session_todos");

  fs.appendFileSync(file, write([ev("user/message", 7, user("Do not publish yet; check the new failed validation"))]));
  const changed = version(await scan());
  assert.equal(changed.id, original.id);
  assert.equal(changed.status, "in_progress", "new user request must not retain done from the preceding turn");
  assert.equal(changed.progress, null);
  assert.equal(changed.completionBasis, null);
  assert.equal(changed.subtasks.filter(task => task.done).length, 2);
  await page.goto(fixture.url);
  const card = page.locator('.sk-card[data-task-id="' + changed.id + '"]');
  await card.waitFor();
  assert.match(await card.getAttribute("class"), /is-in_progress/);
  const bar = card.locator(".sk-card-progress-v3");
  assert.equal(await bar.getAttribute("title"), "进度未知");
  assert.equal(await bar.locator("i").evaluate(node => node.style.width), "0%");
  await card.getByText("2/2", { exact: true }).waitFor();
  assert.equal(await card.getByText("2/2", { exact: true }).getAttribute("title"), "历史子任务：2/2");
}
