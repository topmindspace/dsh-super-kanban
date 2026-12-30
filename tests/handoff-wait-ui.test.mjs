import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

const api = { React: { Component: class {} }, document: { documentElement: { lang: "zh" } } };
vm.runInNewContext(assembleClient({ web: true }), api);
const card = { id: "route", title: "Venue map", createdAt: "born", updatedAt: "v1", status: "blocked",
  notes: "Keep these notes", followUpDate: "2027-04-15", dueDate: "2027-05-01" };
const board = { storage: { boardId: "exhibition" }, capabilities: { handoffWait: true }, tasks: [card] };
const draft = { who: "Print desk", what: "Proof", followUpDate: "2027-04-12" };
const record = { id: card.id, createdAt: card.createdAt, ...draft, revision: "first" };
const waiting = { ...board, handoffWaits: [record] };
const send = (review, data, task, value) => api.handoffWaitPayload(review, data, task, value, "2027-04-10");

test("an optional wait belongs to one card lifetime and is separate from notes, status and ordinary reminders", () => {
  const before = structuredClone(waiting);
  assert.equal(api.handoffWaitFor(board, card), null);
  assert.equal(api.handoffWaitFor(waiting, card), record);
  assert.equal(api.handoffWaitFor(waiting, { ...card, id: "twin" }), null);
  assert.equal(api.handoffWaitFor(waiting, { ...card, createdAt: "reused" }), null);
  const review = api.handoffWaitReview(board, card);
  const payload = send(review, board, card, { ...draft, who: " Print desk ", notes: "Private draft" });
  assert.deepEqual(structuredClone(payload), { boardId: board.storage.boardId, id: card.id,
    expectedCreatedAt: card.createdAt, expectedUpdatedAt: card.updatedAt, expectedRevision: null, wait: draft });
  assert.equal(send(review, board, card, null), null);
  assert.deepEqual(waiting, before);
});

test("no inferred dates, empty waits, malformed values or silent deletion", () => {
  const review = api.handoffWaitReview(board, card);
  const fresh = input => send(review, board, card, { who: "", what: "", followUpDate: "", ...input });
  for (const input of [{ who: "Volunteer" }, { what: "Room number" }, { followUpDate: "2027-04-10" }])
    assert.deepEqual(structuredClone(fresh(input).wait), { who: "", what: "", followUpDate: "", ...input });
  for (const input of [{}, { who: " ", what: "   " }, { who: "x".repeat(81) }, { what: "x".repeat(281) },
    { followUpDate: "2027-02-29" }, { followUpDate: "2027-04-09" }]) assert.equal(fresh(input), null);
  const current = api.handoffWaitReview(waiting, card);
  assert.equal(send(current, waiting, card, { who: "", what: "", followUpDate: "" }), null);
  assert.equal(send(current, waiting, card, draft), null);
  const changed = send(current, waiting, card, { ...draft, followUpDate: "" });
  assert.deepEqual(structuredClone(changed.wait), { ...draft, followUpDate: "" });
  assert.equal(changed.expectedRevision, record.revision);
});

test("stale edits and stale ends cannot borrow newer board, card or waiting revisions", () => {
  const review = api.handoffWaitReview(waiting, card);
  const changed = { ...draft, what: "Different print" };
  for (const value of [changed, null]) {
    for (const delta of [{ storage: { boardId: "another" } }, { storage: { ...board.storage, writable: false } },
      { capabilities: {} }, { handoffWaitUnavailable: true }, { handoffWaits: [] }, { handoffWaits: [{ ...record, revision: "next" }] }])
      assert.equal(send(review, { ...waiting, ...delta }, card, value), null);
    for (const delta of [{ id: "twin" }, { createdAt: "replacement" }, { updatedAt: "new" },
      { title: "Another" }, { archived: true }, { status: "done" }])
      assert.equal(send(review, waiting, { ...card, ...delta }, value), null);
  }
  assert.equal(send(api.handoffWaitReview(board, card), waiting, card, changed), null);
  const ended = { ...board, handoffWaitRevisions: { [card.id]: "ended" } };
  assert.equal(send(api.handoffWaitReview(board, card), ended, card, changed), null);
  assert.equal(send(api.handoffWaitReview(ended, card), ended, card, changed).expectedRevision, "ended");
  for (const delta of [{}, { archived: true }, { status: "done" }]) {
    const current = { ...card, ...delta };
    const choice = api.handoffWaitReview(waiting, current);
    assert.equal(send(choice, waiting, current, null).wait, null);
    assert.equal(!!send(choice, waiting, current, changed), !delta.archived && delta.status !== "done");
  }
});
