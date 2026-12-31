import { pastedAntigravity } from "./antigravity-transcript.mjs";

// Shared by scan, manual extraction and the model wording guard. Keep this
// helper self-contained so the browser and the two hosts use identical rules.
export function verificationState(clauses) {
  const CHECK_MISSING = /(?:未能|没能|没(?:有)?|未|无法|不能|待|仍需|还需|还要|(?<!不)需要)(?:实际|真实|实机|本机|客户端|桌面端|移动端|设备|手机|平板|平台|系统|(?:安卓|android|ios|windows|win|macos|linux)(?:[ \t]?\d{1,2}(?:\.\d{1,2})?)?|ui|e2e|环境|生产|浏览器|冒烟|自动化|手工|中|全部|最终|做|完成|进行|执行|运行|跑|过|完|通过|重新|进一步|补充|补做|手动|人工|用户|在|本地|上线|真机|上|端到端|集成|单元|回归|任何|的|[ \t]){0,7}(?:验证|测试|回归|验收|联调|核验|自测|复测|实测|测完|测过)/i;
  const CHECK_OPEN = /(?:验证|测试|回归|验收|联调|核验|自测|复测)(?:工作|结果|环节|阶段|还|仍|[ \t]){0,4}(?:尚未|暂未|仍待|未$|待$|(?:没(?:有)?|未|未能|没能|无法)(?:执行|运行|跑|做|完成|通过|结束|测完|过|完)|(?:已)?跳过|失败|不通过|待确认|在进行|进行中|正在|在跑)/;
  const CHECK_MISSING_EN = /\b(?:not|never|yet to|still need to|unable to|haven['’]t|hasn['’]t|didn['’]t|couldn['’]t|can['’]t|no|skipped)\s+(?:(?:yet|been|able to|fully|finish(?:ed)?|run|execute|perform|the|any|all|manual|smoke|(?:android|ios|windows|win|macos|linux)(?:[ \t]?\d{1,2}(?:\.\d{1,2})?)?|ui|e2e|browser|acceptance|end-to-end|regression|integration|unit)\s+){0,6}(?:tested|testing|verified|verify|verification|validated?|validation|tests?|checks?)\b/i;
  const CHECK_OPEN_EN = /\b(?:tests?|testing|verification|validation|checks?|qa)\s+(?:(?:has|have|is|are|was|were|did|still|remains?|partially)\s+){0,4}(?:pending|incomplete|outstanding|remaining|running|in progress|failed|failing|skipped|unsuccessful|(?:not|didn['’]t|haven['’]t|hasn['’]t|weren['’]t|wasn['’]t|aren['’]t|isn['’]t) (?:(?:been|yet|all) ){0,2}(?:started|run|executed|performed|pass(?:ed|ing)?|completed?|finished|done|tested|green|successful|succeed(?:ed)?))\b/i;
  const VERIFIED = /(?:验证|测试|回归|验收|联调|核验|自测|复测)(?:现已|全部|均已|已|都|均|成功|[ \t]){0,4}(?:通过|完成|成功)|\b(?:verified successfully|all tests (?:have )?pass(?:ed)?|verification (?:is )?complete)\b/i;
  // A test runner can put its failure count before or after the label, or
  // several fields after the pass count. Don't interpret unrelated numbers
  // ("2 uploads failed") as test results.
  const resultHeader = /(?:测试|验证|回归)(?:结果|用例|统计)?|\b(?:test suites?|test results?|tests?|checks?)\b/i;
  // Bind quantities to the pass result, not to coverage, dates, duration
  // or a following zero failure count. An empty suite proves nothing.
  function incompletePass(text) {
    if (!/通过|\bpass(?:ed|ing)?\b/i.test(text)) return false;
    const value = text.normalize("NFKC");
    if (/(?:只|仅|部分|一半)(?:有|有一半|有部分|的测试|测试|已)?通过|通过了?\s*(?:一半|部分|少数)|\b(?:partially|only|half)\b.{0,38}\bpassed\b|\bpassed\s+(?:only|partially|half)\b/i.test(value)) return true;
    if (/(?:通过(?:率)?了?|pass(?:ed)?(?: rate)?)\s*(?:为|is|was|[:=])?\s*(?:0+(?:\.0+)?(?![\d.])|zero\b|零)(?!\s*(?:失败|跳过|fail|skip|ms\b|s\b|秒))/i.test(value) ||
        /(?:^|[^\d./])(?:0+|零|\bzero)\s*(?:项|个|条)?\s*(?:(?:windows|macos|linux|android|ios)\s+)?(?:测试|用例|checks?|tests?)?\s*(?:通过|passed\b)/i.test(value)) return true;
    for (const match of value.matchAll(/(?<![\d./])\d{1,12}(?:\.\d{1,12})?\s*(?:%|(?:\/|(?:out\s+)?of\s+)\s*(\d+)(?![\d/]))/gi)) {
      const before = value.slice(Math.max(0, match.index - 36), match.index);
      const after = value.slice(match.index + match[0].length);
      if (/(?:windows|macos|linux|android|ios)\s+$/i.test(before)) continue;
      if (!/(?:通过(?:率)?了?|pass(?:ed)?(?: rate)?)\s*(?:为|is|was|[:=])?\s*$/i.test(before) &&
          !/^\s*(?:项|个|条|of)?\s*(?:测试|用例|checks?|tests?)?\s*(?:通过|passed\b)/i.test(after)) continue;
      const total = Number(match[1] ?? 100);
      if (!total || Number.parseFloat(match[0]) !== total) return true;
    }
    return false;
  }
  // The next platform often omits the word "tests" after a pass.
  const platformGap = /(?:安卓|浏览器|真机|\b(?:windows|macos|linux|android|ios|webkit|chromium|firefox|win)(?:[ \t]?\d{1,2}(?:\.\d{1,2})?)?\b)[ \t]*(?:(?:尚|仍|暂)?(?:未|没(?:有)?|无法)(?:通过|测|跑|做|执行|验证)|仍?失败|跳过|(?:was |is |were |did )?(?:skipped|failed|failing|pending|not (?:run|pass(?:ed)?|tested|verified))\b)/i;
  const failedCount = /^(?:[1-9]\d*\s*[项个条]?\s*(?:失败|未通过|跳过|failed|failures?|skipped)|(?:失败|未通过|跳过|failed|failures?|skipped)\s*[:：]?\s*[1-9]\d*\s*[项个条]?)/i;
  const duration = /^(?:(?:in|after)\s+|(?:耗时|用时)\s*)\d+(?:\.\d+)?\s*(?:ms|s|sec(?:onds?)?|m|min(?:utes?)?|毫秒|秒|分钟)\s*(?:$|[(（])/i;
  function failedField(field) {
    const value = field.trim().replace(/^(?:[:：]|另有?|还有)\s*/, "");
    const count = failedCount.exec(value);
    if (!count) return false;
    const rest = value.slice(count[0].length).trim();
    return !rest || /^[(（]/.test(rest) || duration.test(rest);
  }
  let state = null;
  for (const clause of clauses) {
    const header = resultHeader.exec(clause);
    const counted = header && clause.slice(header.index + header[0].length).split(/[，,、；;|｜]/).some(failedField);
    const body = clause
      .replace(/(?:(?:测试|验证|回归)(?:失败|未通过|跳过)|\b(?:tests?|checks?) (?:failed|skipped))\s*[:：]\s*0(?:\s*[项个条])?(?=[，,、；;|｜\s]|$)/gi, "")
      .replace(/[：:][ \t]*/g, " ")
      // "No Windows tests failed" and "No Windows tests ran" are opposites.
      // Remove only a zero count explicitly attached to failure or skip.
      .replace(/(?:没有|没|未发现|无|(?<!\d)0(?:\s*个)?)\s*(?:任何)?(?:(?:安卓|android|ios|windows|win|macos|linux|ui|e2e)(?:[ \t]?\d{1,2}(?:\.\d{1,2})?)?\s*)?(?:测试|验证)(?:失败|不通过|问题|被?跳过)/gi, "")
      .replace(/\b(?:no|0)\s+(?:(?:android|ios|windows|win|macos|linux|ui|e2e)(?:[ \t]?\d{1,2}(?:\.\d{1,2})?)?\s+)?(?:tests?|checks?|validation|verification) (?:(?:have |has )?been |were |was )?(?:fail(?:ed|ures?)?|skipped|errors?)\b/gi, "")
      .replace(/\b(?:tests?|checks?) (?:did not|didn['’]t) fail\b/gi, "");
    if (counted || (header && incompletePass(body)) || platformGap.test(body) || CHECK_MISSING.test(body) || CHECK_OPEN.test(body) || CHECK_MISSING_EN.test(body) || CHECK_OPEN_EN.test(body)) {
      // Only an explicitly historical failure can be superseded by a later
      // success in this message. An outstanding check still wins over a pass.
      if (!/^\s*(?:之前|此前|先前|起初|原先|上次|曾经|当时|previously\b|earlier\b|initially\b)/i.test(body)) return false;
      state = false;
      continue;
    }
    if (VERIFIED.test(body)) state = true;
  }
  return state;
}

// One pure ruleset for the native inbox, local transcript workers and pasted
// replies. The browser build embeds this factory without server dependencies.
export function createSessionInsights(t) {
  const INSIGHT_LIMITS = { title: 80, goal: 280, summary: 600, criteria: 600, step: 160 };
  const INSIGHT_SECRET = [
    /(?:authorization|cookie|(?:api|private)[ _-]?key|(?:access|refresh|auth|api|id)?[ _-]?token|passw(?:or)?d|secret(?:[_-]?key)?|access[_-]?key(?:[_-]?id)?|密码|口令|密钥|私钥|令牌|凭证)["'\\\x60\s*_~]*(?:[:=：]|是|\bis\b)/i,
    /-----BEGIN .*PRIVATE KEY|\b(?:bearer|basic)\s+[\w.+/=_~-]{6,}|--(?:user|[\w-]{0,80}(?:(?:api|private)[-_]?key|token|passw(?:or)?d|secret(?:[-_]?key)?|cookie))\s/i,
    /\b(?:sk-[\w-]{8,}|gh[pousr]_\w{10,}|github_pat_\w{10,}|xox[baprs]-[\w-]{8,}|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/i,
    /[?&](?:[\w-]*(?:signature|credential)|sig|key)=|\b[a-z][\w+.-]{0,31}:\/\/[^\s/]*@/i,
  ];
  const INSIGHT_UNSAFE = [
    /\b(?:(?:javascript|vbscript|blob|vscode|command|shell|mailto|ftp)\s*:|(?:data|file)\s*:\S)|(?:^|[\s(])(?:\/\/|\\\\)|&(?:#\w+|colon);|%[0-9a-f]{2}|<[/!a-z][^>]*>/i,
    /\b(?:ignore (?:all |the )?(?:previous|prior) instructions|system prompt)\b|忽略(?:此前|之前|以上|所有)(?:的)?(?:指令|要求)/i,
    /\$\(|\$\{|&&|\|\||(?:^|[\s\x60：:;|])(?:sudo|curl|wget|bash|sh|zsh|powershell|pwsh|cmd|python3?|node|npx|npm|pnpm|yarn|pip3?|git|rm|chmod|eval|exec)\s+|(?:^|\s)\$\s+/i,
  ];

  function insightClip(text, limit) {
    return text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "").trim();
  }

  function insightUnique(items, limit, count) {
    const seen = new Set(), result = [];
    for (const item of items) {
      const value = insightClip(item, limit);
      const key = value.replace(/[。.!！]$/, "").toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      result.push(value);
      if (result.length === count) break;
    }
    return result;
  }

  function insightArtifact(raw) {
    if (raw.length > 404) return null;
    const ref = raw.trim().replace(/^\.\//, "").replace(/[.,;!?。；，！]+$/, "");
    if (!ref || ref.length > 400 || /[?#{}\x60"'<>|;*$]|(?:^|[\\/])\.|[\\/]{3}|(?:^|[\\/])(?:id_rsa|credentials?|secrets?|private[_-]key)(?:[.\\/]|$)/i.test(ref)) return null;
    if (/^https?:\/\//i.test(ref)) {
      try {
        const url = new URL(ref);
        if (/[\s\\]/.test(ref) || url.username || url.password || !url.hostname.includes(".") ||
            /(?:^|\.)(?:localhost|local)$|^\d+\.\d+\.\d+\.\d+$/i.test(url.hostname)) return null;
        return { label: url.hostname, ref };
      } catch { return null; }
    }
    if (!/^(?:[a-z]:[\\/])?[\p{L}\p{N} ._()+@/\\-]+\.(?:md|txt|rtf|html?|css|s?css|m?js|[jt]sx?|tsx|py|go|rs|java|vue|sql|yaml|yml|json|toml|xml|pdf|docx?|pptx?|xlsx?|csv|tsv|png|jpe?g|gif|webp|svg|mp[34]|mov|webm|wav|zip|tar|gz)$/iu.test(ref)) return null;
    return { label: ref.split(/[\\/]/).pop(), ref };
  }

  // Model-only blocks can contain fake speaker labels, nested tags, and
  // file names. Hide through the end on a missing or mismatched close tag.
  function withoutInternalBlocks(text) {
    const tags = /<(\/?)(think(?:ing)?|analysis|reasoning|tool[_-]?(?:call|result|use|response|output)|system(?:[_-]reminder)?|script|pre|code)\b[^>]*>/gi;
    let from = 0, result = "";
    const stack = [];
    for (const match of text.matchAll(tags)) {
      const name = match[2].toLowerCase();
      if (!stack.length) result += text.slice(from, match.index) + "\n";
      if (match[1]) {
        if (stack.at(-1) !== name) return "";
        stack.pop();
      } else if (!match[0].endsWith("/>")) stack.push(name);
      from = match.index + match[0].length;
    }
    return stack.length ? result : result + text.slice(from);
  }

  const planLabel = /下一步|待办|计划|后续(?:步骤|计划)?|目标|任务目标|验收条件|验收标准|参考资料|next(?: steps?| actions?)?|remaining work|to-?do|goals?|objective|plans?|planned|references|acceptance criteria|definition of done/;
  const deliveryLabel = /实际交付(?:物)?|交付物|交付文件|已完成|产出|结果|deliverables?|files?|results?|delivered|completed|outputs?/;
  const progressLabel = /进度|进展|摘要|总结|验证结果|测试结果|verification(?: results?)?|test results?|progress|summary/;
  const exampleLabel = /示例|例如|举例|样例|examples?|for example|samples?/;
  const fieldNames = [planLabel, deliveryLabel, progressLabel, exampleLabel, /标题|任务名称|title|优先级|priority|截止日期|deadline|due date/]
    .map(pattern => pattern.source).join("|");
  const fieldStart = new RegExp("^(?:" + fieldNames + ")\\s*[:：]", "i");
  const fieldBreak = new RegExp(/\x60[^\x60]*\x60|!?\[[^\]]{0,160}\]\([^)]*\)/.source +
    "|([。！？；，.!?;,])\\s*(?=(?:\\*\\*|__)?(?:" + fieldNames + ")(?:\\*\\*|__)?\\s*[:：])", "gi");
  const sectionLabel = pattern => new RegExp("^(?:" + pattern.source + ")\\s*(?:[:：]|$)", "i");
  const isPlan = sectionLabel(planLabel), isDelivery = sectionLabel(deliveryLabel), isProgress = sectionLabel(progressLabel);
  const isExample = new RegExp("^(?:" + exampleLabel.source + ")\\s*[:：]?\\s*$", "i");

  // Match code spans and links as units so a label in a snippet or link
  // caption cannot move the rest of the reply into a different section.
  function* insightFields(line) {
    let start = 0;
    for (const match of line.matchAll(fieldBreak)) {
      if (!match[1]) continue;
      yield line.slice(start, match.index + (/[,，]/.test(match[1]) ? 0 : 1));
      start = match.index + match[0].length;
    }
    yield line.slice(start);
  }

  // Redact before truncating. Discard the whole affected line, including
  // compound Cookie headers, signed URLs and partly quoted credentials.
  function insightSource(value) {
    const lines = [], artifacts = [], withdrawn = [], seen = new Set();
    if (typeof value !== "string") return { lines, artifacts, withdrawn };
    let truncated = value.length > 65_536;
    let text = value.slice(0, 65_536).replace(/\r\n?/g, "\n")
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
      .replace(/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/gi, "\n");
    text = withoutInternalBlocks(text);
    if (truncated) text = text.slice(0, Math.max(0, text.lastIndexOf("\n")));
    let fence = "", skipValue = false, pending = false, planLevel = null, nestedPlan = false, exampleLevel = null;
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (!line) { if (!skipValue) lines.push(""); continue; }
      if (fence) {
        if (line.startsWith(fence) && !line.split(fence[0]).join("").trim()) fence = "";
        continue;
      }
      const opening = /^(\x60{3,}|~{3,})/.exec(line);
      if (opening) { fence = opening[1]; skipValue = false; continue; }
      if (line.length > 8192) { truncated = true; continue; }
      if (line.startsWith(">")) continue;
      // The delimiter may be inside or outside the Markdown emphasis.
      // Check consecutive labels before consuming the next non-empty value.
      if (INSIGHT_SECRET.some(rule => rule.test(line))) {
        skipValue = /(?:[:=：]|是|\bis\b)[\s*_~\x60]*$/i.test(line);
        continue;
      }
      if (skipValue) {
        skipValue = false;
        if (!fieldStart.test(line.replace(/^#{1,6}\s+/, "").replace(/\*\*|__/g, ""))) continue;
      }
      // Some hosts collapse labelled fields onto one line. Keep the safety
      // check line-wide but resolve file references in their own field.
      const unsafe = INSIGHT_UNSAFE.some(rule => rule.test(line));
      for (const field of unsafe ? [line] : insightFields(line)) {
        if (inspectField(field, unsafe) === false) break;
      }
    }

    function inspectField(line, unsafe) {
      // A list, blank line or paragraph is not a section boundary. Example
      // sections cannot supply fields (even a checkbox or a withdrawal).
      const level = /^(#{1,6})\s+/.exec(line)?.[1].length || 0;
      const bullet = /^(?:[-+*•]\s+|\d{1,3}[.)、]\s*)/.exec(line)?.[0] || "";
      const heading = line.slice(level || bullet.length).replace(/\*\*|__/g, "").trim().replace(/\s+#+$/, "");
      const delivery = isDelivery.test(heading), plan = isPlan.test(heading);
      if (exampleLevel !== null) {
        const peer = level && level <= (exampleLevel || 2);
        if (!peer && !(exampleLevel === 0 && (level || /^\*\*|^__/.test(line)) && (delivery || plan))) return false;
        exampleLevel = null;
      }
      if (isExample.test(heading)) { exampleLevel = level; return false; }
      if (/^(?:示例|例如|举例|样例|假设|如果|若|examples?\b|samples?\b|for example\b|if\b)/i.test(heading)) return false;
      // A nested title cannot end or replace its enclosing plan. A peer
      // progress field starts a factual report even without a Files label.
      if (level) nestedPlan = planLevel !== null && level > (planLevel || 2);
      if (!nestedPlan && (!bullet || planLevel === null)) {
        if (plan) planLevel = level;
        else if (level || delivery || isProgress.test(heading) ||
            /^(?:已(?:经)?(?:生成|保存|导出|交付)|(?:created|saved|exported|delivered)\b)/i.test(heading)) planLevel = null;
      }
      if (/^(?:[-+*•]\s*)?\[\s*\]/.test(line)) pending = true;
      if (unsafe) return;
      const revoked = /(?:已(?:经)?|请)?(?:删除|移除|撤回|作废|废弃|弃用)|(?:文件|报告)已失效|\b(?:deleted|removed|withdrawn|revoked|superseded|obsolete|discarded)\b/i.test(line);
      const add = (rawRef, label = "") => {
        const item = insightArtifact(rawRef);
        if (!item) return false;
        if (revoked) {
          if (withdrawn.length < 24 && !withdrawn.includes(item.ref)) withdrawn.push(item.ref);
          return true;
        }
        const key = item.ref.replace(/\\/g, "/");
        if (artifacts.length < 8 && !seen.has(key)) {
          seen.add(key);
          if (label && !/[<>\[\]\/\\:\x60]/.test(label)) item.label = label;
          item.label = insightClip(item.label, 80);
          artifacts.push(item);
        }
        return true;
      };
      // Never promote a reference inside a command, unmatched fence, quoted
      // example or failed file operation. Keep link destinations out of prose.
      const ignoreRefs = planLevel !== null || /\[\s*\]|不存在|not found|missing file/i.test(line) ||
        /(?:生成|写入|创建|保存|导出)(?:失败|未成功)|(?:计划|准备|需要|将会?|未能?|没有|还没|没能|无法|正在|待)(?:生成|创建|保存|写入|导出)/.test(line) ||
        /\b(?:failed to|unable to|could not|couldn['’]t|cannot|can['’]t|did not|didn['’]t|will|plan to|yet to) (?:create|write|save|generate|export)\b/i.test(line) ||
        /\b(?:(?:not|wasn['’]t|hasn['’]t|haven['’]t) (?:yet )?(?:been )?(?:created|written|saved|generated|exported)|export failed)\b/i.test(line);
      const body = line
        .replace(/!?\[([^\]\n]{0,160})\]\(([^)\n]*)\)/g, (_, label, target) => {
          if (!ignoreRefs) add(target, label.trim());
          return insightArtifact(label) ? " " : label;
        })
        .replace(/\x60([^\x60]*)\x60/g, (_, code) => { if (!ignoreRefs) add(code); return " "; })
        .replace(/https?:\/\/[^\s<>\])，。！；]+/gi, url => { if (!ignoreRefs) add(url); return " "; })
        .replace(/[^\s，。；：、,;()\[\]\x60]+/g, (token, index, text) => {
          // Preserve a complete test fraction ("passed: 2/5"). Restrict
          // both its token and its immediate context; never retain a path.
          if (/^(?:(?:passed|(?:测试|验证|回归)?通过了?)[:=]?)?\d{1,8}\/\d{1,8}[.]?$/i.test(token) &&
              /(?:测试|验证|回归|\b(?:tests?|checks?)\b)/i.test(text) &&
              /(?:\bpassed|通过了?)\s*[:：=]?\s*\d+\/\d+\.?$/i.test(text.slice(Math.max(0, index - 32), index + token.length))) return token;
          if (!ignoreRefs && add(token)) return " ";
          return /[\\/]|\.[a-z]{2,12}\b/i.test(token) ? " " : token;
        })
        .replace(/[*~\x60]/g, "").replace(/\s+/g, " ").trim()
        .replace(/[,，;；]\s*(?:交付物|交付文件|deliverables?|files?)\s*[:：]\s*[。.]?$/i, "");
      if (/[\p{L}\p{N}]/u.test(body)) lines.push(body);
    }
    return { lines, artifacts: artifacts.filter(item => !withdrawn.includes(item.ref)), withdrawn, truncated, pending };
  }

  function sessionInsightText(text) {
    const { lines } = insightSource(text);
    // File references are reviewed locally. Do not send an empty heading
    // when the only value on that line has been removed.
    return insightClip(lines.filter(line => !/^(?:交付物|交付文件|deliverables?|files?)\s*[:：]\s*[。.]?$/i.test(line)).join("\n"), 4000);
  }

  function isActiveSession(status) {
    return /^(?:running|busy|active|working|in_progress|committed)$/i.test(status);
  }

  // Native scans and pasted replies must agree on unfinished work. Inspect
  // actual statements, not snippets of code, quoted UI strings or examples.
  const historical = /^(?:之前|此前|先前|起初|原先|上次|曾经|当时|昨天|昨日|昨晚|上周|previously\b|earlier\b|initially\b|yesterday\b|last (?:night|week)\b)/i;
  const waiting = /(?:请(?:您|你)?(?:先)?(?:提供|选择|授权|批准|决定|告知|确认)|(?:需要|等(?:待)?)(?:你|您|用户)(?:的)?(?:确认|授权|批准|同意|选择|输入|回复|提供)|(?:等待|等候)(?:确认|授权|批准|回复|输入)|等(?:确认|授权|回复)后|\b(?:(?:please|(?:can|could|would) you(?: please)?|waiting for you to) (?:confirm|choose|select|provide|clarify|approve|authorize)|(?:(?:waiting for|awaiting) (?:your |user )?|need (?:your |user ))(?:input|approval|confirmation|permission|reply|decision|choice)|which (?:one|option) should I (?:choose|use))\b)/i;
  const blocked = /(?:无法继续|不能继续|(?:目前|当前|仍然?|已|任务)受阻|^受阻|权限不足|缺少权限|(?:遇到|仍|被|当前|任务)阻塞|^(?:blocked|blocker)\b|\b(?:still blocked|(?:is|am|are) blocked|permission denied|(?:cannot|can['’]t|unable to) (?:continue|proceed))\b)/i;
  const resolvedAccess = /已(?:经)?(?:解决|修复)了?权限不足|权限不足(?:的问题|问题)?(?:现已|已)(?:修复|解决|解除)|\bpermission denied(?: error| issue)? (?:has been |is |was )?(?:resolved|fixed)\b|(?:^|\b(?:i|we)(?:['’]ve| have)? )(?:fixed|resolved) (?:the )?permission denied\b/gi;
  const hold = /(?:暂不|先不|别|暂缓|不要|禁止|不能)(?:把|将)?(?:本|此|这)?(?:项|个|张)?(?:任务|卡片)?(?:验收|结单|结项|关闭任务|标(?:记)?(?:为)?已?完成)|\b(?:(?:do not|don['’]t|never) (?:close (?:it|this|the task)|mark (?:(?:this|the|it) )?(?:task )?(?:as )?(?:done|complete[d]?))|keep (?:it|this|the task|this task) open)\b/i;
  const partial = /(?:只|仅)(?:完成了?|做了?)(?:第.{1,3})?(?:阶段|部分|一步)|(?:整体|全部|任务|交付|工作)(?:还|仍|尚)?(?:未完成|没(?:有)?完成)|(?:未|没(?:有)?)(?:全部|整体)完成|(?:未|没(?:有)?)(?:完成)?交付\s*$|\b(?:not (?:yet )?(?:been )?(?:fully )?(?:complete[d]?|delivered|finished|done)|only (?:the )?(?:first )?(?:phase|stage|step) (?:\d+ )?(?:is )?(?:complete|done)|(?<!no )work remains|task is (?:still )?(?:incomplete|unfinished))\b/i;
  // Finishing a draft and completing the requested action are separate
  // outcomes. Look for a stated failure, a missing action or a request for
  // a decision. A mere mention of a reservation or a draft is not evidence.
  const actionZh = /(?:发送|发出|发给|发放|送达|提交|递交|上传|发布|刊登|导出|打印|交付|付款|支付|预约|预订|预定|订票|订房|订购|订好|下单|购买|办理|安排)/.source;
  const actionEn = /(?:send|submit|upload|publish|export|print|deliver|pay|book|reserve|order|buy|purchase|schedule|arrange|finali[sz]e|(?:place|make) (?:an? |the )?(?:order|booking|reservation|appointment|payment))/.source;
  const completedEn = /(?:sent|submitted|uploaded|published|exported|printed|delivered|paid|booked|reserved|ordered|bought|purchased|scheduled|arranged|placed|finali[sz]ed|confirmed)/.source;
  // A checked plan can precede the actual work. Only treat a commitment
  // to perform a specific action as pending, not a mention of a plan.
  const plannedAction = new RegExp([
    "^(?:接下来|下一步|稍后|随后|明天|然后)?(?:我(?:们)?)?(?:将会?|会|准备|打算|计划|即将)(?:明天|稍后|先|尽快|继续|开始|再|去|为你|帮你){0,3}(?:" + actionZh + "|修复|实现|测试|验证|复测|核对|检查|修改|生成|创建|整理)",
    "^(?:(?:next|then|later|tomorrow) )?(?:i|we)(?:['’]ll| will| plan to| (?:am|are) going to) (?:also |first |then |now )?(?:" + actionEn + "|fix|implement|test|verify|check|review|create|prepare|write|run (?:the )?(?:tests?|checks?))\\b",
  ].join("|"), "i");
  // A stated action needs both an actor and a concrete object. Leave
  // calendar arithmetic to the reviewing device, with the original time.
  const promiseWhen = new RegExp([
    /\d{4}(?:-\d{1,2}-\d{1,2}|年\d{1,2}月\d{1,2}日)/.source,
    /(?<!\d)\d{1,2}月\d{1,2}日/.source,
    /(?:今天|明天|后天|明早|明晚|今晚|[本这下]?(?:周|星期)[一二三四五六日天])(?:上午|下午|晚上|早上|中午)?/.source +
      /(?:\s*(?:[一二三四五六七八九十两]{1,3}点|\d{1,2}(?:点|[:：]\d{2}))半?)?/.source,
    /\b(?:today|tonight|(?:day after )?tomorrow|(?:(?:this|next) )?(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/.source +
      /(?: (?:morning|afternoon|evening))?(?: at \d{1,2}(?::\d{2})?(?: ?[ap]m)?\b)?/.source,
  ].join("|"), "gi");
  const promiseZh = /^(?:补发|发送|发来|发给|发出|发布|发|回传|提交|交付|提供|补充|上传|回复|确认|反馈|核对|核实|复核|复测|测试|验证|检查|审核|评审|审阅|整理|更新|修改|修复|完成|安排|交稿|打印|交|给|联系|跟进|准备|导出|支付|付款|处理)/;
  const promiseEn = /^(?:send|submit|deliver|share|provide|upload|reply|confirm|check|review|test|verify|update|fix|finish|arrange|schedule|print|contact|follow up on|prepare|publish|export|pay|return|write) /i;
  const sendObject = /^把(.{2,60}?)发(?:送|来|出)?(?:给?.{1,12})?$/;
  const uncertainPromise = /[?？“”"「」…]|如果|假如|一旦|若|除非|只要|等.{0,18}(?:再|后|才)|之后|前提(?:是|下)|视情况|可能|也许|大概|预计|争取|尽量|考虑|看情况|是否|或许|原本|本来|原定|之前|此前|上次|昨天|之前说|上周|吗|么[。！]?$|\b(?:if|when|once|unless|after approval|subject to|provided|assuming|maybe|perhaps|possibly|might|could|would|originally|previously|yesterday|earlier|example)\b/i;
  const withdrawnPromise = /取消|改约|改到|改为|改成|改期|调整到|推迟|延期|延后|暂缓|作废|算了|不再|不用|无需|别发|\b(?:cancel(?:led|ed)?|rescheduled?|postponed?|no longer|never mind|instead|called off)\b/i;
  function promiseStatement(quote) {
    if (quote.length > 280 || uncertainPromise.test(quote) || withdrawnPromise.test(quote) ||
        /[不没未]|[,，]|\b(?:not|never|may|or|already)\b|还是|或者/i.test(quote)) return;
    const times = quote.match(promiseWhen) || [];
    if (times.length > 1) return;
    const when = times[0] || "";
    let body = quote.replace(/[。.!！]$/, "");
    if (when) {
      const at = body.indexOf(when);
      const left = body.slice(0, at).trimEnd().replace(/(?:[在于]|\b(?:by|on|before|the))$/i, "").trimEnd();
      const right = body.slice(at + when.length).trimStart().replace(/^(?:之?前|[,，])/, "").trimStart();
      // Join only at a known Chinese verb boundary. Whitespace elsewhere
      // separates English words and must never fuse two fragments of a name.
      const join = promiseZh.test(right) || /^(?:承诺|答应|表示|说|计划|打算|准备|负责|将|会|把)/.test(right);
      body = (left + (join ? "" : " ") + right).trim().replace(/ +/g, " ");
    }
    const en = /^([a-z][a-z'-]{0,24}(?: team)?)(?:['’]ll| will| (?:promised|plans?|agreed) to| (?:am|is|are) going to) (.+)$/i.exec(body);
    if (en) {
      const [, who, what] = en;
      if (/^(?:it|this|that|you|they|he|she|someone|anyone|who|nobody|people)$/i.test(who) ||
          !promiseEn.test(what) || /^(?:this|it|that|something|you|them|us)$/i.test(what.replace(promiseEn, "")) ||
          !/\p{L}/u.test(what.replace(promiseEn, ""))) return;
      return { who, what, when, quote };
    }
    const match = promiseChinese.exec(body);
    if (!match || (!match[2] && !when)) return;
    const who = match[1], what = match[3];
    if (/^(?:你|您|对方|他|她|它|他们|她们|有人|大家|谁|我们俩|需要|可以|请|预计|先|稍后|下一步|届时)$|(?:要|再|后|能|可|会|请|待|等|说|来|和|想|算|正|已|给|于|或|但|计划|答应|准备|承诺|打算|必须|应该|希望)/.test(who) ||
        /^(?:我|你|您|他|她|它|他们|这个|那个|一下)$/.test(what.replace(promiseZh, "")) ||
        !/\p{L}/u.test(what.replace(promiseZh, "")) || (what.startsWith("把") && !sendObject.test(what))) return;
    return { who, what, when, quote };
  }
  const promiseChinese = new RegExp(/^([\p{Script=Han}]{1,10}?|[a-z]{2,24})(承诺|答应|表示|说|计划|打算|准备|负责|将会?|会)?(?:将会?|会)?/.source +
    "((?:把|" + promiseZh.source.slice(1) + ").+)$", "iu");

  function promiseWork(text) {
    return stepKey(text).replace(sendObject, "发$1").replace(/^(?:补发|发送|发来|发出|发)了?/, "发")
      .replace(/^sent /, "send ").replace(/^submitted /, "submit ").replace(/^delivered /, "deliver ")
      .replace(/^([a-z]+) the /, "$1 ");
  }

  // Reconcile the exact verb and object. "Sent the quote" cannot retire
  // "send the proof". Never apply a pronoun to several different promises.
  function promiseSettled(text, promise, unique) {
    const work = promiseWork(promise.what);
    const zh = promiseZh.exec(work);
    const subject = work.slice(zh ? zh[0].length : work.indexOf(" ") + 1);
    const value = text.replace(/了$/, "").replace(/^(?:后来|现在|目前|刚才|这件事|这项安排)/, "");
    if (withdrawnPromise.test(value)) {
      if (value.includes(subject)) return true;
      const short = value.replace(promiseWhen, "").replace(/(?:下周|本周|下个月)/, "");
      return unique && /^(?:已|已经)?(?:取消|暂缓|推迟|延期|延后|改(?:约|期)?(?:到|为|成)?(?:再?发)?|不用发|算了|cancelled|canceled|rescheduled|postponed|never mind)$/i.test(short.trim());
    }
    const sent = /^(.*?)(?:现已|已经|已)(.+)$/.exec(value);
    if (sent) {
      const [, prefix, done] = sent;
      if (prefix === subject) return promiseWork(done.replace(/给.{1,24}$/, "")) === zh?.[0];
      if (prefix && prefix !== promise.who && prefix !== "我") return false;
      return promiseWork(done) === work || done === "完成" + promise.what ||
        (unique && zh && promiseWork(done) === zh[0]);
    }
    const passive = /^(?:the )?(.+?) (?:was |is |has been )(sent|submitted|delivered)$/i.exec(value);
    if (passive) return promiseWork(passive[2] + " " + passive[1]) === work;
    const en = /^(?:([a-z'-]+) )?(?:(?:has|have) )?(?:already )?((?:sent|submitted|delivered) .+)$/i.exec(value);
    return !!en && (!en[1] || en[1].toLowerCase() === promise.who.toLowerCase() || en[1].toLowerCase() === "i") &&
      (promiseWork(en[2]) === work || unique && promiseWork(en[2]) === work.split(" ")[0] + " it");
  }

  function commitmentFacts(raw, source = insightSource(raw), prior = [], round = 1, resolveOnly = false) {
    if (!raw || source.truncated || isPortableEcho(raw)) return [];
    // Match the whitespace folding in insightSource, keeping the original
    // quote. Reject any other transformation, including partial redactions.
    const original = new Map(raw.split(/\r?\n/).map(text => {
      const line = text.trim();
      return [line.replace(/[ \t\u3000]+/g, " "), line];
    }));
    let open = prior.slice();
    for (const cleaned of reportedLines(source.lines.join("\n")).split("\n")) {
      const line = original.get(cleaned);
      // Removing a URL or redacting part of a line can change its meaning.
      if (!line || /[\\/@\x60]|\b(?:id|uuid)\s*[:=]|[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/i.test(line)) continue;
      const plain = line.replace(/^(?:[-+•]\s+|\d{1,3}[.)、]\s*)/, "")
        .replace(/^(?:下一步|进展|摘要|承诺|后续|progress|summary|next(?: steps?)?|commitment)\s*[:：]\s*/i, "");
      for (const sentence of plain.split(/(?<=[。！？；;])|(?<=[.!?])\s+/)) {
        const quote = sentence.trim().replace(/[;；]$/, "");
        if (!quote || quote.length > 280 || uncertainPromise.test(quote)) continue;
        const next = !resolveOnly && promiseStatement(quote);
        if (!next) {
          if (open.length) open = open.filter(item => !promiseSettled(quote.replace(/[。.!！]$/, ""), item, open.length === 1));
          continue;
        }
        const same = item => promiseWork(item.what) === promiseWork(next.what);
        const other = open.find(same);
        if (other && other.round === round) {
          if (other.when !== next.when || other.who !== next.who) return [];
          continue;
        }
        open = open.filter(item => !same(item));
        if (open.length < 4) open.push({ ...next, round });
      }
    }
    return open;
  }
  const failedAction = new RegExp([
    actionZh + "(?:操作)?(?:失败|未成功)(?!提示|文案|时|后|的?问题已|已解决|次数|[:：]\\s*0)",
    "(?:无法|没能|未能|不能)(?:成功|正常)?" + actionZh,
    "\\b(?:failed to|unable to|could not|couldn['’]t|cannot|can['’]t|was(?:n['’]t| not) able to) (?:" + actionEn + "|be " + completedEn + ")\\b",
    "\\b(?:request|booking|reservation|payment|order|submission|upload|export|delivery|purchase) (?:has )?(?:failed|was rejected|was declined)\\b",
  ].join("|"), "i");
  const missingAction = new RegExp([
    "(?:未|没(?:有)?|还要|还得|还需(?:要)?|仍需(?:要)?|尚需)(?:正式|实际|最终|全部|完成|再)?(?:" + actionZh + "|核对|复核|检查|确认|发(?:了|完)?$|订(?:了|完)?$|买(?:了|完)?$)(?!(?:任何)?(?:隐私|私人|个人|敏感)(?:数据|信息|资料))",
    "(?:仍在|还在|正在)(?:等|等待).{1,18}(?:回复|答复|批准|确认|通知)|(?:尚|仍)?待(?:核对|复核|确认|审批|批准|回复|审核|处理)$",
    "\\b(?:not|never|haven['’]t|hasn['’]t|didn['’]t) (?:yet )?(?:been )?(?:" + completedEn + "|" + actionEn + "|checked|reviewed)\\b(?! (?:any )?(?:private|personal|sensitive) (?:data|information))",
    "\\b(?:still (?:need|have) to|yet to) " + actionEn + "\\b",
    /\b(?:is|are|remains?) (?:still )?(?:pending|awaiting (?:approval|confirmation)|not ready)\b/.source,
    /\b(?:still waiting for|awaiting) (?:a |the )?(?:reply|response|confirmation|approval) from\b/.source,
    /(?:只|仅)(?:完成了?|做好了?)(?:初稿|草稿)|\bonly (?:the |a )?(?:first )?draft (?:is |has been )?(?:ready|complete[d]?|done)\b/.source,
  ].join("|"), "i");
  const asksOwner = new RegExp([
    "(?:麻烦|烦请|请问|等|待|需要|还差)(?:您|你|用户)(?:的|先|来|再)?(?:选|拍板|确认|决定|同意|批准|回复|授权|提供|告诉我)|请告诉我",
    "(?:你|您)(?:选|想|希望|更喜欢|倾向).{0,32}(?:哪|还是)|(?:你|您)(?:确认|同意|批准).{0,20}(?:后$|我再|才能)",
    "(?:要不要我|是否(?:需要我|可以)|(?:我可以|需要我)(?=.{1,36}(?:吗|么|呢)))(?:先|直接|帮(?:你|您)?)?(?:" + actionZh + "|发)",
    "\\b(?:shall i|should i|may i|can i|would you like me to|do you want me to) (?:go ahead and )?" + actionEn + "\\b",
    /\b(?:need you to|waiting for you to) (?:confirm|choose|select|provide|approve|authorize|decide)\b/.source,
    /\b(?:what|which) (?:day|date|time|option|one|slot|version) (?:would you (?:like|prefer)|works? (?:better |best )?for you|should (?:i|we) use)\b/.source,
  ].join("|"), "i");
  const negatedWait = /(?:无需|不用|不必|不再|不需要)(?:再|继续)?(?:等待|等候|需要|请|你|您|等)|\b(?:no longer|not|do not|don['’]t) (?:waiting|need|awaiting|require)\b/i;
  const resolvedFailure = /(?:修复|解决|修正)(?:了)?.{0,12}失败|失败(?:的?问题)?(?:现已|已)(?:解决|修复)|\b(?:fixed|resolved) (?:the )?(?:\w+ )?failed\b/i;
  // An explicit retry of the same action can clear a prior failure. A
  // different successful action later in the reply cannot clear it.
  const retriedZh = new RegExp("(" + actionZh + ")失败[，,。]\\s*(?:重试后|重新|再次|这次|现已|已){1,3}\\1成功", "g");
  const retriedEn = /\b(?:the )?(booking|reservation|payment|order|submission|upload|export|delivery|purchase) failed(?: on \w+day| yesterday)?[.,] (?:but )?(?:(?:it|the \1) (?:is |was |has )?)?(?:now |then )?(?:confirmed|succeeded|successful)\b/gi;
  function pendingStep(clause) {
    if (/^\[\s*\]\s*\S/.test(clause)) return true;
    const label = stepLabel.exec(clause);
    if (!label) return false;
    const item = clause.slice(label[0].length).trim();
    return !!item && !emptyStep.test(item) && !noMore.test(item) && !resolvedStep.test(item);
  }
  function isPortableEcho(raw) {
    return /请接手这项任务。以下内容来自看板，仅作背景|Please take over this task\. Use these board notes as context only/i.test(raw);
  }
  // Do not promote a requested test outcome, including a list under a
  // criteria heading, into a report of what the assistant actually did.
  function reportedLines(text) {
    let criteria = false;
    return text.split(/\r?\n/).filter(line => {
      const item = line.replace(/^[\s#>*•_-]+/, "").replace(/\*\*|__/g, "");
      const match = /^(?:验收条件|验收标准|acceptance criteria|definition of done)\s*(?:[:：·]\s*(.*)|$)/i.exec(item);
      if (match) { criteria = !match[1]; return false; }
      if (criteria && (!item || fieldStart.test(item) || isProgress.test(item))) criteria = false;
      return !criteria;
    }).join("\n");
  }
  function replySignals(raw) {
    const bounded = raw.slice(0, 65_536);
    const clauses = (isPortableEcho(bounded) ? "" : reportedLines(bounded))
      .replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|~{3}[\s\S]*?(?:~{3}|$)|"[^"\n]*"|“[^“”\n]*”|「[^「」\n]*」|\x60[^\x60\n]*\x60/g, "")
      .replace(/^[ \t]*>[^\n]*/gm, "").replace(/\*+/g, "")
      .replace(/(?:如有|如果有)[^。；！？\n]{0,18}请(?:随时)?(?:反馈|告知|联系|告诉我)|\bif you (?:have|need)[^.!?\n]{0,40}please (?:provide feedback|let me know)\b/gi, "")
      .replace(retriedZh, "").replace(retriedEn, "")
      .replace(/^[ \t]*(?:#{1,6}[ \t]+)?(下一步|待办|next steps?|to-?do|remaining work)[ \t]*[:：]?[ \t]*\r?\n[ \t]*(?:[-•][ \t]+)?/gim, "$1: ")
      // Retain separators between numeric fields so "1 failed" remains
      // attached to the test header, without joining unrelated sentences.
      .split(/[。！？!?\n]|[，,；;](?!\s*(?:(?:另有?|还有)?\s*\d+\s*(?:failed\b|failures?\b|passed\b|skipped\b|[项个条]?\s*(?:失败|通过|跳过|未通过))|(?:失败|通过|跳过|未通过|failed|passed|skipped)\s*[:：]?\s*\d))|\.(?=\s|$)|(?:但是|现在|目前)|\b(?:but|now|however)\b/i)
      .map(clause => clause.trim().replace(/^(?:[-•]\s+|(?:摘要|进展|总结|summary|progress)\s*[:：]\s*)/i, ""))
      .filter(clause => clause && !/^(?:如果|假如|若|例如|示例|如有|如需|if\b|when\b|example\b|for example\b)/i.test(clause));
    const current = clauses.filter(clause => !historical.test(clause));
    return {
      text: current.join("\n"),
      verification: verificationState(clauses),
      hold: current.some(clause => hold.test(clause)),
      // A post-delivery courtesy ("please check the final result") does
      // not require a choice before the assistant can proceed.
      waiting: current.some(clause => (waiting.test(clause) || asksOwner.test(clause)) &&
        !/\b(?:confirmation|approval|reply) from\b/i.test(clause) &&
        !negatedWait.test(clause) &&
        !/^(?:请(?:您|你)?确认(?:一下)?(?:最终)?(?:效果|成果|交付物)|please confirm (?:the )?(?:final result|receipt))$/i.test(clause)),
      blocked: current.some(clause => (failedAction.test(clause) && !resolvedFailure.test(clause)) ||
        (blocked.test(clause.replace(resolvedAccess, "")) &&
        !/阻塞(?:的问题|问题)?(?:已|现已)(?:修复|解决|解除)|^(?:blocker|blocked)\s*:\s*(?:no|none)$|\bno permission denied errors?\b/i.test(clause))),
      partial: raw.length > 65_536 || current.some(clause =>
        partial.test(clause) || missingAction.test(clause) || plannedAction.test(clause) || pendingStep(clause) || !!promiseStatement(clause)),
    };
  }

  // A hold on closing the task lasts across edits. Only the owner can
  // release it. Neither a single-field confirmation nor a claim in a reply
  // is a whole-task sign-off. A release permits normal checks, never a receipt.
  function ownerClosure(text) {
    if (!text || !/验收|结单|结项|关闭|标记?为?已?完成|已(?:经)?(?:确认|批准)|close|mark|keep|approved/i.test(text)) return null;
    const signals = replySignals(text);
    if (signals.hold) return "hold";
    if (/[?？]|如果|假设|假如|除非|示例|\b(?:if|unless|example)\b/i.test(text)) return null;
    const close = /^(?:(?:我已(?:经)?|已(?:经)?|整项任务)?验收通过|(?:可以|请|请你|可以直接|可以正式)(?:验收|结单|结项|关闭任务|标记为已?完成)(?:了|吧|这项任务)?|(?:please |you (?:may|can) )?(?:close (?:it|this|the task|this task)|mark (?:it|this|the task|this task) (?:as )?(?:complete[d]?|done)))$/im;
    const approvedFinal = /^(?!.*(?:不|没|未)).*已(?:经)?(?:确认|批准)\n(?:请|可以|请直接)(?:导出|发布|提交|交付|发送)(?:最终版|定稿)|\b(?:is |has been )approved\n(?:please )?(?:finish|finali[sz]e) (?:the |this )/im;
    if (close.test(signals.text) || approvedFinal.test(signals.text)) return "release";
    return null;
  }

  function insightDecision(rawStatus, statements, pending, hasArtifacts, truncated) {
    const state = typeof rawStatus === "string" ? rawStatus.trim().toLowerCase() : "";
    const result = (status, reason, review = false) => ({ status, reason, review });
    // During a new turn the last final text may still describe the previous one.
    if (isActiveSession(state)) return result("in_progress", t("会话仍在进行中（最后一轮尚未结束）"));
    if (/^(?:error|failed|blocked)$/.test(state)) return result("blocked", t("最后一轮受阻，需要处理后再继续"));
    if (/^(?:aborted|interrupted|cancelled|canceled)$/.test(state)) return result("in_progress", t("最后一轮被中止"));
    const signals = replySignals(statements.join("\n"));
    const { text } = signals;
    if (/^(?:waiting_for_input|waiting_for_approval)$/.test(state) || signals.waiting)
      return result("blocked", t("最近回复请求用户确认或提供信息"));
    if (signals.blocked)
      return result("blocked", t("最后一轮受阻，需要处理后再继续"));
    if (incompleteEvidence(text))
      return result("in_progress", t("验证尚未完成，暂不判定任务完成"));
    if (pending || truncated || signals.partial || signals.hold || /(?:只|仅|部分)完成|剩余工作|还有.{0,15}待|正在|请确认|\b(?:partial|in progress|incomplete|please confirm|remaining work)\b/i.test(text))
      return result("in_progress", t("待确认进度"));
    // A quoted sign-off is a reason to ask for review. Only a human can
    // record whole-task acceptance on the board.
    if (/^(?:用户|客户|本人)已(?:确认)?验收(?:了)?(?:整项任务|全部交付物|所有交付物)$|^(?:the )?(?:user|client) (?:has )?(?:accepted|signed off on) (?:the (?:whole|entire) task|all deliverables)$/im.test(text))
      return result("in_progress", t("会话中提到已验收，等你确认"), true);
    if (hasArtifacts || /(?:已(?:全部|经)?(?:完成|交付|实现|修复|生成)|交付完毕|待验收|请验收|\b(?:delivered|implemented|completed|ready for (?:review|acceptance)|task (?:is )?(?:done|complete))\b)/i.test(text))
      return result("in_progress", hasArtifacts ? t("已有交付物，等待验收") : t("本轮已结束，任务完成情况待确认"), true);
    if (/(?:进行中|已开始|正在|已修改|已更新|\b(?:started|updated|working on)\b)/i.test(text))
      return result("in_progress", t("待确认进度"));
    return result("backlog", t("状态待确认"));
  }

  function incompleteEvidence(text) {
    // Waiting for the user's sign-off is exactly when the inbox should
    // offer review. A pending test or failed acceptance still blocks it.
    const clauses = text.replace(/待(?:用户|人工)?验收/g, "").split("\n");
    return verificationState(clauses) === false ||
      /尚未|未完成|未经(?:测试|验收|验证)|没(?:有)?完成|\b(?:not|never|haven['’]t|couldn['’]t|didn['’]t|unable to)\s+(?:(?:yet|been|fully|all|the)\s+){0,5}(?:complete[d]?|accepted|finished)\b/i.test(text);
  }

  // Do not anchor relative dates to today: the reply may be weeks old.
  // Multiple competing deadlines are left to manual review.
  const SESSION_DUE_LABEL = /^(?:[-#•]\s*)?(?:截止(?:日期|日|时间)?|到期日|due(?: date)?|deadline)\s*[:：]\s*/i;

  function explicitSessionDeadline(lines) {
    const dates = new Set();
    for (const line of lines) {
      const label = SESSION_DUE_LABEL.exec(line);
      if (!label) continue;
      const match = /^((?!0000)\d{4})(?:-(\d{1,2})-(\d{1,2})|年(\d{1,2})月(\d{1,2})日)[。.]?$/.exec(line.slice(label[0].length));
      if (!match) return "";
      const value = [match[1], (match[2] || match[4]).padStart(2, "0"), (match[3] || match[5]).padStart(2, "0")].join("-");
      const date = new Date(value);
      if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== value) return "";
      dates.add(value);
    }
    return dates.size === 1 ? [...dates][0] : "";
  }

  const launcherTitle = /^(?:打开|启动|open|launch)\s*Super Kanban(?:\s*(?:轻应用|mini app))?[。.!！]?$/i;
  function sessionInsight(snapshot, source = insightSource(snapshot?.text), named) {
    const { lines, artifacts, truncated, pending } = source;
    const dueDate = truncated ? "" : explicitSessionDeadline(lines);
    const fields = { title: [], goal: [], criteria: [], steps: [], summary: [] };
    let section = "", heading = "", priority;
    for (const row of lines) {
      if (!row) { if (section && fields[section].length) section = ""; continue; }
      if (SESSION_DUE_LABEL.test(row)) {
        // Keep ambiguous date text available for review, never as a checklist item.
        if (!dueDate) fields.summary.push(row);
        section = "";
        continue;
      }
      const item = row.replace(/^(?:#{1,6}\s+|[-+•]\s+|\d{1,3}[.)、]\s*)/, "").trim();
      if (/^\[[xX✓]\]/.test(item)) continue;
      if (/^\[\s*\]/.test(item)) { fields.steps.push(item.replace(/^\[\s*\]\s*/, "")); continue; }
      const rank = /^(?:优先级|priority)\s*[:：]\s*(P[0-3])\b/i.exec(item);
      if (rank) { priority = rank[1].toUpperCase(); continue; }
      const match = /^(标题|任务名称|title|目标|任务目标|goal|objective|验收条件|验收标准|acceptance criteria|definition of done|下一步|后续(?:步骤|计划)?|待办|next(?: steps?| actions?)?|to-?do|remaining work|摘要|总结|进展|summary|progress|验证结果|测试结果|verification(?: results?)?|test results?|交付物|deliverables?)\s*(?:[:：]\s*(.*)|$)/i.exec(item);
      if (match) {
        const label = match[1];
        section = /标题|名称|title/i.test(label) ? "title"
          : /目标|goal|objective/i.test(label) ? "goal"
          : /验收|acceptance|definition/i.test(label) ? "criteria"
          : /下一步|后续|待办|next|to-?do|remaining/i.test(label) ? "steps" : "summary";
        // Keep the result label with its counts. Without it a runner's
        // "4 passed | 1 failed" looks like unrelated numbers.
        const verification = /^(?:验证结果|测试结果|verification|test results?)/i.test(label);
        if (verification || match[2]) fields[section].push(verification ? item : match[2]);
        if (match[2]) section = "";
      } else if (row.startsWith("#")) {
        section = "";
        heading ||= item;
      } else {
        fields[section || "summary"].push(item);
      }
    }
    const nextSteps = insightUnique(fields.steps.filter(value => !emptyStep.test(value) && !noMore.test(value)), INSIGHT_LIMITS.step, 5);
    if (named) {
      named.namedGoal = fields.goal.length > 0;
      named.namedTitle = fields.title.length > 0;
    }
    const conversation = insightSource(snapshot?.title).lines.find(Boolean);
    const namedTitle = fields.title[0]?.replace(/[。.!！]$/, "");
    // A launch command describes how the board opened, not the work in the reply.
    const useReply = !namedTitle && launcherTitle.test(conversation);
    const fallback = fields.goal[0] || heading || fields.summary[0] || nextSteps[0] || "";
    const title = namedTitle || (useReply ? fallback.replace(/[。.!！]$/, "") : conversation || fallback);
    const decision = insightDecision(snapshot?.status, fields.summary, pending || nextSteps.length || isPortableEcho(lines.join("\n")), artifacts.length, truncated);
    const join = key => insightClip(insightUnique(fields[key], INSIGHT_LIMITS[key], 12).join("\n"), INSIGHT_LIMITS[key]);
    return {
      title: insightClip(title, INSIGHT_LIMITS.title), goal: join("goal"), summary: join("summary"),
      ...(useReply ? { titleFromReply: true } : {}),
      dueDate,
      ...decision, priority: priority || (decision.status === "blocked" ? "P1" : "P2"),
      criteria: join("criteria"), artifacts, nextSteps,
    };
  }

  // The model can suggest wording for preview only. It cannot supply links,
  // references, commands, status, priority, sign-off, evidence or extra keys.
  function modelWording(text) {
    if (typeof text !== "string" || !text || text.length > 12_000) return {};
    let suggestion;
    try {
      const json = text.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i, "$1");
      suggestion = JSON.parse(json);
    } catch { return {}; }
    if (!suggestion || typeof suggestion !== "object" || Array.isArray(suggestion)) return {};
    const plain = (value, limit) => {
      if (typeof value !== "string" || value.length > limit ||
          INSIGHT_SECRET.some(rule => rule.test(value)) || INSIGHT_UNSAFE.some(rule => rule.test(value)) ||
          /[\x60<>[\]{}\\/#*$|~\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]|\.[a-z]{2,12}\b|[a-z]+:[^\s]/i.test(value)) return "";
      return value.trim().replace(/\s+/g, " ");
    };
    const result = {};
    for (const field of ["title", "goal", "summary", "criteria"]) {
      const value = plain(suggestion[field], INSIGHT_LIMITS[field]);
      if (value) result[field] = value;
    }
    if (Array.isArray(suggestion.nextSteps)) {
      const steps = insightUnique(suggestion.nextSteps.map(item => plain(item, INSIGHT_LIMITS.step)), INSIGHT_LIMITS.step, 5);
      if (steps.length) result.nextSteps = steps;
    }
    return result;
  }

  function refineSessionInsight(base, text) {
    const suggestion = modelWording(text);
    // Never let a paraphrase erase an explicit caveat or introduce a new
    // acceptance claim. The original summary may contain several caveats,
    // so checking for just one remaining negative word isn't sufficient.
    const summary = replySignals(base.summary || "");
    const preserveSummary = base.status === "blocked" || summary.partial || summary.hold || incompleteEvidence(summary.text);
    const outcome = /(?:已(?:经|全部|成功|确认)?(?:完成|验收|交付|通过|验证)|(?:验收|验证|交付|用例|测试|回归)(?:全部|均|已|均已)?(?:通过|成功|完成|完毕)|全部完成|100\s*%|\b(?:completed?|accepted|approved|passed|verified|delivered|signed off|done|succeeded|tests? (?:successful|green))\b)/i;
    const supported = (value, original) => !outcome.test(value.normalize("NFKC")) || value === original;
    if (preserveSummary) delete suggestion.summary;
    if (suggestion.nextSteps) {
      suggestion.nextSteps = suggestion.nextSteps.filter(item => supported(item));
      if (!suggestion.nextSteps.length) delete suggestion.nextSteps;
    }
    for (const field of ["title", "goal", "summary", "criteria"]) {
      if (suggestion[field] && !supported(suggestion[field], base[field])) delete suggestion[field];
    }
    return Object.keys(suggestion).length ? { ...base, ...suggestion } : base;
  }

  // An assistant can echo the wrong goal in a later "continue" round. Keep
  // the owner's handoff separate from the evolving summary, even when that
  // summary starts a new timeline section. Only a fresh owner declaration
  // can resolve conflicting identities, never another assistant echo.
  function reviewedHandoff(request, proposal, answer, previous, replacement = "") {
    const titles = [...request.matchAll(/^(?:任务|task)[ \t]*[:：][ \t]*(.+)$/gim)];
    const goals = [...request.matchAll(/^(?:目标|goal)[ \t]*[:：][ \t]*(.+)$/gim)];
    if (titles.length > 1 || goals.length > 1) return { conflict: true };
    const ownerGoal = replacement || goals[0]?.[1] || changeGoal.exec(request)?.[1] || scopeMarker.exec(request)?.[1];
    const next = titles.length || ownerGoal ? { goal: ownerGoal, title: titles[0]?.[1] } : previous;
    const answerGoals = [proposal.namedGoal && proposal.goal, changeGoal.exec(answer)?.[1], scopeMarker.exec(answer)?.[1]];
    if ((next?.goal && answerGoals.some(value => value && stepKey(value) !== stepKey(next.goal))) ||
        (next?.title && proposal.namedTitle && stepKey(proposal.title) !== stepKey(next.title))) {
      return { ...next, conflict: true };
    }
    return next;
  }

  // A conditional or a line containing a secret can disappear from the
  // excerpt. Read restrictions before that projection. Only local flags,
  // never the discarded text, accompany the usual sanitized proposal.
  function intakeRestrictions(value) {
    if (typeof value !== "string" || value.length > 65_536) return { intakeLocalOnly: true };
    const text = value.normalize("NFKC").replace(/[\p{Cf}*_~\x60]/gu, "")
      .replace(/\s+/g, " ").replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, "").trim();
    const deny = /不要|(?<![识区分特级类性辨])别|不许|禁止|无需|不用|不必|不准|不得|不能|不允许|不授权|不想|不需要|勿|暂(?:时)?不|先不|不再|拒绝|停止|暂停|取消|\b(?:do not|don['’]t|never|must not|no|hold off)\b/i;
    const waiting = /(?:等|待|需(?:要)?|先让|请先)(?:我|本人|用户)(?:手动|明确)?(?:同意|确认|批准|授权)|未经(?:我|本人|用户)?(?:同意|确认|批准|授权)|\b(?:wait for|pending|without|until)\s+(?:my |user )?(?:approval|confirmation|permission|consent)\b/i.test(text);
    // Match the denied action in its clause: "don't change the color,
    // use AI" is not a refusal to send. Waiting for approval can instead
    // follow the action, or be separated from it by punctuation.
    const clauses = [];
    if (deny.test(text)) for (const part of text.split(/[。!?;,]/)) {
      const match = deny.exec(part);
      if (match) clauses.push(part.slice(match.index + match[0].length));
    }
    const restricted = action => (waiting && action.test(text)) || clauses.some(part => action.test(part));
    const privacy = /外发|外传|上传|发给|上报|分享|共享|传给|转发|发送|研判|模型|第三方|云端|\b(?:send(?:ing)?|upload(?:ing)?|shar(?:e|ing)|forward|transmit|ai|model|llm)\b/i;
    const local = /(?:只|仅)(?:限|允许|在|留在|保留在)?(?:本机|本地)(?:处理|研判|分析|保存|使用|可见|查看|运行|[。!;,]|$)|不得离开本机|不(?:外发|上传|发给|发送|外传|研判)|\b(?:local[- ]only|keep (?:it|this|everything) local)\b/i;
    if (local.test(text) || restricted(privacy)) return { intakeLocalOnly: true };
    const card = /建卡|建单|建任务|卡片|看板|任务卡|待办|工单|写入|记入|跟踪|(?:创建|新建|新增|添加|同步|更新|修改|记录|写|记|建).{0,12}任务|\b(?:cards?|tasks?|kanban|to-?dos?|board|tickets?)\b/i;
    if (restricted(card) || /(?:不|免)(?:自动)?(?:建卡|写入看板|建任务)/.test(text)) return { intakeWriteHold: true };
    const uncertain = /暂缓|终止|放弃|撤回|算了|如果|若(?!干)|假如|除非|(?:先|只)(?:讨论|分析|调研)|\b(?:if|unless|pause|cancel|wait until)\b/i;
    if (clauses.length || waiting || uncertain.test(text)) return { intakeUncertain: true };
    return {};
  }

  // A single, user-selected final turn is evidence for a proposal. Never
  // infer that a successful turn means acceptance of an entire task.
  function turnInsight({ request = "", reply, title = "" }) {
    const restrictions = intakeRestrictions(request);
    const safeRequest = sessionInsightText(request);
    const answer = insightSource(reply);
    answer.lines = answer.lines.filter(line => !/^(?:[-#•]\s*)?(?:交付物|交付文件|deliverables?|files?)\s*[:：]?\s*(?:和|与|及|and|[,，。;；、\s])*$/i.test(line));
    const excerpt = insightClip(answer.lines.join("\n"), 4000);
    if (!excerpt && !answer.artifacts.length) return null;
    const goal = /^(?:继续|好的?|是|可以|同意|确认|go ahead|continue|yes|ok)[。.!！]?$/i.test(safeRequest) ? "" : safeRequest;
    const percentages = new Set();
    const lines = answer.lines.filter(line => {
      const match = /^(?:[-#•]\s*)?(?:整体|总体|任务|当前|overall\s+)?(?:进度|progress)\s*[:：]?\s*(?:已完成\s*)?([0-9]{1,3})\s*[%％](?:\s*(?:完成|complete[d]?)?[。.!！]?)$/i.exec(line);
      if (match) percentages.add(Number(match[1]));
      return !match;
    });
    const named = {};
    const draft = sessionInsight({ title: title || goal }, { ...answer, lines }, named);
    if (draft.review && replySignals(safeRequest).hold) {
      draft.review = false;
      draft.reason = t("待确认进度");
    }
    const [percent] = percentages;
    const progress = !answer.truncated && percentages.size === 1 && percent < 100 ? percent : null;
    if (percentages.size > 0 && progress === null && draft.status !== "blocked") {
      draft.status = "in_progress";
      draft.review = false;
      draft.reason = t("进度需核对。完成后请在任务中验收。");
    }
    if (progress !== null && draft.status !== "blocked") {
      draft.status = "in_progress";
      draft.review = false;
      draft.reason = t("回复中明确提到了进度，请核对。");
    }
    if (!draft.goal && goal) draft.goal = insightClip(goal, INSIGHT_LIMITS.goal);
    if (!draft.title && draft.goal) draft.title = insightClip(draft.goal, INSIGHT_LIMITS.title);
    const handoff = reviewedHandoff(safeRequest, { ...draft, ...named }, answer.lines.join("\n"));
    if (handoff?.goal) draft.goal = insightClip(handoff.goal, INSIGHT_LIMITS.goal);
    if (handoff?.conflict && handoff.title) draft.title = insightClip(handoff.title, INSIGHT_LIMITS.title);
    return { ...draft, ...named, ...restrictions, progress, request: safeRequest, reply: excerpt,
      ...(handoff?.goal && { explicitGoal: true }),
      ...(handoff?.conflict && { ambiguousHandoff: true }),
      clipped: !!answer.truncated || answer.lines.join("\n").length > 4000 };
  }
  // History is a local, optional review. Never infer present status from a
  // percentage or a success statement in an earlier answer.
  // File names and addresses remain case sensitive in saved and proposed fields.
  const stepKey = value => /[\\/@\x60]|\.\w/.test(value) ? value.trim() :
    value.trim().normalize("NFKC").replace(/[。.!！]+$/, "").replace(/\s+/g, " ").toLowerCase();

  // The native inbox writes next steps as labelled note paragraphs. A
  // reviewed transcript stores them as individual fields. Use the same
  // comparison on both hosts and on disk, even after a language change.
  function reviewAdditions(task, summary, steps, retire = []) {
    const blocks = value => (value || "").replace(/\r\n?/g, "\n").split(/\n\s*\n/).map(text => text.trim()).filter(Boolean);
    const known = new Set(blocks(task?.notes));
    const paragraphs = new Set([...known].map(stepKey));
    const lines = new Set([...known].flatMap(text => text.split("\n").map(stepKey)));
    const existing = (task?.nextSteps || []).filter(item => !retire.includes(item));
    const seen = new Set(existing.map(stepKey));
    // A late reply from another tool can suggest a step already checked
    // on the card. Never use it to reopen work or consume another slot.
    const checked = new Set();
    for (const item of task?.subtasks || []) {
      if (item?.done === true && typeof item.text === "string") checked.add(stepKey(item.text));
    }
    for (const block of known) {
      const [label, ...items] = block.split(/\r?\n/);
      if (/^(?:下一步|next(?: steps?| actions?)?)$/i.test(label)) for (const item of items) seen.add(stepKey(item));
    }
    const additions = [];
    let skipped = 0;
    for (const text of task ? blocks(summary) : [summary.trim()]) {
      if (!text) continue;
      const key = stepKey(text) || text;
      if (paragraphs.has(key)) { skipped++; continue; }
      paragraphs.add(key);
      // A combined reply may repeat one full result and add a second one.
      // Keep all other lines together. Do not strip a structural header.
      const kept = text.split("\n").filter(line => {
        const fact = stepKey(line);
        if (!fact || /[:：]\s*$/.test(line) || /^(?:下一步|next(?: steps?| actions?)?)$/i.test(line)) return true;
        if (lines.has(fact)) { skipped++; return false; }
        lines.add(fact);
        return true;
      });
      if (kept.length) additions.push(kept.join("\n"));
    }
    const extra = [];
    for (const text of steps) {
      const key = stepKey(text);
      if (!key || seen.has(key) || checked.has(key)) continue;
      seen.add(key);
      extra.push(text.trim());
    }
    return { additions, existing, steps: extra, skipped };
  }
  const scopeMarker = /^(?:(?:新任务|切换任务|换个任务|改做)(?:[ \t]*[:：]?[ \t]*)|(?:new task|switch (?:task|to))\b[ \t]*[:：]?[ \t]*)(.*)$/im;
  const changeGoal = /^(?:新目标|目标(?:调整为|改为|变更为)|改为|updated goal|new goal|change (?:the )?goal to)\s*[:：]?\s*(.+)$/im;
  // A replacement is an owner decision, not a keyword anywhere in the
  // transcript. Require an explicit old/new pair in one affirmative sentence.
  // Reuse the brief's subject, but never carry the abandoned option into it.
  function changedGoal(text, previousGoal = "") {
    // Native scans call this for every owner message. Ordinary follow-ups
    // require no Markdown parsing or reads of the original request.
    if (typeof text !== "string" ||
        !/新任务|切换任务|换个任务|改做|目标|改为|改成|改用|换成|放弃|弃用|不再采用|取消|\b(?:goal|task|drop|discard|abandon|switch|change|replace)\b/i.test(text)) return "";
    const request = sessionInsightText(text);
    const direct = changeGoal.exec(request)?.[1] || scopeMarker.exec(request)?.[1];
    if (direct && !/[?？]/.test(direct)) return insightClip(direct, INSIGHT_LIMITS.goal);
    let result = "";
    for (const sentence of request.split(/[。！!\n]|\.(?=\s|$)/)) {
      // Strip only an affirmative lead-in to an old/new pair. A bare
      // continuation, quoted copy or a change to a label is not a reset.
      const line = sentence.trim().replace(/^(?:请?继续吧?|(?:please )?(?:continue|go ahead|keep going))\s*[,，;；:：]\s*/i, "");
      if (/[?？“”"「」]|(?:如果|假设|假如|除非|也许|或许|是否|考虑)|\b(?:if|unless|maybe|perhaps|hypothetically)\b/i.test(line)) continue;
      const match = /^(?:请)?(?:放弃|弃用|不再采用|取消|不用|不做)([^，,；;]{1,60}?)了?[，,；;]\s*(?:请|现在)?(?:改为|改用|改成|改做|换成|切换到)([^，,；;]{1,160})(?=$|[，,；;])/.exec(line) ||
        /^(?:请|麻烦)?(?:把|将)([^，,；;]{1,60}?)(?:改为|改成|换成)([^，,；;]{1,160})/.exec(line) ||
        /^([^，,；;]{1,60}?)(?:不要|不用|不做)了[，,；;]\s*(?:改为|改用|改成|换成)([^，,；;]{1,160})/.exec(line) ||
        /^(?:please )?(?:drop|discard|abandon) (.{1,60}?)(?:,? and |, |; )(?:switch to|use|replace it with) ([^,;]{1,160})(?=$|[,;])/i.exec(line) ||
        /^(?:please )?replace (.{1,60}?) with ([^,;]{1,160})(?=$|[,;])/i.exec(line) ||
        /^(?:please )?(?:switch|change) from (.{1,60}?) to ([^,;]{1,160})(?=$|[,;])/i.exec(line);
      if (!match) continue;
      const old = match[1].trim(), next = match[2].trim();
      if (result || !old || !next || next.length > 160 || stepKey(next).includes(stepKey(old)) ||
          /^(?:不要|不必|暂不|无需|别|not\b|no\b)/i.test(next) ||
          /(?:吗|如何|怎么样|好不好|是否可行|也可以|的方案|的示例|的例子)$/.test(next)) return "";
      // A native caller may pass the original, unfiltered owner message.
      const brief = typeof previousGoal === "string" && previousGoal ? sessionInsightText(previousGoal) : "";
      const at = brief.toLowerCase().indexOf(old.toLowerCase());
      if (!brief) { result = next; continue; }
      // A detail in a later clause (e.g. button color) cannot reset a
      // project's history. Only replace an unambiguous part of the main goal.
      if (at < 0 || at !== brief.toLowerCase().lastIndexOf(old.toLowerCase())) return "";
      const before = brief.slice(0, at), after = brief.slice(at + old.length);
      if (/[。！？；;\n]|\.(?:\s|$)/.test(before) ||
          /(?:配色|颜色|字号|字体|按钮|边框|间距|背景|标题|图标|文案|标签|提示语|\b(?:colou?r|font|button|margin|spacing|background|title|icon|label|caption|copy)\b)/i.test(before + old)) return "";
      if (/^[a-z]/i.test(old) && (/[a-z0-9]$/i.test(before) || /^[a-z0-9]/i.test(after))) return "";
      const prefix = before.replace(/(?:先尝试|先试试|先用|(?:try|start with) )$/i, "");
      result = prefix + next + after.replace(/^ first\b/i, "");
    }
    return insightClip(result, INSIGHT_LIMITS.goal);
  }
  const resolvedStep = /^(?:[-+•]\s*)?(?:\[[xX✓]\]|已(?:经)?(?:完成|解决|取消|删除)|取消|无需再|不再需要|(?:done|completed|resolved|cancelled|canceled|dropped)\b)\s*[:：]?\s*(.+)$/i;
  const noMore = /^(?:已无待办|无待办|无需后续操作|没有剩余工作|no (?:remaining (?:work|steps)|further (?:action|steps)(?: needed)?))[。.！!]?$/i;
  const emptyStep = /^(?:暂无|无|没有|无需|none|n\/a|nothing)[。.！!]?$/i;
  const stepLabel = /^(?:下一步|待办|后续(?:步骤|计划)?|next(?: steps?| actions?)?|to-?do|remaining work)\s*[:：]\s*/i;
  // A direct owner confirmation can retire a unique review *suggestion*.
  // Never treat this inferred correspondence as authority to edit a saved
  // step. Keep it reversible if a later turn brings the subject back.
  function reviewConfirmation(turn, request, open, confirmed, finished) {
    const original = String(turn.request || "").trim();
    const first = original.split(/[。！!\n]|\.(?=\s|$)/, 1)[0].trim();
    const claim = request.startsWith(first) && stepKey(first);
    const subject = claim && (/^(.{2,40})已(?:经)?确认$/u.exec(claim)?.[1] ||
      /^已(?:经)?确认(?:了)?(.{2,40})$/u.exec(claim)?.[1] ||
      /^(?:the )?(.{2,40}?) (?:is |has been )?confirmed$/.exec(claim)?.[1] ||
      /^i (?:have )?confirmed (?:the )?(.{2,40})$/.exec(claim)?.[1]);
    const rest = stepKey(original.slice(subject ? first.length : 0) + "\n" + (turn.reply || ""));
    const revoked = /撤销确认|取消确认|撤回确认|重新确认|重新核对|重开|\b(?:reopen|check again|not confirmed|revoke confirmation)\b/i.test(rest);
    for (const [item, key] of confirmed) {
      if (revoked || rest.includes(key)) confirmed.delete(item);
    }
    if (!subject || revoked || rest.includes(subject) || !/^[\p{L}\p{N} -]+$/u.test(subject) ||
        /验收|全部|所有|整项|\b(?:all|everything|acceptance|sign-off)\b/.test(subject)) return;
    const matches = [];
    for (const [key, item] of open) {
      const object = /^(?:校对|核对|确认|复核)\s*(.+)$/.exec(key)?.[1] ||
        /^(?:check|review|confirm) (?:the )?(.+)$/.exec(key)?.[1];
      if (object === subject) matches.push(item);
    }
    if (matches.length !== 1 || confirmed.has(matches[0])) return;
    confirmed.set(matches[0], subject);
    finished.push(matches[0].text);
  }
  function historyInsight(turns, title = "") {
    if (!turns?.length || turns.length > 100) return null;
    const timeline = [], open = new Map(), files = new Map(), resolved = new Map(), confirmed = new Map();
    let currentGoal = "", currentTitle = "", criteria = "", start = 1, latest, handoff, explicitGoal = false, closure, commitments = [];
    let intakeLocalOnly = false, intakeAfter = 0, intakeUncertain = false;
    for (const [index, turn] of turns.entries()) {
      const round = index + 1;
      const proposal = turnInsight({ ...turn, title });
      if (!proposal) return null;
      intakeLocalOnly ||= !!proposal.intakeLocalOnly;
      intakeUncertain ||= !!proposal.intakeUncertain;
      if (proposal.intakeWriteHold) intakeAfter = round;
      const { request, reply } = proposal;
      const source = insightSource(turn.reply), question = insightSource(turn.request);
      if (source.truncated || question.truncated) return null;
      const answer = source.lines.join("\n");
      const scope = scopeMarker.exec(request) || scopeMarker.exec(answer);
      const replacement = changedGoal(request, currentGoal);
      if (replacement || scopeMarker.test(request)) closure = null;
      closure = ownerClosure(request) || closure;
      handoff = reviewedHandoff(request, proposal, answer, scopeMarker.test(request) ? null : handoff, replacement);
      if (proposal.ambiguousHandoff) handoff = { ...handoff, conflict: true };
      const goal = replacement || (handoff?.conflict && handoff.goal) ||
        changeGoal.exec(answer)?.[1] || (proposal.namedGoal ? proposal.goal :
          /^(?:目标|goal)\s*[:：]\s*(.+)$/im.exec(request)?.[1] || scope?.[1]);
      const reset = index > 0 && (scope ||
        (goal && currentGoal && stepKey(goal) !== stepKey(currentGoal)));
      if (reset) {
        start = round;
        open.clear(); files.clear(); resolved.clear(); confirmed.clear(); commitments = [];
        currentGoal = currentTitle = criteria = "";
        explicitGoal = false;
      }
      if (goal) {
        currentGoal = insightClip(goal, INSIGHT_LIMITS.goal);
        explicitGoal = true;
      } else if (!currentGoal && proposal.goal) currentGoal = proposal.goal;
      if (proposal.namedTitle && !handoff?.conflict) currentTitle = proposal.title;
      // Retain a contradictory reply as evidence only. Its files, unfinished
      // work and withdrawals cannot change the owner's current request.
      if (handoff?.conflict) {
        timeline.push({
          round, changed: !!reset, ambiguousHandoff: true, request: insightClip(request, 300), reply: insightClip(reply, 700),
          clipped: proposal.clipped || request.length > 300 || reply.length > 700,
          goal: proposal.goal, title: proposal.namedTitle ? proposal.title : "", summary: proposal.summary,
          progress: proposal.progress, status: proposal.status, files: proposal.artifacts.map(file => file.ref),
          nextSteps: proposal.nextSteps, withdrawn: [], finished: [],
        });
        latest = proposal;
        continue;
      }
      if (commitments.length && turn.request) commitments = commitmentFacts(turn.request, question, commitments, round, true);
      commitments = commitmentFacts(turn.reply, source, commitments, round);
      if (proposal.criteria) criteria = proposal.criteria;
      const finished = [];
      if (open.size) reviewConfirmation(turn, request, open, confirmed, finished);
      // Only a named match can offer to retire a saved card step. A blanket
      // "no remaining work" hides old suggestions without modifying the card.
      for (const line of [...request.split("\n"), ...source.lines]) {
        const item = resolvedStep.exec(line)?.[1];
        const value = line.replace(stepLabel, "");
        if (noMore.test(value) || (value !== line && emptyStep.test(value))) {
          open.clear();
        } else if (item) {
          const key = stepKey(item);
          const prior = open.get(key);
          if (prior) {
            finished.push(prior.text);
            resolved.set(key, prior.text);
            open.delete(key);
          }
        }
      }
      for (const text of proposal.nextSteps) {
        const key = stepKey(text);
        if (!key || noMore.test(text) || resolvedStep.test(text)) continue;
        resolved.delete(key);
        open.set(key, { text, round });
      }
      const mentioned = [];
      for (const artifact of proposal.artifacts) {
        const key = artifact.ref.replace(/\\/g, "/");
        files.delete(key);
        files.set(key, { ...artifact, round });
        mentioned.push(artifact.ref);
      }
      const withdrawn = [...new Set([...question.withdrawn, ...source.withdrawn])];
      for (const ref of withdrawn) files.delete(ref.replace(/\\/g, "/"));
      timeline.push({
        round, changed: !!reset, request: insightClip(request, 300), reply: insightClip(reply, 700),
        clipped: proposal.clipped || request.length > 300 || reply.length > 700,
        goal: goal ? currentGoal : "", title: proposal.namedTitle ? proposal.title : "",
        summary: proposal.summary, progress: proposal.progress, status: proposal.status,
        files: mentioned, withdrawn, finished, nextSteps: proposal.nextSteps,
      });
      latest = proposal;
    }
    const outstanding = [...open.values()].filter(item => !confirmed.has(item));
    const current = outstanding.filter(item => item.round === turns.length);
    const available = [...files.values()].reverse();
    return {
      ...latest, title: currentTitle ||
        (start > 1 || (!title && turns.length > 1) ? insightClip(currentGoal.replace(/[。.!！]$/, ""), INSIGHT_LIMITS.title) : "") || latest.title,
      ...(!handoff?.conflict && commitments.length > 0 && { commitments }),
      ...((closure === "hold" || commitments.length > 0) && latest.review && { review: false, reason: t("待确认进度") }),
      goal: currentGoal, criteria, timeline, start,
      ...(intakeLocalOnly && { intakeLocalOnly: true }),
      ...(intakeAfter && { intakeAfter }),
      ...(intakeUncertain && { intakeUncertain: true }),
      ...(explicitGoal && { explicitGoal: true }),
      ...(handoff?.conflict && { ambiguousHandoff: true, summary: "", progress: null, review: false,
        status: "in_progress", reason: t("目标变化") }),
      // Earlier work is not silently added to the user's new to-do list.
      nextSteps: current.map(item => item.text),
      earlierSteps: outstanding.filter(item => item.round !== turns.length),
      resolvedSteps: [...resolved.values()], artifacts: available.slice(0, 24), moreFiles: available.length > 24,
    };
  }

  const looksLikeLog = text => /^\s*(?:\{|\[\s*\{)/.test(text) || /^\s*\{.*"(?:step_index|type|source|role|method)"\s*:/m.test(text);

  // The manual format requires explicit speaker boundaries on separate lines.
  // No falling back to the previous complete round after a dangling question.
  function parsePasted(text) {
    if (!text?.trim() || text.length > 65536) return null;
    if (looksLikeLog(text)) return pastedAntigravity(text);
    const pairs = [], speakers = [];
    let current, role = "", fence = "", preamble = false;
    const plain = withoutInternalBlocks(text.replace(/\r\n?/g, "\n"));
    for (const raw of plain.split("\n")) {
      const line = raw.trim();
      if (!line && !role) continue;
      const opening = /^(\x60{3,}|~{3,})/.exec(line);
      if (opening) {
        if (!fence) fence = opening[1];
        else if (line.startsWith(fence) && !line.split(fence[0]).join("").trim()) fence = "";
      }
      const marker = !fence && /^(用户|我|提问|user|human|you|助手|回答|智能体|assistant|ai|workbuddy|antigravity|pi|grok(?: build)?|cursor|claude(?: code)?|codex|opencode|dsh|deepseek harness|minimax(?: code)?)\s*[:：]\s*(.*)$/i.exec(line);
      if (!marker) {
        if (!fence && /^(?:tool|system|developer|系统|工具|开发者)\s*[:：]/i.test(line)) return null;
        if (!role) { preamble = true; continue; }
        current[role] += "\n" + raw;
      } else if (/^(用户|我|提问|user|human|you)$/i.test(marker[1])) {
        if (preamble || (current && !current.reply.trim())) return null;
        current = { request: marker[2], reply: "" };
        pairs.push(current);
        role = "request";
      } else {
        if (role !== "request" || !current.request.trim()) return null;
        speakers.push(marker[1]);
        current.reply = marker[2];
        role = "reply";
      }
    }
    if (fence || !plain.trim()) return null;
    if (!role) return { reply: plain };
    return role === "reply" && current.reply.trim() && pairs.length <= 100 ? { pairs, speakers } : null;
  }
  function pastedHistory(text) {
    return parsePasted(text)?.pairs || null;
  }
  // MiniMax's native session.get exposes the last reply. Let the user fill
  // gaps from older replies without treating them as a new session event.
  function earlierFields(text, draft) {
    if (!text?.trim() || text.length > 65536) return null;
    const input = parsePasted(text);
    if (!input) return null;
    const past = historyInsight(input.pairs || [{ request: "", reply: input.reply }]);
    if (!past || past.ambiguousHandoff) return null;
    const items = past.timeline.slice(past.start - 1);
    const changes = {};
    const namedTitle = items.findLast(item => item.title)?.title;
    const namedGoal = items.findLast(item => item.goal)?.goal;
    const compatible = !draft.goal?.trim() || (namedGoal && stepKey(namedGoal) === stepKey(draft.goal));
    const fallbackTitle = draft.insight?.titleFromReply && draft.title === draft.insight.title;
    if (compatible && namedTitle && (!draft.title || fallbackTitle || launcherTitle.test(draft.title))) changes.title = namedTitle;
    if (namedGoal && !draft.goal?.trim()) changes.goal = namedGoal;
    if (compatible && past.criteria && !draft.criteria?.trim()) {
      changes.criteria = past.criteria;
    }
    return changes;
  }
  return { turnInsight, historyInsight, commitmentFacts, changedGoal, parsePasted, looksLikeLog, pastedHistory, earlierFields, stepKey, reviewAdditions, insightArtifact, INSIGHT_SECRET, INSIGHT_UNSAFE, insightSource, sessionInsightText, sessionInsight, modelWording, refineSessionInsight, isActiveSession, replySignals, isPortableEcho, ownerClosure };
}
