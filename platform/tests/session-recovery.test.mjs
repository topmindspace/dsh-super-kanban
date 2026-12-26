import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { createSessionInsights } from "../../server/session-insights.mjs";

const source = ["session-insights", "session-history", "session-feed", "session-review", "session-inbox"]
  .map(name => readFileSync(new URL("../../client/" + name + ".js", import.meta.url), "utf8")).join("\n");

// Keep the hook state across a transport change. No browser or desktop account.
async function reviewing() {
  const cells = [], copies = [];
  let next, end, stops = 0, writes = 0;
  const React = {
    useState(initial) {
      const i = next++;
      if (!(i in cells)) cells[i] = initial;
      return [cells[i], value => { cells[i] = typeof value === "function" ? value(cells[i]) : value; }];
    },
    useMemo(fn) { return fn(); },
    useRef(value) { return this.useState({ current: value })[0]; },
    useLayoutEffect(run, deps) {
      const ref = this.useRef();
      if (ref.current && deps.every((d, i) => Object.is(d, ref.current.deps[i]))) return;
      ref.current?.cleanup?.();
      ref.current = { deps, cleanup: run() };
    },
  };
  const { useSessionFeed, sessionDraft, SessionInbox } = runInNewContext(
    source + "\n;({ useSessionFeed, sessionDraft, SessionInbox })", {
      React, AbortController, TextEncoder, crypto, setTimeout, clearTimeout, URL, createSessionInsights,
      h: (type, props, ...children) => ({ type, props, children }), STATUS_ORDER: [], PRIORITY_ORDER: [],
      useDialogFocus() {}, useBodyScrollLock() {}, t: value => value, newCreationIntentId: () => "old-request",
      copyWithToast: text => copies.push(text),
      async command() { writes++; throw { code: "connection-expired", status: 401 }; },
    });
  const host = { standalone: true, conversations: {
    read: async id => ({ id, title: "private-title", text: "进展：private-progress\n目标：private-goal", updatedAt: 12 }),
    watch: (_id, _update, done) => { end = done; return () => { stops++; }; },
  } };
  const feed = (expired = false) => { next = 0; return useSessionFeed(host, [], !expired, expired); };
  const dialog = (expired = false) => SessionInbox({ feed: feed(expired), host, tasks: [], projects: [], canCreate: !expired, expired });
  const initial = feed();
  const draft = sessionDraft(await initial.read("private-id"));
  initial.setReview({ ...draft, dirty: true, summary: "My own note", steps: "My next step", earlierText: "Pasted context",
    model: { ...draft.insight, goal: "private-model" }, modelKeys: ["goal"], goal: "private-model" });
  initial.watch("private-id");
  return { feed, dialog, host, copies, end, writes: () => writes, stops: () => stops };
}

function find(node, type, label) {
  if (node?.type === type && (!label || node.children.includes(label))) return node.props;
  return node?.children?.flat().map(child => find(child, type, label)).find(Boolean);
}

function checkRecovery(f, expired) {
  const current = f.feed(expired);
  const view = f.dialog(expired);
  assert.equal(f.stops(), 1);
  assert.equal(current.items.length, 0);
  assert.equal(current.watching, null);
  assert.doesNotMatch(JSON.stringify(current.review), /private-|old-request/);
  assert.equal(find(view, "button", "创建任务"), undefined);
  assert.equal(find(view, "button", "跟踪此会话"), undefined);
  const text = "My own note\n\nMy next step\n\nPasted context";
  assert.equal(find(view, "textarea")?.value, text);
  assert.deepEqual(f.copies, []);
  find(view, "button", "复制草稿").onClick();
  assert.deepEqual(f.copies, [text]);
}

test("MiniMax: a 401 while saving keeps the manual text for copying through subsequent expiry", async () => {
  const f = await reviewing();
  await find(f.dialog(), "button", "创建任务").onClick();
  f.feed(true);
  checkRecovery(f, true);
  assert.equal(f.writes(), 1);
});

test("MiniMax: losing the session context retires the old proposal without discarding edits", async () => {
  for (const reason of ["expired", "switched", "denied", "host-ended"]) {
    const f = await reviewing();
    if (reason === "switched") f.host.conversations = {};
    if (reason === "denied") f.feed().denied({ code: "PERMISSION_DENIED" });
    // The host resolves observe() when access is switched off or the chat is deleted.
    if (reason === "host-ended") f.end();
    f.feed(reason === "expired");
    checkRecovery(f, reason === "expired");
    assert.equal(f.writes(), 0);
  }
});

test("MiniMax: a local pause keeps the review even if the cancelled observer resolves late", async () => {
  const f = await reviewing();
  const before = f.feed();
  before.pause();
  f.end();
  const current = f.feed();
  assert.equal(current.watching, null);
  assert.equal(current.items.length, 1);
  assert.equal(current.review, before.review);
  assert.equal(f.writes(), 0);
});
