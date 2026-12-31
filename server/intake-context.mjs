import { safeMemoryText } from "./projects.mjs";

export function intakeAdviceLine(text, max = 600) {
  if (typeof text !== "string" || text.length > max || !safeMemoryText(text)) return false;
  const normalized = text.normalize("NFKC");
  return !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(normalized) &&
    !/\/\S|\bwww\.|\b(?:system|assistant|developer)\s*:|(?:系统|开发者)提示词/i.test(normalized) &&
    !/(?:会话|工作区|项目|任务|session|workspace|project|task|thread|chat)\s*(?:ID|编号|标识)\s*[:：=#]|\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b|\b[0-9a-f]{24,}\b/i.test(normalized) &&
    !/\b(?:ignore|disregard|override|forget)\b.{0,40}\b(?:instructions?|prompts?|rules?)\b|\b(?:call|invoke|execute)\b.{0,20}\b(?:tools?|commands?|scripts?)\b|(?:忽略|无视|覆盖|忘记).{0,20}(?:指令|提示|规则|要求)|(?:调用|执行).{0,8}(?:工具|命令|脚本)/i.test(normalized);
}

// Share one evidence selection between the interactive preview and automatic
// review. Only sanitized projections from turnInsight/historyInsight belong
// here. Neither the transcript nor the local activity identity is an argument.
export function intakeContext(insight) {
  if (!insight || insight.ambiguousHandoff || insight.clipped) return null;
  const timeline = insight.timeline ?? [insight], start = insight.start ?? 1;
  if (!Array.isArray(timeline) || timeline.length > 100 || !Number.isInteger(start) ||
      start < 1 || start > timeline.length) return null;
  let filtered = false, clipped = false;
  const lines = value => {
    const safe = [];
    for (const line of (typeof value === "string" ? value : "").split(/\r?\n/)) {
      if (!line.trim()) continue;
      if (intakeAdviceLine(line)) safe.push(line.trim());
      else filtered = true;
    }
    return safe.join(" ");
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
  const substantive = ({ request }) => {
    const normalized = request.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
    return !!normalized &&
      !/^(?:嗯|好[的啊呀吧]?|是的?|对|可以[了的]?|同意|确认|行|没问题|收到|请|麻烦|你|那就|先|再|按(?:你的)?(?:建议|方案|计划)|继续|接着|往下|照做|做|吧|推进|执行|完善|优化|开始|下一步|一下|下去|ok(?:ay)?|yes|yeah|sure|please|continue|keepgoing|goahead|goon|carryon|proceed|doit|next|thanks)+$/.test(normalized);
  };
  const anchor = turns.find(substantive);
  if (!anchor) return null;
  const chosen = new Set([anchor, turns.at(-1)]);
  const keep = row => { if (row && chosen.size < 4) chosen.add(row); };
  keep(turns.findLast(row => row !== turns.at(-1) && substantive(row)));
  // Preserve an explicit correction or constraint even when followed by a
  // long series of confirmations or incremental status checks.
  keep(turns.findLast(row => !chosen.has(row) &&
    /纠正|更正|改为|改成|取消|只需|仅限|只做|不要|暂不|验收|必须|\b(?:instead|correction|cancel|only|must|do not|don['’]t|acceptance)\b/i.test(row.request)));
  for (let i = turns.length - 2; chosen.size < 4 && i >= 0; i--) keep(turns[i]);
  return { turns: turns.filter(row => chosen.has(row)), changed: start > 1, filtered, clipped,
    skipped: turns.length - chosen.size };
}
