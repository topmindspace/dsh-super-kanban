// Read only the original card. Keep the actual source and its version
// decision separate: approving a description cannot verify a quoted path.
function proofFile(row, index) {
  const latest = row.versions.at(-1);
  const source = row.retired ? "retired" : row.kind;
  const { task, artifact } = row;
  const linked = artifact.sessionId && (artifact.sessionId === task.primarySessionId ||
    task.sessions?.some(link => link.id === artifact.sessionId));
  return { row, latest, source, index: index + 1, verdict: deliveryVerdict(row),
    original: Boolean((source === "deliverable" || source === "changes") && linked && artifactHostPath(artifact)) };
}

function proofMentions(text, location) {
  if (!location) return false;
  for (let at = text.indexOf(location); at >= 0; at = text.indexOf(location, at + 1)) {
    // A shared basename or suffix does not identify a different directory.
    if (!/[\w./\\-]/.test(text[at - 1] || "") && !/[\w./\\-]/.test(text[at + location.length] || "")) return true;
  }
  return false;
}

function acceptanceProof(task) {
  const files = artifactCatalog([task]).items.map(proofFile);
  const allowed = handoffLineGuard(task);
  const safe = text => lessonFieldSafe(text, allowed) &&
    !/(?:会话|工作区|项目|任务|session|workspace|project|task)\s*(?:ID|编号|标识)\s*[:：=]|\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/i.test(text);
  const pending = taskVerificationPending(task);
  // Only whole, explicitly recorded criteria may be quoted on request.
  // A fallback title, a redacted line or a sentence cut from a longer
  // instruction must stay local, even when its visible part looks harmless.
  const shareable = new Set(insightSource(task.acceptanceCriteria || "").lines
    .map(line => line.replace(/^(?:[-•]\s+|\d{1,3}[.)、]\s*)/, "").replace(/[。. ]+$/, "").trim())
    .filter(text => safe(text) && proofPlainCriterion(text, files)));
  const checks = [];
  const collect = (raw, label, at = 0, file = null) => {
    if (!raw || isPortableEcho(raw)) return;
    // Never quote a redacted fragment (e.g. "passed 0/3" without 0/3).
    const lines = new Set(raw.split(/\r?\n/).map(line => line.trim()));
    const filtered = insightSource(raw).lines.filter(line => lines.has(line) && safe(line));
    for (const claim of replyStatements(filtered)) {
      if (!claim.test || !["reported", "pending", "failed"].includes(claim.state)) continue;
      if (claim.state === "reported" && !/通过|成功|\b(?:passed|succeeded|verified)\b/i.test(claim.text)) continue;
      checks.push({ ...claim, label, at, file });
    }
  };
  collect(task.notes, t("备注"));
  for (const item of task.evidence || []) {
    if (item.kind !== "assistant" || !item.quote || /…$/.test(item.quote)) continue;
    if (item.sessionId && item.sessionId !== task.primarySessionId &&
        !task.sessions?.some(link => link.id === item.sessionId)) continue;
    collect(item.quote, t("会话摘录"), timeValue(item.time));
  }
  for (const file of files) {
    const v = file.latest;
    if (!v) continue;
    collect(v.note, t("版本说明"), timeValue(v.at), file);
    collect(v.reviewNote, t("验收备注"), timeValue(v.reviewedAt), file);
  }
  const issues = (task.issues || []).filter(issue => task.status !== "done" || issue.source === "manual");
  const subjects = new Map();
  const requirements = (task.acceptanceCriteria || goalInfoOf(task)?.text || task.title || "")
    .replace(/^\s*(?:[-•]\s+|\d{1,3}[.)、]\s*)/gm, "")
    .split(/\r?\n|[；;。]|\.(?=\s|$)/).map(line => line.trim()).filter(Boolean);
  const rows = requirements.map(text => {
    const terms = replyTerms(text);
    const matches = words => terms.length && terms.every(term => words.has(term));
    const related = value => {
      if (!value) return false;
      if (!subjects.has(value)) subjects.set(value, new Set(replyTerms(value)));
      return matches(subjects.get(value));
    };
    const results = checks.filter(check => matches(check.words));
    const deliveries = files.filter(file => {
      const location = file.row.artifact.path || file.row.artifact.name;
      return proofMentions(text, location) || related(file.latest?.note) ||
        related(file.latest?.reviewNote) || results.some(result => result.file === file);
    });
    const modified = deliveries.some(file => ["changed", "retired"].includes(file.verdict));
    const failed = results.find(result => result.state === "failed") || results.find(result => result.state === "pending");
    const success = results.find(result => result.state === "reported");
    // Timestamps bound only the claim they date. A note has no independent
    // verification timestamp and remains a claim even on a current card.
    const stale = task.needsAcceptanceReview || modified || (success?.at && deliveries.some(file =>
      timeValue(file.latest?.at) > success.at || (file.original && file.row.artifact.time > success.at)));
    const state = failed ? success ? "conflict" : failed.state : success ? stale ? "stale" :
      pending ? "pending" : "reported" : "missing";
    return { text, canInclude: shareable.has(text), files: deliveries, state, results: [failed, success].filter(Boolean),
      issues: issues.filter(issue => related(issue.text)) };
  });
  const gaps = rows.filter(row => row.state !== "reported" || row.issues.length ||
    row.files.some(file => file.verdict && file.verdict !== "accepted")).length;
  return { rows, files, pending, gaps, issues, checks };
}

