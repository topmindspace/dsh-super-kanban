#!/usr/bin/env node
/**
 * Super Kanban — local release helper.
 *
 * Run from a clean checkout on the release branch. The helper:
 *   1. refuses to run on a dirty worktree,
 *   2. checks the public index without promoting an unpublished candidate,
 *   3. checks both builds and their browser workflows,
 *   4. prints the exact tag/push commands that trigger the release workflow.
 *
 * This helper never tags, pushes or publishes. The repository owner's
 * version tag push triggers automatic publication after CI.
 *
 * Usage:
 *   node scripts/release.mjs [--dry-run] [--root=<repo>]
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { marketPreview, normalizeRepositoryUrl } from "./validate.mjs";
import { IMPLICIT_PACK_FILES } from "./check-package.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const options = { root: ROOT, dryRun: false };
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") return { help: true };
    if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--verify-pin") options.verifyPin = true;
    else if (arg === "--verify-candidate") options.verifyCandidate = true;
    else if (arg.startsWith("--root=")) options.root = path.resolve(arg.slice("--root=".length));
    else return { unknown: arg };
  }
  return options;
}

function checkReleaseVersion(version) {
  // Keep Git, npm and the market on the same version string. This package
  // does not use SemVer build metadata, which npm can normalize away.
  const exact = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
  const match = typeof version === "string" && exact.exec(version);
  if (!match || match[4]?.split(".").some(part => /^0\d+$/.test(part))) {
    throw new Error("Expected an exact release version in package.json");
  }
}

// Verify GitHub's event context in both jobs. The workflow separately checks
// that the remote tag still names the checked-out commit on main.
export function checkReleaseCandidate(version, context) {
  const repository = "topmindspace/dsh-super-kanban";
  const owner = "topmindspace";
  const ownerId = "11499866";
  checkReleaseVersion(version);
  const tag = "v" + version;
  const ref = "refs/tags/" + tag;
  if (context?.GITHUB_REPOSITORY !== repository || context.GITHUB_REPOSITORY_ID !== "1445998344" ||
      context.GITHUB_REPOSITORY_OWNER !== owner || context.GITHUB_REPOSITORY_OWNER_ID !== ownerId ||
      context.GITHUB_ACTOR !== owner || context.GITHUB_ACTOR_ID !== ownerId || context.GITHUB_TRIGGERING_ACTOR !== owner) {
    throw new Error("Only the official repository owner may push or rerun a release");
  }
  if (context.GITHUB_EVENT_NAME !== "push" || context.GITHUB_REF_TYPE !== "tag" ||
      context.GITHUB_REF !== ref || context.GITHUB_REF_NAME !== tag ||
      context.GITHUB_WORKFLOW_REF !== repository + "/.github/workflows/release.yml@" + ref ||
      typeof context.GITHUB_SHA !== "string" || !/^[0-9a-f]{40}$/.test(context.GITHUB_SHA) || /^0+$/.test(context.GITHUB_SHA)) {
    throw new Error("Expected the release workflow for the exact package version tag and commit");
  }
}

function run(command, args, { cwd, capture = false } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.error) throw new Error(`${command} ${args.join(" ")} failed: ${result.error.message}`);
  if (result.status !== 0) {
    const output = capture ? `${result.stdout || ""}${result.stderr || ""}`.trim() : "";
    throw new Error(`${command} ${args.join(" ")} exited with ${String(result.status)}${output ? `\n${output}` : ""}`);
  }
  return result;
}

/** Refuse to release from a dirty working tree. */
export function checkCleanWorktree(root) {
  const status = run("git", ["status", "--porcelain"], { cwd: root, capture: true }).stdout.trim();
  if (status) {
    throw new Error(`working tree is not clean:\n${status}\nCommit or stash your changes first.`);
  }
}

/** A Git installation and npm must receive the same declared package files.
 * Compare Git objects, not the generated index or mutable working-tree bytes.
 * This repository declares literal files/directories; stop on future npm globs
 * rather than silently interpret them as Git pathspecs with different rules. */
export function checkPinnedPackage(root, pin, target, files) {
  if (![pin, target].every(ref => /^[0-9a-f]{40}$/u.test(ref))) throw new Error("expected a full Git object ID for release comparison");
  if (!Array.isArray(files) || !files.length || files.some(item => typeof item !== "string" ||
      !/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\/?$/u.test(item) || item.split("/").some(part => part === ".." || part === "."))) {
    throw new Error("cannot verify release package paths; review the package.json files list before tagging");
  }
  const paths = [...new Set([...IMPLICIT_PACK_FILES, ...files].map(s => s.replace(/\/$/u, "")))];
  const changed = run("git", ["diff", "--name-only", "-z", "--no-ext-diff", pin, target, "--",
    ...paths.map(p => ":(top,literal)" + p)], { cwd: root, capture: true }).stdout.split("\0").filter(Boolean);
  if (changed.length) throw new Error("market pin and release package differ: " + changed.slice(0, 8).join(", ") +
    ". Do not replace a published pin or tag. Prepare a new version for changed package files.");
}

