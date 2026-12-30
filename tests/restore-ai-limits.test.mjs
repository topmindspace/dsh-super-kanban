import test from "node:test";
import { board } from "./helpers/package-fixture.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const ok = r => (assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 300)), r.data.data);

for (const [name, current, incoming, expected] of [
  ["fixed local allowance and a higher automatic backup", ["fixed", 5, 10], ["auto", 40, 150], ["fixed", 5, 10]],
  ["lower limits set in the backup", ["auto", 40, 150], ["fixed", 8, 20], ["fixed", 8, 20]],
  ["independent limits from two fixed policies", ["fixed", 6, 50], ["fixed", 10, 25], ["fixed", 6, 25]],
  ["two automatic policies remain automatic", ["auto", 6, 10], ["auto", 10, 40], ["auto", 10, 10]],
]) {
  test("restore respects AI spending consent: " + name, async t => {
    const configure = (s, [aiBudgetMode, maxAiCallsPerScan, dailyAiCallLimit]) =>
      Object.assign(s, { aiEnabled: true, aiBudgetMode, maxAiCallsPerScan, dailyAiCallLimit });
    const f = cardFixture({ createStore, createEmptyState, createKanbanService }, 0, s => {
      configure(s.settings, current); s.usage.budgetUsed = current[2];
    });
    t.after(f.dispose);
    const original = fs.readFileSync(f.stateFile);
    const backup = { state: f.disk() };
    configure(backup.state.settings, incoming);
    backup.state.usage.budgetUsed = 0;
    const preview = ok(await f.command("backup.preview", { backup }));
    assert.deepEqual(fs.readFileSync(f.stateFile), original);
    ok(await f.command("backup.restore", { backup, ...preview }));
    const { settings, usage } = f.disk();
    assert.deepEqual([settings.aiBudgetMode, settings.maxAiCallsPerScan, settings.dailyAiCallLimit], expected);
    assert.equal(settings.aiEnabled, true, "the already approved route remains usable");
    assert.equal(usage.budgetUsed, current[2], "restoring never grants fresh daily units");
  });
}

for (const [oldDays, days, oldInterval, interval] of [[30, 3, 60, 300], [3, 30, 300, 60]]) {
  test("full packages and restore points use the narrower limits from either side: " + days, async t => {
    const f = board(t, "dsh");
    const configure = (initialDays, scanIntervalSeconds, maxTasksPerSession) =>
      f.cmd("settings.update", { patch: { initialDays, scanIntervalSeconds, maxTasksPerSession } });
    await configure(oldDays, oldInterval, 5);
    const pack = await f.pack("full");
    await f.restore(pack, await f.preview(pack));
    const [point] = await f.cmd("backup.points", {});
    for (const input of ["point", "full"]) {
      await configure(days, interval, 1);
      const payload = { restorePointId: point.id };
      const preview = input === "point" ? await f.cmd("backup.preview", payload) : await f.preview(pack);
      if (input === "point") await f.cmd("backup.restore", { ...payload, ...preview });
      else await f.restore(pack, preview);
      for (const policy of [(await f.call("/state")).settings, preview.consent]) {
        assert.deepEqual([policy.initialDays, policy.scanIntervalSeconds, policy.maxTasksPerSession], [3, 300, 1]);
      }
    }
  });
}
