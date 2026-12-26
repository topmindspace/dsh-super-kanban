// Isolated real-service fixture shared by single-card tests and the opt-in benchmark.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";

const stamp = "2026-01-02T00:00:00.000Z";

function sampleCard(i) {
  const id = "card-" + i;
  const rows = (count, build) => Array.from({ length: count }, (_, n) => build(n));
  return {
    id, title: "Planning note " + i, createdAt: stamp, updatedAt: stamp,
    status: "in_progress", priority: "normal", origin: "manual", notes: "Test fixture. ".repeat(16),
    goal: { text: "Complete the work and review the outcome.", status: "active", source: "task" },
    tags: ["planning", "test"], primarySessionId: "session-" + i,
    sessions: [{ id: "session-" + i, title: "Synthetic session " + i }],
    history: rows(8, n => ({ kind: "edit", by: "user", at: stamp, note: "Synthetic history entry " + n })),
    subtasks: rows(6, n => ({ id: id + "-s" + n, text: "Synthetic checklist item " + n, source: "manual", done: false })),
    evidence: rows(6, n => ({ id: id + "-e" + n, kind: "artifact", text: "Synthetic evidence " + n, quote: "Bounded synthetic excerpt. ".repeat(5) })),
  };
}

export async function request(service, route, data, headers = {}) {
  const req = new EventEmitter();
  req.headers = { "content-type": "application/json", ...headers };
  const res = {
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(body) { this.body = body; },
  };
  const url = new URL(route, "http://board.invalid");
  const result = service.handle(req, res, { route: url.pathname, url, method: data ? "POST" : "GET" });
  if (data) {
    req.emit("data", Buffer.from(JSON.stringify(data)));
    req.emit("end");
  }
  await result;
  return { status: res.status, data: JSON.parse(res.body) };
}

export function cardFixture({ createStore, createEmptyState, createKanbanService }, count = 4, prepare) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kanban-card-write-"));
  const oldHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const stateFile = path.join(home, "storages", "super-kanban", "state.json");
  const ctx = { logger: { info() {}, warn() {} } };
  let service;
  function dispose() {
    try { service?.stop(); } finally {
      if (oldHome === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = oldHome;
      fs.rmSync(home, { recursive: true, force: true });
    }
  }
  try {
    const state = createEmptyState();
    state.settings.autoScan = false;
    state.settings.aiEnabled = false;
    state.tasks = Array.from({ length: count }, (_, i) => sampleCard(i));
    prepare?.(state);
    createStore({ dshHome: home }).saveState(state);
    service = createKanbanService({ ctx });
    return {
      home, stateFile, dispose,
      command: (op, payload) => request(service, "/command", { op, payload }),
      board: () => request(service, "/state"),
      get: path => request(service, path),
      disk: () => JSON.parse(fs.readFileSync(stateFile, "utf8")),
      restart() { service.stop(); service = createKanbanService({ ctx }); },
    };
  } catch (error) { dispose(); throw error; }
}
