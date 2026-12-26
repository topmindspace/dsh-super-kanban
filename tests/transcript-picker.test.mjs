import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

test("a repeated activation cannot reuse a transcript draft with another ticket", () => {
  let choice = null;
  const React = {
    useState: () => [choice, update => { choice = typeof update === "function" ? update(choice) : update; }],
    useRef: () => ({}),
  };
  const source = readFileSync(new URL("../client/transcript-review.js", import.meta.url), "utf8");
  const render = vm.runInNewContext(source + "\n;useTurnPicker", { React, requestAnimationFrame: fn => fn() });
  const first = { key: { token: "a" } }, next = { key: { token: "b" } };
  const picker = render();
  picker.start({}, first);
  picker.start({}, next);
  render().start({}, next);
  assert.equal(render().choice, first);
  render().back();
  render().start({}, next);
  assert.equal(render().choice, next);
});

test("progress respects source order, exact multiline blocks and the current goal without replacing edits", () => {
  const source = readFileSync(new URL("../client/transcript-review.js", import.meta.url), "utf8");
  const insert = vm.runInNewContext(source + "\n;progressAddition");
  const timeline = ["Old goal", "完成", "Second\nline", "Third", "未完成"].map((summary, i) => ({ round: i + 1, summary }));
  const initial = { summary: "未完成", insight: { start: 2, timeline } };
  assert.equal(insert(initial, timeline[0]), null);
  assert.equal(insert(initial, timeline[4]), null);
  for (const order of [[1,2,3], [3,2,1], [1,3,2], [2,1,3], [3,1,2], [2,3,1]]) {
    let current = initial;
    for (const i of order) current = { ...current, ...insert(current, timeline[i]) };
    assert.equal(current.summary, "完成\n\nSecond\nline\n\nThird\n\n未完成");
    assert.equal(insert(current, timeline[2]), null);
    current.summary = "完成\n\nThird\n\nEdited manually";
    assert.equal(insert(current, timeline[2]).summary, "完成\n\nSecond\nline\n\nThird\n\nEdited manually");
  }
  assert.equal(initial.summary, "未完成");
});
