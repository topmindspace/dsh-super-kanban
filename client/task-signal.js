function taskSignal(task, index, now) {
  if (task.archived) return null;
  const pending = task.pendingSessions || [];
  if (pending.length === 1) return { label: pending[0].label, text: pending[0].title, rank: 0 };
  if (pending.length > 1) return { label: t("{0} 个会话待处理", [pending.length]), rank: 0 };
  if (task.writeOverlap) return { label: t("可能同时修改"), text: task.writeOverlap.path, rank: 1 };
  const running = task.runningSessions ?? Number(Boolean(task.sessionContext?.isLive));
  const revised = task.needsAcceptanceReview === true && !running && !taskRunningLabel(task)
    ? { kind: "acceptance", label: t("待重新验收"), text: t("验收条件已变更，需重新验收。"), rank: 2 } : null;
  if (task.status === "done") return revised;
  const dependency = task.relations?.find((link) => link.type === "depends_on" && index.get(link.taskId)?.status !== "done");
  if (dependency) return { label: t("等待依赖"), text: index.get(dependency.taskId)?.title || t("关联任务不可用"), taskId: dependency.taskId, rank: 1 };
  const issue = task.issues?.find((item) => item.severity === "high") || task.issues?.[0];
  if (!task.sessionContext?.isLive && task.sessionContext?.lastTurnEnd === "error") {
    const sessionId = task.sessionContext.sessionId || task.primarySessionId;
    const failure = task.issues?.find((item) => item.sessionId === sessionId) || (issue?.sessionId ? null : issue);
    return { label: t("执行失败"), text: failure?.text || task.ai?.reason, sessionId, rank: 1 };
  }
  if (task.status === "blocked" || issue) return { kind: issue ? "issue" : "blocked", label: t("待处理问题"), text: issue?.text || task.nextSteps?.[0], rank: 1 };
  if (revised) return revised;
  if (!running && ["review", "acceptance"].includes(task.attention)) {
    const delivery = primaryArtifactOf(artifactsOf(task));
    const deliverable = delivery?.kind === "deliverable" ? delivery : null;
    const ready = deliverable || task.attention === "acceptance";
    return { kind: ready ? "acceptance" : "review", label: ready ? t("待验收") : ATTENTION_LABELS.review, text: deliverable?.name || task.ai?.reason, rank: 2 };
  }
  if (!running && Object.hasOwn(ATTENTION_LABELS, task.attention)) {
    return { label: ATTENTION_LABELS[task.attention], text: task.nextSteps?.[0] || task.ai?.reason, rank: task.attention === "waiting_user" ? 1 : 2 };
  }
  const today = localDateKey(now);
  if (task.dueDate && task.dueDate <= today) {
    return { kind: "due", label: task.dueDate < today ? t("已逾期") : t("今天到期"), text: task.dueDate, rank: 2 };
  }
  if (!running && task.status === "in_progress" && task.lastActivityAt > 0 && now - task.lastActivityAt > 7 * 86400000) {
    return { label: t("久未更新"), text: task.nextSteps?.[0], rank: 3 };
  }
  return null;
}


// A board card and a list row must report the same evidence. A fresh turn can have
// its own numeric estimate, but the previous turn's checklist cannot stand in for it.
function taskOverviewProgress(task, items = subtasksOf(task)) {
  if (statusOf(task) === "done") return null;
  const number = pct(task.progress);
  if (items.length && !hasPendingSessionTurn(task) && !(number !== null && task.lockedFields?.includes("progress"))) {
    const done = items.filter(item => item.done).length;
    return { value: Math.round(100 * done / items.length), label: t("子任务 {0}/{1}", [done, items.length]), checklist: true };
  }
  return number === null ? null : { value: number, label: taskProgressLabel(task), checklist: false };
}

// Manual Done and Accept share a backend completion basis. Only the most recent
// status transition can certify the current result; later notes/edits do not supersede it.
function manualCompletionInfo(task) {
  if (!isAccepted(task)) return null;
  const history = Array.isArray(task.history) ? task.history : [];
  let verified = false;
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i];
    if (entry?.kind !== "status") continue;
    // Old DSH histories used the same localized receipt notes as the timeline.
    verified = entry.to === "done" && entry.by === "user" &&
      (entry.action === "accept" || (!entry.action && ["确认验收", "Accept"].includes(entry.note)));
    break;
  }
  return { verified, label: verified ? t("已人工验收") : t("手动标记完成") };
}

// A reading cue on the card, not an attention-queue entry or permission to accept.
// Historical imports and records with no completion evidence don't claim a new delivery.
function sessionCompletionLabel(task) {
  if (task.status !== "done" || task.needsAcceptanceReview || isAccepted(task)) return "";
  return ["session_goal", "session_todos"].includes(task.completionBasis) ? t("会话已完成，未经人工验收") : "";
}
