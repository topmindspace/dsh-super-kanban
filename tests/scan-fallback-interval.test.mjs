import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as turn } from "node:timers/promises";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

function fixture(t, discover) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: Date.now() });
  let starts = 0;
  const f = cardFixture({ createStore, createEmptyState, createKanbanService: options =>
    createKanbanService({ ...options, makeScanReadLane: () => ({
      async read({ kind }) { assert.equal(kind, "discover"); starts++; return discover(); }, stop() {},
    }) }) }, 0, state => Object.assign(state.settings, { autoScan: true, scanIntervalSeconds: 120 }));
  t.after(f.dispose);
  async function idle() {
    for (let i = 0; i < 100; i++) {
      await turn();
      const board = (await f.board()).data;
      if (board.scan.state !== "running") return board;
    }
    assert.fail("scan did not settle");
  }
  return { ...f, idle, starts: () => starts };
}

test("a slow failed global scan waits a full interval from settlement; clicking Scan still starts immediately", async t => {
  const gate = Promise.withResolvers();
  const f = fixture(t, () => gate.promise);
  t.mock.timers.tick(3000); await turn();
  assert.equal(f.starts(), 1);
  t.mock.timers.tick(180_000); // Longer than the configured scan interval, still running.
  gate.reject(new Error("synthetic session directory unavailable"));
  const failed = await f.idle();
  assert.equal(failed.scan.state, "error");
  assert.equal(failed.scan.trigger, "automatic");
  assert.equal(failed.settings.lastScanAt, null, "a failure is not a successful scan");
  t.mock.timers.tick(5_000); await f.idle();
  t.mock.timers.tick(110_000); await f.idle();
  assert.equal(f.starts(), 1, "five-second housekeeping cannot retry a failed scan early");
  t.mock.timers.tick(10_000); await f.idle();
  assert.equal(f.starts(), 2, "the automatic retry remains enabled after the configured interval");
  assert.equal((await f.command("scan.start")).status, 200);
  await f.idle();
  assert.equal(f.starts(), 3, "an explicit retry bypasses the automatic cooldown");
});

test("a global scan cancelled before boot is not relaunched by the boot or five-second timer", async t => {
  const f = fixture(t, () => { throw new Error("unexpected early directory access"); });
  assert.equal((await f.command("scan.start")).status, 200);
  assert.equal((await f.command("scan.cancel")).status, 200);
  const cancelled = (await f.idle()).scan;
  assert.equal(cancelled.resultKind, "cancelled");
  assert.equal(cancelled.trigger, "manual");
  t.mock.timers.tick(3000); await f.idle();
  assert.equal(f.starts(), 0, "the boot timeout must not undo cancellation");
  t.mock.timers.tick(5000); await f.idle();
  assert.equal(f.starts(), 0);
  t.mock.timers.tick(120_000); await f.idle();
  assert.equal(f.starts(), 1, "cancelling a scan does not turn off auto scan");
});
