import test from "node:test";
import assert from "node:assert/strict";
import { constants, zstdCompressSync } from "node:zlib";
import { decompressSessionBuffer } from "../server/sessions.mjs";

for (const complete of [false, true]) test(`${complete ? "strict native preflight" : "ordinary scan"} keeps tiny real frames in proportion to their decoded bytes`, t => {
  const one = '{"type":"turn/start","seq":2,"time":1,"data":{}}\n';
  const count = 1800, expected = one.repeat(count), length = Buffer.byteLength(expected);
  const input = Buffer.concat(Array(count).fill(zstdCompressSync(Buffer.from(one))));
  let retained = 0;
  const concat = Buffer.concat;
  t.mock.method(Buffer,"concat",function (parts, size) {
    // Observe the actual distinct backing allocations still retained at final
    // assembly, not process RSS, timing, or the visible length of each view.
    if (size === length) {
      const owners = new Set(parts.map(part => part.buffer));
      retained = Math.max(retained, [...owners].reduce((n,buffer) => n + buffer.byteLength, 0));
    }
    return concat.call(this, parts, size);
  });
  assert.equal(decompressSessionBuffer(input,{complete}),expected);
  assert.ok(retained <= length * 2 + 64 * 1024, `retained ${retained} bytes for ${length}`);
  t.diagnostic(`${count} frames: ${length} decoded bytes, ${retained} backing bytes at assembly`);
});

test("mixed empty/large/small frames and multibyte text spanning frames retain exact UTF-8", () => {
  const first = Buffer.from("x".repeat(32767)+"绿🌱尾");
  const tail = Buffer.from("z".repeat(80000)+"尾");
  // Split in the middle of both a multibyte character and the collector page.
  const pieces = [first.subarray(0,32768), Buffer.alloc(0), first.subarray(32768,32772),
    first.subarray(32772),tail.subarray(0,4),tail.subarray(4),Buffer.alloc(0)];
  const input = Buffer.concat(pieces.map(part=>zstdCompressSync(part)));
  const expected = Buffer.concat([first,tail]).toString("utf8");
  for (const complete of [false,true]) assert.equal(decompressSessionBuffer(input,{complete}),expected);
});

test("RLE, multiple blocks, checksums and truncated tails have exact frame boundaries", () => {
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
  const rle = Buffer.concat([magic, Buffer.from([32, 9, (9 << 3) | 3, 0, 0, 65])]);
  const text = "a sample line\n".repeat(28_000);
  const frame = zstdCompressSync(text, { params: {
    [constants.ZSTD_c_checksumFlag]: 1, [constants.ZSTD_c_contentSizeFlag]: 0,
  } });
  const all = Buffer.concat([rle, frame]);
  const expected = "A".repeat(9) + text;
  for (const complete of [false, true]) assert.equal(decompressSessionBuffer(all, { complete }), expected);
  for (const tail of [frame.subarray(0, 4), frame.subarray(0, -1), Buffer.from([0])]) {
    const damaged = Buffer.concat([all, tail]);
    assert.equal(decompressSessionBuffer(damaged), expected);
    assert.throws(() => decompressSessionBuffer(damaged, { complete: true }));
  }
});
