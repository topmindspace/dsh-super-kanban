import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const src = readFileSync(new URL("../client/board-package.js", import.meta.url), "utf8");
const { syncActionLabel, SyncDetails } = runInNewContext(src + "\n;({ syncActionLabel, SyncDetails })", {
  t: (source, args) => source.replace(/\{(\d+)\}/g, (_, n) => args[n]),
  React: { useState: initial => [initial, () => {}], Fragment: "fragment" },
  h: (type, props, ...children) => typeof type === "function" ? type(props) : { type, props, children: children.flat() },
});
function* nodes(node) {
  if (!node?.children) return;
  yield node;
  for (const child of node.children) yield* nodes(child);
}
const text = node => typeof node === "string" ? node : node?.children?.map(text).join("") || "";
const empty = { summary: { added: 0, updated: 0, skipped: 0, kept: 0, unchanged: 0 },
  sequence: 1, automatic: [], retained: [], conflicts: [], newFiles: 0, skippedFiles: 0 };

test("a missing side never hides its counterpart or prevents a conflict decision", () => {
  for (const row of [{ incoming: "right" }, { local: "left", incoming: null }, {}, { local: "a".repeat(500) }]) {
    let choices;
    const preview = { ...empty, conflicts: [{ id: "one", field: "goal", ...row }] };
    const details = SyncDetails({ preview, choices: {}, setChoices: value => { choices = value; } });
    assert.ok(text(details).includes("（空）"));
    if (row.local || row.incoming) assert.ok(text(details).includes(row.local || row.incoming));
    const radios = [...nodes(details)].filter(n => n.type === "input");
    assert.equal(radios.length, 2);
    radios[1].props.onChange();
    assert.equal(choices.one, "incoming");
  }
});

test("the preview distinguishes imported acceptance from decisions on existing tasks", () => {
  const notice = added => text(SyncDetails({ preview: { ...empty, summary: { ...empty.summary, added } }, choices: {} }));
  assert.match(notice(0), /已有任务保留本机的归档和验收状态/);
  assert.doesNotMatch(notice(0), /新任务沿用/);
  assert.match(notice(1), /新任务沿用来源的归档和验收状态/);
});

test("review-only confirmation does not claim to merge and can open the right local card", () => {
  const row = { title: "Proof", field: "Status", reason: "Check locally", taskId: "one", createdAt: "born",
    review: true, local: "Backlog", incoming: "Done" };
  const preview = { ...empty, retained: [row] };
  assert.equal(syncActionLabel(preview, {}), "保留本机 1 项并确认");
  assert.match(syncActionLabel(preview, {}, true), /已采用 0 项，保留本机 1 项/);
  let clicked;
  const details = SyncDetails({ preview, choices: {}, onOpen: item => { clicked = item; } });
  for (const value of [row.title, row.reason, row.local, row.incoming]) assert.ok(text(details).includes(value));
  const button = [...nodes(details)].find(n => n.type === "button" && text(n) === "打开任务核对验收");
  button.props.onClick();
  assert.equal(clicked, row);
});

test("the text comparison exposes both entire alternatives and the confirmation follows the field choices", () => {
  const row = { title: "Proof", field: "Notes", id: "choice",
    local: "A" + "中".repeat(900) + "保留结论页", incoming: "B" + "中".repeat(900) + "删除结论页" };
  const preview = { ...empty, automatic: [{ title: "Added" }], conflicts: [row] };
  let choices = {};
  const details = SyncDetails({ preview, choices, setChoices: value => { choices = value; } });
  const full = [...nodes(details)].find(n => n.type === "details" && n.props.className === "sk-sync-full");
  assert.ok(text(full).includes(row.local));
  assert.ok(text(full).includes(row.incoming));
  const radios = [...nodes(details)].filter(n => n.type === "input" && n.props.type === "radio");
  assert.equal(syncActionLabel(preview, choices), "请先选择冲突项");
  radios[0].props.onChange();
  assert.equal(syncActionLabel(preview, choices), "合并 1 项，保留本机 1 项");
  radios[1].props.onChange();
  assert.equal(syncActionLabel(preview, choices), "合并 2 项");
});
