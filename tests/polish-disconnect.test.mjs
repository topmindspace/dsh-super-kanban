import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { setImmediate as turn } from "node:timers/promises";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

// Real HTTP disconnects and an offline, manually settled DSH provider.
async function fixture(t, { ignoreAbort = false } = {}) {
  const released = Promise.withResolvers(), entered = Promise.withResolvers();
  const disconnected = Promise.withResolvers(), handled = Promise.withResolvers();
  let service, providerSignal, streams = 0;
  const ctx = {
    logger: { info() {}, warn() {} },
    get(name) {
      if (name === "agentDefaultModel") return { currentSelection: () => ({ provider: "local-fake", model: "polish-fixture" }) };
      if (name === "llm") return {
        listProviders: () => [{ id: "local-fake" }],
        async *stream({ signal }) {
          streams++;
          providerSignal = signal;
          const cancelled = Promise.withResolvers();
          const abort = () => cancelled.resolve();
          signal.addEventListener("abort", abort, { once: true });
          try {
            yield { type: "usage", usage: { inputTokens: 7, outputTokens: 1, totalTokens: 8 } };
            entered.resolve(); // the consumer received the first real accounting event
            await (ignoreAbort ? released.promise : Promise.race([released.promise, cancelled.promise]));
            if (signal.aborted && !ignoreAbort) return;
            yield { type: "text-delta", text: "Synthetic finished polish." };
            yield { type: "finish", reason: { kind: "stop" }, usage: { totalTokens: 12 } };
          } finally { signal.removeEventListener("abort", abort); }
        },
      };
    },
  };
  const board = cardFixture({ createStore, createEmptyState, createKanbanService: () => (service = createKanbanService({ ctx })) },
    1, state => Object.assign(state.settings, { autoScan: false, aiEnabled: true, aiProvider: "local-fake", aiModel: "polish-fixture" }));
  const server = createServer(async (req, res) => {
    res.once("close", () => { if (!res.writableEnded) disconnected.resolve(); });
    try { await service.handle(req, res, { route: "/command", url: new URL("/command", "http://fixture.invalid"), method: "POST" }); }
    finally { handled.resolve(); }
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => {
    released.resolve();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    board.dispose();
  });
  const polish = (signal, cancelToken) => fetch("http://127.0.0.1:" + server.address().port + "/command", {
    method: "POST", headers: { "Content-Type": "application/json" }, signal,
    body: JSON.stringify({ op: "task.polishPrompt", payload: { prompt: "Synthetic draft.", cancelToken } }),
  });
  const cancel = cancelToken => board.command("task.cancelPolish", { cancelToken });
  return { board, service, entered, released, disconnected, handled, polish, cancel, signal: () => providerSignal, streams: () => streams };
}

for (const ignoreAbort of [false, true]) {
  test("discard reaches only the matching polish with its HTTP response still open; provider cooperates=" + !ignoreAbort,
    { timeout: 7000 }, async t => {
      const f = await fixture(t, { ignoreAbort });
      const first = randomUUID(), second = randomUUID();
      const pending = f.polish(undefined, first);
      await f.entered.promise;
      assert.equal((await f.polish(undefined, first)).status, 409);
      assert.equal((await f.board.command("task.cancelPolish", { cancelToken: first, id: "card-0" })).status, 400);
      assert.deepEqual((await f.cancel(randomUUID())).data.data, { cancelled: false });
      assert.equal(f.signal().aborted, false);
      assert.deepEqual((await f.cancel(first)).data.data, { cancelled: true });
      assert.equal(f.signal().aborted, true);
      const response = await pending;
      assert.equal(response.status, 409);
      assert.equal((await response.json()).ok, false);
      assert.equal((await f.polish(undefined, first)).status, 409, "no second dispatch on replay");
      assert.equal(f.streams(), 1);
      const { budgetUsed, attempts, tokens, calls } = f.board.disk().usage;
      assert.deepEqual({ budgetUsed, attempts, tokens, calls }, { budgetUsed: 1, attempts: 1, tokens: 8, calls: 0 });

      const next = f.board.command("task.polishPrompt", { prompt: "New draft", cancelToken: second });
      await turn();
      assert.equal(f.streams(), 2);
      assert.deepEqual((await f.cancel(first)).data.data, { cancelled: false });
      assert.equal(f.signal().aborted, false);
      f.released.resolve();
      assert.deepEqual((await next).data.data, { prompt: "Synthetic finished polish.", polished: true });
      assert.equal((await f.polish(undefined, second)).status, 409);
      const disk = f.board.disk();
      assert.deepEqual([disk.usage.budgetUsed, disk.usage.attempts, disk.usage.tokens, disk.usage.calls], [2, 2, 20, 1]);
      for (const token of [first, second]) assert.ok(!JSON.stringify([disk, await f.board.board()]).includes(token));
    });
}

test("transport close and repeated explicit discard settle the same charge once", { timeout: 7000 }, async t => {
  const f = await fixture(t, { ignoreAbort: true });
  const controller = new AbortController(), token = randomUUID();
  const pending = f.polish(controller.signal, token).catch(error => error.name);
  await f.entered.promise;
  assert.deepEqual((await f.cancel(token)).data.data, { cancelled: true });
  controller.abort();
  assert.equal(await pending, "AbortError");
  assert.deepEqual((await f.cancel(token)).data.data, { cancelled: false });
  await f.handled.promise;
  assert.equal((await f.polish(undefined, token)).status, 409);
  assert.equal(f.streams(), 1);
  const { budgetUsed, attempts, tokens, calls } = f.board.disk().usage;
  assert.deepEqual({ budgetUsed, attempts, tokens, calls }, { budgetUsed: 1, attempts: 1, tokens: 8, calls: 0 });
});

test("early discard fences a delayed polish before reserving quota and validates tokens on both commands", async t => {
  const f = await fixture(t);
  f.released.resolve();
  const before = f.board.disk(), token = randomUUID();
  assert.equal((await f.cancel()).status, 400);
  const wrongVersion = token.slice(0, 14) + "1" + token.slice(15);
  for (const bad of [null, false, 1, {}, [token], "", "draft", wrongVersion, token + " "]) {
    assert.equal((await f.cancel(bad)).status, 400);
    assert.equal((await f.polish(undefined, bad)).status, 400);
  }
  assert.deepEqual((await f.cancel(token)).data.data, { cancelled: false });
  assert.equal((await f.polish(undefined, token)).status, 409);
  assert.equal((await f.polish(undefined, token)).status, 409);
  assert.equal(f.streams(), 0);
  assert.deepEqual(f.board.disk(), before);
  assert.equal((await f.polish(undefined, randomUUID())).status, 200);
});

test("a separate cancellation cannot stop a legacy polish without a token", { timeout: 7000 }, async t => {
  const f = await fixture(t);
  const pending = f.polish();
  await f.entered.promise;
  assert.deepEqual((await f.cancel(randomUUID())).data.data, { cancelled: false });
  assert.equal(f.signal().aborted, false);
  f.released.resolve();
  assert.equal((await pending).status, 200);
});

for (const ignoreAbort of [false, true]) {
  test("closing the polish HTTP connection aborts generation/accounting and frees scans; provider cooperates=" + !ignoreAbort,
    { timeout: 7000 }, async t => {
      const f = await fixture(t, { ignoreAbort });
      const controller = new AbortController();
      const cancelled = f.polish(controller.signal).catch(error => error.name);
      await f.entered.promise;
      assert.equal((await f.board.command("scan.start", {})).status, 409, "the active polish still owns the AI mutex");
      controller.abort();
      assert.equal(await cancelled, "AbortError");
      await f.disconnected.promise;
      await turn();
      assert.equal(f.signal().aborted, true, "real socket close reached the native provider");
      await f.handled.promise;
      const account = () => {
        const { budgetUsed, attempts, tokens, calls } = f.board.disk().usage;
        return { budgetUsed, attempts, tokens, calls };
      };
      assert.deepEqual(account(), { budgetUsed: 1, attempts: 1, tokens: 8, calls: 0 });
      // An uncooperative SDK may still return later; the board need not wait,
      // and neither that answer nor its late usage belongs to a new request.
      assert.equal((await f.board.command("scan.start", {})).status, 200);
      f.released.resolve();
      for (const deadline = performance.now() + 4000; (await f.board.board()).data.scan.state === "running";) {
        assert.ok(performance.now() < deadline); await turn();
      }
      assert.deepEqual(account(), { budgetUsed: 1, attempts: 1, tokens: 8, calls: 0 });
    });
}

test("a dead polish client never dispatches, while a live client gets its complete result", { timeout: 7000 }, async t => {
  const f = await fixture(t);
  const body = JSON.stringify({ op: "task.polishPrompt", payload: { prompt: "Already discarded." } });
  const req = Object.assign(Readable.from([body]), { headers: { "content-type": "application/json" } });
  const res = Object.assign(new EventEmitter(), { destroyed: true, writeHead() {}, end() {} });
  f.released.resolve();
  await f.service.handle(req, res, { route: "/command", url: new URL("/command", "http://fixture.invalid"), method: "POST" });
  assert.equal(f.streams(), 0, "a response that closed while the body was parsed reserves and sends nothing");
  assert.equal((await f.board.board()).data.usage.budgetUsed, 0);

  const response = await f.polish();
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, { prompt: "Synthetic finished polish.", polished: true });
  await f.handled.promise;
  const { budgetUsed, attempts, tokens, calls } = f.board.disk().usage;
  assert.deepEqual({ budgetUsed, attempts, tokens, calls }, { budgetUsed: 1, attempts: 1, tokens: 12, calls: 1 });
});
