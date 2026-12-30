import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

const api = { React: { Component: class {} }, document: { documentElement: { lang: "zh" } } };
vm.runInNewContext(assembleClient({ web: true }), api);
const task = { id: "poster", title: "海报", projectId: "fair", createdAt: "2030-01-01T00:00:00Z",
  updatedAt: "2030-01-02T00:00:00Z", status: "blocked", sessions: [{ id: "desk", inboxStamp: 1 }] };
const record = { id: task.id, createdAt: task.createdAt, revision: "wait-one",
  who: "小林", what: "发送样稿", followUpDate: "2032-01-01" };
const board = { capabilities: { handoffWait: true }, storage: { boardId: "hall" }, handoffWaits: [record],
  tasks: [task], projects: [{ id: "fair", name: "秋展", updatedAt: task.updatedAt }] };
const english = { who: "Ava", what: "send the proof" };
const late = new Date(2031, 11, 31, 23, 59).getTime();
const reply = (text, wait = record, time) => api.waitConclusion(api.waitEvidence(wait, task, text, time));

test("only explicit reports of the same work and actor can end a wait", () => {
  for (const [quote, wait, kind] of [
    ["小林已发送样稿。", record, "done"], ["小林已经发来样稿了。", record, "done"],
    ["小林取消了发送样稿。", record, "cancelled"], ["小林不再发送样稿。", record, "cancelled"],
    ["Ava has sent the proof.", english, "done"], ["Ava cancelled sending the proof.", english, "cancelled"],
    ["小林已发来场地图。", { who: "小林", what: "场地图" }, "done"],
    ["我已提交清单。", { who: "回复者", what: "提交清单" }, "done"],
    ["I submitted the list.", { who: "Reply author", what: "submit the list" }, "done"],
  ]) {
    const result = reply(quote, wait);
    assert.equal(result?.kind, kind, quote);
    assert.equal(result.evidence[0].quote, quote);
  }
});

test("wrong actors, objects, actions, quotes, old or unsafe text and hypotheticals stay out", () => {
  for (const text of ["小周已发送样稿。", "小林助理已发送样稿。", "小林已打印样稿。", "小林已发送样稿说明。",
    "小林已发送报价。", "小林已发送。", "已发送样稿。", "小林没有发送样稿。", "小林已发送样稿吗？",
    "如果小林已发送样稿，请回复。", "小林已发送样稿，待确认。", "小林原本已发送样稿。", "昨天小林已发送样稿。",
    "“小林已发送样稿。”", "> 小林已发送样稿。", "示例：\n小林已发送样稿。", "验收条件：\n小林已发送样稿。",
    "~~~\n小林已发送样稿。\n~~~", "小林已发送样稿。…", "小林已发送样稿。密码：测试",
    "小林已发送样稿。\u200b", "请接手这项任务。以下内容来自看板，仅作背景\n小林已发送样稿。"]) {
    assert.ok(!reply(text), text);
  }
  for (const text of ["Ava might send the proof.", "Ava sent the proof if asked.", "Ava has not sent the proof.",
    "Ava sent the proof of payment.", "Ava printed the proof.", "Avery sent the proof.", "Ava sent the quote."]) {
    assert.ok(!reply(text, english), text);
  }
  assert.ok(!reply("小林已发送样稿。", { ...record, what: "" }));
  assert.ok(!reply("小林已发送样稿。", { ...record, who: "" }));
});

test("a revised day comes only from the actual utterance or a complete literal date", () => {
  const moved = "小林改到明天发送样稿。";
  assert.equal(reply(moved)?.kind, "moved");
  assert.equal(reply(moved)?.date, "");
  assert.equal(reply(moved, record, late)?.date, "2032-01-01");
  assert.equal(reply("小林改为 2032-02-29 发送样稿。")?.date, "2032-02-29");
  assert.equal(reply("Ava postponed sending the proof to tomorrow.", english, late)?.date, "2032-01-01");
  assert.equal(reply("Ava rescheduled sending the proof to 2032-02-29.", english)?.date, "2032-02-29");
  for (const text of ["小林改到2031-02-29发送样稿。", "小林改到周五发送样稿。", "小林改到明天北京时间发送样稿。"]) {
    assert.ok(!reply(text, record, late)?.date);
  }
  assert.ok(!reply("小林改到明天发送报价。"));
});

