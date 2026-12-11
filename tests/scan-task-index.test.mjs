import assert from "node:assert/strict";
import test from "node:test";
import { createScanTaskIndex, matchSplitSubjects } from "../server/scan-task-index.mjs";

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

test("split subjects may narrow or reorder, but duplicate input/owners and ambiguous expansions are refused atomically", () => {
  const one={id:"one",title:"One"},two={id:"two",title:"Two"},newRow={title:"Three"};
  assert.deepEqual(matchSplitSubjects([two],[one,two],true),[two]);
  assert.deepEqual(matchSplitSubjects([two,newRow,one],[one,two],true),[two,null,one]);
  assert.equal(matchSplitSubjects([two,newRow],[one,two],true),null);
  assert.equal(matchSplitSubjects([two,two],[one,two],true),null);
  assert.equal(matchSplitSubjects([one],[one,{...one,id:"copy"}],true),null);
  assert.equal(matchSplitSubjects([two,newRow],[two],false),null);
});
