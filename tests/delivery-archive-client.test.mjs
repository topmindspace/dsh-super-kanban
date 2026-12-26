import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

function harness(extra = {}) {
  const source = readFileSync(new URL("../client/delivery-archive.js", import.meta.url), "utf8");
  return vm.runInNewContext(source + "\n;({deliveryBase64,deliveryCopyBytes,deliveryLineDelta,deliveryRasterMime," +
    "deliveryTextResult,deliveryReadArchive,downloadArchive})", {
    crypto: webcrypto, atob, btoa, TextDecoder, Blob, ...extra,
  });
}
const { deliveryBase64, deliveryCopyBytes, deliveryLineDelta, deliveryRasterMime, deliveryTextResult } = harness();
const meta = bytes => ({ name: "review.bin", sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length });
const text = value => Buffer.from(value, "utf8");

test("empty, binary and chunk boundary files round-trip exactly, invalid receipts and damaged bytes fail", async () => {
  for (const size of [0, 1, 2, 3, 24575, 24576, 24577, 49159]) {
    const source = Buffer.alloc(size);
    for (let i = 0; i < source.length; i++) source[i] = i & 255;
    const base64 = deliveryBase64(source);
    assert.equal(base64, source.toString("base64"));
    const file = meta(source);
    assert.deepEqual(Buffer.from(await deliveryCopyBytes(file, { base64 })), source);
    await assert.rejects(deliveryCopyBytes({ ...file, sha256: "0".repeat(64) }, { base64 }));
    await assert.rejects(deliveryCopyBytes({ ...file, size: size + 1 }, { base64 }));
  }
  await assert.rejects(deliveryCopyBytes(meta(text("file")), { base64: "QQ=!" }));
  await assert.rejects(deliveryCopyBytes({ size: 16 * 1024 * 1024 + 1 }, { base64: "" }));
});

test("a download is inert bytes with a filename, never an inline document or a link to the referenced path", async () => {
  const src = text("<svg>sample</svg>");
  const file = meta(src);
  let clicked = 0, revoked = 0, blob;
  const anchor = { click() { clicked++; } };
  const { downloadArchive } = harness({
    document: { createElement(tag) { assert.equal(tag, "a"); return anchor; } },
    URL: { createObjectURL(data) { blob = data; return "blob:inert"; },
      revokeObjectURL(value) { assert.equal(value, "blob:inert"); revoked++; } },
    setTimeout(callback) { callback(); },
  });
  await downloadArchive(file, deliveryBase64(src));
  assert.equal(clicked, 1);
  assert.equal(revoked, 1);
  assert.equal(anchor.download, file.name);
  assert.equal(anchor.href, "blob:inert");
  assert.equal(blob.type, "application/octet-stream");
  assert.deepEqual(Buffer.from(await blob.arrayBuffer()), src);
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(downloadArchive(file, deliveryBase64(src), stop.signal));
  await assert.rejects(downloadArchive(file, deliveryBase64(text("wrong"))));
  assert.equal(clicked, 1);
});

test("comparison reads pin the exact revision and archive id and use no path as a request URL", async () => {
  const data = text("first\nsecond\n");
  const row = { seriesKey: "reported", task: { id: "t", createdAt: "a", updatedAt: "b", notes: "private" } };
  const file = { ...meta(data), versionId: "v1", archiveId: "stored" };
  const { deliveryReadArchive } = harness({ apiRequest(url, options) {
    assert.equal(url, "/delivery-files");
    assert.equal(options.method, "POST");
    assert.deepEqual(JSON.parse(options.body), { id: "t", action: "read", expectedCreatedAt: "a",
      expectedUpdatedAt: "b", key: "reported", versionId: "v1", archiveId: "stored" });
    return { base64: deliveryBase64(data) };
  } });
  const signal = new AbortController().signal;
  assert.deepEqual(Buffer.from(await deliveryReadArchive(row, file, signal)), data);
});

test("text reports exact inserts and deletes with line numbers, unchanged context, gaps, and stable reversals", () => {
  const old = "A\r\nB\r\nC\r\nD\r\nE\r\nF\r\nG\r\nH\r\nI\r\nJ\r\nK\r\n";
  const next = "A\nβ\nC\nD\nE\nF\nG\nH\nI\nJ\n末行\n附录\n";
  const changes = deliveryLineDelta(old, next);
  assert.deepEqual([changes.added, changes.removed, changes.partial], [3, 2, false]);
  assert.deepEqual(Array.from(changes.lines.filter(row => row.kind === "remove"), row => row.old), [2, 11]);
  assert.deepEqual(Array.from(changes.lines.filter(row => row.kind === "add"), row => row.next), [2, 11, 12]);
  assert.deepEqual(Array.from(changes.lines.filter(row => row.kind === "same"), row => row.text), ["A", "C", "D", "I", "J"]);
  assert.equal(changes.lines.filter(row => row.kind === "gap").length, 1);
  const reverse = deliveryLineDelta(next, old);
  assert.deepEqual([reverse.added, reverse.removed], [changes.removed, changes.added]);
  assert.equal(deliveryLineDelta("x\nx\ny", "x\ny").removed, 1);
  assert.equal(deliveryLineDelta("", "hello\n").added, 1);
  assert.equal(deliveryLineDelta("x\r\ny", "x\ny\n").lines.length, 0);
});

test("binary, malformed UTF-8, huge matrices and enormous lines stay within display limits", () => {
  assert.equal(deliveryTextResult(text("ok"), Buffer.from([255, 255])).type, "binary");
  assert.equal(deliveryTextResult(text("a\0b"), text("b")).type, "binary");
  assert.equal(deliveryTextResult(Buffer.alloc(512 * 1024 + 1, 65), text("small")).type, "large");
  assert.equal(deliveryTextResult(text("x\n".repeat(1800)), text("y\n".repeat(1800))).type, "large");
  const huge = "unchanged\n".repeat(10000);
  const trimmed = deliveryLineDelta(huge + "one", huge + "two");
  assert.deepEqual([trimmed.added, trimmed.removed, trimmed.partial], [1, 1, false]);
  const capped = deliveryLineDelta("", "a\n".repeat(500));
  assert.equal(capped.partial, true);
  assert.equal(capped.added, 500);
  assert.ok(capped.lines.length <= 240);
  assert.ok(deliveryLineDelta("old", "b".repeat(4000)).partial);
});

test("raster preview only recognizes bounded PNG/JPEG signatures, never inline SVG", () => {
  assert.equal(deliveryRasterMime(text("<svg/>")), "");
  assert.equal(deliveryRasterMime(Buffer.from([255, 216, 255])), "");
  const png = Buffer.alloc(33);
  Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(png);
  png.writeUInt32BE(60, 16); png.writeUInt32BE(30, 20);
  assert.equal(deliveryRasterMime(png), "image/png");
  png.writeUInt32BE(12000, 16);
  assert.equal(deliveryRasterMime(png), "");
  const jpeg = Buffer.from([255, 216, 255, 192, 0, 8, 8, 0, 32, 0, 48, 0]);
  assert.equal(deliveryRasterMime(jpeg), "image/jpeg");
  jpeg.writeUInt16BE(0xffff, 7);
  assert.equal(deliveryRasterMime(jpeg), "");
});
