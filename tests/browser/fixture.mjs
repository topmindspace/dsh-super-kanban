import http from "node:http";
import { zstdCompressSync } from "node:zlib";
import { SESSION_FILE_NAME } from "../../server/sessions.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { createKanbanService } from "../../server/service.mjs";
import { readExternalTurn } from "../../server/external-turn.mjs";
import { readLocalIndex } from "../../server/local-sources.mjs";
import { createEmptyState, createStore } from "../../server/store.mjs";

const require = createRequire(import.meta.url);
// With macOS keyboard navigation off, Option+Tab includes buttons in WebKit.
export function buttonTab(page, reverse = false) {
  const webkit = process.platform === "darwin" && page.context().browser()?.browserType().name() === "webkit";
  return (webkit ? "Alt+" : "") + (reverse ? "Shift+" : "") + "Tab";
}
const assets = new Map([
  ["/client.js", new URL("../../client.js", import.meta.url)],
  ["/react.js", path.join(path.dirname(require.resolve("react/package.json")), "umd/react.production.min.js")],
  ["/react-dom.js", path.join(path.dirname(require.resolve("react-dom/package.json")), "umd/react-dom.production.min.js")],
  ["/host.js", new URL("./host.js", import.meta.url)],
]);

// A synthetic state projection needs a body to rewrite. WebKit also rejects
// redirect-class statuses (including 304) passed to route.fulfill().
export function fetchFixtureState(route) {
  const headers = { ...route.request().headers() };
  delete headers["if-none-match"];
  delete headers["if-modified-since"];
  return route.fetch({ headers });
}

// Each case owns its page. Removing the last route with unroute() can
// resume a poll while its handler is still fetching the body to fulfill.
export function drainFixtureRoutes(page) {
  return page.unrouteAll({ behavior: "wait" });
}

