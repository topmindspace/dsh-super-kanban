// Only direct PR/main workflows may opt out of the full suites. A reusable
// workflow inherits the caller's event, ref and workflow_ref.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";

const index = "docs/index.json";
const preview = ".github/market-preview.json";
const guides = new Set(["AGENTS.md", "CHANGELOG.md", "CODE_OF_CONDUCT.md", "CONTRIBUTING.md",
  "README.md", "README.en.md", "SECURITY.md"]);
// Existing regular files only. Pure title scoring and host-independent Node tests.
const core = new Set(["server/titles.mjs", "tests/titles.test.mjs", "tests/archive-empty-state.test.mjs",
  "tests/project-navigation.test.mjs", "tests/today.test.mjs"]);
const commit = value => typeof value === "string" && /^[a-f0-9]{40}$/.test(value) && !/^0+$/.test(value);

function rangeMode(git, base, head) {
  // Disable rename detection to check both names. Never split paths on
  // whitespace or trust a suffix on a symlink, submodule or executable.
  const fields = git("diff", "--no-renames", "--raw", "-z", base, head, "--").split("\0");
  if (fields.pop() !== "" || !fields.length || fields.length % 2) return "full";
  const changes = new Map();
  for (let i = 0; i < fields.length; i += 2) {
    const [oldMode, newMode, , , status] = fields[i].split(" ");
    if (![":100644", ":000000"].includes(oldMode) || !["100644", "000000"].includes(newMode) ||
        !["A", "M", "D"].includes(status)) return "full";
    changes.set(fields[i + 1], status);
  }
  if ([...changes].every(([file, status]) => status === "M" && core.has(file))) return "core";
  return [...changes].every(([file, status]) =>
    guides.has(file) || /^docs\/[A-Za-z0-9][A-Za-z0-9._-]*\.md$/.test(file) ||
    (file === index && status === "M") ||
    (file === preview && status === "D" && changes.get(index) === "M")) ? "limited" : "full";
}

// The generator uses committed records as input. Compare them independently
// with the previous main tree, including timestamps, pins and host ranges.
export function checkHistory(previous, current, marker) {
  const old = previous.plugins[0].versions;
  const rows = current.plugins[0].versions;
  if (isDeepStrictEqual(rows, old)) return;
  if (!marker || marker.latest !== old[0].version || marker.candidate !== rows[0]?.version ||
      rows[0]?.source?.type !== "npm" || !isDeepStrictEqual(rows.slice(1), old)) {
    throw new Error("Market history changed outside a single npm promotion");
  }
}

export function ciScope(key, env, event, cwd = process.cwd()) {
  const { GITHUB_EVENT_NAME: trigger, GITHUB_REF: ref, GITHUB_SHA: sha } = env;
  const workflow = env.GITHUB_REPOSITORY + "/.github/workflows/" + key + ".yml@" + ref;
  if (!["ci", "minimax"].includes(key) || !env.GITHUB_REPOSITORY ||
      env.GITHUB_WORKFLOW_REF !== workflow || !commit(sha)) return "full";
  const git = (...args) => execFileSync("git", args, {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  });
  let base, mode;
  try {
    if (git("rev-parse", "HEAD").trim() !== sha) return "full";
    if (trigger === "pull_request") {
      const pr = event.pull_request;
      base = pr?.base?.sha;
      const head = pr?.head?.sha;
      if (!commit(base) || !commit(head) || pr.base.ref !== "main" ||
          git("show", "-s", "--format=%P", sha).trim() !== base + " " + head) return "full";
      const fork = git("merge-base", "--all", base, head).trim();
      if (!commit(fork)) return "full";
      mode = rangeMode(git, fork, head);
      if (mode !== rangeMode(git, base, sha)) mode = "full";
      // Only same-repo branches can run both full workflows by ref before merge.
      if (mode === "core" && (pr.head.repo?.full_name !== env.GITHUB_REPOSITORY ||
          !["opened", "reopened", "synchronize"].includes(event.action) ||
          !Number.isSafeInteger(event.number) || event.number < 1 || ref !== "refs/pull/" + event.number + "/merge")) {
        mode = "full";
      }
    } else if (trigger === "push" && ref === "refs/heads/main") {
      base = event.before;
      if (!commit(base) || event.after !== sha || event.forced || event.created || event.deleted) return "full";
      git("merge-base", "--is-ancestor", base, sha);
      mode = rangeMode(git, base, sha) === "limited" ? "limited" : "full";
    } else return "full";
  } catch {
    console.log("Incomplete Git comparison; running full checks.");
    return "full";
  }

  if (key === "ci" && git("diff", "--name-only", "--no-renames", base, sha, "--", index)) {
    const json = (rev, path) => JSON.parse(git("show", rev + ":" + path));
    const removed = git("diff", "--no-renames", "--diff-filter=D", "--name-only", base, sha, "--", preview);
    checkHistory(json(base, index), json(sha, index), removed ? json(base, preview) : null);
  }
  return mode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const mode = ciScope(process.argv[2], process.env, event);
  console.log("CI scope: " + mode);
  appendFileSync(process.env.GITHUB_OUTPUT, "mode=" + mode + "\n");
}
