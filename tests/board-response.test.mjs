import test from "node:test";
import assert from "node:assert/strict";
import { createBoardResponse } from "../server/board-response.mjs";

test("idle polling skips projection and respects display, task, classification and scan changes", () => {
  const send = createBoardResponse();
  let calls = 0;
  let title = "Original";
  const context = {
    tasks: [{ id: "a", updatedAt: "1" }], metadata: { count: 1 }, casual: new Set(),
    projection: {
      revision: () => title,
      tasks: (rows) => { calls++; return rows.map((row) => ({ ...row, title })); },
    },
    language: "en", scanning: false,
  };
  function poll(tag) {
    const res = {
      writeHead(status, headers) { this.status = status; this.tag = headers.ETag; },
      end(body) { this.body = body; },
    };
    send({ headers: { "if-none-match": tag } }, res, context);
    return res;
  }
  let last = poll();
  assert.equal(last.status, 200);
  assert.equal(poll(last.tag).status, 304);
  assert.equal(calls, 1);
  for (const change of [
    () => { title = "Translated"; },
    () => { context.tasks[0].updatedAt = "2"; },
    () => { context.metadata.count = 2; },
    () => { context.casual.add("a"); },
  ]) {
    change();
    last = poll(last.tag);
    assert.equal(last.status, 200);
    assert.equal(JSON.parse(last.body).tasks[0].title, title);
    assert.equal(poll(last.tag).status, 304);
  }
  assert.equal(calls, 5);
  context.language = "zh";
  assert.equal(poll(last.tag).status, 304);
  assert.equal(calls, 6);
  context.scanning = true;
  context.tasks[0].interim = true;
  last = poll(last.tag);
  assert.equal(last.status, 200);
  assert.equal(JSON.parse(last.body).tasks[0].interim, true);
  assert.equal(poll(last.tag).status, 304);
  assert.equal(calls, 8);
});

test("board response matches multi-tag If-None-Match headers and keeps per-language cache slots", () => {
  const send = createBoardResponse();
  let calls = 0;
  const ctx = {
    tasks: [{ id: "a", updatedAt: "1" }],
    metadata: { count: 1 },
    casual: new Set(),
    projection: {
      revision: () => "v1",
      tasks: (rows) => { calls++; return rows; },
    },
    language: "zh",
    scanning: false,
  };
  const poll = (tag) => {
    const res = {
      writeHead(status, headers) { this.status = status; this.tag = headers.ETag; },
      end(body) { this.body = body; },
    };
    send({ headers: tag ? { "if-none-match": tag } : {} }, res, ctx);
    return res;
  };
  const zhRes = poll();
  assert.equal(zhRes.status, 200);
  assert.equal(poll(`W/"other", ${zhRes.tag}`).status, 304);
  const strong = zhRes.tag.slice(2);
  assert.equal(poll(`"a,b", ${strong}`).status, 304);
  assert.equal(calls, 1);
  assert.equal(poll(`"other-${strong.slice(1)}`).status, 200);
  assert.equal(poll("*").status, 304);
  ctx.language = "en";
  const enRes = poll();
  assert.equal(enRes.status, 200);
  ctx.language = "zh";
  // Switching back to zh hits the per-language slot without recomputing projection
  const callsBefore = calls;
  assert.equal(poll(zhRes.tag).status, 304);
  assert.equal(calls, callsBefore);
});
