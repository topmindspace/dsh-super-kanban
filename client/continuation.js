function continuePurposes() {
  return {
    continue: [t("继续执行"), t("推进未完成项，验证变更并汇报结果。")],
    unblock: [t("排查阻塞"), t("定位首要阻塞并验证修复。需要用户决定时列出具体选择。")],
    verify: [t("验收产出"), t("按验收条件检查现有产物，逐项说明通过、失败或无法验证的依据。")],
    handoff: [t("整理交接"), t("整理已完成工作、约束、剩余事项和可复用产物，供下一会话接手。")],
  };
}

/** Host 未就绪时的本地模板（0 token），保证「继续任务」可用。 */
function localContinuePrompt(task, purpose, sessionId) {
  const goal = goalInfoOf(task);
  const facts = keyFactsOf(task);
  const issues = Array.isArray(task.issues) ? task.issues : [];
  const nextSteps = Array.isArray(task.nextSteps) ? task.nextSteps : [];
  const session = sessionContextOf(task);
  const subtasks = subtasksOf(task);
  const done = subtasks.filter((item) => item.done).length;
  const purposes = continuePurposes();
  const [, intro] = purposes[purpose] || purposes.continue;
  const lines = [intro, ""];
  lines.push(t("继续任务：") + (task.title || t("未命名任务")));
  if (goal && goal.text) lines.push(t("目标：") + goal.text);
  if (task.acceptanceCriteria) lines.push("", t("## 验收条件"), task.acceptanceCriteria);
  if (task.notes) lines.push("", t("## 备注"), clip(task.notes, 500));
  if (subtasks.length) lines.push(t("当前进度：{0}/{1} 个子任务完成（{2}%）", [done, subtasks.length, progressOf(task)]));
  else lines.push(t("当前进度：") + taskProgressLabel(task));
  if (facts.length) {
    lines.push(t("关键事实："));
    for (const fact of facts.slice(0, 5)) lines.push(`- ${fact.text}${fact.sessionId && fact.seq ? t("（会话 {0} #{1}）", [fact.sessionId, fact.seq]) : ""}`);
  }
  if (issues.length) {
    lines.push(t("待解决问题："));
    for (const issue of issues.slice(0, 3)) lines.push("- " + issue.text);
  }
  if (nextSteps.length) {
    lines.push(t("下一步："));
    for (const step of nextSteps.slice(0, 3)) lines.push("- " + step);
  }
  const pending = subtasks.filter((item) => !item.done);
  if (pending.length) {
    lines.push("", t("## 未完成子任务（{0} 项）", [pending.length]), ...pending.slice(0, 8).map((item) => `- ${item.text}`));
  }
  const artifacts = artifactsOf(task);
  const main = primaryArtifactOf(artifacts);
  const related = [main, ...artifacts.filter((item) => item !== main)].filter((item) => item?.path).slice(0, 4);
  if (related.length) {
    lines.push("", t("## 交付物与修改记录"));
    for (const item of related) lines.push(`- ${item.path}${item.missing ? t("（当前不可用）") : ""}${item.sessionId ? t(" · 会话 {0}{1}", [item.sessionId, item.seq ? ` #${item.seq}` : ""]) : ""}`);
  }
  if (sessionId) lines.push(t("来源会话：{0}（{1}）", [task.sessions?.find((item) => item.id === sessionId)?.title || session.title, sessionId]));
  lines.push("", t("保留现有约束。完成后说明实际产出、验收结果和仍需处理的事项。"));
  return lines.join("\n");
}

/** 「继续此任务」弹窗：模板提示词可编辑 → 放入会话 / 新会话 / 复制。 */
function ContinueTaskModal({ task, initialTarget, initialPurpose, initialSessionId, ctxProps, workspaces, pushToast, feedback, returnFocus, onClose, onDone }) {
  const host = (ctxProps && ctxProps.host) || {};
  const session = sessionContextOf(task);
  const [target, setTarget] = React.useState(initialTarget === "newSession" || !session.sessionId ? "newSession" : "session");
  const [purpose, setPurpose] = React.useState(initialPurpose || "continue");
  const [selectedId, setSelectedId] = React.useState(initialSessionId || session.sessionId);
  const [requestedWorkspace, setWorkspaceId] = React.useState(task.workspaceId || "");
  const [prompt, setPrompt] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState("");
  const [note, setNote] = React.useState("");
  const [suggestion, setSuggestion] = React.useState(null);
  const [undoDraft, setUndoDraft] = React.useState(null);
  const [templateRevision, setTemplateRevision] = React.useState(0);
  const draftRef = React.useRef(null);
  const suggestionRef = React.useRef(null);
  const polishAbortRef = React.useRef(null);
  const mountedRef = React.useRef(true);
  const [confirmClose, setConfirmClose] = React.useState(false);
  const keepButton = React.useRef(null);
  const returnToDraft = React.useRef(false);
  // Synchronous guards also cover a queued key/click before React repaints.
  const lifecycle = React.useRef({ confirming: false, placing: false, closed: false });
  const draftMemory = React.useRef({ text: "", template: "", undoEdited: false, proposal: false });
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      polishAbortRef.current?.abort();
    };
  }, []);
  const workspaceOptions = (workspaces || []).filter((item) => !item.synthetic || item.id === task.workspaceId);
  const workspaceId = workspaceOptions.some((item) => item.id === requestedWorkspace)
    ? requestedWorkspace : workspaceOptions.length === 1 ? workspaceOptions[0].id : "";
  const sessions = task.sessions?.length ? task.sessions : session.sessionId ? [{ id: session.sessionId, title: session.title }] : [];
  const sessionId = sessions.find((item) => item.id === selectedId)?.id ||
    sessions.find((item) => item.id === session.sessionId)?.id || sessions[0]?.id;
  // Preserve edits when the template inputs change.
  const dirtyRef = React.useRef(false);
  const promptKeyRef = React.useRef("");

  const writeTemplate = (text) => {
    draftMemory.current.text = draftMemory.current.template = text;
    setPrompt(text);
  };
  const writeEdit = (text) => {
    draftMemory.current.text = text;
    dirtyRef.current = text !== draftMemory.current.template;
    setPrompt(text);
  };
  const rememberForUndo = () => {
    draftMemory.current.undoEdited = dirtyRef.current;
    setUndoDraft(draftMemory.current.text);
  };
  const forgetUndo = () => { draftMemory.current.undoEdited = false; setUndoDraft(null); };
  const showSuggestion = (value) => { draftMemory.current.proposal = Boolean(value); setSuggestion(value); };
  const finishClose = () => {
    if (lifecycle.current.closed) return;
    lifecycle.current.closed = true;
    polishAbortRef.current?.abort();
    onClose();
  };

  React.useEffect(() => {
    const key = `${task.id}:${task.updatedAt}:${target}:${purpose}:${sessionId}:${templateRevision}`;
    if (dirtyRef.current) {
      setLoading(false);
      setNote(t("已保留编辑。请核对草稿与当前用途和目标。"));
      return undefined;
    }
    if (promptKeyRef.current === key) return undefined;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
    setLoading(true);
    setNote("");
    command("task.continuePrompt", { id: task.id, target, purpose, sessionId }, signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        const data = (res && res.data) || res || {};
        const text = typeof data.prompt === "string" ? data.prompt : "";
        promptKeyRef.current = key;
        if (dirtyRef.current) return;
        writeTemplate(text || localContinuePrompt(task, purpose, sessionId));
        if (!text) setNote(t("已用当前任务内容生成草稿。"));
      })
      .catch(() => {
        if (controller.signal.aborted || dirtyRef.current) return;
        promptKeyRef.current = key;
        writeTemplate(localContinuePrompt(task, purpose, sessionId));
        setNote(t("已用当前任务内容生成草稿。"));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [target, purpose, task.id, task.updatedAt, sessionId, templateRevision]);

  const restoreTemplate = () => {
    if (lifecycle.current.confirming || lifecycle.current.placing) return;
    rememberForUndo();
    showSuggestion(null);
    dirtyRef.current = false;
    setTemplateRevision((value) => value + 1);
    draftRef.current?.focus();
  };
  const replaceDraft = (text) => {
    if (lifecycle.current.confirming || lifecycle.current.placing) return;
    writeEdit(text);
    setNote("");
    showSuggestion(null);
    draftRef.current?.focus();
  };

  const copy = async () => {
    const ok = await copyToClipboard(prompt);
    pushToast(ok ? t("提示词已复制") : t("浏览器拦截了剪贴板，请手动选择文本复制"), ok ? "info" : "error");
    return ok;
  };
  const toastCopiedOrManual = async (text) => {
    const copied = await copyToClipboard(prompt);
    pushToast(copied ? text + t("，提示词已复制") : text + t("，请手动复制提示词"), copied ? "info" : "error");
    return copied;
  };

  const polish = async () => {
    if (lifecycle.current.confirming || lifecycle.current.placing || lifecycle.current.closed || !prompt.trim()) return;
    polishAbortRef.current?.abort();
    const controller = new AbortController();
    polishAbortRef.current = controller;
    setBusy("polish");
    setNote("");
    showSuggestion(null);
    try {
      const res = await command("task.polishPrompt", { id: task.id, prompt }, controller.signal);
      if (controller.signal.aborted || !mountedRef.current) return;
      const data = (res && res.data) || res || {};
      const text = typeof data.prompt === "string" ? data.prompt : "";
      if (data.polished === true && text && text.trim() !== prompt.trim()) {
        showSuggestion({ text, base: prompt });
        setNote(t("润色稿已生成，可先查看。"));
      } else if (data.polished === true) {
        setNote(t("润色稿与原稿相同。"));
      } else {
        setNote(data.message || t("AI 未启用或不可用，已保留原文"));
      }
    } catch (cause) {
      if (controller.signal.aborted || !mountedRef.current) return;
      setNote(t("润色失败，保留原文：") + cause.message);
    } finally {
      if (polishAbortRef.current === controller) polishAbortRef.current = null;
      if (mountedRef.current && !controller.signal.aborted) setBusy("");
    }
  };

  const place = async () => {
    if (lifecycle.current.confirming || lifecycle.current.placing || lifecycle.current.closed || loading || busy || !prompt.trim()) return;
    lifecycle.current.placing = true;
    setBusy("place");
    try {
      if (target === "newSession") {
        const placement = await host.prepareSession?.(workspaceId, prompt);
        if (!placement?.sessionId || placement.result !== "applied") {
          await toastCopiedOrManual(placement?.result === "preserved" ? t("新会话已有草稿") : t("未能确认草稿放置"));
          return;
        }
        try {
          await command("task.linkSession", { id: task.id, sessionId: placement.sessionId, continuation: true });
          pushToast(t("草稿已放入，续做会话已关联"), "info");
        } catch (cause) {
          pendingHandoff = { id: task.id, title: task.title, targetId: placement.sessionId, expires: Date.now() + 15 * 60_000 };
          pushToast(t("草稿已放入。打开新会话的看板可重试关联：") + cause.message, "error");
        }
        finishClose();
        onDone?.();
        return;
      }
      const result = host.placeDraft ? await host.placeDraft(sessionId, prompt) : { ok: false, reason: "missing" };
      if (result && result.ok) {
        const state = result.result;
        if (state === "applied") {
          pushToast(t("提示词已放入输入框，确认后发送"), "info");
          finishClose();
          onDone?.();
        } else if (state === "preserved") {
          await toastCopiedOrManual(t("输入框已有草稿，已保留原草稿"));
        } else {
          await toastCopiedOrManual(t("会话输入框未就绪"));
        }
        return;
      }
      await toastCopiedOrManual(t("会话联动不可用"));
    } catch (cause) {
      pushToast(t("放入会话失败：") + cause.message, "error");
    } finally {
      lifecycle.current.placing = false;
      if (mountedRef.current && !lifecycle.current.closed) setBusy("");
    }
  };

  const disabled = loading || !!busy || !prompt.trim() || (target === "newSession" ? !workspaceId : !sessionId);
  const polishTooLong = prompt.trim().length > PROMPT_POLISH_LIMIT;
  const dialogRef = React.useRef(null);
  const titleId = React.useId();
  const keepEditing = () => {
    if (!lifecycle.current.confirming || lifecycle.current.closed) return;
    lifecycle.current.confirming = false;
    returnToDraft.current = true;
    setConfirmClose(false);
  };
  const close = () => {
    if (lifecycle.current.placing || lifecycle.current.closed || lifecycle.current.confirming) return;
    // Restoring the template can leave the only copy of an edit in Undo; an
    // unused AI proposal is also recoverable until the user explicitly exits.
    if (dirtyRef.current || draftMemory.current.undoEdited || draftMemory.current.proposal) {
      lifecycle.current.confirming = true;
      setConfirmClose(true);
    } else finishClose();
  };
  React.useLayoutEffect(() => {
    if (confirmClose) keepButton.current?.focus({ preventScroll: true });
    else if (returnToDraft.current) {
      returnToDraft.current = false;
      draftRef.current?.focus({ preventScroll: true });
    }
  }, [confirmClose]);
  useDialogFocus(dialogRef, () => lifecycle.current.confirming ? keepEditing() : close(), returnFocus);
  useBodyScrollLock();

  return h(
    "div",
    { className: "sk-modal-mask", onMouseDown: (event) => {
      if (event.target !== event.currentTarget) return;
      // Do not let the browser steal focus from Keep editing after the prompt opens.
      event.preventDefault();
      close();
    } },
    h(
      "div",
      {
        className: "sk-modal sk-continue-modal",
        ref: dialogRef,
        role: "dialog",
        "aria-modal": "true",
        "aria-labelledby": titleId,
        "aria-describedby": confirmClose ? titleId + "-discard" : undefined,
      },
      h("h3", { id: titleId }, h(Icon, { name: "play", size: 15 }), t("继续此任务")),
      h(
        "div",
        { className: "sk-modal-body", style: confirmClose ? { display: "none" } : undefined, inert: inertProp(confirmClose) },
        h("p", { className: "sk-continue-task-name" }, task.title),
        h("p", { className: "sub" }, t("草稿会放入会话输入框，由你检查后发送。")),
        h("div", { className: "sk-field" },
          h("span", { className: "sk-field-label" }, t("工作目的")),
          h(OptionPills, {
            label: t("工作目的"),
            value: purpose,
            disabled: !!busy,
            onChange: (value) => setPurpose(value),
            options: Object.entries(continuePurposes()).map(([value, [label]]) => ({ value, label })),
          })),
        h("div", { className: "sk-field" },
          h("span", { className: "sk-field-label" }, t("放入位置")),
          h(
            "div",
            { className: "sk-continue-target", role: "group", "aria-label": t("提示词放入位置") },
            h(
              "button",
              { type: "button", "aria-pressed": target === "session", disabled: !!busy || !sessionId, className: target === "session" ? "is-on" : "", onClick: () => setTarget("session") },
              t("关联会话"),
              h("small", null, sessions.find((item) => item.id === sessionId)?.title || t("暂无关联会话")),
            ),
            h(
              "button",
              { type: "button", "aria-pressed": target === "newSession", disabled: !!busy, className: target === "newSession" ? "is-on" : "", onClick: () => setTarget("newSession") },
              t("新会话"),
              h("small", null, t("放入后关联此任务")),
            ),
          )),
        target === "newSession" && workspaceOptions.length > 0 ? h("label", { className: "sk-field" },
          h("span", { className: "sk-field-label" }, t("目标工作区")),
          h("select", { className: "sk-select", value: workspaceId, disabled: !!busy, onChange: (event) => setWorkspaceId(event.target.value) },
            h("option", { value: "", disabled: true }, t("选择工作区")),
            workspaceOptions.map((item) => h("option", { key: item.id, value: item.id }, item.title)))) : null,
        target === "newSession" && !workspaceOptions.length
          ? h("p", { className: "sk-note-tiny" }, t("暂无可用工作区，可先复制草稿。")) : null,
        target === "session" && sessions.length > 1 ? h("label", { className: "sk-field" },
            h("span", { className: "sk-field-label" }, t("目标会话")),
            h("select", { className: "sk-select", value: sessionId, disabled: !!busy, onChange: (event) => setSelectedId(event.target.value) },
              sessions.map((item) => h("option", { key: item.id, value: item.id }, item.title || item.id)))) : null,
        h("label", { className: cx("sk-field", "sk-continue-draft-field", busy === "polish" && "is-polishing", loading && "is-loading"), "aria-busy": loading || busy === "polish" },
          h("span", { className: "sk-field-label" }, t("续做草稿")),
          h("textarea", {
              ref: draftRef,
              className: "sk-continue-textarea",
              "aria-label": t("继续任务的提示词"),
              value: prompt,
              readOnly: loading || busy === "place",
              placeholder: loading ? t("正在生成提示词…") : undefined,
              spellCheck: false,
              onKeyDown: (event) => {
                if (!isComposingKey(event) && (event.metaKey || event.ctrlKey) && event.key === "Enter" && !disabled) {
                  event.preventDefault();
                  place();
                }
              },
              onChange: (event) => {
                if (lifecycle.current.confirming || lifecycle.current.placing || lifecycle.current.closed) return;
                writeEdit(event.target.value);
                forgetUndo();
              },
            })),
        !loading && (dirtyRef.current || undoDraft !== null) ? h("div", { className: "sk-inline-actions sk-continue-draft-tools" },
          dirtyRef.current ? h("button", { type: "button", className: "sk-text", onClick: restoreTemplate, disabled: !!busy }, t("恢复模板")) : null,
          undoDraft !== null ? h("button", { type: "button", className: "sk-text", disabled: !!busy, onClick: () => {
            replaceDraft(undoDraft);
            forgetUndo();
          } }, t("撤销替换")) : null) : null,
        note ? h("div", { className: "sk-note-tiny", role: "status", "aria-live": "polite" }, note) : null,
        suggestion ? h("section", { className: "sk-continue-suggestion", "aria-label": t("AI 润色稿") },
          h("label", { className: "sk-field" },
            h("span", { className: "sk-field-label sk-suggestion-label" }, h(Icon, { name: "spark", size: 12 }), t("AI 润色稿")),
            h("textarea", { className: "sk-continue-textarea", readOnly: true, ref: suggestionRef, value: suggestion.text })),
          prompt.trim() !== suggestion.base.trim() ? h("p", { className: "sk-note-tiny" }, t("原稿已有新编辑。请核对两版内容后再替换。")) : null,
          h("div", { className: "sk-inline-actions" },
            h("button", { type: "button", className: "sk-btn", disabled: !!busy, onClick: () => {
              rememberForUndo();
              replaceDraft(suggestion.text);
            } }, t("使用润色稿")),
            h("button", { type: "button", className: "sk-text", onClick: () => {
              showSuggestion(null);
              setNote("");
              draftRef.current?.focus();
            } }, t("保留原稿")))) : null,
        feedback ? h("div", { className: "sk-note-tiny", role: "status" }, feedback) : null,
        polishTooLong ? h("div", { className: "sk-note-tiny" }, t("超过 3000 字的草稿可直接放入会话。精简后可使用 AI 润色。")) : null,
      ),
      confirmClose ? h("div", { className: "sk-modal-body", id: titleId + "-discard" },
        h("p", { role: "status" }, t("续做草稿尚未放入会话，关闭会丢失这次编辑。"))) : null,
      confirmClose ? h("div", { className: "sk-modal-foot", role: "group", "aria-label": t("放弃草稿并关闭") },
        h("button", { ref: keepButton, type: "button", className: "sk-btn primary", onClick: keepEditing }, t("继续编辑")),
        h("button", { type: "button", className: "sk-btn danger", onClick: () => {
          if (lifecycle.current.confirming && !lifecycle.current.placing) finishClose();
        } }, t("确认放弃草稿"))) : h(
        "div",
        { className: "sk-modal-foot" },
        h("button", { type: "button", className: "sk-btn ghost", onClick: close, disabled: busy === "place" }, t("取消")),
        h("button", { type: "button", className: "sk-btn", onClick: copy, disabled: loading || busy === "place" || !prompt.trim() }, t("复制草稿")),
        suggestion ? h("button", { type: "button", className: "sk-btn", onClick: () => suggestionRef.current?.focus() }, t("查看润色稿")) : h(
          "button",
          { type: "button", className: "sk-btn", onClick: polish, disabled: loading || !!busy || !prompt.trim() || polishTooLong, title: t("消耗 1 次 AI 调用") },
          busy === "polish" ? t("润色中…") : t("AI 润色"),
        ),
        h(
          "button",
          { type: "button", className: "sk-btn primary", onClick: place, disabled },
          busy === "place" ? t("放入中…") : target === "newSession" ? t("新建并放入") : t("放入会话"),
        ),
      ),
    ),
  );
}
