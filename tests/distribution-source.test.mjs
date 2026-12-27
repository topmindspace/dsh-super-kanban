import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = file => fs.readFileSync(file, "utf8");
const json = file => JSON.parse(read(file));
const write = (file, obj) => fs.writeFileSync(file, JSON.stringify(obj, null, 2) + "\n");

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sk-distribution-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function copyInputs(dir, names) {
  for (const name of names) {
    const target = path.join(dir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(path.join(root, name), target, { recursive: true });
  }
}

function tool(file, cwd, ...args) {
  return spawnSync(process.execPath, [path.join(root, "scripts", file), "--root=" + cwd, ...args],
    { cwd, encoding: "utf8" });
}

test("source install distinguishes a linked checkout from a current browser build", { skip: process.platform === "win32" }, t => {
  const dir = temporary(t), checkout = path.join(dir, "checkout"), profile = path.join(dir, "profiles", "test");
  fs.mkdirSync(profile, { recursive: true });
  copyInputs(checkout, ["install.sh", "scripts/manage-source-profile.py", "scripts/build-client.mjs", "locales/en.mjs", "server"]);
  fs.mkdirSync(path.join(checkout, "client"));
  fs.writeFileSync(path.join(checkout, "index.mjs"), "export {};\n");
  write(path.join(checkout, "package.json"), { name: "dsh-super-kanban", version: "1.0.0" });
  const source = path.join(checkout, "client/main.js"), bundle = path.join(checkout, "client.js");
  fs.writeFileSync(source, "// new UI\n");
  fs.writeFileSync(bundle, "// old UI\n");
  const manifest = path.join(profile, "package.json"), original = '{ "dependencies": {} }\n';
  fs.writeFileSync(manifest, original);
  const install = (env = {}) => spawnSync("bash", [path.join(checkout, "install.sh"), "-y"], {
    cwd: dir, encoding: "utf8",
    env: { ...process.env, PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH,
      DSH_HOME: dir, DSH_PROFILE: "test", ...env },
  });
  const build = () => {
    const result = spawnSync(process.execPath, [path.join(checkout, "scripts/build-client.mjs")], { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };

  const stale = install();
  assert.notEqual(stale.status, 0, "stale source checkout must not be enabled");
  assert.match(stale.stderr, /build:client/);
  assert.equal(read(manifest), original);
  assert.equal(fs.existsSync(path.join(profile, "super-kanban-profile-backup.json")), false);
  assert.equal(fs.existsSync(path.join(profile, "node_modules")), false);
  assert.equal(read(bundle), "// old UI\n", "installer must not rebuild a live bundle");
  build();
  fs.mkdirSync(path.join(checkout, ".github"));
  write(path.join(checkout, ".github/unreleased-dsh.json"), { version: "1.0.0", additional: ["0.4.0-rc.1"] });
  const installed = install();
  assert.match(installed.stdout, /unreleased DSH compatibility/i);
  assert.equal(installed.status, 0, installed.stderr);
  const before = fs.statSync(manifest, { bigint: true }), enabled = read(manifest);
  fs.appendFileSync(source, "// unsynced follow-up\n");
  assert.notEqual(install().status, 0, "an existing symlink is not proof the UI matches the checkout");
  assert.equal(read(manifest), enabled);
  assert.equal(fs.statSync(manifest, { bigint: true }).ino, before.ino);

  // A desktop release checkout still installs with only the documented POSIX tools.
  build();
  const bin = path.join(dir, "bin"), plain = path.join(dir, "profiles", "plain");
  fs.mkdirSync(bin);
  fs.mkdirSync(plain);
  fs.writeFileSync(path.join(plain, "package.json"), original);
  for (const name of ["bash", "dirname", "python3"]) {
    const found = spawnSync("sh", ["-c", "command -v " + name], { encoding: "utf8" });
    assert.equal(found.status, 0);
    fs.symlinkSync(found.stdout.trim(), path.join(bin, name));
  }
  const desktop = install({ PATH: bin, DSH_PROFILE: "plain" });
  assert.equal(desktop.status, 0, desktop.stderr);
  assert.match(desktop.stderr, /browser build not verified/i);
  assert.equal(fs.realpathSync(path.join(plain, "node_modules", "dsh-super-kanban")), fs.realpathSync(checkout));
});

test("market check catches stale listing fields without editing or repinning history", t => {
  const dir = temporary(t);
  copyInputs(dir, ["package.json", "locale", "icon.svg", "docs/icon.svg", "docs/index.json"]);
  for (const marker of [".github/market-preview.json", ".github/unreleased-dsh.json"]) {
    if (fs.existsSync(path.join(root, marker))) copyInputs(dir, [marker]);
  }
  const index = path.join(dir, "docs/index.json"), original = read(index), versions = json(index).plugins[0].versions;
  const locale = path.join(dir, "locale/en.json"), update = json(locale);
  update.meta.title += " revised";
  write(locale, update);
  const check = () => tool("build-market-index.mjs", dir, "--check");

  const stale = check();
  assert.notEqual(stale.status, 0, "market listing still has the old public title");
  assert.match(stale.stderr, /stale|differ/i);
  assert.equal(read(index), original);
  const rebuild = tool("build-market-index.mjs", dir);
  assert.equal(rebuild.status, 0, rebuild.stderr);
  assert.equal(json(index).plugins[0].title.en, update.meta.title);
  assert.deepEqual(json(index).plugins[0].versions, versions, "published pins and dates must not change");
  const fresh = check();
  assert.equal(fresh.status, 0, fresh.stderr);
});

test("release pin verification checks where DSH installs, not just its SHA or source type", t => {
  const dir = temporary(t), index = path.join(dir, "docs/index.json"), url = "https://example.invalid/fixture/kanban";
  const pkg = { name: "fixture-kanban", version: "1.0.0", files: ["index.mjs"], repository: "git+" + url + ".git" };
  fs.mkdirSync(path.dirname(index));
  write(path.join(dir, "package.json"), pkg);
  fs.writeFileSync(path.join(dir, "index.mjs"), "export {};\n");
  function git(...args) {
    const result = spawnSync("git", ["-c", "core.hooksPath=" + path.join(dir, "no-hooks"), ...args], {
      cwd: dir, encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(dir, "no-gitconfig") },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  // One synthetic local commit; no remote, hooks, network, publish or tag operations.
  git("init", "-q");
  git("add", "package.json", "index.mjs");
  git("-c", "user.name=Synthetic", "-c", "user.email=test@example.com", "-c", "commit.gpgSign=false", "commit", "-qm", "fixture");
  const commit = git("rev-parse", "HEAD");
  const verify = source => {
    write(index, { plugins: [{ name: pkg.name, versions: [{ version: pkg.version, source }] }] });
    return tool("release.mjs", dir, "--verify-pin");
  };
  for (const source of [
    { type: "git", commit, url: "https://example.invalid/retired/kanban" },
    { type: "git", commit, url, path: "packages/legacy" },
    { type: "npm", registry: "https://example.invalid/private/" },
  ]) {
    const result = verify(source);
    assert.notEqual(result.status, 0, "should reject " + JSON.stringify(source));
    assert.match(result.stderr, /repository|root|registry/i);
  }
  for (const source of [
    { type: "git", commit, url }, { type: "git", commit, url: url + ".git" },
    { type: "npm" }, { type: "npm", registry: "https://registry.npmjs.org/" },
  ]) {
    const result = verify(source);
    assert.equal(result.status, 0, result.stderr);
  }
});
