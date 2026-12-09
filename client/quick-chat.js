async function readChatReply({ mode, input, context, reference, signal, onEvent }) {
  const response = await fetch(new URL(`${API}/chat`, document.baseURI), {
    method: "POST", credentials: "same-origin", headers: localeHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ mode, input, context, reference }), signal,
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(payload?.message || (response.status === 404 ? t("当前看板版本不支持快聊") : t("快聊连接失败")));
  }
  if (!response.body || !/^application\/x-ndjson(?:\s*;|\s*$)/i.test(response.headers.get("content-type") || "")) {
    throw new Error(t("快聊响应格式无效，请检查连接后重试"));
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) throw new Error(t("回答连接已断开，请重试"));
      bytes += value.byteLength;
      if (bytes > 512_000) throw new Error(t("回答超过接收上限"));
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          throw new Error(t("快聊响应格式无效，请重试"));
        }
        if (event?.type === "done") return;
        if (event?.type === "error" && typeof event.message === "string") throw new Error(event.message);
        if ((event?.type === "start" && typeof event.model === "string") ||
            (event?.type === "delta" && typeof event.text === "string")) onEvent(event);
        else throw new Error(t("快聊响应格式无效，请重试"));
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function chatContext(turns, route) {
  const recent = [];
  let size = 0;
  for (const turn of turns.slice().reverse()) {
    // 翻译、润色等一次性模式以及未完成的回答不进入追问上下文。
    if ((turn.mode && turn.mode !== "ask") || turn.stopped) continue;
    if (!route?.ok || turn.provider !== route.provider || turn.model !== route.model) break;
    size += turn.input.length + turn.answer.length;
    if (size > 24_000 || recent.length >= 4) break;
    recent.unshift({ input: turn.input, answer: turn.answer });
  }
  return recent.length ? { provider: route.provider, model: route.model, turns: recent } : undefined;
}

// 与 Host 的 server/quick-chat.mjs 保持一致：问答可连续追问，其余模式每次只处理当前输入。
const CHAT_MODES = {
  ask: { get label() { return t("问答"); }, get placeholder() { return t("问点什么…（Enter 发送）"); }, get hint() { return t("可连续追问，最近几轮问答会作为上下文。"); } },
  prompt: { get label() { return t("写提示词"); }, get placeholder() { return t("用一两句话描述想让 AI 完成的事"); }, get hint() { return t("把想法整理成可直接发给会话的任务提示词。"); } },
  explain: { get label() { return t("解释"); }, get placeholder() { return t("粘贴报错、代码或术语"); }, get hint() { return t("解释含义，并给出可能原因和下一步。"); } },
  summarize: { get label() { return t("总结"); }, get placeholder() { return t("粘贴要总结的内容"); }, get hint() { return t("先给结论，再列要点。"); } },
  polish: { get label() { return t("润色"); }, get placeholder() { return t("粘贴要润色的文字"); }, get hint() { return t("保持原意，让表达更清晰简洁。"); } },
  "translate-zh": { get label() { return t("译成中文"); }, get placeholder() { return t("粘贴要翻译的原文"); }, get hint() { return t("只翻译当前原文。"); } },
  "translate-en": { get label() { return t("译成英文"); }, get placeholder() { return t("粘贴要翻译的原文"); }, get hint() { return t("只翻译当前原文。"); } },
};
const CHAT_INPUT_LIMIT = 4000;
const CHAT_REFERENCE_LIMIT = 6000;
const CHAT_TURN_LIMIT = 30;

/** 快聊记录只放在当前窗口的内存里：关闭弹窗不丢，刷新窗口或点「新对话」即清空，不写入磁盘。 */
const chatStore = createStore({ turns: [], mode: "ask", input: "", reference: null });

function patchChat(patch) {
  chatStore.set((current) => ({ ...current, ...(typeof patch === "function" ? patch(current) : patch) }));
}

