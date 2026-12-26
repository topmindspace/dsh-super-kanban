import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentAcceptanceReceipt } from "../server/acceptance.mjs";
import { standaloneBackupState, standaloneExport } from "../server/backup-file.mjs";
import { deliveryBinding } from "../server/delivery-files.mjs";
import { portableState } from "../server/portable-state.mjs";
import { createEmptyState, createStore, MANUAL_SUBTASK_LIMIT } from "../server/store.mjs";

const at = "2026-12-23T05:00:00.000Z";
const secret = "synthetic-host-only";
const basicTask = () => ({
  id: "t_0123456789abcdef", title: "Check paper size", origin: "manual", status: "in_progress",
  createdAt: at, updatedAt: at, notes: "A4 and A5", priority: "P1", progress: 50, archived: false,
});
const version = (observed = "") => ({ id: randomUUID(), at, note: "Page layout", observed });
const series = (source, id, name, observed) => ({
  key: JSON.stringify([source, id]), name, versions: [version(observed)],
});

function hostBoard() {
  const state = createEmptyState();
  const projectId = "p_" + randomUUID();
  const auto = {
    ...basicTask(), id: "t_89abcdef", origin: "auto+edited", projectId, workspaceId: secret,
    workspacePath: "/synthetic-projects/" + secret, creationSource: "llm", primarySessionId: secret,
    sessions: [{ id: secret }], ai: { model: secret }, sessionContext: { sessionId: secret },
    history: [{ by: "ai", kind: "create", note: secret, at }, { by: "user", kind: "edit", note: secret, at }],
    artifacts: [{ absPath: "/synthetic-projects/" + secret + "/proof.pdf", sessionId: secret }],
    localFiles: [{ id: secret }], evidence: [{ quote: secret }], keyFacts: [{ text: secret }],
    externalRefs: [{ id: secret }], lockedFields: ["status", "subtasks", secret],
    subtasks: [{ id: secret, text: "Header", done: true, source: "todo", seq: 3, sessionId: secret },
      { id: secret, text: "Footer", done: false, source: "manual" }],
    issues: [{ text: "Printer", id: secret, sessionId: secret, severity: "low" }],
    milestones: [{ text: "Proof", id: secret, sessionId: secret, done: true }],
    goal: { source: "session", text: "Prepare a sample", status: "active", sessionId: secret },
    acceptanceCriteria: "Signed proof", nextSteps: ["Print"], tags: ["print"],
  };
  const other = { ...basicTask(), archived: true, relations: [{ type: "related", taskId: auto.id }],
    subtasks: [{ id: secret, text: "Paper", done: false }] };
  auto.relations = [{ type: "depends_on", taskId: other.id }];
  state.projects.push({ id: projectId, name: "Poster", updatedAt: at, workspaceId: secret,
    memories: [{ id: randomUUID(), text: "Check margins", kind: "decision", createdAt: at, updatedAt: at,
      source: { taskId: auto.id, createdAt: at, updatedAt: at } }] });
  state.tasks.push(auto, other);
  state.ideas.push({ id: randomUUID(), text: "Try a new font", pinned: true, done: false, createdAt: at, updatedAt: at });
  state.recovery.push({ task: { ...other, title: secret } });
  state.deletedLog.push({ title: secret });
  state.settings.aiProvider = secret;
  return state;
}

