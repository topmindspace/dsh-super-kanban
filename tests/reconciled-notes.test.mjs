import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { board } from "./helpers/package-fixture.mjs";
import { SESSION_FILE_NAME } from "../server/sessions.mjs";

const addition = "Confirmed six seats in Hall A.\n\nChecked the ramp on site.";
const original = "Keep my handwritten plan.\n  Keep its indentation.";
const command = "task.reconcileProgress";

async function setup(t, host) {
  const f = board(t, host);
  const project = await f.cmd("project.create", { name: "Exhibit" });
  const card = await f.cmd("task.create", { title: "South door", projectId: project.id, status: "in_progress",
    notes: original, goal: "Check the entrance", acceptanceCriteria: "Inspect the fold", plannedSteps: ["Book a sample"] });
  const sources = [], files = [];
  for (let i = 0; i < 2; i++) {
    const id = "hall-" + i;
    if (host === "dsh") {
      const dir = path.resolve(f.disk, "../../../sessions/scope", id);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, SESSION_FILE_NAME), time = Date.now() - 1000;
      files.push(file);
      fs.writeFileSync(file, [
        { type: "session", seq: 1, time: time - 1, data: { id, createdAt: time - 1, cwd: dir } },
        { type: "turn/end", seq: 2, time, data: { turn: 1, reason: { kind: "completed" } } },
      ].map(row => JSON.stringify(row)).join("\n") + "\n");
      await f.cmd("task.linkSession", { id: card.id, sessionId: id });
      const { session } = await f.call("/session/" + id);
      assert.ok(session.reviewVersion);
      sources.push({ sessionId: id, inboxVersion: session.reviewVersion, inboxStamp: time });
    } else {
      const captureKey = (i ? "c" : "b").repeat(64);
      const [task] = (await f.call("/state")).tasks;
      await f.cmd("task.update", { id: task.id, expectedUpdatedAt: task.updatedAt,
        patch: { captureKey, captureStamp: 10, ...(i ? { appendCapture: true } : {}) } });
      sources.push({ captureKey, captureStamp: 20 });
    }
  }
  const { tasks: [task], storage } = await f.call("/state");
  const payload = { id: task.id, expectedCreatedAt: task.createdAt, expectedUpdatedAt: task.updatedAt, boardId: storage.boardId,
    projectId: project.id, workspaceId: task.workspaceId || "", expectedProjectUpdatedAt: project.updatedAt, sources, addition };
  const save = patch => f.rawRequest("/command", { op: command, payload: { ...payload, ...patch } });
  return { f, task, files, payload, save };
}

for (const host of ["dsh", "minimax"]) {
  test(host + " atomically appends only reviewed progress, preserving links, read stamps and the original card", async t => {
    const { f, task, save } = await setup(t, host);
    const response = await save();
    assert.equal(response.status, 200, response.data.message);
    f.restart();
    const [after] = (await f.call("/state")).tasks;
    assert.equal(after.notes, original + "\n\n" + addition);
    for (const key of ["title", "status", "goal", "progress", "acceptanceCriteria", "sessions", "captureKey", "captureStamp",
      "captureLinks", "subtasks", "nextSteps", "reportedFiles", "lockedFields", "acceptedAt"]) assert.deepEqual(after[key], task[key], key);
    assert.equal((await save()).status, 409);
    assert.equal((await save({ expectedUpdatedAt: after.updatedAt, addition: "Confirmed six seats in Hall A" })).status, 409);
    for (const text of ["New detail\nChecked the ramp on site", "下一步\nBook a sample.", "Next step\nBook a sample"]) {
      assert.equal((await save({ expectedUpdatedAt: after.updatedAt, addition: text })).status, 409, text);
    }
    assert.equal((await f.call("/state")).tasks[0].notes, after.notes);
  });
  test(host + " rejects a changed source, stale scope, oversized note and unexpected fields without partial edits", async t => {
    const { f, files, payload, save } = await setup(t, host);
    const before = fs.readFileSync(f.disk);
    const [first, second] = payload.sources;
    for (const change of [
      { boardId: "other" }, { expectedCreatedAt: "old" }, { expectedUpdatedAt: "" }, { projectId: "" },
      { expectedProjectUpdatedAt: "old" }, { patch: { status: "done" } }, { sources: [] },
      { sources: [first, first] }, { sources: [first, { ...second, extra: true }] }, { addition: "x".repeat(4000) },
      { sources: [first, host === "dsh" ? { ...second, inboxVersion: "f".repeat(64) } : { ...second, captureStamp: 9 }] },
      { sources: [first, host === "dsh" ? { ...second, sessionId: "another" } : { ...second, captureKey: "d".repeat(64) }] },
    ]) assert.ok([400, 409].includes((await save(change)).status), Object.keys(change).join());
    if (host === "dsh") {
      fs.appendFileSync(files[1], "\n");
      assert.equal((await save()).status, 409);
    }
    assert.deepEqual(fs.readFileSync(f.disk), before);
    const step = (await f.call("/state")).tasks[0].subtasks[0];
    const ready = await f.cmd("task.toggleSubtask", { id: payload.id, subtaskId: step.id, done: true, expectedUpdatedAt: payload.expectedUpdatedAt });
    await f.cmd("task.accept", { id: payload.id, expectedUpdatedAt: ready.updatedAt });
    const [closed] = (await f.call("/state")).tasks;
    assert.equal((await save({ expectedUpdatedAt: closed.updatedAt })).status, 409);
    assert.equal((await f.call("/state")).tasks[0].notes, original);
  });
}
