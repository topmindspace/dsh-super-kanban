import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { buildMarketIndex, compareSemver, readPackage, syncIcon } from "../scripts/build-market-index.mjs";
import { runCheckVersion } from "../scripts/check-version.mjs";
import { MarketIndexError, deriveIndexUrl, marketPreview, normalizeRepositoryUrl, validateMarketIndex } from "../scripts/validate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INDEX_URL = "https://topmindspace.github.io/dsh-super-kanban/index.json";
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";

const pkg = readPackage(ROOT);

function clone(value) {
  return structuredClone(value);
}

test("repository metadata normalizes to a canonical URL", () => {
  assert.equal(normalizeRepositoryUrl(pkg), "https://github.com/topmindspace/dsh-super-kanban");
  assert.equal(deriveIndexUrl(pkg), INDEX_URL);
});

test("buildMarketIndex produces a valid git-source format-1 index", () => {
  const index = buildMarketIndex({ pkg, source: "git", commit: COMMIT_A, publishTimestamp: 1_700_000_000 });
  const validated = validateMarketIndex(index, INDEX_URL);
  assert.equal(validated.format, 1);
  assert.equal(validated.title.en, "TopMindSpace DSH plugins");
  assert.equal(validated.title.zh, "TopMindSpace DSH 插件索引");
  const plugin = validated.plugins[0];
  assert.equal(plugin.name, "dsh-super-kanban");
  assert.equal(plugin.title.en, "Super Kanban");
  assert.equal(plugin.title.zh, "Super Kanban 任务看板");
  for (const language of ["en", "zh"]) {
    const { meta } = JSON.parse(fs.readFileSync(path.join(ROOT, "locale", `${language}.json`), "utf8"));
    assert.equal(plugin.title[language], meta.title);
    assert.equal(plugin.description[language], meta.description);
  }
  assert.equal(plugin.icon, "https://topmindspace.github.io/dsh-super-kanban/icon.svg");
  assert.equal(plugin.metadata.category, "productivity");
  assert.deepEqual(plugin.metadata.labels, ["kanban", "ai"]);
  assert.equal(plugin.repository.url, "https://github.com/topmindspace/dsh-super-kanban");
  assert.equal(plugin.versions.length, 1);
  assert.deepEqual(plugin.versions[0].source, {
    type: "git",
    url: "https://github.com/topmindspace/dsh-super-kanban",
    commit: COMMIT_A,
  });
  assert.equal(plugin.versions[0].publishTimestamp, 1_700_000_000);
  assert.equal(plugin.versions[0].engines.dsh, pkg.engines.dsh);
});

test("buildMarketIndex supports the npm source without a commit", () => {
  const index = buildMarketIndex({ pkg, source: "npm", publishTimestamp: 1_700_000_001 });
  const validated = validateMarketIndex(index, INDEX_URL);
  assert.deepEqual(validated.plugins[0].versions[0].source, { type: "npm" });
  assert.deepEqual(validated.plugins[0].versions[0].engines, { dsh: pkg.engines.dsh });
});

test("buildMarketIndex keeps older versions from a previous index", () => {
  const oldPkg = { ...pkg, version: "0.2.0", engines: { ...pkg.engines, dsh: ">=0.2.1-rc.5 <0.3.0-0" } };
  const previous = buildMarketIndex({ pkg: oldPkg, source: "git", commit: COMMIT_B, publishTimestamp: 1_690_000_000 });
  const index = buildMarketIndex({ pkg, source: "git", commit: COMMIT_A, publishTimestamp: 1_700_000_000, previous });
  const validated = validateMarketIndex(index, INDEX_URL);
  // Derive the expected order from the current package version so a version
  // bump never leaves a stale expectation behind.
  assert.deepEqual(
    validated.plugins[0].versions.map((entry) => entry.version),
    [pkg.version, oldPkg.version],
  );
});

