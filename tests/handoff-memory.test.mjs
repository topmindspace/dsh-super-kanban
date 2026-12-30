import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

const api = vm.runInNewContext(assembleClient({ web: true }) + "\n;({ handoffMemoryOptions, handoffMemoryText, Date })",
  { React: { Component: class {} }, document: { documentElement: { lang: "zh" } } });
const task = { id: "leaflets", createdAt: "born", updatedAt: "edit", projectId: "print" };
const source = { ...task, id: "map" };
const card = { ...task, boardId: "here" };
const linked = { id: "decision", kind: "decision", text: "Print the approved route", createdAt: "start", updatedAt: "last",
  source: { taskId: source.id, createdAt: source.createdAt, updatedAt: source.updatedAt } };
const second = { id: "constraint", kind: "constraint", text: "Use both sides", createdAt: "start", updatedAt: "two" };
const project = { id: "print", name: "Leaflets", updatedAt: "revision", memories: [linked, second,
  { ...second, id: "expired", expiresOn: "2000-01-01" }, { ...second, id: "off", disabledAt: "yesterday" },
  { ...second, id: "unsafe", text: "**密码：**\nDEMO_PLACEHOLDER" }] };
const data = { tasks: [task, source], projects: [project], storage: { boardId: "here", writable: true } };
const picked = { id: project.id, revision: project.updatedAt, items: [second, linked] };
const draft = "My handwritten instruction\n  Keep this line.  ";
const text = (board, visible = data.tasks, choice = picked) => api.handoffMemoryText(draft, card, board, visible, choice);

test("manual memories still require the original card and an unexpired selection at copy time", t => {
  const note = { ...second, expiresOn: "2031-05-10" };
  const board = { ...data, projects: [{ ...project, memories: [note] }] };
  const copy = tasks => text({ ...board, tasks }, tasks, { ...picked, items: [note] });
  t.mock.method(api.Date, "now", () => new Date(2031, 4, 10, 23, 59).getTime());
  assert.match(copy([task]), /Use both sides/);
  assert.equal(copy([{ ...task, projectId: "another" }]), null);
  assert.equal(copy([{ ...task, createdAt: "reused" }]), null);
  api.Date.now.mock.mockImplementation(() => new Date(2031, 4, 11).getTime());
  assert.equal(copy([task]), null);
});

test("a memory preview keeps the exact manual draft, selected order and only eligible project text", () => {
  assert.deepEqual(Array.from(api.handoffMemoryOptions(card, data, data.tasks).rows, row => row.id), ["decision", "constraint"]);
  assert.deepEqual(Array.from(api.handoffMemoryOptions(card, data, [task]).rows, row => row.id), ["constraint"]);
  assert.equal(api.handoffMemoryOptions(card, data, [source]), null);
  assert.equal(text(data, data.tasks, null), null);
  const result = text(data);
  assert.ok(result.startsWith(draft + "\n\n"));
  assert.match(result, /Use both sides[\s\S]*Print the approved route/);
  assert.doesNotMatch(result, /Leaflets|DEMO_PLACEHOLDER|leaflets|born/);
  assert.equal(text(data, [task]), null);
  assert.equal(text(data, data.tasks, { ...picked, items: [second, second] }), null);
  assert.equal(text(data, data.tasks, { ...picked, items: project.memories }), null);
});

test("review never silently substitutes a different board, task, project, source or memory", () => {
  for (const change of [{ storage: { boardId: "other" } }, { storage: { ...data.storage, recoveryRequired: "partial" } },
    { storage: { ...data.storage, writable: false } }, { tasks: [task] }, { tasks: [source] }, { tasks: [task, task, source] },
    ...[{ createdAt: "other" }, { updatedAt: "other" }, { projectId: "other" }, { archived: true }]
      .flatMap(patch => [{ tasks: [{ ...task, ...patch }, source] }, { tasks: [task, { ...source, ...patch }] }]),
    ...[{ id: "other" }, { updatedAt: "other" }, { archived: true },
      ...[{ disabledAt: "now" }, { text: "Replacement" }, { expiresOn: "2000-01-01" }, { kind: "lesson" }]
        .map(patch => ({ memories: [{ ...linked, ...patch }, second] }))].map(patch => ({ projects: [{ ...project, ...patch }] }))]) {
    assert.equal(text({ ...data, ...change }), null);
  }
});
