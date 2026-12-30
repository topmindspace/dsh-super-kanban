// Run from the repository with trusted local release archives.
// node platform/tests/upgrade-sync.mjs <previous/super-kanban.zip> [candidate/super-kanban.zip]
// Check both archives against a trusted .zip.sha256 or adjacent SHA256SUMS.txt.
// This runs the actual packaged Node entries, with simulated host admission.
// --reopen covers restarts of one build only, never cross-version compatibility.
// --same-version <released.zip> [candidate.zip] probes two distinct builds
// of one version without weakening the normal release upgrade check.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { unpackTestApp } from "./unpack-test-app.mjs";
import { startGuarded } from "./packaged-host.mjs";
import { compareSemver } from "../../scripts/check-version.mjs";
import { assertReleaseVersion, assertUpgrade, isolateMiniHome } from "../../scripts/dsh-test-host.mjs";

const sameVersion = process.argv[2] === "--same-version";
const args = process.argv.slice(sameVersion ? 3 : 2);
const [oldZip, newZip = "dist/minimax/super-kanban.zip"] = args;
// CI always has the candidate. A real version upgrade still requires an
// independently trusted previous archive with a distinct version.
const reopen = !sameVersion && oldZip === "--reopen";
assert.ok(oldZip && args.length <= 2, "Supply a trusted previous Mini App zip or --reopen and an optional candidate");
const transition = reopen ? "restart" : sameVersion ? "same-version replacement" : "upgrade";
const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "sk-upgrade-sync-")));
const host = "127.0.0.1";
const prefix = "/super-kanban/api";

async function release({ pluginRoot }) {
  const { start } = await import(pathToFileURL(join(pluginRoot, "miniapp/node/server.mjs")));
  const open = async dataDir => {
    fs.mkdirSync(dataDir, { recursive: true });
    const probe = createServer().listen(0, host);
    await once(probe, "listening");
    const { port } = probe.address();
    await new Promise(done => probe.close(done));
    const app = await startGuarded(start, { pluginRoot, dataDir, listen: { host, port }, signal: new AbortController().signal });
    return api(port, app.dispose, app.headers);
  };
  return open;
}

// The DSH plugin's HTTP handler is real. Only the host route mount is supplied here.
async function dsh(home) {
  process.env.DSH_HOME = home;
  fs.mkdirSync(home);
  // This synthetic peer exercises transfers. Disable the delayed startup
  // scan before service creation so it cannot race a preview or decision.
  const { createEmptyState, createStore } = await import("../../server/store.mjs");
  const state = createEmptyState();
  state.settings.autoScan = false;
  createStore({ dshHome: home }).saveState(state);
  const { createKanbanService } = await import("../../server/service.mjs");
  const service = createKanbanService({ ctx: {}, syncHome: homedir() });
  const guard = { "x-test-dsh": randomUUID() };
  const server = createServer((req, res) => {
    const origin = "http://" + host + ":" + server.address().port;
    if (req.headers["x-test-dsh"] !== guard["x-test-dsh"] || req.headers.origin !== origin ||
        !req.url.startsWith(prefix + "/")) return res.writeHead(403).end();
    const url = new URL(req.url, origin);
    service.handle(req, res, { route: url.pathname.slice(prefix.length), url, method: req.method })
      .catch(() => res.destroy());
  }).listen(0, host);
  await once(server, "listening");
  return api(server.address().port, async () => {
    service.stop();
    await new Promise(done => server.close(done));
  }, guard);
}

