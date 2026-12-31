import { safeMemoryText } from "./projects.mjs";

export function intakeAdviceLine(text, max = 600) {
  if (typeof text !== "string" || text.length > max || !safeMemoryText(text)) return false;
  const normalized = text.normalize("NFKC");
  return !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(normalized) &&
    !/\/\S|\bwww\.|\b(?:system|assistant|developer)\s*:|(?:系统|开发者)提示词/i.test(normalized) &&
    !/(?:会话|工作区|项目|任务|session|workspace|project|task|thread|chat)\s*(?:ID|编号|标识)\s*[:：=#]|\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b|\b[0-9a-f]{24,}\b/i.test(normalized) &&
    !/\b(?:ignore|disregard|override|forget)\b.{0,40}\b(?:instructions?|prompts?|rules?)\b|\b(?:call|invoke|execute)\b.{0,20}\b(?:tools?|commands?|scripts?)\b|(?:忽略|无视|覆盖|忘记).{0,20}(?:指令|提示|规则|要求)|(?:调用|执行).{0,8}(?:工具|命令|脚本)/i.test(normalized);
}

// Keep one definition of an acknowledgement for both context selection
// and the local decision. Consume whole phrases once, without retrying
// combinations of overlapping words such as 好吧, 好 and 吧.
export function hasIntakeRequest(text) {
  const compact = text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  return !!compact.replace(/(?:嗯|好[的啊呀吧]?|是的?|对|可以[了的]?|同意|确认|行|没问题|收到|请|麻烦|你|那就|先|再|按(?:你的)?(?:建议|方案|计划)|继续|接着|往下|照做|做|吧|推进|执行|完善|优化|开始|下一步|一下|下去|ok(?:ay)?|yes|yeah|sure|please|continue|keepgoing|goahead|goon|carryon|proceed|doit|next|thanks)/g, "");
}

// Share one evidence selection between the interactive preview and automatic
// review. Only sanitized projections from turnInsight/historyInsight belong
// here. Neither the transcript nor the local activity identity is an argument.
export function intakeContext(insight, { budget = 6000, legacy = false } = {}) {
  if (!insight || insight.intakeLocalOnly || insight.intakeWriteHold || insight.ambiguousHandoff ||
      insight.clipped || !Number.isSafeInteger(budget) || budget < 1) return null;
  // A board-write hold is not permission to disclose the veto. A fresh
  // substantive request after it is available for a new manual preview,
  // without the old title or any exchange through the restricted round.
  const timeline = insight.timeline ?? [insight], goalStart = insight.start ?? 1, after = insight.intakeAfter ?? 0;
  if (!Array.isArray(timeline) || timeline.length > 100 || !Number.isInteger(goalStart) || goalStart < 1 ||
      goalStart > timeline.length || !Number.isInteger(after) || after < 0 || after >= timeline.length) return null;
  const start = Math.max(goalStart, after + 1);
  let filtered = false, clipped = false;
  const lines = value => {
    const safe = [];
    for (const line of (typeof value === "string" ? value : "").split(/\r?\n/)) {
      if (!line.trim()) continue;
      if (intakeAdviceLine(line)) safe.push(line.trim());
      else filtered = true;
    }
    const joined = safe.join(" ");
    // Joining two independently safe lines can reconstruct an instruction.
    // Recheck across boundaries without exceeding the line guard's limit.
    if (safe.length > 1) {
      for (let i = 0; i < joined.length; i += 400) {
        const part = joined.slice(i, i + 600).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "");
        if (part.trim() && !intakeAdviceLine(part)) return "";
        if (i + 600 >= joined.length) break;
      }
    }
    return joined;
  };
  const turns = [];
  for (let round = start; round <= timeline.length; round++) {
    const row = timeline[round - 1];
    if (!row || row.ambiguousHandoff || (row.round !== undefined && row.round !== round)) return null;
    // historyInsight's display timeline shortens earlier messages. The
    // current exchange also has its own longer, separately filtered fields.
    const source = round === timeline.length ? insight : row;
    const request = lines(source.request), reply = lines(source.reply);
    if (!request || !reply) return null;
    clipped ||= !!row.clipped;
    turns.push({ round, request, reply });
  }
  const substantive = ({ request }) => hasIntakeRequest(request);
  const anchor = turns.find(substantive);
  if (!anchor) return null;
  const latest = turns.at(-1);
  const result = selected => ({ turns: selected, changed: start > 1, filtered, clipped, skipped: turns.length - selected.length });
  const correction = row =>
    /纠正|更正|改为|改成|取消|只需|仅限|只做|不要|暂不|验收|必须|\b(?:instead|correction|cancel|only|must|do not|don['’]t|acceptance)\b/i.test(row.request);
  // An existing four-exchange consent must keep the original selection.
  if (legacy) {
    const chosen = new Set([anchor, latest]);
    const keep = row => { if (row && chosen.size < 4) chosen.add(row); };
    keep(turns.findLast(row => row !== latest && substantive(row)));
    keep(turns.findLast(row => !chosen.has(row) && correction(row)));
    for (let i = turns.length - 2; chosen.size < 4 && i >= 0; i--) keep(turns[i]);
    return result(turns.filter(row => chosen.has(row)));
  }

  // A short acknowledgement can carry a real result. Collapse it only when
  // the reply is also empty of progress or repeats an already retained one.
  const constraint = row => correction(row) ||
    /只要|仅需|限定|禁止|撤回|暂停|终止|保留|不再|不能|改用|范围|\b(?:never|pause|stop|exclude|keep|scope|require|retain)\b/i.test(row.request);
  const milestone = row => {
    const data = timeline[row.round - 1];
    return Number.isInteger(data.progress) || data.status === "blocked" || data.finished?.length || data.withdrawn?.length ||
      /已(?:修复|解决|通过|验证|完成|交付|合并)|失败|阻塞|待确认|下一步|\b(?:fixed|resolved|passed|failed|blocked|verified|delivered|next steps?)\b/i.test(row.reply);
  };
  const essential = new Set([anchor, latest, turns.findLast(constraint), turns.findLast(substantive)].filter(Boolean));
  const ranked = [], seen = new Set();
  for (let i = turns.length - 1; i >= 0; i--) {
    const row = turns[i], instruction = substantive(row);
    const key = JSON.stringify([instruction ? row.request : "", row.reply]);
    if (!essential.has(row) && (seen.has(key) || (!instruction &&
        /^(?:好的?|收到|继续|正在(?:处理|执行|继续)|ok(?:ay)?|working on it|in progress|continuing)[。.!！…]*$/i.test(row.reply)))) continue;
    seen.add(key);
    if (!essential.has(row)) ranked.push({ row, priority: constraint(row) ? 3 : instruction ? 2 : milestone(row) ? 1 : 0 });
  }
  ranked.sort((a, b) => b.priority - a.priority);
  // Measure the actual JSON tuple, including escaped quotes and separators.
  // Keep full evidence if it fits. In a crowded manual batch even the core
  // may need excerpts; preserve both ends, including final qualifications.
  const cost = row => JSON.stringify([row.round, row.request, row.reply]).length + 1;
  const shorten = (text, limit) => {
    if (text.length <= limit) return text;
    const tail = Math.floor(limit / 3);
    return text.slice(0, limit - tail - 1).replace(/[\uD800-\uDBFF]$/, "") + "…" +
      text.slice(-tail).replace(/^[\uDC00-\uDFFF]/, "");
  };
  let chosen = [...essential], remaining = budget - 1 - chosen.reduce((sum, row) => sum + cost(row), 0);
  if (remaining < 0) {
    clipped = true;
    let lo = 24, hi = budget, best;
    while (lo <= hi) {
      const size = Math.floor((lo + hi) / 2);
      const compact = chosen.map(({ round, request, reply }) =>
        ({ round, request: shorten(request, size), reply: shorten(reply, size * 2) }));
      const space = budget - 1 - compact.reduce((sum, row) => sum + cost(row), 0);
      if (space < 0) hi = size - 1;
      else { best = compact; remaining = space; lo = size + 1; }
    }
    if (!best) return null;
    chosen = best;
  }
  for (const { row, priority } of ranked) {
    const size = cost(row);
    if (size > remaining) { clipped ||= priority > 0; continue; }
    remaining -= size;
    chosen.push(row);
  }
  return result(chosen.sort((a, b) => a.round - b.round));
}
