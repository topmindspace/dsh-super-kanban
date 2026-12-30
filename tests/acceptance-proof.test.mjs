import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

const app = () => vm.runInNewContext(assembleClient({ web: true }) +
  "\n;({ acceptanceProof, proofText })", {
    React: { Component: class {} }, document: { documentElement: { lang: "zh" } },
  });
const today = "2026-04-01T12:00:00.000Z";
const task = { id: "paper", title: "Map", createdAt: today, updatedAt: today, status: "in_progress",
  acceptanceCriteria: "Windows 测试通过\nLinux tests pass\nPrint the map",
  notes: "Windows 测试通过 0 项。\nLinux tests passed.\nDo not copy private notes.",
  reportedFiles: ["draft/map.pdf"] };
const key = JSON.stringify(["reported", "draft/map.pdf"]);
const version = { id: "sheet1", at: today, note: "Print the map", observed: "", decision: "revise", reviewNote: "Fix the label" };

test("partial pass counts, plans and file mentions cannot fill a verification gap", () => {
  const { acceptanceProof, proofText } = app();
  const card = { ...task, deliverySeries: [{ key, versions: [version] }] };
  const before = structuredClone(card);
  const proof = acceptanceProof(card);
  assert.deepEqual(Array.from(proof.rows, row => row.state), ["pending", "reported", "missing"]);
  assert.equal(proof.rows[2].files[0].row.seriesKey, key);
  assert.equal(proof.rows[2].files[0].verdict, "revise");
  assert.equal(proof.rows[2].files[0].source, "reported");
  const summary = proofText(proof);
  assert.match(summary, /要求 1/);
  assert.match(summary, /v1/);
  assert.doesNotMatch(summary, /Windows|draft|map\.pdf|private|sheet1|Fix the label/);
  assert.deepEqual(card, before);
});

test("keep source identity, new observations and missing links separate from similarly named quotes", () => {
  const { acceptanceProof, proofText } = app();
  const source = { name: "map.pdf", path: "map.pdf", sessionId: "current", kind: "deliverable", seq: 8, time: 50 };
  const linked = { ...task, primarySessionId: source.sessionId, acceptanceCriteria: "Print draft/map.pdf\nReview map.pdf",
    artifacts: [source, { ...source, sessionId: "gone" }, { ...source, path: "missing.pdf", missing: true }],
    localFiles: [{ tool: "codex", id: "receipt", name: "map.pdf", excerpt: "private" }],
    deliverySeries: [{ key: JSON.stringify(["host", ["current", "map.pdf"]]),
      versions: [{ ...version, decision: "accepted", note: "Old proof", observed: JSON.stringify(["current", 7, 40]) }] },
    { key: JSON.stringify(["reported", "old.pdf"]), name: "old.pdf", versions: [version] }] };
  const proof = acceptanceProof(linked);
  assert.equal(proof.files.length, 6);
  assert.equal(proof.files.filter(file => file.original).length, 1);
  assert.equal(proof.files.find(file => file.original).verdict, "changed");
  assert.deepEqual(Array.from(proof.rows[0].files, file => file.source), ["reported"]);
  const exportText = proofText(proof);
  assert.match(exportText, /来源有变化/);
  assert.match(exportText, /仅文件信息/);
  assert.match(exportText, /仅保留版本记录/);
  assert.doesNotMatch(exportText, /pdf|private|current|gone|已通过/);
});

test("newer editions invalidate a dated check, and user requests never count as results", () => {
  const { acceptanceProof, proofText } = app();
  const card = { ...task, notes: "", acceptanceCriteria: "1. Windows 测试通过\n2. Linux tests pass\n3. Print the guide",
    evidence: [{ kind: "user", quote: "Linux tests passed." },
      { kind: "assistant", time: Date.parse(today) - 1000, quote: "Windows 测试全部通过。" }],
    issues: [{ text: "Print the guide again", source: "manual" }],
    deliverySeries: [{ key, versions: [{ ...version, note: "Windows 测试", decision: "accepted" }] }] };
  const proof = acceptanceProof(card);
  assert.deepEqual(Array.from(proof.rows, row => row.state), ["stale", "missing", "missing"]);
  assert.equal(proof.rows[2].issues.length, 1);
  assert.doesNotMatch(proofText(proof), /guide|Linux|Windows/);
  const checks = patch => acceptanceProof({ ...card, deliverySeries: [], ...patch }).rows[0].state;
  assert.equal(checks({ notes: "Windows 测试失败。" }), "conflict");
  assert.equal(checks({ sessionContext: { verificationPending: true } }), "pending");
  assert.equal(checks({ needsAcceptanceReview: true }), "stale");
  assert.equal(checks({ notes: "Windows 测试失败。", evidence: [] }), "failed");
  assert.equal(checks({ evidence: [{ kind: "assistant", sessionId: "removed", quote: "Windows 测试全部通过。" }] }), "missing");
});

test("a copyable checklist never contains criteria, phone numbers, local paths or address details", () => {
  const { acceptanceProof, proofText } = app();
  const details = "Delivery to 123 Sample Street\nContact 555 010 0000\nPrivate address\nVerify /private/notes.pdf";
  const card = { ...task, acceptanceCriteria: details, notes: "Private notes", issues: [{ text: "Private address" }] };
  const proof = acceptanceProof(card);
  assert.equal(proof.rows.length, 4);
  assert.doesNotMatch(proofText(proof), /Delivery|Sample|555|Private|Contact|address|\/|pdf|guide/i);
});
