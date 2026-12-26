import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { analysisLabelKey } from "../server/analysis-text.mjs";
import { buildContinuePrompt } from "../server/continue-prompt.mjs";
import { sourcePlaceholder, continuationWork, continuationCaution, portableHandoff } from "../server/portable-handoff.mjs";
import { runWithLanguage, t } from "../server/i18n.mjs";
import { createSessionInsights } from "../server/session-insights.mjs";

const sample = {
  title: "Review small screen checkout", status: "blocked", updatedAt: "now",
  goal: { text: "Recover a dropped order" }, acceptanceCriteria: "No duplicate charge",
  progress: 100, sessionContext: { verificationPending: true, sessionId: "nonpublic-primary" },
  sessions: [{ id: "nonpublic-primary", title: "Private session title" }], workspaceId: "checkout-files",
  externalRefs: [{ tool: "pi", nativeId: "nonpublic-secondary", directory: "/private/checkout" },
    { tool: "grok", nativeId: "nonpublic-third", directory: "/private/checkout" }],
  subtasks: [{ text: "Test tablet" }, { text: "Resolved item", done: true }],
  issues: [{ text: "Waiting for response" }], nextSteps: ["TEST   TABLET!", "Verify retry"],
  notes: ["Start with the phone view", "secret: nonpublic-auth", "https://example.org/file.pdf",
    "nonpublic-primary", "owner /private/checkout", "Title in nonpublic-secondary",
    "~~~", "hidden code block", "~~~", "Finished small-screen check"].join("\n"),
  keyFacts: [{ kind: "decision", text: "Use sandbox data" }, { kind: "other", text: "other raw fact" }],
  artifacts: [{ path: "/private/drafts.pdf" }], reportedFiles: ["reported.png"],
  evidence: [{ sessionId: "nonpublic-primary", seq: 10, text: "private excerpt" }],
  relations: [{ taskId: "different-project", type: "depends_on" }],
};
const portable = task => buildContinuePrompt(task, { purpose: "portable" }, {
  metaForSessionId: () => assert.fail("no session reads"), sessionContextFromMeta: () => assert.fail("no context reads"),
  allTasks: [{ id: "different-project", title: "Different project" }],
});

test("copy-only handoff uses one card, excludes private sources and never promotes progress to acceptance", () => {
  const before = structuredClone(sample);
  const draft = runWithLanguage("en", () => portable(sample));
  assert.deepEqual(Object.keys(draft).sort(), ["prompt", "target", "updatedAt"]);
  assert.equal(draft.target, "copy");
  assert.equal(draft.updatedAt, sample.updatedAt);
  const { prompt } = draft;
  for (const value of [sample.title, sample.goal.text, sample.acceptanceCriteria, "DSH", "pi", "Grok Build",
    "Start with the phone view", "Finished small-screen check", "Waiting for response", "Test tablet", "Verify retry",
    "Use sandbox data", "verification", "permission", "1 unverified"]) assert.ok(prompt.includes(value), value);
  assert.doesNotMatch(prompt, /nonpublic|secret|private|checkout-files|Different project|reported\.png|example\.org|hidden code|other raw fact|Resolved item|100%|TEST|\p{Script=Han}/u);
  const { insightSource } = createSessionInsights(t);
  const local = vm.runInNewContext(portableHandoff.toString() + "\nportableHandoff", { sourcePlaceholder, continuationWork, continuationCaution, analysisLabelKey }, { contextCodeGeneration: { strings: false } });
  assert.equal(runWithLanguage("en", () => local(sample, t, insightSource)), prompt);
  assert.deepEqual(sample, before);
});

test("a sparse handoff states which fields need confirmation and distinguishes tool tags from verified links", () => {
  const { prompt } = portable({ title: "A", tags: ["Grok Build", "other tag"], status: "blocked" });
  for (const text of ["卡片工具标签", "Grok Build", "目标", "验收条件", "进展摘要", "阻塞原因", "下一步", "向我确认"]) assert.ok(prompt.includes(text));
  assert.doesNotMatch(prompt, /卡片关联的工具|other tag/);
});

test("handoff stays compact while preserving initial constraints, newest progress and omitted item count", () => {
  const task = { ...sample, notes: "Initial constraint " + "w".repeat(3600) + " latest progress",
    nextSteps: [], subtasks: Array.from({ length: 24 }, (_, i) => ({ text: i + ". " + "z".repeat(300) })) };
  const { prompt } = portable(task);
  assert.match(prompt, /Initial constraint.*….*latest progress/);
  assert.match(prompt, /另有 19 项/);
  assert.ok(prompt.length < 2000);
});

