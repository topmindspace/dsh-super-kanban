// Local to the original card's paste preview. Keep evidence out of the
// reviewed fields and do not infer acceptance from a matching statement.
function replyComparison(task, insight, lastReply) {
  const allowed = handoffLineGuard(task);
  const rows = [], differences = [];
  let omitted = false;
  const plain = text => text.replace(/\*/g, "").replace(/\s+/g, " ").trim();
  const safe = line => safeMemoryText(line) && allowed(line) &&
    !/(?:会话|session|workspace|project|task)\s*(?:ID|编号|标识)\s*[:：=]|\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/i.test(line);
  // Redacting part of a line can reverse its meaning ("0/4 checks passed").
  // Quote complete lines only, after the existing transcript filters.
  const clean = (source, filtered = insightSource(source).lines) => {
    if (!source) return [];
    const original = source.split(/\r?\n/).filter(line => line.trim());
    const whole = new Set(original.filter(safe).map(plain));
    const keep = filtered.filter(line => line && whole.has(line) && safe(line));
    if (keep.length !== original.length) omitted = true;
    return keep;
  };
  const goal = goalInfoOf(task)?.text;
  const work = continuationWork(task);
  const add = (kind, value) => {
    for (const line of clean(value)) {
      const parts = kind === "criteria" ? line.replace(/^\d{1,3}\.\s*/, "").split(/[；;。]|\.(?=\s|$)/) : [line];
      for (const part of parts) {
        const text = part.replace(/^(?:[-+•]\s+|\d{1,3}[.)、]\s*)?(?:\[[xX✓ ]\]\s*)?/, "").trim();
        if (text && safe(text)) rows.push({ kind, text });
      }
    }
  };
  add("goal", goal);
  add("criteria", task.acceptanceCriteria);
  for (const item of work.open) add("subtask", item.text);
  for (const step of work.suggestions) add("next", step);

  const compare = (kind, original, declared, alternate) => {
    if (!original || !declared || [original, alternate].some(text => text && stepKey(text) === stepKey(declared))) return;
    differences.push({ kind, original: clean(original).join("\n"), declared: clean(declared).join("\n") });
  };
  compare("title", task.title, insight.namedTitle && insight.title, task.editText?.title);
  compare("goal", goal, (insight.namedGoal || insight.explicitGoal) && insight.goal, task.editText?.goal);
  compare("criteria", task.acceptanceCriteria, insight.criteria, task.editText?.acceptanceCriteria);
  const mismatch = differences.length > 0 || !!insight.ambiguousHandoff;
  const echo = isPortableEcho(lastReply);
  const lines = clean(lastReply, (insight.reply || "").split("\n"));
  const statements = echo ? [] : replyStatements(lines);
  const uncertain = mismatch || insight.clipped;
  for (const row of rows) {
    const words = replyTerms(row.text);
    const matches = statements.filter(item => words.length && words.every(word => item.words.has(word)));
    const first = state => matches.find(item => item.state === state);
    const positive = first("reported"), negative = first("failed") || first("pending");
    const item = negative || positive || first("plan") || matches[0];
    const conflict = positive && negative;
    row.state = conflict ? "conflict" : item?.state || "missing";
    if (row.state === "reported" && (uncertain || !positive.labelled && stepKey(positive.text) === stepKey(row.text) ||
        /测试|验证|复测|\b(?:tests?|verify|verification)\b/i.test(row.text) && !positive.test ||
        /通过|\bpass(?:ed)?\b/i.test(row.text) && !/通过|成功|\b(?:pass(?:ed)?|succeeded)\b/i.test(positive.text))) {
      row.state = "unclear";
    }
    row.quotes = conflict ? [negative.text, positive.text] : item ? [item.text, item.caveat].filter(Boolean) : [];
  }
  return { rows, differences, mismatch, echo, omitted, clipped: !!insight.clipped };
}

// Require all subject terms, including platform names, numbers and direction.
// A result verb, the word "test" or an overlapping title alone is not a match.
function replyTerms(text) {
  const normalized = text.normalize("NFKC").toLowerCase()
    .replace(/(?:已(?:经)?|完成|通过|成功|请|核对|验证|测试|确保|检查|确认|必须|需要|进行|全部|应当|失败|没跑|没做|仍然|尚未|未测|的|了)/g, " ")
    .replace(/\b(?:the|a|an|all|must|should|is|are|be|been|has|have|was|were|to|and|verify|verified|ensure|checks?|checked|tests?|tested|testing|complete[d]?|pass(?:ed)?|done|failed|successfully)\b/g, " ")
    .replace(/(导出|打印|发布|生成|标注|提交|发送|交付|上传|整理|更新)/g, " $1 ")
    .replace(/\bsent\b/g, "send").replace(/\b([a-z]{4,})ed\b/g, "$1");
  const chunks = normalized.match(/[\p{Script=Han}]+|[a-z0-9]+/gu) || [];
  const words = [];
  for (const chunk of chunks) {
    if (!/\p{Script=Han}/u.test(chunk)) { words.push(chunk); continue; }
    for (let i = 1; i < chunk.length; i++) words.push(chunk.slice(i - 1, i + 1));
  }
  if (!words.length && /测试|验证|\b(?:tests?|verification)\b/i.test(text)) words.push("@test");
  return words;
}

