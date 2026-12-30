import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

const script = new vm.Script(assembleClient({ web: true }) + `
  ;({ handoffMemoryOptions, projectMemoryRecommendations, handoffMemoryText, checkedProjectMemory,
    handoffLessonChoices })`);
const client = (lang = "zh") => script.runInNewContext({
  React: { Component: class {} }, document: { documentElement: { lang } },
});
const storage = { boardId: "here", writable: true };
const stamp = "2026-02-14T12:00:00.000Z";
const card = { id: "next", projectId: "art", createdAt: stamp, updatedAt: stamp,
  title: "发布海报", status: "in_progress", notes: "private notes" };
const source = { ...card, id: "source", status: "done", completionBasis: "user", acceptedAt: stamp,
  title: "上期海报", acceptanceCriteria: "检查海报色彩" };
const from = task => ({ taskId: task.id, createdAt: task.createdAt, updatedAt: task.updatedAt });
const lesson = { id: "poster", kind: "lesson", text: "海报要核对像素", createdAt: stamp, updatedAt: stamp, source: from(source) };
const project = { id: card.projectId, updatedAt: stamp, memories: [lesson] };
const owner = { ...card, boardId: storage.boardId };
const snapshot = (memories = [lesson], target = card, prior = source) =>
  ({ storage, projects: [{ ...project, memories }], tasks: [target, prior] });
const suggest = (board, visible = board.tasks, lang) =>
  client(lang).handoffMemoryOptions(owner, board, visible)?.suggestion ?? null;

test("concrete subjects outrank newer generic actions before truncation in both languages", () => {
  for (const [lang, title, text, generic, word] of [
    ["zh", "发布海报", "海报要核对像素", ["发布招聘信息", "发布新闻", "发布应用"], "海报"],
    ["en", "Publish poster", "Check poster dimensions", ["Publish jobs", "Publish articles", "Publish updates"], "poster"],
  ]) {
    const older = { ...lesson, text };
    const clutter = generic.map((text, i) => ({ ...lesson, text, id: "recent-" + i, updatedAt: "2026-03-01T00:00:00.000Z" }));
    const board = snapshot([...clutter, older], { ...card, title });
    const hits = client(lang).projectMemoryRecommendations(board.projects[0], board.tasks, [card]);
    assert.deepEqual(Array.from(hits, hit => hit.row.id), [older.id]);
    const match = suggest(board, board.tasks, lang);
    assert.equal(match.row, older);
    assert.equal(match.source, source.title);
    assert.ok(match.reason.includes(word));
    assert.match(match.reason, lang === "en" ? /Task title/ : /任务标题/);
    assert.equal(suggest(snapshot(clutter, { ...card, title })), null);
  }
});

test("an additional match in pending work wins, with no matches from private or obsolete fields", () => {
  const step = { source: "manual", text: "复查像素", done: false };
  const broad = { ...lesson, id: "broad", text: "海报先看色彩", updatedAt: "2026-04-01T00:00:00.000Z" };
  const target = { ...card, subtasks: [step] };
  assert.equal(suggest(snapshot([broad, lesson], target)).row, lesson);
  const other = { ...target, title: "准备发布", tags: ["通用"], notes: "海报", issues: [{ text: "像素" }],
    subtasks: [{ ...step, done: true }, { ...step, source: "ai" }] };
  assert.equal(suggest(snapshot([lesson], other)), null);
  assert.match(suggest(snapshot([lesson], { ...other, acceptanceCriteria: "核对像素" })).reason, /验收条件.*像素/);
  assert.equal(suggest(snapshot([lesson], { ...other, title: "海报 session r8", primarySessionId: "r8" })), null);
  for (const text of ["海报 /tmp/sample.png", "海报 session r8", "海报 proof@example.org"]) {
    assert.equal(suggest(snapshot([{ ...lesson, text }], card, { ...source, primarySessionId: "r8" })), null);
    assert.equal(suggest(snapshot([lesson], card, { ...source, title: text, primarySessionId: "r8" })), null);
  }
});

