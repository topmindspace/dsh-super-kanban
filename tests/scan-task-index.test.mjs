import assert from "node:assert/strict";
import test from "node:test";
import { createScanTaskIndex } from "../server/scan-task-index.mjs";

test("scan lookups preserve board order and separate bindings from review ownership", () => {
  const archived = { id: "archived", primarySessionId: "source", archived: true };
  const legacy = { id: "legacy", sessions: [{ id: "source" }, { id: "another" }] };
  const supporting = { id: "supporting", primarySessionId: "other", sessions: [{ id: "source" }] };
  const primary = { id: "primary", primarySessionId: "source" };
  let tasks = [archived, legacy, supporting, primary];
  const index = createScanTaskIndex(() => tasks);

  assert.equal(index.bySession("source"), legacy);
  assert.equal(index.reviewOwner("source"), primary);
  assert.equal(index.reviewOwner("another"), legacy);
  assert.equal(index.reviewOwner("other"), supporting);
  assert.equal(index.byId("archived"), archived);

  legacy.primarySessionId = "source";
  index.invalidate();
  assert.equal(index.reviewOwner("source"), legacy);
  assert.equal(index.reviewOwner("another"), null);
  assert.equal(index.bySession("another"), legacy);

  tasks = [archived];
  assert.equal(index.bySession("source"), archived);
  assert.equal(index.reviewOwner("source"), null);
  assert.equal(index.byId("legacy"), null);

  tasks.push(primary);
  index.add(primary);
  assert.equal(index.bySession("source"), primary);
  assert.equal(index.reviewOwner("source"), primary);
  assert.equal(index.byId("primary"), primary);
});
