// Stateless Streamable HTTP. The host supplies transport authentication,
// not an end-user identity. Only boardTool checks the current UI grant.
import plugin from "../../.minimax-plugin/plugin.json" with { type: "json" };
import { BOARD_TOOLS } from "./server/board-tools.mjs";
import { json, readBody } from "./server/http.mjs";

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const tools = BOARD_TOOLS.filter(tool => tool.name === "kanban_search" || tool.name === "kanban_create")
  .map(tool => ({ ...tool, description: `「${plugin.displayName}」是轻应用名。只提到看板或应用时省略 project，使用已授权范围。 ${tool.description}` }));
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

export async function handleBoardMcp(req, res, getService, signal, analyses) {
  if (req.method !== "POST") return res.writeHead(405, { Allow: "POST" }).end();
  if (!/^application\/json(?:\s*;|\s*$)/i.test(req.headers["content-type"] || "")) return res.writeHead(415).end();
  const version = req.headers["mcp-protocol-version"];
  if (version !== undefined && !VERSIONS.includes(version)) return res.writeHead(400).end();
  const duringAnalysis = analyses.size > 0;

  let request, id = null;
  const error = (code, message, status = 200) => json(res, status, { jsonrpc: "2.0", id, error: { code, message } });
  const reply = result => json(res, 200, { jsonrpc: "2.0", id, result });
  try {
    request = await readBody(req, { limit: 16 * 1024, keepSocketOnLimit: true });
  } catch (cause) {
    if (cause.message === "request-too-large") return error(-32600, "Request too large", 413);
    return error(-32700, "Parse error", 400);
  }
  if (request?.jsonrpc !== "2.0" || typeof request.method !== "string") return error(-32600, "Invalid request", 400);
  const { method, params = {} } = request;
  if (request.id === undefined && method.startsWith("notifications/")) return res.writeHead(202).end();
  if (typeof request.id !== "string" && !Number.isSafeInteger(request.id)) return error(-32600, "Invalid request", 400);
  id = request.id;
  if (!record(params)) return error(-32602, "Invalid params");
  if (method === "initialize") {
    if (typeof params.protocolVersion !== "string") return error(-32602, "Missing protocol version");
    return reply({
      protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: { name: plugin.name, version: plugin.version },
    });
  }
  if (method === "ping") return reply({});
  if (method === "tools/list") return reply({ tools });
  if (method !== "tools/call") return error(-32601, "Method not found");

  const { name, arguments: args = {} } = params;
  if (!record(args) || !tools.some(tool => tool.name === name)) return error(-32602, "Invalid tool or arguments");
  try {
    // The shared tools validate argument fields and check permissions.
    // JSON-RPC ids only correlate responses, never card creations.
    signal.throwIfAborted();
    const result = duringAnalysis || analyses.size ? { ok: false, error: "analysis-in-progress",
      message: "看板正在分析，请稍后再试。如果分析已结束，请重启轻应用。 Board analysis in progress. Retry later or restart the Mini App if analysis has ended." }
      : await getService().boardTool(name, args, { signal });
    return reply({ content: [{ type: "text", text: JSON.stringify(result) }], isError: !result.ok });
  } catch {
    return error(-32603, "Board unavailable");
  }
}