test("a returned handoff can suggest the source task when a tool renames the conversation", () => {
  const rules = createSessionInsights(t);
  const src = readFileSync(new URL("../client/transcript-review.js", import.meta.url), "utf8");
  const rank = vm.runInNewContext(src + "\nturnDestinations", { t, stepKey: rules.stepKey, goalInfoOf: task => task.goal });
  const task = { ...sample, status: "in_progress", projectId: "p", id: "chosen", createdAt: "birth" };
  const other = { ...task, id: "unrelated", title: "Unrelated" };
  const cards = [other, { ...task, id: "different", projectId: "elsewhere" },
    { ...task, id: "archived", archived: true }, { ...task, id: "finished", status: "done" }, task];
  for (const lang of ["zh", "en"]) runWithLanguage(lang, () => {
    const request = portable(task).prompt;
    const insight = rules.turnInsight({ request, title: "Tool renamed the topic", reply: "Summary: Verified retry" });
    const choices = rank(cards, { ...insight, insight }, "p", "project:p");
    assert.deepEqual(Array.from(choices, item => item.task.id), ["chosen", "unrelated"]);
    assert.match(choices[0].reason, /交接标题相同|Same handoff title/);
    assert.equal(rank(cards, { ...insight, insight }, "p", "project:elsewhere").length, 0);
    assert.equal(rank(cards, { ...insight, insight }, "p", "ws:different-workspace").length, 0);
  });
});

test("source placeholder names and clipped IDs are never treated as a task title for copying", () => {
  for (const ref of [
    { tool: "pi", nativeId: "Alice." + "a".repeat(24), title: "pi · Alice", titleFallback: true },
    { tool: "grok", nativeId: "35a98345." + "a".repeat(24), title: "Grok Build · 35a98345", titleFallback: true },
    { tool: "claude", nativeId: "2a13fcb0-1-2-3", title: "Claude Code · 2a13fcb0" },
    { tool: "opencode", nativeId: "z".repeat(100), title: "z".repeat(100), titleFallback: true },
  ]) {
    const title = ref.title.length > 80 ? ref.title.slice(0, 79) + "…" : ref.title;
    const card = { title, status: "backlog", externalRefs: [ref] };
    const { prompt } = portable(card);
    assert.match(prompt, /任务：未命名任务/);
    assert.ok(!prompt.includes(title));
    assert.ok(!prompt.includes(ref.nativeId));
    assert.doesNotMatch(prompt, /原任务标题/);
    assert.match(portable({ ...card, title: "Plan field trial" }).prompt, /任务：Plan field trial/);
  }
  const title = "Claude Code · training";
  assert.ok(portable({ title, externalRefs: [{ tool: "claude", title, nativeId: "training-user", titleFallback: false }] }).prompt.includes(title));
});

test("workspace source matching keeps the selected card's own project and excludes archived or unrelated projects", () => {
  const src = readFileSync(new URL("../client/transcript-review.js", import.meta.url), "utf8");
  const { turnInScope, turnDestinations, turnTargetReceipt } = vm.runInNewContext(
    src + "\n({turnInScope, turnDestinations, turnTargetReceipt})",
    { t, stepKey: createSessionInsights(t).stepKey, goalInfoOf: task => task.goal });
  const task = { id: "target", title: "Check layout", createdAt: "birth", updatedAt: "edit", workspaceId: "w", projectId: "p" };
  const projects = new Map([["p", "Current"]]);
  const cards = [task, { ...task, id: "archived-project", projectId: "p-old" },
    { ...task, id: "elsewhere", workspaceId: "w-2" }];
  const choices = turnDestinations(cards, { title: task.title }, "", "ws:w", projects);
  assert.deepEqual(Array.from(choices, item => item.task.id), [task.id]);
  assert.equal(choices[0].reason, "同名");
  assert.equal(turnInScope(task, "", "ws:w", projects), true);
  assert.equal(turnInScope(task, "", undefined, projects), false);
  assert.deepEqual({ ...turnTargetReceipt(choices[0].task) },
    { id: "target", createdAt: "birth", updatedAt: "edit", projectId: "p" });
});

