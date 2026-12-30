import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

const code = new vm.Script(assembleClient({ web: true }) + "\n;({ projectReviewSnapshot, reviewEvidence })");
const board = lang => code.runInNewContext({
  React: { Component: class {}, createElement() {} }, document: { documentElement: { lang } },
});
const now = new Date(2026, 2, 10, 16, 20).getTime();
const start = new Date(2026, 2, 4).getTime();
const stamp = at => new Date(at).toISOString();
const card = (title, fields = {}) => Object.freeze({
  id: "card-" + title, title, projectId: "garden", status: "in_progress", ...fields,
});
const review = (tasks, lang = "zh", options = {}) =>
  board(lang).projectReviewSnapshot({ scope: "project:garden", tasks, now, ...options });
const accepted = { status: "done", completionBasis: "user", acceptedAt: stamp(start) };
const move = { kind: "status", from: "in_progress", to: "done", by: "user", at: stamp(now) };

test("one current result per visible card, on seven local dates through now", () => {
  const printed = card("Printed map", accepted);
  const tasks = [printed, printed,
    card("Other", { ...accepted, projectId: "other" }), card("Archived", { ...accepted, archived: true }),
    card("Before", { ...accepted, acceptedAt: stamp(start - 1), updatedAt: stamp(now) }),
    card("Future", { ...accepted, acceptedAt: stamp(now + 1) }),
    card("Draft", { ...accepted, history: [move] }),
    card("Guide", { status: "done", completionBasis: "session_goal", history: [{ ...move, by: "ai" }] }),
    card("Discussion", { notes: "Finished", lastActivityAt: now })];
  const { results, input } = review(tasks);
  assert.deepEqual(Array.from(results, row => row.kind), ["accepted", "done", "done"]);
  assert.match(results[0].text, /2026-03-04.*已人工验收/);
  assert.match(results[1].text, /2026-03-10.*完成未验收/);
  assert.match(results[2].text, /会话已完成，未经人工验收/);
  assert.equal(results[0].title, printed.title);
  assert.doesNotMatch(input, /Printed map|Draft|Guide/);
  assert.equal(JSON.stringify(review(tasks.reverse()).results), JSON.stringify(results));
});

const file = "private-attachment.pdf";
const version = (decision = "accepted", extra = {}) => ({
  id: "test-v", observed: "", note: "Private file note", at: stamp(start), decision,
  reviewedAt: stamp(now), reviewNote: "Private review", ...extra,
});
const delivery = (...versions) => ({
  reportedFiles: [file], deliverySeries: [{ key: JSON.stringify(["reported", file]), versions }],
});

test("a pending-only report names the actual decision once without removing the local status", () => {
  const task = card("印刷展览手册", delivery(version(null, { reviewedAt: undefined })));
  const { report, results } = review([task]);
  assert.equal(results[0].text, "当前待核对 · 版本待验收");
  assert.equal(report.split("\n").at(-1), "• 「印刷展览手册」版本待验收");
  const english = review([{ ...task, title: "Print guide" }], "en");
  assert.equal(english.report.split("\n").at(-1), "• “Print guide” · Version awaiting review");
});

test("scope, receipt and version verdict may coexist without exposing their text", () => {
  const mixed = card("Park signs", { ...accepted, ...delivery(version("revise")),
    acceptanceCriteria: "Private address 123 Sample St. 555 010 0000", notes: "Private note",
    scopeProposal: { id: "proposal", title: "Private revision", goal: "Private work" } });
  const data = review([mixed]);
  assert.equal(data.results.length, 1);
  assert.match(data.results[0].text, /原范围已验收/);
  assert.match(data.results[0].text, /新范围待核对/);
  assert.match(data.results[0].text, /版本退修/);
  assert.equal(data.results[0].section, "scope");
  assert.doesNotMatch(data.input, /Park signs|proposal|Private|555|pdf/);
  assert.doesNotMatch(data.report, /proposal|Private|555|pdf/);
  assert.equal(data.report.match(/Park signs/g).length, 1);
  const safe = review([card("Private 555 010 0000", accepted), card("private-site.pdf", accepted),
    card("Session private-source", { ...accepted, primarySessionId: "private-source" })]);
  assert.doesNotMatch(safe.report, /555|private/i);
  assert.doesNotMatch(review([mixed], "en").report, /\p{Script=Han}/u);
  const revised = review([{ ...mixed, ...delivery(version("revise", { reviewedAt: stamp(now - 86400000) })) }]);
  assert.notEqual(revised.version, data.version);
});

