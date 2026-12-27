import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ciScope } from "../scripts/ci-scope.mjs";

// Use Git objects, not host filenames (including on Windows). No checkout,
// global identity, real remotes, or private event payloads.
function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "sk-ci-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (args, input) => execFileSync("git", args, { cwd, input, encoding: "utf8" }).trim();
  git(["init", "-q", "--object-format=sha1"]);
  function commit(changes, ...parents) {
    git(["read-tree", parents[0] || "--empty"]);
    for (const [file, value] of Object.entries(changes)) {
      if (value === null) git(["update-index", "--force-remove", "--", file]);
      else {
        const [mode, content] = Array.isArray(value) ? value : ["100644", value];
        const hash = git(["hash-object", "-w", "--stdin"], content);
        git(["update-index", "--add", "--cacheinfo", mode, hash, file]);
      }
    }
    return commitTree(git(["write-tree"]), ...parents);
  }
  function commitTree(tree, ...parents) {
    const sha = git(["-c", "user.name=Fixture", "-c", "user.email=fixture",
      "commit-tree", tree, ...parents.flatMap(parent => ["-p", parent]), "-m", "test"]);
    git(["update-ref", "HEAD", sha]);
    return sha;
  }
  const root = commit({ "README.md": "guide", "client.js": "product" });
  function scope(sha, event, key = "ci", overrides = {}) {
    const ref = event.pull_request ? "refs/pull/5/merge" : "refs/heads/main";
    return ciScope(key, {
      GITHUB_EVENT_NAME: event.pull_request ? "pull_request" : "push",
      GITHUB_REPOSITORY: "demo/demo", GITHUB_REF: ref, GITHUB_SHA: sha,
      GITHUB_WORKFLOW_REF: "demo/demo/.github/workflows/" + key + ".yml@" + ref,
      ...overrides,
    }, event, cwd);
  }
  return { root, commit, commitTree, git, scope };
}

test("direct docs pushes only, across the entire push range", t => {
  const { root, commit, scope } = fixture(t);
  const product = commit({ "server/api.mjs": "changed" }, root);
  const after = commit({ "AGENTS.md": "a", "docs/RELEASE.md": "b", "README.en.md": "c" }, product);
  const event = { before: product, after };
  for (const key of ["ci", "minimax"]) {
    assert.equal(scope(after, event, key), "limited");
    assert.equal(scope(after, { before: root, after }, key), "full");
    for (const overrides of [{ GITHUB_EVENT_NAME: "workflow_dispatch" }, { GITHUB_EVENT_NAME: "workflow_call" },
      { GITHUB_WORKFLOW_REF: "demo/demo/.github/workflows/release.yml@refs/heads/main" },
      { GITHUB_REF: "refs/tags/v1" }, { GITHUB_SHA: root }]) {
      assert.equal(scope(after, event, key, overrides), "full");
    }
  }
  for (const invalid of [{}, { ...event, forced: true }, { ...event, after: root },
    ...[after, "0".repeat(40), "b".repeat(40), "HEAD", "--help"].map(before => ({ before, after }))]) {
    assert.equal(scope(after, invalid), "full");
  }
});

test("PR compares both the true fork point and the tested merge against its current base", t => {
  const { root, commit, scope } = fixture(t);
  const base = commit({ "client.js": "updated" }, root);
  const docs = { "docs/DEVELOPMENT.md": "guide" };
  const pr = (head, sha = base) => ({ pull_request: { base: { sha, ref: "main" }, head: { sha: head } } });
  const head = commit(docs, root);
  const merge = commit(docs, base, head);
  assert.equal(scope(merge, pr(head)), "limited");
  assert.equal(scope(merge, pr(head), "minimax"), "limited");
  assert.equal(scope(merge, pr(head, root)), "full");
  assert.equal(scope(merge, pr(root)), "full");
  const conflict = commit({ ...docs, "client.js": "resolved" }, base, head);
  assert.equal(scope(conflict, pr(head)), "full");
  // A branch change already present on main disappears in a two-dot diff.
  const mixed = commit({ ...docs, "client.js": "updated" }, root);
  assert.equal(scope(commit(docs, base, mixed), pr(mixed)), "full");
});

const titles = "server/titles.mjs";
const titleTest = "tests/titles.test.mjs";
const pull = (base, head) => ({ number: 5, action: "synchronize", pull_request: {
  base: { sha: base, ref: "main" }, head: { sha: head, repo: { full_name: "demo/demo" } },
} });

test("only direct in-repo PRs modifying known pure logic or Node regressions can use core", t => {
  const { root, commit, scope } = fixture(t);
  const base = commit({ [titles]: "old", [titleTest]: "old" }, root);
  const change = { [titles]: "score", [titleTest]: "test" };
  const head = commit(change, base);
  const event = pull(base, head);
  for (const key of ["ci", "minimax"]) assert.equal(scope(head, { before: base, after: head }, key), "full");
  const merge = commit(change, base, head);
  for (const key of ["ci", "minimax"]) {
    for (const action of ["opened", "synchronize", "reopened"]) {
      assert.equal(scope(merge, { ...event, action }, key), "core");
    }
    for (const overrides of [{ GITHUB_EVENT_NAME: "workflow_dispatch" }, { GITHUB_EVENT_NAME: "workflow_call" },
      { GITHUB_WORKFLOW_REF: "demo/demo/.github/workflows/release.yml@refs/pull/5/merge" },
      { GITHUB_REF: "refs/tags/v1", GITHUB_WORKFLOW_REF: "demo/demo/.github/workflows/" + key + ".yml@refs/tags/v1" }]) {
      assert.equal(scope(merge, event, key, overrides), "full");
    }
  }
  assert.equal(scope(merge, { ...event, number: 6 }), "full");
  assert.equal(scope(merge, { ...event, action: "unknown" }), "full");
  event.pull_request.head.repo.full_name = "fork/demo";
  assert.equal(scope(merge, event), "full");
});