test("the reviewed change preview and save share paragraph and step deduplication across languages", () => {
  const src = readFileSync(new URL("../client/transcript-review.js", import.meta.url), "utf8");
  const rules = createSessionInsights(t);
  const changes = vm.runInNewContext(src + "\nturnChanges", { reviewAdditions: rules.reviewAdditions });
  const task = { status: "blocked", progress: null, nextSteps: ["Check receipt"], reportedFiles: ["proof.md"],
    notes: "Original scope\n\nNext step\nCheck tablet\n\n下一步\n核对手机\n\nAlready added" };
  const base = { summary: "Already added", steps: "CHECK   TABLET.\n核对手机！\nCheck receipt", retire: [],
    progress: "", status: "blocked", files: ["proof.md"] };
  assert.equal(changes(base, task).changed, false);
  const delta = changes({ ...base, summary: "Original scope\n\nNew finding\n\nAlready added", files: ["proof.md", "qa.md"],
    steps: base.steps + "\nRetest\nRetest!" }, task);
  assert.deepEqual(Array.from(delta.steps), ["Retest"]);
  assert.deepEqual(Array.from(delta.additions), ["New finding"]);
  assert.deepEqual(Array.from(delta.files), ["qa.md"]);
  assert.equal(delta.progress, null);
  assert.equal(delta.changed, true);
});

test("handoffs skip obsolete suggestions but keep distinct paths and the selected session warning", () => {
  const task = { ...sample, dueDate: "2027-02-04", status: "done",
    subtasks: [{ text: "Review Docs/API.md", done: true }, { text: "Print agenda", done: true },
      { text: "Call venue", done: false }],
    nextSteps: ["PRINT    AGENDA!", "Call venue.", "Review docs/api.md", "Confirm location"],
    primarySessionId: "a", sessions: [{ id: "a" }, { id: "b" }], sessionContext: { sessionId: "a" } };
  const services = { allTasks: [], metaForSessionId: id => ({ isLive: id === "b" }), sessionContextFromMeta: meta => meta };
  const prompt = buildContinuePrompt(task, { sessionId: "b" }, services).prompt;
  assert.match(prompt, /Review docs\/api.md/);
  assert.match(prompt, /会话仍在进行/);
  assert.doesNotMatch(buildContinuePrompt(task, { sessionId: "a" }, services).prompt, /会话仍在进行/);
  for (const value of [prompt, portable(task).prompt]) {
    assert.match(value, /2027-02-04/);
    assert.match(value, /仍有未处理项/);
    assert.match(value, /Confirm location/);
    assert.equal(value.match(/Call venue/g)?.length, 1);
    assert.doesNotMatch(value, /PRINT +AGENDA/);
  }
});

test("a partial, old or unreviewed checklist cannot imply a measured completion ratio in another tool", () => {
  const task = { ...sample, sessionContext: {}, pendingSessions: [{ title: "hidden" }] };
  const result = portable(task).prompt;
  assert.match(result, /清单已勾选 1\/2/);
  assert.match(result, /有待答复/);
  assert.doesNotMatch(result, /hidden/);
  for (const patch of [{ previousChecklist: true }, { todoCoverage: "clipped", todoDone: 12, todoTotal: 24 },
    { todoCoverage: "partial" }, { pendingUserSeq: 8 }])
    assert.doesNotMatch(portable({ ...task, sessionContext: patch }).prompt, /清单已勾选/);
  assert.doesNotMatch(portable({ ...task, subtasks: [{ source: "ai", text: "Maybe" }] }).prompt, /清单已勾选/);
});

test("an old checklist stays on the source card but does not assign work for a new goal", () => {
  const task = { ...sample, status: "in_progress", origin: "auto", primarySessionId: "source",
    nextSteps: ["Confirm the guest list"], sessionContext: { sessionId: "source", previousChecklist: true },
    subtasks: [{ source: "todo", sessionId: "source", text: "Order the old posters" }] };
  const local = buildContinuePrompt(task, {}, { allTasks: [], metaForSessionId: () => null }).prompt;
  for (const prompt of [local, portable(task).prompt]) {
    assert.doesNotMatch(prompt, /Order the old posters/);
    assert.match(prompt, /上一轮的清单/);
    assert.match(prompt, /Confirm the guest list/);
  }
  assert.equal(task.subtasks.length, 1);
});
