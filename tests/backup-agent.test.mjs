import assert from "node:assert/strict";
import fs from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { localBackupAgent } from "../server/backup-agent.mjs";
import { setupWriter } from "../server/package-lock.mjs";

const cli = fileURLToPath(new URL("../server/backup-agent.mjs", import.meta.url));
const once = fileURLToPath(new URL("../server/backup-once.mjs", import.meta.url));
const accountTest = process.platform === "win32" || !process.getuid?.() ? test.skip : test;
let writer;

async function fixture(t) {
  const home = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), "sk-agent-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const library = join(home, "Library"), agents = join(library, "LaunchAgents");
  fs.mkdirSync(library, { mode: 0o700 });
  const board = join(home, "It's 5 & 6 <7> $(test)", "super-kanban");
  fs.mkdirSync(board, { recursive: true, mode: 0o700 });
  const config = join(board, "backup-schedule.json");
  writer ??= await setupWriter(randomBytes(24).toString("base64"));
  const enable = () => fs.writeFileSync(config, JSON.stringify({ version: 1, enabled: true,
    standalone: true, revision: "isolated", time: "11:00", since: "2026-01-01", writer }));
  const uid = process.getuid(), calls = [], target = "gui/" + uid;
  const job = { active: false };
  const runtime = { platform: "darwin", account: () => ({ homedir: home, uid }), ctl(args) {
    calls.push(args);
    const [command, id, file] = args;
    if (command === "bootstrap") {
      assert.equal(id, target);
      assert.equal(file, job.file);
      assert.ok(fs.existsSync(file));
      if (job.failBootstrap) return { status: 1 };
      job.active = true;
      return { status: 0 };
    }
    assert.ok(id.startsWith(target + "/"));
    const label = id.slice(target.length + 1);
    assert.match(label, /^com\.super-kanban\.backup\.[a-f0-9]{24}$/);
    job.file = join(agents, label + ".plist");
    if (command === "bootout") {
      if (job.failBootout) return { status: 1 };
      job.active = false;
      return { status: 0 };
    }
    assert.equal(command, "print");
    return job.active ? { status: 0, stdout: "  path = " + (job.other || job.file) +
      "\n  last exit code = " + (job.code || 0) + "\n" } : { status: 113 };
  } };
  return { home, board, agents, config, calls, job, enable,
    invoke: (op, path = board) => localBackupAgent(op, path, runtime) };
}

