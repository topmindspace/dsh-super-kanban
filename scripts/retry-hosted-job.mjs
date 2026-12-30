// Local operator tool only. GitHub also reruns a job's dependents, so allow
// only leaf checks in the two CI files. Never target the tag workflow.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { github, official, repository, required } from "./verify-main-ci.mjs";

const repo = "/repos/" + repository;
const actions = repo + "/actions";
const capacity = /^The job was not (?:acquired|picked up) by Runner of type hosted even after multiple attempts\.?$/i;
const macCapacityNotice = "Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.";
const id = value => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));

function unstarted({ started_at: start, created_at: created }) {
  if (start === null) return true;
  // GitHub can stamp an unassigned job at creation. Round-trip UTC timestamps
  // to reject malformed dates and calendar overflows normalized by Date.parse.
  if (typeof created !== "string" || start !== created) return false;
  const time = Date.parse(created);
  if (!Number.isFinite(time)) return false;
  const iso = new Date(time).toISOString();
  return created === iso || created === iso.replace(".000Z", "Z");
}

function requireCapacity(job, get) {
  const prefix = "https://api.github.com" + repo + "/check-runs/";
  if (job.conclusion !== "cancelled" || !unstarted(job) || ![null, ""].includes(job.runner_name) ||
      ![0, null].includes(job.runner_id) || !Array.isArray(job.steps) || job.steps.length !== 0 ||
      job.labels?.length !== 1 || !["ubuntu-latest", "windows-latest", "macos-latest"].includes(job.labels[0]) ||
      !job.check_run_url?.startsWith(prefix) || !id(job.check_run_url.slice(prefix.length))) {
    throw new Error("Expected a cancelled, unstarted hosted job");
  }
  const annotations = get(job.check_run_url.slice("https://api.github.com".length) + "/annotations?per_page=100");
  // Ignore at most one known informational notice. All other annotations
  // must reduce to exactly one hosted acquisition failure, in either order.
  const evidence = annotations.filter(entry => !(job.labels[0] === "macos-latest" &&
    entry.annotation_level === "notice" && entry.message === macCapacityNotice));
  if (annotations.length > 2 || evidence.length !== 1 || evidence[0].annotation_level !== "failure" ||
      typeof evidence[0].message !== "string" || !capacity.test(evidence[0].message)) {
    throw new Error("Missing unambiguous hosted capacity evidence");
  }
}

export function retryTarget([gate, target, key, sha, jobId, ...extra], get = github) {
  const merge = gate === "merge" && id(target);
  if ((!merge && !(gate === "release" && target === "main")) || !["ci", "minimax"].includes(key) ||
      !/^[0-9a-f]{40}$/.test(sha) || !id(jobId) || extra.length) {
    throw new Error("Expected (merge PR_NUMBER | release main) (ci | minimax) SHA JOB_ID [--retry]");
  }
  const event = merge ? "pull_request" : "push";
  const query = "?event=" + event + "&head_sha=" + sha + "&per_page=100";
  const { total_count, workflow_runs: runs } = get(actions + "/workflows/" + key + ".yml/runs" + query);
  if (!Array.isArray(runs) || !runs.length || runs.length !== total_count ||
      runs.some(run => !Number.isSafeInteger(run.run_number))) throw new Error("Incomplete run history");
  const run = runs.toSorted((a, b) => b.run_number - a.run_number)[0];
  if (!official(run.repository) || !official(run.head_repository) || run.head_sha !== sha || run.event !== event ||
      run.path !== ".github/workflows/" + key + ".yml" || !id(run.id) || run.status !== "completed" ||
      !["cancelled", "failure"].includes(run.conclusion) || ![1, 2].includes(run.run_attempt)) {
    throw new Error("Unexpected run or retry limit reached");
  }
  const page = get(actions + "/runs/" + run.id + "/jobs?filter=latest&per_page=100");
  const names = new Set(required[key]);
  let selected;
  if (!Array.isArray(page.jobs) || page.jobs.length !== page.total_count) throw new Error("Incomplete job list");
  // Check every scheduled job, including those listed after the selected one.
  for (const job of page.jobs) {
    if (job.run_id !== run.id || job.head_sha !== sha || job.head_branch !== run.head_branch ||
        job.status !== "completed") throw new Error("Unverified job");
    if (job.conclusion === "success") continue;
    // PRs do not expand the desktop and browser matrices. These are never retry targets.
    if (merge && key === "ci" && job.conclusion === "skipped" &&
        !names.has(job.name) && job.name !== "Classify changes") continue;
    if (!names.has(job.name)) throw new Error("Unexpected job or non-leaf check");
    requireCapacity(job, get);
    if (job.id === Number(jobId)) selected = job;
  }
  if (!selected) throw new Error("Target is not an unstarted check in the latest run");

  // Re-read the live candidate last, including after a previous dry run.
  if (merge) {
    const pr = get(repo + "/pulls/" + target);
    if (pr.state !== "open" || pr.draft !== false || pr.base.ref !== "main" ||
        !official(pr.head.repo) || pr.head.sha !== sha || pr.head.ref !== run.head_branch ||
        !run.pull_requests?.some(item => item.number === Number(target) && item.base.sha === pr.base.sha)) {
      throw new Error("Stale or unverified merge candidate");
    }
  } else if (run.head_branch !== "main" || get(repo + "/git/ref/heads/main").object.sha !== sha) {
    throw new Error("Stale release candidate");
  }
  return actions + "/jobs/" + jobId + "/rerun";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.GITHUB_ACTIONS) throw new Error("Run locally only");
  const args = process.argv.slice(2);
  const apply = args.at(-1) === "--retry";
  if (apply) args.pop();
  const path = retryTarget(args);
  if (apply) execFileSync("gh", ["api", "--hostname", "github.com", "--method", "POST", path], { timeout: 30_000 });
  console.log((apply ? "Requested " : "Dry run: ") + path);
}
