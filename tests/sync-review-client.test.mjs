import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const src = readFileSync(new URL("../client/board-package.js", import.meta.url), "utf8");
const { syncActionLabel, syncResultLabel, SyncDetails } = runInNewContext(src + "\n;({ syncActionLabel, syncResultLabel, SyncDetails })", {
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
const empty = { mode: "sync", summary: { added: 0, updated: 0, skipped: 0, kept: 0, unchanged: 0 },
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

test("keeping unresolved conflicts preserves the incoming choice and counts only choices in this package", () => {
  const preview = { ...empty, conflicts: [{ id: "one" }, { id: "two" }] };
  let choices = { one: "incoming", obsolete: "incoming", two: "invalid" };
  const details = SyncDetails({ preview, choices, setChoices: value => { choices = value; } });
  assert.equal(syncActionLabel(preview, choices), "请先选择冲突项");
  assert.match(text(details), /待选择 1\/2 处/);
  const keep = [...nodes(details)].find(n => n.type === "button" && /剩余.*保留本机/.test(text(n)));
  keep.props.onClick();
  assert.deepEqual({ ...choices }, { one: "incoming", two: "local" });
  assert.equal(syncActionLabel(preview, choices), "合并 1 项，保留本机 1 项（预估）");
  assert.match(syncResultLabel(preview, choices), /已采用 1 项，保留本机 1 项/);
  assert.doesNotMatch(syncResultLabel(), /\d/);
});

test("the confirmed checklist can move progress from retained to adopted", () => {
  const preview = { ...empty, conflicts: [{ id: "checklist" }], retained: [{ field: "progress" }] };
  const choices = { checklist: "incoming" };
  assert.equal(syncActionLabel(preview, choices), "合并 1 项，保留本机 1 项（预估）");
  const confirmed = { ...preview, automatic: preview.retained, retained: [] };
  assert.match(syncResultLabel(confirmed, choices), /已采用 2 项，保留本机 0 项/);
  assert.doesNotMatch(syncResultLabel({ ...confirmed, automatic: null }, choices), /\d/);
});

test("a paired decision needs a receipt for this sequence and no outstanding copy of this packet", () => {
  const paired = readFileSync(new URL("../client/paired-sync.js", import.meta.url), "utf8");
  const complete = runInNewContext(paired + "\n;pairedReviewComplete");
  const done = { state: "active", received: { sequence: 3 } };
  assert.ok(complete(done, "packet", 3));
  for (const patch of [{ issue: "busy" }, { pending: { packet: "packet" } }, { received: { sequence: 2 } }]) {
    assert.ok(!complete({ ...done, ...patch }, "packet", 3));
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
  assert.match(syncResultLabel(preview), /已采用 0 项，保留本机 1 项/);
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
  assert.equal(syncActionLabel(preview, choices), "合并 1 项，保留本机 1 项（预估）");
  radios[1].props.onChange();
  assert.equal(syncActionLabel(preview, choices), "合并 2 项（预估）");
});
