import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const posix = { skip: process.platform === "win32" };

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-install-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const profile = path.join(home, "profiles", "test");
  fs.mkdirSync(profile, { recursive: true });
  return {
    pkg: path.join(profile, "package.json"),
    backup: path.join(profile, "super-kanban-profile-backup.json"),
    module: path.join(profile, "node_modules", "dsh-super-kanban"),
    run(script) {
      return spawnSync("bash", [path.join(root, script), "-y"], {
        encoding: "utf8", env: { ...process.env, DSH_HOME: home, DSH_PROFILE: "test" },
      });
    },
  };
}

test("install and uninstall are idempotent and preserve other profile entries", posix, (t) => {
  const { pkg, backup, module, run } = fixture(t);
  const original = { dependencies: { other: "1.0.0" }, dsh: { profile: { bundles: ["other"] } } };
  const originalText = JSON.stringify(original, null, 2).replaceAll("\n", "\r\n") + "\r\n";
  const realManifest = path.join(path.dirname(pkg), "manifest.json");
  fs.writeFileSync(realManifest, originalText);
  fs.symlinkSync(path.basename(realManifest), pkg);
  for (let i = 0; i < 2; i++) {
    const result = run("install.sh");
    assert.equal(result.status, 0, result.stderr);
  }
  assert.equal(fs.realpathSync(module), fs.realpathSync(root));
  assert.equal(fs.readFileSync(backup, "utf8"), originalText);
  const installed = JSON.parse(fs.readFileSync(pkg, "utf8"));
  assert.deepEqual(installed.dsh.profile.bundles, ["other", "dsh-super-kanban"]);
  installed.dsh.profile.bundles.push("dsh-super-kanban", "later");
  installed.dependencies.later = "2.0.0";
  fs.writeFileSync(pkg, JSON.stringify(installed));
  for (let i = 0; i < 2; i++) {
    const result = run("uninstall.sh");
    assert.equal(result.status, 0, result.stderr);
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(pkg, "utf8")), {
    dependencies: { other: "1.0.0", later: "2.0.0" }, dsh: { profile: { bundles: ["other", "later"] } },
  });
  assert.equal(fs.existsSync(module), false);
  assert.equal(fs.readlinkSync(pkg), path.basename(realManifest));
  assert.equal(fs.readFileSync(backup, "utf8"), originalText);
});

test("failed install leaves a malformed profile untouched and creates no plugin link", posix, (t) => {
  const { pkg, module, backup, run } = fixture(t);
  const original = '{"dsh":{"profile":{"bundles":{}}}}';
  fs.writeFileSync(pkg, original);
  assert.notEqual(run("install.sh").status, 0);
  assert.equal(fs.readFileSync(pkg, "utf8"), original);
  assert.equal(fs.existsSync(module), false);
  assert.equal(fs.existsSync(backup), false);
});

test("both source commands respect DSH's active writer lock, even for a symlinked manifest", posix, (t) => {
  const { pkg, module, backup, run } = fixture(t);
  const dir = path.dirname(pkg), target = path.join(dir, "real-manifest.json"), lock = pkg + ".lock";
  const initial = '{"dependencies":{"later":"2"}}\n';
  fs.writeFileSync(target, initial, { mode: 0o600 }); fs.symlinkSync(path.basename(target), pkg);
  const owner = process.pid + "\n";
  // Never reclaim a live or half-written lock. Busy means no backup or link.
  for (const stamp of [owner, ""]) {
    fs.writeFileSync(lock, stamp, { mode: 0o600 }); const inode = fs.lstatSync(lock).ino;
    const r = run("install.sh"); assert.notEqual(r.status, 0); assert.match(r.stderr, /profile is busy/i);
    assert.equal(fs.statSync(lock).ino, inode); assert.equal(fs.readFileSync(lock, "utf8"), stamp);
    assert.equal(fs.readFileSync(target, "utf8"), initial);
    assert.equal(fs.existsSync(backup), false); assert.equal(fs.existsSync(module), false);
    fs.unlinkSync(lock);
  }
  assert.equal(run("install.sh").status, 0); assert.equal(fs.existsSync(lock), false);
  const installed = fs.readFileSync(pkg, "utf8"), link = fs.readlinkSync(module);
  fs.writeFileSync(lock, owner, { mode: 0o600 });
  const r = run("uninstall.sh"); assert.notEqual(r.status, 0); assert.match(r.stderr, /profile is busy/i);
  assert.equal(fs.readFileSync(pkg, "utf8"), installed); assert.equal(fs.readlinkSync(module), link);
  assert.equal(fs.readFileSync(backup, "utf8"), initial); assert.equal(fs.readFileSync(lock, "utf8"), owner);
  fs.unlinkSync(lock);
  assert.equal(run("uninstall.sh").status, 0); assert.equal(fs.existsSync(lock), false);
  assert.equal(fs.readlinkSync(pkg), path.basename(target));
});

