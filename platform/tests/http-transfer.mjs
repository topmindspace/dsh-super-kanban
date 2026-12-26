// End-to-end HTTP with the official DSH Web CLI and a verified Mini App
// archive. Only the Mini App guard is simulated. Use trusted local packages.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { assertReceivedTasks, assertReleaseVersion, isolateMiniHome, testDsh, packageInfo } from "../../scripts/dsh-test-host.mjs";
import { startGuarded } from "./packaged-host.mjs";
import { unpackTestApp } from "./unpack-test-app.mjs";

const [cli, plugin, zip, flag] = process.argv.slice(2);
if (!cli || !plugin || !zip || process.argv.length > 6 || (flag !== undefined && !["--full", "--incremental", "--paired"].includes(flag)))
  throw new Error("Supply <official dsh CLI> <unpacked DSH package> <trusted Mini App zip> [--full|--incremental|--paired]");
const count = flag ? 32 : 1;
const incremental = flag === "--incremental";
const paired = flag === "--paired";
const size = 16 * 1024 ** 2;
const pkg = packageInfo(plugin);
const host = testDsh(cli);
const password = randomBytes(24).toString("hex");
const sha = data => createHash("sha256").update(data).digest("hex");
const reference = new Map();

function connect({ prefix, headers }) {
  async function post(route, payload, { extra, expected = 200, download = false } = {}) {
    const result = await fetch(prefix + "/" + route, { method: "POST", redirect: "error",
      headers: { ...headers, "content-type": "application/json", ...extra },
      body: extra ? payload : JSON.stringify(payload), duplex: "half", signal: AbortSignal.timeout(300000) });
    assert.equal(result.status, expected, (payload.op || route) + " HTTP " + result.status);
    if (download) return result;
    const response = await result.json();
    assert.equal(response.ok, expected === 200, route + " response");
    return response;
  }
  const cmd = async (op, payload) => (await post("command", {op, payload})).data;
  const files = data => post("delivery-files", data);
  const state = async () => {
    const result = await fetch(prefix + "/export", { headers, redirect: "error", signal: AbortSignal.timeout(15000) });
    assert.equal(result.status, 200);
    return (await result.json()).state;
  };
  return { post, cmd, files, state };
}

async function seed(source, first, end) {
  const project = await source.cmd("project.create", { name: first ? "Incremental attachments" : "Bounded transfer" });
  for (let index = first; index < end; index++) {
    const name = "part-" + index + ".bin";
    const task = await source.cmd("task.create", { projectId: project.id, title: "File " + index, reportedFiles: [name] });
    const identity = { id: task.id, expectedCreatedAt: task.createdAt, key: JSON.stringify(["reported",name]) };
    const registered = await source.cmd("task.delivery", { ...identity, expectedUpdatedAt: task.updatedAt, action: "register",
      versionId: null, note: "Generated test attachment" });
    const blob = randomBytes(size);
    const hash = sha(blob);
    const result = await source.files({ ...identity, expectedUpdatedAt: registered.updatedAt, action: "attach",
      versionId: registered.deliverySeries[0].versions[0].id, name, base64: blob.toString("base64") });
    assert.equal(result.files[0].sha256, hash);
    reference.set(name, { hash, task, key:identity.key, versionId:registered.deliverySeries[0].versions[0].id });
  }
  console.log("PASS upload over HTTP", end - first, "files,", size * (end - first) / 1024 ** 2, "MiB");
}

