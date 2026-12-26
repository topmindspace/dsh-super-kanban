import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import vm from "node:vm";
import { NOTES_LIMIT, notesText } from "../server/projects.mjs";

const intentSource = fs.readFileSync(new URL("../client/task-create.js", import.meta.url), "utf8");
const source = ["markdown", "quick-chat"].map(name =>
  fs.readFileSync(new URL("../client/" + name + ".js", import.meta.url), "utf8")).join("\n");
const noop = () => {};
const trigger = { focus() {} };
const el = (type, props, ...children) => ({ type, props, children });
const flat = function*(value) {
  if (Array.isArray(value)) { for (const child of value) yield* flat(child); }
  else if (value && typeof value === "object") { yield value; yield* flat(value.children); }
};
const button = (tree, name) => [...flat(tree)].find(node => node.type === "button" && node.children[0] === name);
const destination = tree => [...flat(tree)].find(node => node.props?.className === "sk-chat-destination")?.children[0];
const click = (node) => { assert.ok(node && !node.props.disabled); return node.props.onClick({ currentTarget: trigger }); };
const translate = (key, args) => key.replace(/\{(\d+)\}/g, (_, i) => args?.[+i] ?? "");

// Drive the real save/cancel/copy handlers without mounting a live DSH host.
function setup(answer, { command = async () => {}, clipboard = async () => true, intl = Intl } = {}) {
  const commands = [], copied = [], toasts = [];
  let hooks, cursor;
  const React = {
    useState(initial) {
      const cell = cursor++;
      if (!(cell in hooks)) hooks[cell] = typeof initial === "function" ? initial() : initial;
      const owner = hooks;
      return [hooks[cell], value => { owner[cell] = typeof value === "function" ? value(owner[cell]) : value; }];
    },
    useRef(initial) { return this.useState(() => ({ current: initial }))[0]; },
    useId() { return this.useState("test-id")[0]; },
    useEffect: noop, useLayoutEffect: noop,
  };
  const ctx = vm.createContext({
    Intl: intl, React, h: el, t: translate, Icon: noop, inertProp: noop,
    useDialogFocus: noop, useBodyScrollLock: noop, selectedModelLabel: noop,
    modelLabel: noop, modelNameOf: noop, clip: (text, max) => text.slice(0, max),
    createStore(initial) { let value = initial; return { get: () => value, set: fn => { value = fn(value); } }; },
    useStore: store => store.get(),
    newCreationIntentId: randomUUID,
    command: async (op, payload) => { commands.push({ op, payload }); await command(); return { data: { id: "t_" + payload.requestId } }; },
    copyToClipboard: async text => { copied.push(text); return clipboard(); },
  });
  const { store, plan, limit, Chat, Preview } = vm.runInContext(intentSource + "\n" + source +
    "\n;({store: chatStore, plan:chatTaskNote, limit:CHAT_TASK_NOTE_LIMIT, Chat:QuickChat, Preview:ChatTaskSavePreview})", ctx);
  const turn = { mode: "ask", input: "Why?", answer };
  store.set(current => ({ ...current, turns: [turn] }));
  const props = { board: { capabilities: { taskCreateReceipts: true }, storage: { savedAt: "original" } }, workspaceId: "workspace", pushToast: (message, tone) => toasts.push({ message, tone }) };
  function view() {
    const parent = [], child = [];
    const render = () => { hooks = parent; cursor = 0; return Chat(props); };
    const preview = () => {
      const row = [...flat(render())].find(node => node.type === Preview);
      if (!row) return null;
      hooks = child; cursor = 0;
      return Preview(row.props);
    };
    return { render, preview };
  }
  return { view, store, commands, copied, toasts, plan, limit, props };
}

test("a lost save receipt keeps the original project across panels, read-only changes and project removal", async () => {
  let attempts = 0;
  const h = setup("Short answer", { command: async () => { if (!attempts++) throw new Error("lost receipt"); } });
  h.props.board.projects = [{ id: "p_a", name: "Start" }];
  h.store.get().turns[0].replayScope = { destination: { projectId: "p_a", projectName: "Start" } };
  await click(button(h.view().render(), "存为任务"));
  assert.equal(h.commands[0].payload.projectId, "p_a");
  assert.equal(h.commands[0].payload.workspaceId, undefined);
  h.props.workspaceId = "later";
  h.props.board.projects = [];
  h.props.board.storage.writable = false;
  assert.ok(button(h.view().render(), "存为任务").props.disabled);
  h.props.board.storage.writable = true;
  await click(button(h.view().render(), "存为任务"));
  assert.equal(h.commands.length, 2);
  assert.equal(h.commands[1].payload.requestId, h.commands[0].payload.requestId);
  assert.equal(h.commands[1].payload.ifMissingAt, "original");
  assert.equal(h.commands[1].payload.projectId, "p_a");
  assert.equal(h.commands[1].payload.workspaceId, undefined);
  assert.equal(destination(h.view().render()), "已添加到「Start」");
});

