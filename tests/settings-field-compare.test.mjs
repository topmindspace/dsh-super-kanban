import assert from "node:assert/strict";
import test from "node:test";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

test("settings form compares just the touched scalars and whole patches commit or reject together", async t => {
  const f = cardFixture({ createKanbanService, createEmptyState, createStore }, 0);
  t.after(f.dispose);
  const write = payload => f.command("settings.update", payload);
  const { initialDays, dailyAiCallLimit } = f.disk().settings;
  await write({ patch: { dailyAiCallLimit: 25 } }); // legacy tab deliberately lowered the cap
  const before = f.disk();
  const patch = { dailyAiCallLimit: 500, initialDays: 30 }, expectedFields = { dailyAiCallLimit, initialDays };
  const r = await write({ patch, expectedFields, workspaceChanges: [{ id: "ws-test", excluded: true }] });
  assert.equal(r.status, 409); assert.equal(r.data.error, "revision-conflict"); assert.deepEqual(f.disk(), before);
  assert.equal((await write({ patch: { initialDays: 30 }, expectedFields: { initialDays } })).status, 200);
  assert.equal(f.disk().settings.dailyAiCallLimit, 25);
  assert.equal((await write({ patch, expectedFields: { dailyAiCallLimit: 25, initialDays } })).status, 200,
    "already converged fields do not block an explicit reviewed change");
  assert.equal(f.disk().settings.dailyAiCallLimit, 500);
});

test("invalid settings preconditions are rejected rather than silently applying an unguarded change", async t => {
  const f = cardFixture({ createKanbanService, createEmptyState, createStore }, 0);
  t.after(f.dispose);
  const baseline = f.disk();
  for (const expectedFields of [null, {}, [], { initialDays: "14" }, { initialDays: false }, { wrong: 5 }]) {
    const r = await f.command("settings.update", { patch: { initialDays: 5 }, expectedFields });
    assert.equal(r.status, 400);
  }
  assert.deepEqual(f.disk(), baseline);
  const s = f.disk().settings;
  assert.equal((await f.command("settings.update", { patch: { maxAiCallsPerScan: 35 },
    expectedFields: { maxAiCallsPerScan: s.maxAiCallsPerScan } })).status, 200);
  assert.equal(f.disk().settings.aiBudgetMode, s.aiBudgetMode, "guarded settings do not imply a legacy budget mode switch");
});
