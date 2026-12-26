// Private, short-lived profiles for the CLI install and transfer rehearsals.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { compareSemver } from "./check-version.mjs";

const manifest = dir => JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
const plugin = "dsh-super-kanban";
export function assertReleaseVersion(version) {
  assert.equal(typeof version, "string");
  compareSemver(version, "0.0.0");
}

export function assertUpgrade(previous, candidate) {
  assert.ok(compareSemver(candidate, previous) > 0, "The candidate must be newer than the previous release");
}

export function assertReceivedTasks(state, markers) {
  for (const marker of markers) {
    const found = state.tasks.filter(task => task.id === marker.id);
    assert.equal(found.length, 1, "A transferred task was missing or duplicated");
    assert.equal(found[0].title, marker.title);
    assert.equal(found[0].notes, marker.notes);
  }
}

export function miniEnvironment(home, system = process.env) {
  const env = { PATH: system.PATH, LANG: "en_US.UTF-8", HOME: home, USERPROFILE: home, CFFIXED_USER_HOME: home,
    DSH_HOME: path.join(home, "dsh"), TMPDIR: home, TEMP: home, TMP: home };
  if (process.platform === "win32") Object.assign(env, { SystemRoot: system.SystemRoot, APPDATA: home, LOCALAPPDATA: home });
  return env;
}

// The CLI gets a fresh environment via spawn. The packaged Mini App runs in
// this dedicated test process, so isolate it too, before importing either zip.
export function isolateMiniHome(root, { sameDevice = false } = {}) {
  // Only the on-device relay needs a shared *temporary* OS home. The CLI
  // profile and the Mini App data grant stay in separate directories.
  const home = path.join(root, sameDevice ? "home" : "mini-home");
  if (sameDevice) assert.ok(fs.lstatSync(home).isDirectory() && fs.realpathSync(home) === home);
  else fs.mkdirSync(home, { mode: 0o700 });
  const cwd = process.cwd();
  const env = miniEnvironment(home);
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, env);
  assert.equal(fs.realpathSync(homedir()), home);
  process.chdir(home);
  return () => process.chdir(cwd);
}

export function packageInfo(dir) {
  const root = fs.realpathSync(dir);
  const pkg = manifest(root);
  assert.equal(pkg.name, plugin);
  assertReleaseVersion(pkg.version);
  for (const file of ["index.mjs", "client.js", "server/service.mjs"]) {
    assert.ok(fs.lstatSync(path.join(root, file)).isFile(), "Missing DSH entry: " + file);
  }
  return { root, version: pkg.version };
}

export function testDsh(binary) {
  const cli = path.resolve(binary);
  assert.ok(fs.statSync(cli).isFile(), "Expected the path of an executable DSH CLI");
  fs.accessSync(cli, fs.constants.X_OK);
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "sk-dsh-roundtrip-")));
  const folder = name => { const dir = path.join(root, name); fs.mkdirSync(dir); return dir; };
  const home = folder("home"), board = folder("board"), cwd = folder("workspace"), temp = folder("tmp");
  const env = { PATH: process.env.PATH, HOME: home, CFFIXED_USER_HOME: home, DSH_HOME: board,
    USERPROFILE: home, TMPDIR: temp, TEMP: temp, TMP: temp, XDG_CONFIG_HOME: folder("config"), XDG_CACHE_HOME: folder("cache"),
    LANG: "en_US.UTF-8", SHELL: "/bin/sh", DSH_TELEMETRY_DISABLED: "1",
    npm_config_offline: "true", npm_config_ignore_scripts: "true" };
  if (process.platform === "win32") Object.assign(env, { SystemRoot: process.env.SystemRoot, APPDATA: folder("roaming"), LOCALAPPDATA: folder("local") });
  const profile = path.join(board, "profiles", "web");
  function run(...args) {
    return execFileSync(cli, args, { cwd, env, timeout: 45000, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  }
  function install(pkg) {
    run("plugin", "--profile", "web", "add", pkg.root, "--offline", "--ignore-scripts");
    const installed = path.join(profile, "node_modules", plugin);
    assert.equal(manifest(installed).version, pkg.version);
    for (const name of ["client.js", "index.mjs", ...fs.readdirSync(path.join(pkg.root, "server"), { recursive: true })
      .filter(file => file.endsWith(".mjs")).map(file => path.join("server", file))]) {
      assert.ok(fs.readFileSync(path.join(installed, name)).equals(fs.readFileSync(path.join(pkg.root, name))),
        "Installed file differs from input: " + name);
    }
    assert.ok(manifest(profile).dsh.profile.bundles.includes(plugin));
    console.log("Installed and enabled", pkg.version);
  }

  async function boot(check) {
    const child = spawn(cli, ["web", "--host", "127.0.0.1", "--port", "0", "--no-open"], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "", failed = false;
    child.on("error", () => { failed = true; });
    const append = bytes => { output = (output + bytes).slice(-65536); };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    const exited = new Promise(resolve => child.once("close", resolve));
    try {
      let url;
      for (let i = 0; i < 400 && child.exitCode === null && !failed; i++) {
        url = output.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+/)?.[0];
        if (url) break;
        await sleep(100);
      }
      if (!url) throw new Error("No loopback login supplied by DSH. Check CLI dependencies and runtime compatibility.");
      const base = new URL(url).origin;
      const options = { redirect: "manual", signal: AbortSignal.timeout(12000) };
      const prefix = base + "/super-kanban/api";
      const anon = await fetch(prefix + "/state", options);
      assert.ok([401, 403, 302, 303, 307].includes(anon.status), "anonymous state access must be rejected (" + anon.status + ")");
      await anon.body?.cancel();
      const response = await fetch(url, options);
      const cookie = response.headers.getSetCookie().find(line => /^dsh-auth-/.test(line))?.split(";")[0];
      await response.body?.cancel();
      assert.ok(cookie, "temporary owner login failed");
      const api = async (endpoint, data, expected = 200) => {
        const result = await fetch(prefix + endpoint, {
          method: data ? "POST" : "GET", headers: { cookie, origin: base, "content-type": "application/json" },
          redirect: "manual", signal: AbortSignal.timeout(15000), body: data ? JSON.stringify(data) : undefined,
        });
        assert.equal(result.status, expected, (data?.op || endpoint) + " HTTP " + result.status);
        const body = await result.json();
        assert.equal(body.ok, expected === 200, endpoint + " response");
        if (data?.op === "backup.restore" && expected === 409) assert.equal(body.error, "revision-conflict");
        return body;
      };
      const ping = await api("/ping");
      assert.equal(ping.plugin, plugin);
      assert.equal(fs.realpathSync(ping.dshHome), board);
      const command = async (op, payload, expected) => (await api("/command", {op, payload}, expected)).data;
      await check(command, () => api("/export"), { prefix, headers: { cookie, origin: base },
        files: payload => api("/delivery-files", payload) });
    } finally {
      if (child.exitCode === null && !failed) child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 6000);
      try { await exited; } finally { clearTimeout(timer); }
    }
  }
  return { run, install, boot, root, profile, board, dispose: () => fs.rmSync(root, { recursive: true, force: true }) };
}
