import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { createKanbanService } from "../../server/service.mjs";
import { createEmptyState, createStore } from "../../server/store.mjs";

const require = createRequire(import.meta.url);
const assets = new Map([
  ["/client.js", new URL("../../client.js", import.meta.url)],
  ["/react.js", path.join(path.dirname(require.resolve("react/package.json")), "umd/react.production.min.js")],
  ["/react-dom.js", path.join(path.dirname(require.resolve("react-dom/package.json")), "umd/react-dom.production.min.js")],
  ["/host.js", new URL("./host.js", import.meta.url)],
]);

// The board uses its normal DSH slot and HTTP API; only the host shell and external index are fixtures.
export async function startFixture({ empty = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kanban-browser-"));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const state = createEmptyState();
  state.settings.autoScan = false;
  const projectId = "p_" + crypto.randomUUID();
  state.projects = [{ id: projectId, name: "测试项目", archived: false }];
  state.localSources = [{ scope: "project:" + projectId, tool: "opencode", directory: home, ignored: [] }];
  state.tasks = [{
    id: "t_delivery", title: "验证交付", origin: "manual", status: "in_progress", attention: "acceptance",
    projectId, acceptanceCriteria: "核对交付报告", updatedAt: new Date().toISOString(),
    artifacts: [{ kind: "deliverable", name: "report.md", path: "report.md" }],
  }, ...Array.from({ length: 54 }, (_, i) => ({
    id: "t_extra_" + i, title: "示例待办 " + i, origin: "manual", status: "backlog",
    projectId, tags: ["tag-" + i], updatedAt: new Date().toISOString(),
  }))];
  if (empty) {
    state.projects = [];
    state.localSources = [];
    state.tasks = [];
  }
  createStore({ dshHome: home }).saveState(state);
  const session = { tool: "opencode", directory: home, nativeId: "demo-session", title: "回归会话", at: Date.now() };
  const service = createKanbanService({ localPreview: async ({ tool }) =>
    ({ rows: tool === "opencode" ? [session] : [], directories: [], more: false }) });
  const server = http.createServer(async (req, res) => {
    const host = "127.0.0.1:" + server.address().port;
    if (req.headers.host !== host || (req.method === "POST" &&
        (req.headers.origin !== "http://" + host || !req.headers["content-type"]?.startsWith("application/json")))) {
      res.writeHead(403).end();
      return;
    }
    const url = new URL(req.url, "http://" + host);
    if (url.pathname.startsWith("/super-kanban/api/")) {
      await service.handle(req, res, { route: url.pathname.slice("/super-kanban/api".length), url, method: req.method });
    } else if (url.pathname === "/") {
      const language = url.searchParams.get("lang") === "en" ? "en" : "zh";
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html lang="${language}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}#root{height:100vh}</style><div id="root"></div><script src="/react.js"></script><script src="/react-dom.js"></script><script src="/host.js"></script><script src="/client.js"></script></html>`);
    } else if (assets.has(url.pathname)) {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(fs.readFileSync(assets.get(url.pathname)));
    } else {
      res.writeHead(404).end();
    }
  });
  const close = async () => {
    service.stop();
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    await closed;
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    fs.rmSync(home, { recursive: true, force: true });
  };
  try {
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    return { url: "http://127.0.0.1:" + server.address().port, close };
  } catch (error) {
    await close();
    throw error;
  }
}
