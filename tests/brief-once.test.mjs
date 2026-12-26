import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createBriefSchedule } from "../server/brief-schedule.mjs";
import { createStore, createEmptyState } from "../server/store.mjs";

const cmd = path => spawnSync(process.execPath, [fileURLToPath(new URL("../server/brief-once.mjs", import.meta.url)), path],
  { encoding: "utf8", timeout: 5000 });

for (const host of ["standalone", "dsh"]) test(host + " scheduler runs out of process, without revealing titles or modifying the board", t => {
  const home = fs.mkdtempSync(join(tmpdir(), "sk-once-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const store = createStore(host === "standalone" ? { dataDir: home } : { dshHome: home });
  const state = createEmptyState();
  const task = { id: "t_synthetic", title: "Hidden example", status: "blocked", createdAt: new Date().toISOString() };
  store.saveState({ ...state, tasks: [task] });
  const file = join(store.dir, "brief-schedule.json");
  const original = fs.readFileSync(store.stateFile);
  assert.equal(cmd(store.dir).stderr.trim().split('\n')[0], "disabled");
  assert.equal(fs.existsSync(file), false);
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const setup = createBriefSchedule(store, { now: () => yesterday.getTime() });
  setup.command({ op: "set", enabled: true, includeTitles: true, time: "00:00", expectedRevision: "initial" });
  setup.stop();
  const result = cmd(store.dir);
  assert.equal(result.status, 0);
  assert.equal(result.stderr.trim().split('\n')[0], "generated");
  assert.doesNotMatch(result.stdout + result.stderr, /Hidden example/);
  const saved = fs.readFileSync(file, "utf8");
  assert.equal(JSON.parse(saved).history.length, 2);
  assert.equal(cmd(store.dir).stderr.trim().split('\n')[0], "current");
  assert.equal(fs.readFileSync(file, "utf8"), saved);
  assert.deepEqual(fs.readFileSync(store.stateFile), original);
  assert.equal(cmd(home).status, 1);
});
