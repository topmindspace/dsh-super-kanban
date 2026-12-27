import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { board, key, raw, seed } from "./helpers/package-fixture.mjs";
import { HISTORY_LIMIT, pushHistory } from "../server/store.mjs";

test("history retains only a current user percentage, never a superseded value or a stale approval", () => {
  const fill = task => {
    for (let i = 0; i < HISTORY_LIMIT + 2; i++) pushHistory(task, { kind: "edit", by: "user" });
    assert.equal(task.history.length, HISTORY_LIMIT);
    return task.history.filter(entry => entry.kind !== "edit");
  };
  const user = { kind: "progress", by: "user", to: 37 };
  const row = { progress: 37, history: [{ kind: "status", by: "user", to: "done" }, user] };
  assert.deepEqual(fill(structuredClone(row)), [user]);
  assert.deepEqual(fill({ ...row, progress: 50, history: [user] }), []);
  assert.deepEqual(fill({ ...row, history: [user, { ...user, by: "ai" }] }), []);
});

const state = f => JSON.parse(readFileSync(f.disk, "utf8"));
const card = (f, id) => state(f).tasks.find(item => item.id === id);
const ref = task => ({ id: task.id, expectedCreatedAt: task.createdAt, expectedUpdatedAt: task.updatedAt });
const merge = (f, target, source) => f.cmd("task.merge", { ...ref(target), sourceId: source.id, expectedSourceUpdatedAt: source.updatedAt });
async function receive(from, to, choice = "local", reset = false) {
  const bytes = await from.pack("sync", 200, { reset });
  const preview = await to.preview(bytes);
  const choices = Object.fromEntries(preview.conflicts.map(item => [item.id,
    typeof choice === "string" ? choice : choice[item.field]]));
  await to.restore(bytes, preview, 200, { choices });
  return preview;
}
async function mergedFixture(t, host, targetNew = false) {
  const a = board(t, host), b = board(t, host === "dsh" ? "minimax" : "dsh");
  const { version: source } = await seed(a, false);
  const makeTarget = () => a.cmd("task.create", { title: "Target" });
  const first = targetNew ? null : await makeTarget();
  const other = await a.cmd("task.create", { title: "Independent" });
  await receive(a, b);
  const target = first || await makeTarget();
  await merge(a, target, source);
  await a.cmd("task.update", { id: other.id, patch: { notes: "New information" } });
  return { a, b, source, target, other };
}