/** 把任务整理成快聊的参考资料（只在用户主动选择「就此任务快聊」时生成）。 */
function taskChatReference(task) {
  const goal = goalInfoOf(task);
  const list = (title, items) => items.length ? t("{0}：\n{1}", [title, items.map((item) => `- ${item}`).join("\n")]) : "";
  const subtasks = subtasksOf(task);
  const text = [
    t("任务：{0}", [task.title]),
    t("状态：{0} · {1} · 优先级 {2}", [STATUS_META[statusOf(task)].label, taskProgressLabel(task), task.priority || "P2"]),
    task.workspaceTitle ? t("工作区：{0}", [task.workspaceTitle]) : "",
    task.projectName ? t("项目：{0}", [task.projectName]) : "",
    task.dueDate ? t("到期日：{0}", [task.dueDate]) : "",
    goal?.text ? t("目标：{0}", [goal.text]) : "",
    task.acceptanceCriteria ? t("验收条件：{0}", [task.acceptanceCriteria]) : "",
    list(t("关键事实"), keyFactsOf(task).map((fact) => fact.text).filter(Boolean).slice(0, 8)),
    list(t("未解决的问题"), (task.issues || []).map((issue) => issue?.text).filter(Boolean).slice(0, 6)),
    list(t("下一步"), (task.nextSteps || []).filter(Boolean).slice(0, 6)),
    list(t("子任务"), subtasks.slice(0, 12).map((item) => `${item.done ? "[x]" : "[ ]"} ${item.title || item.text || ""}`)),
    list(t("交付物"), artifactsOf(task).slice(0, 6).map((item) => item.path || item.name).filter(Boolean)),
    task.notes ? t("备注：{0}", [task.notes]) : "",
  ].filter(Boolean).join("\n");
  return { title: clip(task.title, 80), text: text.slice(0, CHAT_REFERENCE_LIMIT) };
}

/* --------------------------- Markdown（精简） --------------------------- */

/** 行内标记：`code`、**加粗**、*强调* 与 http(s) 链接。只生成 React 节点，不拼接 HTML。 */
function renderInline(text, keyPrefix) {
  const nodes = [];
  const pattern = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\((https?:\/\/[^\s)]+)\))|(\*[^*\s][^*\n]*\*)/g;
  let last = 0;
  let index = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const token = match[0];
    const key = `${keyPrefix}:${index++}`;
    if (match[1]) nodes.push(h("code", { key }, token.slice(1, -1)));
    else if (match[2]) nodes.push(h("strong", { key }, token.slice(2, -2)));
    else if (match[3]) nodes.push(h("a", { key, href: match[4], target: "_blank", rel: "noopener noreferrer" }, token.slice(1, token.indexOf("](") )));
    else nodes.push(h("em", { key }, token.slice(1, -1)));
    last = match.index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

const MD_FENCE = /^\s*```+\s*([\w+#.-]*)\s*$/;
const MD_HEADING = /^\s{0,3}(#{1,6})\s+(.*)$/;
const MD_QUOTE = /^\s{0,3}>\s?/;
const MD_LIST = /^(\s*)(?:([-*+])|(\d+)[.)])\s+(.*)$/;

/** 模型回答的块级渲染：代码块、标题、引用、列表和段落；流式输出中未闭合的代码块同样可读。 */
function markdownBlocks(source) {
  const lines = String(source || "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    const fence = line.match(MD_FENCE);
    if (fence) {
      const code = [];
      index += 1;
      while (index < lines.length && !/^\s*```+\s*$/.test(lines[index])) code.push(lines[index++]);
      index += 1;
      blocks.push({ type: "code", lang: fence[1], text: code.join("\n") });
    } else if (!line.trim()) {
      index += 1;
    } else if (MD_HEADING.test(line)) {
      const heading = line.match(MD_HEADING);
      blocks.push({ type: "heading", level: heading[1].length, text: heading[2] });
      index += 1;
    } else if (MD_QUOTE.test(line)) {
      const quote = [];
      while (index < lines.length && MD_QUOTE.test(lines[index])) quote.push(lines[index++].replace(MD_QUOTE, ""));
      blocks.push({ type: "quote", text: quote.join("\n") });
    } else if (MD_LIST.test(line)) {
      const items = [];
      while (index < lines.length) {
        const item = lines[index].match(MD_LIST);
        if (item) items.push({ marker: item[3] ? `${item[3]}.` : "•", depth: Math.min(3, Math.floor(item[1].length / 2)), text: item[4] });
        else if (items.length && /^\s{2,}\S/.test(lines[index]) && !MD_FENCE.test(lines[index])) items.at(-1).text += "\n" + lines[index].trim();
        else break;
        index += 1;
      }
      blocks.push({ type: "list", items });
    } else {
      const paragraph = [];
      while (index < lines.length && lines[index].trim() && ![MD_FENCE, MD_HEADING, MD_QUOTE, MD_LIST].some((rule) => rule.test(lines[index]))) {
        paragraph.push(lines[index++]);
      }
      blocks.push({ type: "paragraph", text: paragraph.join("\n") });
    }
  }
  return blocks;
}

