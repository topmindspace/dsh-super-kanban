// Captured references are unverified text. Never pass them to stat, file
// previews, session lookup or native file handlers. The task owns the receipt.
import { badRequest, conflict, validSessionId } from "./http.mjs";
import { NOTES_LIMIT } from "./projects.mjs";
import { createSessionInsights } from "./session-insights.mjs";
import { createHash } from "node:crypto";
import { t } from "./i18n.mjs";
import { CAPTURE_LINK_LIMIT, captureLinks, sessionStepChoices } from "./session-plan.mjs";
import { isUserSubtask, MANUAL_SUBTASK_LIMIT } from "./store.mjs";

// The activity time is a read watermark. It cannot distinguish two writes in
// the same millisecond or a replaced log. Keep the additional revision off disk.
export function inboxVersion(meta, stamp) {
  if (!meta?.sigKey || !meta.file) return null;
  return createHash("sha256").update(JSON.stringify([meta.id, meta.file, meta.sigKey, stamp || 0])).digest("hex");
}

export function assertInboxVersion(input, meta) {
  const stamp = input.inboxStamp;
  if (stamp != null && (!Number.isSafeInteger(stamp) || stamp <= 0)) throw badRequest("invalid-inbox-stamp");
  // Clients predating review versions only supplied a clock. Do not invent a
  // receipt if neither a clock nor a decoded log revision is available.
  const observed = meta?.lastActivityAt || meta?.sig?.mtimeMs;
  const current = Object.hasOwn(input, "inboxVersion")
    ? !!input.inboxVersion && inboxVersion(meta, stamp) === input.inboxVersion
    : !!stamp && !!observed && Math.floor(observed) <= stamp;
  if (!current) throw Object.assign(new Error(t("会话已有变化，请核对最新回复。")), { code: "revision-conflict" });
}

const { reviewAdditions, stepKey } = createSessionInsights(t);

// Only a reviewed append is allowed. Never take a replacement card, session
// links or read watermarks from the caller. Check before discovery and again
// under the board write lease, including ownership by a different card.
export function reviewedProgress(state, task, payload, boardId, standalone) {
  const changed = () => conflict(t("任务或关联已变化。请关闭并重新核对。"));
  const invalid = () => badRequest(t("请检查提交的内容后重试。"));
  const exact = (row, fields) => row && typeof row === "object" && !Array.isArray(row) &&
    Object.keys(row).length === fields.length && fields.every(key => Object.hasOwn(row, key));
  const { sources, addition, projectId, workspaceId } = payload;
  if (!exact(payload, ["id", "boardId", "expectedCreatedAt", "expectedUpdatedAt", "projectId", "workspaceId",
      "expectedProjectUpdatedAt", "sources", "addition"]) ||
      !Array.isArray(sources) || !sources.length || sources.length > 10 ||
      typeof addition !== "string" || !addition.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(addition)) throw invalid();
  const project = projectId && state.projects.find(row => row.id === projectId);
  if (payload.boardId !== boardId || !task.createdAt || task.createdAt !== payload.expectedCreatedAt ||
      !task.updatedAt || task.updatedAt !== payload.expectedUpdatedAt || task.archived || task.status === "done" ||
      task.scopeProposal || task.lockedFields?.includes("notes") || (task.projectId || "") !== projectId ||
      (task.workspaceId || "") !== workspaceId || (projectId && (!project?.updatedAt || project.archived)) ||
      (project?.updatedAt || "") !== payload.expectedProjectUpdatedAt) throw changed();
  const ids = new Set();
  for (const source of sources) {
    if (!exact(source, standalone ? ["captureKey", "captureStamp"] : ["sessionId", "inboxStamp", "inboxVersion"])) throw invalid();
    const key = standalone ? source.captureKey : source.sessionId;
    const stamp = standalone ? source.captureStamp : source.inboxStamp;
    if (ids.has(key) || !Number.isSafeInteger(stamp) || stamp <= 0 || (!standalone && !validSessionId(key))) throw invalid();
    ids.add(key);
    if (standalone) {
      const link = captureLinks(task).find(row => row.key === key);
      if (!link || link.stamp > stamp) throw changed();
      assertCaptureOwner(state.tasks, captureFields(source, true, task), task);
    } else {
      if (!task.sessions?.some(link => link.id === key) || state.tasks.some(other => other !== task &&
          (other.primarySessionId === key || other.sessions?.some(link => link.id === key)))) throw changed();
      captureFields(source, false, task);
    }
  }
  const notes = (task.notes ? task.notes + "\n\n" : "") + addition.trim();
  if (notes.length > NOTES_LIMIT) throw badRequest(t("追加后超出备注上限 {0} 个字符，请精简进展。", [notes.length - NOTES_LIMIT]));
  const recorded = new Set([...(task.nextSteps || []), ...(task.subtasks || []).map(item => item.text),
    ...(task.reportedFiles || [])].map(stepKey));
  if (reviewAdditions(task, addition, []).skipped || addition.split(/\r?\n/).some(line => recorded.has(stepKey(line)))) {
    throw conflict(t("任务已有变化，请重新查看建议。"));
  }
  return notes;
}

