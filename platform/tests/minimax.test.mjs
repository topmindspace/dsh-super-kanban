import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs, { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer, get, Server } from "node:http";
import nodeFs from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join, parse } from "node:path";
import { pathToFileURL } from "node:url";
import { unzipSync } from "fflate";
import { miniMaxPublicVersion } from "../../scripts/check-docs.mjs";
import { buildMiniMax, checkMiniMaxFolder } from "../scripts/build-minimax.mjs";
import { packagedHost, startGuarded } from "./packaged-host.mjs";

async function hostPort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  return port;
}

test("MiniMax ZIP bytes are identical across UTC and non-UTC builders", async t => {
  const home = await mkdtemp(join(tmpdir(), "kanban-zip-tz-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const build = new URL("../scripts/build-minimax.mjs", import.meta.url).href;
  const script = 'const { buildMiniMax } = await import(process.argv[1]); await buildMiniMax({ outDir: process.argv[2] });';
  const archives = await Promise.all(["UTC", "Asia/Shanghai", "America/New_York"].map(async (TZ, i) => {
    const outDir = join(home, String(i));
    await promisify(execFile)(process.execPath, ["--input-type=module", "--eval", script, build, outDir],
      { env: { ...process.env, TZ } });
    return readFile(join(outDir, "super-kanban.zip"));
  }));
  for (const archive of archives.slice(1)) assert.ok(archive.equals(archives[0]), "time zone changed ZIP bytes");
});

test("MiniMax refuses to open an unguarded API and releases the assigned port", async t => {
  const home = await mkdtemp(join(tmpdir(), "kanban-unguarded-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dataDir = join(home, "private");
  await mkdir(dataDir);
  const { folder: pluginRoot } = await buildMiniMax({ outDir: join(home, "build") });
  const { start } = await import(pathToFileURL(join(pluginRoot, "miniapp/node/server.mjs")));
  const listen = { host: "127.0.0.1", port: await hostPort() };
  const controller = new AbortController();
  t.after(() => controller.abort());
  await assert.rejects(start({ pluginId: "super-kanban", pluginRoot, dataDir, listen, signal: controller.signal }),
    /loopback authentication/);
  assert.deepEqual(await readdir(dataDir), []);
  const probe = createServer().listen(listen.port, listen.host);
  await once(probe, "listening");
  await new Promise(resolve => probe.close(resolve));
});

test("MiniMax managed MCP uses the guarded board, current grant and only the two advertised tools", async t => {
  const home = await mkdtemp(join(tmpdir(), "kanban-mcp-"));
  let host;
  t.after(async () => {
    await host?.dispose();
    await rm(home, { recursive: true, force: true });
  });
  host = await packagedHost(home);
  const endpoint = host.url + "/mcp/super-kanban";
  const api = host.url + "/super-kanban/api";
  const headers = { ...host.headers, "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  const post = (message, extra) => fetch(endpoint, {
    method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(message),
  });
  const rpc = async (method, params) => {
    // The same correlation id in separate exchanges must not deduplicate unrelated writes.
    const response = await post({ jsonrpc: "2.0", id: 0, method, params });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.id, 0);
    return body;
  };
  const call = async (name, args) => {
    const { result, error } = await rpc("tools/call", { name, arguments: args });
    assert.equal(error, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(result.isError, !data.ok);
    return data;
  };
  const command = async (op, payload) => {
    const response = await fetch(api + "/command", {
      method: "POST", headers: { ...headers, Origin: host.url },
      body: JSON.stringify({ op, payload }),
    });
    const result = await response.json();
    assert.equal(result.ok, true);
    return result.data;
  };
  const grant = async (mode, projectId) => command("agent.access", { mode, projectId, revision: (await command("agent.access", {})).revision });
  assert.equal((await fetch(endpoint, { method: "POST" })).status, 401);
  assert.equal((await fetch(endpoint, { headers })).status, 405);
  for (const Origin of [host.url, "https://example.invalid", "null"]) assert.equal((await post({}, { Origin })).status, 403);
  assert.equal((await fetch(api + "/command", { method: "POST", headers })).status, 403);
  assert.equal((await post({}, { "Content-Type": "text/plain" })).status, 415);
  assert.equal((await post({}, { "MCP-Protocol-Version": "unsupported" })).status, 400);
  assert.equal((await post({ extra: "x".repeat(17000) })).status, 413);

  const { result } = await rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "fixture", version: "1" }, capabilities: {} });
  assert.equal(result.protocolVersion, "2025-06-18");
  assert.equal(result.serverInfo.name, "super-kanban");
  assert.deepEqual(result.capabilities, { tools: {} });
  headers["MCP-Protocol-Version"] = result.protocolVersion;
  const ack = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(ack.status, 202);
  assert.equal(await ack.text(), "");
  const { tools } = (await rpc("tools/list")).result;
  assert.deepEqual(tools.map(tool => tool.name).sort(), ["kanban_create", "kanban_search"]);
  for (const tool of tools) {
    assert.ok(tool.description.includes("Super Kanban · 个人工作台"));
    assert.ok(!tool.inputSchema.required?.includes("project"));
  }
  assert.equal((await rpc("command", { op: "agent.access" })).error.code, -32601);
  for (const name of ["agent.access", "task.delete"]) {
    assert.equal((await rpc("tools/call", { name, arguments: {} })).error.code, -32602);
  }
  assert.deepEqual(await readdir(join(home, "local")), []);
  const create = title => call("kanban_create", { title });
  assert.equal((await call("kanban_search")).ok, false);
  assert.equal((await create("Disabled")).ok, false);
  const project = await command("project.create", { name: "Other" });
  await grant("write", "");
  assert.equal((await call("kanban_search", { project: "Super Kanban · 个人工作台" })).error, "project-mismatch");
  assert.equal((await call("kanban_search", { status: "open" })).total, 0);
  assert.equal((await call("kanban_create", { title: "Invalid", sessionId: "forged" })).error, "invalid-input");
  assert.equal((await call("kanban_search", { query: {} })).error, "invalid-input");
  assert.equal((await call("kanban_create", { title: "Wrong scope", project: "Other" })).ok, false);
  assert.equal((await post({ jsonrpc: "2.0", method: "tools/call",
    params: { name: "kanban_create", arguments: { title: "Missing id" } } })).status, 400);
  const task = await create("Review trial");
  assert.equal(task.created, true);
  const analysis = (requestId, running, origin = host.url) => fetch(api + "/analysis", {
    method: "POST", headers: { ...headers, Origin: origin }, body: JSON.stringify({ requestId, running }),
  });
  const runA = crypto.randomUUID(), runB = crypto.randomUUID();
  assert.equal((await fetch(api + "/analysis", { method: "POST" })).status, 401);
  assert.equal((await analysis(runA, true, "https://example.invalid")).status, 403);
  assert.equal((await analysis("bad-id", true)).status, 400);
  assert.equal((await analysis(runA, true)).status, 200);
  assert.equal((await analysis(runB, true)).status, 200);
  assert.equal((await rpc("tools/list")).result.tools.length, 2);
  assert.equal((await create("Ignored internal action")).error, "analysis-in-progress");
  assert.equal((await analysis(runA, false)).status, 200);
  assert.equal((await analysis(runA, false)).status, 200);
  assert.equal((await call("kanban_search")).error, "analysis-in-progress");
  assert.equal((await analysis(runB, false)).status, 200);
  assert.equal((await create("Review trial")).created, false);
  assert.equal((await create("Update notes")).created, true);
  await grant("read", project.id);
  assert.equal((await create("Read-only")).ok, false);
  assert.deepEqual((await call("kanban_search")).tasks, []);
  await grant("read", "");
  assert.deepEqual((await call("kanban_search", { query: "trial" })).tasks, [task.task]);
  assert.equal((await call("kanban_search", { status: "open", offset: 1 })).tasks.length, 1);
  assert.equal((await call("kanban_search", { status: "done" })).total, 0);
  assert.equal((await call("kanban_search", { offset: -1 })).error, "invalid-input");
  await grant("off");
  assert.equal((await call("kanban_search")).ok, false);
  const board = await (await fetch(api + "/state", { headers })).json();
  assert.deepEqual(board.tasks.map(item => item.title).sort(), ["Review trial", "Update notes"]);
});

