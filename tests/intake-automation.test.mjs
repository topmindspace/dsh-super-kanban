import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKanbanService } from "../server/service.mjs";
import { createSessionInsights } from "../server/session-insights.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { readLocalIndex } from "../server/local-sources.mjs";
import { request } from "./helpers/card-write-fixture.mjs";
import { toolFixture } from "./helpers/tool-transcripts.mjs";

const route = { provider: "fixture", model: "test" };
const title = "修复离线结算崩溃";
const original = { request: "请" + title, reply: "已定位崩溃原因，下一步补充回归测试" };
const continued = { request: "继续", reply: "已补充离线结算测试，正在验证恢复流程" };
const create = '["action",0,"high"]', update = '["update",1,"high"]';
const { historyInsight } = createSessionInsights(key => key);

// Real disposable Codex index and board commands. The two host adapters see
// the same conversation. The old MiniMax grant must never receive excerpts.
async function fixture(t, standalone, mode = "apply", options = {}, dailyAiCallLimit = 150) {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.UTC(2026, 11, 31) });
  const home = fs.mkdtempSync(join(tmpdir(), "sk-automation-"));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = join(home, ".dsh");
  const store = createStore(standalone ? { dataDir: home } : { dshHome: process.env.DSH_HOME });
  const state = createEmptyState();
  Object.assign(state.settings, { autoScan: false, aiEnabled: true, dailyAiCallLimit });
  store.saveState(state);
  const source = toolFixture(home, "codex");
  const calls = [], reads = [];
  const mock = { route, turns: [original], answer: () => create };
  const intakeModel = {
    route: async () => mock.route,
    async classify(facts, grant, signal, verify, excerpt) {
      verify();
      calls.push({ input: excerpt ?? facts, provider: grant.provider, model: grant.model, signal });
      return mock.answer();
    },
  };
  const llm = {
    listProviders: () => [{ id: route.provider }],
    async *stream({ messages, provider, model, signal }) {
      calls.push({ input: messages[0].content[0].text, provider, model, signal });
      yield { type: "text-delta", text: await mock.answer() };
      yield { type: "finish", reason: { kind: "stop" }, usage: { totalTokens: 8 } };
    },
  };
  const ctx = { logger: { info() {}, warn() {} }, get: key =>
    key === "llm" ? llm : key === "agentDefaultModel" ? { currentSelection: () => mock.route } : undefined };
  const runtime = standalone ? { kind: "standalone", dataDir: home, intakeModel } : undefined;
  const service = createKanbanService({ runtime, ctx,
    localPreview: input => readLocalIndex(input, { home, env: {} }),
    async transcriptRead({ turnRequest }) {
      reads.push(turnRequest.history);
      const revision = createHash("sha256").update(JSON.stringify(mock.turns)).digest("hex");
      return { revision, insight: historyInsight(mock.turns, turnRequest.row.title) };
    },
  });
  t.after(() => {
    service.stop();
    source.db.close();
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const current = async () => (await request(service, "/state")).data;
  async function run(op, payload, expected = 200) {
    const { status, data } = await request(service, "/command", { op, payload });
    assert.equal(status, expected, op + " " + JSON.stringify(data));
    return data.data;
  }
  const { storage, intakeWatch } = await current();
  const configure = (tools, expectedRevision, automation, status) => run("intake.watch",
    { tools, expectedRevision, instanceId: storage.instanceId, automation }, status);
  const { revision } = await configure(["codex"], intakeWatch.revision, { mode, ...route, ...options });
  const check = () => run("intake.check", { expectedRevision: revision });
  assert.equal((await check()).pending, 1);
  assert.equal(reads.length, 0, "the initial scan must not inspect old exchanges");
  async function advance(turns = [original]) {
    mock.turns = turns;
    t.mock.timers.tick(1000);
    source.db.prepare("UPDATE threads SET updated_at_ms=?").run(Date.now());
    await check();
  }
  async function wait(predicate) {
    const deadline = performance.now() + 5000;
    for (;;) {
      const data = await current();
      const { stats } = data.intakeWatch;
      if (predicate(stats, data)) return data;
      assert.ok(performance.now() < deadline, JSON.stringify({ stats, calls: calls.length, reads }));
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }
  return { current, run, check, advance, calls, reads, mock, wait, configure, revision,
    pending: async () => (await run("intake.discover", { watch: true })).rows,
    disk: () => fs.readFileSync(join(store.dir, "intake-watch.json"), "utf8") };
}

test("removing the cross-tool cap allows a thirteenth item but respects the DSH shared budget", async t => {
  const f = await fixture(t, false, "suggest", { dailyLimit: 0, evidenceMode: "excerpts" }, 13);
  for (let n = 1; n <= 13; n++) {
    await f.advance([{ ...original, reply: "已检查恢复场景第" + n + "组" }]);
    await f.wait(stats => stats.today === n && !stats.processing);
  }
  await f.advance();
  const data = await f.current();
  assert.equal(f.calls.length, 13);
  assert.equal(data.intakeWatch.stats.today, 13);
  assert.equal(data.intakeWatch.stats.queued, 1);
  assert.equal(data.intakeWatch.paused, true);
  assert.equal(data.intakeWatch.aiRemaining, 0);
});

for (const standalone of [false, true]) {
  const host = standalone ? "MiniMax" : "DSH";
  test(host + " sends the current multi-turn goal only after an explicit adaptive excerpt grant", async t => {
    const f = await fixture(t, standalone, "apply", { dailyLimit: 0, evidenceMode: "excerpts" });
    await f.run("task.create", { title, notes: "Private existing notes", progress: 25 });
    f.mock.answer = () => update;
    await f.advance([original, ...Array.from({ length: 7 }, (_, i) =>
      ({ request: "继续", reply: "已验证离线结算恢复场景第" + (i + 1) + "组" })), continued]);
    const next = await f.wait(stats => stats.today && !stats.processing);
    const { input } = f.calls[0];
    assert.equal(typeof input, "string");
    const data = JSON.parse(input.split("\n").at(-1));
    assert.ok(data.turns.length > 4);
    assert.equal(data.turns[0][1], original.request);
    assert.equal(data.turns.at(-1)[2], continued.reply);
    assert.equal(data.cards[0][1], title);
    assert.equal(data.cards[0][4], 25);
    assert.doesNotMatch(input, /Private existing notes|codex/);
    assert.doesNotMatch(f.disk(), /结算|继续|Payments/);
    assert.equal(next.intakeWatch.stats.limit, 0);
    assert.equal(next.intakeWatch.paused, false);
    assert.equal(next.tasks.length, 1);
    assert.equal(next.tasks[0].progress, 25);
    assert.equal(next.tasks[0].notes, "Private existing notes\n\n" + continued.reply);
  });

  test(host + " older grants retain their outbound limits even if the daily cap changes", async t => {
    const f = await fixture(t, standalone, "suggest", { dailyLimit: 75 });
    await f.advance([original, ...Array.from({ length: 8 }, (_, i) =>
      ({ request: "继续", reply: "离线结算测试用例第" + (i + 1) + "组已验证" })), continued]);
    await f.wait(stats => stats.today && !stats.processing);
    const { input } = f.calls[0];
    if (standalone) assert.doesNotMatch(JSON.stringify(input), /离线|继续|Payments/);
    else assert.equal(JSON.parse(input.split("\n").at(-1)).turns.length, 4);
  });

  test(host + " creates once from a substantive request and appends a continuation to that same card", async t => {
    const f = await fixture(t, standalone);
    await f.advance();
    const first = await f.wait(stats => stats.today && !stats.processing);
    assert.equal(first.intakeWatch.stats.created, 1, JSON.stringify(first.intakeWatch));
    assert.equal(first.tasks.length, 1);
    const [task] = first.tasks;
    assert.equal(task.title, title);
    assert.equal(task.notes, original.reply);
    assert.equal(first.intakeWatch.pending, 0);
    await f.check();
    assert.equal(f.calls.length, 1);
    f.mock.answer = () => update;
    await f.advance([original, continued]);
    const next = await f.wait(stats => stats.today === 2 && !stats.processing);
    assert.equal(next.intakeWatch.stats.updated, 1, JSON.stringify(next.intakeWatch));
    assert.deepEqual(next.intakeWatch.recent.map(entry => entry.applied), ["updated", "created"]);
    assert.ok(next.intakeWatch.recent.every(entry => entry.task.id === task.id));
    assert.ok(!f.disk().includes(title));
    assert.equal(next.tasks.length, 1);
    assert.equal(next.tasks[0].id, task.id);
    assert.equal(next.tasks[0].notes, original.reply + "\n\n" + continued.reply);
    assert.equal(next.tasks[0].status, task.status);
    assert.equal(next.tasks[0].progress, task.progress);
    assert.equal(next.intakeWatch.pending, 0);
    assert.equal(f.calls.length, 2);
    assert.deepEqual(f.reads, [true, true, true, true]);
    const { input, provider, model } = f.calls[1];
    assert.deepEqual({ provider, model }, route);
    if (standalone) {
      assert.equal(input.rounds, 2);
      assert.ok(input.safeUpdate && input.linked);
      assert.doesNotMatch(JSON.stringify(input), /继续|结算|Payments|codex/);
    } else {
      assert.match(input, /请修复离线结算崩溃/);
      assert.match(input, /继续/);
      assert.match(input, /已补充离线结算测试/);
      assert.equal(next.usage.budgetUsed, 2);
    }
    assert.doesNotMatch(f.disk(), /结算|继续|Payments/);
  });

  test(host + " keeps suggestions manual, and a changed earlier request invalidates the suggested update", async t => {
    const f = await fixture(t, standalone, "suggest");
    await f.run("task.create", { title, notes: "Private existing notes", progress: 25 });
    f.mock.answer = () => update;
    await f.advance([original, continued]);
    const next = await f.wait(stats => stats.today && !stats.processing);
    assert.equal(next.intakeWatch.stats.update, 1);
    assert.equal(next.intakeWatch.stats.updated, 0);
    assert.equal(next.tasks[0].notes, "Private existing notes");
    assert.equal(next.tasks[0].progress, 25);
    const [candidate] = await f.pending();
    assert.equal(candidate.automatic.kind, "update");
    assert.equal(candidate.automatic.target.id, next.tasks[0].id);
    assert.doesNotMatch(JSON.stringify(f.calls), /Private existing notes/);
    f.mock.turns = [{ ...original, request: "请检查退款流程" }, continued];
    await f.run("transcript.preview", { intake: true, manual: false, history: true, token: candidate.token }, 409);
    assert.equal(f.calls.length, 1);
    assert.equal((await f.current()).intakeWatch.pending, 1);
  });

  test(host + " appends only new evidence to an existing manual card and leaves user fields untouched", async t => {
    const f = await fixture(t, standalone);
    await f.run("task.create", { title, notes: "Owner notes", status: "in_progress", progress: 25 });
    const [originalCard] = (await f.current()).tasks;
    f.mock.answer = () => update;
    await f.advance([original, continued]);
    const data = await f.wait(stats => stats.today && !stats.processing);
    assert.equal(data.intakeWatch.stats.updated, 1);
    assert.equal(data.tasks.length, 1);
    const [card] = data.tasks;
    assert.equal(card.id, originalCard.id);
    assert.equal(card.notes, "Owner notes\n\n" + continued.reply);
    assert.equal(card.progress, 25);
    assert.equal(card.status, "in_progress");
    assert.doesNotMatch(JSON.stringify(f.calls), /Owner notes/);
    // The local index may advance without a substantive new result.
    await f.advance([original, continued]);
    const repeat = await f.wait(stats => stats.today === 2 && !stats.processing);
    assert.equal(repeat.intakeWatch.stats.updated, 1);
    assert.deepEqual(repeat.tasks[0], card);
    assert.equal((await f.pending())[0].owner.id, card.id);
  });

  test(host + " holds weak, ambiguous and incomplete evidence for review without repeated charges", async t => {
    const f = await fixture(t, standalone);
    f.mock.answer = () => '["action",0,"low"]';
    await f.advance();
    const first = await f.wait(stats => stats.today === 1 && !stats.processing);
    assert.equal(first.intakeWatch.pending, 1);
    assert.equal(first.tasks.length, 0);
    await f.check();
    assert.equal(f.calls.length, 1);
    f.mock.answer = () => create;
    await f.advance([{ ...original, request: "如何修复离线结算崩溃？" }, continued]);
    const second = await f.wait(stats => stats.today === 2 && !stats.processing);
    assert.equal(second.intakeWatch.pending, 1);
    assert.equal(second.tasks.length, 0, "a model's high confidence cannot turn a question into an instruction");
    await f.advance([continued]);
    const third = await f.wait(stats => stats.today === 3 && !stats.processing);
    assert.equal(third.intakeWatch.stats.review, 1);
    assert.equal(third.tasks.length, 0);
    assert.equal(f.calls.length, 2, "a bare continuation cannot be classified from the title");
  });

  test(host + " does not send or write from a restricted exchange even if the veto line was redacted", async t => {
    const f = await fixture(t, standalone, "apply", { evidenceMode: "excerpts", dailyLimit: 0 });
    const restrictions = ["如果还没修好，先不要建卡", "Do not send to AI. API key: dummy-value"];
    for (const [i, restriction] of restrictions.entries()) {
      await f.advance([{ ...original, request: original.request + "\n" + restriction }, continued]);
      const data = await f.wait(stats => stats.today === i + 1 && !stats.processing);
      assert.equal(data.intakeWatch.stats.review, 1);
      assert.equal(data.tasks.length, 0);
      assert.equal(f.calls.length, 0);
      assert.doesNotMatch(f.disk(), /不要建卡|dummy-value|结算/);
    }
  });

  test(host + " holds a new task if any earlier turn changes while awaiting the model", async t => {
    const f = await fixture(t, standalone);
    f.mock.answer = () => {
      f.mock.turns = [{ ...original, reply: "此前的情况有变化" }, continued];
      return create;
    };
    await f.advance([original, continued]);
    const current = await f.wait(stats => stats.today && !stats.processing);
    assert.equal(current.tasks.length, 0);
    assert.equal(current.intakeWatch.stats.review, 1);
    assert.deepEqual(f.reads, [true, true]);
    assert.equal((await f.pending())[0].automatic.kind, "review");
  });

  test(host + " cancels model work on withdrawal even if the provider still responds", async t => {
    const f = await fixture(t, standalone);
    const gate = Promise.withResolvers();
    f.mock.answer = () => gate.promise;
    await f.advance();
    await f.wait(() => f.calls.length === 1);
    const disabled = await f.configure([], f.revision);
    assert.equal(disabled.enabled, false);
    assert.ok(f.calls[0].signal.aborted);
    gate.resolve(create);
    await new Promise(setImmediate);
    const current = await f.current();
    assert.equal(current.tasks.length, 0);
    assert.equal(current.intakeWatch.automation, null);
    assert.equal(current.intakeWatch.pending, 0);
    assert.equal(f.reads.length, 1);
    assert.doesNotMatch(f.disk(), /fixture|automation|decision/);
  });

  test(host + " rejects a changed route before a read and again before saving", async t => {
    const f = await fixture(t, standalone);
    const other = { ...route, model: "other" };
    f.mock.route = other;
    await f.advance();
    await new Promise(setImmediate);
    assert.equal(f.calls.length, 0);
    assert.equal(f.reads.length, 0);
    assert.equal((await f.current()).intakeWatch.stats.today, 0);
    f.mock.route = route;
    f.mock.answer = () => {
      f.mock.route = other;
      return create;
    };
    await f.check();
    await f.wait(() => f.calls.length === 1);
    await new Promise(setImmediate);
    const data = await f.current();
    assert.equal(data.tasks.length, 0);
    assert.equal(data.intakeWatch.pending, 1);
    assert.equal(data.intakeWatch.stats.today, 1);
    assert.equal(f.calls[0].model, route.model);
  });
}