function MarkdownLite({ text, onCopyCode }) {
  return h("div", { className: "sk-md" }, markdownBlocks(text).map((block, key) => {
    if (block.type === "code") {
      return h("div", { key, className: "sk-md-code" },
        h("div", { className: "sk-md-code-head" }, h("span", null, block.lang || t("代码")),
          onCopyCode ? h("button", { type: "button", className: "sk-text", onClick: () => onCopyCode(block.text) }, t("复制代码")) : null),
        h("pre", { tabIndex: 0 }, h("code", null, block.text)));
    }
    if (block.type === "heading") {
      return h("p", { key, className: "sk-md-heading", role: "heading", "aria-level": Math.min(6, block.level + 3) }, renderInline(block.text, key));
    }
    if (block.type === "quote") return h("blockquote", { key }, renderInline(block.text, key));
    if (block.type === "list") {
      return h("ul", { key, className: "sk-md-list" }, block.items.map((item, index) =>
        h("li", { key: index, style: item.depth ? { marginInlineStart: item.depth * 16 } : undefined },
          h("span", { className: "sk-md-marker", "aria-hidden": "true" }, item.marker), h("span", null, renderInline(item.text, `${key}:${index}`)))));
    }
    return h("p", { key }, renderInline(block.text, key));
  }));
}

/* ------------------------------- 快聊弹窗 ------------------------------- */

