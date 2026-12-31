import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { readExternalTurn } from "../server/external-turn.mjs";
import { readLocalIndex } from "../server/local-sources.mjs";
import { hasIntakeWatch } from "../server/intake-watch.mjs";
import { request } from "./helpers/card-write-fixture.mjs";
import { resumeTool, toolFixture } from "./helpers/tool-transcripts.mjs";

// Real service, index and transcript parsers, using only disposable SQLite
// indexes and logs. No page, event subscriber or model drives the timer.
function fixture(t, standalone, tool) {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.UTC(2026, 11, 31) });
  const root = fs.mkdtempSync(join(tmpdir(), "intake-watch-service-"));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = join(root, ".dsh");
  const runtime = standalone ? { kind: "standalone", dataDir: root } : undefined;
  const store = createStore(standalone ? { dataDir: root } : { dshHome: process.env.DSH_HOME });
  const data = createEmptyState();
  data.settings.autoScan = data.settings.aiEnabled = false;
  store.saveState(data);
  const source = toolFixture(root, tool), scope = { home: root, env: {} };
  let titles = 0, reads = 0, service;
  const open = () => createKanbanService({ ctx: { logger: { info() {}, warn() {} } }, runtime,
    localPreview(input) {
      assert.equal(input.tool, tool);
      assert.equal(input.page.titlesOnly, true);
      assert.equal(input.turnRequest, undefined);
      titles++;
      return readLocalIndex(input, scope);
    },
    transcriptRead({ turnRequest }) {
      reads++;
      return readExternalTurn(turnRequest, readLocalIndex, scope);
    } });
  t.after(() => {
    service?.stop();
    source.db.close();
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  service = open();
  const run = async (op, payload, expected = 200) => {
    const { status, data } = await request(service, "/command", { op, payload });
    assert.equal(status, expected, op + " " + JSON.stringify(data));
    return data.data;
  };
  const current = async () => (await request(service, "/state")).data;
  const pending = async () => (await run("intake.discover", { watch: true })).rows;
  const configure = async tools => {
    const { storage, intakeWatch } = await current();
    return run("intake.watch", { tools, instanceId: storage.instanceId, expectedRevision: intakeWatch.revision });
  };
  const activate = async () => {
    assert.equal(titles, 0);
    const { revision } = await configure([tool]);
    const status = await run("intake.check", { expectedRevision: revision });
    assert.equal(status.pending, 1);
    assert.equal(status.incomplete, false);
    assert.equal(hasIntakeWatch(root), standalone);
    return revision;
  };
  const file = join(store.dir, "intake-watch.json");
  const sidecar = () => JSON.parse(fs.readFileSync(file, "utf8"));
  function restartWith(record) {
    service.stop();
    fs.writeFileSync(file, record);
    service = open();
  }
  async function advance(restart) {
    const before = titles, bodies = reads;
    resumeTool(tool, source, [{ request: "Review the offline flow", reply: "Progress: 84%\nOffline checkout verified" }]);
    if (tool === "codex") source.db.prepare("UPDATE threads SET updated_at_ms=?").run(Date.now());
    if (restart) {
      service.stop();
      service = open();
    } else t.mock.timers.tick(300000);
    // Observe only the private cursor. A state request here could mask a
    // regression where returning to the page was what triggered discovery.
    const deadline = performance.now() + 5000;
    while (!sidecar().rows.some(row => row.pending)) {
      assert.ok(performance.now() < deadline, "autonomous activity check did not complete");
      await new Promise(setImmediate);
    }
    assert.ok(titles > before);
    assert.equal(reads, bodies);
    assert.doesNotMatch(JSON.stringify(sidecar()), /Payments|Offline checkout|Review the offline/);
  }
  async function backup(revision) {
    const { status, data } = await request(service, "/export");
    assert.equal(status, 200);
    const text = JSON.stringify(data);
    for (const local of [source.id, source.directory, revision, "intakeWatch", "intakeEpoch", "intake-watch"]) {
      assert.ok(!text.includes(local));
    }
    assert.deepEqual(data.state.localSources || [], []);
    return data;
  }
  async function restore(data) {
    const preview = await request(service, "/backup/preview", data);
    assert.equal(preview.status, 200, JSON.stringify(preview.data));
    const { expectedSavedAt, backupHash } = preview.data.data;
    const result = await request(service, "/backup/restore", data, {
      "x-super-kanban-expected-saved-at": expectedSavedAt, "x-super-kanban-backup-hash": backupHash,
    });
    assert.equal(result.status, 200, JSON.stringify(result.data));
  }
  return { run, current, pending, configure, activate, advance, backup, restore, restartWith, sidecar,
    get titles() { return titles; }, get reads() { return reads; } };
}

const fields = { summary: "Tested checkout", steps: [], files: [], status: "in_progress", progress: 84 };
const preview = (f, row, expected) => f.run("transcript.preview", { intake: true, token: row.token, manual: false }, expected);

test("DSH reset revokes tracking in the same commit even if the old receipt survives", async t => {
  const f = fixture(t, false, "codex");
  await f.activate();
  const stale = JSON.stringify(f.sidecar());
  await f.run("board.reset", { rescan: false });
  f.restartWith(stale);
  assert.equal((await f.current()).intakeWatch.enabled, false);
});

for (const standalone of [true, false]) {
  const host = standalone ? "MiniMax" : "DSH";
  test(host + " never resumes a pre-restore grant even if the process exited before clearing its receipt", async t => {
    const f = fixture(t, standalone, "codex");
    let revision = await f.activate();
    // Cover the first replacement of a legacy grant and later replacements.
    for (let i = 0; i < 2; i++) {
      const stale = JSON.stringify(f.sidecar());
      await f.restore(await f.backup(revision));
      const reads = f.titles;
      f.restartWith(stale);
      t.mock.timers.tick(300000);
      assert.equal((await f.current()).intakeWatch.enabled, false);
      assert.equal(f.titles, reads);
      await f.run("intake.check", { expectedRevision: revision }, 409);
      revision = (await f.configure(["codex"])).revision;
      await f.run("intake.check", { expectedRevision: revision });
      f.restartWith(JSON.stringify(f.sidecar()));
      assert.equal((await f.current()).intakeWatch.enabled, true);
    }
  });

  test(host + " can discard only the reviewed, corrupt watch record without granting access or losing tasks", async t => {
    const f = fixture(t, standalone, "codex");
    await f.run("task.create", { title: "Keep this card" });
    f.restartWith("{");
    const { storage, intakeWatch } = await f.current();
    assert.ok(intakeWatch.unavailable && intakeWatch.recoverable);
    const repair = { instanceId: storage.instanceId, expectedRevision: intakeWatch.revision, tools: [], recover: true };
    await f.run("intake.watch", { ...repair, tools: ["codex"] }, 400);
    const status = await f.run("intake.watch", repair);
    assert.equal(status.unavailable, false);
    assert.equal(status.enabled, false);
    assert.equal(f.titles, 0);
    assert.equal((await f.current()).tasks[0].title, "Keep this card");
    await f.configure(["codex"]);
    await f.run("intake.watch", repair, 409);
    assert.equal((await f.current()).intakeWatch.enabled, true);
  });

  test(host + " discovers unseen activity without a page, then updates the original card only after review", async t => {
    const f = fixture(t, standalone, "codex"), revision = await f.activate();
    const [row] = await f.pending();
    const result = await f.run("intake.create", { items: [{ token: row.token, title: row.title }] });
    assert.equal(result.created, 1);
    assert.equal((await f.current()).intakeWatch.pending, 0);
    await f.advance(false);
    const [changed] = await f.pending();
    assert.equal(changed.owner.id, result.ids[0]);
    assert.equal(f.reads, 0);
    const first = await preview(f, changed);
    assert.equal(first.owner.id, changed.owner.id);
    assert.equal(first.insight.progress, 84);
    assert.equal((await f.current()).intakeWatch.pending, 1);
    const saved = await f.run("transcript.apply", { ticket: first.ticket, fields });
    assert.equal(saved.id, first.owner.id);
    assert.deepEqual(await f.pending(), []);
    const state = await f.current();
    assert.equal(state.intakeWatch.pending, 0);
    assert.equal(state.tasks.length, 1);
    assert.equal(state.tasks[0].progress, 84);
    assert.equal(state.tasks[0].notes, fields.summary);
    await f.backup(revision);
    assert.equal((await f.configure([])).enabled, false);
    await f.run("intake.check", { expectedRevision: revision }, 409);
    await preview(f, changed, 409);
  });

  test(host + " remembers an explicit append across restart, then discards the local grant on restore", async t => {
    const f = fixture(t, standalone, "opencode"), revision = await f.activate();
    await f.run("task.create", { title: "Release verification" });
    const [task] = (await f.current()).tasks;
    const [candidate] = (await f.run("intake.discover", { tools: ["opencode"] })).rows;
    const reviewed = await preview(f, candidate);
    const appendTo = { id: task.id, createdAt: task.createdAt, updatedAt: task.updatedAt, projectId: "" };
    const saved = await f.run("transcript.apply", { ticket: reviewed.ticket, appendTo, fields: { ...fields, progress: 70 } });
    assert.equal(saved.id, task.id);
    assert.equal((await f.current()).intakeWatch.pending, 0);
    await f.advance(true);
    const [changed] = await f.pending();
    assert.equal(changed.owner.id, task.id);
    assert.equal(changed.owner.title, task.title);
    const status = await f.run("intake.seen", { expectedRevision: revision, tokens: [changed.token] });
    assert.equal(status.pending, 0);
    assert.equal((await f.run("intake.check", { expectedRevision: revision })).pending, 0);
    await f.restore(await f.backup(revision));
    assert.equal((await f.current()).intakeWatch.enabled, false);
    await f.run("intake.check", { expectedRevision: revision }, 409);
  });
}
