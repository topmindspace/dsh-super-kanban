// Only for trusted, locally supplied archives. The sidecar checks integrity,
// not the identity of the person who provided both files.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";
import { unzipSync } from "fflate";

export function unpackTestApp(archive, root, name) {
  const path = resolve(archive);
  const filename = basename(path);
  const sidecar = path + ".sha256";
  const checksums = fs.readFileSync(fs.existsSync(sidecar) ? sidecar : join(dirname(path), "SHA256SUMS.txt"), "utf8");
  const records = checksums.split(/\r?\n/).map(line => /^([a-f0-9]{64}) [ *](.+)$/.exec(line))
    .filter(record => record?.[2] === filename);
  assert.equal(records.length, 1, "Expected exactly one trusted checksum for " + filename);
  const info = fs.lstatSync(path);
  assert.ok(info.isFile() && info.size > 0 && info.size <= 64 * 1024 ** 2, "Unexpected archive type or size");
  const bytes = fs.readFileSync(path);
  const digest = createHash("sha256").update(bytes).digest("hex");
  assert.equal(digest, records[0][1]);
  const pluginRoot = join(root, name, "super-kanban");
  const seen = new Set();
  let total = 0;
  const files = unzipSync(bytes, { filter({ name: relative, originalSize }) {
    const key = relative.toLowerCase();
    assert.ok(!seen.has(key) && seen.size < 1024, "Duplicate path or too many files");
    seen.add(key);
    total += originalSize;
    assert.ok(originalSize > 0 && originalSize <= 16 * 1024 ** 2 && total <= 64 * 1024 ** 2,
      "Unpacked Mini App exceeds build limits");
    assert.ok(relative.startsWith("super-kanban/") && relative.split("/").every(item =>
      /^[a-zA-Z0-9._-]+$/.test(item) && ![".", ".."].includes(item)));
    return true;
  } });
  for (const [relative, contents] of Object.entries(files)) {
    const file = join(root, name, relative);
    fs.mkdirSync(dirname(file), { recursive: true });
    fs.writeFileSync(file, contents, { flag: "wx" });
  }
  const manifest = JSON.parse(fs.readFileSync(join(pluginRoot, ".minimax-plugin/plugin.json"), "utf8"));
  assert.equal(manifest.name, "super-kanban");
  console.log(name, manifest.version, digest);
  return { pluginRoot, manifest };
}