function proofState(state) {
  return { reported: t("记录称通过，待核实"), pending: t("待验证"), failed: t("记录称失败"),
    conflict: t("说法矛盾"), stale: t("依据已过时"), missing: t("待补证") }[state];
}

function proofSource(file, receipt) {
  const source = { deliverable: receipt?.original ? t("来源文件") : t("交付记录，未查原文件"),
    changes: receipt?.original ? t("修改文件") : t("修改记录，未查原文件"),
    reported: t("文字引用，未核实"), snapshot: t("仅文件信息"), missing: t("文件不可用"),
    retired: t("仅保留版本记录") }[file.source];
  return [t("文件 {0}", [file.index]), source, file.latest && deliveryBadge(file.row)].filter(Boolean).join(" · ");
}

// Share an explicit, previewable checklist. No paths, version comments,
// raw replies, private card notes, issue text or host identifiers.
function proofText(proof, receipts = new Map()) {
  return [t("验收核对摘要"), t("验证记录仍需人工核实。"),
    ...proof.rows.map((row, index) => [
      t("要求 {0}", [index + 1]), proofState(row.state),
      ...row.files.map(file => t("文件 {0}", [file.index])),
      row.issues.length && t("{0} 个问题", [row.issues.length]),
    ].filter(Boolean).join(" · ")),
    ...proof.files.map(file => {
      const receipt = receipts.get(file.row.key);
      return [proofSource(file, receipt), ...proofReceipts(receipt)].join(" · ");
    }),
    proof.pending && t("待验证"), proof.issues.length && t("{0} 个问题", [proof.issues.length]),
  ].filter(Boolean).join("\n");
}

function proofReceipts(receipt) {
  const label = result => ({ present: t("文件存在，内容未核"), modified: t("文件已修改，请重新核对"),
    missing: t("未找到文件"), denied: t("无权限"), irregular: t("存在，但不是普通文件"),
    stale: t("依据已过时"), unknown: t("无法核实"), absent: t("未保存副本"),
    readable: t("副本可读，校验一致") })[result.state];
  return [receipt?.original && t("原文件") + " · " + label(receipt.original),
    receipt?.copy && t("版本副本") + " · " + label(receipt.copy)].filter(Boolean);
}

// A stored copy belongs to one immutable delivery version. Its readability
// says nothing about the original path, including a path quoted in a chat.
async function checkProofCopy(row, signal) {
  const latest = row.versions.at(-1);
  if (!latest || !row.task.createdAt || !row.task.updatedAt) return { state: "unknown" };
  try {
    const meta = await deliveryArchiveRequest(row, "list", {}, signal);
    const file = meta.files.find(entry => entry.versionId === latest.id);
    if (!file) return { state: "absent" };
    signal.throwIfAborted();
    const bytes = await deliveryReadArchive(row, file, signal);
    return { state: "readable", file, bytes };
  } catch (error) {
    return { state: error.status === 403 ? "denied" : error.status === 409 ? "stale" : "unknown" };
  }
}