test("regenerating a published version preserves its complete record, including its timestamp", () => {
  const first = buildMarketIndex({ pkg, source: "git", commit: COMMIT_A, publishTimestamp: 1_700_000_000 });
  first.plugins[0].versions[0].extension = { preserved: true };
  const second = buildMarketIndex({ pkg, previous: first });
  assert.deepEqual(second.plugins[0].versions, first.plugins[0].versions);
  for (const requested of [
    { source: "git", commit: COMMIT_B }, { source: "npm" }, { publishTimestamp: 1_700_000_001 },
    { pkg: { ...pkg, engines: { ...pkg.engines, dsh: `${pkg.engines.dsh} <0.2.99` } } },
  ]) {
    assert.throws(() => buildMarketIndex({ pkg, previous: first, ...requested }), /already indexed|immutable|new version/i);
  }
  const npmSource = buildMarketIndex({ pkg, source: "npm", publishTimestamp: 1_700_000_001 });
  assert.deepEqual(buildMarketIndex({ pkg, previous: npmSource }).plugins[0].versions, npmSource.plugins[0].versions);
});

function marketFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sk-market-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "docs"));
  for (const relative of ["locale", "icon.svg", "docs/icon.svg"]) {
    fs.cpSync(path.join(ROOT, relative), path.join(root, relative), { recursive: true });
  }
  const output = path.join(root, "docs", "index.json");
  // Exercise the published state even when the checkout is a preview.
  const previous = JSON.parse(fs.readFileSync(path.join(ROOT, "docs", "index.json"), "utf8"));
  const index = previous.plugins[0].versions[0].version === pkg.version ? previous
    : buildMarketIndex({ pkg, previous, source: "npm", publishTimestamp: 1_700_000_000 });
  const engines = { ...pkg.engines, dsh: index.plugins[0].versions[0].engines.dsh };
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ ...pkg, engines }));
  fs.writeFileSync(output, JSON.stringify(index));
  const run = (...args) => spawnSync(process.execPath, [path.join(ROOT, "scripts", "build-market-index.mjs"), `--root=${root}`, ...args],
    { cwd: root, encoding: "utf8", env: { ...process.env, SOURCE_DATE_EPOCH: "1700000000" } });
  return { root, output, index, run };
}

test("market:index is read-only on malformed, unrelated or unsupported existing history", (t) => {
  const { output, index, run } = marketFixture(t);
  const foreign = clone(index); foreign.plugins[0].name = "some-other-plugin";
  const shared = clone(index); shared.plugins.push(foreign.plugins[0]);
  const bad = clone(index); bad.plugins[0].versions.at(-1).source = {};
  for (const raw of ["{broken", "null", "{}", JSON.stringify({ ...index, format: 2 }), JSON.stringify(bad),
    JSON.stringify(foreign), JSON.stringify(shared)]) {
    fs.writeFileSync(output, raw);
    for (const args of [["--check"], ["--print", `--commit=${COMMIT_A}`], [`--commit=${COMMIT_A}`]]) {
      const result = run(...args);
      assert.notEqual(result.status, 0, `${args}: ${result.stdout}`);
      assert.match(result.stderr, /existing index|committed index|different plugin|unsupported.*index|history/i);
      assert.equal(fs.readFileSync(output, "utf8"), raw);
    }
  }
  const invalidUtf8 = Buffer.concat([Buffer.from('{"title":"'), Buffer.from([0xff]), Buffer.from('"}')]);
  fs.writeFileSync(output, invalidUtf8);
  assert.notEqual(run(`--commit=${COMMIT_A}`).status, 0);
  assert.deepEqual(fs.readFileSync(output), invalidUtf8);
});

test("default CLI retry and --check keep all release history; no repository or fresh git pin needed", (t) => {
  const { output, index, run } = marketFixture(t);
  const raw = fs.readFileSync(output, "utf8");
  for (const args of [[], ["--check"], ["--print"]]) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    if (args.includes("--print")) assert.deepEqual(JSON.parse(result.stdout).plugins[0].versions, index.plugins[0].versions);
    assert.equal(fs.readFileSync(output, "utf8"), raw, "preserve even the input's whitespace on a no-op");
  }
  const differentSource = index.plugins[0].versions[0].source.type === "git" ? "npm" : "git";
  for (const option of [`--commit=${COMMIT_A}`, `--source=${differentSource}`, "--timestamp=11"]) {
    for (const args of [[option], ["--check", option]]) {
      const result = run(...args);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /already indexed|immutable|new version/i);
      assert.equal(fs.readFileSync(output, "utf8"), raw);
    }
  }
});

