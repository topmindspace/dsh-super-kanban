import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { board } from "./helpers/package-fixture.mjs";

function preimages(file) {
  const dir = path.join(path.dirname(file), "backups");
  return fs.readdirSync(dir).filter(name => name.endsWith(".partial")).map(name => fs.readFileSync(path.join(dir, name)));
}

for (const host of ["dsh", "minimax"]) {
  for (const scenario of ["tasks", "projects", "row", "memory", "versions", "missing", "unlinked",
    "sessions", "relations", "subtasks", "externalRefs", "localFiles", "lockedFields", "failed", "intact"]) {
    test(host + " preserves the exact local document before lossy normalization: " + scenario, async t => {
      const b = board(t, host);
      const project = await b.cmd("project.create", { name: "Studio" });
      for (const title of ["First", "Second"]) await b.cmd("task.create", { title, projectId: project.id });
      const raw = JSON.parse(fs.readFileSync(b.disk, "utf8"));
      if (scenario === "missing") delete raw.tasks;
      if (scenario === "memory") raw.projects[0].memories = [{ text: "damaged" }];
      if (scenario === "versions") raw.tasks[0].deliverySeries = [{ key: "unknown", versions: [{ note: "damaged" }] }];
      if (scenario === "row") raw.tasks.push("foreign row");
      if (scenario === "tasks" || scenario === "failed") raw.tasks = Object.fromEntries(raw.tasks.map(task => [task.id, task]));
      if (scenario === "projects") raw.projects = { [project.id]: project };
      if (scenario === "unlinked") delete raw.projects;
      if (["sessions", "relations", "subtasks", "externalRefs", "localFiles", "lockedFields"].includes(scenario))
        raw.tasks[0][scenario] = { unexpected: true };
      if (host === "dsh" && scenario === "lockedFields") raw.settings.aiEnabled = true;
      if (scenario === "intact") delete raw.ideas; // optional in earlier boards
      const bytes = Buffer.from(JSON.stringify(raw, null, 2) + "\n");
      fs.writeFileSync(b.disk, bytes);
      if (scenario === "failed") {
        const copy = fs.copyFileSync;
        t.mock.method(fs, "copyFileSync", (file, ...rest) => {
          if (file === b.disk) throw new Error("simulated disk full");
          return copy(file, ...rest);
        });
      }
      b.restart();
      const view = await b.call("/state");
      const { status } = await b.rawRequest("/command", { op: "task.create", payload: { title: "New task" } });
      if (scenario === "failed") {
        assert.equal(view.storage.writable, false);
        assert.equal(status, 503);
        assert.deepEqual(fs.readFileSync(b.disk), bytes);
        return;
      }
      assert.equal(status, 200);
      if (scenario === "intact") {
        assert.equal(view.tasks.length, 2);
        assert.deepEqual(preimages(b.disk), []);
        return;
      }
      assert.deepEqual(preimages(b.disk), [bytes]);
      assert.equal(view.storage.partialBackup, true);
      if (host === "dsh" && scenario === "lockedFields") {
        assert.equal(view.settings.aiEnabled, false);
        assert.equal(view.settings.autoScan, false);
      }
      if (scenario === "row") assert.equal(view.tasks.length, 2);
      b.restart();
      assert.equal((await b.call("/state")).storage.partialBackup, undefined);
    });
  }

  test(host + " requires review only when a merge adds an archived project assignment", async t => {
    const b = board(t, host);
    const project = await b.cmd("project.create", { name: "Former release" });
    const target = await b.cmd("task.create", { title: "Keep" });
    const source = await b.cmd("task.create", { title: "History", projectId: project.id });
    await b.cmd("project.update", { id: project.id, expectedUpdatedAt: project.updatedAt, patch: { archived: true } });
    const payload = { id: target.id, sourceId: source.id, expectedUpdatedAt: target.updatedAt,
      expectedSourceUpdatedAt: source.updatedAt };
    const before = fs.readFileSync(b.disk);
    for (const expectedArchivedProjectAt of [undefined, "stale"]) {
      const rejected = await b.rawRequest("/command", { op: "task.merge", payload: { ...payload, expectedArchivedProjectAt } });
      assert.equal(rejected.status, 409);
      assert.deepEqual(fs.readFileSync(b.disk), before);
    }
    const [archived] = (await b.call("/state")).projects;
    await b.cmd("task.merge", { ...payload, expectedArchivedProjectAt: archived.updatedAt });
    assert.equal((await b.call("/state")).tasks[0].projectId, project.id);
    const [{ receipt }] = (await b.call("/state")).maintenance.recovery;
    await b.cmd("task.restoreReviewed", { id: source.id, receipt });
    await b.cmd("task.merge", { id: source.id, sourceId: target.id });
    assert.equal((await b.call("/state")).tasks[0].projectId, project.id);
  });

  test(host + " preserves malformed UTF-8 even inside a syntactically valid title", async t => {
    const b = board(t, host);
    await b.cmd("task.create", { title: "Synthetic" });
    const bytes = fs.readFileSync(b.disk);
    bytes[bytes.indexOf("Synthetic")] = 0xff;
    fs.writeFileSync(b.disk, bytes);
    b.restart();
    const dir = path.join(path.dirname(b.disk), "backups");
    assert.ok(fs.readdirSync(dir).some(name => fs.readFileSync(path.join(dir, name)).equals(bytes)));
    assert.ok(!(await b.call("/state")).tasks.some(task => task.title.includes("\ufffd")));
  });

  test(host + " rejects a lossy merge, then preserves only the applicable field locks on retry", async t => {
    const b = board(t, host);
    const create = async (title, steps) => {
      const { ticket } = await b.cmd("transcript.preview", { detached: true, manual: true });
      await b.cmd("transcript.apply", { ticket, fields: { title, goal: title, criteria: "", progress: 20,
        summary: "Update " + title, status: "in_progress", steps, files: [] } });
      return (await b.call("/state")).tasks.find(card => card.title === title);
    };
    const target = await create("Target", ["A", "B", "C", "D", "E"]);
    const source = await create("Source", ["E", "F"]);
    await b.cmd("task.update", { id: source.id, patch: { priority: "P0" }, lockFields: ["title", "priority", "goal", "goalObject"] });
    const payload = { id: target.id, sourceId: source.id };
    const before = fs.readFileSync(b.disk);
    const rejected = await b.rawRequest("/command", { op: "task.merge", payload });
    assert.equal(rejected.status, 400);
    assert.deepEqual(fs.readFileSync(b.disk), before);
    await b.cmd("task.update", { id: target.id, patch: { nextSteps: ["A", "B", "C", "E"] }, lockFields: ["tags"] });
    await b.cmd("task.merge", payload);
    b.restart();
    const [merged] = (await b.call("/state")).tasks;
    assert.deepEqual(merged.nextSteps, ["A", "B", "C", "E", "F"]);
    assert.equal(merged.title, "Target");
    assert.ok(merged.lockedFields.includes("tags"));
    assert.ok(!merged.lockedFields.some(field => ["title", "priority", "goal", "goalObject"].includes(field)));
  });
}