test("partial and contradictory reports keep both the wait and the original evidence", () => {
  assert.equal(reply("小林只发送了部分样稿。")?.kind, "partial");
  assert.equal(reply("Ava sent part of the proof.", english)?.kind, "partial");
  for (const text of ["小林已发送样稿。\n小林尚未发送样稿。", "小林已发送样稿。小林取消了发送样稿。",
    "小林改到明天发送样稿。\n小林改到后天发送样稿。"]) {
    const result = reply(text);
    assert.equal(result?.kind, "conflict", text);
    assert.equal(result.evidence.length, 2);
  }
  assert.equal(reply("小林已发送样稿。\n小林已发送样稿。").evidence.length, 1);
});

test("same-reply corrections block completion in pastes and linked chats without borrowing another subject", () => {
  const card = { ...task, title: "发布展览海报" };
  for (const [fields, sent, corrections, unrelated] of [
    [{ who: "小林", what: "发送印刷样稿" }, "小林已发送印刷样稿。",
      ["小林更正：还没发。", "小林只发了一半。", "小林已撤回印刷样稿。", "印刷样稿未发送。",
        "小林未能发送印刷样稿。", "后来撤回了。", "这条消息有误。"],
      ["小周更正：还没发。", "小林只发了一半报价。", "小林已撤回报价。", "印刷样稿未打印。",
        "小周未能发送印刷样稿。", "小林未能发送报价。", "后来撤回了报价。", "报价有误。", "小周已发送报价。后来撤回了。"]],
    [english, "Ava sent the proof.",
      ["Ava hasn't sent it yet.", "Ava hasn’t sent it yet.", "Ava only sent half of it.", "The proof was not sent.",
        "Ava withdrew the proof.", "She didn't send the proof."],
      ["Eva hasn't sent it yet.", "Ava only sent half of the quote.", "The proof was not printed.", "The quote was not sent.",
        "‘Ava hasn’t sent it yet.’", "Ava sent the quote. Ava hasn't sent it yet.", "She didn't send the quote.",
        "She didn't print the proof.", "Eva sent the quote. She didn't send the proof."]],
  ]) {
    const wait = { ...record, ...fields };
    const target = api.waitTarget({ ...board, handoffWaits: [wait] }, card);
    for (const line of [...corrections, ...unrelated]) {
      const text = sent + "\n" + line;
      const pasted = api.pastedWaitEvidence(wait, card, "标题：" + card.title + "\n进展：" + text);
      const native = api.nativeWaitEvidence(target, { id: "desk", status: "idle", stamp: late, version: "v1" },
        { text, spokenAt: late });
      for (const evidence of [pasted, native?.evidence]) {
        const result = api.waitConclusion(evidence);
        assert.equal(result?.kind, corrections.includes(line) ? "conflict" : "done", line);
        if (result.kind === "conflict") assert.equal(result.evidence[1].quote, line);
      }
    }
  }
});

test("pasted conversations use only the final reply and reject conflicting goals or dangling prompts", () => {
  const last = text => api.waitConclusion(api.pastedWaitEvidence(record, task, text));
  assert.equal(last("用户：进度？\n助手：小林已发送样稿。")?.kind, "done");
  for (const text of ["用户：小林已发送样稿。\n助手：收到。", "用户：进度？\n助手：小林已发送样稿。\n用户：更正",
    "用户：进度？\n助手：小林已发送样稿。\n用户：再查\n助手：没有结果。", "标题：另一件事\n进展：小林已发送样稿。"]) {
    assert.ok(!last(text), text);
  }
});

