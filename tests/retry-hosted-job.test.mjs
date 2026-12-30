import assert from "node:assert/strict";
import test from "node:test";
import { retryTarget } from "../scripts/retry-hosted-job.mjs";

function fixture(merge = true) {
  const sha = "b".repeat(40);
  const repo = { id: 1445998344, full_name: "topmindspace/dsh-super-kanban" };
  const prefix = "/repos/" + repo.full_name;
  const key = merge ? "ci" : "minimax";
  const run = { repository: repo, head_repository: repo, id: 1, run_number: 6, run_attempt: 1,
    head_sha: sha, head_branch: merge ? "topic" : "main", event: merge ? "pull_request" : "push",
    pull_requests: [{ number: 3, base: { sha: "c".repeat(40) } }],
    status: "completed", conclusion: "cancelled", path: ".github/workflows/" + key + ".yml" };
  const job = { id: 20, run_id: run.id, name: merge ? "webkit on macos-latest --collect" : "package",
    labels: [merge ? "macos-latest" : "ubuntu-latest"], head_sha: sha, head_branch: run.head_branch,
    status: "completed", conclusion: "cancelled", started_at: null, runner_name: null, runner_id: 0, steps: [],
    check_run_url: "https://api.github.com" + prefix + "/check-runs/20" };
  const passed = { ...job, id: 10, name: "Classify changes", conclusion: "success" };
  const pr = { state: "open", draft: false, base: { ref: "main", sha: "c".repeat(40) },
    head: { ref: "topic", sha, repo } };
  const main = { object: { sha } };
  const annotations = [{ annotation_level: "failure",
    message: "The job was not acquired by Runner of type hosted even after multiple attempts." }];
  const jobs = [passed, job];
  const otherAnnotations = structuredClone(annotations);
  const runs = [run];
  const get = path => {
    switch (path.slice(prefix.length).split("?")[0]) {
      case "/actions/workflows/" + key + ".yml/runs": return { total_count: runs.length, workflow_runs: runs };
      case "/actions/runs/1/jobs": return { total_count: jobs.length, jobs };
      case "/check-runs/20/annotations": return annotations;
      case "/check-runs/21/annotations": return otherAnnotations;
      case "/pulls/3": return pr;
      case "/git/ref/heads/main": return main;
      default: assert.fail("Unexpected call");
    }
  };
  const args = [...(merge ? ["merge", "3"] : ["release", "main"]), key, sha, "20"];
  const check = () => retryTarget(args, get);
  return { check, run, runs, jobs, job, passed, pr, main, annotations, otherAnnotations, args };
}

// Redacted Actions shape: an unassigned macOS job can be stamped as
// started at creation, while its enclosing run reports failure.
const created = "2026-01-10T12:34:56Z";
const notice = { annotation_level: "notice",
  message: "Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times." };

function capacityRun() {
  const f = fixture();
  f.run.conclusion = "failure";
  Object.assign(f.job, { created_at: created, started_at: created, runner_name: "" });
  f.annotations[0].message = "The job was not acquired by Runner of type hosted even after multiple attempts";
  f.annotations.push({ ...notice });
  return f;
}

const expected = "/repos/topmindspace/dsh-super-kanban/actions/jobs/20/rerun";

test("unexpanded PR matrices do not block a targeted retry of a required Node job", () => {
  const f = fixture();
  f.job.name = "Node 22.19";
  const skipped = { ...f.job, id: 21, name: "desktop", conclusion: "skipped" };
  f.jobs.push(skipped);
  assert.equal(f.check(), expected);
  skipped.name = "Node 24";
  assert.throws(f.check, /cancelled, unstarted/);
});

test("a failed run can contain only successes and cancelled capacity checks", () => {
  const f = fixture();
  f.run.conclusion = "failure";
  assert.equal(f.check(), expected);
});

test("an unassigned job can have the exact creation timestamp as its start", () => {
  const f = fixture();
  Object.assign(f.job, { created_at: created, started_at: created });
  assert.equal(f.check(), expected);
});

test("the macOS capacity notice can accompany the failure in either order", () => {
  const f = fixture();
  f.annotations.push({ ...notice });
  assert.equal(f.check(), expected);
  f.annotations.reverse();
  assert.equal(f.check(), expected);
});

