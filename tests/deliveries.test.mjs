import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { applyDelivery } from "../server/delivery-versions.mjs";
import { mergeArtifacts } from "../server/task-merge.mjs";

const read = name => readFileSync(new URL("../client/" + name + ".js", import.meta.url), "utf8");
const main = read("main");
const model = vm.runInNewContext(main.slice(main.indexOf("function artifactsOf("), main.indexOf("function primaryArtifactOf(")) +
  read("deliveries") + "\n;({ artifactCatalog, artifactRowsForType, deliveryPageText, deliveryVerdict, deliveryBadge, deliveryReviewCurrent })", {
  seqOf: x => x, timeValue: value => Number(value) || 0, t: key => key, taskScopeLabel: task => task.projectName || "",
});
const { artifactCatalog, artifactRowsForType, deliveryPageText } = model;
const first = { id: "a", path: "out/RESULT.PDF", time: 40, kind: "deliverable", sessionId: "one" };
const second = { ...first, id: "b", sessionId: "two", time: 39 };
const later = { ...first, id: "c", time: 50, kind: "modified" };
const ids = rows => Array.from(rows, row => row.id);

test("a pinned review cannot silently inherit another revision, verdict or historical note", () => {
  const card = { id: "A", createdAt: "original", updatedAt: "same timestamp", reportedFiles: ["proof.pdf"] };
  const key = JSON.stringify(["reported", "proof.pdf"]);
  applyDelivery(card, { action: "register", versionId: null, key, note: "First proof" });
  applyDelivery(card, { action: "register", versionId: card.deliverySeries[0].versions[0].id, key, note: "Second proof" });
  const row = task => artifactCatalog([task]).items[0];
  const original = row(card);
  assert.ok(model.deliveryReviewCurrent(original, row(structuredClone(card))));
  for (const change of [
    task => task.createdAt = "replacement",
    task => task.archived = true,
    task => task.deliverySeries[0].versions[0].note = "Other proof",
    task => task.deliverySeries[0].versions[1].decision = "accepted",
    task => task.deliverySeries[0].versions[1].id = "replacement",
  ]) {
    const next = structuredClone(card);
    change(next);
    assert.equal(model.deliveryReviewCurrent(original, row(next)), false);
  }
});

test("relative artifacts retain each session while real absolute paths are deduplicated consistently", () => {
  const inputs = [later, second, first];
  const check = (data, expected) => {
    assert.deepEqual(ids(mergeArtifacts(data, [], false)), expected);
    const catalog = artifactCatalog([{ id: "card", artifacts: data }]);
    assert.deepEqual(ids(catalog.items.map(row => row.artifact)), expected);
  };
  check(inputs, ["a", "b"]);
  check(inputs.map(item => ({ ...item, sessionId: "" })), ["a"]);
  for (const absPath of ["/tmp/RESULT.PDF", "C:\\artifacts\\RESULT.PDF", "\\\\share\\demo\\RESULT.PDF"]) {
    check(inputs.map(item => ({ ...item, absPath })), ["a"]);
    check(inputs.map(item => ({ ...item, path: absPath })), ["a"]);
  }
  check([{ ...first, absPath: "/tmp/x" }, { ...second, absPath: "/tmp/y" }], ["a", "b"]);
});

test("the same reported reference cannot borrow native preview rights, or disappear across cards", () => {
  const one = { id: "T1", title: "Design", projectName: "Launch", updatedAt: 14,
    reportedFiles: [first.path, first.path], artifacts: [first, { ...second, missing: true }],
    localFiles: [{ id: "r", tool: "opencode", name: "receipt.txt", sessionTitle: "Archive", excerpt: "Hidden" }] };
  const two = { id: "T2", title: "Review", updatedAt: 15, reportedFiles: [first.path] };
  const catalog = artifactCatalog([one, two]);
  assert.equal(catalog.items.length, 5);
  assert.equal(catalog.kinds.get("reported"), 2);
  assert.equal(catalog.kinds.get("missing"), 1);
  assert.equal(catalog.kinds.get("snapshot"), 1);
  assert.equal(new Set(catalog.items.map(x => x.key)).size, 5);
  const references = artifactRowsForType(catalog, ".pdf", { kind: "reported" });
  assert.deepEqual(Array.from(references, row => row.task.id), ["T2", "T1"]);
  assert.ok(references.every(row => !row.artifact.sessionId && !row.artifact.absPath));
  assert.equal(artifactRowsForType(catalog, ".pdf", { kind: "reported", query: "result  LAUNCH" }).length, 1);
  assert.equal(artifactRowsForType(catalog, ".txt", { query: "Archive" }).length, 1);
  assert.equal(artifactRowsForType(catalog, "", { query: "Hidden" }).length, 0);
  assert.equal(artifactCatalog([one, two], ["dsh"]).items.length, 2);
  assert.equal(artifactCatalog([one, two], ["opencode"]).items.length, 1);
});

