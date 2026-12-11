// Verify an immutable npm version without credentials, installing it, or running package scripts.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { checkPackReport } from "./check-package.mjs";

const registry = "https://registry.npmjs.org/";
const options = () => ({ redirect: "error", signal: AbortSignal.timeout(30_000) });

/** A 404 is the only condition under which a first publish may proceed. */
export async function verifyPublicArtifact(pack, commit, request = fetch) {
  const { name, version, integrity, size } = pack;
  if (!/^[a-z0-9][a-z0-9._-]*$/u.test(name) || !/^[0-9][0-9A-Za-z.+-]*$/u.test(version) ||
      !/^[0-9a-f]{40}$/u.test(commit) || !/^sha512-[A-Za-z0-9+/]{86}==$/u.test(integrity) ||
      !Number.isSafeInteger(size) || size <= 0) throw new Error("Invalid expected package identity, commit, size or SHA-512");
  const metadata = await request(registry + name + "/" + version, options());
  if (metadata.status === 404) return "absent";
  if (metadata.status !== 200) throw new Error("Public npm metadata returned HTTP " + metadata.status);
  const value = await metadata.json();
  const url = registry + name + "/-/" + name + "-" + version + ".tgz";
  if (value.name !== name || value.version !== version || value.gitHead !== commit ||
      value.dist?.integrity !== integrity || value.dist?.tarball !== url) {
    throw new Error("Published name, version, gitHead, SHA-512 or tarball URL differs from the tagged package. Do not republish or move the tag.");
  }
  const archive = await request(url, options());
  if (archive.status !== 200 || !archive.body) throw new Error("Public npm tarball returned HTTP " + archive.status);
  const hash = createHash("sha512");
  let length = 0;
  for await (const bytes of archive.body) {
    length += bytes.byteLength;
    if (length > size) throw new Error("Published tarball exceeds the expected length");
    hash.update(bytes);
  }
  if (length !== size || "sha512-" + hash.digest("base64") !== integrity) throw new Error("Public tarball bytes differ from the tagged package");
  return "verified";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [file, commit, mode] = process.argv.slice(2);
    if (!file || !commit || (mode && mode !== "--required")) throw new Error("Usage: verify-registry-release.mjs PACK_REPORT TAG_COMMIT [--required]");
    const report = JSON.parse(readFileSync(file, "utf8"));
    checkPackReport(report);
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    if (pkg.name !== report[0].name || pkg.version !== report[0].version) throw new Error("Local pack report does not describe this checkout");
    const delays = mode === "--required" ? [0, 1_000, 2_000, 4_000, 8_000, 16_000] : [0];
    let status;
    for (const delay of delays) {
      if (delay) await sleep(delay);
      status = await verifyPublicArtifact(report[0], commit);
      if (status === "verified") break;
    }
    if (mode === "--required" && status !== "verified") throw new Error("Exact version is not visible on public npm yet. Re-run the same tag; do not retag.");
    console.log(status);
  } catch (error) {
    console.error("Release verification failed: " + error.message);
    process.exitCode = 1;
  }
}
