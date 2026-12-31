import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../", import.meta.url));
const posix = { skip: process.platform === "win32" };

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sk-source-status-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const checkout = path.join(dir, "checkout"), home = path.join(dir, "isolated home");
  const profile = path.join(home, "profiles", "fixture"), manifest = path.join(profile, "package.json");
  const module = path.join(profile, "node_modules", "dsh-super-kanban");
  for (const name of ["install.sh", "uninstall.sh", "scripts/manage-source-profile.py", "scripts/build-client.mjs", "locales/en.mjs", "server/acceptance.mjs", "server/delivery-versions.mjs", "server/todo-progress.mjs", "server/session-plan.mjs", "server/portable-handoff.mjs", "server/analysis-text.mjs", "server/project-plan.mjs", "server/projects.mjs", "server/session-insights.mjs", "server/intake-context.mjs", "server/antigravity-transcript.mjs", "server/manual-transcript.mjs", "server/brief-events.mjs", "server/portfolio-actions.mjs", "server/http.mjs", "server/i18n.mjs"]) {
    fs.mkdirSync(path.dirname(path.join(checkout, name)), { recursive: true });
    fs.copyFileSync(path.join(repo, name), path.join(checkout, name));
  }
  fs.mkdirSync(path.join(checkout, "client"));
  fs.writeFileSync(path.join(checkout, "package.json"), '{"name":"dsh-super-kanban","version":"1.2.3"}');
  fs.writeFileSync(path.join(checkout, "index.mjs"), "export {};\n");
  fs.writeFileSync(path.join(checkout, "client/main.js"), "// current\n");
  const build = spawnSync(process.execPath, [path.join(checkout, "scripts/build-client.mjs")], { encoding: "utf8" });
  assert.equal(build.status, 0, build.stderr);
  const run = (args, env = {}, script = "install.sh") => spawnSync("/bin/bash", [path.join(checkout, script), ...args], {
    cwd: dir, input: "", encoding: "utf8",
    env: { ...process.env, PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH,
      DSH_HOME: home, DSH_PROFILE: "fixture", ...env },
  });
  return { dir, checkout, home, profile, manifest, module, run };
}

test("source status is noninteractive and never installs, repairs or builds", posix, t => {
  const { home, checkout, profile, manifest, module, run } = setup(t);
  const status = () => run(["--check"]);
  assert.notEqual(status().status, 0);
  assert.equal(fs.existsSync(home), false);
  fs.mkdirSync(profile, { recursive: true }); fs.writeFileSync(manifest, '{}\n');
  for (const args of [["-y", "--check"], ["--check", "-y"], ["--typo"]]) {
    const invalid = run(args);
    assert.notEqual(invalid.status, 0);
    assert.equal(fs.readFileSync(manifest, "utf8"), '{}\n');
    assert.equal(fs.existsSync(module), false);
  }
  assert.match(status().stderr, /not declared|not installed/i);
  assert.deepEqual(fs.readdirSync(profile), ["package.json"]);
  const enable = run(["-y"]); assert.equal(enable.status, 0, enable.stderr);
  function identity(file) {
    const { dev, ino, mtimeNs } = fs.lstatSync(file, { bigint: true }); return [dev, ino, mtimeNs];
  }
  const backup = path.join(profile, "super-kanban-profile-backup.json");
  const before = [manifest, module, backup].map(identity);
  // A check mixed into an uninstall must not remove a live installation.
  for (const args of [["-y", "--check"], ["--check"]]) {
    const refused = run(args, {}, "uninstall.sh");
    assert.equal(refused.status, 2); assert.match(refused.stderr, /Usage:/i);
    assert.deepEqual([manifest, module, backup].map(identity), before);
  }
  const clean = status();
  assert.equal(clean.status, 0, clean.stderr); assert.match(clean.stdout, /1\.2\.3/);
  assert.match(clean.stdout, /on disk/i); assert.match(clean.stdout, /not.*(running|loaded)/i);
  assert.deepEqual([manifest, module, backup].map(identity), before);
  const bundle = path.join(checkout, "client.js"), oldBuild = fs.readFileSync(bundle, "utf8");
  fs.appendFileSync(path.join(checkout, "client/main.js"), "// unbuilt\n");
  const stale = status(); assert.notEqual(stale.status, 0); assert.match(stale.stderr, /build:client/);
  assert.equal(fs.readFileSync(bundle, "utf8"), oldBuild); assert.deepEqual([manifest, module, backup].map(identity), before);
  fs.writeFileSync(manifest + ".lock", "77\n");
  const busy = status(); assert.notEqual(busy.status, 0); assert.match(busy.stderr, /busy/i);
  assert.equal(fs.readFileSync(manifest + ".lock", "utf8"), "77\n");
});

test("source status distinguishes a disabled, missing, foreign or unverified installation", posix, t => {
  const { dir, checkout, profile, manifest, module, run } = setup(t);
  fs.mkdirSync(profile, { recursive: true }); fs.writeFileSync(manifest, '{}\n');
  const install = run(["-y"]); assert.equal(install.status, 0, install.stderr);
  const saved = fs.readFileSync(manifest, "utf8"), data = JSON.parse(saved);
  const bin = path.join(dir, "minimal-bin"); fs.mkdirSync(bin);
  for (const command of ["dirname", "python3"]) {
    const r = spawnSync("/bin/sh", ["-c", "command -v " + command], { encoding: "utf8" });
    assert.equal(r.status, 0); fs.symlinkSync(r.stdout.trim(), path.join(bin, command));
  }
  const unknown = run(["--check"], { PATH: bin });
  assert.equal(unknown.status, 2, unknown.stderr); assert.match(unknown.stderr, /not verified/i);
  data.dsh.profile.bundles = []; fs.writeFileSync(manifest, JSON.stringify(data));
  const disabled = run(["--check"]); assert.notEqual(disabled.status, 0); assert.match(disabled.stderr, /not enabled/i);
  assert.deepEqual(JSON.parse(fs.readFileSync(manifest, "utf8")).dsh.profile.bundles, []);
  fs.writeFileSync(manifest, saved); fs.unlinkSync(module);
  const missing = run(["--check"]); assert.notEqual(missing.status, 0); assert.match(missing.stderr, /missing/i);
  assert.equal(fs.existsSync(module), false);
  fs.symlinkSync(checkout, module); data.dependencies["dsh-super-kanban"] = "1.2.3";
  fs.writeFileSync(manifest, JSON.stringify(data));
  const foreign = run(["--check"]); assert.notEqual(foreign.status, 0); assert.match(foreign.stderr, /different installation/i);
});
