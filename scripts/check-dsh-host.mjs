// Manual developer check. Only --latest queries upstream. Never edit the
// manifest or install a host discovered through the tag list.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { ROOT, compareSemver } from "./check-version.mjs";
import { assertReceivedTasks, packageInfo, testDsh } from "./dsh-test-host.mjs";

export function officialDshRefs() {
  return execFileSync("git", [
    "ls-remote", "--tags", "--refs", "https://github.com/deepseek-ai/deepseek-harness.git", "refs/tags/dsh-v*",
  ], { encoding: "utf8", timeout: 30000, stdio: "pipe", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
}

export function dshTags(refs) {
  const tags = [];
  for (const line of refs.split(/\r?\n/)) {
    const match = /^([a-f0-9]{40})\s+refs\/tags\/dsh-v(.+)$/u.exec(line);
    if (!match) continue;
    const [, sha, version] = match;
    // Ignore non-release tags, including malformed numeric identifiers.
    try { compareSemver(version, version); } catch { continue; }
    const identifiers = version.split("+")[0].replace("-", ".").split(".");
    if (identifiers.some(part => /^0\d+$/u.test(part))) continue;
    tags.push({ version, sha });
  }
  if (!tags.length) throw new Error("No official DSH version tags found");
  return tags.sort((a, b) => compareSemver(b.version, a.version));
}

export function latestDshTag(refs) {
  return dshTags(refs)[0];
}

export function inspectHost({ source, index, boot, version, latest }) {
  compareSemver(version, "0.0.0");
  if (boot.getDshRuntimeVersion() !== version) throw new Error("CLI and app-boot versions differ");
  const published = index.plugins.find(plugin => plugin.name === source.name)?.versions[0];
  function check(manifest) {
    if (!manifest?.engines?.dsh?.trim()) throw new Error("Missing DSH requirement");
    compareSemver(manifest.version, "0.0.0");
    const issue = boot.evaluatePluginCompatibility(manifest, {}, version);
    return { version: manifest.version, admitted: issue === undefined };
  }
  const checkout = check(source);
  const market = check({ name: source.name, version: published?.version, engines: published?.engines });
  return { checkout, market, ok: checkout.admitted && (!latest || version === latest.version) };
}

async function smoke(host) {
  execFileSync(process.execPath, ["scripts/build-client.mjs", "--check"], { cwd: ROOT, stdio: "pipe" });
  host.install(packageInfo(ROOT));
  let marker;
  await host.boot(async (command, backup) => {
    await command("settings.update", { patch: { autoScan: false, aiEnabled: false } });
    marker = await command("task.create", { title: "Synthetic check-in", notes: "Offline rehearsal" });
    assertReceivedTasks((await backup()).state, [marker]);
  });
  await host.boot(async (_, backup) => assertReceivedTasks((await backup()).state, [marker]));
  console.log("Web smoke passed: anonymous denial, owner create, export and restart.");
}

async function main([cli, ...flags]) {
  if (!cli || cli.startsWith("-") || flags.some(flag => !["--latest", "--smoke"].includes(flag))) {
    console.error("Usage: node scripts/check-dsh-host.mjs <trusted npm dsh CLI> [--latest] [--smoke]");
    process.exitCode = 1;
    return;
  }
  let host, phase = "checking upstream tags";
  try {
    const latest = flags.includes("--latest") ? latestDshTag(officialDshRefs()) : null;
    if (latest) console.log("Highest official tag:", "dsh-v" + latest.version, latest.sha);
    phase = "loading the trusted npm CLI and its app-boot";
    host = testDsh(cli);
    const version = host.run("--version").trim();
    const resolve = createRequire(fs.realpathSync(cli)).resolve;
    const boot = await import(pathToFileURL(resolve("@deepseek-ai/dsh-app-boot")));
    phase = "checking CLI version, source and market requirements";
    const json = path => JSON.parse(fs.readFileSync(new URL(path, import.meta.url), "utf8"));
    const { checkout, market, ok } = inspectHost({ version, boot, latest,
      source: json("../package.json"), index: json("../docs/index.json") });
    console.log("DSH", version);
    for (const [label, result] of [["Source", checkout], ["Indexed release", market]]) {
      console.log(label, result.version, result.admitted ? "admitted" : "blocked");
    }
    if (latest && version !== latest.version) console.error("CLI does not match the highest official tag.");
    if (!ok) process.exitCode = 1;
    else if (flags.includes("--smoke")) {
      phase = "checking client.js, installing and restarting the isolated Web profile";
      await smoke(host);
    }
  } catch {
    // Child stderr can contain an owner login link. Keep it out of reports.
    console.error("DSH check failed while " + phase + ".");
    process.exitCode = 1;
  } finally { host?.dispose(); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main(process.argv.slice(2));