// The board uses its normal DSH slot and HTTP API; only the host shell and external index are fixtures.
export async function startFixture({ prepareState, beforeStateRead, readSyntheticSource, readSyntheticTurn, artifactTasks = 0, empty = false, extraTasks = 54, chatAnswer, externalScan = false, overdueTasks = false, directoryDiscovery = false, gatedPolish = false, linkedContinuation = false, alternateContinuation = false, nativeDraftSessions = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kanban-browser-"));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  if (nativeDraftSessions) {
    for (const id of ["draft-a", "draft-b"]) {
      const dir = path.join(home, "sessions", "fixture-ws", id), at = Date.now();
      fs.mkdirSync(dir, { recursive: true });
      const event = { type: "session", seq: 1, time: at, data: { id, createdAt: at, cwd: home } };
      fs.writeFileSync(path.join(dir, SESSION_FILE_NAME), zstdCompressSync(Buffer.from(JSON.stringify(event) + "\n")));
    }
  }
  const state = createEmptyState();
  state.settings.autoScan = false;
  if (gatedPolish) state.settings.aiEnabled = true;
  const projectId = "p_" + crypto.randomUUID();
  state.projects = [{ id: projectId, name: "测试项目", archived: false }];
  state.localSources = [{ scope: "project:" + projectId, tool: "opencode", directory: home, ignored: [] }];
  state.tasks = [{
    id: "t_delivery", title: "验证交付", origin: "manual", status: "in_progress", attention: "acceptance",
    projectId, acceptanceCriteria: "核对交付报告", updatedAt: new Date().toISOString(),
    artifacts: [{ kind: "deliverable", name: "report.md", path: "report.md" }],
    ...(linkedContinuation ? { primarySessionId: "fixture-session", sessions: [{ id: "fixture-session", title: "核验会话" }, ...(alternateContinuation ? [{ id: "fixture-alternate", title: "另一条测试会话" }] : [])] } : {}),
  }, ...Array.from({ length: extraTasks }, (_, i) => ({
    id: "t_extra_" + i, title: "示例待办 " + i, origin: "manual", status: "backlog",
    projectId, tags: ["tag-" + i],
    ...(overdueTasks ? { dueDate: "2000-01-01" } : extraTasks > 54 ? { dueDate: new Date(Date.now() + 86_400_000 * (1 + i % 10)).toISOString().slice(0, 10) } : {}), updatedAt: new Date().toISOString(),
  }))];
  if (empty) {
    state.projects = [];
    state.localSources = [];
    state.tasks = [];
  }
  if (artifactTasks && !empty) {
    const base = Date.now();
    state.tasks = Array.from({ length: artifactTasks }, (_, i) => {
      const n = String(i).padStart(3, "0");
      return { id: "art-" + n, title: "Artifact sample " + n, origin: "manual", status: "backlog",
        projectId, priority: "P2", updatedAt: new Date(base).toISOString(),
        artifacts: Array.from({ length: 12 }, (_, j) => {
          const name = "sample-" + n + "-" + String(j).padStart(2, "0") + (j % 3 === 0 ? ".md" : ".txt");
          return { id: "file" + j, name, path: "outputs/" + name, time: base - (i * 12 + j),
            kind: j === 0 ? "deliverable" : "file" };
        }) };
    });
  }
  let indexLocked = externalScan;
  const sourceTime = Date.now();
  if (externalScan && !empty) {
    state.localSources = ["opencode", "claude"].map((tool) => ({
      tool, scope: "project:" + projectId, directory: home, ignored: [],
    }));
    state.tasks[0].externalRefs = state.localSources.map(({ tool, directory }) => ({
      tool, directory, nativeId: tool + "-demo", title: "Old " + tool, at: sourceTime,
    }));
  }
  prepareState?.(state);
  const store = createStore({ dshHome: home });
  store.saveState(state);
  const session = { tool: "opencode", directory: home, nativeId: "demo-session", title: "回归会话", at: Date.now() };
  const polishRuns = [];
  const llm = chatAnswer === undefined && !gatedPolish ? null : {
    listProviders: () => [{ id: "fixture" }],
    async *stream({ signal }) {
      if (gatedPolish) {
        let finish;
        const hold = new Promise(resolve => { finish = resolve; });
        polishRuns.push({ signal, finish });
        yield { type: "usage", usage: { totalTokens: 7 } };
        const onAbort = () => finish();
        signal.addEventListener("abort", onAbort, { once: true });
        try { if (!signal.aborted) await hold; }
        finally { signal.removeEventListener("abort", onAbort); }
        if (signal.aborted) return;
      }
      yield { type: "text-delta", text: gatedPolish ? "离线生成的测试润色稿" : chatAnswer };
      yield { type: "finish", reason: { kind: "stop" } };
    },
  };
  const ctx = llm ? { get: (name) => ({
    llm,
    agentDefaultModel: { currentSelection: () => ({ provider: "fixture", model: "offline" }) },
  })[name] } : undefined;
  const toolInFolder = (folder) => folder === home ? "claude" : "workbuddy";
  // Keep transcript rechecks on the same disposable profile as the title list.
  const transcriptRead = ({ turnRequest }) => readExternalTurn(turnRequest, readLocalIndex, { home, env: {} });
  const service = createKanbanService({ ctx, transcriptRead: readSyntheticTurn || transcriptRead, localPreview: readSyntheticSource || (async ({ tool, directory, matchOnly, matchDirectories }) => {
    if (directoryDiscovery && matchOnly) return { matched: tool === toolInFolder(directory) };
    if (directoryDiscovery && matchDirectories) return { directories: matchDirectories.filter(dir => tool === toolInFolder(dir)) };
    if (!externalScan) return { rows: tool === "opencode" ? [session] : [], directories: [], more: false };
    if (tool === "opencode" && indexLocked) throw new Error("locked");
    return { rows: [{ tool, directory: home, nativeId: tool + "-demo", title: "Updated " + tool, at: sourceTime + 1 }] };
  }) });
  const server = http.createServer(async (req, res) => {
    const host = "127.0.0.1:" + server.address().port;
    const media = req.headers["content-type"]?.split(";")[0];
    const packageUpload = ["/super-kanban/api/package/preview", "/super-kanban/api/package/restore"].includes(req.url) &&
      ["application/octet-stream", "application/x-super-kanban-package"].includes(media);
    if (req.headers.host !== host || (req.method === "POST" &&
        (req.headers.origin !== "http://" + host || (media !== "application/json" && !packageUpload)))) {
      res.writeHead(403).end();
      return;
    }
    const url = new URL(req.url, "http://" + host);
    if (url.pathname.startsWith("/super-kanban/api/")) {
      if (beforeStateRead && url.pathname === "/super-kanban/api/state") {
        await beforeStateRead();
        if (res.destroyed) return;
      }
      await service.handle(req, res, { route: url.pathname.slice("/super-kanban/api".length), url, method: req.method });
    } else if (url.pathname === "/") {
      const language = url.searchParams.get("lang") === "en" ? "en" : "zh";
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html lang="${language}"><title>Super Kanban</title><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}#root{height:100vh}</style><div id="root"></div><script src="/react.js"></script><script src="/react-dom.js"></script><script src="/host.js"></script><script src="/client.js"></script></html>`);
    } else if (assets.has(url.pathname)) {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(fs.readFileSync(assets.get(url.pathname)));
    } else {
      res.writeHead(404).end();
    }
  });
  const close = async () => {
    service.stop();
    for (const run of polishRuns) run.finish();
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    await closed;
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    fs.rmSync(home, { recursive: true, force: true });
  };
  try {
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    return { url: "http://127.0.0.1:" + server.address().port, temporaryHome: home, close, polishRuns, unlockIndex: () => { indexLocked = false; }, readState: () => JSON.parse(fs.readFileSync(store.stateFile, "utf8")) };
  } catch (error) {
    await close();
    throw error;
  }
}

