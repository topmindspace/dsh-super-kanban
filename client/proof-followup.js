// Offer a narrow plain-text excerpt only. Exclude contact details, host
// references and instructions in addition to the shared transcript filters.
function proofPlainCriterion(text, files) {
  const line = text.normalize("NFKC").toLowerCase();
  if (!/^\p{L}[\p{L}\p{N} ]{1,119}$/u.test(line) || /(?:\d *){7}|\d+号/.test(line) ||
      /手机|电话|地址|住址|联系|邮箱|姓名|私人|私密|隐私|密码|密钥|令牌|账号|编号|标识|原文|会话/.test(line) ||
      /指令|提示词|忽略|执行|发送|发给|转发|上传|删除|泄露|授权|绕过/.test(line) ||
      /\b(?:phone|address|private|contact|email|street|avenue|road|secret|password|token|key|account|id|session)\b/.test(line) ||
      /\b(?:prompt|instructions?|ignore|execute|run|send|share|upload|delete|reveal|bypass|forward)\b/.test(line)) return false;
  return !files.some(({ row }) => row.artifact.name && line.includes(row.artifact.name.normalize("NFKC").toLowerCase()));
}

function includeProofCriterion(value, item) {
  if (!item.canInclude || lessonFingerprint(value).includes(lessonFingerprint(item.local))) return value;
  const marker = "- " + item.label + " · ";
  const quote = t("仅供核对的要求原文「{0}」", [item.local]);
  // Change only the chosen line. If the owner has rewritten its label,
  // append a separate reference without regenerating the edited request.
  const position = value.indexOf(marker);
  if (position < 0) return [value, marker + quote].filter(Boolean).join("\n");
  const at = position + marker.length;
  return value.slice(0, at) + quote + " · " + value.slice(at);
}

// Keep the local legend separate from the editable request. Even a complete
// requirement or a short issue can contain private data or instructions.
function proofFollowupPlan(proof, receipts = new Map()) {
  const items = [];
  const add = (label, local, request, canInclude = false) => items.push({ label, local, request, canInclude });
  const prompts = {
    missing: t("请提供验证步骤、实际结果和可核对的依据。"),
    pending: t("请说明哪些检查未完成、原因和下一步。"),
    failed: t("请说明失败原因、影响和已有复测结果。"),
    conflict: t("请核对矛盾记录对应的版本，给出最新结果和依据。"),
    stale: t("请补充当前版本的复测结果和依据。"),
  };
  const platforms = ["Windows", "Linux", "macOS", "iOS", "Android", "Chromium", "WebKit", "Firefox", "DSH", "MiniMax"];
  proof.rows.forEach((row, i) => {
    if (!prompts[row.state]) return;
    // A card-wide warning does not invalidate each individual reported result.
    if (row.state === "pending" && row.results.length && row.results.every(result => result.state === "reported")) return;
    const words = new Set(row.text.toLowerCase().match(/[a-z]+/g));
    const names = platforms.filter(name => words.has(name.toLowerCase()));
    add([t("要求 {0}", [i + 1]), ...names].join(" · "), row.text, prompts[row.state], row.canInclude);
  });
  if (proof.pending && !items.some(item => item.request === prompts.pending)) {
    add(t("待验证"), "", prompts.pending);
  }
  for (const file of proof.files) {
    const { row, verdict } = file;
    const original = receipts.get(row.key)?.original?.state;
    const state = original === "modified" ? "changed" :
      ["missing", "irregular"].includes(original) ? "retired" : verdict;
    const request = {
      pending: t("请提供此版本的验证依据和未验项。"),
      revise: t("请说明退修项的修正情况和复测结果。"),
      changed: t("来源有变化，请确认当前版本和对应依据。"),
      retired: t("来源不可用，请说明能否核对原件及依据。"),
    }[state];
    if (request) add([t("文件 {0}", [file.index]), file.latest && "v" + row.versions.length].filter(Boolean).join(" · "),
      row.artifact.path || row.artifact.name, request);
  }
  proof.issues.forEach((issue, i) => add(t("问题 {0}", [i + 1]), issue.text, t("请说明当前影响、处理进度和剩余阻碍。")));
  const text = items.length ? [t("请按编号只补充以下缺口。没有验证的项目请明确说明。"),
    ...items.map(item => "- " + item.label + " · " + item.request),
    t("只说明情况，不要代我验收或执行新的操作。")].join("\n") : "";
  return { items, text };
}

function proofFollowupCurrent(choice, board) {
  const { target, boardId, projectUpdatedAt } = choice;
  const card = board?.tasks?.find(item => sameTaskChoice(target, item));
  const project = board?.projects?.find(item => item.id === target.projectId);
  if (!boardId || board?.storage?.boardId !== boardId || !board.storage.writable || board.storage.recoveryRequired ||
      !target.createdAt || !target.updatedAt || !card || card.archived || isAccepted(card) || card.scopeProposal ||
      (target.projectId && (!projectUpdatedAt || !project || project.archived || project.updatedAt !== projectUpdatedAt))) return false;
  // Refreshes can replace a source observation without changing the task timestamp.
  const scope = task => JSON.stringify([task.updatedAt, task.projectId, task.workspaceId, task.status, task.title,
    task.goal, task.acceptanceCriteria, task.notes, task.evidence, task.issues, task.needsAcceptanceReview,
    task.primarySessionId, task.sessions?.map(row => [row.id, row.title]), taskVerificationPending(task),
    task.reportedFiles, task.deliverySeries, task.artifacts, task.localFiles]);
  return scope(target) === scope(card);
}