function api(port, close, guard = {}) {
  const origin = "http://" + host + ":" + port;
  async function call(route, input, { status = 200, headers = {}, raw = false } = {}) {
    const body = Buffer.isBuffer(input) ? input : JSON.stringify(input);
    const res = await fetch(origin + prefix + "/" + route, {
      method: input === undefined ? "GET" : "POST", body, redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { origin, "content-type": "application/json", ...guard, ...headers },
    });
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.equal(res.status, status, route + " " + (input?.op || "") + " HTTP " + res.status);
    if (res.status !== 200) return;
    if (raw) return bytes;
    const result = JSON.parse(bytes);
    assert.equal(result.ok, true, route + " response");
    return result;
  }
  const cmd = async (op, payload = {}) => (await call("command", { op, payload })).data;
  const file = payload => call("delivery-files", payload);
  const backup = () => call("export");
  const state = async () => (await backup()).state;
  const card = async id => {
    const rows = (await state()).tasks.filter(item => item.id === id);
    assert.equal(rows.length, 1);
    return rows[0];
  };
  const edit = async (id, patch) => cmd("task.update", { id, expectedUpdatedAt: (await card(id)).updatedAt, patch });
  const pair = async (op = "read", payload = {}, status = 200) =>
    (await call("paired-sync", { op, ...payload }, { status }))?.data;
  const step = async (op = "run", args = {}, status) => {
    // Retry only the relay pump, never a review decision or a pending conflict.
    const deadline = performance.now() + 5000;
    for (;;) {
      const result = await pair(op, { revision: (await pair()).revision, ...args }, status);
      if (op !== "run" || result?.issue !== "busy") return result;
      assert.equal(result.state, "active");
      assert.ok(!result.pending?.count, "A pending review cannot be retried as a busy transfer");
      assert.ok(performance.now() < deadline, "Relay remained busy for 5 seconds");
      await delay(40);
    }
  };
  const pack = mode => call("package/export", { mode }, { raw: true });
  const preview = async (bytes, status) => (await call("package/preview", bytes,
    { status, headers: { "content-type": "application/octet-stream" } }))?.data;
  const restore = (bytes, ticket, status = 200) => call("package/restore", bytes, { status, headers: {
    "content-type": "application/octet-stream", ...reviewHeaders(ticket),
  } });
  return { close, call, cmd, file, state, card, edit, backup, pair, step, pack, preview, restore };
}

function reviewHeaders({ expectedSavedAt, backupHash }) {
  return { "x-super-kanban-expected-saved-at": expectedSavedAt, "x-super-kanban-backup-hash": backupHash };
}

async function seed(board) {
  const project = await board.cmd("project.create", { name: "Mobile checkout", requestId: randomUUID() });
  const name = "check.md", key = JSON.stringify(["reported", name]);
  const input = { requestId: randomUUID(), title: "Review payments", goal: "Verify refund amounts",
    projectId: project.id, status: "in_progress", acceptanceCriteria: "Totals agree", tags: ["payments"],
    captureKey: "a".repeat(64), captureStamp: 42, reportedFiles: [name] };
  const { id } = await board.cmd("task.create", input);
  await board.cmd("task.addSubtask", { id, text: "Verify payment" });
  const edited = await board.edit(id, { notes: "Original progress", progress: 35, nextSteps: ["Check discounts"] });
  const target = { id, key, expectedCreatedAt: edited.createdAt };
  const delivered = await board.cmd("task.delivery", { ...target, action: "register", versionId: null,
    expectedUpdatedAt: edited.updatedAt, note: "First review" });
  const base64 = Buffer.from("Original document\n退款明细\n").toString("base64");
  const { files: [{ archiveId }] } = await board.file({ ...target, action: "attach", name, base64,
    expectedUpdatedAt: delivered.updatedAt, versionId: delivered.deliverySeries[0].versions[0].id });
  const memory = "Check discounts before refunds";
  await board.cmd("project.update", { id: project.id, expectedUpdatedAt: project.updatedAt, patch: {
    memory: { action: "add", kind: "decision", text: memory, source: {
      taskId: id, createdAt: delivered.createdAt, updatedAt: delivered.updatedAt,
    } },
  } });
  const done = await board.cmd("task.create", { title: "Approved scope", projectId: project.id });
  await board.cmd("task.confirmCompleted", { id: done.id });
  const row = await board.card(id);
  assert.equal(row.progress, 35);
  assert.equal(row.goal.text, input.goal);
  assert.ok(row.history.length >= 2);
  assert.equal(row.captureKey, input.captureKey);
  assert.ok((await board.card(done.id)).acceptedAt);
  return { id, input, doneId: done.id, project, row, memory, archiveId, base64 };
}