function checkMarketPin(root) {
  if (fs.existsSync(path.join(root, ".github", "unreleased-dsh.json"))) {
    throw new Error("Source-only DSH compatibility cannot be released. Prepare a new candidate version first.");
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const index = JSON.parse(fs.readFileSync(path.join(root, "docs/index.json"), "utf8"));
  const versions = index.plugins?.find(p => p.name === pkg.name)?.versions;
  if (marketPreview(root, pkg, versions)) return;
  const source = versions?.find(v => v.version === pkg.version)?.source;
  if (source?.type === "npm") {
    // This workflow publishes to public npm. A custom registry can serve a
    // different package at the same name and version.
    if (source.registry !== undefined && source.registry !== "https://registry.npmjs.org" && source.registry !== "https://registry.npmjs.org/") {
      throw new Error("market source uses a different npm registry than this release");
    }
    return;
  }
  if (source?.type !== "git" || !/^[0-9a-f]{40}$/u.test(source.commit)) throw new Error("missing exact release source in the market index");
  // Comparing two root trees proves nothing about a package installed from a
  // different repository or a subdirectory of the same commit.
  const repository = normalizeRepositoryUrl(pkg);
  if (!repository || typeof source.url !== "string" || !source.url.startsWith("https://") ||
      normalizeRepositoryUrl({ repository: source.url }) !== repository || source.path !== undefined) {
    throw new Error("market Git source must install the root of this package's repository; verify the index before tagging");
  }
  const head = run("git", ["rev-parse", "HEAD"], { cwd: root, capture: true }).stdout.trim();
  run("git", ["merge-base", "--is-ancestor", source.commit, head], { cwd: root, capture: true });
  checkPinnedPackage(root, source.commit, head, pkg.files);
}

/** The steps that must pass before tagging. */
export function runChecks(root) {
  // npm run release exposes the CLI entry even on Windows where .cmd cannot
  // be spawned directly without a shell.
  const npm = process.env.npm_execpath;
  const runNpm = args => npm ? run(process.execPath, [npm, ...args], { cwd: root }) : run("npm", args, { cwd: root });
  runNpm(["run", "check:preview"]);
  runNpm(["test", "--prefix", "tests/browser"]);
  for (const file of ["browser", "cross-host"]) run(process.execPath, ["platform/tests/" + file + ".mjs"], { cwd: root });
  run(process.execPath, ["platform/tests/upgrade-sync.mjs", "--reopen"], { cwd: root });
}

function readVersion(root) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  return pkg.version;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log("Usage: node scripts/release.mjs [--dry-run | --verify-pin | --verify-candidate] [--root=<repo>]");
    return 0;
  }
  if (options.unknown) {
    console.error(`release: unknown argument ${options.unknown}`);
    return 2;
  }
  if ([options.dryRun, options.verifyPin, options.verifyCandidate].filter(Boolean).length > 1) {
    console.error("Choose only one release check");
    return 2;
  }
  const root = options.root;
  try {
    if (options.verifyCandidate) {
      checkReleaseCandidate(readVersion(root), process.env);
      console.log("Verified the repository owner and release tag workflow.");
      return 0;
    }
    if (options.verifyPin) { checkMarketPin(root); console.log("Verified release source against the market index."); return 0; }
    const version = readVersion(root);
    checkReleaseVersion(version);
    console.log(`Super Kanban release helper — v${version}`);
    checkCleanWorktree(root);
    console.log(`✓ working tree is clean`);

    console.log("\nChecking the plugin-market index...");
    run(process.execPath, ["scripts/build-market-index.mjs", "--check"], { cwd: root });
    if (!fs.existsSync(path.join(root, ".github/market-preview.json"))) throw new Error("Declare the release candidate before tagging");
    checkMarketPin(root);
    console.log("\nRunning preview and browser checks...");
    runChecks(root);
    checkCleanWorktree(root);
    console.log("✓ preview builds and browser checks passed");
    if (options.dryRun) return 0;
    console.log("\nAfter merging into main, wait for CI and MiniMax Code preview to pass on the exact commit. Check it out, then run");
    console.log(`  git tag -a v${version} -m "v${version}"`);
    console.log(`  git push origin refs/tags/v${version}`);
    console.log("\nThe owner's tag reuses verified main checks, runs missing or cancelled suites and publishes after all checks pass.");
    console.log("The npm trusted publisher uses topmindspace/dsh-super-kanban and release.yml without an environment or manual approval.");
    return 0;
  } catch (error) {
    console.error(`\n✗ release aborted: ${error.message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
