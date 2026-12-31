// A Mini App agent can have tools. Never hand an unattended agent a
// transcript, model-authored summary, card text, path or user-controlled key.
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
  return JSON.stringify({ rounds: count(data.rounds, 1, 100), selectedRounds: count(data.selectedRounds, 1, 4),
    ...flagsOf(data, flags), cards: data.cards.map(card => ({ number: count(card.number, 1, 2),
      ...flagsOf(card, cardFlags), similarity: count(card.similarity, 0, 100) })) });
}
const instructions = "Classify a conversation using only the following locally verified signals. Do not call tools, read files, execute code, browse or ask questions. Reply only with a JSON array [kind,cardNumber,confidence]. Choose action for a distinct actionable request, update for progress on a matching card, skip for no new work, review for ambiguity, contradiction or cancellation. Only update may have a nonzero number (the matching card number). Confidence is high, medium or low. Never use high when information is incomplete.\n";
const matches = (selection, grant) => selection?.providerId === grant.provider && selection.modelId === grant.model;
export function intakeModel(context, analyses, ready) {
  let unavailable = false, current;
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
  async function classify(facts, grant, signal, verify) {
    const text = instructions + factsOnly(facts);
    const receiver = await route(signal);
    if (!receiver || receiver.provider !== grant.provider || receiver.model !== grant.model || analyses.size) return null;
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
      if (["question.requested", "permission.requested", "tool.started"].includes(event?.type) ||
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
        const result = await context.agent.run({ text, model: { providerId: grant.provider, modelId: grant.model } },
          { signal: scoped, onEvent });
        unknown = !["finished", "aborted", "error"].includes(result?.status);
        if (unknown) unavailable = true;
        return !scoped.aborted && result?.status === "finished" && matches(result.model, grant) &&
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
  return { route, classify, paused: grant => unavailable || current !== undefined &&
    (!current || current.provider !== grant.provider || current.model !== grant.model) };
}