export function captureFields(input, standalone, task) {
  const result = {};
  // Writes describe one reviewed association, never a replacement collection.
  if (Object.hasOwn(input, "captureLinks")) throw badRequest("invalid-capture");
  // Unlink is a separate, explicitly reviewed patch. It is never accepted
  // on creation or as part of an import, rebind or ordinary edit.
  if (Object.hasOwn(input, "unlinkCapture")) {
    if (!standalone || !task || Object.keys(input).length !== 1 ||
        typeof input.unlinkCapture !== "string" || !/^[0-9a-f]{64}$/.test(input.unlinkCapture)) {
      throw badRequest("invalid-capture");
    }
    if (!captureLinks(task).some(link => link.key === input.unlinkCapture)) throw conflict(t("任务或关联已变化。请关闭并重新核对。"));
    return { unlinkCapture: input.unlinkCapture };
  }
  if (Object.hasOwn(input, "captureKey") || Object.hasOwn(input, "captureStamp")) {
    if (!standalone || typeof input.captureKey !== "string" || !/^[0-9a-f]{64}$/.test(input.captureKey) ||
        !Number.isSafeInteger(input.captureStamp) || input.captureStamp < 0) throw badRequest("invalid-capture");
    result.captureKey = input.captureKey;
    result.captureStamp = input.captureStamp;
  }
  if (Object.hasOwn(input, "appendCapture")) {
    if (!result.captureKey || input.appendCapture !== true || !task?.captureKey || input.status === "done") {
      throw badRequest("invalid-capture");
    }
    result.appendCapture = true;
  }
  // A manual edit must not acknowledge activity from another DSH thread.
  // Store only the reviewed host timestamp, on the matching session link.
  if (Object.hasOwn(input, "inboxVersion") && (standalone || typeof input.sessionId !== "string" ||
      !input.sessionId || typeof input.inboxVersion !== "string" || !/^[0-9a-f]{64}$/.test(input.inboxVersion))) {
    throw badRequest("invalid-inbox-version");
  }
  if (Object.hasOwn(input, "inboxStamp")) {
    const link = task?.sessions?.find(item => item.id === input.sessionId);
    if (standalone || !Number.isSafeInteger(input.inboxStamp) || input.inboxStamp <= 0 ||
        typeof input.sessionId !== "string" || !input.sessionId || (task && (!link || task.archived || task.status === "done"))) {
      throw badRequest("invalid-inbox-stamp");
    }
    if (input.inboxStamp < (link?.inboxStamp || 0)) throw conflict(t("任务已有变化，请重新查看建议。"));
    result.inboxStamp = input.inboxStamp;
  }
  if (Object.hasOwn(input, "captureReview")) {
    if (!result.captureKey || typeof input.captureReview !== "boolean" || input.status === "done") {
      throw badRequest("invalid-capture");
    }
    result.captureReview = input.captureReview;
  }
  if (Object.hasOwn(input, "reviewedSteps")) {
    const steps = input.reviewedSteps;
    const bound = standalone ? result.captureKey : task ?
      task.sessions?.some(item => item.id === input.sessionId) || task.primarySessionId === input.sessionId : input.sessionId;
    if (!bound || (!standalone && (typeof input.sessionId !== "string" || !input.sessionId)) ||
        input.status === "done" || task?.archived || task?.status === "done" ||
        !Array.isArray(steps) || !steps.length || steps.length > 5 ||
        !steps.every(text => typeof text === "string" && text.length <= 60)) throw badRequest("invalid-reviewed-steps");
    const existing = task?.subtasks || [];
    const choices = sessionStepChoices(steps, existing);
    if (choices.length !== steps.length || choices.some(choice => choice.reason)) {
      throw conflict(t("任务已有变化，请重新查看建议。"));
    }
    if (existing.filter(isUserSubtask).length + steps.length > MANUAL_SUBTASK_LIMIT) {
      throw badRequest(t("手动子任务已达 {0} 项上限", [MANUAL_SUBTASK_LIMIT]));
    }
    result.reviewedSteps = choices.map(choice => choice.text);
  }
  if (Object.hasOwn(input, "reportedFiles")) {
    const refs = input.reportedFiles;
    if (!Array.isArray(refs) || refs.length > 24 || !refs.every(ref => typeof ref === "string" &&
        ref.trim() && ref.length <= 512 && !/[\u0000-\u001f\u007f]/.test(ref))) throw badRequest("invalid-file-reference");
    result.reportedFiles = [...new Set(refs.map(ref => ref.trim()))];
  }
  return result;
}

