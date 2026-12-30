import test from "node:test";
import assert from "node:assert/strict";
import { verifyMainCI } from "../scripts/verify-main-ci.mjs";

const sha = "a".repeat(40);
const repo = { id: 1445998344, full_name: "topmindspace/dsh-super-kanban" };
const names = {
  ci: ["Node 22.19", "Node 24", "windows-latest Node 22.19", "windows-latest Node 24",
    "macos-latest Node 22.19", "chromium on ubuntu-latest --shard=1/2",
    "chromium on ubuntu-latest --shard=2/2", "chromium on windows-latest --filter=FirstUse",
    "webkit on macos-latest --collect"],
  minimax: ["package"],
};

function fixture() {
  const data = new Map();
  const calls = [];
  function workflow(key, id) {
    const run = { id, run_number: id, run_attempt: 2, repository: repo, head_repository: repo,
      path: ".github/workflows/" + key + ".yml", event: "push", head_sha: sha,
      head_branch: "main", status: "completed", conclusion: "success" };
    const jobs = names[key].map(name => ({ name, run_id: id, run_attempt: 2,
      head_sha: sha, head_branch: "main", status: "completed", conclusion: "success" }));
    const scope = { ...jobs[0], name: "Classify changes", steps: [] };
    jobs.push(scope);
    const runs = [run];
    data.set("/workflows/" + key + ".yml/runs", { total_count: 1, workflow_runs: runs });
    data.set("/runs/" + id + "/jobs", { total_count: jobs.length, jobs });
    return { runs, run, jobs, scope };
  }
  const ci = workflow("ci", 101), mini = workflow("minimax", 202);
  const get = path => {
    const url = new URL(path, "https://api.github.com");
    const key = url.pathname.replace("/repos/" + repo.full_name + "/actions", "");
    calls.push(key);
    if (key.endsWith("/runs")) {
      assert.equal(url.searchParams.get("event"), "push");
      assert.equal(url.searchParams.get("branch"), "main");
      assert.equal(url.searchParams.get("head_sha"), sha);
      data.get(key).total_count = data.get(key).workflow_runs.length;
    } else assert.equal(url.searchParams.get("filter"), "latest");
    assert.ok(data.has(key), path);
    return data.get(key);
  };
  const check = (wait = assert.fail) => verifyMainCI(sha, { get, wait, attempts: 3 });
  return { ci, mini, calls, check, data };
}

test("reuse all ten successful main jobs for this SHA only", async () => {
  const f = fixture();
  assert.deepEqual(await f.check(), { ci: "reuse", minimax: "reuse" });
  assert.equal(f.calls.length, 4);
});

test("wait for the main push instead of competing for the same runners", async () => {
  const f = fixture();
  Object.assign(f.ci.run, { status: "queued", conclusion: null });
  let waits = 0;
  assert.deepEqual(await f.check(() => {
    waits++;
    Object.assign(f.ci.run, { status: "completed", conclusion: "success" });
  }), { ci: "reuse", minimax: "reuse" });
  assert.equal(waits, 1);
  Object.assign(f.mini.run, { status: "in_progress", conclusion: null });
  await assert.rejects(f.check(() => {}), /still pending/);
});

test("missing or cancelled main CI runs only that suite on the tag", async () => {
  const f = fixture();
  f.ci.runs.length = 0;
  assert.deepEqual(await f.check(() => {}), { ci: "run", minimax: "reuse" });
  f.ci.runs.push(f.ci.run);
  f.mini.run.conclusion = "cancelled";
  assert.deepEqual(await f.check(), { ci: "reuse", minimax: "run" });
});

test("a failed or untrusted main result cannot authorize a release", async () => {
  for (const bad of [{ conclusion: "failure" }, { conclusion: "skipped" }, { conclusion: "timed_out" },
    { event: "pull_request" }, { event: "workflow_dispatch" }, { head_branch: "other" },
    { head_sha: "b".repeat(40) }, { path: ".github/workflows/other.yml" },
    { repository: { ...repo, id: 1 } }, { head_repository: { ...repo, full_name: "fork/repo" } }]) {
    const f = fixture();
    Object.assign(f.ci.run, bad);
    await assert.rejects(f.check());
  }
  const f = fixture();
  f.mini.runs.push({ ...f.mini.run, run_number: 203, conclusion: "failure" });
  await assert.rejects(f.check(), /failure/);
  await assert.rejects(verifyMainCI(sha, { get: () => { throw new Error("API unavailable"); } }), /API unavailable/);
});