test("copy text covers only current rows, with source, trust label and no private excerpts or extra paths", () => {
  const task = { id: "private-id", title: "Check\nposter", projectName: "Expo",
    artifacts: [{ ...first, absPath: "/private/RESULT.PDF" }], reportedFiles: ["out/A.png"],
    localFiles: [{ id: "file", tool: "opencode", name: "receipt.txt", sessionTitle: "Archive", excerpt: "Hidden" }] };
  const catalog = artifactCatalog([task]);
  const text = deliveryPageText(catalog.items);
  assert.match(text, /来源文件 · out\/RESULT.PDF · Check poster · Expo/);
  assert.match(text, /文字引用，未核实 · out\/A.png/);
  assert.doesNotMatch(text, /private|Hidden|Archive/);
  assert.equal(text.split("\n").length, 3);
  assert.doesNotMatch(deliveryPageText(catalog.items.slice(0, 1)), /A.png|receipt.txt/);
});

test("task grouping preserves file order within each source and never mixes equally titled cards", () => {
  const one = { id: "a", title: "Cover", artifacts: [first, { ...first, path: "old.txt", time: 10 }] };
  const two = { id: "b", title: "Cover", artifacts: [second, { ...second, path: "other.pdf", time: 5 }] };
  const catalog = artifactCatalog([one, two]);
  const tasks = rows => Array.from(rows, row => row.task.id);
  assert.deepEqual(tasks(artifactRowsForType(catalog, "", { grouped: true })), ["a", "a", "b", "b"]);
  assert.deepEqual(tasks(artifactRowsForType(catalog, ".pdf", { grouped: true, query: "cover" })), ["a", "b", "b"]);
  assert.deepEqual(tasks(catalog.items), ["a", "b", "a", "b"]);
});

test("browser identity resolves to the same source on both hosts and hides old verdicts after evidence changes", () => {
  const task = { id: "a", title: "Poster", artifacts: [{ ...first, seq: 13 }], reportedFiles: [first.path],
    localFiles: [{ id: "u", tool: "opencode", name: "Capture", modified: 23 }] };
  const rows = () => artifactCatalog([task]).items;
  for (const item of rows()) {
    const key = item.seriesKey;
    applyDelivery(task, { action: "register", versionId: null, key, note: "Private version notes" });
    assert.equal(model.deliveryVerdict(rows().find(row => row.seriesKey === key)), "pending");
    const versionId = task.deliverySeries.at(-1).versions[0].id;
    applyDelivery(task, { action: "accepted", versionId, key, note: "Private review" });
  }
  assert.deepEqual(Array.from(rows(), model.deliveryVerdict), ["accepted", "accepted", "accepted"]);
  task.artifacts[0].seq++;
  task.localFiles[0].modified++;
  const byType = type => rows().find(row => row.kind === type);
  assert.equal(model.deliveryVerdict(byType("snapshot")), "changed");
  assert.equal(model.deliveryVerdict(byType("deliverable")), "changed");
  assert.equal(model.deliveryVerdict(byType("reported")), "accepted");
  task.artifacts = [];
  const retired = byType("missing");
  assert.equal(model.deliveryVerdict(retired), "retired");
  assert.ok(retired.retired);
  assert.equal(retired.artifact.absPath, undefined);
  assert.equal(retired.artifact.path, undefined);
  assert.doesNotMatch(deliveryPageText(rows()), /Private/);
  assert.equal(artifactCatalog([task], ["opencode"]).items.length, 1);
});
