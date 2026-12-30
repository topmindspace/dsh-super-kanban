import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ciPlan, ciScope } from "../scripts/ci-scope.mjs";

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
  function environment(sha, event, key) {
    const ref = event.pull_request ? "refs/pull/5/merge" : "refs/heads/main";
    return {
      GITHUB_EVENT_NAME: event.pull_request ? "pull_request" : "push",
      GITHUB_REPOSITORY: "demo/demo", GITHUB_REF: ref, GITHUB_SHA: sha,
      GITHUB_WORKFLOW_REF: "demo/demo/.github/workflows/" + key + ".yml@" + ref,
    };
  }
  const scope = (sha, event, key = "ci", overrides = {}) =>
    ciScope(key, { ...environment(sha, event, key), ...overrides }, event, cwd);
  const plan = (sha, event, key = "ci") => ciPlan(key, environment(sha, event, key), event, cwd);
  return { root, commit, commitTree, git, scope, plan, cwd, environment };
}

test("the workflow entry point emits package flags only for reduced checks", t => {
  const { root, commit, cwd, environment } = fixture(t);
  const script = fileURLToPath(new URL("../scripts/ci-scope.mjs", import.meta.url));
  const output = path.join(cwd, "output");
  const payload = path.join(cwd, "event.json");
  for (const [changes, expected] of [
    [{ "client/board.css": "css", "CHANGELOG.md": "release" }, "mode=core\nmini=true\npack=true\n"],
    [{ ".github/workflows/ci.yml": "change" }, "mode=full\n"],
  ]) {
    const after = commit(changes, root);
    const event = { before: root, after };
    fs.writeFileSync(payload, JSON.stringify(event));
    for (const key of ["ci", "minimax"]) {
      fs.writeFileSync(output, "");
      execFileSync(process.execPath, [script, key], { cwd, env: {
        ...process.env, ...environment(after, event, key), GITHUB_EVENT_PATH: payload, GITHUB_OUTPUT: output,
      } });
      assert.equal(fs.readFileSync(output, "utf8"), expected);
    }
  }
});

test("direct main pushes include product changes earlier in the push range", t => {
  const { root, commit, scope } = fixture(t);
  const product = commit({ "server/api.mjs": "changed" }, root);
  const after = commit({ "AGENTS.md": "a", "docs/RELEASE.md": "b", "README.en.md": "c" }, product);
  const event = { before: product, after };
  for (const key of ["ci", "minimax"]) {
    assert.equal(scope(after, event, key), "limited");
    assert.equal(scope(after, { before: root, after }, key), "core");
    for (const overrides of [{ GITHUB_EVENT_NAME: "workflow_dispatch" }, { GITHUB_EVENT_NAME: "workflow_call" },
      { GITHUB_WORKFLOW_REF: "demo/demo/.github/workflows/release.yml@refs/heads/main" },
      { GITHUB_REF: "refs/tags/v1" }, { GITHUB_SHA: root }]) {
      assert.equal(scope(after, event, key, overrides), "full");
    }
  }
  for (const invalid of [{}, { ...event, forced: true }, { ...event, after: root },
    { ...event, ref: "refs/heads/other" }, { ...event, repository: { full_name: "demo/demo", fork: true } },
    ...[after, "0".repeat(40), "b".repeat(40), "HEAD", "--help"].map(before => ({ before, after }))]) {
    assert.equal(scope(after, invalid), "full");
  }
});

