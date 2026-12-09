// Real /command round trips against a synthetic DSH_HOME, never a live board.
// Run here or give an extracted baseline tree as the first argument:
// node scripts/bench-single-card.mjs [source-root] [cards=1000] [samples=40]
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { cardFixture } from "../tests/helpers/card-write-fixture.mjs";

const root = path.resolve(process.argv[2] || fileURLToPath(new URL("../", import.meta.url)));
const count = Number(process.argv[3] || 1000);
const samples = Number(process.argv[4] || 40);
assert.ok(Number.isSafeInteger(count) && count > 1 && Number.isSafeInteger(samples) && samples >= 10);
const load = name => import(pathToFileURL(path.join(root, "server", name)));
const api = { ...await load("store.mjs"), ...await load("service.mjs") };
const target = "card-" + Math.floor(count / 2);
const fixture = cardFixture(api, count);
const warmup = 10;
const rows = [];
// Count only time inside the native clone, full-board stringify and temp-file
// write/rename. Residual includes truncation, dispatch, allocations, and GC.
let row;
const restore = [];
function timeCall(object, name, key, shouldCount = () => true) {
  const original = object[name];
  object[name] = function (...args) {
    if (!row || !shouldCount(...args)) return original.apply(this, args);
    const start = performance.now();
    try { return original.apply(this, args); } finally { row[key] += performance.now() - start; }
  };
  restore.push(() => { object[name] = original; });
}
try {
  timeCall(globalThis, "structuredClone", "clone");
  timeCall(JSON, "stringify", "serialize", state => Array.isArray(state?.tasks) && state?.settings);
  timeCall(fs, "writeFileSync", "writeRename", file => typeof file === "string" && file.startsWith(fixture.stateFile + "."));
  timeCall(fs, "renameSync", "writeRename", (_, to) => to === fixture.stateFile);
  for (let i = 0; i < warmup + samples; i++) {
    row = { total: 0, clone: 0, serialize: 0, writeRename: 0, remainder: 0 };
    const start = performance.now();
    const { status, data } = await fixture.command("task.toggleSubtask", { id: target, subtaskId: target + "-s0" });
    row.total = performance.now() - start;
    assert.equal(status, 200);
    assert.equal(data.data.subtasks[0].done, i % 2 === 0);
    row.remainder = row.total - row.clone - row.serialize - row.writeRename;
    if (i >= warmup) rows.push(row);
    row = undefined;
  }
  const result = { node: process.version, cards: count, bytes: fs.statSync(fixture.stateFile).size, warmup, samples, ms: {} };
  for (const key of Object.keys(rows[0])) {
    const sorted = rows.map(item => item[key]).sort((a, b) => a - b);
    const pct = p => +sorted[Math.ceil(sorted.length * p) - 1].toFixed(3);
    result.ms[key] = { p50: pct(0.5), p95: pct(0.95) };
  }
  process.stdout.write(JSON.stringify(result) + "\n");
} finally {
  row = undefined;
  for (const reset of restore) reset();
  fixture.dispose();
}