test("portable transfer detaches host details and keeps active and archived work, links and memory attribution", t => {
  const state = hostBoard();
  const before = structuredClone(state);
  const { backup, summary, bindings } = portableState(state);
  assert.deepEqual(structuredClone(state), before);
  assert.equal(bindings.size, 0);
  assert.deepEqual(summary, { detached: 1, converted: 0 });
  assert.ok(!JSON.stringify(backup).includes(secret));
  const file = JSON.parse(JSON.stringify(backup));
  const raw = standaloneBackupState(file);
  assert.deepEqual(portableState(raw).backup.state, file.state);
  const dir = mkdtempSync(join(tmpdir(), "sk-transfer-state-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const options of [{ dataDir: dir }, { dshHome: dir }]) {
    const data = createStore(options).readBackup(structuredClone(raw));
    const [a, b] = data.tasks;
    assert.equal(a.origin, "manual");
    assert.match(a.id, /^t_[0-9a-f]{16}$/);
    assert.notEqual(a.id, state.tasks[0].id);
    assert.equal(data.projects[0].workspaceId, null);
    assert.equal(data.projects[0].memories[0].source.taskId, a.id);
    assert.equal(data.projects[0].memories[0].text, "Check margins");
    assert.deepEqual(data.ideas, state.ideas);
    assert.equal(a.projectId, data.projects[0].id);
    assert.equal(a.relations[0].taskId, b.id);
    assert.equal(b.relations[0].taskId, a.id);
    assert.equal(b.archived, true);
    assert.equal(a.progress, 50);
    assert.equal(a.notes, "A4 and A5");
    assert.equal(a.goal.source, "task");
    assert.equal(a.acceptanceCriteria, "Signed proof");
    assert.equal(a.milestones[0].text, "Proof");
    assert.equal(a.issues[0].text, "Printer");
    assert.deepEqual(a.subtasks.map(s => [s.text, s.done, s.source]), [["Header", true, "manual"], ["Footer", false, "manual"]]);
    assert.notEqual(a.subtasks[0].id, b.subtasks[0].id);
    assert.deepEqual(a.lockedFields, ["status", "subtasks"]);
    assert.deepEqual(data.deletedLog, []);
    assert.deepEqual(data.recovery, []);
    assert.doesNotThrow(() => standaloneExport(data));
  }
});

test("DSH host and local snapshot versions become distinct plain references and all immutable bindings map correctly", () => {
  const state = hostBoard();
  const original = state.tasks[0];
  original.reportedFiles = ["proof.pdf", "notes/brief.md", "/private/" + secret + "/proof.pdf",
    "C:\\Use" + "rs\\" + secret + "\\work.docx", "https://example.invalid/" + secret + "?q=" + secret];
  original.deliverySeries = [
    series("host", [secret, "proof.pdf"], "/private/" + secret + "/proof.pdf", secret),
    series("snapshot", ["tool", secret], "proof.pdf", secret),
    series("reported", "proof.pdf", "proof.pdf"),
    series("reported", "old.txt", "old.txt"),
  ];
  Object.assign(original.deliverySeries[0].versions[0], { decision: "revise", reviewNote: "Align pages", reviewedAt: at });
  original.deliverySeries[0].versions.push({ ...version(secret), decision: "accepted", reviewNote: "Approved", reviewedAt: at });
  const { backup, summary, bindings } = portableState(state);
  const result = standaloneBackupState(backup).tasks[0];
  assert.ok(!JSON.stringify(backup).includes(secret));
  assert.deepEqual(result.reportedFiles.slice(0, 4), ["proof.pdf", "notes/brief.md", "copy-2/proof.pdf", "work.docx"]);
  assert.equal(summary.converted, 3);
  assert.equal(bindings.size, 5);
  assert.equal(new Set(result.deliverySeries.map(group => group.key)).size, 4);
  assert.equal(result.reportedFiles.includes("old.txt"), false);
  for (const [i, row] of result.deliverySeries.entries()) {
    const source = original.deliverySeries[i];
    assert.equal(row.key, JSON.stringify(["reported", row.name]));
    for (const [j, v] of row.versions.entries()) {
      assert.deepEqual(v, { ...source.versions[j], observed: "" });
      assert.equal(bindings.get(deliveryBinding(source.key, source.versions[j])), deliveryBinding(row.key, v));
    }
  }
  assert.deepEqual(portableState(backup.state).backup.state, backup.state);
});

test("MiniMax fingerprints, false review signals and automation state do not travel with notes and valid acceptances", () => {
  const state = createEmptyState();
  const receipt = { by: "user", kind: "status", from: "in_progress", to: "done", at, note: "Accept" };
  const accepted = { ...basicTask(), completionBasis: "user", status: "done", history: [receipt] };
  state.tasks.push(accepted,
    { ...accepted, id: "t_1123456789abcdef", history: [receipt, { by: "ai", at, kind: "status", to: "done" }] },
    { ...basicTask(), id: "t_2123456789abcdef", captureKey: "a".repeat(64), captureStamp: 12, attention: "acceptance",
      captureLinks: [{ key: "b".repeat(64), stamp: 25 }], reportedFiles: ["notes/设计稿.pdf"] });
  const { backup, summary } = portableState(state);
  assert.equal(summary.detached, 1);
  assert.doesNotMatch(JSON.stringify(backup), /capture|aaaaaaa|bbbbbbb|settings/);
  const [real, stale, unbound] = standaloneBackupState(backup).tasks;
  assert.deepEqual(currentAcceptanceReceipt(real), { at });
  assert.equal(currentAcceptanceReceipt(stale), null);
  assert.equal(unbound.attention, undefined);
  assert.deepEqual(unbound.reportedFiles, ["notes/设计稿.pdf"]);
});

test("a full reference list keeps additional versions as history and never drops bindings", () => {
  const state = hostBoard();
  const task = state.tasks[0];
  task.reportedFiles = Array.from({ length: 24 }, (_, i) => "ref-" + i);
  task.deliverySeries = [series("host", [secret, "new.pdf"], "new.pdf", secret)];
  const { backup, bindings } = portableState(state);
  assert.equal(bindings.size, 1);
  assert.deepEqual(backup.state.tasks[0].reportedFiles, task.reportedFiles);
  assert.equal(backup.state.tasks[0].deliverySeries[0].name, "new.pdf");
});

test("migration rejects unsupported content and ambiguous file owners instead of silently trimming a transfer", () => {
  const invalid = [
    s => { s.tasks[0].notes = "x".repeat(4001); },
    s => { s.tasks[0].subtasks = Array.from({ length: MANUAL_SUBTASK_LIMIT + 1 }, () => ({ text: "item" })); },
    s => { s.tasks[1].id = s.tasks[0].id; },
    s => { s.tasks[1].relations[0].taskId = "missing"; },
    s => { s.tasks[1].deliverySeries = s.tasks[0].deliverySeries = [series("host", [secret, "proof.pdf"], "proof.pdf", secret)]; },
  ];
  for (const change of invalid) {
    const state = hostBoard();
    change(state);
    assert.throws(() => portableState(state), { code: "invalid-input" });
  }
});