test("an exclusive, private PID lock spans both file writes and rollback, and a failed write releases it", posix, t => {
  const { pkg, module, run } = fixture(t);
  const helper = path.join(root, "scripts", "manage-source-profile.py");
  fs.writeFileSync(pkg, '{"dependencies":{},"dsh":{"profile":{"bundles":[]}}}\n', { mode: 0o600 });
  const original = fs.readFileSync(pkg, "utf8");
  const probe = String.raw`
import os, pathlib, runpy, stat, sys
from unittest.mock import patch
helper, profile, checkout, action = sys.argv[1:]
profile = pathlib.Path(profile); manifest = profile / "package.json"; lock = profile / "package.json.lock"
manage = runpy.run_path(helper)["manage"]
replace = os.replace
observed = []
def observe(src, dest):
    assert lock.read_text() == str(os.getpid()) + "\n"
    assert stat.S_IMODE(lock.stat().st_mode) == 0o600
    try: competitor = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError: pass
    else:
        os.close(competitor)
        raise AssertionError("second writer was admitted during the transaction")
    observed.append(pathlib.Path(dest))
    if pathlib.Path(dest) == manifest.resolve(): raise OSError("injected publish failure")
    return replace(src, dest)
try:
    with patch("os.replace", observe): manage(action, profile, pathlib.Path(checkout))
except OSError as exc:
    assert "injected publish failure" in str(exc)
else: raise AssertionError("transaction did not reach manifest commit")
assert observed[-1] == manifest.resolve() and not lock.exists()
`;
  const fail = action => {
    const r = spawnSync("python3", ["-c", probe, helper, path.dirname(pkg), root, action], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr || r.error?.message);
  };
  fail("install"); assert.equal(fs.readFileSync(pkg, "utf8"), original);
  assert.equal(fs.existsSync(module), false); assert.equal(fs.existsSync(pkg + ".lock"), false);
  assert.equal(run("install.sh").status, 0);
  const installed = fs.readFileSync(pkg, "utf8"), link = fs.readlinkSync(module);
  fail("uninstall"); assert.equal(fs.readFileSync(pkg, "utf8"), installed);
  assert.equal(fs.readlinkSync(module), link); assert.equal(fs.existsSync(pkg + ".lock"), false);
  assert.equal(run("uninstall.sh").status, 0);
});


test("source commands never claim or uninstall another installation under a DSH profile", posix, t => {
  const { pkg, module, backup, run } = fixture(t);
  const profile = path.dirname(pkg), foreign = path.join(profile, "separate checkout");
  fs.mkdirSync(foreign); fs.mkdirSync(path.dirname(module));
  for (const [spec, target] of [
    ["^0.12.0", null], ["0.12.1", foreign], ["0.12.1", root], ["git+https://example.invalid/kanban", null],
    ["file:../package.tgz", null], ["link:./separate checkout", null], ["link:./separate checkout", foreign],
    ["link:" + root, foreign], [null, foreign],
  ]) {
    const raw = JSON.stringify({ dependencies: spec === null ? { other: "1" } : { other: "1", "dsh-super-kanban": spec },
      dsh: { profile: { bundles: ["other", "dsh-super-kanban"] } } });
    fs.writeFileSync(pkg, raw); if (target) fs.symlinkSync(target, module);
    const inode = fs.statSync(pkg).ino;
    for (const script of ["install.sh", "uninstall.sh"]) {
      const r = run(script); assert.notEqual(r.status, 0, JSON.stringify({ spec, target, script }));
      assert.match(r.stderr, /different installation/i);
      assert.equal(fs.readFileSync(pkg,"utf8"), raw); assert.equal(fs.statSync(pkg).ino, inode);
      assert.equal(fs.existsSync(backup), false);
      assert.equal(fs.lstatSync(module,{ throwIfNoEntry: false }) ? fs.readlinkSync(module) : null, target);
    }
    if (target) fs.unlinkSync(module);
  }
});