test("source-only DSH pins cannot promote, rewrite or silently widen the published range", t => {
  const { root, output, index, run } = marketFixture(t);
  const marker = path.join(root, ".github", "unreleased-dsh.json");
  fs.mkdirSync(path.dirname(marker));
  const published = ">=0.2.1-rc.5 <0.3.0-0 || 0.4.0-alpha.2";
  const additional = ["0.4.0-alpha.3", "0.4.0-rc.1"];
  index.plugins[0].versions[0].engines.dsh = published;
  const original = JSON.stringify(index);
  fs.writeFileSync(output, original);
  const write = (suffix, version = pkg.version) => {
    fs.writeFileSync(marker, JSON.stringify({ version, additional: suffix }));
    const engines = { ...pkg.engines, dsh: [published, ...suffix].join(" || ") };
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ ...pkg, engines }));
  };
  write(additional);
  for (const args of [[], ["--check"], ["--print"]]) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(output, "utf8"), original);
    if (args.includes("--print")) assert.deepEqual(JSON.parse(result.stdout), index);
  }
  assert.notEqual(run("--timestamp=12").status, 0);
  const release = spawnSync(process.execPath, [path.join(ROOT, "scripts/release.mjs"), "--verify-pin", "--root=" + root],
    { encoding: "utf8" });
  assert.notEqual(release.status, 0);
  assert.match(release.stderr, /source-only/i);
  for (const suffix of [[], ["0.4.0-alpha.2"], ["0.4.0-rc.1", "0.4.0-rc.1"], ["0.4.0-rc.3"], ["0.4.1-alpha.2"], [">=0.4.0-rc.1"]]) {
    write(suffix);
    assert.notEqual(run("--check").status, 0);
  }
  write(additional, "999.0.0");
  assert.match(run("--check").stderr, /unreleased-dsh/);
  write(additional);
  fs.writeFileSync(path.join(root, ".github", "market-preview.json"), "{}");
  assert.match(run("--check").stderr, /unreleased-dsh/);
  fs.unlinkSync(path.join(root, ".github", "market-preview.json"));
  fs.unlinkSync(marker);
  assert.notEqual(run("--check").status, 0);
  assert.equal(fs.readFileSync(output, "utf8"), original);
});

test("preview listings preserve the exact previous release and reject premature or stale entries", t => {
  const { root, output, run } = marketFixture(t);
  const candidate = "999.0.0";
  const marker = path.join(root, ".github", "market-preview.json");
  fs.mkdirSync(path.dirname(marker));
  fs.writeFileSync(marker, JSON.stringify({ candidate, latest: pkg.version }));
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ ...pkg, version: candidate }));
  const original = fs.readFileSync(output, "utf8");
  for (const args of [[], ["--check"], ["--print"]]) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(output, "utf8"), original);
  }
  for (const option of ["--source=npm", "--commit=" + COMMIT_A, "--timestamp=42"]) {
    assert.notEqual(run(option).status, 0);
    assert.equal(fs.readFileSync(output, "utf8"), original);
  }
  fs.writeFileSync(marker, JSON.stringify({ candidate, latest: "0.0.1" }));
  assert.match(run("--check").stderr, /market-preview/);
  fs.unlinkSync(marker);
  assert.notEqual(run("--check").status, 0, "a stale index requires an explicit preview");
  assert.equal(run("--source=npm").status, 0);
  const promoted = JSON.parse(fs.readFileSync(output, "utf8")).plugins[0].versions;
  assert.equal(promoted[0].version, candidate);
  assert.equal(promoted[0].source.type, "npm");
  assert.deepEqual(promoted.slice(1), JSON.parse(original).plugins[0].versions);
  assert.equal(run("--check").status, 0);
  fs.writeFileSync(marker, JSON.stringify({ candidate, latest: pkg.version }));
  assert.match(run("--check").stderr, /market-preview/);
});