async function verify(client, markers = []) {
  const state = await client.state();
  assert.equal(state.tasks.length, reference.size + markers.length);
  assertReceivedTasks(state, markers);
  const list = await client.files({action:"inventory"});
  assert.equal(list.usedBytes, size * reference.size);
  assert.equal(list.files.length, reference.size);
  const seen = new Set();
  for (const row of list.files) {
    assert.ok(reference.has(row.name) && !seen.has(row.name));
    seen.add(row.name);
    const { task, key, versionId, hash } = reference.get(row.name);
    assert.deepEqual(row.owner, { title: task.title, version: 1 });
    assert.equal(row.versionId, versionId);
    assert.equal(row.sha256, hash);
    const card = state.tasks.find(t => t.id === task.id);
    assert.equal(card.projectId, task.projectId);
    assert.equal(card.deliverySeries[0].versions[0].id, versionId);
    const file = await client.files({ action: "read", archiveId: row.archiveId, id:card.id, key, versionId,
      expectedCreatedAt:card.createdAt, expectedUpdatedAt:card.updatedAt });
    const blob = Buffer.from(file.base64, "base64");
    assert.equal(blob.length, size);
    assert.equal(sha(blob), hash);
  }
  console.log("PASS all archived bytes, hashes and ownership", seen.size);
}

async function transfer(source, target, label, replay = false) {
  const file = join(host.root, label + ".skpack");
  const before = performance.now();
  const result = await source.post("package/export", {mode:"sync", password}, {download:true});
  await pipeline(result.body, fs.createWriteStream(file, {flags:"wx", mode:0o600}));
  const bytes = fs.statSync(file).size;
  // The DSH web gateway may stream without forwarding Content-Length.
  // Confirm the decoded envelope, then verify every file on the receiving side.
  assert.equal(result.headers.get("content-type"), "application/octet-stream");
  const length = result.headers.get("content-length");
  if (length !== null && !result.headers.has("content-encoding")) assert.equal(bytes, Number(length));
  const fd = fs.openSync(file,"r");
  try {
    const magic = Buffer.alloc(8);
    assert.equal(fs.readSync(fd, magic, 0, 8, 0), 8);
    assert.equal(magic.toString(), "SKLOCK1\n");
  } finally { fs.closeSync(fd); }
  const control = Buffer.from(JSON.stringify({password}));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(control.length);
  async function* body() {
    yield header;
    yield control;
    yield* fs.createReadStream(file, {highWaterMark: 256 * 1024});
  }
  const extra = { "content-length":String(bytes + 4 + control.length), "content-type":"application/x-super-kanban-package" };
  const ticket = (await target.post("package/preview", body(), {extra})).data;
  assert.equal(ticket.encrypted, true);
  assert.equal(ticket.conflicts.length, 0);
  const expectedFiles = label === "delta" ? 0 : label === "append" ? count - 1 : reference.size;
  assert.equal(ticket.bytes, expectedFiles * size);
  assert.equal(ticket.files, expectedFiles);
  if (label === "append" || label === "delta") assert.equal(ticket.delta, true);
  await target.post("package/restore", body(), {extra: { ...extra, "x-super-kanban-expected-saved-at":ticket.expectedSavedAt,
    "x-super-kanban-backup-hash":ticket.backupHash }});
  if (replay) await target.post("package/preview", body(), {extra, expected:409});
  console.log("PASS encrypted", label, "bytes",bytes,"files",ticket.files,"ms", Math.round(performance.now()-before));
  fs.unlinkSync(file);
  return ticket;
}

async function openMini(pluginRoot) {
  const { start } = await import(pathToFileURL(join(pluginRoot, "miniapp/node/server.mjs")));
  const dataDir = join(host.root,"mini-data");
  fs.mkdirSync(dataDir, {recursive:true});
  const probe = createServer().listen(0,"127.0.0.1");
  await once(probe, "listening");
  const {port} = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const context = {pluginRoot, dataDir, listen:{host:"127.0.0.1",port}, signal:new AbortController().signal};
  const app = await startGuarded(start, context);
  const origin = "http://127.0.0.1:" + port;
  return { ...connect({prefix: origin + "/super-kanban/api",headers:{origin, ...app.headers}}), close: app.dispose };
}