test("only accessible current evidence can establish a delivery, never task-level acceptance", () => {
  const artifact = { kind: "deliverable", path: "private/artifact.pdf", time: now - 2 };
  const approved = card("Map", delivery(version()));
  const data = review([approved, card("Guide", { artifacts: [artifact, artifact] }),
    card("Pending", delivery(version(null, { reviewedAt: undefined }))),
    card("Superseded", delivery(version(), version(null, { id: "test-v2", reviewedAt: undefined }))),
    card("Changed", delivery(version("accepted", { observed: "previous" }))),
    card("Retired", { ...delivery(version()), reportedFiles: [] }),
    card("Missing", { artifacts: [artifact, { ...artifact, missing: true, time: now }] }),
    card("Quoted", { reportedFiles: [file] })]);
  assert.deepEqual(Array.from(data.results, row => row.kind), ["passed", "delivered", "review", "review", "review"]);
  assert.equal(data.accepted, 0);
  assert.equal(data.results.filter(row => row.text.includes("版本已通过")).length, 1);
  assert.doesNotMatch(data.report, /private|Missing|Retired|Quoted|已人工验收/i);
  const hidden = board("zh").reviewEvidence(approved, ["codex"]);
  assert.deepEqual(Array.from(review([hidden]).results), []);
});

test("a dated owner resolution needs corroboration and disappears after reopening", () => {
  const issue = "Private entrance";
  const event = { by: "user", kind: "edit", note: "解决问题：" + issue, at: stamp(start) };
  const resolved = { resolvedIssues: [issue], history: [event] };
  const data = review([card("Access", { ...resolved, history: [event, event] }),
    card("Repairs", { ...resolved, history: [{ ...event, note: "Resolve issue: " + issue }] }),
    card("Reopened", { ...resolved, issues: [{ text: issue }] }),
    card("Stale", { ...resolved, history: [event, { ...move, from: "done", to: "in_progress" }] }),
    card("Unknown", { ...resolved, history: [] }),
    card("One sided", { history: [event] }),
    card("Tentative", { ...resolved, history: [{ ...event, by: "ai" }] }),
    card("Expired", { ...resolved, history: [{ ...event, at: stamp(start - 1) }], updatedAt: stamp(now) })]);
  assert.deepEqual(Array.from(data.results, row => row.title), ["Access", "Repairs"]);
  assert.ok(data.results.every(row => row.kind === "resolved"));
  assert.doesNotMatch(JSON.stringify(data.results) + data.report + data.input, /Private/);
});

test("unverified claims do not become achievements, even after editing or moving the task", () => {
  const claims = ["Windows 测试通过率为 0%。", "Windows 测试通过 0 项。", "Windows 测试通过了一半。"];
  const tasks = claims.map((note, i) => card("Check " + i, {
    notes: note, status: "in_progress", lastActivityAt: now,
    history: [{ kind: "edit", by: "user", note, at: stamp(now) }],
  }));
  assert.equal(review(tasks).results.length, 0);
  const revised = card("Check", { ...accepted, needsAcceptanceReview: true, history: [move] });
  const awaiting = card("Proof", { attention: "acceptance" });
  const data = review([revised, awaiting]);
  assert.deepEqual(Array.from(data.results, row => row.kind), ["review", "review"]);
  assert.doesNotMatch(data.report, /已人工验收|原范围已验收/);
  assert.match(data.report, /待重新验收/);
});

test("a short report preserves pending and other distinct work among many acceptances", () => {
  const tasks = Array.from({ length: 18 }, (_, i) => card("Map " + i, accepted));
  tasks.push(card("Approved draft", delivery(version())),
    card("New sign", { status: "done", completionBasis: "user", history: [{ kind: "create", by: "user", at: stamp(now) }] }),
    card("Outstanding item", { attention: "acceptance" }));
  const data = review(tasks);
  assert.equal(data.results.length, 21);
  assert.equal(data.report.match(/•/g).length, 12);
  assert.match(data.report, /Approved draft.*\n等你决定\n.*New sign.*\n.*Outstanding item/);
  assert.match(data.report, /另有 9 项未列出/);
  const overview = review(tasks, "zh", { resultsOnly: true });
  assert.equal(JSON.stringify(overview.results), JSON.stringify(data.results));
  assert.equal(overview.input, undefined);
});
