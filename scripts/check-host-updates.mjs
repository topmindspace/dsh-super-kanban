// Read-only discovery. A new version is a reason to test, never an admission decision.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { dshTags, officialDshRefs } from "./check-dsh-host.mjs";
import { compareSemver } from "./check-version.mjs";

const macFeed = "https://filecdn.minimax.chat/public/minimax-agent-prod/release/latest-mac.yml";
const read = path => readFileSync(new URL(path, import.meta.url), "utf8");

// An RC on 0.4.0 can ship after an alpha on 0.4.1. Compare each X.Y.Z
// separately, ignoring superseded prereleases and the legacy range.
export function dshUpdates(refs, range) {
  const [legacy, ...pins] = range.split("||").map(part => part.trim());
  const floor = legacy.match(/\s<(\d+\.\d+\.\d+-0)$/u)?.[1];
  if (!floor || !pins.length || pins.some(pin => compareSemver(pin, floor) < 0)) {
    throw new Error("Expected a bounded DSH range followed by exact pins");
  }
  const line = version => version.split(/[-+]/u, 1)[0];
  const tags = dshTags(refs).filter(tag => compareSemver(tag.version, floor) >= 0);
  if (!tags.length) throw new Error("No current DSH tags");
  const pending = tags.filter(({ version }) => !pins.some(pin =>
    line(pin) === line(version) && compareSemver(pin, version) >= 0));
  return { latest: tags[0].version, pending: pending.map(tag => tag.version) };
}

export function miniMaxUpdate(feed, readme) {
  const fields = feed.split(/\r?\n/u).filter(line => line.startsWith("version:"));
  const latest = fields.length === 1 && fields[0].match(/^version:[ \t]+(["']?)(\d+\.\d+\.\d+)\1[ \t]*$/u)?.[2];
  if (!latest || latest.split(".").some(n => /^0\d/u.test(n))) throw new Error("Invalid macOS update version");
  const section = readme.split(/^## Tested environment\s*$/m)[1]?.split(/^#{1,2} /m)[0] || "";
  const versions = [...section.matchAll(/MiniMax Code[ \t]+(\d+\.\d+\.\d+)(?:,| on)?[ \t]+macOS\b/gu)];
  const tested = versions.map(match => match[1]).sort((a, b) => compareSemver(b, a))[0];
  if (!tested) throw new Error("Missing tested MiniMax Code macOS version");
  return { latest, tested, pending: compareSemver(latest, tested) > 0 };
}

async function main() {
  let status = 0;
  try {
    const { latest, pending } = dshUpdates(officialDshRefs(), JSON.parse(read("../package.json")).engines.dsh);
    console.log("DSH 最高标签", latest, pending.length ? "待验证 " + pending.join(", ") : "未发现新版本");
    if (pending.length) status = 1;
  } catch {
    console.error("DSH 未核对，请检查官方 Git 标签和 package.json 的 engines.dsh");
    status = 2;
  }
  try {
    const response = await fetch(macFeed, { signal: AbortSignal.timeout(15000), redirect: "error" });
    if (!response.ok) throw new Error("Update feed unavailable");
    const { latest, tested, pending } = miniMaxUpdate(await response.text(), read("../platform/minimax/README.md"));
    console.log("MiniMax Code macOS", latest, "已实测至", tested, pending ? "待验证" : "未发现新版本");
    if (pending && !status) status = 1;
  } catch {
    console.error("MiniMax Code 未核对，请检查", macFeed, "和 platform/minimax/README.md 的 macOS 实测记录");
    status = 2;
  }
  process.exitCode = status;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
