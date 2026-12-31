/**
 * Super Kanban — host half entry.
 *
 * Keeps the cordis wiring thin: mounts the plugin's HTTP surface on the DSH web
 * server and hands every request to the kanban service (server/service.mjs),
 * which owns session scanning, AI analysis, storage and the board state.
 */
import { createKanbanService } from "./server/service.mjs";
import { BOARD_TOOLS } from "./server/board-tools.mjs";
import { validSessionId } from "./server/http.mjs";
import { ownerAdmission, unauthorizedMessage } from "./server/auth.mjs";
import { runWithLanguage } from "./server/i18n.mjs";
import { localeFromRequest, localeFromSnapshot } from "./server/locale.mjs";

export const name = "super-kanban";

const API_PREFIX = "/super-kanban/api";

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

/** Write a small JSON error without ever throwing into the DSH web server. */
function sendJson(res, status, body) {
  try {
    if (res.headersSent) {
      res.end();
      return;
    }
    res.writeHead(status, JSON_HEADERS);
    res.end(JSON.stringify(body));
  } catch {
    /* socket already closed */
  }
}

export function apply(ctx) {
  // Check the capabilities we actually need before starting any workers.
  if (typeof ctx?.effect !== "function" || typeof ctx?.inject !== "function") {
    throw new Error("[super-kanban] DSH plugin API requires effect and inject");
  }
  const service = createKanbanService({ ctx });

  ctx.effect(() => {
    const dispose = service.start?.();
    return () => {
      dispose?.();
      service.stop();
    };
  }, "super-kanban: service lifetime");

  // Optional host capability. Cordis owns the registration lifetime. Use
  // plain JSON schemas so the plugin needs no second copy of the host SDK.
  ctx.inject(["tools"], toolCtx => {
    if (typeof toolCtx?.tools?.register !== "function" || typeof toolCtx.effect !== "function") return;
    const register = ({ name, description, inputSchema }) => toolCtx.tools.register({
      name, description, parameters: structuredClone(inputSchema),
      output: { schema: { type: "string" }, render: (_args, text) => [{ type: "text", text }] },
      isConcurrencySafe: () => name === "kanban_search",
      async execute(args, exec) {
        const sessionId = exec?.agent?.id;
        if (!validSessionId(sessionId)) return JSON.stringify({ ok: false, error: "session-required" });
        return JSON.stringify(await service.boardTool(name, args, { signal: exec.signal, sessionId, callId: exec.callId }));
      },
    });
    try {
      BOARD_TOOLS.forEach(register);
      service.setToolsAvailable(true);
      toolCtx.effect(() => () => service.setToolsAvailable(false), "super-kanban: chat access");
    } catch {
      service.setToolsAvailable(false);
      ctx.logger?.warn?.("[super-kanban] chat tools unavailable");
    }
  });

  ctx.inject(["connection", "webServer"], (webCtx) => {
    if (typeof webCtx?.webServer?.register !== "function" || typeof webCtx.effect !== "function") {
      ctx.logger?.warn?.("[super-kanban] API unavailable: DSH requires webServer.register and effect");
      return;
    }
    webCtx.effect(
      () =>
        webCtx.webServer.register({
          kind: "prefix",
          path: API_PREFIX,
          auth: "required",
          handler: async (req, res, peer) => {
            // Owner-only: this board reads the user's private session logs.
            // DSH >= 0.2.3 passes the admitted PeerScope as `peer`; older DSH
            // hosts invoke handler(req, res) so ownerAdmission falls back to
            // connection.admit(req).
            const admission = ownerAdmission(webCtx.connection, req, peer);
            if (!admission.ok) {
              if (admission.error) {
                ctx.logger?.warn?.("[super-kanban] admission failed");
              }
              const language = localeFromRequest(req) || localeFromSnapshot(ctx) || "zh";
              const message = runWithLanguage(language, () => unauthorizedMessage(admission.status));
              sendJson(res, admission.status, { ok: false, error: "unauthorized", message });
              return;
            }
            let url;
            try {
              url = new URL(req.url || "/", "http://localhost");
            } catch {
              sendJson(res, 400, { ok: false, error: "invalid-input", message: "invalid request URL" });
              return;
            }
            if (url.pathname !== API_PREFIX && !url.pathname.startsWith(`${API_PREFIX}/`)) {
              sendJson(res, 404, { ok: false, error: "not-found", message: "not found" });
              return;
            }
            const route = url.pathname.slice(API_PREFIX.length) || "/";
            try {
              await service.handle(req, res, { route, url, method: req.method || "GET" });
            } catch {
              ctx.logger?.warn?.("[super-kanban] request failed");
              sendJson(res, 500, { ok: false, error: "internal", message: "internal error" });
            }
          },
        }),
      "super-kanban: API routes",
    );
  });
}