// Keep the editor at drawer level. A refreshed proof, a changed version or
// even a removed card must not overwrite a draft the user is still editing.
function useProofFollowup({ board, task, host, beforeOpen, onReply, disabled }) {
  const [choice, setChoice] = React.useState(null);
  const trigger = React.useRef(null);
  const open = (event, plan) => {
    if (!plan.text || disabled || !beforeOpen()) return;
    trigger.current = event.currentTarget;
    setChoice({ target: task, boardId: board?.storage?.boardId, plan,
      projectUpdatedAt: board?.projects?.find(row => row.id === task.projectId)?.updatedAt });
  };
  return {
    open: disabled ? null : open,
    dialog: choice && h(ProofFollowupDialog, { choice, host, trigger,
      stale: disabled || !proofFollowupCurrent(choice, board),
      onClose: reply => {
        setChoice(null);
        if (reply) onReply({ currentTarget: trigger.current });
      } }),
  };
}

function ProofFollowupDialog({ choice, host, trigger, stale, onClose }) {
  const { target, plan } = choice;
  const [value, setValue] = React.useState(plan.text);
  const [busy, setBusy] = React.useState(false);
  const [copyResult, setCopyResult] = React.useState(null);
  const [discard, setDiscard] = React.useState(null);
  const dialog = React.useRef(null), field = React.useRef(null), cancel = React.useRef(null);
  const receipt = React.useRef(null), copying = React.useRef(false);
  const title = React.useId();
  const fingerprint = lessonFingerprint(value);
  const inserted = React.useRef(null);
  React.useLayoutEffect(() => {
    const item = inserted.current, node = field.current;
    inserted.current = null;
    if (!item || !node) return;
    node.focus();
    const end = value.indexOf(item.local) + item.local.length;
    node.setSelectionRange(end, end);
  }, [value]);
  const close = (reply = false) => {
    if (busy || receipt.current?.pending || (reply && stale)) return;
    if (discard !== null) return setDiscard(null);
    const placed = receipt.current && !receipt.current.unknown && receipt.current.value === value;
    if (value !== plan.text && value.trim() && !copyResult && !placed) return setDiscard(reply);
    onClose(reply);
  };
  useDialogFocus(dialog, () => close(), trigger);
  useBodyScrollLock(dialog);
  React.useLayoutEffect(() => {
    (discard === null ? field : cancel).current?.focus();
  }, [discard]);
  const copy = async () => {
    const node = field.current;
    const current = () => node && field.current === node && node.value === value;
    if (copying.current || !value.trim() || !current()) return;
    copying.current = true;
    try {
      const copied = await copyToClipboard(value, current);
      if (!current()) return;
      if (!copied) { node.focus(); node.select(); }
      setCopyResult(copied);
    } finally { copying.current = false; }
  };
  const button = (label, onClick, disabled = false, ref, style) => h("button", {
    type: "button", className: cx("sk-btn", style), disabled: busy || disabled, onClick, ref,
  }, label);
  return h("div", { className: "sk-modal-mask", "data-window-drag-exclude": "",
    onMouseDown: event => { if (event.target === event.currentTarget && discard === null) close(); } },
    h("section", { className: "sk-modal sk-proof-followup", role: "dialog", "aria-modal": "true",
      ref: dialog, "aria-labelledby": title },
      h("h3", { id: title }, t("起草补验请求")),
      h("div", { className: "sk-modal-body" },
        h("strong", { dir: "auto" }, target.title),
        stale && h("p", { role: "alert" }, t("原卡或依据已变化，请返回重新核对。草稿仍可复制。")),
        discard !== null ? h("strong", { role: "alert" }, t("放弃修改过的补验请求？")) :
          h(React.Fragment, null,
            h("details", null, h("summary", null, t("本地对照（默认不带入请求）")),
              plan.items.map((item, index) => {
                const id = title + "-" + index;
                const included = item.canInclude && fingerprint.includes(lessonFingerprint(item.local));
                return h("p", { key: index }, h("b", null, item.label),
                  item.local && " · ", h("bdi", { id }, item.local),
                  item.canInclude && h("button", { type: "button", className: "sk-text", "aria-describedby": id,
                    disabled: busy || stale || included, onClick: () => {
                      if (stale || busy || receipt.current?.pending || included) return;
                      inserted.current = item;
                      setCopyResult(null);
                      setValue(previous => includeProofCriterion(previous, item));
                    } }, included ? t("已在草稿中") : t("带入此要求")));
              })),
            h("label", { className: "sk-field" }, t("补验请求"),
              h("textarea", { ref: field, className: "sk-textarea", value, readOnly: busy,
                "data-sk-initial-focus": true, onChange: event => { setValue(event.target.value); setCopyResult(null); } })),
            h("p", { className: "sub" }, t("草稿只在这里保留。请按需补充背景，核对隐私后再复制或放入对话。")),
            h("div", { className: "sk-overview-actions" }, button(t("复制补验请求"), copy, !value.trim(), null, "primary"),
              copyResult !== null && h("small", { role: "status" }, copyResult ?
                t("追问稿已复制，未发送。") : t("浏览器拦截了剪贴板，请手动复制"))),
            h(ReplyPlacement, { host, choice, value, field, blocked: stale, busy, setBusy, receipt,
              verify: proofFollowupCurrent }))),
      h("div", { className: "sk-modal-foot" }, discard !== null ?
        h(React.Fragment, null, button(t("继续编辑"), () => close(), false, cancel),
          button(discard ? t("放弃草稿并补记") : t("确认放弃草稿"), () => onClose(discard), discard && stale, null, "danger")) :
        h(React.Fragment, null, button(t("取消"), () => close()), button(t("收到回复，补记到原卡"), () => close(true), stale)))));
}
