import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { assembleClient } from "../scripts/build-client.mjs";

const api = { React: { Component: class {} }, document: { documentElement: { lang: "zh" } } };
vm.runInNewContext(assembleClient({ web: true }) + "\nObject.assign(globalThis, { turnInsight, sessionInsight, historyInsight });", api);
const read = (text, spokenAt) => structuredClone(api.replyCommitments(text, { spokenAt }));
const late = new Date(2031, 11, 31, 23, 58).getTime();
const promise = "小林答应明天发来场地图。";
const english = "Ava will send the venue map by 2032-01-02.";

test("a single concrete promise keeps its own words, actor and action", () => {
  const [zh] = read("进展：北门已丈量。\n下一步：" + promise, late);
  assert.equal(zh.who, "小林");
  assert.equal(zh.what, "发来场地图");
  assert.equal(zh.quote, promise);
  assert.equal(zh.when, "明天");
  assert.equal(zh.date, "2032-01-01");
  const [en] = read(english);
  assert.equal(en.who, "Ava");
  assert.equal(en.what, "send the venue map");
  assert.equal(en.date, "2032-01-02");
  assert.equal(read("我会在2032年1月2日前提交清单。")[0].date, "2032-01-02");
  assert.equal(read("I'll confirm the route tomorrow.")[0].who, "回复者");
  assert.equal(read("设计组计划下周五交付样稿。", late)[0].date, "2032-01-09");
  assert.equal(read("小林说明天补发报价。")[0].what, "补发报价");
  assert.equal(read("Ava plans to review the poster.")[0].date, "");
  const timed = read("小林会在明天下午三点前提交样稿。", late)[0];
  assert.equal(timed.when, "明天下午三点");
  assert.equal(timed.date, "2032-01-01");
  assert.equal(timed.what, "提交样稿");
  assert.equal(read("Ava will send the proof tomorrow at 3 pm.", late)[0].what, "send the proof");
});

test("Chinese date padding keeps the speaker, original quote and English word boundaries intact", () => {
  for (const quote of ["我会在 2026-12-31 前发送印刷样稿。", "我会在2026-12-31前发送印刷样稿。",
    "我会于　2026年12月31日　前 发送印刷样稿。"]) {
    const [candidate] = read(quote);
    assert.equal(candidate?.date, "2026-12-31", quote);
    assert.equal(candidate.quote, quote);
    assert.equal(candidate.who, "回复者");
    assert.equal(candidate.what, "发送印刷样稿");
  }
  assert.equal(read("小林 明天 会发送样稿。", late)[0]?.who, "小林");
  assert.equal(read("Ava will tomorrow send the proof.", late)[0]?.what, "send the proof");
  assert.equal(read("Ava will send the proof by 2032-01-02.")[0]?.what, "send the proof");
  for (const split of ["小 林会在 2026-12-31 前发送样稿。", "小 2026-12-31 林会发送样稿。",
    "Av tomorrow a will send the proof.", "小林会在 12月31日 或 1月1日 发送样稿。"]) assert.deepEqual(read(split), []);
});

test("a month and day without a year remain an undated quote even with a known message time", () => {
  for (const quote of ["我会在12月31日前发送印刷样稿。", "我会在 12月31日 前发送印刷样稿。"]) {
    const [candidate] = read(quote, late);
    assert.equal(candidate?.when, "12月31日", quote);
    assert.equal(candidate.quote, quote);
    assert.equal(candidate.what, "发送印刷样稿");
    assert.equal(candidate.date, "");
  }
});

test("only a valid original utterance time can anchor a relative date", () => {
  for (const spokenAt of [undefined, null, 0, -1, NaN, "2031-12-31", 8.65e15]) {
    const [candidate] = read(promise, spokenAt);
    assert.equal(candidate.quote, promise);
    assert.equal(candidate.date, "");
  }
  assert.equal(read("Ava will confirm the venue tomorrow.", late)[0].date, "2032-01-01");
  assert.equal(read("小林明天会确认路线。")[0].date, "");
  assert.equal(read("小林会在2031-02-29交付样稿。")[0].date, "");
  assert.equal(read("小林会在2032-02-29交付样稿。")[0].date, "2032-02-29");
});

test("uncertain, quoted, resolved, rescheduled and unsafe statements never seed a wait", () => {
  for (const text of [
    "你明天能发来场地图吗？", "如果天气好，小林明天会发来场地图。", "小林说等审批后明天发来场地图。",
    "小林可能明天会发来场地图。", "小林明天不会发来场地图。", "小林明天会发来场地图吗？",
    "小林原本答应明天发来场地图，现已改约下周。", promise + "已改到周五。", promise + "\n改为下周再发。",
    promise + "小林已经发来场地图了。", promise + "\n这件事取消了。", promise + "不用发了。",
    "Ava will send the map if approved.", "If approved, Ava will send the venue map.", "Maybe Ava will send the map.",
    "Ava might send the map.", "Ava will not send the map.", english + " Ava already sent it.", english + "\nCancelled.",
    "He will send the map.", "Tomorrow we could send a map.", "I will.", "你会发来场地图。", "明天会发来场地图。",
    "> " + promise, "示例：\n" + promise, "~~~\n" + promise + "\n~~~", "“" + promise + "”",
    "Goal: Ava will send the map.", "Ava will send the map to https://example.org/private.",
    "Ava will send the map and password=synthetic.", promise + "…",
  ]) assert.deepEqual(read(text), [], text);
});

