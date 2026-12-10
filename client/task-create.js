// Each form/column/turn owns one in-memory draft intent, never a global
// title key. Only the UUID and a digest are persisted, not another draft.
function manualCardKey(draft) {
  // A column draft promoted into the full form gains empty defaults. These
  // do not make it a different intention.
  return JSON.stringify([draft.title, draft.goal || "", draft.acceptanceCriteria || "", draft.status || "backlog",
    draft.priority || "P2", draft.progress ?? null, draft.tags || [], draft.workspaceId || null,
    draft.sessionId || null, draft.projectId || null, draft.dueDate || null, draft.notes || ""]);
}

function createManualCard(slot, draft, board) {
  const key = manualCardKey(draft);
  const supported = board?.capabilities?.taskCreateReceipts === true;
  let intent = slot.current;
  if (!intent || intent.key !== key) {
    intent = { key, id: supported ? newCreationIntentId() : null, baseline: board?.storage?.savedAt ?? null };
    slot.current = intent;
  }
  if (intent.pending) return intent.pending;
  if (intent.blocked || (intent.uncertain && (!intent.id || !supported))) {
    throw new Error(t("无法确认原创建请求，请先返回看板核对。"));
  }
  const payload = { ...draft, ...(intent.id ? { requestId: intent.id } : {}),
    ...(intent.uncertain ? { ifMissingAt: intent.baseline } : {}) };
  const send = async () => {
    try {
      const result = await command("task.create", payload);
      if (!result?.data?.id) throw new Error();
      if (intent.id && result.data.id !== "t_" + intent.id) {
        intent.blocked = true;
        throw new Error();
      }
      if (slot.current === intent) slot.current = null;
      return result;
    } catch (error) {
      // These responses reject this attempt before a card is saved. A rejected
      // retry cannot prove that the original request never committed.
      if (["invalid-input", "busy", "storage-unavailable", "storage-conflict", "storage-busy", "not-found",
        "session-read-unavailable", "session-read-busy"].includes(error?.code)) {
        if (!intent.uncertain && slot.current === intent) slot.current = null;
        throw error;
      }
      if (!intent.id || error?.code === "revision-conflict") intent.blocked = true;
      intent.uncertain = true;
      throw new Error(intent.blocked ? t("无法确认原创建请求，请先返回看板核对。") :
        t("未收到创建确认。请用原草稿重试，不会重复建卡。"));
    } finally { intent.pending = null; }
  };
  intent.pending = send();
  return intent.pending;
}
