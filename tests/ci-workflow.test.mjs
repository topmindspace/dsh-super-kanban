import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("MiniMax PR checks cover the shared inputs to cross-host and reopen tests", () => {
  const workflow = fs.readFileSync(new URL("../.github/workflows/minimax.yml", import.meta.url), "utf8");
  const trigger = workflow.split(/^  pull_request:\s*$/m)[1]?.split(/^  [\w-]+:/m)[0];
  assert.ok(trigger, "missing pull_request trigger");
  if (!/^    paths:/m.test(trigger)) return; // Unfiltered PRs also cover these inputs.
  const paths = [...trigger.matchAll(/^      - ['"]?([^'"\s]+)['"]?\s*$/gm)].map(match => match[1]);
  const shared = [
    "client.js", "tests/browser/fixture.mjs", "scripts/build-client.mjs", "scripts/validate.mjs",
    "scripts/dsh-test-host.mjs", "scripts/check-version.mjs",
    "scripts/prepare-minimax-import.mjs", "scripts/release.mjs", "scripts/check-package.mjs",
  ];
  assert.deepEqual(shared.filter(file => !paths.some(pattern => path.posix.matchesGlob(file, pattern))), []);
});

const workflow = key => fs.readFileSync(new URL("../.github/workflows/" + key + ".yml", import.meta.url), "utf8");
const job = (file, name) => file.split("\n  " + name + ":\n")[1].split(/^  [\w-]+:/m)[0];

test("both direct workflows classify the complete Git range and guard every heavy job", () => {
  for (const [key, heavy] of [["ci", ["desktop", "browser"]], ["minimax", ["package"]]]) {
    const file = workflow(key);
    assert.doesNotMatch(file, /paths(-ignore)?:|: write|pull_request_target/);
    for (const event of ["push", "pull_request", "workflow_call", "workflow_dispatch"]) {
      assert.ok(file.includes("\n  " + event + ":\n"));
    }
    const scope = job(file, "scope");
    assert.match(scope, /name: Classify changes/);
    assert.match(scope, /fetch-depth: 0\s+persist-credentials: false/);
    assert.match(scope, /github\.event\.pull_request\.base\.sha \|\| github\.event\.before/);
    assert.match(scope, /git diff --quiet "\$BASE_SHA" HEAD -- scripts\/ci-scope\.mjs/);
    assert.ok(scope.includes("node scripts/ci-scope.mjs " + key));
    assert.match(scope, /name: Docs and market only\s+if: steps\.diff\.outputs\.mode == 'limited'/);
    assert.match(scope, /name: Core checks only\s+if: steps\.diff\.outputs\.mode == 'core'/);
    assert.match(scope, /else\s+echo "mode=full" \| tee -a "\$GITHUB_OUTPUT"/);
    for (const name of heavy) {
      assert.match(job(file, name), /needs: scope\s+if: needs\.scope\.outputs\.mode != 'limited' && needs\.scope\.outputs\.mode != 'core'\n/);
    }
  }
  assert.match(job(workflow("ci"), "browser"), /os: macos-latest, engine: webkit, cases: "--collect"/);
});

test("only superseded PRs in the same workflow share a cancellation group", () => {
  for (const key of ["ci", "minimax"]) {
    const file = workflow(key);
    assert.ok(file.includes("  group: " + key + "-${{ github.event_name == 'pull_request' && github.ref || github.run_id }}\n"));
    assert.match(file, /^  cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/m);
    assert.match(file, /^  push:\n    branches: \[main\]$/m);
  }
});

test("both protected Linux checks validate the fast path and cannot silently skip on scope failure", () => {
  const linux = job(workflow("ci"), "test");
  assert.match(linux, /needs: scope[\s\S]*!cancelled\(\)/);
  assert.match(linux, /needs.scope.result != 'success'\s+run: exit 1/);
  assert.match(linux, /name: Node \$\{\{ matrix\.node \}\}/);
  assert.match(linux, /node: \["22.19", "24"\]/);
  const steps = linux.split(/\n      - name: /);
  for (const command of ["npm run check:docs", "npm run check:privacy", "npm run check:version",
    "node scripts/build-market-index.mjs --check"]) {
    assert.ok(steps.some(step => step.includes(command) && !step.includes("if:")), command);
  }
  assert.match(linux, /mode == 'limited'\s+run: node --test tests\/market-index.test.mjs tests\/release-pin-and-docs.test.mjs/);
  assert.doesNotMatch(linux, /node --check/);
  for (const command of ["npm run check:client", "run: npm test", "npm run validate",
    "npm run build:demo"]) {
    assert.ok(steps.some(step => step.includes(command) && /if: needs\.scope\.outputs\.mode != 'limited'\n/.test(step)
      && !step.includes("continue-on-error")), command);
  }
});

test("the baseline Linux job checks the shipped guides and shared packages on reduced runs", () => {
  const file = workflow("ci");
  const scope = job(file, "scope");
  for (const name of ["pack", "mini"]) {
    assert.ok(scope.includes(name + ": ${{ steps.diff.outputs." + name + " }}"));
  }
  const linux = job(file, "test");
  assert.match(linux, /if: needs\.scope\.outputs\.mode != 'limited' \|\| \(needs\.scope\.outputs\.pack == 'true' && matrix\.node == '22\.19'\)\s+run: npm pack --dry-run --ignore-scripts --json \| node scripts\/check-package.mjs/);
  assert.match(linux, /if: needs\.scope\.outputs\.mini == 'true' && matrix\.node == '22\.19'\s+run: \|\s+npm ci --prefix platform --ignore-scripts\s+npm test --prefix platform\s+npm run build:minimax --prefix platform\s+node scripts\/prepare-minimax-import.mjs --check/);
  assert.match(JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url))).scripts["check:docs"],
    /node scripts\/build-demo.mjs --check/);
});

test("Linux coverage is opt-in for direct manual runs on Node 22.19", () => {
  const file = workflow("ci");
  assert.match(file, /^  workflow_dispatch:\n    inputs:\n      coverage:\n        description: .+\n        type: boolean\n        default: false$/m);
  const coverage = job(file, "test").split("\n      - name: ").find(step => step.startsWith("Unit test coverage report"));
  assert.ok(coverage, "missing unit test coverage report");
  assert.match(coverage, /^        if: github\.event_name == 'workflow_dispatch' && inputs\.coverage == true && matrix\.node == '22\.19'$/m);
  assert.match(coverage, /^        continue-on-error: true$/m);
  assert.match(coverage, /node --test --experimental-test-coverage "tests\/\*\*\/\*\.test\.mjs"/);
  assert.match(coverage, /tail -40 coverage\.log >> "\$GITHUB_STEP_SUMMARY"/);
});
