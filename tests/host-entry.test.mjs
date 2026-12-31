/**
 * Tests for the host entry (index.mjs): DSH wiring + owner-only admission.
 * Runs the real plugin apply() against a fake cordis context and a temp
 * $DSH_HOME; the DSH connection service is the only mocked boundary.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";

import { apply, name } from "../index.mjs";
import { resolveBoardHome } from "../server/service.mjs";

const API_PREFIX = "/super-kanban/api";

test("board storage resolves the same DSH_HOME overrides as the host", () => {
  const home = path.resolve("synthetic-home");
  for (const entry of [undefined, "", "   "]) assert.equal(resolveBoardHome(entry, home), path.join(home, ".dsh"));
  assert.equal(resolveBoardHome("~", home), home);
  for (const value of ["~/custom", "~\\custom"]) assert.equal(resolveBoardHome(value, home), path.join(home, "custom"));
  assert.equal(resolveBoardHome("relative", home), path.resolve("relative"));
  assert.equal(resolveBoardHome(home), home);
});

class MockResponse {
  constructor() {
    this.status = null;
    this.headers = null;
    this.body = "";
    this.headersSent = false;
    this.writableEnded = false;
  }

  writeHead(status, headers) {
    this.status = status;
    this.headers = headers;
    this.headersSent = true;
  }

  end(chunk) {
    if (chunk !== undefined && chunk !== "") this.body += String(chunk);
    this.writableEnded = true;
  }
}

function fakeCtx(admit) {
  const captured = { disposers: [], warnings: [], tools: new Map() };
  const connection = { admit };
  const track = (value) => {
    if (typeof value === "function") captured.disposers.push(value);
    return value;
  };
  const ctx = {
    logger: { info() {}, warn(message) { captured.warnings.push(message); } },
    effect(fn) {
      return track(fn());
    },
    inject(_deps, callback) {
      callback({
        tools: { register(tool) { captured.tools.set(tool.name, tool); } },
        effect(fn) {
          return track(fn());
        },
        webServer: {
          register(config) {
            captured.registered = config;
            return () => {};
          },
        },
        connection,
      });
    },
  };
  return { ctx, captured, connection };
}

function setup(t, admit, customize) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-host-"));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const { ctx, captured, connection } = fakeCtx(admit);
  customize?.(ctx);
  apply(ctx);
  t.after(() => {
    for (const dispose of captured.disposers.splice(0)) {
      try {
        dispose();
      } catch {
        /* already disposed */
      }
    }
    fs.rmSync(home, { recursive: true, force: true });
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
  });
  return { home, captured, connection };
}

test("host capabilities govern registration independently of the version string", t => {
  assert.throws(() => apply({ version: "2.0.0", effect: () => assert.fail("unexpected startup") }), /effect and inject/);
  const { captured } = setup(t, undefined, ctx => {
    ctx.version = "2.0.0";
    const inject = ctx.inject;
    ctx.inject = (deps, use) => inject(deps, scope => {
      if (deps.includes("tools")) delete scope.effect;
      if (deps.includes("webServer")) delete scope.webServer.register;
      use(scope);
    });
  });
  assert.equal(captured.registered, undefined);
  assert.equal(captured.tools.size, 0);
  assert.ok(captured.warnings.some(message => message.includes("webServer.register")));
});

async function callHandler(registered, { url = `${API_PREFIX}/ping`, method = "GET", headers = {}, peer } = {}) {
  const res = new MockResponse();
  const req = { url, method, headers };
  if (peer === undefined) await registered.handler(req, res);
  else await registered.handler(req, res, peer);
  let json = null;
  try {
    json = JSON.parse(res.body);
  } catch {
    /* not JSON */
  }
  return { status: res.status, headers: res.headers, body: res.body, json };
}

const owner = { peer: { principal: { kind: "owner" } } };

