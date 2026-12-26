import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createKanbanService } from "../server/service.mjs";
import { readJobReceipts } from "../server/job-receipts.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const started = "2026-02-01T12:00:00.000Z", checked = "2026-02-01T12:01:00.000Z";
const stamp = "2026-01-02T00:00:00.000Z";
const run = { taskId: "card-0", taskCreatedAt: stamp, sessionId: "session-0", nodeId: "train", runId: "r2", updatedAt: started };
const passed = { runId: "r2", status: "passed", updatedAt: checked };

test("the public adapter example displays the active run, even when the older result arrives last", t => {
  const f = fixture(t);
  const guide = fs.readFileSync(new URL("../docs/JOB-RECEIPTS.md", import.meta.url), "utf8");
  const snapshot = JSON.parse(guide.split("```json")[1].split("```")[0]);
  fs.writeFileSync(f.file, JSON.stringify(snapshot));
  const { taskId, taskCreatedAt, sessionId } = snapshot.jobs[0];
  assert.deepEqual(readJobReceipts(path.dirname(f.file), { id: taskId, createdAt: taskCreatedAt, primarySessionId: sessionId }),
    [{ nodeId: "train", runId: "r2", status: "running", updatedAt: checked }]);
});

function fixture(t) {
  const f = cardFixture({ createKanbanService, createStore, createEmptyState }, 2);
  t.after(f.dispose);
  const file = path.join(path.dirname(f.stateFile), "job-receipts.json");
  const save = jobs => fs.writeFileSync(file, JSON.stringify({ version: 1, jobs }));
  const read = (query = {}) => f.get("/job-receipts?" + new URLSearchParams({ id: run.taskId,
    createdAt: stamp, updatedAt: stamp, ...query }));
  const enable = async jobReceipts => assert.equal((await f.command("settings.update", {
    patch: { jobReceipts }, expectedFields: { jobReceipts: !jobReceipts },
  })).status, 200);
  return { ...f, file, read, save, enable };
}

test("job receipts require local consent and never change tasks or enter exports", async t => {
  const f = fixture(t);
  f.save([{ ...run, receipts: [passed] }]);
  assert.equal((await f.board()).data.settings.jobReceipts, false);
  assert.equal((await f.read()).status, 403);
  await f.enable(true);
  f.restart();
  const before = f.disk();
  assert.deepEqual((await f.read()).data.jobs, [{ nodeId: "train", runId: "r2", status: "passed", updatedAt: checked }]);
  assert.deepEqual(f.disk(), before);
  for (const route of ["/state", "/export"]) assert.doesNotMatch(JSON.stringify((await f.get(route)).data), /"runId"|"nodeId"/);
  await f.enable(false);
  const backup = { state: before };
  const preview = await f.command("backup.preview", { backup });
  assert.equal(preview.status, 200);
  assert.equal((await f.command("backup.restore", { backup, ...preview.data.data })).status, 200);
  assert.equal((await f.read()).status, 403, "restoring another board cannot grant access");
});

test("only the selected card incarnation and its linked session can show a job", async t => {
  const f = fixture(t);
  await f.enable(true);
  f.save([{ ...run, taskId: "card-1" }, { ...run, taskCreatedAt: checked }, { ...run, sessionId: "session-1" }]);
  assert.deepEqual((await f.read()).data.jobs, []);
  assert.deepEqual((await f.read({ id: "card-1" })).data.jobs, []);
  assert.equal((await f.read({ createdAt: checked })).status, 409);
  assert.equal((await f.read({ updatedAt: checked })).status, 409);
  assert.equal((await f.get("/job-receipts?id=card-0")).status, 409);
});

test("current run outranks a late previous result, the newest matching update wins, ambiguity fails closed", async t => {
  const f = fixture(t);
  await f.enable(true);
  const late = { ...passed, runId: "r1", updatedAt: "2026-02-02T00:00:00.000Z" };
  for (const status of ["planned", "running", "passed", "failed"]) {
    f.save([{ ...run, receipts: [{ ...passed, status }, { ...passed, status: "planned", updatedAt: started }, late] }]);
    assert.deepEqual((await f.read()).data.jobs, [{ nodeId: "train", runId: "r2", status, updatedAt: checked }]);
  }
  for (const receipts of [undefined, [], [late], [{ ...passed, status: "bad" }], [{ ...passed, updatedAt: stamp }],
    [passed, { ...passed, status: "failed" }], [{ ...passed, log: "private-data" }]]) {
    f.save([{ ...run, receipts }]);
    assert.deepEqual((await f.read()).data.jobs, [{ nodeId: "train", runId: "r2", status: "unknown", updatedAt: started }]);
  }
  f.save([{ ...run, receipts: [passed] }, { ...run, runId: "r3" }]);
  assert.deepEqual((await f.read()).data.jobs, [], "no guessing when two current runs are declared");
});

test("invalid snapshots, extra fields, oversized files and file aliases reveal nothing", async t => {
  const f = fixture(t);
  await f.enable(true);
  const empty = async () => assert.deepEqual((await f.read()).data, { ok: true, jobs: [] });
  await empty();
  f.save([{ ...run, command: "private-data" }, { ...run, nodeId: "../private-data" }, { ...run, runId: "/private-data" }]);
  await empty();
  fs.writeFileSync(f.file, "{");
  await empty();
  f.save([run]);
  fs.appendFileSync(f.file, " ".repeat(256 * 1024));
  await empty();
  f.save([run]);
  const other = f.file + ".other";
  fs.renameSync(f.file, other);
  fs.linkSync(other, f.file);
  await empty();
  if (process.platform !== "win32") {
    fs.unlinkSync(f.file);
    fs.symlinkSync(other, f.file);
    await empty();
  }
});