test("future releases must exclude next-minor prereleases in the builder and the release validation path", (t) => {
  const { root, output, index, run } = marketFixture(t);
  // Synthetic greater than the current package, independent of the next real tag.
  const next = { ...pkg, version: "999.0.0-rc.1" };
  const unsafe = ">=0.2.1-rc.5 <0.3.0";
  const safe = ">=0.2.1-rc.5 <0.3.0-0";
  for (const range of [unsafe, `${safe} || >=0.3.0-alpha.1`, `${safe} || >=0.3.0-rc.1`,
    `${safe} || >=0.3.0-rc.2`, `${safe} || 0.3.0-rc.6`, `${safe} || >=0.4.0-alpha.2`,
    `${safe} || 0.4.0-alpha.4`, `${safe} || >=0.4.0-alpha.3`, `${safe} || >=0.4.0-rc.1`,
    `${safe} || 0.4.0-rc.3`, `${safe} || 0.4.1-alpha.2`, `${safe} || >=0.4.1-alpha.1`,
    `${safe} || 0.4.1`, `${safe} || 0.4.0`, `${safe} || 0.3.0`]) {
    next.engines = { ...pkg.engines, dsh: range };
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify(next));
    assert.throws(() => buildMarketIndex({ pkg: next, commit: COMMIT_B, previous: index }), /0\.3\.0-0/);
    const raw = fs.readFileSync(output, "utf8");
    const result = run(`--commit=${COMMIT_B}`);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /0\.3\.0-0/);
    assert.equal(fs.readFileSync(output, "utf8"), raw);
    // A hand-edited matching committed manifest/index must not bypass the release gate.
    const injected = clone(index); injected.plugins[0].versions.unshift({ version: next.version, source: { type: "npm" },
      publishTimestamp: 1_700_000_000, engines: { dsh: range } });
    fs.writeFileSync(output, JSON.stringify(injected));
    assert.match(run("--check").stderr, /0\.3\.0-0/);
    assert.ok(runCheckVersion({ root }).failures.some((failure) => failure.includes("<0.3.0-0")));
    fs.writeFileSync(output, raw);
  }
  const verified = pkg.engines.dsh;
  next.engines = { ...pkg.engines, dsh: verified };
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify(next));
  const valid = run(`--commit=${COMMIT_B}`);
  assert.equal(valid.status, 0, valid.stderr);
  const versions = JSON.parse(fs.readFileSync(output, "utf8")).plugins[0].versions;
  assert.equal(versions[0].version, next.version);
  assert.equal(versions[0].engines.dsh, verified);
  assert.deepEqual(versions.slice(1), index.plugins[0].versions);
  assert.equal(run("--check").status, 0);
});

test("buildMarketIndex rejects invalid inputs", () => {
  assert.throws(() => buildMarketIndex({ pkg, source: "git", commit: "abc", publishTimestamp: 1 }), /40-hex/);
  assert.throws(() => buildMarketIndex({ pkg, source: "ftp", commit: COMMIT_A, publishTimestamp: 1 }), /unknown source/);
  assert.throws(() => buildMarketIndex({ pkg, source: "git", commit: COMMIT_A, publishTimestamp: -1 }), /publishTimestamp/);
  assert.throws(() => buildMarketIndex({ pkg: null }), /package\.json/);
  assert.throws(
    () => buildMarketIndex({ pkg: { ...pkg, repository: undefined }, source: "git", commit: COMMIT_A, publishTimestamp: 1 }),
    /repository URL/,
  );
});

test("compareSemver orders versions for the index", () => {
  assert.ok(compareSemver("0.3.0", "0.2.0") > 0);
  assert.ok(compareSemver("0.2.0", "0.3.0") < 0);
  assert.ok(compareSemver("0.3.0", "0.3.0-rc.1") > 0);
  assert.ok(compareSemver("0.2.1-rc.5", "0.2.1-rc.4") > 0);
  assert.equal(compareSemver("0.3.0", "0.3.0"), 0);
});