for (const host of ["dsh", "minimax"]) {
  for (const reset of [false, true]) test(host + " keeps the local revision owner, still imports unrelated changes (reset=" + reset + ")", async t => {
    const { a, b, target, source, other } = await mergedFixture(t, host, reset);
    const preview = await receive(a, b, "incoming", reset);
    assert.ok(preview.retained.some(item => item.taskId === target.id && item.field === "交付版本" &&
      item.reason.includes("其他任务")));
    assert.equal(preview.skippedFiles, reset ? 1 : 0);
    assert.equal(card(b, other.id).notes, "New information");
    assert.equal(card(b, target.id).deliverySeries, undefined);
    assert.equal(card(b, source.id).deliverySeries[0].versions[0].id, source.deliverySeries[0].versions[0].id);
    const [copy] = (await b.file({ action: "inventory" })).files;
    assert.equal(copy.owner.title, source.title);
    assert.deepEqual(Buffer.from((await b.file({ action: "recover", archiveId: copy.archiveId })).base64, "base64"), raw);
    // Returning the divergent cards must not recreate the source on the merged peer.
    await receive(b, a);
    assert.equal(card(a, source.id), undefined);
    assert.ok(card(a, target.id).deliverySeries);
    await b.pack("migrate");
  });

  for (const batch of [false, true]) test(host + " rejects conflicting recovery atomically (batch=" + batch + ")", async t => {
    const { a, b, source, target, other } = await mergedFixture(t, host);
    if (batch) await b.cmd("task.batch", { ids: [source.id, other.id], delete: true, includeDeleteReceipt: true });
    else await b.cmd("task.delete", ref(card(b, source.id)));
    await receive(a, b);
    const receipts = (await b.call("/state")).maintenance.recovery.map(({ id, receipt }) => ({ id, receipt }));
    const before = state(b);
    const selected = receipts.find(row => row.id === source.id);
    assert.equal((await b.rawRequest("/command", { op: "task.restoreReviewed",
      payload: { ...selected, checkedEntry: before.recovery.find(row => row.task.id === source.id) } })).status, 409);
    const reply = await b.rawRequest("/command", batch
      ? { op: "task.restoreBatchReviewed", payload: { deletedTasks: receipts } }
      : { op: "task.restoreReviewed", payload: receipts[0] });
    assert.equal(reply.status, 409);
    assert.match(reply.data.message, /交付版本/);
    assert.deepEqual(state(b), before);
    b.restart();
    assert.equal(card(b, source.id), undefined);
    if (batch) assert.equal(card(b, other.id), undefined);
    assert.equal((await b.file({ action: "inventory" })).files[0].owner.title, target.title);
    await b.pack("sync");
    await b.pack("migrate");
    const clean = board(t, host === "dsh" ? "minimax" : "dsh");
    const bytes = await b.pack("full");
    await clean.restore(bytes, await clean.preview(bytes));
    assert.equal((await clean.file({ action: "inventory" })).files[0].owner.title, target.title);
  });

  test(host + " keeps ambiguous legacy copies readable but never orphaned or removable", async t => {
    const f = board(t, host);
    const { version: owner, copy } = await seed(f, false);
    const duplicate = await f.cmd("task.create", { title: "Duplicate" });
    const data = state(f);
    data.tasks.find(item => item.id === duplicate.id).deliverySeries = owner.deliverySeries;
    writeFileSync(f.disk, JSON.stringify(data));
    f.restart();
    const archiveId = copy.archiveId;
    assert.equal((await f.file({ action: "inventory" })).files[0].ownerConflict, true);
    const versionId = owner.deliverySeries[0].versions[0].id;
    for (const body of [{ action: "discard", archiveId }, { action: "remove", ...ref(owner), key, versionId, archiveId }]) {
      assert.equal((await f.rawRequest("/delivery-files", body)).status, 409);
    }
    assert.deepEqual(Buffer.from((await f.file({ action: "recover", archiveId })).base64, "base64"), raw);
    await f.pack("full", 409);
    const args = { id: owner.id, sourceId: duplicate.id, expectedUpdatedAt: owner.updatedAt,
      expectedSourceUpdatedAt: duplicate.updatedAt };
    const attempt = payload => f.rawRequest("/command", { op: "task.merge", payload });
    assert.equal((await attempt(args)).status, 409);
    const repair = { ...args, repairDeliveryOwners: true };
    assert.notEqual((await attempt({ ...repair, expectedSourceUpdatedAt: undefined })).status, 200);
    const version = data.tasks.find(row => row.id === duplicate.id).deliverySeries[0].versions[0];
    const other = { ...version, decision: "accepted", reviewedAt: version.at, reviewNote: "Different verdict" };
    for (const change of [other, { ...version, note: "Different note" }]) {
      const divergent = structuredClone(data);
      divergent.tasks.find(row => row.id === duplicate.id).deliverySeries[0].versions[0] = change;
      writeFileSync(f.disk, JSON.stringify(divergent));
      f.restart();
      assert.equal((await attempt(repair)).status, 409);
      assert.equal(state(f).tasks.length, 2);
    }
    writeFileSync(f.disk, JSON.stringify(data));
    f.restart();
    await f.cmd("task.merge", repair);
    assert.equal(state(f).tasks.length, 1);
    assert.deepEqual(card(f, owner.id).deliverySeries, owner.deliverySeries);
    assert.equal((await f.file({ action: "inventory" })).files[0].owner.title, owner.title);
    const receipts = (await f.call("/state")).maintenance.recovery;
    const undo = await f.rawRequest("/command", { op: "task.restoreReviewed",
      payload: { id: duplicate.id, receipt: receipts.find(row => row.id === duplicate.id).receipt } });
    assert.equal(undo.status, 409);
    const fresh = board(t, host);
    const bytes = await f.pack("full");
    await fresh.restore(bytes, await fresh.preview(bytes));
    assert.deepEqual(card(fresh, owner.id).deliverySeries, owner.deliverySeries);
    assert.equal((await fresh.file({ action: "inventory" })).files[0].owner.title, owner.title);
  });

  test(host + " rejects duplicate owners within a recovery batch without blocking unrelated restores", async t => {
    const f = board(t, host);
    const { version: owner } = await seed(f, false);
    const twin = await f.cmd("task.create", { title: "Legacy duplicate" });
    const third = await f.cmd("task.create", { title: "Separate revision", reportedFiles: owner.reportedFiles });
    await f.cmd("task.delivery", { ...ref(third), action: "register", key, versionId: null, note: "Other" });
    await f.cmd("task.delete", ref(card(f, third.id)));
    const old = state(f);
    old.tasks.find(item => item.id === twin.id).deliverySeries = owner.deliverySeries;
    writeFileSync(f.disk, JSON.stringify(old));
    f.restart();
    const { receipt } = (await f.call("/state")).maintenance.recovery.find(row => row.id === third.id);
    await f.cmd("task.restoreReviewed", { id: third.id, receipt });
    assert.ok(card(f, third.id).deliverySeries.length);
    const { deletedTasks } = await f.cmd("task.batch", { ids: [owner.id, twin.id], delete: true, includeDeleteReceipt: true });
    const reply = await f.rawRequest("/command", { op: "task.restoreBatchReviewed", payload: { deletedTasks } });
    assert.equal(reply.status, 409);
    assert.match(reply.data.message, /交付版本/);
    assert.deepEqual(state(f).tasks.map(item => item.id), [third.id]);
  });

  test(host + " reviews an assignment to an archived project before changing either peer", async t => {
    const a = board(t, host), b = board(t, host === "dsh" ? "minimax" : "dsh");
    const { id: projectId } = await a.cmd("project.create", { name: "Closed" });
    const { id } = await a.cmd("task.create", { title: "Moved" });
    await receive(a, b);
    await b.cmd("project.update", { id: projectId, expectedUpdatedAt: state(b).projects[0].updatedAt,
      patch: { archived: true } });
    await a.cmd("task.update", { id, patch: { projectId } });
    await a.cmd("task.create", { title: "New", projectId });
    const incoming = await receive(a, b, "local");
    assert.equal(incoming.conflicts.filter(row => row.field === "所属项目").length, 2);
    assert.ok(state(b).tasks.every(row => row.projectId === null));
    const back = await receive(b, a, "local");
    assert.equal(back.conflicts.filter(row => row.field === "所属项目").length, 2);
    assert.ok(state(a).tasks.every(row => row.projectId === projectId));
  });

  test(host + " round-trip keeps independent memories editable and can receive a later distinct note", async t => {
    const a = board(t, host), b = board(t, host === "dsh" ? "minimax" : "dsh");
    const { id } = await a.cmd("project.create", { name: "Paper" });
    await receive(a, b);
    const memories = f => state(f).projects[0].memories;
    const change = (f, memory) => f.cmd("project.update", { id, expectedUpdatedAt: state(f).projects[0].updatedAt,
      patch: { memory: { kind: "constraint", text: "Use white paper", ...memory } } });
    await change(a, { action: "add", expiresOn: "2030-08-01" });
    await change(b, { action: "add" });
    const first = memories(a)[0], second = memories(b)[0];
    for (const [from, to] of [[a, b], [b, a]]) {
      const preview = await receive(from, to);
      assert.ok(preview.retained.some(row => row.kind === "memory"));
      assert.deepEqual(memories(to), [to === a ? first : second]);
    }
    // Each linked task brings the whole project with it. Do not ask the
    // paired receiver to acknowledge an unchanged memory on every packet.
    const addTask = () => a.cmd("task.create", { title: "Independent", projectId: id });
    await addTask();
    const repeated = await receive(a, b);
    assert.equal(repeated.summary.skipped, 0);
    assert.ok(!repeated.retained.some(row => row.kind === "memory"));
    await change(b, { id: second.id, action: "edit", expiresOn: "2030-09-01" });
    await addTask();
    assert.ok((await receive(a, b)).retained.some(row => row.kind === "memory"));
    await change(a, { id: first.id, action: "edit", expiresOn: "2030-08-02" });
    assert.ok((await receive(a, b)).retained.some(row => row.kind === "memory"));
    await change(a, { id: first.id, action: "edit", text: "Use recycled paper" });
    await receive(a, b);
    assert.deepEqual(memories(b).map(item => [item.text, item.expiresOn]), [
      ["Use recycled paper", "2030-08-02"], ["Use white paper", "2030-09-01"]]);
  });

  test(host + " preserves a manual progress-only change on an identical checklist after restart", async t => {
    const a = board(t, host), b = board(t, host === "dsh" ? "minimax" : "dsh");
    const { id } = await a.cmd("task.create", { title: "Independent progress" });
    await a.cmd("task.addSubtask", { id, text: "Review" });
    await a.cmd("task.update", { id, patch: { progress: 35 } });
    await receive(a, b);
    await receive(b, a);
    a.restart();
    await b.cmd("task.update", { id, patch: { progress: 55 } });
    const preview = await receive(b, a);
    assert.deepEqual(preview.conflicts, []);
    assert.equal(card(a, id).progress, 55);
    assert.equal((await a.call("/state")).stats.avgProgress, 55);
    assert.ok(preview.automatic.some(row => row.field === "进度" && row.incoming === "55%"));
    await receive(a, b);
    assert.equal(card(b, id).progress, 55);
  });

  test(host + " recomputes derived progress after choosing the local checklist and returning it", async t => {
    const a = board(t, host), b = board(t, host === "dsh" ? "minimax" : "dsh");
    const { id } = await a.cmd("task.create", { title: "Checklist" });
    await a.cmd("task.addSubtask", { id, text: "One" });
    await receive(a, b);
    await b.cmd("task.addSubtask", { id, text: "Two" });
    await a.cmd("task.toggleSubtask", { id, subtaskId: card(a, id).subtasks[0].id });
    const preview = await receive(a, b);
    b.restart();
    assert.equal(card(b, id).progress, 0);
    assert.equal((await b.call("/state")).stats.avgProgress, 0);
    assert.deepEqual(preview.conflicts.map(row => row.field), ["子任务"]);
    assert.ok(!preview.automatic.some(row => row.field === "进度" && row.incoming === "100%"));
    await receive(b, a, "incoming");
    assert.deepEqual(card(a, id).subtasks.map(item => item.done), [false, false]);
    assert.equal(card(a, id).progress, 0);
  });

  const scenarios = [["keep manual", 37], ["take manual", 72], ["empty checklist", 0],
    ["reviewed empty", 100], ["clear percentage", 100], ["take aged", 72], ["take legacy", 72], ["keep calculated", 50]];
  for (const [scenario, expected] of scenarios) test(host + " respects independent progress across sync and restart: " + scenario, async t => {
    const a = board(t, host), b = board(t, host === "dsh" ? "minimax" : "dsh");
    const { id } = await a.cmd("task.create", { title: "Proof", status: "in_progress" });
    await a.cmd("task.addSubtask", { id, text: "Verify" });
    await receive(a, b);
    const manual = async (f, progress) => {
      await f.cmd("task.update", { id, patch: { progress }, lockFields: ["progress"] });
      await f.cmd("task.unlock", { id, fields: ["progress"] });
    };
    await a.cmd("task.toggleSubtask", { id, subtaskId: card(a, id).subtasks[0].id });
    if (scenario === "keep manual") await manual(b, expected);
    if (scenario === "keep calculated") {
      await manual(b, 37);
      await b.cmd("task.addSubtask", { id, text: "Review" });
      await b.cmd("task.toggleSubtask", { id, subtaskId: card(b, id).subtasks[0].id });
    }
    if (scenario.startsWith("take")) {
      await manual(a, expected);
      if (scenario === "take aged") {
        for (let i = 0; i < HISTORY_LIMIT + 4; i++) await a.cmd("task.update", { id, patch: { notes: "Update " + i } });
        a.restart();
        const history = card(a, id).history;
        assert.equal(history.length, HISTORY_LIMIT);
        assert.equal(history.filter(e => e.kind === "progress" && e.by === "user" && e.to === expected).length, 1);
      }
      if (scenario === "take legacy") {
        const legacy = state(a), row = legacy.tasks.find(item => item.id === id);
        row.history = row.history.filter(e => e.kind !== "progress");
        writeFileSync(a.disk, JSON.stringify(legacy));
        a.restart();
      }
      await b.cmd("task.addSubtask", { id, text: "Review" });
    }
    if (scenario.includes("empty") || scenario === "clear percentage") {
      await b.cmd("task.removeSubtask", { id, subtaskId: card(b, id).subtasks[0].id });
      if (scenario === "empty checklist") await manual(b, 0);
    }
    const ticket = await receive(a, b, {
      "子任务": scenario === "clear percentage" || scenario === "keep calculated" ? "incoming" : "local",
      "进度": scenario.startsWith("keep") || scenario === "clear percentage" ? "local" : "incoming",
    });
    if (scenario === "keep manual") assert.deepEqual(ticket.conflicts.map(row => row.field), ["进度"]);
    if (scenario === "take aged") assert.ok(!ticket.conflicts.some(row => row.field === "进度"));
    if (scenario === "take legacy") assert.ok(ticket.conflicts.some(row => row.field === "进度"));
    if (scenario === "empty checklist") assert.ok(!ticket.automatic.some(row => row.field === "进度" && row.incoming === "100%"));
    const verify = async f => {
      f.restart();
      const row = card(f, id);
      assert.equal(row.progress, expected);
      if (scenario === "keep calculated") {
        const decisions = row.history.filter(e => e.kind === "progress" && e.by === "user" && e.to === expected);
        assert.equal(decisions.length, 1);
      }
      assert.equal((await f.call("/state")).stats.avgProgress, expected);
      assert.deepEqual(row.subtasks.map(item => item.done), scenario.includes("empty") ? [] :
        scenario.startsWith("take") ? [false, false] : [true]);
      assert.ok(!row.lockedFields.includes("progress"));
      assert.equal(row.status, "in_progress");
      assert.ok(!row.acceptedAt);
    };
    await verify(b);
    await receive(b, a, "incoming");
    await verify(a);
    await receive(a, b, "incoming");
    await verify(b);
  });
}
