// Prepare the importable branch separately. Neither mode pushes or moves a ref.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compareSemver } from "./check-version.mjs";
import { checkCleanWorktree } from "./release.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const build = join(root, "dist/minimax");
const manifest = "super-kanban/.minimax-plugin/plugin.json";
const market = ".agents/plugins/marketplace.json";
const args = process.argv.slice(2);
if (args.length !== 1 || !["--check", "--prepare"].includes(args[0])) {
  throw new Error("Usage: node scripts/prepare-minimax-import.mjs --check | --prepare");
}
const prepare = args[0] === "--prepare";
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const verify = (...args) => execFileSync(process.execPath, ["platform/scripts/check-minimax.mjs", ...args],
  { cwd: root, stdio: "inherit" });

if (prepare) checkCleanWorktree(root);
verify();
const version = JSON.parse(readFileSync(join(build, manifest))).version;
const temp = mkdtempSync(join(tmpdir(), "sk-import-"));
try {
  // Never stage the build in the source checkout or depend on its ignore rules.
  const repo = prepare ? git("rev-parse", "--absolute-git-dir") : join(temp, "objects.git");
  if (!prepare) git("init", "--quiet", "--bare", repo);
  const stage = (...args) => execFileSync("git", [
    "--git-dir=" + repo, "--work-tree=" + build, "-c", "core.autocrlf=false", ...args,
  ], { cwd: build, encoding: "utf8", env: { ...process.env, GIT_INDEX_FILE: join(temp, "index") } }).trim();
  stage("add", "-f", "--", market, "super-kanban");
  const tree = stage("write-tree");
  const entries = stage("ls-tree", "-r", tree).split("\n");
  if (entries.some(line => !line.startsWith("100644 blob ") ||
    !(line.endsWith("\t" + market) || line.includes("\tsuper-kanban/")))) {
    throw new Error("Unexpected file or mode in the Git import");
  }
  const copy = join(temp, "export");
  stage("checkout-index", "--all", "--prefix=" + copy.replaceAll("\\", "/") + "/");
  verify("--folder", join(copy, "super-kanban"), "--market");
  console.log("Verified MiniMax Code import tree", tree, version, entries.length, "files");
  if (prepare) {
    const previous = git("for-each-ref", "--format=%(objectname)", "refs/remotes/origin/minimax-dist");
    if (previous) {
      const last = JSON.parse(git("show", previous + ":" + manifest)).version;
      if (compareSemver(version, last) <= 0) throw new Error("Increase Mini App version after " + last);
    }
    const source = git("rev-parse", "HEAD");
    const digest = readFileSync(join(build, "super-kanban.zip.sha256"), "utf8").split(" ")[0];
    const commit = git("commit-tree", tree, ...(previous ? ["-p", previous] : []),
      "-m", "MiniMax Code " + version, "-m", "Source: " + source + "\nZIP SHA-256: " + digest);
    console.log("Local object only. Inspect it before publishing with a separate push:");
    console.log("git show --stat " + commit);
    console.log("git push origin " + commit + ":refs/heads/minimax-dist");
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
