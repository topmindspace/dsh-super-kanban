import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const exists = (relative) => fs.existsSync(path.join(ROOT, relative));

function bashExecutable() {
  if (process.platform !== "win32") return "bash";
  // Avoid the legacy WSL launcher. Use the Bash shipped with Git for Windows.
  const git = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
  assert.equal(git.status, 0, git.stderr || git.error?.message);
  return path.resolve(git.stdout.trim(), "../../../bin/bash.exe");
}

test("only the owner's tag can publish with OIDC and only a verified package gets a GitHub Release", () => {
  const workflow = fs.readFileSync(path.join(ROOT, ".github/workflows/release.yml"), "utf8");
  const job = name => workflow.split(new RegExp("^  " + name + ":$", "m"))[1]?.split(/^  [\w-]+:/m)[0] || "";
  const ordered = (body, ...parts) => {
    for (const part of parts) {
      const index = body.indexOf(part);
      assert.ok(index >= 0, "missing or out of order: " + part);
      body = body.slice(index + part.length);
    }
  };
  assert.doesNotMatch(workflow, /\bnpm stage\b|NODE_AUTH_TOKEN|NPM_TOKEN|registry-url:|pull_request_target|environment:|workflow_dispatch/);
  assert.match(workflow, /^on:\n  push:\n    tags: \["v\*"\]$/m);
  assert.equal(workflow.match(/id-token: write/g)?.length, 1);
  assert.equal(workflow.match(/contents: write/g)?.length, 1);
  ordered(job("verify"), "github.event.created", "!github.event.deleted", "!github.event.forced",
    "git merge-base --is-ancestor", "--verify-candidate", "--verify-pin");
  ordered(job("verify"), "actions: read", "--verify-candidate", "--verify-pin", "GH_TOKEN:", "node scripts/verify-main-ci.mjs");
  ordered(job("quality"), "needs: verify", "if: needs.verify.outputs.ci == 'run'", "uses: ./.github/workflows/ci.yml");
  ordered(job("cross-host"), "needs: verify", "if: needs.verify.outputs.minimax == 'run'", "uses: ./.github/workflows/minimax.yml");
  const publish = job("publish");
  ordered(publish, "needs: [verify, quality, cross-host]", "!cancelled() && needs.verify.result == 'success'", "github.actor_id == '11499866'", "github.triggering_actor == 'topmindspace'",
    "((needs.verify.outputs.ci == 'reuse' && needs.quality.result == 'skipped') ||",
    "(needs.verify.outputs.ci == 'run' && needs.quality.result == 'success')) &&",
    "((needs.verify.outputs.minimax == 'reuse' && needs.cross-host.result == 'skipped') ||",
    "(needs.verify.outputs.minimax == 'run' && needs.cross-host.result == 'success'))",
    "contents: read", "id-token: write", "persist-credentials: false", "--verify-candidate", "git merge-base --is-ancestor",
    "npm install --global npm@11.21.3", "npm pack --dry-run --ignore-scripts", "verify-registry-release.mjs",
    "FETCH_HEAD^{commit}", "npm publish --registry=https://registry.npmjs.org --provenance --access public --ignore-scripts");
  assert.doesNotMatch(publish, /contents: write|GH_TOKEN|gh release/);
  const verify = job("public-package");
  ordered(verify, "needs: publish", "needs.publish.result == 'success'", "contents: read", "persist-credentials: false", "npm install --global npm@11.21.3",
    "npm pack --dry-run --ignore-scripts", "verify-registry-release.mjs", "--required");
  assert.doesNotMatch(verify, /id-token:|npm publish|contents: write/);
  const finalize = job("finalize");
  ordered(finalize, "needs: public-package", "needs.public-package.result == 'success'", "github.triggering_actor == 'topmindspace'", "contents: write", "persist-credentials: false",
    "FETCH_HEAD^{commit}", "gh release create", "--verify-tag");
  assert.doesNotMatch(finalize, /id-token:|npm publish/);
  ordered(job("market"), "needs: finalize", "needs.finalize.result == 'success'", "!contains(github.ref_name, '-')");
});