test("MiniMax build is deterministic and leaves unrelated directories alone", async t => {
  const outDir = await mkdtemp(join(tmpdir(), "kanban-build-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const first = await buildMiniMax({ outDir });
  const second = await buildMiniMax({ outDir });
  assert.equal(first.sha256, second.sha256);
  const sibling = join(outDir, "other", "super-kanban");
  await mkdir(sibling, { recursive: true });
  await writeFile(join(sibling, "keep.txt"), "untouched");
  await assert.rejects(buildMiniMax({ outDir: dirname(sibling) }), /Refusing to replace/);
  assert.deepEqual(await readdir(dirname(sibling)), ["super-kanban"]);
  assert.equal(await readFile(join(sibling, "keep.txt"), "utf8"), "untouched");
});

test("MiniMax Git import directory must match the ZIP including hidden files and regular file types", async t => {
  const outDir = await mkdtemp(join(tmpdir(), "kanban-git-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const { folder, archive } = await buildMiniMax({ outDir });
  const files = unzipSync(await readFile(archive));
  const check = () => checkMiniMaxFolder(folder, files);
  await check();
  await assert.rejects(checkMiniMaxFolder(outDir, files), /directory name/);
  const manifest = join(folder, ".minimax-plugin/plugin.json");
  const bytes = await readFile(manifest);
  await rm(manifest);
  await assert.rejects(check(), /Missing.*plugin\.json/);
  await writeFile(manifest, Buffer.alloc(bytes.length));
  await assert.rejects(check(), /Mismatch.*plugin\.json/);
  await writeFile(manifest, bytes);
  const extra = join(folder, "miniapp/.DS_Store");
  await writeFile(extra, "extra");
  await assert.rejects(check(), /Unexpected.*DS_Store/);
  await rm(extra);
  await mkdir(extra);
  await assert.rejects(check(), /Unexpected.*DS_Store/);
  await rm(extra, { recursive: true });
  await fs.link(manifest, join(outDir, "hardlink"));
  await assert.rejects(check(), /regular file.*plugin\.json/);
  if (process.platform !== "win32") {
    await fs.rename(join(folder, ".minimax-plugin"), join(outDir, "elsewhere"));
    await fs.symlink(join(outDir, "elsewhere"), join(folder, ".minimax-plugin"));
    await assert.rejects(check(), /Unexpected.*minimax-plugin/);
  }
});

test("MiniMax Git marketplace points at the verified sibling without changing the community ZIP", async t => {
  const outDir = await mkdtemp(join(tmpdir(), "kanban-market-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const { folder, archive, market } = await buildMiniMax({ outDir });
  const files = unzipSync(await readFile(archive));
  const plugin = JSON.parse(await readFile(join(folder, ".minimax-plugin/plugin.json")));
  const catalog = JSON.parse(await readFile(market));
  assert.equal(market, join(outDir, ".agents/plugins/marketplace.json"));
  assert.equal(catalog.name, "topmindspace-super-kanban");
  const repo = "https://github.com/topmindspace/dsh-super-kanban";
  const published = miniMaxPublicVersion(join(import.meta.dirname, "../.."), plugin.version);
  for (const file of ["README.md", "README.zh-CN.md"]) {
    const guide = await readFile(join(folder, file), "utf8");
    assert.ok(guide.includes(repo + "/tree/minimax-dist/" + plugin.name), file + " needs the Git import URL");
    assert.ok(guide.includes("`" + plugin.version + "`"), file + " needs the packaged version");
    if (published !== plugin.version) {
      const candidate = file === "README.md" ? "Mini App candidate" : "轻应用候选版";
      const release = file === "README.md" ? "public release" : "正式版";
      assert.ok(guide.includes(candidate + " `" + plugin.version + "`"), file + " needs the candidate label");
      assert.ok(guide.includes(release + " `" + published + "`"), file + " needs the public version");
    }
    if (!published.includes("-")) {
      const zip = repo + "/releases/download/minimax-v" + published + "/" + plugin.name + ".zip";
      const links = [...guide.matchAll(/\]\(([^)\s]+\/minimax-v[^)\s]+)\)/g)].map(match => match[1]);
      assert.deepEqual(links.sort(), [repo + "/tree/minimax-v" + published, zip, zip + ".sha256"].sort(),
        file + " needs only the published source tag, ZIP and matching checksum");
    }
    assert.ok(guide.includes(catalog.name), file + " needs the marketplace name");
  }
  assert.equal(catalog.plugins.length, 1);
  const [entry] = catalog.plugins;
  assert.equal(entry.name, plugin.name);
  assert.equal(entry.version, plugin.version);
  assert.deepEqual(entry.source, { source: "local", path: "./super-kanban" });
  assert.ok(Object.keys(files).every(key => !key.includes("marketplace.json")));
  await checkMiniMaxFolder(folder, files, { market: true });
  await writeFile(market, '{"name":"other"}');
  await assert.rejects(checkMiniMaxFolder(folder, files, { market: true }), /marketplace catalog/);
  await checkMiniMaxFolder(folder, files);
  await assert.rejects(buildMiniMax({ outDir }), /unrelated marketplace/);
  assert.equal(await readFile(market, "utf8"), '{"name":"other"}');
  if (process.platform !== "win32") {
    await fs.rename(dirname(market), join(outDir, "external"));
    await fs.symlink(join(outDir, "external"), dirname(market));
    await assert.rejects(buildMiniMax({ outDir }), /Unsafe Mini App marketplace/);
  }
});

test("MiniMax startup cannot signal readiness after cancellation or leak a listener on a failed data check", async t => {
  const home = await mkdtemp(join(tmpdir(), "kanban-start-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dataDir = join(home, "local");
  await mkdir(dataDir);
  const { folder: pluginRoot } = await buildMiniMax({ outDir: join(home, "build") });
  const { start } = await import(pathToFileURL(join(pluginRoot, "miniapp/node/server.mjs")));
  const launch = signal => start({ pluginRoot, dataDir, listen: { host: "127.0.0.1", port: 5000 }, signal });
  let controller = new AbortController();
  const listen = t.mock.method(Server.prototype, "listen", (port, host, ready) => {
    controller?.abort();
    ready();
  });
  const close = t.mock.method(Server.prototype, "close", done => done?.());
  const opening = launch(controller.signal);
  controller.abort();
  await assert.rejects(opening, { name: "AbortError" });
  assert.equal(listen.mock.callCount(), 0, "cancelled while loading the client");
  controller = new AbortController();
  await assert.rejects(launch(controller.signal), { name: "AbortError" });
  assert.equal(listen.mock.callCount(), 1);
  assert.equal(close.mock.callCount(), 1, "cancelled while binding");
  controller = null;
  listen.mock.restore();
  close.mock.restore();
  const port = await hostPort();
  const { lstatSync } = nodeFs;
  t.mock.method(nodeFs, "lstatSync", (path, options) => {
    if (path === dataDir) throw Object.assign(new Error("inaccessible"), { code: "EACCES" });
    return lstatSync(path, options);
  });
  await assert.rejects(startGuarded(start, {
    pluginRoot, dataDir, listen: { host: "127.0.0.1", port }, signal: new AbortController().signal,
  }), { code: "EACCES" });
  const probe = createServer().listen(port, "127.0.0.1");
  await once(probe, "listening");
  await new Promise(resolve => probe.close(resolve));
  assert.deepEqual(await readdir(dataDir), []);
});

test("MiniMax preserves the previous release across backup, publish and rollback failures", async t => {
  const outDir = await mkdtemp(join(tmpdir(), "kanban-rollback-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const { folder, archive, market } = await buildMiniMax({ outDir });
  const checksum = archive + ".sha256";
  const oldCatalog = '{"name":"topmindspace-super-kanban","plugins":[]}';
  await writeFile(market, oldCatalog);
  const marker = join(folder, "old.txt");
  await writeFile(marker, "old folder");
  await writeFile(archive, "old archive");
  await writeFile(checksum, "old checksum");
  const entries = (await readdir(outDir)).sort();
  const rename = fs.rename;
  for (let failAt = 1; failAt <= 8; failAt++) {
    let step = 0;
    const mock = t.mock.method(fs, "rename", async (from, to) => {
      if (++step === failAt) throw new Error("simulated rename failure");
      return rename(from, to);
    });
    await assert.rejects(buildMiniMax({ outDir }), /simulated rename failure/);
    mock.mock.restore();
    assert.deepEqual((await readdir(outDir)).sort(), entries);
    assert.equal(await readFile(marker, "utf8"), "old folder");
    assert.equal(await readFile(archive, "utf8"), "old archive");
    assert.equal(await readFile(checksum, "utf8"), "old checksum");
    assert.equal(await readFile(market, "utf8"), oldCatalog);
  }

  // Refuse a directory at the checksum destination before moving anything.
  await rename(checksum, join(outDir, "saved"));
  await mkdir(checksum);
  const preflight = t.mock.method(fs, "rename");
  await assert.rejects(buildMiniMax({ outDir }), /Refusing to replace/);
  assert.equal(preflight.mock.callCount(), 0);
  preflight.mock.restore();
  await rm(checksum, { recursive: true });
  await rename(join(outDir, "saved"), checksum);

  // Even if the old checksum cannot be restored, recover the remaining
  // outputs and preserve that checksum for manual recovery.
  t.mock.method(fs, "rename", async (from, to) => {
    if (to === checksum) throw new Error("checksum destination unavailable");
    return rename(from, to);
  });
  await assert.rejects(buildMiniMax({ outDir }), error =>
    error instanceof AggregateError && error.errors.length === 2 && /Recovery files retained/.test(error.message));
  const stage = (await readdir(outDir)).find(name => name.startsWith(".build-"));
  assert.equal(await readFile(join(outDir, stage, "previous-package.sha256"), "utf8"), "old checksum");
  assert.equal(await readFile(marker, "utf8"), "old folder");
  assert.equal(await readFile(archive, "utf8"), "old archive");
});

test("MiniMax ZIP installs independently and serves only the standalone owner board", { timeout: 30000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "kanban-miniapp-"));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = join(home, "dsh");
  const appData = join(home, "private");
  const pluginRoot = join(home, "plugins", "super-kanban");
  const outDir = join(home, "build");
  const lifecycles = [];
  t.after(async () => {
    for (const app of lifecycles) await app.dispose();
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    await rm(home, { recursive: true, force: true });
  });
  await mkdir(appData);

  const { archive, sha256 } = await buildMiniMax({ outDir });
  const zip = await readFile(archive);
  assert.equal(createHash("sha256").update(zip).digest("hex"), sha256);
  assert.equal(await readFile(archive + ".sha256", "utf8"), sha256 + "  super-kanban.zip\n");
  const entries = unzipSync(zip);
  const names = Object.keys(entries);
  assert.deepEqual(new Set(names.map(name => name.toLowerCase())).size, names.length);
  for (const [name, bytes] of Object.entries(entries)) {
    assert.match(name, /^super-kanban\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/);
    assert.doesNotMatch(name, /(?:^|\/)(?:\.{1,2}|\.env|\.git|node_modules|tests|state\.json|data|client\.js|index\.mjs|cordis\.patch\.yml)(?:\/|$)/);
    const dest = join(home, "plugins", name);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, bytes);
  }
  const read = name => readFile(join(pluginRoot, name));
  const plugin = JSON.parse(await read(".minimax-plugin/plugin.json"));
  assert.equal(plugin.name, "super-kanban");
  assert.equal(plugin.schemaVersion, 1);
  assert.deepEqual(plugin.mcpServers, ["servers.mcp.json"]);
  const mcp = JSON.parse(await read(plugin.mcpServers[0]));
  assert.equal(mcp.schemaVersion, 1);
  assert.deepEqual(Object.keys(mcp.mcpServers), [plugin.name]);
  const managed = mcp.mcpServers[plugin.name];
  assert.equal(managed.type, "streamable-http");
  assert.deepEqual(managed.headers, {});
  assert.ok((await read(plugin.icon)).subarray(1, 4).equals(Buffer.from("PNG")));
  const client = String(await read("miniapp/client/board.js"));
  assert.ok(client.includes('const CLIENT_BUILD = "' + plugin.version + ' · '), "Interface build needs the packaged version");
  assert.doesNotMatch(client, /__ModuleLoader__|require\("react"\)/);
  assert.match(client, /app\.session\.get\(\)/);
  assert.match(client, /const composer = app\?\.host\?\.composer;\s*const append = composer\?\.append;/);
  assert.match(client, /composer\?\.append === append && miniMaxSupports\(app, "host\.composer\.append", append\)/);
  assert.match(client, /if \(!canAppend\(\)\) return "unavailable";\s*try \{\s*await append\.call\(composer, text\);/);
  const { mcode } = JSON.parse(await read("package.json"));
  assert.deepEqual(mcode, { schemaVersion: 2, miniApp: "./miniapp/miniapp.json" });
  const manifest = JSON.parse(await read(mcode.miniApp));
  assert.equal(manifest.runtime.lifecycle, "on-demand");
  assert.equal(manifest.engines.mcode, ">=3.1.20");
  assert.deepEqual(manifest.permissions, { session: ["read"], agent: ["run"] });
  assert.equal(manifest.agentConcurrency, 1);
  assert.deepEqual(manifest.mcpEndpoints, [{ server: plugin.name, path: "/mcp/super-kanban" }]);
  // MiniMax replaces the inert placeholder with the per-launch guarded URL.
  assert.equal(managed.url, "http://127.0.0.1:9" + manifest.mcpEndpoints[0].path);
  for (const file of ["LICENSE", "README.md", "README.zh-CN.md", "miniapp/client/react.LICENSE.txt", "miniapp/client/react-dom.LICENSE.txt"]) {
    assert.ok((await read(file)).length > 0);
  }
  // No dependency on the staged tree, user home, external sessions or model APIs.
  await rm(outDir, { recursive: true, force: true });
  const { start } = await import(pathToFileURL(join(pluginRoot, manifest.runtime.entry)));
  async function launch() {
    const port = await hostPort();
    const abort = new AbortController();
    const app = await startGuarded(start, {
      pluginId: plugin.name, pluginRoot, dataDir: appData, listen: { host: "127.0.0.1", port }, signal: abort.signal,
      get agent() { throw new Error("unexpected agent access"); },
      get session() { throw new Error("unexpected session access"); },
    });
    lifecycles.push(app);
    return { app, abort, origin: "http://127.0.0.1:" + port };
  }
  await assert.rejects(start({ listen: { host: "0.0.0.0", port: 5000 } }), /Invalid Mini App/);
  await assert.rejects(start({
    pluginRoot, dataDir: parse(appData).root, signal: new AbortController().signal,
    listen: { host: "127.0.0.1", port: 5000 },
  }), /standalone-data-directory-required/);
  const { app, abort, origin } = await launch();
  const fetch = (url, options = {}) => globalThis.fetch(url, {
    ...options, headers: { ...lifecycles.at(-1).headers, ...options.headers },
  });
  const prefix = "/super-kanban/api";
  const api = origin + prefix;
  for (const url of [origin, api + "/state", api + "/export"]) {
    assert.equal((await globalThis.fetch(url)).status, 401);
  }
  const page = await fetch(origin + manifest.surface.path);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /script-src 'self'/);
  assert.equal(page.headers.get("referrer-policy"), "same-origin");
  const html = await page.text();
  for (const script of ["react.js", "react-dom.js", "board.js"]) {
    assert.ok(html.includes(script));
    const response = await fetch(origin + "/" + script);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /javascript/);
    assert.equal(await response.text(), String(await read("miniapp/client/" + script)));
  }
  for (const path of ["/miniapp/node/server.mjs", "/.minimax-plugin/plugin.json", "/%2e%2e/package.json",
    prefix + "/ping", prefix + "/sessions", prefix + "/ai/models"]) {
    assert.equal((await fetch(origin + path)).status, 404, path);
  }
  const [forged] = await once(get(api + "/state", { headers: { ...app.headers, Host: "other.invalid" } }), "response");
  assert.equal(forged.statusCode, 403);
  forged.resume();
  assert.deepEqual(await readdir(appData), []);
  const command = (op, payload, sender = origin) => fetch(api + "/command", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: sender },
    body: JSON.stringify({ op, payload }),
  });
  assert.equal((await command("task.create", { title: "cross-site" }, "https://other.invalid")).status, 403);
  assert.equal((await command("task.create", { title: "opaque origin" }, "null")).status, 403);
  assert.equal((await fetch(api + "/command", { method: "POST" })).status, 403);
  const state = await (await fetch(api + "/state")).json();
  assert.equal(state.capabilities.standalone, true);
  assert.deepEqual(state.tasks, []);
  for (const op of ["scan.start", "source.preview", "task.analyze", "settings.update", "board.reset", "backup.restore"]) {
    assert.equal((await command(op, {})).status, 403, op);
  }
  assert.equal((await command("task.create", { title: "untrusted", sessionId: "demo" })).status, 403);
  const task = await (await command("task.create", { title: "复核项目说明" })).json();
  assert.equal(task.ok, true);
  const file = await (await fetch(api + "/export")).text();
  const data = JSON.parse(file);
  assert.equal(data.state.tasks[0].id, task.data.id);
  assert.equal(data.format, "super-kanban/minimax-v1");
  assert.equal(data.state.settings, undefined);
  const upload = (route, body, headers = {}) => fetch(api + "/backup/" + route, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin, ...headers }, body,
  });
  assert.equal((await upload("preview", file, { Origin: "https://other.invalid" })).status, 403);
  assert.equal((await upload("preview", file, { "Content-Type": "text/plain" })).status, 400);
  assert.equal((await upload("preview", JSON.stringify({ ...data, sessions: [{ id: "external" }] }))).status, 400);
  assert.equal((await command("task.create", { title: "Before restore" })).status, 200);
  const { data: preview } = await (await upload("preview", file)).json();
  assert.deepEqual([preview.current, preview.incoming], [2, 1]);
  const confirm = { "X-Super-Kanban-Expected-Saved-At": preview.expectedSavedAt,
    "X-Super-Kanban-Backup-Hash": preview.backupHash };
  assert.equal((await upload("restore", file + " ", confirm)).status, 409);
  assert.equal((await upload("restore", file, confirm)).status, 200);
  const events = await fetch(api + "/events");
  assert.match(events.headers.get("content-type"), /event-stream/);
  abort.abort();
  await app.dispose();
  await events.body.cancel().catch(() => {});
  const reopened = await launch();
  assert.equal((await globalThis.fetch(reopened.origin + prefix + "/state", { headers: app.headers })).status, 401);
  const next = await (await fetch(reopened.origin + prefix + "/state")).json();
  assert.deepEqual(next.tasks.map(t => t.title), ["复核项目说明"]);
  const control = async (op, payload = {}) => {
    const result = await fetch(reopened.origin + prefix + "/backup", {
      method: "POST", headers: { "Content-Type": "application/json", Origin: reopened.origin },
      body: JSON.stringify({ op, payload }),
    });
    assert.equal(result.status, 200);
    return (await result.json()).data;
  };
  const [point] = await control("backup.points");
  const restorePointId = point.id;
  const { expectedSavedAt, backupHash } = await control("backup.preview", { restorePointId });
  const restored = await control("backup.restore", { restorePointId, expectedSavedAt, backupHash });
  assert.equal(restored.count, 2);
  await reopened.app.dispose();
  assert.ok(!(await readdir(home)).includes("dsh"));
});
