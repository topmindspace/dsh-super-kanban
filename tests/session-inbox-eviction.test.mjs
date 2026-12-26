import { createSessionInsights } from "../server/session-insights.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { CAPTURE_LINK_LIMIT, captureLinks } from "../server/session-plan.mjs";

// Render the inbox actions without a browser. Host reads and React are stubbed.
const source = ["task-views", "session-insights", "session-history", "session-feed", "session-review", "session-inbox"]
  .map(name => readFileSync(new URL("../client/" + name + ".js", import.meta.url), "utf8")).join("\n");
const { mergeSessionRows, sessionInsight, sessionDraft, SessionInbox } = vm.runInNewContext(
  source + "\n;({ mergeSessionRows, sessionInsight, sessionDraft, SessionInbox })", {
    createSessionInsights, CAPTURE_LINK_LIMIT, captureLinks, AbortController, URL, t: value => value,
    h: (type, props, ...children) => ({ type, props, children }), STATUS_ORDER: [], PRIORITY_ORDER: [],
    useDialogFocus() {}, useBodyScrollLock() {}, React: {
      useRef: current => ({ current }), useState: value => [value, () => {}], useMemo: fn => fn(), useLayoutEffect() {},
    },
  });

function button(node, label) {
  if (node?.type === "button" && node.children.includes(label)) return node.props;
  return node?.children?.flat().map(child => button(child, label)).find(Boolean);
}

const row = { id: "A", key: "a".repeat(64), order: 1, stamp: 1, title: "A", status: "idle" };
const task = { id: "task", title: "Task", createdAt: "t1", updatedAt: "t2", status: "in_progress" };
const owner = { ...task, captureKey: row.key, captureStamp: 1 };
function fixture(target) {
  const initial = { row, insight: sessionInsight({ title: "A", text: "进展：待确认" }),
    task: target?.captureKey ? target : undefined, input: "old" };
  const feed = {
    items: [{ ...row, task: initial.task }],
    review: { ...sessionDraft(initial), task: target, summary: "手动补充", dirty: true },
    setReview(value) { feed.review = value; },
    async read(id) {
      assert.equal(id, row.id);
      const latest = { ...row, order: 60, stamp: 60 };
      feed.items = mergeSessionRows(feed.items, [{ ...latest, task: initial.task }]);
      return { row: latest, insight: sessionInsight({ title: "A", text: "进展：已确认" }), task: initial.task, input: "new" };
    },
  };
  const render = (tasks = target ? [target] : []) => SessionInbox({ feed, tasks, projects: [],
    host: { standalone: true, conversations: {} }, canCreate: true });
  function evict() {
    for (let i = 0; i < 50; i++) feed.items = mergeSessionRows(feed.items,
      [{ id: "other" + i, order: i + 3, stamp: i + 3, status: "idle", event: true }]);
    assert.equal(feed.items.some(item => item.id === row.id), false);
  }
  return { feed, render, evict };
}

for (const [target, action] of [[undefined, "创建任务"], [task, "关联并更新"], [owner, "更新任务"]]) {
  test("eviction cannot re-enable " + action + " before checking the same source again", async () => {
    const { feed, render, evict } = fixture(target);
    assert.equal(button(render(), action).disabled, false);
    feed.items = mergeSessionRows(feed.items, [{ ...feed.items[0], order: 2, status: "running", event: true }]);
    assert.ok(button(render(), "查看新进展"));
    evict();
    assert.equal(button(render(), action), undefined);
    await button(render(), "查看新进展").onClick();
    assert.equal(feed.review.summary, "手动补充");
    assert.equal(feed.review.row.stamp, 60);
    assert.equal(feed.review.task, target);
    assert.equal(button(render(), action).disabled, false);
  });
}

test("eviction cannot conceal a new owner or transfer a review to a replacement task", () => {
  for (const target of [undefined, task, owner]) {
    const { render, evict } = fixture(target);
    evict();
    const view = render([{ ...owner, createdAt: "reused" }]);
    assert.equal(button(view, "查看新进展"), undefined);
    assert.equal(button(view, "重新核对任务"), undefined);
    assert.equal(button(view, target ? target.captureKey ? "更新任务" : "关联并更新" : "创建任务").disabled, true);
  }
});
