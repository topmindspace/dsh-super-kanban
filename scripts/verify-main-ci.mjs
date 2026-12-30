// Use only GitHub's own workflow and job records. No artifacts or job outputs
// from the unprivileged CI runs enter the publishing job.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

export const repository = "topmindspace/dsh-super-kanban";
const actions = "/repos/" + repository + "/actions";
export const official = repo => repo?.id === 1445998344 && repo.full_name === repository;
const linux = ["Node 22.19", "Node 24"];
export const required = {
  ci: [
    ...linux, "windows-latest Node 22.19", "windows-latest Node 24",
    "macos-latest Node 22.19", "chromium on ubuntu-latest --shard=1/2",
    "chromium on ubuntu-latest --shard=2/2", "chromium on windows-latest --filter=FirstUse",
    "webkit on macos-latest --collect",
  ],
  minimax: ["package"],
};

export function github(path) {
  return JSON.parse(execFileSync("gh", ["api", "--hostname", "github.com", path],
    { encoding: "utf8", timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }));
}

function latestRun(key, sha, get) {
  const file = key + ".yml";
  const query = "?event=push&branch=main&head_sha=" + sha + "&per_page=100";
  const { total_count, workflow_runs: runs } = get(actions + "/workflows/" + file + "/runs" + query);
  if (!Array.isArray(runs) || runs.length !== total_count) throw new Error("Incomplete run history for " + file);
  for (const run of runs) {
    if (!official(run.repository) || !official(run.head_repository) || run.path !== ".github/workflows/" + file ||
        run.head_sha !== sha || run.head_branch !== "main" || run.event !== "push" ||
        !Number.isSafeInteger(run.id) || !Number.isSafeInteger(run.run_number)) {
      throw new Error("Unexpected main push identity for " + file);
    }
  }
  return runs.toSorted((a, b) => b.run_number - a.run_number)[0];
}

function checkJobs(key, run, get) {
  const { total_count, jobs } = get(actions + "/runs/" + run.id + "/jobs?filter=latest&per_page=100");
  if (!Array.isArray(jobs) || jobs.length !== total_count) throw new Error("Incomplete job list for " + key);
  // Skipped matrices need not have expanded job names. Only an explicit
  // successful step on the official run can select the full tag fallback.
  const classifiers = jobs.filter(job => job.name === "Classify changes");
  if (classifiers.length !== 1 || classifiers[0].conclusion !== "success") {
    throw new Error("Missing or ambiguous classification for " + key);
  }
  const markers = classifiers[0].steps?.filter(step =>
    ["Docs and market only", "Core checks only"].includes(step.name)) ?? [];
  if (markers.some(step => step.status !== "completed" || !["success", "skipped"].includes(step.conclusion))) {
    throw new Error("Unverified classification step in run " + run.id);
  }
  const limited = markers.some(step => step.conclusion === "success");
  const missing = new Set(limited ? (key === "ci" ? linux : []) : required[key]);
  for (const job of jobs) {
    if (job.run_id !== run.id || job.head_sha !== run.head_sha || job.head_branch !== "main" ||
        job.status !== "completed" ||
        (job.conclusion !== "success" && !(limited && job.conclusion === "skipped"))) {
      throw new Error("Unverified job in run " + run.id);
    }
    if (job.conclusion === "success") missing.delete(job.name);
  }
  if (missing.size) throw new Error("Missing successful jobs: " + [...missing].join(", "));
  return limited ? "run" : "reuse";
}

export async function verifyMainCI(sha, { get = github, wait = sleep, attempts = 61 } = {}) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("Expected a full commit SHA");
  for (let i = 0; i < attempts; i++) {
    const result = {};
    const pending = [];
    for (const key of Object.keys(required)) {
      const run = latestRun(key, sha, get);
      // Give a simultaneous push of main and the tag time to register.
      if (!run && i === 0) pending.push(key);
      else if (!run) result[key] = "run";
      else if (run.status !== "completed") pending.push(key);
      else if (run.conclusion === "cancelled") result[key] = "run";
      else if (run.conclusion === "success") {
        result[key] = checkJobs(key, run, get);
        const action = result[key] === "reuse" ? "Verified" : "Limited checks; run full suite for";
        console.log(action + " " + key + " at https://github.com/" + repository + "/actions/runs/" + run.id);
      } else {
        throw new Error(key + " main run " + run.id + " ended with " + run.conclusion);
      }
    }
    if (!pending.length) return result;
    console.log("Waiting for main: " + pending.join(", "));
    if (i + 1 < attempts) await wait(30_000);
  }
  throw new Error("Main CI still pending. After it passes, retry the failed release job.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const decisions = await verifyMainCI(process.env.GITHUB_SHA);
  for (const [key, decision] of Object.entries(decisions)) {
    console.log(key + ": " + decision);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, key + "=" + decision + "\n");
  }
}
