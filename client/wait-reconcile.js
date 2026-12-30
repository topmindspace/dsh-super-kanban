// Pin the private wait before reading or pasting. A refresh must never
// attach these words to a newer wait, even on the very same card.
function waitTarget(board, task) {
  const target = commitmentTarget(board, task);
  const review = handoffWaitReview(board, target?.task);
  if (!review?.record || !review.revision || review.inactive || task.scopeProposal || boardWriteBlock(board)) return null;
  return { ...target, review };
}

function sameWaitTarget(a, b) {
  return !!a && !!b && a.scopeVersion === b.scopeVersion && sameHandoffWaitReview(a.review, b.review) &&
    sameHandoffWaitFields(a.review.record, b.review.record);
}

// Canonicalize the verb only. A complete object is required on both sides.
// Printing a proof, sending the quote and sending the proof are distinct.
const WAIT_ZH_VERB = /^(发送|发来|发出|回传|补发|提交|递交|交付|确认|提供|上传|回复|反馈|核对|检查|更新|修改|修复|完成|安排|打印|整理|测试|验证|审阅|审核|发布|支付|发|交)了?/;
const WAIT_EN_VERBS = [
  ["send", "sent", "sending"], ["submit", "submitted", "submitting"], ["deliver", "delivered", "delivering"],
  ["share", "shared", "sharing"], ["provide", "provided", "providing"], ["update", "updated", "updating"],
  ["write", "wrote", "writing"], ["pay", "paid", "paying"],
  ...["confirm", "check", "review", "upload", "print", "publish", "test", "finish", "return"].map(word =>
    [word, word + "ed", word + "ing"]),
];

function waitWork(text, form = "base") {
  const zh = WAIT_ZH_VERB.exec(text);
  if (zh) {
    const action = /^(?:发送|发来|发出|发)$/.test(zh[1]) ? "发送" : zh[1] === "递交" ? "提交" : zh[1];
    return { action, object: text.slice(zh[0].length).trim() };
  }
  const [verb] = text.split(" ", 1);
  const index = form === "past" ? 1 : form === "ing" ? 2 : 0;
  const action = WAIT_EN_VERBS.find(row => row[index] === verb)?.[0];
  return { action, object: (action ? text.slice(verb.length).trim() : text).replace(/^the /, "") };
}