function QuickChat({ route, modelOpen, onModel, onClose, pushToast, host, sessionId, workspaceId, seed }) {
  const session = useStore(chatStore);
  const { turns, mode, input, reference } = session;
  const [attempt, setAttempt] = React.useState(() => null);
  const [busy, setBusy] = React.useState(false);
  const [saving, setSaving] = React.useState("");
  const request = React.useRef(null);
  const dialogRef = React.useRef(null);
  const inputRef = React.useRef(null);
  const outputRef = React.useRef(null);
  const followOutput = React.useRef(true);
  const titleId = React.useId();
  const meta = CHAT_MODES[mode] || CHAT_MODES.ask;
  useDialogFocus(dialogRef, onClose);
  useBodyScrollLock();
  React.useEffect(() => {
    if (seed?.reference || seed?.mode || seed?.input) {
      patchChat({
        ...(seed.reference ? { reference: seed.reference, mode: "ask" } : {}),
        ...(Object.hasOwn(CHAT_MODES, seed.mode || "") ? { mode: seed.mode } : {}),
        ...(seed.input ? { input: String(seed.input).slice(0, CHAT_INPUT_LIMIT) } : {}),
      });
    }
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, []);
  React.useLayoutEffect(() => {
    const node = outputRef.current;
    if (node && followOutput.current) node.scrollTop = node.scrollHeight;
  }, [turns, attempt]);

  const focusInput = () => inputRef.current?.focus({ preventScroll: true });
  const changeMode = (next) => {
    patchChat({ mode: next });
    focusInput();
  };
  const reset = () => {
    // 先解除当前请求的归属，迟到的回调才不会把已清空的记录写回来。
    const active = request.current;
    request.current = null;
    active?.abort();
    setBusy(false);
    patchChat({ turns: [], reference: null });
    setAttempt(null);
    focusInput();
  };
  const send = async (event, retry) => {
    event?.preventDefault();
    const text = (retry ? retry.input : input).trim();
    const useMode = retry ? retry.mode || "ask" : mode;
    if (request.current || !text || route?.ok === false) return;
    const controller = new AbortController();
    request.current = controller;
    followOutput.current = true;
    // 重新生成：旧回答不进入上下文，但要等新回答成功后才被替换，失败或停止时原回答保留。
    const replaces = retry?.index;
    const history = replaces === undefined ? turns : turns.slice(0, replaces);
    const context = useMode === "ask" ? chatContext(history, route) : undefined;
    const attached = useMode === "ask" ? reference : null;
    const again = { input: text, mode: useMode, index: replaces };
    let current = { mode: useMode, input: text, answer: "", status: t("正在连接模型…"), reference: attached?.title, replaces };
    const update = (patch) => {
      current = { ...current, ...patch };
      setAttempt(current);
    };
    const record = (extra) => {
      const { status: _status, error: _error, retry: _retry, replaces: _replaces, ...turn } = current;
      patchChat((state) => {
        const next = { ...turn, ...extra };
        const list = replaces === undefined || replaces >= state.turns.length ? [...state.turns, next]
          : [...state.turns.slice(0, replaces), next, ...state.turns.slice(replaces + 1)];
        // 输入框里仍是刚发出的这段文字时清空，其余情况保留用户正在写的草稿。
        return { turns: list.slice(-CHAT_TURN_LIMIT), input: !retry || state.input.trim() === text ? "" : state.input };
      });
      setAttempt(null);
    };
    const stopped = () => {
      if (replaces !== undefined) setAttempt(null);
      else if (current.answer) record({ stopped: true });
      else update({ status: t("已停止"), retry: again });
    };
    setAttempt(current);
    setBusy(true);
    focusInput();
    try {
      await readChatReply({ mode: useMode, input: text, context, reference: attached || undefined, signal: controller.signal, onEvent: (chunk) => {
        if (request.current !== controller || controller.signal.aborted) return;
        if (chunk.type === "start") update({ model: chunk.model, provider: chunk.provider, status: t("正在回答…") });
        if (chunk.type === "delta") update({ answer: current.answer + chunk.text, status: t("正在回答…") });
      } });
      if (request.current !== controller) return;
      if (controller.signal.aborted) stopped();
      else record(null);
    } catch (cause) {
      if (request.current !== controller) return;
      if (controller.signal.aborted) stopped();
      else update({ status: "", error: cause.message, retry: again });
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  };
  const stop = (event) => {
    event.preventDefault();
    request.current?.abort();
    focusInput();
  };
  const toSession = async (text) => {
    const target = sessionId || host?.currentSession?.();
    if (!target || !host?.placeDraft) {
      pushToast(t("请先打开一个会话，再把内容放入输入框"), "error");
      return;
    }
    setSaving("draft");
    try {
      const result = await host.placeDraft(target, text);
      if (result?.ok && result.result === "applied") {
        pushToast(t("已放入会话输入框，确认后发送"), "info");
        onClose();
      } else {
        const copied = await copyToClipboard(text);
        pushToast((result?.result === "preserved" ? t("输入框已有草稿") : t("会话输入框未就绪")) + (copied ? t("，内容已复制") : t("，请手动复制")), copied ? "info" : "error");
      }
    } finally {
      setSaving("");
    }
  };
  const toTask = async (turn) => {
    setSaving("task");
    try {
      const title = clip(turn.input.split("\n").find((line) => line.trim())?.trim() || t("快聊记录"), 80);
      await command("task.create", { title, status: "backlog", notes: turn.answer.slice(0, 4000), ...(workspaceId ? { workspaceId } : {}) });
      pushToast(t("已存为待办任务「{0}」", [title]), "info");
    } catch (cause) {
      pushToast(t("保存失败：{0}", [cause.message]), "error");
    } finally {
      setSaving("");
    }
  };

  const currentModel = selectedModelLabel(route);
  const lastModelTurn = turns.findLast?.((turn) => turn.model);
  const newModel = mode === "ask" && lastModelTurn && route?.ok &&
    (lastModelTurn.provider !== route.provider || lastModelTurn.model !== route.model);
  const copyCode = (code) => copyWithToast(code, t("代码"), pushToast);
  const question = (turn) => h("div", { className: "sk-chat-question" },
    turn.mode && turn.mode !== "ask" ? h("span", { className: "sk-chat-tag" }, CHAT_MODES[turn.mode]?.label) : null,
    turn.reference ? h("span", { className: "sk-chat-tag", title: t("参考：{0}", [turn.reference]) }, t("带参考")) : null,
    h("p", { className: "sk-preserve-lines" }, turn.input));
  const turnNode = (turn, index) => busy && attempt?.replaces === index ? null : h("article", { className: "sk-chat-turn", key: index },
    question(turn),
    h("div", { className: "sk-chat-answer", "aria-label": t("模型回答") }, h(MarkdownLite, { text: turn.answer, onCopyCode: copyCode })),
    h("div", { className: "sk-chat-turn-meta" },
      h("span", { title: modelLabel(turn.provider, turn.model) }, [modelNameOf(turn.provider, turn.model), turn.stopped ? t("已停止") : ""].filter(Boolean).join(" · ")),
      h("span", { className: "sk-chat-actions" },
        h("button", { className: "sk-text", type: "button", onClick: () => copyWithToast(turn.answer, t("回答"), pushToast) }, t("复制")),
        host?.placeDraft ? h("button", { className: "sk-text", type: "button", disabled: Boolean(saving),
          title: t("把这段内容放入当前会话的输入框，由你确认后发送"), onClick: () => toSession(turn.answer) }, t("放入会话")) : null,
        h("button", { className: "sk-text", type: "button", disabled: Boolean(saving), title: t("新建一张待办任务，问题作标题，回答存入备注"),
          onClick: () => toTask(turn) }, t("存为任务")),
        index === turns.length - 1 && !busy ? h("button", { className: "sk-text", type: "button",
          onClick: () => send(null, { input: turn.input, mode: turn.mode, index }) }, t("重新生成")) : null)));
  const empty = !turns.length && !attempt;
  return h("div", { className: "sk-modal-mask", inert: inertProp(modelOpen), onMouseDown: (event) => event.target === event.currentTarget && onClose() },
    h("form", { className: "sk-modal sk-chat-modal", ref: dialogRef, role: "dialog", "aria-modal": modelOpen ? undefined : "true", "aria-labelledby": titleId, onSubmit: send },
      h("header", { className: "sk-chat-head" },
        h("h3", { id: titleId }, h(Icon, { name: "chat", size: 15 }), t("快聊")),
        h("button", { className: "sk-btn sk-model-button", type: "button", onClick: onModel, "aria-label": t("切换模型"),
          title: route?.message || modelLabel(route?.provider, route?.model) || currentModel },
          h(Icon, { name: "spark", size: 14 }), h("span", null, currentModel)),
        turns.length || attempt ? h("button", { className: "sk-btn ghost", type: "button", onClick: reset, title: t("清空当前记录，开始新对话") }, t("新对话")) : null,
        h("button", { className: "sk-btn ghost icon", type: "button", "aria-label": t("关闭快聊"), title: t("关闭（Esc）· 记录保留到刷新窗口"), onClick: onClose },
          h(Icon, { name: "close", size: 14 }))),
      h("div", { className: "sk-chat-modes", role: "group", "aria-label": t("快聊模式") },
        Object.entries(CHAT_MODES).map(([id, item]) => h("button", { key: id, type: "button", className: "sk-chip", "aria-pressed": mode === id,
          disabled: busy, title: item.hint, onClick: () => changeMode(id) }, item.label))),
      route?.ok === false ? h("p", { className: "sk-error-detail", role: "alert" }, route.message) : null,
      h("div", { className: "sk-chat-thread", tabIndex: 0, ref: outputRef, "aria-label": t("快聊记录"),
        onScroll: (event) => {
          const node = event.currentTarget;
          followOutput.current = node.scrollHeight - node.clientHeight - node.scrollTop < 32;
        } },
        empty ? h("div", { className: "sk-chat-empty" },
          h("p", { className: "sk-chat-empty-title" }, meta.hint),
          h("p", null, t("内容会发送给当前模型；记录只保存在本窗口内存中，刷新或点「新对话」即清空。")),
          h("div", { className: "sk-chat-starters" },
            h("button", { type: "button", className: "sk-chip", onClick: () => changeMode("prompt") }, t("把想法写成任务提示词")),
            h("button", { type: "button", className: "sk-chip", onClick: () => changeMode("explain") }, t("解释一段报错")),
            h("button", { type: "button", className: "sk-chip", onClick: () => changeMode("summarize") }, t("总结一段内容")),
            h("button", { type: "button", className: "sk-chip", onClick: () => changeMode("translate-zh") }, t("翻译成中文")))) : null,
        turns.map(turnNode),
        attempt ? h("article", { className: "sk-chat-turn is-live" },
          question(attempt),
          attempt.answer ? h("div", { className: "sk-chat-answer", "aria-label": t("模型回答") }, h(MarkdownLite, { text: attempt.answer, onCopyCode: copyCode })) : null,
          attempt.status ? h("div", { className: "sk-chat-status", role: "status" },
            [attempt.status, modelNameOf(attempt.provider, attempt.model)].filter(Boolean).join(" · ")) : null,
          attempt.error ? h("p", { role: "alert", className: "sk-error-detail" }, attempt.error) : null,
          attempt.retry && !busy ? h("div", { className: "sk-chat-turn-meta" }, h("span", null, t("输入已保留")),
            h("button", { className: "sk-text", type: "button", onClick: () => send(null, attempt.retry) }, t("重试"))) : null) : null),
      newModel ? h("p", { className: "sub" }, t("已换模型：新问题从新一轮开始，之前的回答仍可查看。")) : null,
      reference ? h("div", { className: "sk-chat-reference" },
        h(Icon, { name: "file", size: 12 }),
        h("span", { title: reference.text }, t("参考任务：{0}", [reference.title])),
        mode === "ask" ? h("span", { className: "sk-chat-reference-note" }, t("随问题发送给模型")) : h("span", { className: "sk-chat-reference-note" }, t("仅问答模式使用")),
        h("button", { type: "button", className: "sk-text", "aria-label": t("移除参考任务"), onClick: () => patchChat({ reference: null }) }, t("移除"))) : null,
      h("div", { className: "sk-chat-composer" },
        h("textarea", { className: "sk-textarea", ref: inputRef, "data-sk-initial-focus": true, "aria-label": meta.label + t("输入"),
          rows: Math.min(8, Math.max(2, input.split("\n").length)), maxLength: CHAT_INPUT_LIMIT,
          placeholder: mode === "ask" && turns.length ? t("继续追问…（Enter 发送）") : meta.placeholder, value: input, readOnly: busy,
          onChange: (event) => patchChat({ input: event.target.value }),
          onKeyDown: (event) => {
            if (event.key !== "Enter" || isComposingKey(event) || event.shiftKey || event.altKey) return;
            send(event);
          } }),
        busy
          ? h("button", { key: "stop", className: "sk-btn", type: "button", onClick: stop }, h(Icon, { name: "stop", size: 13 }), t("停止"))
          : h("button", { key: "send", className: "sk-btn primary", type: "submit", disabled: !input.trim() || route?.ok === false,
              title: t("发送（Enter）") }, h(Icon, { name: "send", size: 13 }), t("发送"))),
      h("p", { className: "sk-chat-foot" }, t("Enter 发送 · Shift + Enter 换行 · Esc 关闭"),
        input.length > CHAT_INPUT_LIMIT * 0.8 ? h("span", null, ` · ${input.length}/${CHAT_INPUT_LIMIT}`) : null)));
}

/** 由浮层承载的快聊：会话页头菜单与悬浮看板不依赖任何一块已打开的看板即可使用。 */
function OverlayChat({ host }) {
  const request = useStore(overlayChatStore);
  React.useEffect(() => {
    overlayHosts += 1;
    return () => { overlayHosts -= 1; };
  }, []);
  return request ? h(OverlayChatHost, { key: request.token, host, request }) : null;
}

function OverlayChatHost({ host, request }) {
  const { data, reload, setData } = useBoardData();
  const [toasts, pushToast] = useToasts();
  const [modelOpen, setModelOpen] = React.useState(false);
  const modelTrigger = React.useRef(null);
  const root = React.useRef(null);
  const topLayer = useTopLayerPopover(root, true);
  const sessionId = request.sessionId || host.currentSession?.() || null;
  return h("div", { ref: root, className: "sk-overlay-host", popover: topLayer ? "manual" : undefined },
    h(QuickChat, { route: data?.aiRoute, modelOpen, host, sessionId, seed: request, pushToast,
      workspaceId: quickCapturePayload("", data?.tasks || [], sessionId).workspaceId,
      onModel: (event) => { modelTrigger.current = event.currentTarget; setModelOpen(true); },
      onClose: () => overlayChatStore.set(null) }),
    modelOpen && data ? h(ModelModal, { settings: data.settings || {}, returnFocus: modelTrigger, onClose: () => setModelOpen(false),
      onSave: ({ settings, aiRoute }) => {
        setData((current) => current ? { ...current, settings, aiRoute } : current);
        setModelOpen(false);
        pushToast(t("已切换模型"), "info");
        void reload(true);
      } }) : null,
    h("div", { className: "sk-toasts", role: "status", "aria-live": "polite", "aria-atomic": "false" },
      toasts.map((toast) => h("div", { key: toast.id, className: cx("sk-toast", toast.tone === "error" && "error") }, toast.text))));
}
