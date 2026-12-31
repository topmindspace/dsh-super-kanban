import assert from "node:assert/strict";
import test from "node:test";
import { dshUpdates, miniMaxUpdate } from "../scripts/check-host-updates.mjs";

const refs = (...versions) => versions.map(v => "a".repeat(40) + "\trefs/tags/dsh-v" + v).join("\n");

test("DSH tracks parallel releases independently of admission, even beyond the supported major", () => {
  const old = ["0.2.4", "0.3.0-alpha.1", "0.3.0-rc.5", "0.4.0-rc.1", "0.4.0-rc.2", "0.4.1-alpha.1"];
  const reviewed = ["0.3.0-rc.5", "0.4.0-rc.2", "0.4.1-alpha.1"];
  assert.deepEqual(dshUpdates(refs(...old)), { latest: "0.4.1-alpha.1", pending: [] });
  assert.deepEqual(dshUpdates(refs(...old, "0.4.0-rc.3", "0.4.0", "0.3.1-alpha.1", "0.4.0-rc.10"), reviewed), {
    latest: "0.4.1-alpha.1", pending: ["0.4.0", "0.4.0-rc.10", "0.4.0-rc.3", "0.3.1-alpha.1"],
  });
  assert.deepEqual(dshUpdates(refs(...old, "0.5.0-beta.1", "1.0.0-alpha.1"), reviewed).pending,
    ["1.0.0-alpha.1", "0.5.0-beta.1"]);
  assert.throws(() => dshUpdates(refs("0.2.3"), reviewed));
  for (const invalid of [[], ">=0.2.1-rc.5 <1.0.0-0", ["0.2.4"], ["0.3.0-alpha.1", "0.3.0-rc.5"], [">=0.5.0"]]) {
    assert.throws(() => dshUpdates(refs(...old), invalid));
  }
});

const guide = `Requires MiniMax Code 3.1.20 on macOS
## Tested environment
**0.2.4 trial on MiniMax Code 3.1.31, macOS arm64.**
- **MiniMax Code 3.1.9 on macOS arm64.**
- **MiniMax Code 3.2.1 on Windows.**
## Roadmap
MiniMax Code 4.0.0, macOS
`;

test("MiniMax compares the top-level macOS feed version only with tested Mac releases", () => {
  assert.deepEqual(miniMaxUpdate("version: 3.1.32\r\nfiles:\r\n  version: 0.1.0", guide),
    { latest: "3.1.32", tested: "3.1.31", pending: true });
  assert.equal(miniMaxUpdate("version: '3.1.31'", guide).pending, false);
  assert.equal(miniMaxUpdate("version: 3.1.30", guide).pending, false);
  for (const feed of ["", "version: 3.1.032", "version: 3.1.32-beta", "version: 3.1.32\nversion: 3.1.33"]) {
    assert.throws(() => miniMaxUpdate(feed, guide));
  }
  assert.throws(() => miniMaxUpdate("version: 3.1.32", guide.replaceAll("macOS", "Windows")));
});
