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
  if (task.status === "blocked" || issue) return { label: t("待处理问题"), text: issue?.text || task.nextSteps?.[0], rank: 1 };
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