test("duplicate plans collapse and incompatible dates do not compete for a single wait", () => {
  assert.equal(read(promise + "\n" + promise).length, 1);
  assert.deepEqual(read(promise + "\n小林答应后天发来场地图。"), []);
  assert.equal(read(promise + "\n" + english).length, 2);
  assert.equal(api.pastedCommitments("用户：继续\n助手：" + promise + "\n用户：状态？\n助手：已发送。").length, 0);
  assert.equal(api.pastedCommitments("用户：确认\n助手：" + promise)[0].date, "");
});

test("native review isolates the latest completed assistant event and ignores metadata timestamps", async () => {
  const session = { id: "example", lastActivityAt: late + 86400000, reviewTurns: {
    current: { after: 4, before: 8, status: "completed" }, previous: { after: 0, before: 4, status: "completed" },
  } };
  const events = [{ seq: 1, kind: "assistant", text: english, time: late - 86400000 },
    { seq: 5, kind: "assistant", text: "First answer", time: late - 10 },
    { seq: 6, kind: "assistant", text: promise, time: late },
    { seq: 7, kind: "todo", text: english, time: late + 60000 }];
  const bridge = vm.runInNewContext(readFileSync(new URL("../client/host-bridge.js", import.meta.url), "utf8") +
    "\n;dshConversations()", { apiRequest: async () => ({ session, events }) });
  const readOne = async () => bridge.read(session.id);
  assert.deepEqual(structuredClone((await readOne()).utterance), { text: promise, spokenAt: late });
  events[2].time = undefined;
  assert.equal((await readOne()).utterance.spokenAt, undefined);
  session.isLive = true;
  assert.equal((await readOne()).utterance, undefined);
});

test("earlier, ambiguous, duplicate and checked evidence stays out of the local follow-up", () => {
  const task = { id: "map", title: "Check venue", status: "blocked", createdAt: "created", updatedAt: "revision" };
  const item = { commitments: read(promise, late) };
  const row = { source: { item, label: "Venue", stamp: late }, state: "new", text: promise };
  const list = (rows, current = task) => api.progressCommitments(rows, current);
  assert.equal(list([row, row]).length, 1);
  assert.equal(list([{ ...row, state: "earlier" }]).length, 0);
  assert.equal(list([{ ...row, source: { ...row.source, earlier: true } }]).length, 0);
  assert.equal(list([row, { ...row, conflict: "goal" }]).length, 0);
  assert.equal(list([row], { ...task, subtasks: [{ text: "发来场地图", done: true }] }).length, 0);
  assert.equal(list([row], { ...task, notes: promise }).length, 0);
  assert.equal(list([row], { ...task, status: "done" }).length, 0);
});

test("a finished substep before a timed promise cannot trigger acceptance", () => {
  for (const answer of ["我明天会发送样稿。", "明天我会发送样稿。", "我会明天发送样稿。", "小林明天会发送样稿。"]) {
    assert.equal(api.turnInsight({ reply: "已完成排版。" + answer }).review, false, answer);
    assert.equal(api.sessionInsight({ text: "已完成排版。" + answer }).review, false, answer);
  }
  assert.equal(api.turnInsight({ reply: "已完成排版。样稿已发送。" }).review, true);
});

test("a later cancellation or completion settles only the same action and object", () => {
  const initial = { request: "排版", reply: "已完成排版。我明天会发送样稿。" };
  const trail = reply => api.historyInsight([initial, { request: "继续", reply }]);
  const kept = trail("已完成报价。已发报价。");
  assert.equal(kept.review, false);
  assert.equal(kept.commitments[0].what, "发送样稿");
  assert.equal(kept.commitments[0].round, 1);
  for (const reply of ["样稿已发。", "已发送样稿。", "已发样稿。", "不再发送样稿。", "样稿已取消。", "改到周五再发。"]) {
    assert.equal(trail(reply).commitments?.length || 0, 0, reply);
  }
  for (const reply of ["报价已发。", "样稿还没发送。", "已发送样稿吗？", "样稿已打印。", "核对中。\n如果已发送样稿，请告知。"]) {
    assert.equal(trail(reply).commitments?.length, 1, reply);
  }
  assert.equal(api.historyInsight([initial, { request: "新任务：排版邀请函", reply: "已完成。" }]).commitments, undefined);
});

test("amended dates, canceled actions and passive reports settle the old statement only", () => {
  const pledge = "我明天会发送样稿。";
  for (const update of ["已取消。", "后来改到周五。", "现在改为后天发。", "现在改约到周五。", "样稿已发给客户。"])
    assert.deepEqual(read(pledge + update), [], update);
  for (const update of ["报价已取消。", "已取消报价。", "报价改到周五。", "现在改为周五发报价。", "报价已发给客户。"])
    assert.equal(read(pledge + update).length, 1, update);
  assert.equal(read("我明天会把样稿发给你。")[0].what, "把样稿发给你");
  assert.deepEqual(read("我明天会把样稿发给你。样稿已发。"), []);
  assert.deepEqual(read(english + " The venue map has been sent."), []);
  assert.equal(read(english + " The entrance map has been sent.").length, 1);
  assert.deepEqual(read("I will send it."), []);
  assert.deepEqual(read("我会发给你。"), []);
});

test("a different new fact cannot resurrect a recorded promise or a later correction on the same card", () => {
  const task = { id: "venue", title: "Venue", status: "blocked" };
  const item = { commitments: read(promise, late) }, source = { item };
  const rows = [{ source, state: "new", text: "Revised plan" }, { source, state: "recorded", text: promise }];
  assert.equal(api.progressCommitments(rows, task).length, 0);
  const candidate = { source, state: "new", text: promise };
  assert.equal(api.progressCommitments([candidate], { ...task, notes: "场地图已发。" }).length, 0);
  assert.equal(api.progressCommitments([candidate], { ...task, notes: "报价已发。" }).length, 1);
});
