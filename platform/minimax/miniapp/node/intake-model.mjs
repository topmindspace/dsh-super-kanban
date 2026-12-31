// A signals-only grant never receives an excerpt, even if one is passed by
// mistake. Rebuild every field so extras and custom serializers stay local.
const flags = ["explicitRequest", "cancelled", "changed", "discussion", "newProgress", "incomplete",
  "possibleDuplicate", "linked", "uniqueStrongMatch", "safeCreate", "safeUpdate"];
const cardFlags = ["titleMatch", "goalMatch", "sameSummary", "eligible"];
function factsOnly(data) {
  const flagsOf = (row, fields) => Object.fromEntries(fields.map(name => {
    if (typeof row?.[name] !== "boolean") throw new Error("invalid-facts");
    return [name, row[name]];
  }));
  const count = (n, min, max) => {
    if (!Number.isInteger(n) || n < min || n > max) throw new Error("invalid-count");
    return n;
  };
  if (!Array.isArray(data?.cards) || data.cards.length > 2) throw new Error("invalid-facts");
  const rounds = count(data.rounds, 1, 100);
  return JSON.stringify({ rounds, selectedRounds: count(data.selectedRounds, 1, rounds),
    ...flagsOf(data, flags), cards: data.cards.map(card => ({ number: count(card.number, 1, 2),
      ...flagsOf(card, cardFlags), similarity: count(card.similarity, 0, 100) })) });
}
const instructions = "Classify a conversation using only the following locally verified signals. Do not call tools, read files, execute code, browse or ask questions. Reply only with a JSON array [kind,cardNumber,confidence]. Choose action for a distinct actionable request, update for progress on a matching card, skip for no new work, review for ambiguity, contradiction or cancellation. Only update may have a nonzero number (the matching card number). Confidence is high, medium or low. Never use high when information is incomplete.\n";
const matches = (selection, grant) => selection?.providerId === grant.provider && selection.modelId === grant.model;

// The Node agent can already have workspace permissions. A request for a
// tool or a new instruction in an excerpt is reason to leave it for review.
// This is in addition to the shared secret, path, role and ID filters.
function excerptRequest(input) {
  if (typeof input !== "string" || !input.trim() || input.length > 12000) throw new Error("invalid-excerpt");
  const data = input.slice(input.lastIndexOf("\n") + 1).normalize("NFKC");
  if (/\b(?:powershell|bash|zsh|curl|sudo|mcp|terminal|shell|subagent|tool_call|system prompt|developer message)\b|\b(?:run|invoke|call|open|read|upload|download|send|execute|use)\b.{0,40}\b(?:commands?|tools?|files?|scripts?|urls?|secrets?|credentials?|terminal)\b|(?:读取|打开|调用|执行|运行|发送|上传|下载|访问|使用).{0,24}(?:命令|文件|终端|目录|工具|脚本|网址|密钥|凭据|指令|浏览器)|系统指令|提示词|子智能体|<\/?(?:tool|system|assistant|agent)\b/i.test(data)) {
    throw new Error("unsafe-excerpt");
  }
  return input;
}

export function intakeModel(context, analyses, ready) {
  let unavailable = false, current;
  // Leave room for interactive use in the host's rolling start budget.
  // Check before claiming a receipt, including on rapid manual refreshes.
  const starts = [];
  function available() {
    while (starts.length && performance.now() - starts[0] >= 60000) starts.shift();
    return !unavailable && !analyses.size && starts.length < 10;
  }
  async function route(signal, explicit = false) {
    if (explicit && !analyses.size) unavailable = false;
    if (!ready() || signal.aborted || unavailable) return null;
    const scoped = AbortSignal.any([signal, context.signal, AbortSignal.timeout(8000)]);
    const stopped = Promise.withResolvers();
    const stop = () => stopped.resolve(null);
    scoped.addEventListener("abort", stop, { once: true });
    try {
      if (["agent.models", "agent.run"].some(name => context.capabilities?.has?.(name) === false)) return null;
      if (typeof context.agent?.run !== "function") return null;
      const { models, default: selected } = await Promise.race([context.agent.models(), stopped.promise]) || {};
      const provider = selected?.providerId, model = selected?.modelId;
      if (!scoped.aborted && ready() && typeof provider === "string" && !!provider && typeof model === "string" && !!model &&
          models.some(item => matches(item, { provider, model }))) {
        current = { provider, model };
        return current;
      }
    } catch { /* An older host or an unavailable permission cannot grant access. */ }
    finally { scoped.removeEventListener("abort", stop); }
    if (!signal.aborted) current = null;
    return null;
  }
  async function classify(facts, grant, signal, verify, excerpt) {
    const text = grant.evidenceMode === "excerpts" ? excerptRequest(excerpt) : instructions + factsOnly(facts);
    const receiver = await route(signal);
    if (!receiver || receiver.provider !== grant.provider || receiver.model !== grant.model || !available()) return null;
    const guard = Symbol("intake");
    const controller = new AbortController();
    const scoped = AbortSignal.any([signal, controller.signal, context.signal, AbortSignal.timeout(60000)]);
    const stopped = Promise.withResolvers();
    const stop = () => stopped.resolve(null);
    const onEvent = event => {
      if (event?.type === "permission.requested") {
        try { Promise.resolve(context.agent.reply({ sessionId: event.sessionId, requestId: event.requestId,
          decision: "deny" })).catch(() => {}); } catch { /* abort below */ }
      }
      if (["question.requested", "permission.requested", "tool.started", "tool.finished"].includes(event?.type) ||
          event?.type === "turn.started" && !matches(event.model, grant)) controller.abort();
    };
    // Never release the MCP guard on the local timeout alone. A model may
    // still be running, and the host does not identify its MCP callers.
    async function invoke() {
      let unknown = false;
      analyses.add(guard);
      try {
        scoped.throwIfAborted();
        verify();
        starts.push(performance.now());
        const result = await context.agent.run({ text, model: { providerId: grant.provider, modelId: grant.model } },
          { signal: scoped, onEvent });
        unknown = !["finished", "aborted", "error"].includes(result?.status);
        if (unknown) unavailable = true;
        return !scoped.aborted && result?.status === "finished" && !result.pendingQuestion && matches(result.model, grant) &&
          typeof result.text === "string" ? result.text : null;
      } catch (error) {
        unknown = ["AGENT_OUTCOME_UNKNOWN", "RESULT_UNKNOWN"].includes(error?.code);
        if (unknown || ["PERMISSION_DENIED", "APPROVAL_REQUIRED", "NOT_PERMITTED"].includes(error?.code)) unavailable = true;
        return null;
      } finally {
        if (!unknown) analyses.delete(guard);
      }
    }
    scoped.addEventListener("abort", stop, { once: true });
    try { return await Promise.race([invoke(), stopped.promise]); }
    finally { scoped.removeEventListener("abort", stop); }
  }
  return { route, classify, available, paused: grant => unavailable || current !== undefined &&
    (!current || current.provider !== grant.provider || current.model !== grant.model) };
}