function replyStatements(lines) {
  const statements = [];
  let section = "";
  for (const raw of lines) {
    const line = raw.replace(/^(?:#{1,6}\s*|[-+•]\s+|\d{1,3}[.)、]\s*)/, "").trim();
    const context = /^(?:目标|任务目标|标题|任务|验收(?:条件|标准|要求)|下一步|计划|待办|未完成事项与建议下一步|原文|指令|要求|goal|title|task|objective|acceptance criteria|requirements?|next steps?|plan|to-?do)\s*(?:[:：·]|$)/i.exec(line);
    const report = /^(?:验证结果|测试结果|进展(?:摘要)?|摘要|结果|已完成|实际交付|verification(?: results?)?|test results?|summary|progress|results?|completed)\s*(?:[:：]|$)/i.exec(line);
    if (context || report) section = (context || report)[0].length === line.length ? context ? "plan" : "report" : "";
    const planned = context || section === "plan" || /^\[\s*\]/.test(line);
    const labelled = !!report || section === "report";
    const body = line.slice(report?.[0].length || 0).trim();
    // Keep all runner counters with the platform they qualify, regardless
    // of whether the number or its label comes first.
    for (const part of body.split(/(?<=[。！？!?])|(?<=\.)(?=\s|$)|[，,；;](?!\s*(?:但(?!是?\s*[a-z])|实际|仍|其实|却|并|没|未|暂|尚|反话|才怪|呵呵|but\b(?!\s*(?:windows|linux|macos|android|ios))|still\b|actually\b|(?:失败|跳过|未通过|failed|failures?|skipped)\s*[:：]?\s*\d|(?:另有?|还有)?\s*\d+\s*(?:[项个条]|failed|skipped|failures?)))/i)) {
      const text = part.trim();
      if (!/[\p{L}\p{N}]/u.test(text)) continue;
      // A short retraction can follow on a new line with no repeated subject.
      const prior = statements.at(-1);
      if (prior?.state === "reported" && /^(?:(?:但(?:是)?|其实|实际上?|仍然?|还|并|根本|暂时?)\s*)*(?:没(?:有)?|未|才怪|呵呵|开玩笑|反话|无法|不可能|失败)|^(?:yeah right|just kidding|as if|(?:but |actually )?(?:not really|still failing|it failed|i didn['’]t))\b/i.test(text)) {
        prior.state = "unclear";
        prior.caveat = text;
      }
      const signals = replySignals(text);
      const state = planned ? "plan" : replyStatementState(text, signals, report?.[0]);
      const test = /测试|验证|复测|实测|通过|\b(?:tests?|tested|verification|verified|passed)\b/i.test(text + (report?.[0] || ""));
      statements.push({ text, state, labelled, test, words: new Set(replyTerms(text)) });
    }
  }
  return statements;
}

function replyStatementState(text, signals, heading) {
  if (/[?？“”「」‘’"🙃]|才怪|呵呵|反话|开玩笑|并非|并不是|怎么可能|\b(?:yeah right|as if|just kidding|sarcasm|supposedly|allegedly)\b/i.test(text)) return "unclear";
  if (/(?<!申)请|应当|应该|务必|需要你|假如|若|如果|示例|原话|按你的话|要求|收到|知道|声称|据说|之前|此前|上次|昨天|前天|待办|列为|记录了|\b(?:please|must|should|example|if|previously|earlier|said|requested|claim(?:ed|s)?)\b/i.test(text)) return "plan";
  const body = text.replace(/(?:\b0|\bno)\s*(?:[项个条]\s*)?(?:失败|跳过|failed|failures?|skipped)/gi, "")
    .replace(/(?:失败|跳过|failed|failures?|skipped)\s*[:：]\s*0(?!\d)/gi, "");
  if (/失败|未通过|不通过|没(?:有)?通过|仍报错|\b(?:fail(?:ed|ing|ures?)?|unsuccessful|errors?|rejected|did not pass|didn['’]t pass)\b/i.test(body)) return "failed";
  if (/未|没|无法|不(?:能|是|会|可)|跳过|还需|待(?:做|测|定|验证|确认|执行)|正在|已(?:经)?(?:开始|在|着手)|进行中|仍需|\b(?:not|no|never|cannot|\w+n['’]t|skipped|pending|partial|incomplete|unverified|untested|unable|without|waiting|blocked|started|starting|in progress)\b/i.test(body) ||
      signals.verification === false || signals.waiting || signals.blocked) return "pending";
  if (/(?:我|我们|将|还|可能|接下来)会|^会|将|准备|计划|打算|明天|稍后|预计|承诺|后续|预期|可能|希望|大概|\b(?:will|would|perhaps|may|might|could|plan(?:ned)?|promise[sd]?|going to|intend|tomorrow|expected|later|hope|wish)\b|['’]ll\b/i.test(text) ||
      signals.partial || signals.hold) return "plan";
  if (/^通过.+(?:可以|能|来)|通过后|显示(?:测试)?通过/i.test(body)) return "unclear";
  if (/^(?:已完成|completed)/i.test(heading) || /已(?:经)?|完成了|[:：]\s*完成[。.]?$|通过|成功|交付了|发送了|标注了|核对了|\b(?:completed|done|verified|checked|confirmed|passed|succeeded|delivered|sent|printed|exported|created|implemented|marked|added|fixed|reviewed|updated)\b/i.test(body)) return "reported";
  return "unclear";
}

function replyHeading(kind) {
  return { goal: t("目标"), criteria: t("验收条件"), subtask: t("未完成子任务"),
    next: t("下一步"), title: t("任务标题") }[kind];
}

function replyLabel(state) {
  return { reported: t("回复称已做"), failed: t("回复称失败"), pending: t("未做或未验证"), conflict: t("说法矛盾"),
    plan: t("仅要求或计划"), missing: t("回复未提及"), unclear: t("待核实") }[state];
}

function replyQuestion(rows) {
  const gaps = rows.filter(row => row.state !== "reported");
  if (!gaps.length) return "";
  return [t("请逐项补充实际结果和可核对的依据。没做、没验证或仍失败的，请说明原因和下一步。"),
    ...gaps.map(row => "- " + replyHeading(row.kind) + " · " + row.text + " (" + replyLabel(row.state) + ")"),
    t("只说明情况，不要代我验收或执行新的操作。")].join("\n");
}

function ReplyEvidence({ draft, update, disabled, onReturn, onCopied, placement }) {
  const { rows, differences, mismatch, omitted, clipped } = draft.comparison;
  const field = React.useRef(null), copying = React.useRef(null), active = React.useRef(false);
  const [notice, setNotice] = React.useState("");
  const prompt = replyQuestion(rows);
  const value = draft.question ?? prompt;
  React.useLayoutEffect(() => {
    active.current = !disabled;
    return () => { active.current = false; };
  }, [disabled]);
  const copy = async () => {
    const node = field.current;
    const valid = () => active.current && field.current === node && node?.value === value;
    if (copying.current || !value.trim() || !valid()) return;
    copying.current = node;
    setNotice("");
    try {
      const ok = await copyToClipboard(value, valid);
      if (!valid()) return;
      if (ok) onCopied(value);
      if (!ok) { node.focus(); node.select(); }
      setNotice(ok ? t("追问稿已复制，未发送。") : t("浏览器拦截了剪贴板，请手动复制"));
    } finally { copying.current = null; }
  };
  const gaps = rows.filter(row => row.state !== "reported").length;
  const problems = rows.filter(row => ["failed", "conflict"].includes(row.state)).length;
  return h("div", { className: "sk-proof" },
    mismatch && h("div", { className: "sk-diff" },
      h("strong", { role: "alert" }, t("回复与原卡的任务范围可能不同，请先核对。")),
      differences.map(({ kind, original, declared }) => h("p", { key: kind },
        t("原卡{0}为「{1}」，回复中为「{2}」。", [replyHeading(kind), original || t("已过滤"), declared || t("已过滤")]))),
      h("label", { className: "sk-inbox-check" }, h("input", { type: "checkbox", disabled, checked: !!draft.scopeConfirmed,
        onChange: event => update({ scopeConfirmed: event.target.checked }) }), t("已核对，仍要追加到这张卡"))),
    rows.length ? h("details", { className: "sk-match" },
      h("summary", null, gaps ? t("逐项核对 · {0} 项中有 {1} 项待补充依据", [rows.length, gaps]) :
        t("逐项核对 · {0} 项有回复，仍需核实", [rows.length]),
        problems > 0 && h("b", null, t(" · {0} 项失败或说法矛盾", [problems]))),
      h("p", { className: "sub" }, t("只对照原卡和最后一轮回复。引用是回复中的说法，仍需人工核实。")),
      (clipped || omitted) && h("p", { className: "sub" }, t("已略过不完整或可能敏感的内容，请结合原文核对。")),
      h("ul", null, rows.map(({ kind, text, state, quotes }, index) => h("li", { key: index, "data-state": state },
        h("small", null, replyHeading(kind)), h("b", null, replyLabel(state)),
        h("div", null, text), quotes.map((quote, i) => h("blockquote", { key: i }, quote))))),
      prompt && h("details", null, h("summary", null, t("拟一段补缺追问")),
        h("p", { className: "sub" }, t("追问稿不随进展保存。使用前请检查隐私。")),
        h("textarea", { className: "sk-input", "aria-label": t("补缺追问稿"), rows: 5, value, disabled, ref: field,
          onChange: event => { setNotice(""); update({ question: event.target.value }); } }),
        h("button", { type: "button", className: "sk-btn", disabled: disabled || !value.trim(), onClick: copy }, t("复制追问稿")),
        placement?.(value, disabled, field),
        notice && h("p", { role: "status" }, notice)),
      gaps > 0 && h("button", { type: "button", className: "sk-text", disabled, onClick: onReturn }, t("回原卡补缺"))) :
      h("p", { className: "sub" }, t("原卡缺少可安全对照的目标、验收条件或未完成项。请回原卡补充。")));
}