test("source ownership follows the profile directory (not symlinked manifest) and allows same-source repairs", posix, t => {
  const { pkg, module, run } = fixture(t);
  const profile = path.dirname(pkg), otherDir = path.join(profile,"nested");
  fs.mkdirSync(otherDir); fs.mkdirSync(path.dirname(module));
  const target = path.join(otherDir,"actual.json");
  fs.symlinkSync(target,pkg);
  const relativeTarget = path.join(profile, "our checkout");
  fs.symlinkSync(fs.realpathSync(root), relativeTarget, "dir");
  const homeSpec = path.relative(os.homedir(), root);
  const specs = ["link:./our checkout", "link:" + path.relative(profile,root), "link:" + fs.realpathSync(root)];
  if (!homeSpec.startsWith("..") && !path.isAbsolute(homeSpec)) specs.push("link:~/" + homeSpec);
  for (const spec of specs) {
    fs.writeFileSync(target, JSON.stringify({dependencies:{"dsh-super-kanban":spec},dsh:{profile:{bundles:["dsh-super-kanban"]}}}));
    // A moved module link can be repaired only when this checkout is still declared.
    if (spec.startsWith("link:./")) fs.symlinkSync("gone-module", module);
    const install = run("install.sh"); assert.equal(install.status, 0, spec + ": " + install.stderr);
    assert.equal(fs.realpathSync(module),fs.realpathSync(root));
    fs.writeFileSync(target, JSON.stringify({dependencies:{"dsh-super-kanban":spec},dsh:{profile:{bundles:["dsh-super-kanban"]}}}));
    const remove = run("uninstall.sh"); assert.equal(remove.status, 0, remove.stderr);
    assert.equal(fs.existsSync(module), false);
    assert.equal(fs.readlinkSync(pkg),target);
  }
});

test("reinstalling an already linked checkout leaves both watched paths and the first snapshot untouched", posix, t => {
  const { pkg, backup, module, run } = fixture(t);
  fs.writeFileSync(pkg, '{"dsh":{"profile":{"bundles":["other"]}}}\n', { mode: 0o600 });
  const first = run("install.sh"); assert.equal(first.status, 0, first.stderr);
  // A user can spell the same checkout with a relative link and format the manifest differently.
  const installed = JSON.parse(fs.readFileSync(pkg, "utf8"));
  installed.dependencies["dsh-super-kanban"] = "link:" + path.relative(path.dirname(pkg), fs.realpathSync(root));
  const raw = JSON.stringify(installed) + "\n";
  fs.writeFileSync(pkg, raw);
  const identity = file => {
    const { dev, ino, mtimeNs } = fs.lstatSync(file, { bigint: true });
    return [dev, ino, mtimeNs];
  };
  const before = [pkg, module, backup].map(identity);
  const again = run("install.sh"); assert.equal(again.status, 0, again.stderr);
  assert.deepEqual([pkg, module, backup].map(identity), before);
  assert.equal(fs.readFileSync(pkg, "utf8"), raw);
  assert.match(again.stdout, /already linked/i);
  // Partial installations still repair rather than incorrectly taking the quiet path.
  fs.unlinkSync(module);
  const repaired = run("install.sh"); assert.equal(repaired.status, 0, repaired.stderr);
  assert.equal(fs.realpathSync(module), fs.realpathSync(root));
  assert.deepEqual(identity(pkg), before[0]);
  const repairedLink = identity(module);
  const partial = JSON.parse(fs.readFileSync(pkg, "utf8"));
  partial.dsh.profile.bundles = ["other"];
  fs.writeFileSync(pkg, JSON.stringify(partial));
  assert.equal(run("install.sh").status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(pkg, "utf8")).dsh.profile.bundles, ["other", "dsh-super-kanban"]);
  assert.deepEqual(identity(module), repairedLink);
});