test("DSH chat tools enforce owner-selected access and use the ordinary card writer", async t => {
  const { captured } = setup(t, () => owner);
  const { registered, tools } = captured;
  assert.deepEqual([...tools.keys()], ["kanban_search", "kanban_create"]);
  const exec = { agent: { id: "trial-session" }, signal: new AbortController().signal };
  async function call(name, args, context = exec) {
    const tool = tools.get(name);
    const data = await tool.execute(args, context);
    assert.deepEqual(tool.output.render(args, data), [{ type: "text", text: data }]);
    return JSON.parse(data);
  }
  async function command(op, payload, principal = "owner", status = 200) {
    const req = Object.assign(new EventEmitter(), { url: API_PREFIX + "/command", method: "POST",
      headers: { "content-type": "application/json" } });
    const res = new MockResponse();
    const pending = registered.handler(req, res, { principal: { kind: principal } });
    req.emit("data", Buffer.from(JSON.stringify({ op, payload })));
    req.emit("end");
    await pending;
    assert.equal(res.status, status, res.body);
    return JSON.parse(res.body).data;
  }
  const search = () => call("kanban_search", {});
  const create = title => call("kanban_create", { title });
  await command("agent.access", { mode: "write", projectId: "" }, "guest", 403);
  assert.equal((await search()).ok, false);
  const project = await command("project.create", { name: "Trial" });
  const grant = async mode => command("agent.access", { mode, projectId: project.id, revision: (await command("agent.access", {})).revision });
  await command("task.create", { title: "Private card outside project" });
  await command("task.create", { title: "Prepare review", notes: "Private note", projectId: project.id });
  await grant("read");
  assert.equal((await create("Not allowed")).ok, false);
  const visible = await search();
  assert.equal(visible.tasks.length, 1);
  assert.equal(visible.tasks[0].title, "Prepare review");
  assert.deepEqual(Object.keys(visible.tasks[0]).sort(), ["id", "status", "title"]);
  await grant("write");
  for (const args of [{ title: "Wrong", project: "Elsewhere" }, { title: "Bypass", status: "done" },
    { title: "multi\nline" }, { title: " " }, { title: "a".repeat(81) }]) {
    assert.equal((await call("kanban_create", args)).ok, false);
  }
  assert.equal((await call("kanban_search", {}, {})).ok, false);
  assert.equal((await call("kanban_create", { title: "Cancelled" }, { ...exec, signal: AbortSignal.abort() })).ok, false);
  const [first, repeated] = await Promise.all([create("Review layout"), create(" review   layout! ")]);
  assert.equal(first.created, true);
  assert.equal(first.task.status, "backlog");
  assert.deepEqual(repeated, { ...first, created: false });
  assert.equal((await search()).tasks.length, 2);
  const old = await command("agent.access", {});
  await grant("off");
  await command("agent.access", { mode: "write", projectId: project.id, revision: old.revision }, "owner", 409);
  assert.equal((await search()).ok, false);
  await grant("write");
  const invocation = { ...exec, callId: "one-user-request" };
  const replay = () => call("kanban_create", { title: "Recheck my task" }, invocation);
  const added = await replay();
  assert.equal(added.created, true);
  assert.equal((await replay()).created, false);
  await command("task.update", { id: added.task.id, patch: { title: "Revised name" } });
  assert.equal((await replay()).error, "conflict");
  await command("task.update", { id: added.task.id, patch: { projectId: null } });
  assert.equal((await replay()).error, "conflict");
  assert.equal((await search()).tasks.length, 2);
  const result = await command("project.update", { id: project.id, patch: { archived: true } });
  assert.ok(result.archived);
  await command("project.update", { id: project.id, patch: { archived: false } });
  assert.equal((await search()).ok, false);
});

test("index exports the plugin name and mounts an auth-required prefix route", (t) => {
  assert.equal(name, "super-kanban");
  const { captured } = setup(t, () => owner);
  assert.ok(captured.registered, "webServer.register must be called");
  assert.equal(captured.registered.kind, "prefix");
  assert.equal(captured.registered.path, API_PREFIX);
  assert.equal(captured.registered.auth, "required");
  assert.equal(typeof captured.registered.handler, "function");
});

test("DSH >= 0.2.3 WebServer owner peer is admitted even when connection.admit(req) rejects (#19)", async (t) => {
  const { captured } = setup(t, () => ({ rejection: 401 }));
  const { status, json } = await callHandler(captured.registered, {
    url: `${API_PREFIX}/state`,
    peer: { principal: { kind: "owner" }, signal: new AbortController().signal },
  });
  assert.equal(status, 200);
  assert.equal(json.ok, true);
  assert.ok(Array.isArray(json.tasks));
});

test("DSH >= 0.2.3 non-owner WebServer peer is rejected with 403 and never falls back to connection.admit", async (t) => {
  const { captured } = setup(t, () => owner);
  const { status, headers, json } = await callHandler(captured.registered, {
    headers: { "x-super-kanban-locale": "en-US" },
    peer: { principal: { kind: "guest" } },
  });
  assert.equal(status, 403);
  assert.equal(headers["Cache-Control"], "no-store");
  assert.equal(headers["X-Content-Type-Options"], "nosniff");
  assert.equal(json.ok, false);
  assert.equal(json.error, "unauthorized");
  assert.match(json.message, /Only the owner/);
});

