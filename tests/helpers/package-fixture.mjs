import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { createKanbanService } from "../../server/service.mjs";
import { createStore, createEmptyState } from "../../server/store.mjs";
import { request } from "./card-write-fixture.mjs";

const raw = Buffer.from([255, 0, 9, 131, 10, 0]);
const name = "proof.bin";
const key = JSON.stringify(["reported", "proof.bin"]);

// Each test runs one large transfer at a time. A busy event loop can deliver
// the worker's exit before setImmediate, so synchronize with worker creation.
// Race completion too, so an unexpected synchronous path fails without hanging.
export async function duringTransfer(t, start, change) {
  const started = once(process, "worker", { signal: t.signal });
  let finished = false;
  const transfer = start().finally(() => { finished = true; });
  await Promise.race([started, transfer]);
  assert.equal(finished, false, "expected an in-flight transfer worker");
  await change();
  assert.equal(finished, false, "the change must land during the transfer");
  return transfer;
}

function board(t, host = "minimax", syncHome, { localPreview, makeScanReadLane } = {}) {
  const root = fs.mkdtempSync(join(tmpdir(), "sk-pack-test-"));
  const mini = host === "minimax";
  if (!mini) {
    const clean = createEmptyState();
    clean.settings.autoScan = false;
    createStore({ dshHome: root }).saveState(clean);
  }
  const open = () => {
    if (mini) return createKanbanService({ syncHome, runtime: { kind: "standalone", dataDir: root } });
    const old = process.env.DSH_HOME;
    try { process.env.DSH_HOME = root; return createKanbanService({ syncHome, localPreview, makeScanReadLane, ctx: {} }); }
    finally { if (old === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = old; }
  };
  let service = open();
  t.after(() => { service.stop(); fs.rmSync(root, { recursive: true, force: true }); });
  const post = async (action, bytes, ticket, status = 200, controls) => {
    if (controls !== undefined) {
      const json = Buffer.from(JSON.stringify(controls)), length = Buffer.alloc(4);
      length.writeUInt32BE(json.length);
      bytes = Buffer.concat([length, json, bytes]);
    }
    const req = Readable.from([bytes.subarray(0, 3), bytes.subarray(3)]);
    req.headers = { "content-type": action === "export" ? "application/json" :
      controls === undefined ? "application/octet-stream" : "application/x-super-kanban-package",
      "x-super-kanban-expected-saved-at": ticket?.expectedSavedAt, "x-super-kanban-backup-hash": ticket?.backupHash };
    const chunks = [];
    const res = new Writable({ write(chunk, encoding, done) { chunks.push(chunk); done(); } });
    res.writeHead = code => { res.status = code; res.headersSent = true; };
    const route = "/package/" + action;
    await service.handle(req, res, { method: "POST", route, url: new URL(route, "http://local") });
    const data = Buffer.concat(chunks);
    assert.equal(res.status, status, action + " " + (res.status !== 200 ? data.toString().slice(0, 180) : ""));
    return action === "export" && status === 200 ? data : JSON.parse(data).data;
  };
  const call = async (route, payload) => {
    const response = await request(service, route, payload);
    assert.equal(response.status, 200, response.data.message);
    return response.data;
  };
  return {
    rawRequest: (route, body) => request(service, route, body),
    call, cmd: async (op, payload) => (await call("/command", { op, payload })).data,
    file: body => call("/delivery-files", body),
    pack: (mode, status, options) => post("export", Buffer.from(JSON.stringify({ mode, ...options })), null, status),
    preview: (data, status, controls) => post("preview", data, null, status, controls),
    restore: (data, ticket, status, controls) => post("restore", data, ticket, status, controls),
    restart() { service.stop(); service = open(); },
    disk: join(root, mini ? "" : "storages", "super-kanban", "state.json"),
  };
}

async function seed(f, capture = true) {
  const project = await f.cmd("project.create", { name: "Print" });
  const task = await f.cmd("task.create", { projectId: project.id, title: "Check proof", reportedFiles: [name],
    ...(capture && { captureKey: "a".repeat(64), captureStamp: 500 }) });
  const id = item => ({ key, id: item.id, versionId: item.deliverySeries?.[0].versions[0].id || null,
    expectedCreatedAt: item.createdAt, expectedUpdatedAt: item.updatedAt });
  const version = await f.cmd("task.delivery", { ...id(task), action: "register", note: "Proof" });
  const upload = { ...id(version), action: "attach", name, base64: raw.toString("base64") };
  const copy = (await f.file(upload)).files[0];
  await f.cmd("project.update", { id: project.id, expectedUpdatedAt: project.updatedAt, patch: {
    memory: { action: "add", kind: "decision", text: "Check trim", source: {
      taskId: task.id, createdAt: task.createdAt, updatedAt: version.updatedAt,
    } },
  } });
  return { copy, upload, version };
}

export { board, seed, raw, name, key };
