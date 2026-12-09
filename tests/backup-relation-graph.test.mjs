import test from "node:test";
import assert from "node:assert/strict";
import { RELATION_LIMIT, validateRelationGraph } from "../server/task-relations.mjs";
import { t } from "../server/i18n.mjs";

const link = (type, taskId) => ({ type, taskId });
const card = (id, ...relations) => ({ id, relations });
const valid = { ok: true };
const cycle = { ok: false, error: t("该关系会形成循环") };
const invalid = { ok: false, error: t("无效的任务关系") };

test("backup validates a deep dependency chain and detects its closing edge without recursion", () => {
  const tasks = Array.from({ length: 16_000 }, (_, i) =>
    i === 0 ? card("0") : card(String(i), link("depends_on", String(i - 1))));
  assert.deepEqual(validateRelationGraph(tasks), valid);
  tasks[0].relations.push(link("depends_on", tasks.at(-1).id));
  assert.deepEqual(validateRelationGraph(tasks), cycle);
});

test("shared dependencies are not cycles; disjoint parent or dependency cycles are", () => {
  const diamond = [
    card("root", link("depends_on", "left"), link("depends_on", "right")),
    card("left", link("depends_on", "leaf")), card("right", link("depends_on", "leaf")), card("leaf"),
  ];
  assert.deepEqual(validateRelationGraph(diamond), valid);
  for (const type of ["parent", "depends_on"]) {
    assert.deepEqual(validateRelationGraph([...diamond, card("x", link(type, "y")),
      card("y", link(type, "z")), card("z", link(type, "x"))]), cycle);
  }
});

test("mixed-type closed walks, mutual related links and isolated cards remain valid", () => {
  assert.deepEqual(validateRelationGraph([]), valid);
  assert.deepEqual(validateRelationGraph([
    card("a", link("parent", "b"), link("related", "b")),
    card("b", link("depends_on", "a"), link("related", "a")), { id: "isolated" },
  ]), valid);
});

test("cycle detection uses the first parent and the capped, deduplicated relation list", () => {
  assert.deepEqual(validateRelationGraph([
    card("a", link("parent", "b"), link("parent", "c")), card("b"), card("c", link("parent", "a")),
  ]), valid);
  const targets = Array.from({ length: RELATION_LIMIT }, (_, i) => card("r" + i));
  const related = targets.map(({ id }) => link("related", id));
  const reverse = card("b", link("depends_on", "a"));
  assert.deepEqual(validateRelationGraph([
    card("a", ...related, link("depends_on", "b")), reverse, ...targets,
  ]), valid, "the edge beyond the cap cannot make a cycle");
  assert.deepEqual(validateRelationGraph([
    card("a", related[0], ...related.slice(0, -1), link("depends_on", "b")), reverse, ...targets,
  ]), cycle, "a raw duplicate doesn't consume a normalized slot");
});

test("every raw link is checked even past the cap and before reporting any cycle", () => {
  const targets = Array.from({ length: RELATION_LIMIT }, (_, i) => card("r" + i));
  const links = targets.map(({ id }) => link("related", id));
  const existingCycle = [card("x", link("parent", "y")), card("y", link("parent", "x"))];
  const tooLong = "z".repeat(201);
  for (const bad of [null, {}, link("other", "r0"), link("parent", 0), link("parent", ""),
                     link("related", "missing"), link("parent", "a"), link("related", tooLong)]) {
    assert.deepEqual(validateRelationGraph([
      ...existingCycle, card("a", ...links, bad), ...targets, card(tooLong),
    ]), invalid);
  }
  assert.deepEqual(validateRelationGraph([...existingCycle, { id: "a", relations: {} }]), invalid);
});