test("only visible current lessons from another accepted card can be offered", () => {
  assert.equal(suggest(snapshot(), [card]), null);
  for (const patch of [{ source: undefined }, { source: from(card) }, { kind: "context" },
    { disabledAt: stamp }, { expiresOn: "2000-01-01" }, { source: { ...lesson.source, createdAt: "reused" } }]) {
    assert.equal(suggest(snapshot([{ ...lesson, ...patch }])), null);
  }
  for (const patch of [{ projectId: "other" }, { archived: true }, { updatedAt: "new" },
    { needsAcceptanceReview: true }, { acceptedAt: null }, { scopeProposal: { id: "new" } },
    { status: "in_progress" }, { review: true }, { subtasks: [{ done: false }] },
    { history: [{ kind: "status", to: "done", by: "user", note: "Moved" }] },
    { reportedFiles: ["poster.pdf"], deliverySeries: [{ key: JSON.stringify(["reported", "poster.pdf"]),
      versions: [{ observed: "older", decision: "accepted" }] }] }]) {
    assert.equal(suggest(snapshot([lesson], card, { ...source, ...patch })), null);
  }
});

test("a new acceptance cannot take over a selected lesson even when the source timestamps match", () => {
  const api = client();
  const picked = { id: project.id, revision: stamp, items: [lesson], lesson: { id: lesson.id, acceptedAt: stamp } };
  const copy = prior => {
    const board = snapshot([lesson], card, prior);
    return api.handoffMemoryText("handwritten  ", owner, board, board.tasks, picked);
  };
  assert.equal(copy(source), "handwritten  \n\n项目记忆\n[经验] " + lesson.text);
  assert.equal(copy({ ...source, acceptedAt: "2026-02-15T12:00:00.000Z" }), null);
  assert.equal(copy({ ...source, needsAcceptanceReview: true }), null);
});

test("single and grouped copies require the original board even for identical project and memory versions", () => {
  const api = client();
  const choice = { boardId: storage.boardId, id: project.id, revision: project.updatedAt, items: [lesson] };
  const board = snapshot();
  assert.equal(api.checkedProjectMemory(board, choice), "[经验] " + lesson.text);
  for (const patch of [{ boardId: "other" }, { boardId: "" }, { writable: false }, { recoveryRequired: "partial" }]) {
    assert.equal(api.checkedProjectMemory({ ...board, storage: { ...storage, ...patch } }, choice), null);
  }
  assert.equal(api.checkedProjectMemory({ ...board, projects: [{ ...project, archived: true }] }, choice), null);
  assert.equal(api.checkedProjectMemory({ ...board, tasks: [card] }, choice), null);
});

test("routine actions and stand-alone private identifiers are not reasons to promote a lesson", () => {
  for (const [title, text] of [["修复登录", "修复通知"], ["验证海报", "验证新闻"], ["Release posters", "Release notes"]]) {
    assert.equal(suggest(snapshot([{ ...lesson, text }], { ...card, title })), null);
  }
  // In a longer phrase an ordinary word may be safe, but the matching term
  // itself must not disclose a private identifier in isolation.
  const sample = { ...lesson, text: "Check seal twice" };
  const target = { ...card, title: "Inspect seal" };
  assert.equal(suggest(snapshot([sample], { ...target, primarySessionId: "seal" })), null);
  assert.equal(suggest(snapshot([sample], target, { ...source, primarySessionId: "seal" })), null);
});

test("a promoted lesson appears once, never displaces other categories or rewrites a manual selection", () => {
  const duplicate = { ...lesson, id: "duplicate", text: "海报要核对像素。" };
  const decision = { ...lesson, id: "decision", kind: "decision" };
  const board = snapshot([lesson, duplicate, decision]);
  const api = client();
  const options = api.handoffMemoryOptions(owner, board, board.tasks);
  const choices = (draft, picked) => api.handoffLessonChoices(options, draft, picked);
  const manual = "Continue work  ";
  assert.equal(choices(manual).suggestion.row, lesson);
  assert.deepEqual(Array.from(choices(manual).rows, row => row.id), [decision.id]);
  assert.ok(!choices("My wording: 海报要核对像素！").suggestion);
  const picked = { id: project.id, revision: stamp, items: [duplicate] };
  assert.ok(!choices(manual, picked).suggestion);
  assert.ok(choices(manual, picked).rows.includes(duplicate));
  assert.equal(api.handoffMemoryText(manual, owner, board, board.tasks, null), null);
  assert.equal(api.handoffMemoryText(manual, owner, board, board.tasks, { ...picked, items: [decision] }),
    manual + "\n\n项目记忆\n[决定] " + decision.text);
});