test("PR compares both the true fork point and the tested merge against its current base", t => {
  const { root, commit, scope } = fixture(t);
  const base = commit({ "client.js": "updated" }, root);
  const docs = { "docs/DEVELOPMENT.md": "guide" };
  const pr = (head, sha = base) => pull(sha, head);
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

test("core requires a direct in-repo PR or main push", t => {
  const { root, commit, scope } = fixture(t);
  const base = commit({ [titles]: "old", [titleTest]: "old" }, root);
  const change = { [titles]: "score", [titleTest]: "test" };
  const head = commit(change, base);
  const event = pull(base, head);
  for (const key of ["ci", "minimax"]) assert.equal(scope(head, { before: base, after: head }, key), "core");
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

test("product work with CHANGELOG, new modules, browser tests and shared code stays on Linux", t => {
  const { root, commit, plan } = fixture(t);
  const change = {
    "client.js": "bundle", "client/board.css": "style", "client/followup.js": "ui",
    "server/service.mjs": "server", "server/paired-sync.mjs": "shared", "locales/en.mjs": "text",
    "tests/followup.test.mjs": "test", "tests/browser/followup.mjs": "flow",
    "platform/web/minimax.js": "adapter", "platform/tests/browser.mjs": "fixture",
    "scripts/build-client.mjs": "build", "scripts/validate.mjs": "checks",
    "CHANGELOG.md": "Unreleased", "docs/WORKFLOWS.md": "guide",
  };
  const head = commit(change, root);
  const expected = { mode: "core", mini: true, pack: true };
  for (const key of ["ci", "minimax"]) assert.deepEqual(plan(head, { before: root, after: head }, key), expected);
  const merge = commit(change, root, head);
  for (const key of ["ci", "minimax"]) assert.deepEqual(plan(merge, pull(root, head), key), expected);
  const tests = commit({ "tests/helpers/fixture.mjs": "helper", "tests/new.test.mjs": "test" }, root);
  assert.deepEqual(plan(tests, { before: root, after: tests }), { mode: "core", mini: false, pack: false });
});

test("source-only DSH pins keep in-repo revisions on core until a release candidate lands", t => {
  const { root, commit, scope } = fixture(t);
  const marker = ".github/unreleased-dsh.json";
  const pins = { [marker]: "additional host", "package.json": "range", "CHANGELOG.md": "unreleased" };
  const head = commit(pins, root);
  const changes = { ...pins, "server/service.mjs": "follow-up" };
  const next = commit(changes, head);
  for (const key of ["ci", "minimax"]) assert.equal(scope(next, { before: root, after: next }, key), "core");
  const merge = commit(changes, root, next);
  for (const key of ["ci", "minimax"]) assert.equal(scope(merge, pull(root, next), key), "core");
  const release = commit({ [marker]: null, ".github/market-preview.json": "candidate" }, next);
  for (const key of ["ci", "minimax"]) assert.equal(scope(release, { before: next, after: release }, key), "full");
});

test("either candidate marker added or updated requires full main CI, including multi-commit pushes", t => {
  const { root, commit, scope } = fixture(t);
  for (const marker of [".github/market-preview.json", ".github/minimax-preview.json"]) {
    let before = root;
    for (const candidate of ["1.1.0", "1.2.0"]) {
      const changes = { [marker]: JSON.stringify({ candidate, latest: "1.0.0" }),
        "package.json": candidate, "platform/minimax/.minimax-plugin/plugin.json": candidate };
      const head = commit(changes, before);
      const after = commit({ "CHANGELOG.md": candidate }, head);
      for (const key of ["ci", "minimax"]) assert.equal(scope(after, { before, after }, key), "full");
      const merge = commit(changes, before, head);
      for (const key of ["ci", "minimax"]) assert.equal(scope(merge, pull(before, head), key), "core");
      before = head;
    }
  }
});

test("no shortcut for external, unverifiable or malformed PRs, even for docs", t => {
  const { root, commit, scope } = fixture(t);
  const change = { "docs/RELEASE.md": "guide" };
  const head = commit(change, root);
  const merge = commit(change, root, head);
  for (const repo of [undefined, { full_name: "fork/demo" }, { full_name: "demo/demo", fork: true }]) {
    const event = pull(root, head);
    event.pull_request.head.repo = repo;
    for (const key of ["ci", "minimax"]) assert.equal(scope(merge, event, key), "full");
  }
  assert.equal(scope(merge, { ...pull(root, head), action: "edited" }), "full");
  assert.equal(scope(merge, pull(null, head)), "full");
  assert.equal(scope(merge, pull(root, head), "ci", { GITHUB_REF: "refs/pull/2/merge" }), "full");
});

test("unsafe modes, unknown paths and discrepancies between PR ranges force full checks", t => {
  const { root, commit, scope } = fixture(t);
  const base = commit({ [titleTest]: "old" }, root);
  const change = { [titleTest]: "test" };
  for (const extra of [
    { [titleTest]: ["100755", "run"] }, { [titleTest]: ["120000", "../client.js"] },
    ...["scripts/ci-scope.mjs", ".github/workflows/minimax.yml", ".github/workflows/ci.yml",
      "scripts/verify-main-ci.mjs", "scripts/release.mjs", "tests/browser/package-lock.json",
      "install.sh", "server/file.bak", "tests/titles.test.mjs.bak"].map(file => ({ [file]: "other" })),
  ]) {
    const changes = { ...change, ...extra };
    const head = commit(changes, base);
    for (const key of ["ci", "minimax"]) assert.equal(scope(head, { before: base, after: head }, key), "full");
    const merge = commit(changes, base, head);
    for (const key of ["ci", "minimax"]) assert.equal(scope(merge, pull(base, head), key), "full", JSON.stringify(extra));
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

test("unknown and non-regular paths never take the shortcut, including both names of a rename", t => {
  const { root, commit, scope } = fixture(t);
  for (const changes of [
    { "README.md": "product", "unknown": "other" },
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

test("#48 promotion checks both packages and Pages without desktop matrices on PR and main", t => {
  const { root, commit, plan, scope } = fixture(t);
  const market = ".github/market-preview.json", mini = ".github/minimax-preview.json";
  const old = { version: "1.0.0", source: { type: "npm" }, publishTimestamp: 1 };
  const next = { ...old, version: "1.1.0", publishTimestamp: 2 };
  const listing = (...versions) => JSON.stringify({ plugins: [{ versions }] });
  const docs = ["docs/index.html", "platform/minimax/README.md", "platform/minimax/README.zh-CN.md"];
  const before = commit({
    "docs/index.json": listing(old), [market]: JSON.stringify({ latest: old.version, candidate: next.version }),
    [mini]: JSON.stringify({ latest: "0.2.2", candidate: "0.2.3" }),
    ...Object.fromEntries(docs.map(file => [file, "candidate"])),
  }, root);
  const changes = {
    [market]: null, [mini]: null, "docs/index.json": listing(next, old),
    ...Object.fromEntries(docs.map(file => [file, "released"])),
    "README.md": "install", "README.en.md": "install", "CHANGELOG.md": "released", "docs/INSTALL.md": "install",
  };
  const expected = { mode: "limited", mini: true, pack: true };
  const head = commit(changes, before);
  for (const key of ["ci", "minimax"]) assert.deepEqual(plan(head, { before, after: head }, key), expected);
  const merge = commit(changes, before, head);
  for (const key of ["ci", "minimax"]) assert.deepEqual(plan(merge, pull(before, head), key), expected);

  const bad = { ...changes, "docs/index.json": listing(next, { ...old, publishTimestamp: 0 }) };
  const tampered = commit(bad, before);
  assert.throws(() => scope(tampered, { before, after: tampered }), /Market history/);
  const external = pull(before, tampered);
  external.pull_request.head.repo.full_name = "fork/demo";
  assert.throws(() => scope(commit(bad, before, tampered), external), /Market history/);
  const missing = commit({ [market]: null }, before);
  assert.equal(scope(missing, { before, after: missing }), "full");
  const single = commit({ [mini]: null, [docs[1]]: "new" }, before);
  assert.deepEqual(plan(single, { before, after: single }), { mode: "limited", mini: true, pack: false });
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