function waitReport(record, quote, follows = false) {
  const norm = text => text.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ").replace(/[。.!;]$/, "");
  const who = norm(record.who), what = norm(record.what);
  const expected = waitWork(what.replace(/^把(.+?)(发送|发来|发出|发)$/, "$2$1"));
  const { object } = expected;
  if (!who || !object || !/\p{L}/u.test(object) ||
      /^(?:它|这个|那个|一下|清单项|it|that|this|something)$/.test(object)) return;
  const matches = (value, form = "past", abbreviated = false) => {
    const work = waitWork(value.trim().replace(/了$/, ""), form);
    const same = expected.action ? work.action === expected.action :
      /^(?:发送|提交|回传|交付|提供|send|submit|deliver|share|provide)$/.test(work.action);
    // A short reference can dispute the preceding statement in this reply.
    // It can never establish completion, cancellation or a new date.
    return same && (work.object === object || (abbreviated && follows && /^(?:它|it|them)?$/.test(work.object)));
  };
  const author = who === "回复者" || who === EN_MESSAGES["回复者"].toLowerCase();
  const text = norm(quote).replace(/^(?:进展|结果|摘要|progress|summary|result):\s*/, "");
  const actor = author ? /^(?:我们?|i\b|we\b)/.exec(text)?.[0] : who;
  const canRecall = !expected.action || /^(?:发送|提交|交付|send|submit|deliver|share)$/.test(expected.action);
  const denies = (value, abbreviated = false) => {
    const negative = /^(?:还没(?:有)?|尚?未能?|没有|没|(?:has|have|did)(?: not|n['’]t) (?:yet )?)(.+)$/.exec(value);
    return negative && matches(negative[1].replace(/ yet$/, ""), /^did/.test(value) ? "base" : "past", abbreviated);
  };
  if (follows) {
    // A bare retraction can only dispute the immediately preceding report.
    // With a pronoun in place of the actor, require the full action and object.
    if (/^(?:这条|上一?条)消息有误$/.test(text) || (canRecall && /^(?:后来|随后|之后)?(?:已(?:经)?)?撤回了?$/.test(text)))
      return { kind: "negative" };
    const pronoun = /^(?:(?:he|she|they) |[他她]们?)(.+)$/.exec(text);
    if (pronoun && denies(pronoun[1])) return { kind: "negative" };
    const denied = /^(.+?)(?:还没(?:有)?|尚?未能?|没有|没)(.+)$/.exec(text);
    if (denied && denied[1] === object && matches(denied[2] + object)) return { kind: "negative" };
    const passive = /^(?:the )?(.+?) (?:was not|wasn['’]t|has not been|hasn['’]t been) ([a-z]+)(?: by (.+))?$/.exec(text);
    if (passive && (!passive[3] || passive[3] === actor) && matches(passive[2] + " " + passive[1])) return { kind: "negative" };
  }
  if (!actor) return;
  const received = /^(?:已经|已)?收到(.+?)发来的(.+)$/.exec(text);
  if (received && received[1] === actor && matches("发送" + received[2])) return { kind: "done" };
  const passive = /^(?:the )?(.+?) (?:was|has been) ([a-z]+) by (.+)$/.exec(text);
  if (passive && passive[3] === actor && matches(passive[2] + " " + passive[1])) return { kind: "done" };
  if (!text.startsWith(actor) || /[a-z]$/i.test(actor) && /^[a-z]/i.test(text.slice(actor.length))) return;
  const body = text.slice(actor.length).trim().replace(/^(?:回复|反馈|replied):\s*/, "");

  // Only an explicit change is a reschedule. Never replace the user's
  // reminder with the date of a repeated promise.
  const move = /^(?:说|表示)?(?:已(?:经)?)?(?:把(.+?))?(?:改为|改到|改期至|改期到|推迟到|延期至|延后到|调整到|提前到)\s*(\d{4}(?:-\d{1,2}-\d{1,2}|年\d{1,2}月\d{1,2}日)|\d{1,2}月\d{1,2}日|今天|明天|后天|明早|明晚|今晚|[本这下]?(?:周|星期)[一二三四五六日天])\s*(?:再|前)?\s*(.*)$/.exec(body);
  if (move && (!move[1] || !move[3] || WAIT_ZH_VERB.exec(move[3])?.[0] === move[3]) &&
      matches(move[3] + (move[1] || ""))) return { kind: "moved", when: move[2] };
  const moved = /^(?:has )?(?:postponed|rescheduled|moved) (.+) (?:to|until) (.+)$/.exec(body);
  const instead = /^will (.+?) (?:by |on )?((?:day after |next |this )?\S+) instead$/.exec(body);
  const en = moved || instead;
  if (en && matches(en[1], moved ? "ing" : "base") &&
      /^(?:\d{4}-\d{1,2}-\d{1,2}|today|tonight|(?:day after )?tomorrow|(?:(?:this|next) )?(?:mon|tues|wednes|thurs|fri|satur|sun)day)$/.test(en[2])) {
    return { kind: "moved", when: en[2] };
  }
  const canceled = /^(?:(?:已(?:经)?)?取消了?|不再|(?:表示|说)?(?:不用|无需)再?|(?:has |have )?cancel(?:l)?ed )(.+)$/.exec(body);
  if (canceled && matches(canceled[1], "ing")) return { kind: "cancelled" };
  const correction = body.replace(/^(?:更正|实际(?:上)?|其实|correction\b|actually\b)[:,]?\s*/, "");
  if (denies(correction, true)) return { kind: "negative" };
  const recalled = /^(?:(?:已(?:经)?)?撤回了?|(?:(?:has|have) )?(?:retracted|recalled|withdrew|withdrawn) (?:the )?)(.+)$/.exec(correction);
  if (canRecall && recalled && recalled[1] === object) return { kind: "negative" };
  const subject = /^(.+?)(?:已经|已)(.+)$/.exec(body);
  if (subject && subject[1] === object && matches(subject[2] + object)) return { kind: "done" };
  const report = body.replace(/^(?:已(?:经)?|刚刚|刚|(?:has |have )?(?:already )?)/, "").trim();
  const partial = correction === body ? report : correction;
  const part = partial.replace(/^(?:只|仅|only )/, "").replace(/(?:一?部分|一半|(?:part|half) of )/, "");
  if (part !== partial && matches(part, "past", true)) return { kind: "partial" };
  if (/^\p{Script=Han}/u.test(report) && report === body && !body.includes("了")) return;
  if (matches(report.replace(/^把(.+?)(发送|发来|发出|发)了?$/, "$2$1"))) return { kind: "done" };
}

function waitEvidence(record, task, text, spokenAt) {
  if (!record?.what || !record.who || typeof text !== "string" || !text.trim() || text.length > 65536 ||
      isPortableEcho(text) || text.trim().endsWith("…")) return [];
  const source = insightSource(text);
  if (source.truncated) return [];
  const lines = new Set(source.lines), allowed = handoffLineGuard(task), evidence = [];
  // Do not reinterpret part of a redacted line, a quoted example, an
  // instruction or a hypothetical as something the speaker reported.
  let plan = false, follows = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const heading = line.replace(/^[#*\s_-]+/, "");
    if (/^(?:验收条件|验收标准|计划|下一步|示例|引用|原文|记录上写着|假设|如果|假如|若|上次|上周|此前|昨天|acceptance criteria|plan|next steps?|example|quote|earlier|previous|if\b)/i.test(heading)) plan = true;
    if (/^(?:进展|结果|摘要|progress|summary|result)[:：]/i.test(heading)) plan = false;
    // A contraction is not a quotation. Preserve its original glyph in the evidence.
    const prose = line.replace(/n’t\b/gi, "n't");
    if (plan || !line || !lines.has(line.replace(/\s+/g, " ")) || !safeMemoryText(line) || !allowed(line) ||
        /[?？“”"「」‘’…]|如果|假如|一旦|除非|是否|可能|预计|此前|原本|之前|昨日|昨天|上次|\b(?:if|unless|when|maybe|previously|earlier|yesterday|example)\b/i.test(prose)) {
      if (line) follows = false;
      continue;
    }
    for (const part of line.split(/(?<=[。！？；;])|(?<=[.!?])\s+/)) {
      const quote = part.trim();
      const fact = waitReport(record, quote, follows);
      follows = !!fact;
      if (fact) evidence.push({ ...fact, quote, spokenAt, date: fact.when ? commitmentDate(fact.when, spokenAt) : "" });
      // A short correction without a repeated name or subject cannot
      // establish an outcome. It can still invalidate a preceding claim.
      else if (evidence.length && /^(?:更正|实际|其实|有误|但|尚未|还没|没发|未发|只发|仅发|不对|改到|取消|actually\b|correction\b|but\b|only\b|not yet\b|cancelled\b)/i.test(quote)) return [];
    }
  }
  return evidence;
}

// Keep incompatible conclusions side by side. Never choose a winner by
// session activity time, arrival order, or a later sentence alone.
function waitConclusion(facts) {
  const unique = new Map();
  for (const fact of facts) {
    const key = fact.kind + "/" + (fact.date || fact.when || "");
    if (!unique.has(key)) unique.set(key, fact);
  }
  if (!unique.size || unique.size === 1 && unique.has("negative/")) return null;
  const evidence = [...unique.values()].slice(0, 3);
  const kind = unique.size > 1 ? "conflict" : evidence[0].kind;
  return { kind, evidence, date: kind === "moved" ? evidence[0].date : "" };
}

function pastedWaitEvidence(record, task, text) {
  const input = parsePasted(text);
  if (!input || input.excerpt) return [];
  const last = input.pairs?.at(-1)?.reply || input.reply;
  const insight = input.pairs ? historyInsight(input.pairs) : turnInsight({ reply: last });
  const goal = task.editText?.goal ?? task.goal?.text ?? (typeof task.goal === "string" ? task.goal : "");
  if (!insight || insight.clipped || insight.ambiguousHandoff ||
      (insight.namedTitle && stepKey(insight.title) !== stepKey(task.title)) ||
      (insight.namedGoal || insight.explicitGoal) && stepKey(insight.goal) !== stepKey(goal)) return [];
  return waitEvidence(record, task, last);
}

function nativeWaitEvidence(target, item, utterance) {
  if (!target || !utterance || !["completed", "idle"].includes(item.status)) return null;
  const { task, review, scopeVersion } = target;
  const linked = item.key ? captureLinks(task).some(link => link.key === item.key) :
    item.version && task.sessions?.some(link => link.id === item.id);
  const since = Math.max(Date.parse(task.updatedAt), sessionWatermark(task, item));
  const { spokenAt } = utterance;
  if (!linked || !Number.isFinite(since) || !Number.isSafeInteger(item.stamp) || item.stamp <= since ||
      (spokenAt != null && (!Number.isSafeInteger(spokenAt) || spokenAt <= since || spokenAt > item.stamp))) return null;
  const evidence = waitEvidence(review.record, task, utterance.text, spokenAt);
  return evidence.length ? { review, scopeVersion, evidence, zone: Intl.DateTimeFormat().resolvedOptions().timeZone } : null;
}

function progressWaitEvidence(rows, id) {
  const sources = [...new Set(rows.map(row => row.source))].filter(row => !row.earlier && row.item?.waitReply);
  const active = sources.find(source => (!id || source.item.id === id) &&
    source.item.waitReply.evidence.some(fact => rows.some(row => row.source === source && row.state === "new" &&
      row.text.replace(/\s+/g, " ").includes(fact.quote.replace(/^(?:进展|结果|摘要|progress|summary|result)[:：]\s*/i, "").replace(/\s+/g, " ")))));
  if (!active || rows.some(row => sources.includes(row.source) && row.conflict)) return null;
  const pin = active.item.waitReply;
  const evidence = [];
  for (const source of sources) {
    const reply = source.item.waitReply;
    if (!sameWaitTarget(pin, reply) || pin.zone !== reply.zone) continue;
    for (const fact of reply.evidence) evidence.push({ ...fact, label: source.label });
  }
  // An older report can contradict a new one, never settle it on its own.
  const outcome = waitConclusion(evidence);
  return outcome && (outcome.kind === "conflict" || waitConclusion(pin.evidence)) ? { ...pin, outcome } : null;
}

function WaitQuotes({ outcome }) {
  return h("div", { className: "sk-commitment-quote" },
    outcome.evidence.map(({ label, spokenAt, quote }, i) => h(React.Fragment, { key: i },
      (label || spokenAt) && h("small", null, [label, spokenAt && t("原话时间") + " · " + boardTime(spokenAt)].filter(Boolean).join(" · ")),
      h("span", { dir: "auto" }, quote))),
    outcome.evidence.some(item => !item.spokenAt) && h("small", null, t("原话时间不明，请确认这是最新进展。")));
}

function WaitReconciliation({ board, task, match, onPick, disabled, check, children }) {
  const [notice, setNotice] = React.useState(null);
  const focus = React.useRef(null), current = React.useRef(null);
  const outcome = match?.outcome;
  const valid = outcome && sameWaitTarget(match, waitTarget(board, task));
  const token = outcome && JSON.stringify([match.review.revision, outcome]);
  React.useLayoutEffect(() => {
    current.current = valid && token;
    return () => { current.current = null; };
  }, [valid, token]);
  React.useLayoutEffect(() => { if (notice) focus.current?.focus(); }, [notice]);
  // A confirmation belongs beside its evidence. Remove it if a later
  // handoff supersedes the receipt, even when the task itself is unchanged.
  if (notice && notice.token === token && !board.handoffWaitUnavailable &&
      notice.revision === handoffWaitFor(board, task)?.revision) return h(React.Fragment, null,
    h("small", { tabIndex: -1, role: "status", ref: focus }, notice.text), children);
  if (!valid) return children || null;
  const { review, scopeVersion, zone } = match;
  const onApplied = data => setNotice({ token, revision: data?.revision,
    text: data ? t("已调整交接跟进日") : t("已结束等待") });
  const { who, what, followUpDate } = review.record;
  const { kind, date } = outcome;
  const title = { done: t("可能已兑现"), cancelled: t("可能已取消"), partial: t("可能只兑现了一部分"),
    moved: t("可能已改期"), conflict: t("回复相互矛盾") }[kind];
  const move = kind === "moved", blocked = kind === "conflict" || kind === "partial";
  const fresh = () => current.current === token && (!check || check()) &&
    (!zone || zone === Intl.DateTimeFormat().resolvedOptions().timeZone);
  return h("section", { className: "sk-handoff-wait sk-wait-review", "data-kind": kind, "aria-label": t("承诺对账") },
    h("strong", null, t("承诺对账"), " · ", title),
    h("small", null, [who, what, followUpDate].filter(Boolean).join(" · ")),
    h(WaitQuotes, { outcome }),
    blocked && h("small", null, t("请核对原话，暂时保留等待。")),
    h("div", { className: "sk-inline-actions" },
      !blocked && h("button", { type: "button", className: "sk-text", disabled, "aria-haspopup": "dialog",
        onClick: event => {
          if (!event.currentTarget.isConnected || disabled || !fresh()) return;
          onPick({ review, scopeVersion, outcome, onApplied, check: fresh, today: relativeDueDate(0), trigger: { current: event.currentTarget } });
        } }, move ? t("核对改期") + (date && date >= relativeDueDate(0) ? " · " + date : "") : t("结束等待")),
      h("button", { type: "button", className: "sk-text", disabled,
        onClick: () => setNotice({ token, revision: review.revision, text: t("已保留等待") }) }, t("保留等待"))));
}
