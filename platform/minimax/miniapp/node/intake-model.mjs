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
  let denied = false, unsettled = false, current, changed;
  const manualRuns = new Map();
  const unknownOutcome = () => unsettled || [...manualRuns.values()].includes(null);
  const pauseReason = () => unknownOutcome() ? "outcome-unknown" : denied || current === null ? "model-unavailable" : null;
  function status(update) {
    const before = pauseReason(), prior = current;
    update();
    if (before !== pauseReason() || prior?.provider !== current?.provider || prior?.model !== current?.model) changed?.();
  }
  // A closed tab may never report the outcome. After the interactive wait
  // ends, tell every window why tools are paused. Time alone cannot release
  // the guard. Only a completion for this exact request can do so.
  function manual(id, running) {
    if (!running) {
      clearTimeout(manualRuns.get(id));
      analyses.delete(id);
      status(() => manualRuns.delete(id));
    } else if (!manualRuns.has(id)) {
      analyses.add(id);
      const timer = setTimeout(() => {
        if (manualRuns.get(id) === timer) status(() => manualRuns.set(id, null));
      }, 90_000);
      timer.unref?.();
      manualRuns.set(id, timer);
    }
  }
  function dispose() {
    for (const timer of manualRuns.values()) clearTimeout(timer);
    manualRuns.clear();
    changed = null;
  }
  // Leave room for interactive use in the host's rolling start budget.
  // Check before claiming a receipt, including on rapid manual refreshes.
  const starts = [];
  function available() {
    while (starts.length && performance.now() - starts[0] >= 60000) starts.shift();
    return !denied && !analyses.size && starts.length < 10;
  }
  async function route(signal, explicit = false) {
    if (!ready() || signal.aborted || unknownOutcome() || (denied && (!explicit || analyses.size))) return null;
    const scoped = AbortSignal.any([signal, context.signal, AbortSignal.timeout(8000)]);
    const stopped = Promise.withResolvers();
    const stop = () => stopped.resolve(null);
    scoped.addEventListener("abort", stop, { once: true });
    try {
      if (["models", "run"].some(key => typeof context.agent?.[key] !== "function" ||
          context.capabilities?.has?.("agent." + key) === false)) {
        status(() => { current = null; });
        return null;
      }
      const { models, default: selected } = await Promise.race([context.agent.models(), stopped.promise]) || {};
      const provider = selected?.providerId, model = selected?.modelId;
      if (!scoped.aborted && ready() && typeof provider === "string" && !!provider && typeof model === "string" && !!model &&
          models.some(item => matches(item, { provider, model }))) {
        status(() => { current = { provider, model }; if (explicit) denied = false; });
        return current;
      }
    } catch { /* An older host or an unavailable permission cannot grant access. */ }
    finally { scoped.removeEventListener("abort", stop); }
    if (!signal.aborted) status(() => { current = null; });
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
    const stop = () => {
      if (analyses.has(guard)) status(() => { unsettled = true; });
      stopped.resolve(null);
    };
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
        return !scoped.aborted && result?.status === "finished" && !result.pendingQuestion && matches(result.model, grant) &&
          typeof result.text === "string" ? result.text : null;
      } catch (error) {
        unknown = ["AGENT_OUTCOME_UNKNOWN", "RESULT_UNKNOWN"].includes(error?.code);
        if (["PERMISSION_DENIED", "APPROVAL_REQUIRED", "NOT_PERMITTED"].includes(error?.code)) {
          status(() => { denied = true; });
        }
        return null;
      } finally {
        if (!unknown) analyses.delete(guard);
        status(() => { unsettled = unknown; });
      }
    }
    scoped.addEventListener("abort", stop, { once: true });
    try { return await Promise.race([invoke(), stopped.promise]); }
    finally { scoped.removeEventListener("abort", stop); }
  }
  return { route, classify, manual, dispose, available, pauseReason, onChange(fn) { changed = fn; },
    paused: grant => !!pauseReason() || current !== undefined &&
    (!current || current.provider !== grant.provider || current.model !== grant.model) };
}