async function verifyLegacy(board, original, capture = true) {
  const { id, input, doneId, project, row } = original;
  const saved = await board.state();
  assert.equal(saved.tasks.length, 2);
  const savedProject = saved.projects.find(p => p.id === project.id);
  assert.equal(savedProject.name, project.name);
  assert.equal(savedProject.memories[0].text, original.memory);
  assert.equal(savedProject.memories[0].source.taskId, id);
  const card = await board.card(id);
  for (const key of ["title", "createdAt", "projectId", "status", "notes", "progress", "goal", "tags",
    "acceptanceCriteria", "reportedFiles", "nextSteps"]) assert.deepEqual(card[key], row[key], key);
  assert.equal(card.subtasks[0].text, "Verify payment");
  assert.equal(card.deliverySeries[0].versions[0].id, row.deliverySeries[0].versions[0].id);
  const copy = await board.file({ action: "recover", archiveId: original.archiveId });
  assert.equal(copy.base64, original.base64);
  if (capture) {
    assert.equal(card.captureKey, input.captureKey);
    assert.deepEqual(card.history, row.history);
  } else assert.ok(!card.captureKey && !card.sessions?.length);
  assert.ok((await board.card(doneId)).acceptedAt);
}

async function upgrade(previous, current) {
  const data = join(root, "data");
  let mini = await previous(data), peer;
  try {
    const original = await seed(mini);
    const { id, input } = original;
    const backup = await mini.backup(), full = await mini.pack("full");
    assert.ok(!JSON.stringify(backup).includes(original.base64));
    peer = await dsh(join(root, "dsh"));
    const initial = await mini.pack("sync");
    await peer.restore(initial, await peer.preview(initial));
    await verifyLegacy(peer, original, false);
    const response = await peer.pack("sync");
    await mini.restore(response, await mini.preview(response));
    await mini.close();
    mini = await current(data);
    await verifyLegacy(mini, original);
    assert.equal((await mini.cmd("task.create", input)).id, id);
    await mini.preview(response, 409);
    await mini.edit(id, { notes: "After upgrade" });
    const delta = await mini.pack("sync"), ticket = await peer.preview(delta);
    assert.equal(ticket.delta, true);
    await peer.restore(delta, ticket);
    assert.equal((await peer.card(id)).notes, "After upgrade");
    await peer.edit(id, { progress: 55 });
    const back = await peer.pack("sync");
    await mini.restore(back, await mini.preview(back));
    assert.equal((await mini.card(id)).progress, 55);
    assert.equal((await mini.card(id)).captureKey, input.captureKey);
    console.log("PASS in-place " + transition + ", original history, local capture, replay rejection and two-way deltas");

    const preview = (await mini.call("backup/preview", backup)).data;
    await mini.edit(id, { notes: "After preview" });
    await mini.call("backup/restore", backup, { status: 409, headers: reviewHeaders(preview) });
    assert.equal((await mini.card(id)).notes, "After preview");
    const fresh = (await mini.call("backup/preview", backup)).data;
    await mini.call("backup/restore", backup, { headers: reviewHeaders(fresh) });
    await verifyLegacy(mini, original);
    await mini.edit(id, { title: "Before restoring complete package" });
    // The isolated archive is deliberately empty here. Reading the old
    // bytes after restart must prove a physical restore, not a surviving file.
    await mini.file({ action: "discard", archiveId: original.archiveId });
    assert.deepEqual((await mini.file({ action: "inventory" })).files, []);
    const archive = await mini.preview(full);
    assert.equal(archive.newFiles, 1);
    await mini.restore(full, archive);
    await mini.close();
    mini = await current(data);
    await verifyLegacy(mini, original);
    const draft = await mini.cmd("task.continuePrompt", { id, purpose: "handoff" });
    for (const part of ["Original progress", "Verify refund amounts", "35%"]) assert.ok(draft.prompt.includes(part), part);
    assert.ok(!draft.prompt.includes(input.captureKey));
    console.log("PASS reviewed JSON and full archive recovery, stale restore protection, restart and handoff");
  } finally { await Promise.all([mini.close(), peer?.close()]); }
}