test("the observed hosted capacity shape selects only the requested job and checks all siblings", () => {
  const f = capacityRun();
  assert.equal(f.check(), expected);
  const sibling = { ...f.job, id: 21, name: "macos-latest Node 22.19",
    check_run_url: f.job.check_run_url.replace(/20$/, "21") };
  f.jobs.push(sibling);
  assert.equal(f.check(), expected);
  f.otherAnnotations[0].message = "Cancelled manually";
  assert.throws(f.check, /capacity evidence/);
  for (const conclusion of ["failure", "skipped", "timed_out"]) {
    sibling.conclusion = conclusion;
    assert.throws(f.check, /cancelled, unstarted/);
  }
});

test("equal timestamps require a valid GitHub timestamp and no runner or steps", () => {
  for (const bad of [
    ...[undefined, "", 123, "invalid", "2026-02-30T12:34:56Z", "2026-01-10"].map(value =>
      ({ created_at: value, started_at: value })),
    { created_at: undefined }, { started_at: "2026-01-10T12:34:57Z" }, { started_at: created.replace("Z", ".000Z") },
    { runner_id: 55 }, { runner_name: "assigned" }, { steps: [{ name: "Set up job" }] }, { steps: null },
    { conclusion: "failure" },
  ]) {
    const f = capacityRun();
    Object.assign(f.job, bad);
    assert.throws(f.check, /cancelled, unstarted/);
  }
});

test("only a single hosted allocation failure and its optional capacity notice are allowed", () => {
  for (const change of [
    f => f.annotations.shift(),
    f => f.annotations.push({ ...notice }),
    f => { f.annotations[1] = { ...f.annotations[0] }; },
    f => { f.annotations[1] = { annotation_level: "failure", message: "Tests failed" }; },
    f => { f.annotations[1].annotation_level = "warning"; },
    f => { f.annotations[1].message = "Unrelated notice"; },
    f => { f.annotations[0].message += " and a test failed"; },
    f => { f.job.labels = ["ubuntu-latest"]; },
  ]) {
    const f = capacityRun();
    change(f);
    assert.throws(f.check, /capacity evidence/);
  }
});

test("only the selected unstarted leaf is eligible, on the current merge or release candidate", () => {
  for (const merge of [true, false]) {
    const f = fixture(merge);
    for (const attempt of [1, 2]) {
      f.run.run_attempt = attempt;
      assert.equal(f.check(), expected);
    }
    f.args[4] = "10";
    assert.throws(f.check, /Target/);
  }
});

test("never retry a real failure, a started job, an unknown cancellation or a non-check", () => {
  for (const bad of [{ conclusion: "failure" }, { conclusion: "success" }, { status: "queued" },
    { started_at: "2026-01-01" }, { runner_id: 77 }, { runner_name: "runner" }, { steps: [{}] },
    { labels: ["self-hosted"] }, { name: "Classify changes" }, { name: "Publish to npm" },
    { check_run_url: "https://example.invalid/check-runs/20" }, { head_sha: "old" }, { run_id: 2 }]) {
    const f = fixture();
    Object.assign(f.job, bad);
    assert.throws(f.check);
  }
  for (const change of [
    f => { f.annotations.length = 0; },
    f => { f.annotations[0].message = "Cancelled by operator"; },
    f => { f.annotations.push({ message: "Other failure" }); },
    f => { f.passed.conclusion = "failure"; },
    f => { f.args[0] = "daily"; },
    f => { f.args[2] = "release"; },
    f => { f.args[4] = "20/../../runs"; },
  ]) {
    const f = fixture();
    change(f);
    assert.throws(f.check);
  }
});

test("reject stale, untrusted, unfinished and over-budget runs", () => {
  for (const bad of [{ run_attempt: 3 }, { run_attempt: 0 }, { status: "in_progress" },
    { conclusion: "timed_out" }, { conclusion: "success" }, { event: "workflow_dispatch" }, { head_sha: "old" },
    { path: ".github/workflows/release.yml" }, { repository: {} }, { head_repository: {} }]) {
    const f = fixture();
    Object.assign(f.run, bad);
    assert.throws(f.check, /Unexpected run/);
  }
  for (const change of [
    f => { f.pr.head.sha = "old"; }, f => { f.pr.base.sha = "new"; }, f => { f.pr.draft = true; },
    f => { f.pr.state = "closed"; }, f => { f.runs.push({ ...f.run, run_number: 7, status: "queued" }); },
  ]) {
    const f = fixture();
    change(f);
    assert.throws(f.check);
  }
  const f = fixture(false);
  f.main.object.sha = "new";
  assert.throws(f.check, /Stale/);
});