// Both the title picker and the transcript recheck read this one disposable
// home. No desktop application, account or ambient tool configuration.
export function multiToolCase() {
  let home;
  return {
    extraTasks: 1,
    prepareState(state) {
      const initial = state.localSources[0];
      home = initial.directory;
      state.localSources = ["grok", "pi"].map(tool => ({ ...initial, tool, ignored: [] }));
      const task = state.tasks[1];
      task.createdAt = task.updatedAt;
      task.title = "Event check-in";
      const at = Date.now() - 1000, sessionId = crypto.randomUUID();
      const grok = path.join(home, ".grok", "agent-host", "sessions", sessionId);
      fs.mkdirSync(grok, { recursive: true });
      fs.writeFileSync(path.join(grok, "meta.json"), JSON.stringify({
        schemaVersion: 1, sessionId, origin: "host-native", createdAtMs: at - 30,
        updatedAtMs: at, workspacePaths: [home], title: task.title, isArchived: false,
      }));
      const timestamp = new Date(at - 100).toISOString(), id = crypto.randomUUID();
      const folder = path.join(home, ".pi", "agent", "sessions", "--" + home.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-") + "--");
      fs.mkdirSync(folder, { recursive: true });
      const packet = (id, parentId, message) => ({ id, parentId, timestamp: new Date(at).toISOString(), type: "message", message });
      const ask = (id, prev, content) => packet(id, prev, { role: "user", timestamp: at, content });
      const reply = (id, prev, text) => packet(id, prev, { role: "assistant", stopReason: "stop",
        content: [{ type: "thinking", thinking: "private-never-show" }, { type: "text", text }] });
      const rows = [{ type: "session", version: 3, id, timestamp, cwd: home },
        ask("u", null, "Check registration"), reply("a", "u", "Progress: Confirmed attendance"),
        ask("x", "a", "Continue the test"), reply("y", "x", "Title: Event check-in\nProgress: Tested scanner\nNext: Check manual entries"),
        { type: "session_info", id: "s", parentId: "y", name: task.title }];
      fs.writeFileSync(path.join(folder, timestamp.replace(/[:.]/g, "-") + "_" + id + ".jsonl"),
        rows.map(row => JSON.stringify(row)).join("\n") + "\n");
    },
    readSyntheticSource(input) {
      if (!home) throw new Error("Fixture was not initialized");
      return readLocalIndex(input, { home, env: {} });
    },
  };
}

// A second household project has the same title for a different event.
// Only the club authorizes the two local tool directories.
export function multiDayCase() {
  const tools = multiToolCase();
  return { ...tools, extraTasks: 5, linkedContinuation: true, prepareState(state) {
    tools.prepareState(state);
    state.projects[0].name = "Reading club";
    const office = { id: "p_" + crypto.randomUUID(), name: "Training", archived: false };
    state.projects.push(office);
    const [, target, sameTitle, waiting, future, closed] = state.tasks;
    for (const task of state.tasks) {
      task.createdAt = task.updatedAt;
      task.tags = [];
    }
    Object.assign(sameTitle, { title: target.title, projectId: office.id, status: "in_progress",
      dueDate: "2027-01-04", followUpDate: "2027-01-04" });
    Object.assign(waiting, { title: "Send invitation", projectId: office.id, status: "blocked",
      dueDate: "2027-01-05", followUpDate: "2027-01-03" });
    Object.assign(future, { title: "Confirm attendance", projectId: office.id, dueDate: "2027-01-06", followUpDate: "2027-01-02" });
    Object.assign(closed, { title: "Archive old venue", status: "done", followUpDate: "2027-01-01" });
  } };
}