test("execute the release decision with no network, publishing tools or credentials", t => {
  const workflow = fs.readFileSync(path.join(ROOT, ".github/workflows/release.yml"), "utf8");
  const script = workflow.match(/- name: Publish with provenance\n +shell: bash\n +run: \|\n((?: {10}[^\n]*\n)+)/)?.[1];
  assert.ok(script);
  // Resolve commands exclusively to these in-memory stubs. Never inherit
  // workflow credentials, Bash startup scripts or a path to the real CLI.
  const stubs = `
    set -eo pipefail
    PATH=/nonexistent
    RUNNER_TEMP=.
    GITHUB_REF=refs/tags/v$VERSION
    GITHUB_SHA=reviewed
    node() {
      case "$*" in
        *package.json*name) echo dsh-super-kanban ;;
        *package.json*version) echo "$VERSION" ;;
        scripts/verify-registry-release.mjs*) [[ "$STATUS" != error ]] && echo "$STATUS" ;;
        *) return 91 ;;
      esac
    }
    git() {
      case "$*" in
        "rev-parse HEAD") echo reviewed ;;
        "fetch --no-tags origin $GITHUB_REF") [[ "$REMOTE" != missing ]] ;;
        "rev-parse FETCH_HEAD^{commit}") echo "$REMOTE" ;;
        *) return 92 ;;
      esac
    }
    npm() {
      case "$*" in
        "pack --dry-run --ignore-scripts --json") echo '[]' ;;
        "publish "*) echo "SIMULATED $*"; [[ "$FAIL" != yes ]] ;;
        *) return 93 ;;
      esac
    }
  `;
  const cwd = fs.mkdtempSync(path.join(ROOT, ".sk-install-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const bash = bashExecutable();
  const simulate = (overrides, success, expected) => {
    const result = spawnSync(bash, ["--noprofile", "--norc", "-c", stubs + script], {
      cwd, encoding: "utf8", env: {
        SystemRoot: process.env.SystemRoot, VERSION: "1.2.3", REMOTE: "reviewed", STATUS: "absent", ...overrides,
      },
    });
    assert.ifError(result.error);
    assert.equal(result.status === 0, success, result.stderr);
    const calls = result.stdout.split(/\r?\n/).filter(line => line.startsWith("SIMULATED "));
    const base = "SIMULATED publish --registry=https://registry.npmjs.org --provenance --access public --ignore-scripts";
    assert.deepEqual(calls, expected === undefined ? [] : [base + expected]);
  };
  simulate({}, true, "");
  simulate({ VERSION: "1.2.3-rc.2" }, true, " --tag next");
  simulate({ STATUS: "verified" }, true);
  for (const failure of [{ REMOTE: "moved" }, { REMOTE: "missing" }, { STATUS: "error" }, { STATUS: "unknown" }]) {
    simulate(failure, false);
  }
  simulate({ FAIL: "yes" }, false, "");
});

test("MiniMax test builds cannot publish npm or get pruned as DSH releases", () => {
  const read = name => fs.readFileSync(path.join(ROOT, ".github/workflows", name), "utf8");
  const experiment = read("minimax.yml");
  assert.match(experiment, /contents: read/);
  assert.doesNotMatch(experiment, /npm publish|gh release|contents: write|id-token: write|pull_request_target/);
  assert.match(experiment, /node platform\/tests\/browser.mjs/);
  const prune = read("release.yml").match(/--jq 'map\(select\(\.tagName \| test\("([^"]+)"\)\)\) \| sort_by/);
  assert.ok(prune, "restrict the list before counting releases");
  const dsh = new RegExp(prune[1]);
  assert.ok(dsh.test("v" + pkg.version.split("-")[0]));
  for (const tag of ["minimax-v0.1.0-beta.1", "minimax-v1.0.0", "v1.0.0-web", "other"]) assert.ok(!dsh.test(tag));
});

test("source install and uninstall preserve an existing non-link package and manifest", (t) => {
  // Keep the fixture beside the scripts so Bash can use relative paths on
  // Windows too, without mixing native drive paths with Git Bash paths.
  const home = fs.mkdtempSync(path.join(ROOT, ".sk-install-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const profile = path.join(home, "profiles", "desktop");
  const module = path.join(profile, "node_modules", "dsh-super-kanban");
  const manifest = path.join(profile, "package.json");
  fs.mkdirSync(module, { recursive: true });
  fs.writeFileSync(path.join(module, "existing.txt"), "managed package");
  fs.writeFileSync(manifest, '{"dependencies":{"dsh-super-kanban":"1.0.0"}}\n');
  const before = fs.readFileSync(manifest, "utf8");
  const bash = bashExecutable();
  for (const script of ["install.sh", "uninstall.sh"]) {
    const result = spawnSync(bash, [script, "-y"], {
      cwd: ROOT,
      env: { ...process.env, DSH_HOME: path.basename(home), DSH_PROFILE: "desktop" },
      encoding: "utf8",
    });
    assert.equal(result.status, 1, result.stderr || result.error?.message);
    assert.match(result.stderr, /package directory/);
    assert.equal(fs.readFileSync(manifest, "utf8"), before);
    assert.deepEqual(fs.readdirSync(module), ["existing.txt"]);
  }
});

test("package.json has the expected npm and DSH identity", () => {
  assert.equal(pkg.name, "dsh-super-kanban");
  assert.match(pkg.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
  assert.equal(pkg.license, "MIT");
  assert.equal(pkg.type, "module");
  assert.equal(pkg.author, "topmindspace");
  assert.ok(pkg.description.length >= 20);
  assert.equal(pkg.publishConfig?.access, "public");
  assert.equal(pkg.repository?.url, "git+https://github.com/topmindspace/dsh-super-kanban.git");
  assert.equal(pkg.homepage, "https://github.com/topmindspace/dsh-super-kanban#readme");
});

test("package.json declares the DSH host and client halves", () => {
  assert.equal(pkg.dsh?.bundle?.patch, "./cordis.patch.yml");
  assert.equal(pkg.dsh?.client?.platform, "web");
  assert.deepEqual(pkg.dsh?.client?.inject, [
    "@deepseek-ai/dsh-client-locale",
    "@deepseek-ai/dsh-client-ui-layout",
    "@deepseek-ai/dsh-client-ui-sidebar",
    "@deepseek-ai/dsh-client-ui-workspace",
  ]);
});

test("DSH can resolve the packaged locale metadata and read both detail documents", () => {
  const require = createRequire(import.meta.url);
  assert.ok(pkg.files.includes("locale/"));
  assert.ok(pkg.files.includes("docs/plugin/"));
  for (const [language, writtenLanguage] of [["en", /\p{Script=Latin}/u], ["zh", /\p{Script=Han}/u]]) {
    const file = require.resolve(`${pkg.name}/locale/${language}.json`);
    const { meta } = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.ok(meta.title.includes("Super Kanban"));
    assert.match(meta.description, writtenLanguage);
    assert.ok(pkg.description.includes(meta.description));
    assert.match(meta.detail, new RegExp(`^docs/plugin/${language}\\.md$`));
    assert.match(fs.readFileSync(path.join(ROOT, meta.detail), "utf8"), writtenLanguage);
  }
});

test("package.json engines are valid SemVer ranges", () => {
  assert.match(pkg.engines?.dsh ?? "", /^[<>]=?\d+\.\d+\.\d+/);
  assert.match(pkg.engines?.node ?? "", /^[<>]=?\d+\.\d+\.\d+/);
  assert.equal(pkg.engines?.dsh, ">=0.2.1-rc.5 <0.3.0-0 || 0.3.0-rc.1 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4 || 0.3.0-rc.5 || 0.4.0-alpha.1 || 0.4.0-alpha.2 || 0.4.0-alpha.3 || 0.4.0-rc.1 || 0.4.0-rc.2 || 0.4.1-alpha.1");
  assert.equal(pkg.engines?.node, ">=22.19.0");
});

test("the package is zero-dependency", () => {
  for (const group of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    assert.equal(pkg[group], undefined, `${group} must not be declared`);
  }
});

test("package.json files list ships the plugin halves", () => {
  for (const entry of ["index.mjs", "client.js", "cordis.patch.yml", "server/", "icon.svg", "CHANGELOG.md"]) {
    assert.ok(pkg.files.includes(entry), `files must include ${entry}`);
  }
});

test("package.json scripts run the local quality gates", () => {
  assert.match(pkg.scripts["pack:preview"], /^npm run check:client && node scripts\/pack-preview\.mjs\b/);
  assert.match(pkg.scripts.test, /node --test/);
  assert.match(pkg.scripts.validate, /scripts\/validate\.mjs/);
  assert.match(pkg.scripts["check:privacy"], /scripts\/check-privacy\.mjs/);
  assert.match(pkg.scripts["market:index"], /scripts\/build-market-index\.mjs/);
  const effectivePrepublish = pkg.scripts.prepublishOnly === "npm run check"
    ? pkg.scripts.check
    : pkg.scripts.prepublishOnly;
  assert.match(effectivePrepublish, /check:client/);
  assert.match(effectivePrepublish, /npm test/);
  assert.match(effectivePrepublish, /validate/);
  assert.match(effectivePrepublish, /check:privacy/);
  assert.match(effectivePrepublish, /check:docs/);
  assert.match(effectivePrepublish, /check:version/);
});

test("the host, client and bundle files exist", () => {
  for (const file of [
    "index.mjs",
    "client.js",
    "cordis.patch.yml",
    "icon.svg",
    "README.md",
    "LICENSE",
    "CHANGELOG.md",
    "install.sh",
    "uninstall.sh",
    "docs/icon.svg",
    "server/service.mjs",
    "server/sessions.mjs",
    "server/delivery-versions.mjs",
    "server/delivery-files.mjs",
    "server/board-package.mjs",
    "server/portable-state.mjs",
    "server/backup-schedule.mjs",
    "server/schedule-time.mjs",
    "server/backup-once.mjs",
    "server/backup-agent.mjs",
    "server/paired-relay.mjs",
    "server/paired-sync.mjs",
    "server/portfolio-actions.mjs",
    "server/ptc-dispatch.mjs",
    "server/private-sidecar.mjs",
    "server/package-lock.mjs",
    "server/sync-baseline.mjs",
    "server/sync-plan.mjs",
    "server/sync-ledger.mjs",
    "server/brief-schedule.mjs",
    "server/brief-events.mjs",
    "server/brief-once.mjs",
    "server/analyzer-rules.mjs",
    "server/analyzer-llm.mjs",
    "server/store.mjs",
    "scripts/validate.mjs",
    "scripts/check-privacy.mjs",
    "scripts/build-market-index.mjs",
    ".github/workflows/ci.yml",
    ".github/workflows/release.yml",
  ]) {
    assert.ok(exists(file), `missing required file: ${file}`);
  }
});

test("LICENSE is MIT with the expected copyright line", () => {
  const license = fs.readFileSync(path.join(ROOT, "LICENSE"), "utf8");
  assert.match(license, /^MIT License/);
  assert.match(license, /Copyright \(c\) 2026 TopMindSpace/);
});

test("CHANGELOG follows Keep a Changelog and documents 0.3.0", () => {
  const changelog = fs.readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf8");
  assert.match(changelog, /# Changelog/);
  assert.match(changelog, /Keep a Changelog/);
  assert.match(changelog, /\[0\.3\.0\]/);
  assert.match(changelog, /Automatic task analysis/);
});

test("public collaboration documents exist", () => {
  for (const file of ["CONTRIBUTING.md", "SECURITY.md", "CODE_OF_CONDUCT.md", ".editorconfig", ".gitattributes"]) {
    assert.ok(exists(file), `missing collaboration file: ${file}`);
  }
  const security = fs.readFileSync(path.join(ROOT, "SECURITY.md"), "utf8");
  assert.match(security, /security\/advisories\/new/);
  assert.match(security, /storages\/super-kanban/);
});

test("the Cordis patch targets this bundle", () => {
  const patch = fs.readFileSync(path.join(ROOT, "cordis.patch.yml"), "utf8");
  assert.match(patch, /insert:/);
  assert.match(patch, /dsh-super-kanban/);
  assert.ok(!patch.includes("\t"), "cordis.patch.yml must use spaces");
});