test("chat task preview uses the real persistence limit and retains the whole answer when it fits", async () => {
  const answer = "开".repeat(NOTES_LIMIT - 2) + "🐈";
  const h = setup(answer);
  assert.equal(h.limit, NOTES_LIMIT);
  const exact = h.plan(answer);
  assert.equal(exact.truncated, false);
  assert.equal(exact.notes, answer);
  assert.equal(h.plan(" \n" + answer + "\n").notes, notesText(" \n" + answer + "\n"));
  const { render, preview } = h.view();
  await click(button(render(), "存为任务"));
  assert.equal(preview(), null);
  assert.equal(h.commands.length, 1);
  assert.equal(h.commands[0].op, "task.create");
  assert.equal(h.commands[0].payload.title, "Why?");
  assert.equal(h.commands[0].payload.workspaceId, "workspace");
  assert.equal(h.commands[0].payload.notes, answer);
  assert.equal(button(render(), "已保存").props.disabled, true);
});

test("4,001 code units prompt without writing; cancellation keeps the complete answer", () => {
  const answer = "a".repeat(NOTES_LIMIT) + "Z";
  const h = setup(answer);
  const { render, preview } = h.view();
  click(button(render(), "存为任务"));
  const dialog = preview();
  assert.equal(dialog.props.role, "group");
  assert.equal(dialog.props["aria-label"], "任务备注预览");
  assert.equal(button(render(), "重新生成").props.disabled, true);
  assert.equal(h.commands.length, 0);
  const textbox = [...flat(dialog)].find(node => node.type === "textarea");
  assert.equal(textbox.props.readOnly, true);
  assert.equal(textbox.props.value, answer.slice(0, -1));
  click(button(dialog, "取消"));
  assert.equal(preview(), null);
  assert.equal(button(render(), "重新生成").props.disabled, false);
  assert.equal(h.commands.length, 0);
  assert.equal(h.store.get().turns[0].answer, answer);
});

test("read-only mode blocks confirmation but leaves an open excerpt preview cancellable", () => {
  const h = setup("x".repeat(NOTES_LIMIT + 1));
  const { render, preview } = h.view();
  click(button(render(), "存为任务"));
  h.props.board.storage.writable = false;
  assert.ok(button(preview(), "仅保存这段摘录").props.disabled);
  click(button(preview(), "取消"));
  assert.equal(preview(), null);
  assert.equal(h.commands.length, 0);
});

test("confirmation writes precisely the preview once, including across mounted surfaces or reopening", async () => {
  let settle;
  const answer = "x".repeat(NOTES_LIMIT - 1) + "🐓🐈\n结尾";
  const h = setup(answer, { command: () => new Promise(resolve => { settle = resolve; }) });
  h.props.board.workspaces = [{ id: "workspace", title: "Excerpt destination" }];
  const a = h.view(), b = h.view();
  click(button(a.render(), "存为任务"));
  click(button(b.render(), "存为任务"));
  const expected = "x".repeat(NOTES_LIMIT - 1);
  const displayed = [...flat(a.preview())].find(node => node.type === "textarea").props.value;
  assert.equal(displayed, expected);
  assert.equal(notesText(displayed), displayed);
  const first = button(a.preview(), "仅保存这段摘录");
  const staleSecondSurface = button(b.preview(), "仅保存这段摘录");
  const saving = click(first);
  await click(first); await click(staleSecondSurface);
  assert.equal(h.commands.length, 1);
  assert.equal(h.commands[0].payload.notes, displayed);
  assert.equal(button(b.preview(), "仅保存这段摘录").props.disabled, true);
  settle(); await saving;
  assert.equal(a.preview(), null);
  assert.equal(b.preview(), null);
  assert.equal(button(h.view().render(), "已保存").props.disabled, true);
  assert.equal(destination(h.view().render()), "已添加到「Excerpt destination」");
  assert.match(h.toasts.at(-1).message, /摘录已存为/);
  assert.equal(h.store.get().turns[0].answer, answer);
});

test("copying the full answer does not save; when blocked, manual copy has every original character", async () => {
  const answer = " \n" + "x".repeat(4100) + "\n**完整回答**\n ";
  for (const permit of [true, false]) {
    const h = setup(answer, { clipboard: async () => permit });
    const { render, preview } = h.view();
    click(button(render(), "存为任务"));
    await click(button(preview(), "复制完整回答"));
    assert.deepEqual(h.copied, [answer]);
    const areas = [...flat(preview())].filter(node => node.type === "textarea");
    assert.equal(areas.length, permit ? 1 : 2);
    if (!permit) assert.equal(areas[1].props.value, answer);
    assert.equal(h.commands.length, 0);
    assert.equal(h.toasts.at(-1).tone, permit ? "info" : "error");
  }
});

test("a failed save stays in review and can be retried; saving never drops a partial emoji", async () => {
  let fail = true;
  const answer = "x".repeat(NOTES_LIMIT - 2) + "👩‍💻" + "end";
  const h = setup(answer, { command: () => { if (fail) throw Error("disk"); } });
  const { render, preview } = h.view();
  click(button(render(), "存为任务"));
  await click(button(preview(), "仅保存这段摘录"));
  assert.equal(h.toasts.at(-1).tone, "error");
  assert.equal(h.commands[0].payload.notes, "x".repeat(NOTES_LIMIT - 2));
  fail = false;
  await click(button(preview(), "仅保存这段摘录"));
  assert.equal(h.commands.length, 2);
  assert.equal(h.toasts.at(-1).tone, "info");
  assert.equal(preview(), null);
  const fallback = setup("", { intl: {} });
  assert.equal(fallback.plan("x".repeat(NOTES_LIMIT - 1) + "🐈!").notes, "x".repeat(NOTES_LIMIT - 1));
});
