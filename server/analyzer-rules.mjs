import { t } from "./i18n.mjs";
/**
 * Super Kanban — zero-dependency rules analyzer.
 *
 * Converts a parsed DSH session into one or more task drafts (the same shape the
 * LLM analyzer returns) so the merge pipeline can treat both engines uniformly.
 * Rules are intentionally conservative: they must produce a useful board even
 * when the model is disabled, over quota, or offline.
 */
import { CASUAL_MESSAGES, clip, extractArtifacts, extractSubtasks } from "./sessions.mjs";

export const STATUSES = ["backlog", "in_progress", "blocked", "done"];
export const PRIORITIES = ["P0", "P1", "P2", "P3"];
export const SEVERITIES = ["high", "medium", "low"];
export const EVIDENCE_KINDS = ["user", "assistant", "todo", "tool", "artifact", "error", "deliverable"];

const DAY = 86_400_000;

/**
 * Inactivity window (in days) after which an ended session is treated as
 * historical backfill rather than active work awaiting immediate review.
 */
export const STALE_SESSION_DAYS = 7;

/** Chinese negative/blocking phrases used to surface issues from human feedback. */
const NEGATIVE_PATTERNS = [
  /还是不行/,
  /不对/,
  /报错/,
  /失败/,
  /错误/,
  /有问题/,
  /没生效/,
  /不生效/,
  /无法/,
  /不能用/,
  /坏了/,
  /崩了/,
  /回滚/,
  /重做/,
  /重新做/,
  /没反应/,
  /没有效果/,
  /(?<!不|没有|没)(?:缺少|缺失|缺了|缺乏)/,
  /(?<!不|没有|没)(?:遗漏|漏掉|漏了)/,
  /不一致/,
  /不对齐/,
  /\b(?:still (?:broken|fails?|failing)|doesn['’]?t work|not working|regression|rollback)\b/i,
];
const STRONG_NEGATIVE = [/还是不行/, /报错/, /失败/, /不对/, /坏了/, /崩了/, /无法/, /回滚/, /\b(?:still (?:broken|fails?|failing)|doesn['’]?t work|not working|rollback)\b/i];

function tagRules() {
  return [
  { tag: t("开发"), keywords: [/代码/, /开发/, /插件/, /修复/, /bug/i, /重构/, /脚本/, /python/i, /node/i, /typescript/i, /api/i, /前端/, /后端/, /测试/, /部署/i, /database/i] },
  { tag: t("文档整理"), keywords: [/文档/, /readme/i, /索引/, /整理/, /链接/, /路径/, /目录/, /归档/, /规范/, /说明/, /markdown/i] },
  { tag: t("视觉设计"), keywords: [/svg/i, /动画/, /截图/, /视觉/, /设计/, /图片/, /海报/, /封面/, /配色/, /ui/i, /样式/, /长图/, /排版/] },
  { tag: t("内容创作"), keywords: [/文案/, /文章/, /公众号/, /推文/, /写作/, /标题/, /故事/, /脚本创作/, /书评/, /创作/] },
  { tag: t("调研"), keywords: [/调研/, /研究/, /收集/, /搜索/, /论文/, /对比/, /分析/, /选型/] },
  { tag: t("数据处理"), keywords: [/数据/, /表格/, /csv/i, /excel/i, /统计/, /压缩/, /爬取/] },
];
}

function clamp(value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return min;
  return Math.min(max, Math.max(min, Math.round(number)));
}

function dedupeStrings(items, limit) {
  const seen = new Set();
  const result = [];
  for (const item of items) {
    const value = String(item || "").trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
    if (result.length >= limit) break;
  }
  return result;
}

/** Character-bigram Jaccard similarity — works for Chinese without tokenizers. */
export function titleSimilarity(left, right) {
  const normalize = (value) =>
    String(value || "")
      .toLowerCase()
      .replace(/[^\p{Letter}\p{Number}]+/gu, "");
  const a = normalize(left);
  const b = normalize(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if ((a.length > 6 && b.includes(a)) || (b.length > 6 && a.includes(b))) return 0.9;
  const bigrams = (text) => {
    const set = new Set();
    for (let i = 0; i < text.length - 1; i++) set.add(text.slice(i, i + 2));
    return set;
  };
  const setA = bigrams(a);
  const setB = bigrams(b);
  let overlap = 0;
  for (const gram of setA) if (setB.has(gram)) overlap += 1;
  const union = setA.size + setB.size - overlap;
  return union === 0 ? 0 : overlap / union;
}

/** Pick the first substantial instruction message as the goal source. */
function pickGoal(parsed) {
  const candidates = parsed.users
    .slice(0, 4)
    .map((message) => String(message.text || ""))
    .filter(Boolean);
  const substantial = candidates.find((text) => text.replace(/\s+/g, " ").trim().length >= 24);
  return normalizeGoal(substantial || candidates[0] || parsed.title, 80);
}

/**
 * Rule-mode goals are deliberately terse: the first sentence (or first 80
 * chars) of the initial instruction, single line, without raw prompt dumps.
 */
function normalizeGoal(text, max = 80) {
  const flat = String(text || "")
    .replace(/\r/g, " ")
    .replace(/\n+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const withoutPath = flat.replace(/^@?["']?(?:\/|~\/|[A-Za-z]:[\\/])[^\s，,。;；:：]+["']?\s*[，,。;；:：\-—]?\s*/, "");
  const sentence = withoutPath.split(/(?<=[。！？!?；;])\s*/)[0] || withoutPath;
  return clip(sentence.trim() || flat, max);
}

function deriveTags(parsed, workspaceTitle) {
  const corpus = [parsed.title, ...parsed.users.slice(0, 3).map((message) => message.text)].join("\n");
  const tags = [];
  if (workspaceTitle && workspaceTitle.length <= 12) tags.push(workspaceTitle);
  for (const rule of tagRules()) {
    if (tags.length >= 4) break;
    if (rule.keywords.some((keyword) => keyword.test(corpus))) tags.push(rule.tag);
  }
  return dedupeStrings(tags, 4);
}

function inferProgress(parsed, decision) {
  const { status, todoCounts, todoFresh } = decision;
  if (status === "done") return 100;
  return todoFresh && todoCounts.total > 0 ? Math.round((todoCounts.completed / todoCounts.total) * 100) : null;
}

/**
 * Decide status + progress from turn/todo/error signals.
 * Todo snapshots written before the latest turn started are stale by design:
 * long sessions often plan once in turn 1 and then work for hours.
 */
export function pendingUserSequence(parsed) {
  const end = parsed?.lastTurnEnd?.seq;
  if (!Number.isSafeInteger(end) || end <= 0) return 0;
  // 'users' excludes notices from tools/subagents. DSH also encodes some
  // system reminders in owner-role text; those and pure greetings are not work.
  const users = parsed.users || [];
  for (let i = users.length - 1; i >= 0; --i) {
    const { seq, text, images } = users[i];
    if (!Number.isSafeInteger(seq)) continue;
    if (seq <= end) break;
    const body = typeof text === "string" ? text.trim() : "";
    if (images || (body && !/^<system-reminder[\s>]/i.test(body) && !CASUAL_MESSAGES.test(body))) return seq;
  }
  return 0;
}

function inferStatus(parsed) {
  const lastTodo = parsed.todoSnapshots[parsed.todoSnapshots.length - 1] || null;
  const lastTurnStartSeq = parsed.turnStarts[parsed.turnStarts.length - 1]?.seq ?? 0;
  const pendingUserSeq = pendingUserSequence(parsed);
  const todoFresh = Boolean(lastTodo && lastTodo.seq > Math.max(lastTurnStartSeq, pendingUserSeq));
  const todoCounts = lastTodo
    ? lastTodo.todos.reduce(
        (counts, todo) => {
          counts.total += 1;
          if (todo.status === "completed") counts.completed += 1;
          else if (todo.status === "in_progress") counts.inProgress += 1;
          else counts.pending += 1;
          return counts;
        },
        { total: 0, completed: 0, pending: 0, inProgress: 0 },
      )
    : { total: 0, completed: 0, pending: 0, inProgress: 0 };
  const pendingTodos = todoCounts.pending + todoCounts.inProgress;
  const daysIdle = parsed.lastActivityAt > 0 ? (Date.now() - parsed.lastActivityAt) / DAY : 999;
  const lastTurnEnd = parsed.lastTurnEnd;

  let status;
  let reason;
  let attention = null;
  let completionBasis = null;
  let staleCompleted = false;
  const stale = daysIdle > STALE_SESSION_DAYS;
  const latestAssistant = parsed.assistants.at(-1);
  const latestReply = !pendingUserSeq || latestAssistant?.seq > pendingUserSeq ? latestAssistant?.text || "" : "";
  // Strip polite sign-off clauses like "如有问题请告知" so routine closings do not trigger waiting_user.
  const replyTail = latestReply
    .slice(-600)
    .replace(/(?:如(?:有|需)[^。！？!?\n]{0,18}|如果(?:你|您)?(?:有|需要|还有)[^。！？!?\n]{0,18})请(?:随时)?(?:告知|说明|联系|告诉我|反馈)/g, "")
    .replace(/\b(?:if you (?:have|need)[^.!?\n]{0,40},?\s*)?please let me know\b/gi, "");
  const requestsDecision = /(?:请(?:先)?(?:确认|选择|提供|告知|决定)|等待(?:你|用户)(?:确认|选择|回复)|(?:please|could you) (?:confirm|choose|provide|clarify))/i.test(replyTail);
  if (parsed.isLive) {
    status = "in_progress";
    reason = t("会话仍在进行中（最后一轮尚未结束）");
  } else if (pendingUserSeq) {
    // The previous turn ended *before* the user's latest substantive request.
    // A current reply may request a decision; only a later turn/end can close it.
    status = stale ? "backlog" : "in_progress";
    attention = requestsDecision && !stale ? "waiting_user" : null;
    reason = attention ? t("最近回复请求用户确认或提供信息") : t("上轮结束后收到新的用户要求，本轮结果尚未确认");
  } else if (!lastTurnEnd) {
    status = daysIdle > 14 ? "backlog" : "in_progress";
    reason = daysIdle > 14 ? t("会话没有结束标记且已多日无活动") : t("会话没有完整的轮次结束标记");
  } else if (lastTurnEnd.kind === "error") {
    status = "blocked";
    reason = t("最后一轮以错误结束");
  } else if (lastTurnEnd.kind === "aborted" || lastTurnEnd.kind === "interrupted") {
    status = stale ? "backlog" : "in_progress";
    reason = stale ? t("最后一轮被中止且已多日无活动") : t("最后一轮被中止");
    attention = stale ? null : "interrupted";
  } else if (lastTurnEnd.kind === "completed" && parsed.goal?.status === "done") {
    status = "done";
    completionBasis = "session_goal";
    reason = t("DSH 会话目标已标记完成");
  } else if (requestsDecision) {
    status = stale ? "backlog" : "in_progress";
    attention = stale ? null : "waiting_user";
    reason = stale ? t("曾请求用户确认但已多日无活动") : t("最近回复请求用户确认或提供信息");
  } else if (todoFresh && lastTodo.incomplete) {
    status = stale ? "backlog" : "in_progress";
    attention = stale ? null : "review";
    reason = t("会话待办记录不完整，不能判断整体进度。");
  } else if (todoFresh && pendingTodos > 0) {
    status = stale ? "backlog" : "in_progress";
    reason = stale ? t("最新待办仍有 {0} 项未完成且已多日无活动", [pendingTodos]) : t("最新待办仍有 {0} 项未完成", [pendingTodos]);
  } else if (lastTurnEnd.kind === "completed" && todoFresh && todoCounts.total > 0 && pendingTodos === 0) {
    status = "done";
    completionBasis = "session_todos";
    reason = t("最新待办全部完成且本轮正常结束");
  } else if (stale) {
    status = "backlog";
    attention = null;
    staleCompleted = true;
    reason = t("本轮已结束且已多日无活动");
  } else {
    status = "in_progress";
    attention = "review";
    reason = parsed.deliverables.length ? t("已有交付物，等待验收") : t("本轮已结束，任务完成情况待确认");
  }
  return {
    status,
    reason,
    attention,
    completionBasis,
    staleCompleted,
    todoCounts,
    todoFresh,
    lastTurnStartSeq,
    pendingUserSeq,
    daysIdle,
    pendingTodos,
    lastTodo,
  };
}

function inferPriority(parsed, status) {
  const daysIdle = parsed.lastActivityAt > 0 ? (Date.now() - parsed.lastActivityAt) / DAY : 999;
  const live = parsed.isLive;
  if (status === "blocked") return daysIdle > 14 ? "P2" : "P1";
  if (status === "in_progress") {
    if (live && daysIdle < 0.5) return "P1";
    if (daysIdle < 1) return "P1";
    if (daysIdle < 7) return "P2";
    return "P3";
  }
  if (status === "done") return daysIdle < 3 ? "P2" : "P3";
  return daysIdle > 21 ? "P3" : "P2";
}

// A keyword describes a problem only when the person reports it. Requirements
// for handling failures ("add a rollback test") and hypothetical conditions
// are not incidents. Classify clauses separately so a real report after
// "but" is still visible, and its severity comes from that report alone.
const FEEDBACK_CLAUSE = /[，,。；;！？!?\n]+|\.(?=\s|$)|(?:(?<!不)但(?:是)?|可是|不过)|\b(?:but|however)\b/iu;
const HYPOTHETICAL_FEEDBACK = /(?:如果|假如|假设|一旦|万一|若|有没有|是否|会不会)|\b(?:if|whether|in case)\b/iu;
const FEATURE_REQUEST = /^(?:但|也|再|请|麻烦|顺便|帮我|能否|能不能|最好|我们需要|需要|可以)*(?:补|加|增加|新增|添加|实现|设计|提供|完善|优化|更新|编写|测试|模拟|支持|处理)|^(?:(?:please|also|then)\s+)*(?:add|implement|document|describe|simulate|test|support|cover|write|update|include)\b/iu;
const FAILURE_FEATURE = /(?:兜底|重试|错误处理|错误提示|报错提示|回滚(?:说明|机制|功能|流程|操作)|测试(?:用例)?|失败(?:提示|文案|场景)|\b(?:tests?|coverage|handling|handler|fallback|retries|guide|plan|support|documentation|strategy|scenario|message)\b)/iu;
const RETRY_POLICY = /(?:报错|失败|错误)(?:时|后)(?:则|就|自动)?(?:重试|回滚|提示|记录|返回)/u;
const OBSERVED_FAILURE = /(?:报错|失败|崩溃|坏|不行|不对)了[呀啊呢嘛]?$/u;
const BARE_FAILURE_FEATURE = /^(?:请|顺便|麻烦|帮我)*(?:处理|完善)(?:报错|错误|失败)$/u;
const NEGATED_FAILURE = /(?:不再|没有再?|没再|未(?:再|出现)?|无)(?:出现|发生)?(?:报错|错误|失败|问题)|(?:\bno\s+(?:regression|rollback)\b)/giu;

function feedbackSeverity(text) {
  let severity = null;
  for (const raw of text.split(FEEDBACK_CLAUSE)) {
    // The condition itself is not a claim. A report *before* it is:
    // "the export still fails if I refresh".
    const [beforeCondition] = raw.split(HYPOTHETICAL_FEEDBACK, 1);
    const clause = beforeCondition.trim().replace(NEGATED_FAILURE, " ").replace(RETRY_POLICY, " ");
    const request = FEATURE_REQUEST.exec(clause);
    if (BARE_FAILURE_FEATURE.test(clause) || (request &&
        FAILURE_FEATURE.test(clause.slice(request[0].length)) && !OBSERVED_FAILURE.test(clause))) continue;
    if (!NEGATIVE_PATTERNS.some(pattern => pattern.test(clause))) continue;
    if (STRONG_NEGATIVE.some(pattern => pattern.test(clause))) return "high";
    severity = "normal";
  }
  return severity;
}

/**
 * Only short, follow-up negative feedback counts as an issue. The initial
 * requirement message (often hundreds of chars of product context) must never
 * be reported as a problem just because it contains words like 缺失/不对.
 */
function negativeFeedbackIssues(parsed, decision, limit = 3) {
  const issues = [];
  if (decision.status === "done" || decision.staleCompleted) return issues;
  const firstSeq = parsed.users.find(isOwnerInput)?.seq;
  const recentUsers = parsed.users.slice(-8).filter((message) => message.seq !== firstSeq && isOwnerInput(message));
  const lastSeq = recentUsers[recentUsers.length - 1]?.seq ?? 0;
  for (const message of recentUsers) {
    const text = String(message.text || "").replace(/\s+/g, " ").trim();
    if (text.length > 200) continue; // long text = requirement/context, not feedback
    const severity = feedbackSeverity(text);
    const strong = severity === "high";
    if (!severity || (!strong && text.length > 120)) continue;
    issues.push({
      text: clip(t("用户反馈：{0}", [text]), 140),
      severity: strong ? "high" : message.seq === lastSeq ? "medium" : "low",
      seq: message.seq,
    });
    if (issues.length >= limit) break;
  }
  return issues;
}

function errorIssues(parsed, decision, limit = 4) {
  if (decision.status === "done") {
    const turnError = parsed.errors.find((error) => error.source === "turn" && error.seq === parsed.lastTurnEnd?.seq);
    if (!turnError) return [];
  }
  const issues = [];
  const seen = new Set();
  for (const error of [...parsed.errors].reverse()) {
    const text = String(error.text || "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const key = text.slice(0, 60);
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push({
      text: clip(t("执行错误：{0}", [text]), 140),
      severity: error.source === "turn" ? "high" : "medium",
      seq: error.seq,
    });
    if (issues.length >= limit) break;
  }
  return issues;
}

function buildNextSteps(parsed, decision) {
  const steps = [];
  if (decision.lastTodo && decision.status !== "done" && (!decision.pendingUserSeq || decision.todoFresh)) {
    for (const todo of decision.lastTodo.todos) {
      if (todo.status !== "completed") steps.push(todo.content);
      if (steps.length >= 5) break;
    }
  }
  if (steps.length === 0 && decision.status === "blocked") {
    const error = [...parsed.errors].reverse().find((item) => item.source === "turn") || parsed.errors.at(-1);
    if (error) steps.push(t("排查并修复错误：{0}", [clip(String(error.text).replace(/\s+/g, " "), 100)]));
  }
  if (steps.length === 0 && decision.status === "in_progress") {
    steps.push(parsed.isLive ? t("完成当前轮次并向用户同步进展") : t("继续推进当前工作并向用户同步进展"));
  }
  return dedupeStrings(steps, 5);
}

function buildMilestones(decision) {
  if (!decision.lastTodo || !decision.todoFresh) return [];
  return decision.lastTodo.todos.slice(0, 20).map((todo, index) => ({
    text: clip(todo.content, 120),
    done: todo.status === "completed",
    seq: decision.lastTodo.seq,
    index,
  }));
}

function buildReason(parsed, decision) {
  const parts = [decision.reason];
  if (decision.todoCounts.total > 0 && !decision.lastTodo?.incomplete) {
    parts.push(
      t("待办 {0}/{1} 完成{2}", [decision.todoCounts.completed, decision.todoCounts.total, decision.todoFresh ? "" : t("（快照较早，仅供参考）")]),
    );
  }
  if (parsed.deliverables.length > 0) parts.push(t("{0} 次交付展示", [parsed.deliverables.length]));
  if (parsed.errors.length > 0) parts.push(t("{0} 处错误记录", [parsed.errors.length]));
  if (parsed.isLive) parts.push(t("会话活跃"));
  return clip(parts.join("；"), 300);
}

function buildConfidence(parsed, decision) {
  let confidence = 0.42;
  if (decision.todoCounts.total > 0) confidence += 0.12;
  if (decision.todoFresh) confidence += 0.08;
  if (parsed.lastTurnEnd) confidence += 0.12;
  if (parsed.deliverables.length > 0) confidence += 0.1;
  if (parsed.users.length >= 3) confidence += 0.05;
  if (parsed.assistants.length === 0) confidence -= 0.08;
  return Math.round(clamp(confidence * 100, 35, 88)) / 100;
}


/** Deterministic fallback key facts (≤5, ≤60 chars each). */
function buildKeyFacts(parsed, { goalText, subtasks, issues, artifacts, decision }) {
  const facts = [];
  const push = (kind, text, seq) => {
    const value = clip(String(text || "").replace(/\s+/g, " ").trim(), 60);
    if (!value) return;
    if (facts.some((fact) => fact.text === value)) return;
    facts.push({
      id: `k_${parsed.id.slice(-6)}_${facts.length}`,
      text: value,
      kind,
      sessionId: parsed.id,
      seq: Number(seq) || 0,
    });
  };
  if (goalText) push("goal", goalText, parsed.users[0]?.seq || 0);
  const done = subtasks.filter((subtask) => subtask.done).length;
  if (subtasks.length > 0 && !decision.lastTodo?.incomplete && (!decision.pendingUserSeq || decision.todoFresh)) {
    const counts = decision.todoFresh ? [decision.todoCounts.completed, decision.todoCounts.total] : [done, subtasks.length];
    push("progress", t("子任务完成 {0}/{1}", counts), subtasks[0]?.seq || 0);
  }
  for (const issue of issues.slice(0, 2)) push("issue", issue.text, issue.seq);
  if (artifacts.length > 0) {
    push("artifact", t("产出产物 {0} 个：{1}", [artifacts.length, artifacts.map((item) => item.name).slice(0, 3).join("、")]), artifacts[0].seq);
  }
  if (decision.lastTodo && !decision.lastTodo.incomplete && subtasks.length === 0) {
    const todos = decision.lastTodo.todos;
    const completed = todos.filter((todo) => todo.status === "completed").length;
    push("progress", t("待办完成 {0}/{1}", [completed, todos.length]), decision.lastTodo.seq);
  }
  const lastUser = parsed.users[parsed.users.length - 1];
  if (lastUser && parsed.users.length > 1) push("decision", t("用户最新要求：{0}", [lastUser.text]), lastUser.seq);
  if (parsed.lastAssistantText && (!decision.pendingUserSeq || parsed.lastAssistantText.seq > decision.pendingUserSeq)) push("status", parsed.lastAssistantText.text, parsed.lastAssistantText.seq);
  return facts.slice(0, 5);
}

const CASUAL_REPLIES = /^(?:在的|我在|不客气|不用谢|很高兴见到(?:你|您)|有什么(?:我)?可以帮(?:助)?(?:你|您)的(?:吗)?|(?:你|您)需要什么帮助|nice to meet you|you(?:'|’)re welcome|(?:how can i help you|what can i do for you)(?: today)?|i(?:'|’)m here)$/iu;

function isCasualReply({ text, images }) {
  const sentences = text.split(/[。！？!?，,]+|\.(?=\s|$)/u).map((part) => part.trim()).filter(Boolean);
  return !images && sentences.length > 0 && sentences.every((part) => CASUAL_MESSAGES.test(part) || CASUAL_REPLIES.test(part));
}

function isOwnerInput({ text, images }) {
  return Boolean(images || (text && !/^<system-reminder[\s>]/i.test(text)));
}

/**
 * Cheap admission signal, not a quality score or permission to call a model.
 * The reader keeps only this boolean, never extra prompt or response text.
 */
export function isSmallForAutoAi(parsed, meta) {
  let ownerCount = 0, hasWork = false, longRequest = false;
  for (const message of parsed.users || []) {
    if (!isOwnerInput(message)) continue;
    const { text, images } = message;
    ++ownerCount;
    if (images || !CASUAL_MESSAGES.test(text)) {
      hasWork = true;
      if (text?.length >= 120) longRequest = true;
    }
    if (hasWork && ownerCount >= 2) return false;
  }
  if (!hasWork) return true;
  if (longRequest || meta.eventCount >= 60 || meta.deliverableCount || meta.errorCount) return false;
  // parseEvents deduplicates actual and assistant-embedded tool calls by ID;
  // tool result bodies are deliberately not evidence of a substantive answer.
  return !(parsed.toolCalls?.length >= 3 || parsed.assistants?.some(message => message.text?.length >= 600));
}

/** Classify only whole conversations composed of recognizable social messages. */
export function isCasualConversation(parsed) {
  return parsed.users.length > 0 &&
    !parsed.goal?.text &&
    ![parsed.toolCalls, parsed.toolResults, parsed.todoSnapshots, parsed.deliverables, parsed.errors, parsed.workspaceChanges, parsed.signals]
      .some((items) => items?.length) &&
    parsed.users.every(({ text, images }) => !images && CASUAL_MESSAGES.test(text.trim())) &&
    parsed.assistants.every(isCasualReply);
}

/**
 * Rules analysis for one parsed session.
 *
 * @param {object} parsed result of createSessionSource().loadParsed
 * @param {{workspaceTitle?:string|null, workspacePath?:string|null, maxTasks?:number}} options
 * @returns {{engine:"rules", sessionSummary:string, tasks:Array<object>}}
 */
export function analyzeSessionRules(parsed, { workspaceTitle = null, workspacePath = null, maxTasks = 3 } = {}) {
  if (!parsed.users.length) {
    return { engine: "rules", sessionSummary: t("无用户消息，跳过"), tasks: [] };
  }
  const decision = inferStatus(parsed);
  const status = decision.status;
  const priority = inferPriority(parsed, status);
  const issues = [...errorIssues(parsed, decision), ...negativeFeedbackIssues(parsed, decision)].slice(0, 3);
  const nextSteps = buildNextSteps(parsed, decision).slice(0, 3);
  const milestones = buildMilestones(decision);
  const title = parsed.title;
  const goal = pickGoal(parsed);
  const tags = deriveTags(parsed, workspaceTitle);
  const confidence = buildConfidence(parsed, decision);
  const reason = buildReason(parsed, decision);
  const subtasks = extractSubtasks(parsed);
  const artifacts = extractArtifacts(parsed, { workspacePath: workspacePath || parsed.session?.cwd });
  const progress =
    (decision.lastTodo?.incomplete && status !== "done") || (decision.pendingUserSeq && !decision.todoFresh) ? null :
    status === "done"
      ? 100
      : decision.todoFresh && decision.todoCounts.total > subtasks.length
        ? inferProgress(parsed, decision)
        : subtasks.length > 0
          ? clamp(Math.round((subtasks.filter((subtask) => subtask.done).length / subtasks.length) * 100), 0, 100)
          : inferProgress(parsed, decision);
  const keyFacts = buildKeyFacts(parsed, { goalText: goal, subtasks, issues, artifacts, decision });

  const evidenceSource = parsed.evidence;
  const evidence = (evidenceSource || []).map((item) => ({
    id: item.id,
    kind: item.kind,
    text: item.text,
    quote: item.quote,
    seq: item.seq,
    time: item.time,
    sessionId: item.sessionId,
    sessionTitle: item.sessionTitle,
  }));

  const tasks = [
    {
      title: clip(title, 40),
      goalText: clip(goal, 100),
      status,
      progress,
      priority,
      tags,
      issues: issues.map((issue, index) => ({
        id: `i_${parsed.id.slice(-6)}_${issue.seq}_${index}`,
        text: issue.text,
        severity: issue.severity,
        sessionId: parsed.id,
        seq: issue.seq,
      })),
      nextSteps,
      milestones: milestones.map((milestone) => ({
        id: `m_${parsed.id.slice(-6)}_${milestone.index}`,
        text: milestone.text,
        done: milestone.done,
        sessionId: parsed.id,
        seq: milestone.seq,
      })),
      keyFacts,
      subtasks,
      evidence,
      confidence,
      reason,
      attention: decision.attention,
      completionBasis: decision.completionBasis,
      pendingUserSeq: decision.pendingUserSeq,
      staleCompleted: decision.staleCompleted,
      daysIdle: decision.daysIdle,
      mergeWith: null,
    },
  ].slice(0, Math.max(1, maxTasks));
  return {
    engine: "rules",
    sessionSummary: t("{0}（{1}，{2} 条用户消息）", [parsed.title, status, parsed.users.length]),
    tasks,
  };
}

/* ------------------------------------------------------------------ */
/* Shared normalization for LLM output and user payload validation     */
/* ------------------------------------------------------------------ */

function asText(value, limit) {
  return typeof value === "string" ? clip(value.trim(), limit) : "";
}

/**
 * Timeline text candidates for quote→seq recovery, cached per parsed session
 * (WeakMap keeps it GC-friendly; a scan reuses the same parsed object).
 * @type {WeakMap<object, Array<{seq:number, text:string, kind:string|null}>>}
 */
const TIMELINE_CACHE = new WeakMap();
const EMPTY_TIMELINE = Object.freeze([]);

function foldWhitespace(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function normalizeNeedle(quote) {
  return foldWhitespace(quote).replace(/…+$/, "").trim();
}

function timelineOf(parsed) {
  if (!parsed || typeof parsed !== "object") return EMPTY_TIMELINE;
  const cached = TIMELINE_CACHE.get(parsed);
  if (cached) return cached;
  const items = [];
  const push = (seq, text, kind = null) => {
    const number = Number(seq);
    const value = typeof text === "string" ? foldWhitespace(text) : "";
    if (!Number.isFinite(number) || number <= 0 || !value) return;
    items.push({ seq: Math.floor(number), text: value, kind });
  };
  for (const message of parsed.users || []) push(message?.seq, message?.text, /^<system-reminder[\s>]/i.test(message?.text || "") ? null : "user");
  for (const message of parsed.assistants || []) push(message?.seq, message?.text, "assistant");
  for (const result of parsed.toolResults || []) push(result?.seq, result?.text, result?.isError ? "error" : "tool");
  for (const call of parsed.toolCalls || []) push(call?.seq, call?.name, "tool");
  for (const snapshot of parsed.todoSnapshots || []) {
    for (const todo of snapshot?.todos || []) push(snapshot.seq, todo?.content, "todo");
  }
  for (const deliverable of parsed.deliverables || []) {
    for (const file of deliverable?.files || []) {
      push(deliverable.seq, file?.path, "deliverable");
      push(deliverable.seq, file?.description, "deliverable");
    }
  }
  for (const error of parsed.errors || []) push(error?.seq, error?.text, "error");
  for (const signal of parsed.signals || []) push(signal?.seq, signal?.text);
  for (const notice of parsed.systemNotices || []) push(notice?.seq, notice?.text);
  // Presentation captions (e.g. workspace-change labels) are not literal utterances.
  // An injected system reminder may also be in collectEvidence with a user label.
  for (const item of parsed.evidence || []) push(item.seq, item.quote);
  items.sort((left, right) => left.seq - right.seq || left.text.localeCompare(right.text));
  TIMELINE_CACHE.set(parsed, items);
  return items;
}

/**
 * Resolve a model-provided seq against the real session timeline.
 *
 * Accept a seq only when it is a positive integer known to `parsed.timeBySeq`;
 * otherwise recover it from an exact quote match (then the tightest containing
 * event). Unresolved seqs become `null`, never 0 — the UI renders 0 as a
 * misleading `#0` citation.
 *
 * @param {unknown} rawSeq
 * @param {unknown} quote evidence quote / issue text / fact text
 * @param {object} [parsed]
 * @returns {number|null}
 */
export function resolveAnalysisSeq(rawSeq, quote, parsed) {
  const timeBySeq = parsed?.timeBySeq instanceof Map ? parsed.timeBySeq : null;
  const seq = typeof rawSeq === "string" && /^\d+$/.test(rawSeq) ? Number(rawSeq) : rawSeq;
  if (Number.isSafeInteger(seq) && seq > 0) {
    if (!timeBySeq || timeBySeq.has(seq)) return seq;
  }
  const needle = typeof quote === "string" ? normalizeNeedle(quote) : "";
  if (!needle) return null;
  const timeline = timelineOf(parsed);
  if (timeline.length === 0) return null;
  const exact = timeline.find((event) => event.text === needle);
  if (exact) return exact.seq;
  let best = null;
  for (const event of timeline) {
    if (!event.text.includes(needle)) continue;
    if (!best || event.text.length < best.text.length || (event.text.length === best.text.length && event.seq < best.seq)) {
      best = event;
    }
  }
  return best ? best.seq : null;
}

/** Verify the rendered quote and its role against the same timeline event. */
function resolveEvidenceSource(rawSeq, quote, parsed) {
  const supplied = resolveAnalysisSeq(rawSeq, "", parsed);
  const needle = foldWhitespace(quote);
  if (!needle) return null;
  const exact = new Set(), contained = new Map();
  for (const event of timelineOf(parsed)) {
    if (!event.text.includes(needle)) continue;
    if (!contained.has(event.seq)) contained.set(event.seq, new Set());
    if (event.kind) contained.get(event.seq).add(event.kind);
    if (event.text === needle) exact.add(event.seq);
  }
  const matches = exact.size ? exact : contained;
  const seq = contained.has(supplied) ? supplied : matches.size === 1 ? matches.keys().next().value : null;
  const kinds = contained.get(seq);
  // Without a unique known source event and native role, there is no quote to display.
  return kinds?.size === 1 ? { seq, kind: kinds.values().next().value } : null;
}

/**
 * Validate/normalize one analysis task coming from the LLM (or a manual payload).
 * Returns null when the object has no usable title.
 */
export function normalizeAnalysis(raw, parsed, { engine = "llm", model = null } = {}) {
  if (!raw || typeof raw !== "object") return null;
  const title = asText(raw.title, 40) || parsed?.title || "";
  if (!title) return null;
  const status = STATUSES.includes(raw.status) ? raw.status : "in_progress";
  const priority = PRIORITIES.includes(raw.priority) ? raw.priority : "P2";
  const numericProgress =
    typeof raw.progress === "number"
      ? (Number.isFinite(raw.progress) ? raw.progress : null)
      : typeof raw.progress === "string" && raw.progress.trim() !== "" && Number.isFinite(Number(raw.progress))
        ? Number(raw.progress)
        : null;
  const progress = numericProgress === null ? null : clamp(numericProgress, 0, 100);
  const suppliedList = (value, textOf, limit) => Array.isArray(value) &&
    (value.length === 0 || value.slice(0, limit).some(item => {
      const text = textOf(item); return typeof text === "string" && text.trim();
    }));
  const sessionId = parsed?.id || parsed?.sessionId || null;
  const sessionTitle = parsed?.title || parsed?.sessionTitle || null;
  const issues = (Array.isArray(raw.issues) ? raw.issues : [])
    .slice(0, 3)
    .map((issue, index) => {
      const text = asText(issue?.text, 60);
      const seq = resolveAnalysisSeq(issue?.seq, text, parsed);
      return {
        id: `i_${(sessionId || "x").slice(-6)}_${seq ?? "na"}_${index}`,
        text,
        severity: SEVERITIES.includes(issue?.severity) ? issue.severity : "medium",
        sessionId,
        seq,
      };
    })
    .filter((issue) => issue.text);

  const milestones = (Array.isArray(raw.milestones) ? raw.milestones : [])
    .slice(0, 20)
    .map((milestone, index) => ({
      id: `m_${(sessionId || "x").slice(-6)}_${index}`,
      text: asText(milestone?.text, 120),
      done: milestone?.done === true,
      sessionId,
      seq: resolveAnalysisSeq(milestone?.seq, asText(milestone?.text, 240), parsed),
    }))
    .filter((milestone) => milestone.text);

  const keyFacts = (Array.isArray(raw.keyFacts) ? raw.keyFacts : [])
    .slice(0, 5)
    .map((fact, index) => {
      const text = asText(fact?.text, 60);
      const kind = ["status", "progress", "issue", "decision", "artifact", "goal"].includes(fact?.kind) ? fact.kind : "status";
      return {
        id: `k_${(sessionId || "x").slice(-6)}_${index}`,
        text,
        kind,
        sessionId,
        seq: resolveAnalysisSeq(fact?.seq, text, parsed),
      };
    })
    .filter((fact) => fact.text);

  const subtasks = (Array.isArray(raw.subtasks) ? raw.subtasks : [])
    .slice(0, 6)
    .map((subtask, index) => ({
      id: `s_${(sessionId || "x").slice(-6)}_ai_${index}`,
      text: asText(subtask?.text, 40),
      done: subtask?.done === true,
      source: "ai",
      seq: resolveAnalysisSeq(subtask?.seq, asText(subtask?.text, 240), parsed),
    }))
    .filter((subtask) => subtask.text);

  const evidence = (Array.isArray(raw.evidence) ? raw.evidence : [])
    .filter((item) => EVIDENCE_KINDS.includes(item?.kind))
    .slice(0, 5)
    .map((item, index) => {
      const rawQuote = typeof item.quote === "string" ? item.quote.trim() : "";
      const rawText = typeof item.text === "string" ? item.text.trim() : "";
      const literal = rawQuote || rawText;
      const source = resolveEvidenceSource(item.seq, literal, parsed);
      if (!source) return null;
      const {seq, kind} = source;
      const time = seq !== null && parsed?.timeBySeq instanceof Map ? Number(parsed.timeBySeq.get(seq)) || 0 : 0;
      return {
        id: `e_${(sessionId || "x").slice(-6)}_${kind}_${seq ?? "na"}_${index}`,
        kind,
        text: asText(literal, 200),
        quote: asText(literal, 80),
        seq,
        time,
        sessionId,
        sessionTitle,
      };
    })
    .filter(Boolean);

  return {
    title,
    // Defaults below are useful when creating a card, not an instruction
    // to overwrite existing fields. Compact retries intentionally omit them.
    supplied: {
      status: STATUSES.includes(raw.status), priority: PRIORITIES.includes(raw.priority),
      progress: numericProgress !== null || raw.progress === null,
      tags: suppliedList(raw.tags, tag => tag), issues: suppliedList(raw.issues, item => item?.text, 3),
      nextSteps: suppliedList(raw.nextSteps, step => step), subtasks: suppliedList(raw.subtasks, item => item?.text, 6),
    },
    goalText: asText(raw.goal, 100),
    status,
    progress,
    priority,
    tags: dedupeStrings(Array.isArray(raw.tags) ? raw.tags.map((tag) => asText(tag, 12)) : [], 4),
    issues,
    nextSteps: dedupeStrings(Array.isArray(raw.nextSteps) ? raw.nextSteps.map((step) => asText(step, 60)) : [], 3),
    keyFacts,
    subtasks,
    milestones,
    evidence,
    confidence: (typeof raw.confidence === "number" || typeof raw.confidence === "string" && raw.confidence.trim()) &&
      Number.isFinite(Number(raw.confidence)) ? clamp(Number(raw.confidence) * 100, 0, 100) / 100 : null,
    reason: asText(raw.reason, 120),
    engine,
    model,
    mergeWith: null,
  };
}