// Never point this test at a real profile. The compatibility probe rolls
// back only the program, then writes through the older build. The old full
// backup remains a separate recovery path if a release changes the schema.
async function rollback(previous, current) {
  const data = join(root, "reversible");
  let app = await previous(data);
  try {
    const original = await seed(app);
    const oldFull = await app.pack("full");
    const { id, doneId } = original;
    const doneAt = (await app.card(doneId)).acceptedAt;
    await app.close();
    app = await current(data);
    await verifyLegacy(app, original);
    const before = await app.card(id);
    const [series] = before.deliverySeries;
    const review = await app.cmd("task.delivery", {
      id, key: series.key, expectedCreatedAt: before.createdAt, expectedUpdatedAt: before.updatedAt,
      versionId: series.versions[0].id, action: "accepted", note: "Matched the archived file",
    });
    assert.equal(review.deliverySeries[0].versions[0].decision, "accepted");
    assert.equal(review.acceptedAt, undefined, "file review must not accept the task");
    await app.call("command", { op: "task.accept", payload: { id, expectedUpdatedAt: review.updatedAt } }, { status: 409 });
    const checked = await app.cmd("task.toggleSubtask", {
      id, subtaskId: review.subtasks[0].id, done: true, expectedUpdatedAt: review.updatedAt,
    });
    await app.cmd("task.accept", { id, expectedUpdatedAt: checked.updatedAt });
    const row = await app.card(id);
    assert.ok(row.acceptedAt && row.deliverySeries[0].versions[0].reviewedAt);
    const inspect = async () => {
      const task = await app.card(id);
      assert.equal(task.acceptedAt, row.acceptedAt);
      assert.equal((await app.card(doneId)).acceptedAt, doneAt);
      assert.deepEqual(task.deliverySeries, row.deliverySeries);
      assert.deepEqual(task.subtasks, row.subtasks);
      assert.deepEqual(task.history, row.history);
      assert.equal(task.captureKey, row.captureKey);
      assert.equal((await app.file({ action: "recover", archiveId: original.archiveId })).base64, original.base64);
    };
    const full = await app.pack("full"), json = await app.backup();
    await app.close();
    app = await previous(data);
    await inspect();
    await app.call("backup/preview", json);
    await app.preview(full);
    const extra = await app.cmd("task.create", { title: "Created while rolled back" });
    const oldExport = await app.pack("full");
    await app.close();
    app = await current(data);
    await inspect();
    assert.equal((await app.card(extra.id)).title, extra.title);
    assert.equal((await app.state()).tasks.length, 3);
    await app.preview(oldExport);
    console.log("PASS " + (reopen ? "repeated restarts" : "program rollback and re-upgrade") +
      ", independent file and task approvals, archived bytes and intermediate writes");
    // A clean old installation can recover the pre-upgrade snapshot. Then a
    // fresh candidate can recover its own post-approval snapshot independently.
    await app.close();
    app = await previous(join(root, "old-restore"));
    await app.restore(oldFull, await app.preview(oldFull));
    await verifyLegacy(app, original);
    assert.equal((await app.card(id)).acceptedAt, undefined);
    await app.close();
    app = await current(join(root, "new-restore"));
    await app.restore(full, await app.preview(full));
    await inspect();
    assert.equal((await app.state()).tasks.length, 2);
    await app.restore(oldExport, await app.preview(oldExport));
    await inspect();
    assert.equal((await app.card(extra.id)).title, extra.title);
    console.log("PASS separate clean restores of pre- and post-approval backups with matching verdicts and attachment bytes");
  } finally { await app.close(); }
}

async function flush(a, b) {
  for (let i = 0; i < 4; i++) {
    for (const side of [a, b]) {
      const status = await side.step();
      const { state, issue, pending } = status;
      assert.ok(!issue && !pending?.count, JSON.stringify({
        round: i + 1, side: side === a ? "sender" : "receiver", state, issue,
        from: pending?.host, sequence: pending?.sequence, conflicts: pending?.count,
      }));
    }
  }
  const settled = await a.step();
  assert.ok(!settled.issue);
  assert.equal(settled.pending, undefined);
}

async function exchangePermission(current) {
  const mini = await current(join(root, "permission"));
  const relay = join(homedir(), ".super-kanban-exchange");
  try {
    const off = { state: "off", revision: "initial", exchangeEnabled: false };
    assert.deepEqual(await mini.pair(), off);
    await mini.pair("invite", { consent: true }, 403);
    await mini.pair("join", { consent: true, code: "a".repeat(43) }, 403);
    assert.equal(fs.existsSync(relay), false);
    assert.equal((await mini.pair("setExchange", { enabled: true })).exchangeEnabled, true);
    await mini.pair("invite", {}, 400);
    assert.deepEqual(await mini.pair("setExchange", { enabled: false }), off);
    await mini.pair("invite", { consent: true }, 403);
    assert.equal(fs.existsSync(relay), false);
    console.log("PASS Mini App pairing defaults off, requires separate consent and leaves the exchange directory absent");
  } finally { await mini.close(); }
}

