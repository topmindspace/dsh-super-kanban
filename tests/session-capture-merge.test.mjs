import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createKanbanService } from "../server/service.mjs";
import { CAPTURE_LINK_LIMIT, captureLinks } from "../server/session-plan.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture, request } from "./helpers/card-write-fixture.mjs";

const capture = { captureKey: "b".repeat(64), captureStamp: 12 };
const merge = (target, source) => ({ id: target.id, sourceId: source.id,
  expectedUpdatedAt: target.updatedAt, expectedSourceUpdatedAt: source.updatedAt });

function workspace(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "kanban-inbox-merge-"));
  const open = () => createKanbanService({ runtime: { kind: "standalone", dataDir } });
  let service = open();
  t.after(() => { service.stop(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return {
    command: (op, payload) => request(service, "/command", { op, payload }),
    board: () => request(service, "/state"),
    backup: () => request(service, "/export"),
    restart() { service.stop(); service = open(); },
  };
}

async function run(board, op, payload, expected = 200) {
  const result = await board.command(op, payload);
  assert.equal(result.status, expected, op + " " + (result.data.message || ""));
  return result.data.data;
}

test("the surviving task carries the source conversation and pending delivery until a reviewed undo", async t => {
  const board = workspace(t);
  const source = await run(board, "task.create", { title: "Source", ...capture, captureReview: true, reportedFiles: ["source.md"] });
  const target = await run(board, "task.create", { title: "Keep", reportedFiles: ["keep.md"] });
  await run(board, "task.merge", merge(target, source));
  board.restart();
  const { data } = await board.board();
  assert.equal(data.tasks.length, 1);
  const [kept] = data.tasks;
  assert.equal(kept.id, target.id);
  assert.equal(kept.captureKey, capture.captureKey);
  assert.equal(kept.captureStamp, capture.captureStamp);
  assert.equal(kept.attention, "acceptance");
  assert.deepEqual(kept.reportedFiles, ["keep.md", "source.md"]);
  assert.equal((await board.backup()).status, 200);
  await run(board, "task.create", { title: "Duplicate", ...capture }, 409);
  await run(board, "task.restoreReviewed", data.maintenance.recovery[0]);
  board.restart();
  const restored = (await board.board()).data.tasks;
  assert.deepEqual(restored.filter(row => row.captureKey === capture.captureKey).map(row => row.id), [source.id]);
  const original = restored.find(row => row.id === source.id);
  assert.equal(original.attention, "acceptance");
  assert.deepEqual(original.reportedFiles, ["source.md"]);
  const survivor = restored.find(row => row.id === target.id);
  assert.equal(survivor.captureStamp, undefined);
  assert.ok(!survivor.attention);
  assert.deepEqual(survivor.reportedFiles, ["keep.md"]);
});

test("merging different chats preserves their owners and watermarks on undo, and refuses to bury pending work", async t => {
  const board = workspace(t);
  const source = await run(board, "task.create", { title: "Pending", ...capture, captureReview: true });
  const other = await run(board, "task.create", { title: "Other", captureKey: "a".repeat(64), captureStamp: 0 });
  const done = await run(board, "task.create", { title: "Done", status: "done" });
  const before = (await board.board()).data;
  await run(board, "task.merge", merge(done, source), 409);
  board.restart();
  const after = (await board.board()).data;
  assert.deepEqual(after.tasks, before.tasks);
  assert.deepEqual(after.maintenance.recovery, before.maintenance.recovery);
  const survivor = await run(board, "task.merge", merge(other, source));
  assert.deepEqual(captureLinks(survivor), [...captureLinks(other), ...captureLinks(source)]);
  assert.equal(survivor.attention, "acceptance");
  assert.equal((await board.backup()).status, 200);
  board.restart();
  await run(board, "task.restoreReviewed", (await board.board()).data.maintenance.recovery[0]);
  const restored = (await board.board()).data.tasks;
  for (const original of [other, source]) {
    const card = restored.find(row => row.id === original.id);
    assert.deepEqual(captureLinks(card), captureLinks(original));
    assert.equal(card.attention, original.attention);
  }
});

test("linking a second chat is opt-in, tracks an independent clock and promotes it when the first is unlinked", async t => {
  const board = workspace(t);
  const first = await run(board, "task.create", { title: "Posters", ...capture, captureReview: true });
  const second = { captureKey: "c".repeat(64), captureStamp: 4 };
  const update = (task, patch, status) => run(board, "task.update", { id: task.id, expectedUpdatedAt: task.updatedAt, patch }, status);
  await update(first, second, 409);
  await update(first, { captureLinks: [{ key: second.captureKey, stamp: 4 }] }, 400);
  const linked = await update(first, { ...second, appendCapture: true });
  assert.equal(linked.appendCapture, undefined);
  assert.equal(linked.attention, "acceptance");
  assert.deepEqual(linked.captureLinks, [{ key: second.captureKey, stamp: 4 }]);
  await run(board, "task.create", { title: "Duplicate", ...second }, 409);
  await update(linked, { ...second, captureStamp: 3 }, 409);
  await update(linked, { ...second, appendCapture: true }, 409);
  await update(linked, { ...capture, captureStamp: 5 }, 409);
  const changed = await update(linked, { ...second, captureStamp: 5 });
  assert.equal(changed.captureStamp, 12);
  assert.equal(changed.captureLinks[0].stamp, 5);
  assert.notEqual(changed.updatedAt, linked.updatedAt);
  board.restart();
  const survivor = await update(changed, { unlinkCapture: capture.captureKey });
  assert.equal(survivor.captureKey, second.captureKey);
  assert.equal(survivor.captureStamp, 5);
  assert.equal(survivor.captureLinks, undefined);
  assert.equal(survivor.attention, "acceptance");
  await run(board, "task.create", { title: "Released", ...capture });
  const single = await update(survivor, { unlinkCapture: second.captureKey });
  assert.ok(!single.captureKey && !single.attention);
  await run(board, "task.captureSession", { id: first.id, sessionId: "foreign" }, 403);
});

test("the chat limit protects each previous receipt across edits, merges and recovery", async t => {
  const board = workspace(t);
  let card = await run(board, "task.create", { title: "Full task", ...capture });
  for (let i = 1; i < CAPTURE_LINK_LIMIT; i++) {
    card = await run(board, "task.update", { id: card.id, expectedUpdatedAt: card.updatedAt,
      patch: { appendCapture: true, captureKey: String(i).padStart(64, "0"), captureStamp: i } });
  }
  assert.equal(captureLinks(card).length, CAPTURE_LINK_LIMIT);
  const extra = { captureKey: "d".repeat(64), captureStamp: 1 };
  await run(board, "task.update", { id: card.id, expectedUpdatedAt: card.updatedAt, patch: { ...extra, appendCapture: true } }, 400);
  const other = await run(board, "task.create", { title: "Another task", ...extra });
  await run(board, "task.merge", merge(card, other), 400);
  assert.equal((await board.backup()).status, 200);
  await run(board, "task.delete", { id: card.id });
  const record = (await board.board()).data.maintenance.recovery[0];
  const conflict = card.captureLinks.at(-1);
  const claimed = await run(board, "task.update", { id: other.id, expectedUpdatedAt: other.updatedAt,
    patch: { appendCapture: true, captureKey: conflict.key, captureStamp: 15 } });
  await run(board, "task.restoreReviewed", record, 409);
  await run(board, "task.update", { id: claimed.id, expectedUpdatedAt: claimed.updatedAt, patch: { unlinkCapture: conflict.key } });
  const restored = await run(board, "task.restoreReviewed", record);
  assert.deepEqual(captureLinks(restored), captureLinks(card));
});

test("a new reply on a transferred conversation prevents a stale undo from dropping that reply", async t => {
  const board = workspace(t);
  const source = await run(board, "task.create", { title: "Source", ...capture });
  const target = await run(board, "task.create", { title: "Target" });
  const kept = await run(board, "task.merge", merge(target, source));
  const receipt = (await board.board()).data.maintenance.recovery[0];
  await run(board, "task.update", { id: kept.id, expectedUpdatedAt: kept.updatedAt,
    patch: { ...capture, captureStamp: 13, notes: "Latest response" } });
  await run(board, "task.restoreReviewed", receipt, 409);
  const { data } = await board.board();
  assert.equal(data.tasks.length, 1);
  assert.equal(data.tasks[0].captureStamp, 13);
  assert.equal(data.tasks[0].notes, "Latest response");
  assert.deepEqual(data.maintenance.recovery, [receipt]);
});

for (const host of ["DSH", "MiniMax"]) {
  test(host + " counts distinct references before merging and never silently drops the 25th file", async t => {
    const board = host === "MiniMax" ? workspace(t) : cardFixture({ createStore, createEmptyState, createKanbanService }, 0);
    if (host === "DSH") t.after(board.dispose);
    const refs = Array.from({ length: 24 }, (_, i) => "reference-" + i + ".pdf");
    const target = await run(board, "task.create", { title: "Target", reportedFiles: refs });
    const extra = await run(board, "task.create", { title: "Extra", reportedFiles: [refs[1], "another.pdf"] });
    const duplicate = await run(board, "task.create", { title: "Overlap", reportedFiles: [refs[2]] });
    const before = (await board.board()).data;
    await run(board, "task.merge", merge(target, extra), 400);
    const after = (await board.board()).data;
    assert.deepEqual(after.tasks, before.tasks);
    assert.deepEqual(after.maintenance.recovery, before.maintenance.recovery);
    const kept = await run(board, "task.merge", merge(target, duplicate));
    assert.deepEqual(kept.reportedFiles, refs);
  });
}
