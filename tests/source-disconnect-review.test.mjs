import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const projectId = "p_" + randomUUID();
const key = { scope: "project:" + projectId, tool: "opencode", directory: path.resolve("fixture", "source") };
const sibling = { ...key, tool: "claude" };
function fixture(t) {
  const f = cardFixture({ createKanbanService, createEmptyState, createStore }, 1, state => {
    state.projects = [{ id: projectId, name: "Fixture project" }];
    state.localSources = [{ ...key, ignored: ["only-a", "only-b"] }, { ...sibling, ignored: ["other"] }];
    state.tasks[0].projectId = projectId;
    state.tasks[0].externalRefs = [{ tool: key.tool, directory: key.directory, nativeId: "kept", title: "Linked snapshot", at: Date.now() }];
  });
  t.after(f.dispose); return f;
}

test("disconnect compares exactly the reviewed ignore ledger: same count with different IDs or order cannot delete it", async t => {
  const f = fixture(t), before = f.disk();
  for (const expectedIgnored of [["only-a", "wrong"], ["only-b", "only-a"], ["only-a"], []]) {
    const result = await f.command("source.disconnect", { ...key, expectedIgnored });
    assert.equal(result.status, 409); assert.equal(result.data.error, "revision-conflict");
    assert.deepEqual(f.disk(), before);
  }
  await f.command("source.restoreIgnored", { ...key, nativeId: "only-b" });
  const stale = await f.command("source.disconnect", { ...key, expectedIgnored: ["only-a", "only-b"] });
  assert.equal(stale.status, 409); assert.deepEqual(f.disk().localSources[0].ignored, ["only-a"]);
});

test("a reviewed disconnect affects only its displayed connection; cards and linked snapshots survive", async t => {
  const f = fixture(t), cards = f.disk().tasks;
  assert.equal((await f.command("source.restoreIgnored", { ...sibling, nativeId: "other" })).status, 200);
  assert.equal((await f.command("source.autoRefresh", { ...sibling, enabled: true })).status, 200);
  const protectedSibling = f.disk().localSources.find(s => s.tool === sibling.tool);
  assert.equal((await f.command("source.disconnect", { ...key, expectedIgnored: ["only-a", "only-b"] })).status, 200);
  f.restart();
  assert.deepEqual(f.disk().tasks, cards);
  assert.deepEqual(f.disk().localSources, [protectedSibling]);
  assert.equal((await f.command("source.disconnect", sibling)).status, 200, "legacy caller with only a connection key");
});

test("malformed ignore preconditions cannot turn into an unconditional disconnect", async t => {
  const f = fixture(t), before = f.disk();
  for (const expectedIgnored of [null, {}, "only-a", ["not a native id"], Array(501).fill("a")]) {
    const result = await f.command("source.disconnect", { ...key, expectedIgnored });
    assert.equal(result.status, 400); assert.deepEqual(f.disk(), before);
  }
});

test("a restored foreign directory can be disconnected by its stored key without touching a native sibling", async t => {
  const foreign = { ...key, directory: process.platform === "win32" ? "/fixture/source" : "D:\\fixture\\source" };
  const native = { ...key, directory: path.resolve(foreign.directory) };
  const f = cardFixture({ createKanbanService, createEmptyState, createStore }, 1, state => {
    state.projects = [{ id: projectId, name: "Fixture project" }];
    state.localSources = [native, foreign].map(connection => ({ ...connection, ignored: [] }));
  });
  t.after(f.dispose);
  assert.equal((await f.command("source.autoRefresh", { ...foreign, enabled: true })).status, 400);
  assert.equal((await f.command("source.disconnect", { ...foreign, expectedIgnored: [] })).status, 200);
  assert.deepEqual(f.disk().localSources, [{ ...native, ignored: [] }]);
});