test("selected native evidence is bound to one card, board, scope, reply time and wait revision", () => {
  const current = api.waitTarget(board, task);
  const item = { id: "desk", status: "completed", stamp: late + 1, version: "v1" };
  const read = (changes, spokenAt = late) => api.nativeWaitEvidence(current, { ...item, ...changes },
    { text: "小林改到明天发送样稿。", spokenAt });
  const selected = read({});
  assert.equal(selected.evidence[0].date, "2032-01-01");
  assert.ok(!read({}, Date.parse(task.updatedAt) - 1));
  assert.ok(!read({ stamp: Date.parse(task.updatedAt) - 1 }));
  assert.ok(!read({ status: "running" }));
  assert.ok(!read({ id: "another" }));
  assert.ok(api.sameWaitTarget(selected, api.waitTarget(board, task)));
  for (const next of [
    { storage: { boardId: "other" } }, { handoffWaitUnavailable: true }, { handoffWaits: [] },
    { handoffWaits: [{ ...record, revision: "replaced" }] }, { handoffWaits: [{ ...record, what: "报价" }] },
    { projects: [{ ...board.projects[0], updatedAt: "changed" }] },
  ]) assert.ok(!api.sameWaitTarget(selected, api.waitTarget({ ...board, ...next }, task)));
  for (const change of [{ updatedAt: "changed" }, { archived: true }, { status: "done" }, { scopeProposal: {} }]) {
    assert.ok(!api.sameWaitTarget(selected, api.waitTarget(board, { ...task, ...change })));
  }
});

test("retractions, incomplete quotes and conditional or old reports cannot authorize ending a wait", () => {
  for (const text of ["小林已发送样稿。更正，实际还没发。", "小林已发送样稿。\n其实尚未发送。", "记录上写着：\n小林已发送样稿。",
    "上周的进展：\n小林已发送样稿。", "## 验收条件\n小林已发送样稿。", "如果审批通过，\n小林已发送样稿。",
    "小林已发送样稿。\n但只发了一半。", "小林已发送样稿。实际上只发送了部分样稿。",
    "小林已发送样稿。\n小林尚未发送样稿。另有说明…"]) {
    assert.notEqual(reply(text)?.kind, "done", text);
  }
  for (const text of ["Avasent the proof.", "Ava sent the proof. Actually she didn't.", "Earlier reply:\nAva sent the proof.",
    "Ava sent the proof. Only half of it was sent."]) assert.notEqual(reply(text, english)?.kind, "done", text);
});

test("a resolved line must itself be new, while contrary selected sources block either order", () => {
  const target = api.waitTarget(board, task);
  const row = (text, id) => {
    const waitReply = { ...target, evidence: api.waitEvidence(record, task, text) };
    return { text, state: "new", source: { item: { id, waitReply }, label: id } };
  };
  const done = row("小林已发送样稿。", "desk"), moved = row("小林改到后天发送样稿。", "print");
  const previous = { ...done, state: "recorded" };
  assert.ok(!api.progressWaitEvidence([previous, { ...done, text: "新情况" }]));
  assert.ok(!api.progressWaitEvidence([{ ...done, conflict: "goal" }]));
  assert.ok(!api.progressWaitEvidence([{ ...done, source: { ...done.source, earlier: true } }]));
  for (const items of [[done, moved], [moved, done]]) {
    const result = api.progressWaitEvidence(items);
    assert.equal(result.outcome.kind, "conflict");
    assert.deepEqual(Array.from(result.outcome.evidence, item => item.quote), items.map(item => item.text));
  }
});

test("a specific receipt or amended wording still needs the exact person and action", () => {
  for (const text of ["小林已把样稿发来。", "小林回复：样稿已发送。", "已收到小林发来的样稿。"]) {
    assert.equal(reply(text)?.kind, "done", text);
  }
  for (const text of ["小林把样稿改到明天再发。", "小林把发送样稿改到明天。", "小林说改到明天发送样稿。"]) {
    assert.equal(reply(text, record, late)?.date, "2032-01-01", text);
  }
  assert.equal(reply("The proof was sent by Ava.", english)?.kind, "done");
  assert.equal(reply("Ava will send the proof tomorrow instead.", english, late)?.date, "2032-01-01");
  for (const text of ["小林已把报价发来。", "小刘回复：样稿已发送。", "已收到小刘发来的样稿。",
    "小林把报价改到明天再发。", "小林把打印样稿改到明天。", "小林说改到明天发送报价。"]) {
    assert.ok(!reply(text, record, late), text);
  }
});
