// Only direct PR/main workflows may opt out of the full suites. A reusable
// workflow inherits the caller's event, ref and workflow_ref.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";

const index = "docs/index.json";
const preview = ".github/market-preview.json";
const miniPreview = ".github/minimax-preview.json";
const guides = new Set(["AGENTS.md", "CHANGELOG.md", "CODE_OF_CONDUCT.md", "CONTRIBUTING.md",
  "README.md", "README.en.md", "SECURITY.md", ".github/PULL_REQUEST_TEMPLATE.md"]);
// Source-only compatibility pins are validated with the manifest. They cannot be released.
const product = new Set([".github/unreleased-dsh.json", "client.js", "index.mjs", "package.json", "scripts/build-client.mjs",
  "scripts/build-i18n.mjs", "scripts/replay.mjs", "scripts/validate.mjs", "scripts/check-docs.mjs",
  "scripts/check-version.mjs", "platform/minimax/.minimax-plugin/plugin.json",
  "platform/minimax/miniapp/miniapp.json", "platform/minimax/miniapp/node/server.mjs",
  "platform/minimax/catalog.json", "platform/web/index.html"]);
const full = Object.freeze({ mode: "full" });
const commit = value => typeof value === "string" && /^[a-f0-9]{40}$/.test(value) && !/^0+$/.test(value);

function changesBetween(git, base, head) {
  // Check both names of a rename. Reject symlinks, submodules and executables.
  const fields = git("diff", "--no-renames", "--raw", "-z", base, head, "--").split("\0");
  if (fields.pop() !== "" || !fields.length || fields.length % 2) return null;
  const changes = new Map();
  for (let i = 0; i < fields.length; i += 2) {
    const [oldMode, newMode, , , status] = fields[i].split(" ");
    if (![":100644", ":000000"].includes(oldMode) || !["100644", "000000"].includes(newMode) ||
        !["A", "M", "D"].includes(status)) return null;
    changes.set(fields[i + 1], status);
  }
  return changes;
}

function productFile(file) {
  return product.has(file) || /^client\/[\w.-]+\.(js|css)$/.test(file) ||
    /^(server|locales)\/[\w.-]+\.mjs$/.test(file) || /^locale\/[\w-]+\.json$/.test(file) ||
    /^(tests|platform\/tests)\/([\w-]+\/)*[\w.-]+\.m?js$/.test(file) ||
    /^platform\/web\/[\w.-]+\.m?js$/.test(file);
}

function plan(changes, main) {
  let mode = "limited", mini = false, pack = false;
  for (const [file, status] of changes) {
    // The shared sources and the bundled guides also ship inside the Mini App.
    if (/^(client[./]|server\/|locales\/|platform\/)/.test(file) || file === miniPreview ||
        file === "scripts/build-client.mjs" || file === "scripts/validate.mjs") mini = true;
    if (["CHANGELOG.md", "README.md", "README.en.md"].includes(file)) pack = true;

    if (guides.has(file) || /^docs\/[A-Za-z0-9][\w.-]*\.md$/.test(file)) continue;
    if (file === index || file === "docs/index.html" || /^platform\/minimax\/README(\.zh-CN)?\.md$/.test(file)) {
      if (status !== "M") return full;
      continue;
    }
    if (file === preview || file === miniPreview) {
      if (status === "D") {
        if (file === preview && changes.get(index) !== "M") return full;
        continue;
      }
      if (main) return full; // Validate the actual release commit once, on main.
    } else if (!productFile(file)) return full;
    mode = "core";
  }
  return { mode, mini, pack };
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

export function ciPlan(key, env, event, cwd = process.cwd()) {
  const { GITHUB_EVENT_NAME: trigger, GITHUB_REF: ref, GITHUB_SHA: sha } = env;
  const repo = env.GITHUB_REPOSITORY;
  const workflow = repo + "/.github/workflows/" + key + ".yml@" + ref;
  if (!["ci", "minimax"].includes(key) || !repo || env.GITHUB_WORKFLOW_REF !== workflow ||
      !commit(sha) || !event || event.repository?.fork ||
      (event.repository && event.repository.full_name !== repo)) return full;
  const git = (...args) => execFileSync("git", args, {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  });
  let base, changes;
  try {
    if (git("rev-parse", "HEAD").trim() !== sha) return full;
    if (trigger === "pull_request") {
      const pr = event.pull_request;
      base = pr?.base?.sha;
      const head = pr?.head?.sha;
      if (!commit(base) || !commit(head) || pr.base.ref !== "main" ||
          git("show", "-s", "--format=%P", sha).trim() !== base + " " + head) return full;
      const fork = git("merge-base", "--all", base, head).trim();
      if (!commit(fork)) return full;
      // Compare the paths and statuses too. A merge resolution can change the
      // affected package even when both ranges would be classified as core.
      const branch = changesBetween(git, fork, head);
      const merged = changesBetween(git, base, sha);
      if (pr.head.repo?.full_name === repo && !pr.head.repo.fork &&
          (!pr.base.repo || pr.base.repo.full_name === repo) &&
          ["opened", "reopened", "synchronize"].includes(event.action) &&
          Number.isSafeInteger(event.number) && event.number > 0 && ref === "refs/pull/" + event.number + "/merge" &&
          isDeepStrictEqual(branch, merged)) changes = merged;
    } else if (trigger === "push" && ref === "refs/heads/main") {
      base = event.before;
      if (!commit(base) || event.after !== sha || (event.ref && event.ref !== ref) ||
          event.forced || event.created || event.deleted) return full;
      git("merge-base", "--is-ancestor", base, sha);
      changes = changesBetween(git, base, sha);
    } else return full;
  } catch {
    console.log("Incomplete Git comparison; running full checks.");
    return full;
  }

  // Even a full run (including an external PR) must not rewrite market history.
  if (key === "ci" && git("diff", "--name-only", "--no-renames", base, sha, "--", index)) {
    const json = (rev, path) => JSON.parse(git("show", rev + ":" + path));
    const removed = git("diff", "--no-renames", "--diff-filter=D", "--name-only", base, sha, "--", preview);
    checkHistory(json(base, index), json(sha, index), removed ? json(base, preview) : null);
  }
  return changes ? plan(changes, trigger === "push") : full;
}

export function ciScope(...args) {
  return ciPlan(...args).mode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const result = ciPlan(process.argv[2], process.env, event);
  console.log("CI scope:", result);
  for (const [key, value] of Object.entries(result)) appendFileSync(process.env.GITHUB_OUTPUT, key + "=" + value + "\n");
}