test("validateMarketIndex rejects malformed documents", () => {
  const valid = buildMarketIndex({ pkg, source: "git", commit: COMMIT_A, publishTimestamp: 1 });
  const expectInvalid = (mutate, pattern) => {
    const broken = clone(valid);
    mutate(broken);
    assert.throws(() => validateMarketIndex(broken, INDEX_URL), pattern);
  };
  expectInvalid((index) => (index.format = 2), /must be 1/);
  expectInvalid((index) => delete index.title.en, /must contain en/);
  expectInvalid((index) => (index.plugins[0].versions[0].version = "latest"), /exact SemVer/);
  expectInvalid((index) => (index.plugins[0].versions[0].publishTimestamp = -5), /publishTimestamp/);
  expectInvalid((index) => (index.plugins[0].versions[0].source.commit = "ABC"), /40-hex/);
  expectInvalid((index) => (index.plugins[0].metadata.category = "unknown"), /undeclared id/);
  expectInvalid((index) => (index.plugins[0].metadata.labels = ["kanban", "kanban"]), /repeat a label/);
  expectInvalid((index) => index.plugins[0].versions.push(clone(index.plugins[0].versions[0])), /duplicates/);
  expectInvalid((index) => (index.plugins[0].versions[0].engines.dsh = "workspace:*"), /workspace/);
  expectInvalid((index) => (index.plugins[0].icon = "javascript:alert(1)"), /URL reference|https/);
  expectInvalid((index) => (index.plugins[0].name = "Bad Name"), /valid npm package name/);
  expectInvalid((index) => (index.plugins[0].versions = []), /non-empty/);
});

test("validateMarketIndex rejects duplicate plugin names and non-object documents", () => {
  const valid = buildMarketIndex({ pkg, source: "git", commit: COMMIT_A, publishTimestamp: 1 });
  const duplicated = clone(valid);
  duplicated.plugins.push(clone(duplicated.plugins[0]));
  assert.throws(() => validateMarketIndex(duplicated, INDEX_URL), /duplicates/);
  assert.throws(() => validateMarketIndex(null, INDEX_URL), /must be an object/);
  assert.throws(() => validateMarketIndex(valid, "not a url"), /absolute URL/);
  assert.ok(new MarketIndexError("$.format", "must be 1") instanceof Error);
});

test("the committed docs/index.json is valid format 1 when present", (context) => {
  const file = path.join(ROOT, "docs", "index.json");
  if (!fs.existsSync(file)) {
    context.skip("docs/index.json has not been generated yet (run npm run market:index)");
    return;
  }
  const index = JSON.parse(fs.readFileSync(file, "utf8"));
  const validated = validateMarketIndex(index, deriveIndexUrl(pkg));
  const plugin = validated.plugins.find((entry) => entry.name === pkg.name);
  assert.ok(plugin, "index must list this plugin");
  // The source manifest can change without a release. This npm record cannot.
  const release = plugin.versions.find(row => row.version === "0.13.0");
  assert.equal(release.engines.dsh, ">=0.2.1-rc.5 <0.3.0-0 || 0.3.0-rc.1 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4 || 0.3.0-rc.5 || 0.4.0-alpha.1 || 0.4.0-alpha.2");
  if (marketPreview(ROOT, pkg, plugin.versions)) {
    assert.ok(compareSemver(pkg.version, plugin.versions[0].version) > 0);
    assert.ok(!plugin.versions.some(entry => entry.version === pkg.version));
  } else assert.equal(plugin.versions[0].version, pkg.version);
  assert.equal(plugin.repository.url, "https://github.com/topmindspace/dsh-super-kanban");
  assert.ok(fs.existsSync(path.join(ROOT, "docs", "icon.svg")), "docs/icon.svg must accompany the index");
});

test("syncIcon keeps docs/icon.svg identical to the root icon", () => {
  const changed = syncIcon(ROOT);
  assert.equal(typeof changed, "boolean");
  assert.equal(
    fs.readFileSync(path.join(ROOT, "docs", "icon.svg"), "utf8"),
    fs.readFileSync(path.join(ROOT, "icon.svg"), "utf8"),
  );
});