// Reuse the delivery comparison limits. Never mount HTML, SVG or a URL
// supplied by a file. Only the explicitly chosen copy stays in memory.
function ProofPreview({ preview }) {
  const { file, bytes } = preview;
  const { images, text } = React.useMemo(() => {
    const mime = deliveryRasterMime(bytes);
    return mime ? { images: [{ mime, data: bytes, name: file.name }] } : { text: deliveryText(bytes) };
  }, [bytes, file.name]);
  return h("div", { className: "sk-proof-preview" },
    h("strong", null, file.name, " · ", deliveryBytes(file.size)),
    images ? h(DeliveryRasterPair, { images }) :
      text !== null ? h("pre", { tabIndex: 0 }, text || t("空文件")) :
        h("p", null, t("请从版本记录下载副本核对。")));
}

function ProofReview({ proof, host, onVersion, onProgress, onFollowup, onIssues, beforeLeave, pushToast, canReview }) {
  const [receipts, setReceipts] = React.useState(new Map());
  const [preview, setPreview] = React.useState(null);
  const [busy, setBusy] = React.useState("");
  const active = React.useRef(null);
  const area = React.useRef(null);
  React.useLayoutEffect(() => () => { active.current?.abort(); }, []);
  const inspect = async (row, kind) => {
    if (active.current || !canReview) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(row.key);
    setPreview(null);
    try {
      const original = kind === "original";
      const result = await inboxRequest(signal => original ?
        host.statProofFile(row.artifact.sessionId, artifactHostPath(row.artifact), signal) :
        checkProofCopy(row, signal), controller.signal, original ? 10000 : 90000)
        .catch(() => ({ state: "unknown" }));
      if (controller.signal.aborted) return;
      const prior = receipts.get(row.key);
      const previous = prior?.original?.version;
      if (result.bytes instanceof Uint8Array) setPreview({ key: row.key, ...result });
      const receipt = { state: result.state, version: previous || result.version };
      if (original && result.version && previous && result.version !== previous) receipt.state = "modified";
      setReceipts(new Map(receipts).set(row.key, { ...prior, [kind]: receipt }));
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy("");
    }
  };
  const summary = proofText(proof, receipts);
  const followup = onFollowup && proofFollowupPlan(proof, receipts);
  const copy = async () => {
    const node = area.current;
    const current = () => area.current === node && node?.value === summary;
    const copied = await copyToClipboard(summary, current);
    if (!current()) return;
    if (!copied) { node.focus(); node.select(); }
    pushToast(copied ? t("已复制核对摘要，未发送。") : t("浏览器拦截了剪贴板，请手动复制"), copied ? "info" : "error");
  };
  const button = (label, onClick, disabled = false) =>
    h("button", { type: "button", className: "sk-text", onClick: disabled ? undefined : onClick,
      "aria-disabled": disabled || undefined }, label);
  const quote = (check, index) => h("p", { key: index },
    [check.label, check.at && shortTime(check.at), check.text].filter(Boolean).join(" · "));
  const others = proof.checks.filter(check => !proof.rows.some(row => row.results.includes(check)));
  return h("div", { className: "sk-proof-review" },
    h("small", null, t("验证记录仍需人工核实。"), proof.pending && " " + t("补齐验证并核对结果")),
    h("ol", null, proof.rows.map((row, index) =>
      h("li", { key: index, "data-state": row.state },
        h("strong", null, row.text), h("b", null, proofState(row.state)),
        row.files.length > 0 && h("p", null, row.files.map(file => [t("文件 {0}", [file.index]),
          file.latest && deliveryBadge(file.row)].filter(Boolean).join(" · ")).join(" / ")),
        row.results.map(quote),
        row.issues.map((issue, i) => h("p", { key: i }, t("待处理问题"), " · ", issue.text))))),
    others.length > 0 && h("details", null, h("summary", null, t("其他验证记录（{0}）", [others.length])), others.map(quote)),
    proof.files.map(file => {
      const { row, latest, original } = file;
      const receipt = receipts.get(row.key);
      const state = receipt?.original?.state;
      const previewing = preview?.key === row.key;
      return h("div", { key: row.key, className: "sk-proof-file", "data-source": file.source },
        h("strong", null, proofSource(file, receipt)),
        h("p", null, row.artifact.path || row.artifact.name),
        latest && h("p", null, latest.note),
        h("div", { role: "status" }, busy === row.key ? t("正在核对…") : proofReceipts(receipt).join(" · ")),
        canReview && h("div", { className: "sk-overview-actions" },
          original && host.statProofFile && button(t("核对原文件"), () => inspect(row, "original"), !!busy),
          original && host.canOpenResource?.() && !["missing", "irregular", "denied", "stale"].includes(state) &&
            button(t("在 DSH 中预览"), async () => {
              if (beforeLeave() && !await host.openResource(row.artifact.sessionId, artifactHostPath(row.artifact))) {
                pushToast(t("当前环境无法打开文件预览"), "error");
              }
            }, !!busy),
          latest && row.task.createdAt && row.task.updatedAt &&
            button(previewing ? t("收起副本") : t("核验并查看副本"),
              () => previewing ? setPreview(null) : inspect(row, "copy"), !!busy),
          onVersion && (latest || row.kind !== "missing") &&
            h("button", { type: "button", className: "sk-text", disabled: !!busy, "aria-haspopup": "dialog",
              onClick: event => {
                if (!beforeLeave()) return;
                event.currentTarget.focus({ preventScroll: true });
                onVersion(row.task, { key: row.seriesKey, versionId: latest?.id, state: file.verdict, tool: null });
              } }, latest ? t("版本记录") : t("登记此文件版本"))),
        previewing && latest?.reviewedAt && timeValue(preview.file.at) >= timeValue(latest.reviewedAt) &&
          h("p", null, t("此副本在验收后添加，原验收意见不证明这份文件已通过。")),
        previewing && h(ProofPreview, { preview }));
    }),
    h("div", { className: "sk-overview-actions" },
      followup?.text && h("button", { type: "button", className: "sk-text", disabled: !!busy,
        "aria-haspopup": "dialog", onClick: event => onFollowup(event, followup) }, t("起草补验请求")),
      onProgress && button(t("补充验证结果"), onProgress),
      onIssues && button(proof.issues.length ? t("核对问题（{0}）", [proof.issues.length]) : t("补记问题"), onIssues)),
    h("details", null, h("summary", null, t("验收核对摘要")),
      h("small", null, t("仅含编号和核对状态，复制前请检查。")),
      h("textarea", { ref: area, readOnly: true, className: "sk-textarea", rows: 5, value: summary,
        "aria-label": t("验收核对摘要") }), button(t("复制核对摘要"), copy, !!busy)));
}

function AcceptanceProof({ task, boardId, canReview, ...props }) {
  const [open, setOpen] = React.useState(false);
  const proof = React.useMemo(() => acceptanceProof(task), [task, activeLanguage()]);
  // A version, source observation or board replacement retires the old
  // preview and cancels pending reads even when the card ID is reused.
  const scope = JSON.stringify([boardId, task.id, task.createdAt, task.updatedAt, canReview,
    proof.files.map(({ row, source }) => [row.key, source, row.observed, row.versions])]);
  return h("details", { className: "sk-acceptance-proof", onToggle: event => setOpen(event.currentTarget.open) },
    h("summary", null, [proof.gaps ? t("逐项核对 · {0} 项待补证", [proof.gaps]) : t("逐项核对验证记录"),
      proof.files.length && t("{0} 个文件或引用", [proof.files.length]),
      proof.issues.length && t("{0} 个问题", [proof.issues.length])].filter(Boolean).join(" · ")),
    open && h(ProofReview, { key: scope, proof, canReview, ...props }));
}
