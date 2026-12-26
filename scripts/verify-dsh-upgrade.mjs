// Offline install rehearsal with an official DSH CLI and two trusted unpacked
// npm packages. All writes and the short-lived browser login stay in a new home.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { assertUpgrade, packageInfo, testDsh } from "./dsh-test-host.mjs";

const [binary, previous, candidate] = process.argv.slice(2);
if (!binary || !previous || !candidate || process.argv.length !== 5) throw new Error("Usage: node scripts/verify-dsh-upgrade.mjs <dsh-executable> <old-package-dir> <new-package-dir>");
const packages = [previous, candidate].map(packageInfo);
assertUpgrade(packages[0].version, packages[1].version);
const plugin = "dsh-super-kanban";
const { run, install, boot, board, profile, dispose } = testDsh(binary);

try {
  const host = run("--version").trim();
  console.log("DSH", host);
  const [old, next] = packages;
  let project, original, addition, oldBackup, newBackup, rollback, finalBackup, archiveId;
  const fileName = "proof.txt", key = JSON.stringify(["reported", fileName]);
  const base64 = Buffer.from("Retain through rollback\n交付验收\n").toString("base64");
  const editedNote = "Edited after rollback";
  const addedTask = snapshot => snapshot.state.tasks.find(task => task.id === addition.id);
  const fileTarget = task => ({ id: task.id, key, expectedCreatedAt: task.createdAt,
    expectedUpdatedAt: task.updatedAt, versionId: task.deliverySeries[0].versions[0].id });
  const verifyAttachment = async (snapshot, files) => {
    const task = addedTask(snapshot);
    const expected = addedTask(newBackup);
    assert.deepEqual(task.deliverySeries, expected.deliverySeries);
    assert.equal(task.acceptedAt, expected.acceptedAt);
    const read = await files({ action: "read", archiveId, ...fileTarget(task) });
    assert.equal(read.base64, base64);
    assert.equal(read.files[0].name, fileName);
  };
  const originalIntact = snapshot => {
    const row = snapshot.state.tasks.find(t => t.id === original.id);
    assert.ok(row);
    assert.equal(row.title, original.title);
    assert.equal(row.projectId, project.id);
    assert.equal(row.notes, "Preserve this note");
    assert.equal(snapshot.state.tasks.filter(t => t.id === original.id).length, 1);
    assert.ok(snapshot.state.projects.some(p => p.id === project.id && p.name === project.name));
  };
  const verifyRestored = async (restored, target, files) => {
    originalIntact(restored);
    assert.deepEqual(restored.state.tasks.map(t => t.id).sort(), target.state.tasks.map(t => t.id).sort());
    for (const task of target.state.tasks) {
      const actual = restored.state.tasks.find(t => t.id === task.id);
      for (const field of ["title", "notes", "projectId", "createdAt", "status", "acceptedAt", "deliverySeries", "history"])
        assert.deepEqual(actual[field], task[field], "Restored task " + field);
    }
    // JSON only restores metadata. When the owning task is present, verify
    // the retained archive through the revision-bound API, not by filename.
    if (addedTask(target)) await verifyAttachment(restored, files);
  };
  install(old);
  await boot(async (cmd, backup) => {
    await cmd("settings.update", { patch: { autoScan: false, aiEnabled: false } });
    project = await cmd("project.create", { name: "Upgrade QA" });
    original = await cmd("task.create", { title: "Before upgrade", notes: "Preserve this note", projectId: project.id });
    oldBackup = await backup();
    originalIntact(oldBackup);
    console.log("PASS original task, project, owner access and JSON export");
  });
  install(next);
  await boot(async (cmd, backup, { files }) => {
    originalIntact(await backup());
    const ticket = await cmd("backup.preview", { backup: oldBackup });
    addition = await cmd("task.create", { title: "After upgrade", projectId: project.id, reportedFiles: [fileName] });
    await cmd("backup.restore", { ...ticket, backup: oldBackup }, 409);
    const delivery = await cmd("task.delivery", { id: addition.id, expectedCreatedAt: addition.createdAt, expectedUpdatedAt: addition.updatedAt,
      key, action: "register", versionId: null, note: "Synthetic revision" });
    assert.equal(delivery.deliverySeries[0].versions.length, 1);
    const attached = await files({ action: "attach", ...fileTarget(delivery), name: fileName, base64 });
    archiveId = attached.files[0].archiveId;
    const reviewed = await cmd("task.delivery", { ...fileTarget(delivery), action: "accepted", note: "Attachment verified" });
    assert.equal(reviewed.deliverySeries[0].versions[0].decision, "accepted");
    assert.equal(reviewed.acceptedAt, undefined);
    await cmd("task.accept", { id: addition.id, expectedUpdatedAt: reviewed.updatedAt });
    newBackup = await backup();
    originalIntact(newBackup);
    assert.ok(addedTask(newBackup).acceptedAt);
    assert.ok(!JSON.stringify(newBackup).includes(base64));
    await verifyAttachment(newBackup, files);
    console.log("PASS upgrade, archived file, independent approvals and stale replacement refusal");
  });
  install(old);
  await boot(async (cmd, backup) => {
    const row = await backup();
    originalIntact(row);
    const task = addedTask(row);
    assert.equal(task.title, addition.title);
    await cmd("task.update", { id: task.id, expectedUpdatedAt: task.updatedAt, patch: { notes: editedNote } });
    rollback = await cmd("task.create", { title: "Written by old host after rollback", projectId: project.id });
    const edited = await backup();
    originalIntact(edited);
    assert.equal(addedTask(edited).notes, editedNote);
    console.log("PASS rollback, old version edits and new task");
  });
  install(next);
  await boot(async (cmd, backup, { files }) => {
    const after = finalBackup = await backup();
    originalIntact(after);
    assert.equal(after.state.tasks.length, 3);
    assert.equal(after.state.tasks.find(t => t.id === rollback.id)?.title, rollback.title);
    assert.equal(addedTask(after).notes, editedNote);
    await verifyAttachment(after, files);
    for (const target of [oldBackup, newBackup, after]) {
      const preview = await cmd("backup.preview", {backup: target});
      await cmd("backup.restore", { ...preview, backup: target });
      await verifyRestored(await backup(), target, files);
    }
    console.log("PASS re-upgrade, retained revision and all three backup restores");
  });
  run("plugin", "--profile", "web", "remove", plugin);
  assert.ok(!JSON.parse(fs.readFileSync(path.join(profile, "package.json"), "utf8")).dsh.profile.bundles.includes(plugin));
  assert.ok(fs.existsSync(path.join(board, "storages", "super-kanban", "state.json")));
  install(next);
  await boot(async (_cmd, backup, { files }) => verifyRestored(await backup(), finalBackup, files));
  console.log("PASS uninstall and reinstall retained restored tasks, approvals and attachment bytes");
} finally {
  dispose();
}