test("the scheduler CLI accepts only explicit actions and omits private values on errors", () => {
  assert.deepEqual(localBackupAgent("describe", "irrelevant", { platform: "win32" }),
    { supported: false, state: "unsupported" });
  assert.throws(() => localBackupAgent("load", ""), /invalid-action/);
  const args = [cli, "install", "private-label", "unrecognized"];
  const result = spawnSync(process.execPath, args, { encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Usage:/);
  assert.doesNotMatch(result.stderr, /private-label|unrecognized/);
});

accountTest("only explicit install starts the user agent and the owner page does not run a command", async t => {
  const f = await fixture(t);
  const view = f.invoke("describe");
  assert.equal(view.state, "missing");
  assert.ok(view.commands.install.includes("'\\''"));
  assert.ok(view.commands.install.includes(" install "));
  assert.ok(view.commands.uninstall.includes(" uninstall "));
  assert.throws(() => f.invoke("install"), /disabled/);
  assert.equal(fs.existsSync(f.agents), false);
  assert.deepEqual(f.calls, []);
  f.enable();
  const unchanged = fs.readFileSync(f.config);
  assert.equal(f.invoke("install").state, "active");
  const bytes = fs.readFileSync(f.job.file, "utf8");
  assert.equal(fs.statSync(f.job.file).mode & 0o777, 0o600);
  assert.match(bytes, /RunAtLoad<\/key><true\/>/);
  assert.match(bytes, /StartInterval<\/key><integer>60<\/integer>/);
  assert.match(bytes, /5 &amp; 6 &lt;7&gt;/);
  assert.ok(!bytes.includes(writer.encrypted));
  assert.ok(!JSON.stringify(f.invoke("describe")).includes(writer.publicKey));
  if (process.platform === "darwin") {
    const result = spawnSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", f.job.file], { encoding: "utf8" });
    assert.equal(result.status, 0);
    assert.deepEqual(JSON.parse(result.stdout).ProgramArguments, [fs.realpathSync(process.execPath), once, f.board]);
  }
  const count = f.calls.length;
  assert.equal(f.invoke("describe").state, "installed");
  assert.equal(f.calls.length, count);
  assert.equal(f.invoke("install").state, "active");
  assert.equal(f.calls.filter(([op]) => op === "bootstrap").length, 1);
  f.job.code = 1;
  assert.equal(f.invoke("status").state, "stale");
  f.job.code = 0;
  f.job.active = false;
  assert.equal(f.invoke("status").state, "inactive");
  assert.equal(f.invoke("install").state, "active");
  assert.equal(f.invoke("uninstall").state, "missing");
  assert.equal(f.invoke("uninstall").state, "missing");
  assert.equal(f.calls.filter(([op]) => op === "bootout").length, 1);
  assert.equal(fs.existsSync(f.job.file), false);
  assert.deepEqual(fs.readFileSync(f.config), unchanged);
});

accountTest("paths that could break a command or a round-trip through the plist fail before installation", async t => {
  const f = await fixture(t);
  for (const character of ["\n", "\u0085", "\u2028", "\u2029", "\u202e", "\uffff"]) {
    const folder = join(f.home, "test" + character, "super-kanban");
    assert.throws(() => f.invoke("describe", folder), /invalid-path/);
    assert.throws(() => f.invoke("install", folder), /invalid-path/);
  }
  assert.deepEqual(f.calls, []);
  assert.equal(fs.existsSync(f.agents), false);
});

accountTest("failed registration cleans up only its own new file and failed removal leaves the job intact", async t => {
  const f = await fixture(t);
  f.enable();
  f.job.failBootstrap = true;
  assert.throws(() => f.invoke("install"), /launch-unavailable/);
  assert.deepEqual(fs.readdirSync(f.agents), []);
  f.job.failBootstrap = false;
  f.invoke("install");
  f.job.failBootout = true;
  assert.throws(() => f.invoke("uninstall"), /launch-unavailable/);
  assert.equal(f.invoke("status").state, "active");
  f.job.active = false;
  f.job.failBootstrap = true;
  const original = fs.readFileSync(f.job.file);
  assert.throws(() => f.invoke("install"), /launch-unavailable/);
  assert.deepEqual(fs.readFileSync(f.job.file), original);
});

accountTest("foreign tasks, edited files and linked paths are never replaced or removed", async t => {
  const f = await fixture(t);
  f.enable();
  fs.symlinkSync(f.home, f.agents);
  assert.throws(() => f.invoke("install"), /unsafe-location/);
  fs.unlinkSync(f.agents);
  f.invoke("install");
  f.job.other = join(f.home, "unrelated.plist");
  assert.throws(() => f.invoke("uninstall"), /foreign-job/);
  delete f.job.other;
  fs.writeFileSync(f.job.file, "<plist/>");
  assert.throws(() => f.invoke("uninstall"), /foreign-job/);
  assert.throws(() => f.invoke("install"), /foreign-job/);
  assert.equal(fs.readFileSync(f.job.file, "utf8"), "<plist/>");
  fs.unlinkSync(f.job.file);
  fs.symlinkSync(f.config, f.job.file);
  assert.throws(() => f.invoke("uninstall"), /foreign-job/);
  assert.equal(f.calls.filter(([op]) => op === "bootout").length, 0);
  assert.equal(fs.lstatSync(f.job.file).isSymbolicLink(), true);
});

accountTest("a moved package can remove its previous job without silently running a different program", async t => {
  const f = await fixture(t);
  f.enable();
  f.invoke("install");
  const xml = fs.readFileSync(f.job.file, "utf8");
  fs.writeFileSync(f.job.file, xml.replace("backup-once.mjs", "previous/backup-once.mjs"));
  assert.equal(f.invoke("describe").state, "stale");
  assert.throws(() => f.invoke("install"), /moved/);
  fs.renameSync(f.board, f.board + "-moved");
  assert.equal(f.invoke("uninstall").state, "missing");
  assert.equal(fs.existsSync(f.job.file), false);
});

test("the settings panel only requests agent metadata and reveals or copies commands on demand", async () => {
  const source = fs.readFileSync(new URL("../client/backup-agent.js", import.meta.url), "utf8");
  const slots = [], calls = [], copied = [], elements = [];
  let slot, state = "missing";
  const component = runInNewContext(source + "\n;BackupAgent", {
    React: { Fragment: "fragment", useState(initial) {
      const i = slot++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], value => { slots[i] = value; }];
    } },
    t: value => value,
    h(type, props, ...children) { elements.push({ type, props, children }); },
    async packageRequest(url, body) {
      calls.push([url, JSON.stringify(body)]);
      const commands = { install: "example-install", status: "example-status", uninstall: "example-remove" };
      return { data: { state, commands: state === "unsupported" ? undefined : commands } };
    },
    async copyToClipboard(command) { copied.push(command); return true; },
  });
  const render = (enabled = true) => {
    slot = elements.length = 0;
    component({ busy: false, enabled, run: (fn, notice, refresh) => {
      assert.equal(refresh, false);
      return fn();
    } });
  };
  const button = text => elements.find(e => e.type === "button" && e.children.includes(text))?.props;
  const find = type => elements.find(e => e.type === type);
  render();
  assert.equal(calls.length, 0);
  await button("查看系统调度").onClick();
  render();
  assert.equal(find("pre"), undefined);
  assert.equal(button("复制命令"), undefined);
  button("显示命令").onClick();
  render();
  assert.equal(find("pre").children[0], "example-install");
  await button("复制命令").onClick();
  assert.deepEqual(copied, ["example-install"]);
  state = "installed";
  await button("刷新调度状态").onClick();
  render(false);
  assert.ok(elements.find(e => e.type === "option" && e.props.value === "install").props.disabled);
  find("select").props.onChange({ target: { value: "uninstall" } });
  render(false);
  assert.equal(find("pre"), undefined);
  button("显示命令").onClick();
  render(false);
  assert.equal(find("pre").children[0], "example-remove");
  state = "unsupported";
  await button("刷新调度状态").onClick();
  render();
  assert.equal(find("select"), undefined);
  assert.equal(find("pre"), undefined);
  assert.deepEqual(calls, Array(3).fill(["/backup-schedule", '{"op":"agent"}']));
});