test("success at workflow level cannot hide missing, skipped or mismatched jobs", async () => {
  for (const bad of [{ name: "other" }, { name: "Node 24" }, { status: "queued" },
    { conclusion: "skipped" }, { conclusion: "failure" }, { run_id: 404 },
    { head_sha: "b".repeat(40) }, { head_branch: "other" }]) {
    const f = fixture();
    Object.assign(f.ci.jobs.at(-2), bad);
    await assert.rejects(f.check());
  }
  const f = fixture();
  f.mini.jobs.length = 0;
  await assert.rejects(f.check());
  f.data.clear();
  await assert.rejects(f.check());
});

function limited(f, key, marker = "Docs and market only") {
  const { scope, jobs } = key === "ci" ? f.ci : f.mini;
  scope.steps.push({ name: marker, status: "completed", conclusion: "success" });
  // GitHub may report one skipped job per unexpanded matrix.
  for (const job of jobs) {
    if (job !== scope && !job.name.startsWith("Node ")) job.conclusion = "skipped";
  }
  return scope;
}

test("core main CI always requires full tag checks, independently for each workflow", async () => {
  const f = fixture();
  limited(f, "minimax", "Core checks only");
  assert.deepEqual(await f.check(), { ci: "reuse", minimax: "run" });
  limited(f, "ci", "Core checks only");
  assert.deepEqual(await f.check(), { ci: "run", minimax: "run" });
  // Even expanded success names cannot override an explicit reduction.
  for (const job of f.ci.jobs) job.conclusion = "success";
  assert.deepEqual(await f.check(), { ci: "run", minimax: "run" });
});

test("a failed suite, forged marker or missing classifier cannot authorize tag fallback or reuse", async () => {
  for (const key of ["ci", "minimax"]) {
    for (const change of [
      suite => { suite.run.conclusion = "failure"; },
      suite => { suite.jobs[0].conclusion = "failure"; },
      suite => { suite.scope.steps[0].status = "in_progress"; },
      suite => { suite.scope.steps[0].conclusion = "failure"; },
      suite => { suite.scope.steps[0].name = "unrecognized"; },
      suite => { suite.scope.run_id = 42; },
      suite => { suite.jobs[0].steps = suite.scope.steps; suite.scope.steps = []; },
    ]) {
      const f = fixture();
      limited(f, key, "Core checks only");
      change(key === "ci" ? f.ci : f.mini);
      await assert.rejects(f.check());
    }
    const f = fixture();
    const suite = key === "ci" ? f.ci : f.mini;
    suite.scope.steps.push({ name: "Core checks only", status: "completed", conclusion: "failure" });
    await assert.rejects(f.check(), /classification step/);
    suite.scope.name = "other";
    await assert.rejects(f.check(), /classification/);
  }
});

test("verified docs/market runs trigger full checks on the tag, per suite", async () => {
  const f = fixture();
  limited(f, "ci");
  assert.deepEqual(await f.check(), { ci: "run", minimax: "reuse" });
  limited(f, "minimax");
  assert.deepEqual(await f.check(), { ci: "run", minimax: "run" });
  const g = fixture();
  const scope = limited(g, "ci");
  scope.steps[0].conclusion = "skipped";
  for (const job of g.ci.jobs) job.conclusion = "success";
  limited(g, "minimax");
  assert.deepEqual(await g.check(), { ci: "reuse", minimax: "run" });
});

test("a marker cannot excuse a failed, missing, untrusted or skipped Linux check", async () => {
  for (const change of [
    (jobs, scope) => { scope.steps[0].conclusion = "skipped"; },
    (jobs, scope) => { scope.head_sha = "b".repeat(40); },
    (jobs, scope) => { scope.conclusion = "skipped"; },
    jobs => { jobs[1].name = "other"; },
    jobs => { jobs[0].conclusion = "skipped"; },
    jobs => { jobs[2].conclusion = "failure"; },
    jobs => { jobs[2].status = "queued"; },
  ]) {
    const f = fixture();
    change(f.ci.jobs, limited(f, "ci"));
    await assert.rejects(f.check());
  }
});