test("owner can read the AI model catalog through the real wiring", async (t) => {
  const { captured } = setup(t, () => owner);
  const { status, json } = await callHandler(captured.registered, { url: `${API_PREFIX}/ai/models` });
  assert.equal(status, 200);
  assert.equal(json.ok, true);
  // This fake context has no `llm` service: the endpoint degrades, never throws.
  assert.equal(json.catalogAvailable, false);
  assert.equal(json.default, null);
  assert.deepEqual(json.providers, []);
  assert.deepEqual(json.models, []);
  assert.deepEqual(json.failures, []);
});

test("owner requests are forwarded to the kanban service", async (t) => {
  const { captured } = setup(t, () => owner);
  const ping = await callHandler(captured.registered);
  assert.equal(ping.status, 200);
  assert.equal(ping.json.ok, true);
  assert.equal(ping.json.plugin, "dsh-super-kanban");

  const notFound = await callHandler(captured.registered, { url: `${API_PREFIX}/nope` });
  assert.equal(notFound.status, 404);
  assert.equal(notFound.json.error, "not-found");
});

test("DSH admission rejections are passed through as unauthorized with localized message", async (t) => {
  const { captured } = setup(t, () => ({ rejection: 401 }));
  const zh = await callHandler(captured.registered);
  assert.equal(zh.status, 401);
  assert.equal(zh.headers["Cache-Control"], "no-store");
  assert.equal(zh.json.ok, false);
  assert.equal(zh.json.error, "unauthorized");
  assert.match(zh.json.message, /登录态已失效/);

  const en = await callHandler(captured.registered, { headers: { "x-super-kanban-locale": "en" } });
  assert.equal(en.status, 401);
  assert.equal(en.json.error, "unauthorized");
  assert.match(en.json.message, /Session expired or not authenticated/);
});

test("non-owner peers are rejected with 403 before touching the service", async (t) => {
  const { captured } = setup(t, () => ({ peer: { principal: { kind: "member" } } }));
  const { status, json } = await callHandler(captured.registered);
  assert.equal(status, 403);
  assert.equal(json.ok, false);
  assert.equal(json.error, "unauthorized");
  assert.match(json.message, /持有者/);
});

test("a throwing admission probe fails closed with 403 and no rejected promise", async (t) => {
  const { captured } = setup(t, () => {
    throw new Error("connection unavailable: sensitive-admission-detail");
  });
  const { status, json } = await callHandler(captured.registered);
  assert.equal(status, 403);
  assert.ok(captured.warnings.some(message => message.includes("admission failed")));
  assert.doesNotMatch(JSON.stringify([json, captured.warnings]), /sensitive-admission-detail/);
  assert.equal(json.ok, false);
  assert.equal(json.error, "unauthorized");
  assert.match(json.message, /持有者/);
});

test("GET /session/:id/tool-call enforces owner admission end-to-end through index.mjs", async (t) => {
  const { captured } = setup(t, () => ({ rejection: 401 }));
  const allowed = await callHandler(captured.registered, {
    url: `${API_PREFIX}/session/sess-demo/tool-call?callId=call-1`,
    peer: { principal: { kind: "owner" }, signal: new AbortController().signal },
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.json.ok, true);
  assert.equal(allowed.json.found, false);

  const denied = await callHandler(captured.registered, {
    url: `${API_PREFIX}/session/sess-demo/tool-call?callId=call-1`,
    peer: { principal: { kind: "guest" } },
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.json.error, "unauthorized");
});

test("malformed admission shapes fail closed", async (t) => {
  for (const admission of [null, "owner", [], { peer: {} }, { peer: { principal: {} } }]) {
    const { captured } = setup(t, () => admission);
    const { status } = await callHandler(captured.registered);
    assert.equal(status, 403, `admission ${JSON.stringify(admission)} must be rejected`);
  }
});

test("native schedule summaries remain owner-only and do not turn a missing provider into an empty catalog", async (t) => {
  const { captured } = setup(t, () => owner);
  const url = API_PREFIX + "/native-schedules";
  const guest = await callHandler(captured.registered, {url,peer:{principal:{kind:"guest"}}});
  assert.equal(guest.status,403);
  const response = await callHandler(captured.registered, {url,peer:owner.peer});
  assert.deepEqual(response.json,{ok:true,availability:"unavailable"});
});