test("only an explicitly reviewed subset of the two tasks' suggestions can be merged", async t => {
  const b = board(t);
  const add = async (title, nextSteps) => {
    const task = await b.cmd("task.create", { title });
    return b.cmd("task.update", { id: task.id, patch: { nextSteps } });
  };
  const keep = ["one", "two", "three", "four", "five"];
  const target = await add("Keep", keep);
  const source = await add("Merge", ["six"]);
  const payload = { id: target.id, sourceId: source.id, expectedUpdatedAt: target.updatedAt,
    expectedSourceUpdatedAt: source.updatedAt, keepNextSteps: ["one", "six"] };
  const tryMerge = extra => b.rawRequest("/command", { op: "task.merge", payload: { ...payload, ...extra } });
  for (const keepNextSteps of [[], ["one", "one"], ["unknown"], [...keep, "six"], true])
    assert.equal((await tryMerge({ keepNextSteps })).status, 400);
  for (const expectedUpdatedAt of [null, true, "old"]) assert.equal((await tryMerge({ expectedUpdatedAt })).status, 409);
  assert.equal((await tryMerge({})).status, 200);
  assert.deepEqual((await b.call("/state")).tasks[0].nextSteps, payload.keepNextSteps);
});

for (const field of ["ignoredSessions", "suppressedSessions", "excludeWorkspaces"]) {
  test("a damaged " + field + " cannot opt sessions into background AI", async t => {
    const b = board(t, "dsh");
    await b.cmd("task.create", { title: "Before" });
    const raw = JSON.parse(fs.readFileSync(b.disk, "utf8"));
    Object.assign(raw.settings, { aiEnabled: true, autoScan: true });
    (field === "excludeWorkspaces" ? raw.settings : raw)[field] = { "sample-exclusion": true };
    const bytes = Buffer.from(JSON.stringify(raw));
    fs.writeFileSync(b.disk, bytes);
    b.restart();
    const view = await b.call("/state");
    assert.equal(view.settings.aiEnabled, false);
    assert.equal(view.settings.autoScan, false);
    assert.equal(view.storage.partialBackup, true);
    assert.deepEqual(preimages(b.disk), [bytes]);
    await b.cmd("task.create", { title: "Manual still works" });
    b.restart();
    assert.equal((await b.call("/state")).settings.aiEnabled, false);
    assert.equal((await b.call("/state")).tasks.length, 2);
  });
}
