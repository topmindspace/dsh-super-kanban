import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

const React = { Component: class {}, createElement: (type, props, ...children) => ({ type, props, children }) };
const api = vm.runInNewContext(assembleClient({ web: true }) + "\n;({ ProjectOverview, projectSnapshot, taskSignal })",
  { React, document: { documentElement: { lang: "zh" } } });
const today = "2026-03-16";
const task = (id, props) => ({ id, title: id, status: "backlog", priority: "P2", ...props });
const text = node => node?.children ? node.children.map(text).join("") : String(node || "");

function overview(tasks, inventory = tasks) {
  const index = new Map(inventory.map(item => [item.id, item]));
  const signals = new Map(tasks.map(item => [item.id, api.taskSignal(item, index, Date.parse(today + "T12:00:00"))]));
  const opened = [];
  const tree = api.ProjectOverview({ tasks, today, total: inventory.length, summary: api.projectSnapshot(tasks, signals),
    onOpen: (id, section) => opened.push([id, section]), onApproval: key => opened.push(["request", key]) });
  const decision = tree.children.find(item => item?.props?.className === "sk-overview-decision");
  const button = decision?.children.find(item => item?.props?.className === "sk-overview-next");
  return { copy: text(tree), button, open: () => { button.props.onClick(); return opened; } };
}

test("a direct reply takes precedence over a prerequisite or deadline, and opening a request never answers it", () => {
  const urgent = task("urgent", { dueDate: today, priority: "P0" });
  const waiting = task("waiting", { relations: [{ type: "depends_on", taskId: "urgent" }] });
  const input = task("reply", { attention: "waiting_user", nextSteps: ["选定交付格式"] });
  const view = overview([urgent, waiting, input]);
  assert.match(view.copy, /等你回应.*reply.*选定交付格式/);
  assert.doesNotMatch(view.copy, /urgent|waiting/);
  assert.deepEqual(view.open(), [["reply", "reply"]]);
  const request = { key: "grant", kind: "approval", label: "待审批", canAct: true, canAnswer: () => true,
    allow: () => assert.fail("must not approve") };
  const active = overview([input, task("session", { pendingSessions: [request] })]);
  assert.match(active.copy, /等你回应.*待审批.*查看请求/);
  assert.deepEqual(active.open(), [["request", "grant"]]);
  const inactive = overview([task("session", { pendingSessions: [{ ...request, canAnswer: () => false }] })]);
  assert.doesNotMatch(inactive.copy, /等你回应|查看请求/);
  assert.deepEqual(inactive.open(), [["session", "reply"]]);
});

test("a visible prerequisite opens directly, and an out-of-scope dependency stays anonymous", () => {
  const blocked = task("launch", { relations: [{ type: "depends_on", taskId: "proof" }] });
  const proof = task("proof", { title: "内部样稿" });
  const visible = overview([blocked, proof]);
  assert.match(visible.copy, /先做前置任务.*内部样稿.*1 项只差这一步.*launch.*查看前置任务/);
  assert.deepEqual(visible.open(), [["proof", "dependencies"]]);
  for (const tasks of [[blocked], [blocked, { ...proof, archived: true }]]) {
    const hidden = overview(tasks, [blocked, proof]);
    assert.doesNotMatch(hidden.copy, /内部样稿|查看前置任务|等你回应/);
    assert.match(hidden.copy, /launch.*等待依赖/);
    assert.deepEqual(hidden.open(), [["launch", "dependencies"]]);
  }
  assert.doesNotMatch(overview([task("paused", { status: "blocked" })]).copy, /等你回应|等待前置任务/);
});

test("recommendations honor the calendar, pins and priority, showing only one current step", () => {
  const pinned = task("pinned", { pinned: true, nextSteps: ["核对预算", "发出邮件"] });
  const urgent = task("urgent", { priority: "P0", nextSteps: ["urgent"] });
  const active = task("active", { status: "in_progress", subtasks: [{ text: "旧步骤", done: true }, { text: "整理结果" }] });
  const dated = task("upcoming", { dueDate: "2026-03-17", nextSteps: ["核对样稿"] });
  assert.match(overview([pinned, dated]).copy, /upcoming.*2026-03-17.*核对样稿/);
  const first = overview([urgent, active, pinned]);
  assert.match(first.copy, /pinned.*已置顶.*核对预算/);
  assert.doesNotMatch(first.copy, /发出邮件/);
  assert.deepEqual(first.open(), [["pinned", "next"]]);
  const second = overview([active, urgent]);
  assert.equal(second.copy.match(/urgent/g).length, 1);
  assert.match(second.copy, /P0/);
  const checklist = overview([active]);
  assert.match(checklist.copy, /进行中.*整理结果/);
  assert.doesNotMatch(checklist.copy, /旧步骤/);
  assert.deepEqual(checklist.open(), [["active", "remaining"]]);
});

test("no fresh assignment for a running session, a pending turn or an ordinary backlog item", () => {
  const high = task("skip", { priority: "P0", nextSteps: ["过时步骤"] });
  assert.equal(overview([{ ...high, sessionContext: { pendingUserSeq: 2 } }, { ...high, id: "live", runningSessions: 1 },
    { ...high, id: "done", status: "done" }, { ...high, id: "archive", archived: true }, task("unplanned")]).button, undefined);
  const live = overview([{ ...high, dueDate: today, runningSessions: 1 }]);
  assert.match(live.copy, /今天到期.*会话运行中/);
  assert.doesNotMatch(live.copy, /过时步骤|建议先做/);
});
