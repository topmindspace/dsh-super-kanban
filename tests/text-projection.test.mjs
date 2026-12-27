import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { projectTaskText, createTextProjection } from "../server/text-projection.mjs";

test("legacy text projection changes descriptions without changing task authority or evidence", () => {
  const task = {
    id: "t_opaque", title: "旧标题", origin: "auto", status: "done", progress: 100,
    tags: ["旧标题", "挂起"], nextSteps: ["旧标题"],
    goal: { text: "旧目标", source: "session", status: "done" },
    ai: { reason: "旧标题", engine: "ai", confidence: 0.9, analyzedAt: "2028-01-01" },
    lockedFields: ["status"], review: { seq: 4 }, completionBasis: "session_goal",
    sessions: [{ id: "s1", title: "旧标题" }], parentId: "t_parent", projectId: "p1",
    artifacts: [{ path: "旧标题", description: "旧标题" }],
    evidence: [{ seq: 1, quote: "旧标题" }], keyFacts: [{ text: "旧标题", seq: 1 }],
    subtasks: [{ id: "st1", text: "旧标题", done: true, source: "ai" }],
    history: [{ note: "旧标题", kind: "status", from: "in_progress", to: "done" }],
  };
  const before = structuredClone(task);
  const result = projectTaskText(task, { "旧标题": "Legacy title", "旧目标": "Legacy goal" });
  assert.equal(result.title, "Legacy title");
  assert.deepEqual(result.tags, before.tags);
  assert.deepEqual(result.nextSteps, ["Legacy title"]);
  assert.deepEqual(result.editText, { title: "旧标题", goal: "旧目标", nextSteps: ["旧标题"] });
  assert.equal(projectTaskText(task, { missing: "Unrelated" }).editText, undefined);
  assert.equal(result.goal.text, "Legacy goal");
  assert.equal(result.ai.reason, "Legacy title");
  assert.equal(result.ai.engine, "ai");
  assert.equal(result.ai.confidence, 0.9);
  assert.equal(result.ai.analyzedAt, "2028-01-01");
  assert.equal(result.subtasks[0].text, "Legacy title");
  assert.equal(result.history[0].note, "Legacy title");
  for (const key of ["id", "origin", "status", "progress", "lockedFields", "review", "completionBasis", "sessions", "parentId", "projectId", "artifacts", "evidence"]) assert.deepEqual(result[key], before[key], key);
  assert.deepEqual(task, before, "projection must never mutate authoritative state");
  assert.equal(result.goal.source, "session");
  assert.equal(result.subtasks[0].source, "ai");
  assert.equal(result.subtasks[0].done, true);
});

test("local catalog is optional, reloadable, bounded and rejects symlinks or invalid values", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kanban-text-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, "storages/super-kanban/translations.en.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const logs = [];
  const projection = createTextProjection(home, { warn: (...args) => logs.push(args.join(" ")) });
  const task = { title: "旧标题", id: "t1" };
  assert.equal(projection.task(task), task);
  fs.writeFileSync(file, JSON.stringify({ "旧标题": "Legacy title" }));
  assert.equal(projection.tasks([task])[0].title, "Legacy title");
  fs.writeFileSync(file, JSON.stringify({ "旧标题": "New translation" }));
  assert.equal(projection.task(task).title, "New translation");
  fs.writeFileSync(file, '{"旧标题":false}');
  assert.equal(projection.task(task), task);
  fs.writeFileSync(file, 'x'.repeat(2 * 1024 * 1024 + 1));
  assert.equal(projection.task(task), task);
  fs.unlinkSync(file);
  const target = path.join(home, "other.json");
  fs.writeFileSync(target, '{"旧标题":"unexpected"}');
  fs.symlinkSync(target, file);
  assert.equal(projection.task(task), task);
  assert.ok(logs.length);
  assert.ok(logs.every((line) => !line.includes("旧标题") && !line.includes(home)));
});

test("text catalog cannot replace inherited keys or execute HTML-looking values", () => {
  const messages = Object.create({ inherited: "unexpected" });
  messages.source = "<script>$&</script>";
  const projected = projectTaskText({ title: "inherited", notes: "source" }, messages);
  assert.equal(projected.title, "inherited");
  assert.equal(projected.notes, "<script>$&</script>");
});

test("text projection respects enabled gate and survives sparse history entries", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kanban-text-gate-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, "storages/super-kanban/translations.en.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ "旧标题": "Legacy title" }));
  let enabled = false;
  const projection = createTextProjection(home, undefined, { enabled: () => enabled });
  const task = { id: "t1", title: "旧标题", history: [null, { note: "旧标题" }] };
  assert.equal(projection.snapshot().task(task), task);
  enabled = true;
  const projected = projection.snapshot().task(task);
  assert.equal(projected.title, "Legacy title");
  assert.equal(projected.history[0], null);
  assert.equal(projected.history[1].note, "Legacy title");
});