async function paired(previous, current) {
  const data = join(root, "paired");
  let mini = await previous(data), peer;
  try {
    const { id } = await mini.cmd("task.create", { title: "Shared title" });
    peer = await dsh(join(root, "paired-dsh"));
    // Older packages have pairing credentials but no independent write permission.
    const legacy = (await mini.pair()).exchangeEnabled === undefined;
    if (!legacy) await mini.pair("setExchange", { enabled: true });
    const { code } = await mini.pair("invite", { consent: true });
    await peer.pair("join", { code, consent: true });
    await flush(mini, peer);
    assert.equal((await peer.card(id)).title, "Shared title");
    await peer.edit(id, { notes: "From DSH before upgrade" });
    await flush(peer, mini);
    assert.equal((await mini.card(id)).notes, "From DSH before upgrade");
    await peer.step("pause");
    await mini.edit(id, { title: "Mini revision" });
    await peer.edit(id, { title: "DSH revision" });
    await mini.close();
    mini = await current(data);
    assert.equal((await mini.pair()).exchangeEnabled, !legacy);
    if (legacy) {
      assert.equal((await mini.pair()).state, "off");
      await mini.pair("setExchange", { enabled: true });
    }
    assert.equal((await mini.pair()).peerPaused, true);
    assert.equal((await mini.pair()).state, "active");
    assert.equal((await mini.card(id)).notes, "From DSH before upgrade");
    await peer.step("resume");
    const { pending } = await mini.step();
    assert.equal(pending.full, false);
    assert.equal((await peer.step()).pending.count, 1);
    const review = async () => (await peer.step("review", { packet: pending.packet })).preview;
    const decide = (p, choices) => ({ packet: pending.packet, expectedSavedAt: p.expectedSavedAt,
      backupHash: p.backupHash, choices });
    const preview = await review();
    assert.equal(preview.conflicts.length, 1);
    const [conflict] = preview.conflicts;
    assert.equal(conflict.local, "DSH revision");
    assert.equal(conflict.incoming, "Mini revision");
    await peer.step("resolve", decide(preview, {}), 400);
    await peer.edit(id, { notes: "Additional local note" });
    await peer.step("resolve", decide(preview, { [conflict.id]: "incoming" }), 409);
    assert.equal((await peer.card(id)).title, "DSH revision");
    const fresh = await review();
    await peer.step("resolve", decide(fresh, { [fresh.conflicts[0].id]: "incoming" }));
    await flush(peer, mini);
    for (const side of [mini, peer]) {
      const card = await side.card(id);
      assert.equal(card.title, "Mini revision");
      assert.equal(card.notes, "Additional local note");
      assert.equal((await side.state()).tasks.length, 1);
      assert.ok(!JSON.stringify(await side.backup()).includes(code));
    }
    // Reverse the direction and let the upgraded app keep the local field.
    await mini.step("pause");
    await mini.edit(id, { title: "New Mini title" });
    await peer.edit(id, { title: "New DSH title" });
    await mini.step("resume");
    const incoming = (await peer.step()).pending;
    assert.equal((await mini.step()).pending.count, 1);
    const { preview: other } = await mini.step("review", { packet: incoming.packet });
    assert.equal(other.conflicts.length, 1);
    assert.equal(other.conflicts[0].local, "New Mini title");
    await mini.step("resolve", { packet: incoming.packet, expectedSavedAt: other.expectedSavedAt,
      backupHash: other.backupHash, choices: { [other.conflicts[0].id]: "local" } });
    await flush(mini, peer);
    assert.equal((await peer.card(id)).title, "New Mini title");
    assert.equal((await mini.card(id)).title, "New Mini title");
    await mini.step("unlink");
    assert.equal((await peer.pair()).state, "closed");
    await peer.step("unlink");
    console.log("PASS paired relay across " + transition + ", concurrent conflict, stale review, merging, round trip and unlink");
  } finally { await Promise.all([mini.close(), peer?.close()]); }
}

