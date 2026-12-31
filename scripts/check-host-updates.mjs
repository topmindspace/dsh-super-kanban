// Read-only discovery. A new version is a reason to test, never an admission decision.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { dshTags, officialDshRefs } from "./check-dsh-host.mjs";
import { compareSemver } from "./check-version.mjs";

const macFeed = "https://filecdn.minimax.chat/public/minimax-agent-prod/release/latest-mac.yml";
const read = path => readFileSync(new URL(path, import.meta.url), "utf8");

// Keep the latest reviewed tag for each active X.Y.Z line, independent of
// engines.dsh. An RC on 0.4.0 can ship after an alpha on 0.4.1.
const REVIEWED_DSH = ["0.3.0-rc.5", "0.4.0-rc.2", "0.4.1-alpha.1"];
export function dshUpdates(refs, reviewed = REVIEWED_DSH) {
  const floor = "0.3.0-0";
  const line = version => version.split(/[-+]/u, 1)[0];
  const checks = new Map();
  if (!Array.isArray(reviewed) || !reviewed.length) throw new Error("Missing reviewed DSH versions");
  for (const version of reviewed) {
    if (compareSemver(version, floor) < 0 || checks.has(line(version))) throw new Error("Invalid DSH review record");
    checks.set(line(version), version);
  }
  const tags = dshTags(refs).filter(tag => compareSemver(tag.version, floor) >= 0);
  if (!tags.length) throw new Error("No current DSH tags");
  const pending = tags.filter(({ version }) => {
    const checked = checks.get(line(version));
    return !checked || compareSemver(version, checked) > 0;
  });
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
    const { latest, pending } = dshUpdates(officialDshRefs());
    console.log("DSH 最高标签", latest, pending.length ? "待验证 " + pending.join(", ") : "未发现新版本");
    if (pending.length) status = 1;
  } catch {
    console.error("DSH 未核对，请检查官方 Git 标签和 REVIEWED_DSH 记录");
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
