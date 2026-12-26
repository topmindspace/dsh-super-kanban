import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const src = ["task-views.js", "board-page.js"].map(name =>
  readFileSync(new URL("../client/" + name, import.meta.url), "utf8")).join("\n");
// Exercise production receipt rules without a live DSH host, a browser profile or storage.
const { same, read, rendered, store, owner } = vm.runInNewContext(src +
  "\n;({ same:sameCreatedCard, read:reconcileCreatedRead, rendered:renderedCreatedCard, store:createdReceiptStoreFor, owner:createdReceiptForOwner })",
  { createStore(initial) { let value = initial; return { get: () => value, set: v => { value = v; } }; } });
const receipt = { id:"a", createdAt:"r", title:"Same title", owner:"session-a", key:1, phase:"checking" };
const target = { id:"a", createdAt:"r", title:"Same title" };

test("creation receipts match identities, not titles, and never retarget a replaced card", () => {
  assert.ok(same(receipt, target));
  assert.ok(same(receipt, { ...target, title:"Renamed" }));
  assert.ok(!same(receipt, { ...target, id:"b" }));
  assert.ok(!same(receipt, { ...target, createdAt:"different" }));
  assert.ok(!same(receipt, undefined));
  assert.ok(!same(receipt, { ...target, createdAt: undefined }));
  assert.ok(!same({ ...receipt, createdAt: undefined }, target));
  assert.ok(same({ ...receipt, createdAt: undefined }, { ...target, createdAt: undefined }));
});

test("only the latest receipt may be reconciled; a successful write can retry reading without creating again", () => {
  const waiting = read(receipt, receipt, null); assert.equal(waiting.phase, "waiting");
  assert.equal(read(waiting, receipt, {}), waiting);
  assert.equal(read(waiting, receipt, { tasks:[target] }).phase, "checking");
  assert.equal(read(receipt, receipt, { tasks:[{ ...target, id:"b" }] }).phase, "gone");
  assert.equal(read(receipt, receipt, { tasks:[{ ...target, createdAt:"new" }] }).phase, "gone");
  const newer = { ...receipt, id:"new", key:2 };
  assert.equal(read(newer, receipt, { tasks:[] }), newer);
  for (const phase of ["view","filtered","gone"]) {
    const ready = { ...receipt, phase }; assert.equal(read(ready, receipt, null), ready);
  }
  assert.equal(read(null, receipt, { tasks:[target] }), null);
});

test("only actual painted result rows count as on the page; titles and CSS selector characters are irrelevant", () => {
  const row = (id, painted) => ({ getAttribute(name) { assert.equal(name,"data-task-id"); return id; }, getClientRects: () => painted ? [{}] : [] });
  const root = { querySelectorAll(selector) { assert.equal(selector,"[data-task-id]"); return [row("a",false), row('x"]b',true)]; } };
  assert.equal(rendered(root, "a"), false); assert.equal(rendered(root, "missing"), false);
  assert.equal(rendered(root,'x"]b'), true); assert.equal(rendered(null,"a"), false);
});

test("a write settling after the surface unmounts remains in its one origin slot, not another session or surface", () => {
  const page = store("page"), origin = store("side");
  assert.equal(store("unknown"), page); assert.notEqual(page,origin);
  origin.set(receipt);
  assert.equal(owner(store("side").get(),"session-a"),receipt);
  assert.equal(owner(store("side").get(),"session-b"),null);
  assert.equal(owner(page.get(),""),null);
  const next = { ...receipt, key:2, owner:"session-b" };
  origin.set(next);
  assert.equal(owner(origin.get(),"session-a"),null);
  assert.equal(owner(origin.get(),"session-b"),next);
});