// This is a deliberately destructive probe in a disposable data grant.
// Never use a recovered board for an actual downgrade.
async function isolatedRollback(previous, current, previousVersion) {
  const data = join(root, "damaged"), dir = join(data, "super-kanban");
  const file = join(dir, "state.json"), ledger = join(dir, "paired-ledger.json");
  let app = await current(data), peer;
  try {
    const { id } = await app.cmd("task.create", { title: "Verify proofs" });
    await app.cmd("task.addSubtask", { id, text: "Keep original" });
    peer = await dsh(join(root, "isolation-dsh"));
    await app.pair("setExchange", { enabled: true });
    const { code } = await app.pair("invite", { consent: true });
    await peer.pair("join", { code, consent: true });
    await flush(app, peer);
    const healthy = await app.pack("full");
    const checkPeer = async () => {
      assert.deepEqual((await peer.card(id)).subtasks.map(item => item.text), ["Keep original"]);
      assert.equal((await peer.state()).tasks.length, 1);
    };
    await checkPeer();
    await app.close();
    const prior = fs.readFileSync(ledger);
    const raw = JSON.parse(fs.readFileSync(file));
    raw.tasks[0].subtasks = { damaged: true };
    const damaged = Buffer.from(JSON.stringify(raw));
    fs.writeFileSync(file, damaged);
    app = await current(data);
    assert.equal((await app.call("state")).storage.recoveryRequired, "partial");
    const note = await app.cmd("task.create", { title: "Private rescue note" });
    const fenced = async status => {
      for (const mode of ["sync", "migrate"]) await app.call("package/export", { mode }, { status });
    };
    await fenced(409);
    await app.close();
    let local;
    if (!reopen) {
      app = await previous(data);
      const { storage } = await app.call("state");
      // 0.2.3 introduced editable local rescue copies. Older builds must
      // refuse all writes. Neither kind of rollback may export the damage.
      if (compareSemver(previousVersion, "0.2.3") < 0) {
        assert.equal(storage.writable, false);
        await fenced(503);
        await app.call("command", { op: "task.create", payload: { title: "Old writer" } }, { status: 503 });
        assert.equal((await app.pair()).state, "off");
      } else {
        assert.equal(storage.recoveryRequired, "partial");
        assert.equal(storage.writable, true);
        local = await app.cmd("task.create", { title: "Local rollback note" });
        await fenced(409);
        await app.step("run", {}, 409);
        assert.deepEqual(fs.readFileSync(ledger), prior);
        await checkPeer();
      }
      await app.close();
    }
    app = await current(data);
    assert.equal((await app.call("state")).storage.recoveryRequired, "partial");
    assert.equal((await app.card(note.id)).title, note.title);
    if (local) assert.equal((await app.card(local.id)).title, local.title);
    await fenced(409);
    await app.step("run", {}, 409);
    assert.deepEqual(fs.readFileSync(ledger), prior);
    assert.ok(fs.readdirSync(join(dir, "backups")).some(name => fs.readFileSync(join(dir, "backups", name)).equals(damaged)));
    await peer.step();
    await checkPeer();
    await app.step("unlink");
    await peer.step("unlink");
    await app.restore(healthy, await app.preview(healthy));
    await app.close();
    app = await current(data);
    assert.equal((await app.call("state")).storage.recoveryRequired, undefined);
    assert.equal((await app.card(id)).subtasks[0].text, "Keep original");
    await app.pack("migrate");
    console.log("PASS rescue isolation through " + (reopen ? "restart" : "rollback") +
      ", peer checklist, original bytes, ledger and healthy restore");
  } finally { await Promise.all([app.close(), peer?.close()]); }
}

let leaveHome;
try {
  console.log("Node", process.versions.node, "Electron", process.versions.electron || "n/a", "SQLite",
    process.versions.sqlite, "· packaged Node entry, simulated host admission");
  const before = unpackTestApp(reopen ? newZip : oldZip, root, reopen ? "before-restart" : "previous");
  const after = unpackTestApp(newZip, root, "candidate");
  assertReleaseVersion(before.manifest.version);
  assertReleaseVersion(after.manifest.version);
  if (sameVersion) {
    assert.equal(before.manifest.version, after.manifest.version);
    assert.ok(!fs.readFileSync(oldZip).equals(fs.readFileSync(newZip)), "Use --reopen for identical builds");
  } else if (!reopen) assertUpgrade(before.manifest.version, after.manifest.version);
  else assert.equal(before.manifest.version, after.manifest.version);
  leaveHome = isolateMiniHome(root);
  const previous = await release(before), current = await release(after);
  await exchangePermission(current);
  await upgrade(previous, current);
  await isolatedRollback(previous, current, before.manifest.version);
  await rollback(previous, current);
  await paired(previous, current);
} finally {
  leaveHome?.();
  fs.rmSync(root, { recursive: true, force: true });
}
