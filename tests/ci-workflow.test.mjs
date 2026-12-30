import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const workflow = key => fs.readFileSync(new URL("../.github/workflows/" + key + ".yml", import.meta.url), "utf8");
const job = (file, name) => file.split("\n  " + name + ":\n")[1].split(/^  [\w-]+:/m)[0];

test("one PR workflow, candidate and verifier pushes, and trusted release entry points", () => {
  const ci = workflow("ci");
  assert.match(ci, /^  pull_request:\n    branches: \[main\]\n  workflow_dispatch:/m);
  assert.match(ci, /group: ci-.*github\.event_name == 'pull_request' && github\.ref \|\| github\.run_id/);
  assert.match(ci, /cancel-in-progress: .*github\.event_name == 'pull_request'/);
  assert.doesNotMatch(workflow("minimax"), /pull_request/);
  for (const key of ["ci", "minimax"]) {
    const file = workflow(key);
    assert.doesNotMatch(file, /: write|pull_request_target|paths-ignore/);
    assert.match(file, /^  push:\n    branches: \[main\]\n    paths: \[\.github\/market-preview\.json, \.github\/minimax-preview\.json, scripts\/verify-main-ci\.mjs\]$/m);
    assert.match(file, /^  workflow_dispatch:$/m);
    assert.match(file, /^  workflow_call:$/m);
    const scope = job(file, "scope");
    assert.match(scope, /name: Classify changes/);
    assert.match(scope, /fetch-depth: 0\s+persist-credentials: false/);
    assert.match(scope, /git diff --quiet "\$BASE_SHA" HEAD -- scripts\/ci-scope\.mjs/);
    assert.ok(scope.includes("node scripts/ci-scope.mjs " + key));
    assert.match(scope, /name: Docs and market only\s+if: steps\.diff\.outputs\.mode == 'limited'/);
    assert.match(scope, /name: Core checks only\s+if: steps\.diff\.outputs\.mode == 'core'/);
    assert.match(scope, /else\s+echo "mode=full" \| tee -a "\$GITHUB_OUTPUT"/);
  }
  assert.match(job(ci, "scope"), /github\.event\.pull_request\.base\.sha \|\| github\.event\.before/);
  assert.match(job(ci, "scope"), /extended: .*github\.event_name != 'pull_request' && steps\.diff\.outputs\.mode == 'full'/);
  const browser = job(ci, "browser");
  assert.match(browser, /needs: scope\s+if: needs\.scope\.outputs\.extended == 'true'\n/);
  assert.doesNotMatch(ci + workflow("minimax"), /windows-latest|macos-latest|desktop\.yml/);
  for (const shard of [1, 2]) {
    assert.ok(browser.includes('os: ubuntu-latest, engine: chromium, cases: "--shard=' + shard + '/2"'));
  }
  assert.match(job(workflow("minimax"), "package"), /needs: scope\s+if: needs\.scope\.outputs\.mode != 'limited' && needs\.scope\.outputs\.mode != 'core'/);
});

test("protected checks fail on classification errors and share PR work without duplicating the suite", () => {
  const linux = job(workflow("ci"), "test");
  assert.match(linux, /needs: scope[\s\S]*!cancelled\(\)/);
  assert.match(linux, /needs.scope.result != 'success'\s+run: exit 1/);
  assert.match(linux, /name: Node \$\{\{ matrix\.node \}\}/);
  assert.match(linux, /node: \["22.19", "24"\]/);
  assert.match(linux, /mode != 'limited' && \(matrix.node == '22.19' \|\| needs.scope.outputs.extended == 'true'\)\s+run: npm test\n/);
  assert.match(linux, /mode == 'limited' && matrix.node == '22.19'\s+run: node --test tests\/market-index.test.mjs tests\/release-pin-and-docs.test.mjs/);
  assert.match(linux, /mode != 'limited' && \(matrix.node == '24' \|\| needs.scope.outputs.extended == 'true'\)\s+run: \|\s+npm run check:client\s+npm run validate/);
  assert.match(linux, /matrix.node == '24' \|\| needs.scope.outputs.extended == 'true'\s+run: \|\s+npm run check:privacy\s+npm run check:docs\s+npm run check:version\s+node scripts\/build-market-index.mjs --check/);
  assert.match(linux, /extended == 'true'\s+run: npm run build:demo/);
  assert.doesNotMatch(linux, /node --check/);
});

test("affected packages and bundled guides are checked even without the release matrix", () => {
  const file = workflow("ci");
  const scope = job(file, "scope");
  for (const name of ["pack", "mini"]) {
    assert.ok(scope.includes(name + ": ${{ steps.diff.outputs." + name + " }}"));
  }
  const linux = job(file, "test");
  assert.match(linux, /mode != 'limited' \|\| needs.scope.outputs.pack == 'true'\)\)\s+run: npm pack --dry-run --ignore-scripts --json \| node scripts\/check-package.mjs/);
  assert.match(linux, /mini == 'true' \|\| \(github.event_name == 'pull_request' && needs.scope.outputs.mode == 'full'\)\)\s+run: \|\s+npm ci --prefix platform --ignore-scripts\s+npm test --prefix platform\s+npm run build:minimax --prefix platform\s+node scripts\/prepare-minimax-import.mjs --check/);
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

test("desktop checks run one chosen platform and suite, only on demand", () => {
  const file = workflow("desktop");
  assert.match(file, /^on:\n  workflow_dispatch:\n/m);
  assert.doesNotMatch(file, /workflow_call|pull_request|push:|schedule:|: write|matrix:|self-hosted/);
  assert.match(file, /contents: read/);
  assert.match(file, /inputs.platform == 'macOS' && 'macos-latest' \|\| 'windows-latest'/);
  assert.match(file, /inputs.suite == 'Node 24' && '24' \|\| '22.19'/);
  assert.match(file, /'webkit' \|\| 'chromium'/);
  assert.match(file, /'--collect' \|\| '--filter=FirstUse'/);
  assert.match(file, /npm run check:preview/);
});
