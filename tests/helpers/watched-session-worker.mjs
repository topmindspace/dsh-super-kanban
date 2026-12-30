// Run the real read worker. Only directory notifications are simulated:
// like a Windows handle, this watch has no automatic close on deletion.
import fs from "node:fs";
import { EventEmitter } from "node:events";
import { workerData } from "node:worker_threads";

fs.watch = () => {
  Atomics.add(workerData.counts, 0, 1);
  const watcher = new EventEmitter();
  watcher.close = () => Atomics.add(workerData.counts, 1, 1);
  return watcher;
};
await import("../../server/session-reads.mjs");
