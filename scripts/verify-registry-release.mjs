// Verify an immutable npm version without credentials, installing it, or running package scripts.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { checkPackReport } from "./check-package.mjs";

const registry = "https://registry.npmjs.org/";
const options = () => ({ redirect: "error", signal: AbortSignal.timeout(30_000) });

function httpFailure(resource, status) {
  return Object.assign(new Error(`Public npm ${resource} returned HTTP ${status}`), {
    temporary: [404, 408, 429, 500, 502, 503, 504].includes(status),
  });
}

// A matching archive alone does not prove that users of the intended
// channel will install it. Allow the separate dist-tag cache to catch up.
export async function verifyReleaseChannel({ name, version }, request = fetch, pause = sleep) {
  const prerelease = version.includes("-");
  const channel = prerelease ? "next" : "latest";
  for (const delay of [0, 5000, 15000, 30000]) {
    if (delay) await pause(delay);
    const response = await request(registry + "-/package/" + name + "/dist-tags", options());
    if (response.status !== 200) {
      const failure = httpFailure("dist-tags", response.status);
      if (!failure.temporary) throw failure;
      continue;
    }
    const tags = await response.json();
    if (prerelease && tags?.latest === version) throw new Error("Prerelease occupies the latest dist-tag. Inspect npm before continuing.");
    if (tags?.[channel] === version && (!prerelease || /^\d+\.\d+\.\d+$/.test(tags.latest))) return;
  }
  throw new Error("Public npm dist-tags do not match the expected release channel. Inspect npm before continuing.");
}

// The metadata and archive can reach public registry caches at different times.
// Only the post-publish step waits. Never reinterpret a failed check as absence.
export async function waitForPublicArtifact(pack, commit, request = fetch, pause = sleep, now = () => performance.now()) {
  // npm can cache a 404 for 300 seconds, first on version metadata and
  // independently on the archive. Keep early probes fast and cover both
  // windows. Count slow responses too, reserving up to two 30s requests
  // for the final attempt within a 15-minute verification budget.
  // The original 11 probes need at most 781s before their last start.
  const lastStart = now() + 14 * 60_000;
  const delays = [0, 1000, 2000, 4000, 8000, 16000, ...Array(19).fill(30000)];
  for (const delay of delays) {
    if (now() + delay > lastStart) break;
    if (delay) await pause(delay);
    if (now() > lastStart) break;
    try {
      const status = await verifyPublicArtifact(pack, commit, request);
      if (status === "verified") return status;
    } catch (error) {
      if (!error.temporary) throw error;
    }
  }
  throw new Error("Exact version is not visible on public npm yet. Re-run the same tag; do not retag.");
}

/** A 404 is the only condition under which a first publish may proceed. */
export async function verifyPublicArtifact(pack, commit, request = fetch) {
  const { name, version, integrity, size } = pack;
  if (!/^[a-z0-9][a-z0-9._-]*$/u.test(name) || !/^[0-9][0-9A-Za-z.+-]*$/u.test(version) ||
      !/^[0-9a-f]{40}$/u.test(commit) || !/^sha512-[A-Za-z0-9+/]{86}==$/u.test(integrity) ||
      !Number.isSafeInteger(size) || size <= 0) throw new Error("Invalid expected package identity, commit, size or SHA-512");
  const metadata = await request(registry + name + "/" + version, options());
  if (metadata.status === 404) return "absent";
  if (metadata.status !== 200) throw httpFailure("metadata", metadata.status);
  const value = await metadata.json();
  const url = registry + name + "/-/" + name + "-" + version + ".tgz";
  if (value.name !== name || value.version !== version || value.gitHead !== commit ||
      value.dist?.integrity !== integrity || value.dist?.tarball !== url) {
    throw new Error("Published name, version, gitHead, SHA-512 or tarball URL differs from the tagged package. Do not republish or move the tag.");
  }
  const archive = await request(url, options());
  if (archive.status !== 200 || !archive.body) throw httpFailure("tarball", archive.status);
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
    if (mode === "--required") {
      await waitForPublicArtifact(report[0], commit);
      await verifyReleaseChannel(report[0]);
      console.log("verified");
    } else {
      console.log(await verifyPublicArtifact(report[0], commit));
    }
  } catch (error) {
    console.error("Release verification failed: " + error.message);
    process.exitCode = 1;
  }
}
