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
