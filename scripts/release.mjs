#!/usr/bin/env node
/**
 * Super Kanban — local release helper.
 *
 * Run from a clean checkout on the release branch. The helper:
 *   1. refuses to run on a dirty worktree,
 *   2. regenerates the plugin-market index for the current commit,
 *   3. runs the repository's full check command,
 *   4. prints the exact tag/push commands that trigger the release workflow.
 *
 * It never publishes to npm itself: `release.yml` does that from the pushed
 * `v*` tag with provenance. Zero third-party dependencies.
 *
 * Usage:
 *   node scripts/release.mjs [--dry-run] [--root=<repo>]
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { normalizeRepositoryUrl } from "./validate.mjs";
import { IMPLICIT_PACK_FILES } from "./check-package.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const options = { root: ROOT, dryRun: false };
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") return { help: true };
    if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--verify-pin") options.verifyPin = true;
    else if (arg.startsWith("--root=")) options.root = path.resolve(arg.slice("--root=".length));
    else return { unknown: arg };
  }
  return options;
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
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const index = JSON.parse(fs.readFileSync(path.join(root, "docs/index.json"), "utf8"));
  const source = index.plugins?.find(p => p.name === pkg.name)?.versions?.find(v => v.version === pkg.version)?.source;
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
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  run(npmCmd, ["run", "check"], { cwd: root });
}

function readVersion(root) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  return String(pkg.version);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log("Usage: node scripts/release.mjs [--dry-run | --verify-pin] [--root=<repo>]");
    return 0;
  }
  if (options.unknown) {
    console.error(`release: unknown argument ${options.unknown}`);
    return 2;
  }
  const root = options.root;
  try {
    if (options.verifyPin) { checkMarketPin(root); console.log("Verified release source against the market index."); return 0; }
    const version = readVersion(root);
    console.log(`Super Kanban release helper — v${version}`);
    checkCleanWorktree(root);
    console.log(`✓ working tree is clean`);

    // Regenerate the market index before running the checks: check:version
    // requires the committed index to list the package.json version, and the
    // index can only pin its git source once the version commit exists.
    console.log("\nUpdating the plugin-market index...");
    if (options.dryRun) run(process.execPath, ["scripts/build-market-index.mjs", "--check"], { cwd: root });
    else run(process.execPath, ["scripts/build-market-index.mjs"], { cwd: root });

    checkMarketPin(root);
    console.log("\nRunning checks (this can take a minute)...");
    runChecks(root);
    console.log("✓ tests, validator, privacy, docs and version checks passed");

    const changed = run("git", ["status", "--porcelain", "docs/index.json", "docs/icon.svg"], { cwd: root, capture: true })
      .stdout.trim();
    console.log("\nNext steps:");
    if (changed) {
      console.log(`  git add docs/index.json docs/icon.svg`);
      console.log(`  git commit -m "chore: refresh market index for v${version}"`);
    }
    console.log(`  git tag -a v${version} -m "v${version}"`);
    console.log(`  git push --atomic origin HEAD:refs/heads/main refs/tags/v${version}`);
    console.log("\nPushing the tag runs .github/workflows/release.yml: it re-runs the");
    console.log("checks, publishes to npm with provenance and creates the GitHub Release.");
    console.log("NPM_TOKEN must be configured as a repository secret.");
    return 0;
  } catch (error) {
    console.error(`\n✗ release aborted: ${error.message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
