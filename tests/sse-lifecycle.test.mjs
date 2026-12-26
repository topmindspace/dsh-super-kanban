import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createSseHub } from "../server/sse.mjs";

function stream(onWrite) {
  const req = new EventEmitter(), res = new EventEmitter();
  Object.assign(res, {
    chunks: [], writableLength: 0, ends: 0,
    writeHead(status) { this.status = status; },
    write(chunk) { this.chunks.push(chunk); return onWrite?.(this) ?? true; },
    end() { this.ends++; this.writableEnded = true; },
  });
  return { req, res };
}
function hub(options = {}) {
  return createSseHub({ getScanState: () => ({ running: true }), getTaskCount: () => 2, maxClients: 1, ...options });
}

test("a blocked first frame is dropped without writing a second frame or holding a subscriber slot", () => {
  const sse = hub();
  const stalled = stream(() => false);
  try {
    sse.handleSse(stalled.req, stalled.res);
    assert.equal(stalled.res.chunks.length, 1);
    assert.match(stalled.res.chunks[0], /^event: scan/);
    assert.equal(stalled.res.ends, 1);
    const replacement = stream();
    sse.handleSse(replacement.req, replacement.res);
    assert.equal(replacement.res.status, 200);
    assert.equal(replacement.res.chunks.length, 2);
    stalled.req.emit("error", new Error("socket closed"));
    sse.emitChanged("task");
    assert.equal(stalled.res.ends, 1);
    assert.equal(replacement.res.chunks.length, 3);
  } finally { sse.closeAll(); }
});

test("stream bootstrap observes the same buffered-byte cap as an established stream", () => {
  const sse = hub({ maxBufferBytes: 256 });
  const buffered = stream(res => { res.writableLength = 257; return true; });
  try {
    sse.handleSse(buffered.req, buffered.res);
    assert.equal(buffered.res.chunks.length, 1);
    assert.equal(buffered.res.ends, 1);
  } finally { sse.closeAll(); }
});

test("normal streams retain frame order, and an old close does not evict the new stream", () => {
  const sse = hub();
  const first = stream(), second = stream();
  try {
    sse.handleSse(first.req, first.res);
    assert.match(first.res.chunks[0], /^event: scan/);
    assert.match(first.res.chunks[1], /^event: changed\ndata: .*"reason":"init"/);
    first.res.emit("close");
    sse.handleSse(second.req, second.res);
    first.req.emit("close");
    sse.emitChanged("task");
    assert.equal(first.res.ends, 1);
    assert.match(second.res.chunks[2], /"reason":"task"/);
  } finally { sse.closeAll(); }
});


test("backpressure closes the stalled transport rather than queuing an EOF behind buffered output", () => {
  const sse = hub();
  const request = stream(res => res.chunks.length < 3);
  request.res.destroy = function () { this.destroyed = true; this.emit("close"); };
  try {
    sse.handleSse(request.req, request.res);
    assert.equal(request.res.destroyed, undefined);
    sse.emitChanged("task");
    assert.equal(request.res.destroyed, true);
    assert.equal(request.res.ends, 0);
    sse.emitChanged("task");
    assert.equal(request.res.chunks.length, 3);
    const replacement = stream();
    sse.handleSse(replacement.req, replacement.res);
    assert.equal(replacement.res.status, 200);
  } finally { sse.closeAll(); }
});

test("a Node stream that reaches highWaterMark waits for drain and keeps ordered frames", () => {
  const sse = hub();
  const slow = stream(res => {
    if (res.chunks.length !== 1) return true;
    res.writableLength = 16384;
    res.writableNeedDrain = true;
    return false;
  });
  try {
    sse.handleSse(slow.req, slow.res);
    sse.emitChanged("task");
    assert.equal(slow.res.chunks.length, 1);
    assert.equal(slow.res.ends, 0);
    slow.res.writableNeedDrain = false;
    slow.res.writableLength = 0;
    slow.res.emit("drain");
    assert.equal(slow.res.chunks.length, 3);
    assert.match(slow.res.chunks[1], /"reason":"init"/);
    assert.match(slow.res.chunks[2], /"reason":"task"/);
    assert.equal(slow.res.listenerCount("drain"), 0);
  } finally { sse.closeAll(); }
});
test("pending SSE frames count toward the byte cap when a client cannot drain", () => {
  const sse = hub({maxBufferBytes:1024});
  const slow = stream(res => { res.writableNeedDrain = true; return false; });
  try {
    sse.handleSse(slow.req,slow.res);
    assert.equal(slow.res.ends,0);
    sse.emitChanged("x".repeat(1100));
    assert.equal(slow.res.ends,1);
    assert.equal(slow.res.listenerCount("drain"),0);
  } finally { sse.closeAll(); }
});

test("a blocked subscriber cannot hold the last slot indefinitely below the byte cap", async () => {
  const sse = hub({ drainTimeoutMs: 10 });
  const slow = stream(res => { res.writableNeedDrain = true; return false; });
  try {
    sse.handleSse(slow.req, slow.res);
    await new Promise(resolve => setTimeout(resolve, 35));
    assert.equal(slow.res.ends, 1);
    assert.equal(slow.res.listenerCount("drain"), 0);
    const replacement = stream();
    sse.handleSse(replacement.req, replacement.res);
    assert.equal(replacement.res.status, 200);
  } finally { sse.closeAll(); }
});