test("core rejects mixed tiers, unsafe paths, mode changes and discrepancies between PR ranges", t => {
  const { root, commit, scope } = fixture(t);
  const base = commit({ [titleTest]: "old" }, root);
  const change = { [titleTest]: "test" };
  for (const extra of [
    { [titles]: "added" }, { [titleTest]: null }, { [titleTest]: ["100755", "run"] },
    { [titleTest]: ["120000", "../client.js"] }, { "client.js": null, [titleTest]: "product" },
    ...["README.md", "scripts/ci-scope.mjs", ".github/workflows/minimax.yml", "package.json",
      "platform/tests/cross-host.mjs", "tests/browser/run.mjs", "install.sh", "server/store.mjs",
      "server/auth.mjs", "server/paired-sync.mjs", "server/unknown.mjs", "tests/unknown.test.mjs",
      "tests/titles.test.mjs.bak"].map(file => ({ [file]: "other" })),
  ]) {
    const changes = { ...change, ...extra };
    const head = commit(changes, base);
    assert.equal(scope(commit(changes, base, head), pull(base, head)), "full", JSON.stringify(extra));
  }
  const advanced = commit({ "client.js": "updated" }, base);
  const hidden = commit({ ...change, "client.js": "updated" }, base);
  assert.equal(scope(commit(change, advanced, hidden), pull(advanced, hidden)), "full");
  const head = commit(change, base);
  for (const resolution of [{ "client.js": "resolved" }, { "README.md": "guide only" }, {}]) {
    assert.equal(scope(commit(resolution, advanced, head), pull(advanced, head)), "full");
  }
  assert.equal(scope(commit(change, advanced, head), pull(advanced, head)), "core");
});

test("unknown, executable, mixed and renamed product paths never take the shortcut", t => {
  const { root, commit, scope } = fixture(t);
  for (const changes of [
    { "README.md": "product", "client.js": null },
    { "README.md": null, "server/copied.js": "guide" },
    { "docs/guide.md": ["120000", "client.js"] }, { "docs/guide.md": ["100755", "code"] },
    ...[".github/workflows/ci.yml", "docs/index.html", "docs/plugin/en.md", "docs/script.js",
      "scripts/ci-scope.mjs", "platform/package-lock.json", "other.md", ".github/market-preview.json",
      "docs/guide with spaces.md"].map(file => ({ [file]: "other" })),
  ]) {
    const after = commit({ "AGENTS.md": "guide", ...changes }, root);
    assert.equal(scope(after, { before: root, after }), "full", JSON.stringify(changes));
  }
});

test("a newline inside a single Git path requires full checks", t => {
  const { root, commitTree, git, scope } = fixture(t);
  // Git for Windows rejects newlines in the index. Build the tree directly
  // and verify the exact NUL-delimited path the classifier will receive.
  const blob = git(["hash-object", "-w", "--stdin"], "other");
  const docs = git(["mktree", "-z"], "100644 blob " + blob + "\tguide.md\nmalicious.md\0");
  const tree = git(["mktree", "-z"], git(["ls-tree", "-z", root]) + "040000 tree " + docs + "\tdocs\0");
  const after = commitTree(tree, root);
  assert.equal(git(["diff", "--name-only", "-z", root, after, "--"]), "docs/guide.md\nmalicious.md\0");
  assert.equal(scope(after, { before: root, after }), "full");
});

test("market promotion requires the matching preview and preserves every prior record", t => {
  const { root, commit, scope } = fixture(t);
  const index = "docs/index.json", marker = ".github/market-preview.json";
  const row = { version: "1.0.0", publishTimestamp: 1, source: { type: "git", commit: root } };
  const release = { version: "1.1.0", publishTimestamp: 2, source: { type: "npm" } };
  const listing = (...versions) => JSON.stringify({ plugins: [{ versions }] });
  const before = commit({ [index]: listing(row), [marker]: JSON.stringify({
    latest: row.version, candidate: release.version,
  }) }, root);
  const promote = rows => commit({ [index]: listing(...rows), [marker]: null }, before);
  const after = promote([release, row]);
  for (const key of ["ci", "minimax"]) assert.equal(scope(after, { before, after }, key), "limited");
  const tampered = { [index]: listing({ ...row, publishTimestamp: 9 }), [titleTest]: "changed" };
  const mixed = commit(tampered, before);
  assert.throws(() => scope(commit(tampered, before, mixed), pull(before, mixed)), /Market history/);
  const metadata = commit({ [index]: listing(row) + "\n" }, before);
  assert.equal(scope(metadata, { before, after: metadata }), "limited");
  for (const rows of [[release], [release, { ...row, publishTimestamp: 9 }], [{ ...release, version: "2.0.0" }, row],
    [release, { ...row, source: release.source }], [{ ...release, source: row.source }, row]]) {
    const invalid = promote(rows);
    assert.throws(() => scope(invalid, { before, after: invalid }), /Market history/);
  }
});