export function setCaptureLinks(task, links) {
  if (links.length > CAPTURE_LINK_LIMIT) throw badRequest(t("关联会话已达上限"));
  if (new Set(links.map(link => link.key)).size !== links.length) throw conflict(t("任务或关联已变化。请关闭并重新核对。"));
  if (links.length > 1) task.captureLinks = links.slice(1).map(({ key, stamp }) => ({ key, stamp }));
  else delete task.captureLinks;
  if (links.length) {
    task.captureKey = links[0].key;
    task.captureStamp = links[0].stamp;
  } else {
    delete task.captureKey;
    delete task.captureStamp;
    if (task.attention === "acceptance") task.attention = null;
  }
}

// While a merge is active every original conversation must still have the
// reviewed owner and timestamp. Legacy merges sometimes left source-only
// single links in recovery. No such exception applies to a multi-link card.
export function mergedCapturesMatch(current, target, source) {
  const live = captureLinks(current), original = captureLinks(target), incoming = captureLinks(source);
  const matches = links => live.length === links.length &&
    links.every(({ key, stamp }, i) => live[i].key === key && live[i].stamp === stamp);
  return matches([...original, ...incoming]) ||
    (original.length <= 1 && incoming.length === 1 && matches(original));
}

// captureReview is an instruction for this proposal only. Keep one persisted
// signal so normal acceptance and manual moves cannot leave a stale flag.
export function applyCaptureFields(task, fields, sessionId) {
  if (fields.unlinkCapture) {
    setCaptureLinks(task, captureLinks(task).filter(link => link.key !== fields.unlinkCapture));
    return;
  }
  const { captureReview, reviewedSteps, inboxStamp, captureKey, captureStamp, appendCapture, ...stored } = fields;
  if (captureKey) {
    const links = captureLinks(task), index = links.findIndex(link => link.key === captureKey);
    links[index < 0 ? links.length : index] = { key: captureKey, stamp: captureStamp };
    setCaptureLinks(task, links);
  }
  if (inboxStamp) {
    const link = task.sessions?.find(item => item.id === sessionId);
    if (!link) throw badRequest("invalid-inbox-stamp");
    link.inboxStamp = inboxStamp;
  }
  Object.assign(task, stored);
  if (captureReview === true) task.attention = "acceptance";
  else if (captureReview === false && task.attention === "acceptance") task.attention = null;
}

export function assertCaptureOwner(tasks, fields, task) {
  if (!fields.captureKey) return;
  const requested = new Set(captureLinks(fields).map(link => link.key));
  if (tasks.some(other => other !== task && captureLinks(other).some(link => requested.has(link.key)))) {
    throw conflict(t("当前会话已有关联任务。请打开原卡，或切到全部会话后新建独立任务。"));
  }
  const known = captureLinks(task).find(link => link.key === fields.captureKey);
  if (task && ((!!fields.appendCapture !== !!(task.captureKey && !known)) || known?.stamp > fields.captureStamp ||
      task.archived || task.status === "done")) throw conflict(t("任务已有变化，请重新查看建议。"));
}