// Observe the actual background timer. Never force a run or acknowledge
// a pending review in this rehearsal. Do not log the invitation or revisions.
async function automatic(dsh, mini, markers) {
  const pair = async (side, op, payload = {}) => (await side.post("paired-sync", { op, ...payload })).data;
  const change = async (side, op) => pair(side, op, { revision: (await pair(side, "read")).revision });
  const waitForCards = async (receiver, length) => {
    const start = performance.now();
    while (performance.now() - start < 120_000) {
      const status = await pair(receiver, "read");
      assert.equal(status.state, "active");
      assert.ok(!status.issue || status.issue === "busy", "Background transfer failed");
      assert.ok(!status.pending?.count, "Unexpected review required");
      if (!status.pending && (await receiver.state()).tasks.length === length) return;
      await delay(500);
    }
    assert.fail("No background receipt after two minutes");
  };
  assert.equal((await pair(mini, "read")).exchangeEnabled, false);
  assert.equal((await pair(mini, "setExchange", { enabled: true })).exchangeEnabled, true);
  const { code } = await pair(mini, "invite", { consent: true });
  assert.equal((await pair(dsh, "join", { code, consent: true })).state, "active");
  await waitForCards(mini, count);
  await verify(mini);
  console.log("PASS timed on-device transfer", count, "files,", count * size / 1024 ** 2, "MiB");
  await change(dsh, "pause");
  assert.ok((await pair(mini, "read")).peerPaused);
  markers.push(await mini.cmd("task.create", { title: "Paused follow-up", notes: "Only after resume" }));
  await delay(11_000);
  assert.equal((await dsh.state()).tasks.length, count);
  await change(dsh, "resume");
  await waitForCards(dsh, count + 1);
  assertReceivedTasks(await dsh.state(), markers);
  await change(mini, "unlink");
  assert.equal((await pair(dsh, "read")).state, "closed");
  await change(dsh, "unlink");
  for (const side of [mini, dsh]) assert.equal((await pair(side, "read")).state, "off");
  console.log("PASS timed pause, resume, reverse task transfer and unlink");
}

let leaveHome;
try {
  const {pluginRoot, manifest} = unpackTestApp(zip,host.root,"mini");
  assertReleaseVersion(manifest.version);
  leaveHome = isolateMiniHome(host.root, { sameDevice: paired });
  console.log("Official DSH",host.run("--version").trim(),"Mini App engine",process.versions.node,"simulated Mini App guard");
  host.install(pkg);
  const markers = [];
  await host.boot(async (cmd, _backup, connection) => {
    const dsh = connect(connection);
    await cmd("settings.update", {patch:{autoScan:false,aiEnabled:false}});
    let mini = await openMini(pluginRoot);
    try {
      await seed(dsh, 0, incremental ? 1 : count);
      if (paired) {
        await automatic(dsh, mini, markers);
        await mini.close();
        mini = await openMini(pluginRoot);
        await verify(mini, markers);
        return;
      }
      await transfer(dsh, mini, "initial");
      await mini.close();
      mini = await openMini(pluginRoot);
      await verify(mini);
      markers.push(await mini.cmd("task.create", {title:"Mini return marker", notes:"Created on the receiving Mini App"}));
      await transfer(mini, dsh, "return");
      assertReceivedTasks(await dsh.state(), markers);
      if (incremental) {
        await seed(dsh, 1, count);
        const receipt = await transfer(dsh, mini, "append");
        assert.equal(receipt.newFiles, count - 1);
        await verify(mini, markers);
      }
      markers.push(await cmd("task.create", {title:"Increment after full round trip", notes:"Created on DSH after return"}));
      const delta = await transfer(dsh, mini, "delta", true);
      assert.ok(delta.delta && delta.files === 0, "unchanged files must not be sent again");
      await mini.close();
      mini = await openMini(pluginRoot);
      await verify(mini, markers);
      console.log("PASS metadata on both receiving boards, Mini App restart and replay rejection");
    } finally { await mini.close(); }
  });
  await host.boot(async (_cmd, _backup, connection) => {
    await verify(connect(connection), markers);
    console.log("PASS DSH restart");
  });
} finally {
  leaveHome?.();
  host.dispose();
}
