/**
 * DSH 模型选择，按提供方分组。
 * 模型目录只读 DSH；第三方模型与凭证在「DSH 设置 → 模型」配置，看板不保存凭证。
 */
function AiModelBlock({ draft, set, catalog, saving }) {
  const selectId = React.useId();
  const data = catalog.data;
  const models = (data && data.models) || [];
  const groups = (data && data.groups) || [];
  const current = aiModelRef(draft);
  const found = current
    ? models.some((item) => item.provider === current.provider && item.id === current.model)
    : true;
  const busy = catalog.status === "loading" || catalog.status === "refreshing";
  // 刷新期间不 disabled（disabled 会让焦点掉出弹窗），用 aria-busy + 内部去重防重复请求。
  const refreshDisabled = saving || catalog.status === "loading";
  const note = catalogNote(catalog, current);
  const effectiveProvider = current ? current.provider : data && data.default ? data.default.provider : "";
  const thirdParty = isThirdPartyProvider(effectiveProvider);
  const guideText = thirdParty
    ? t("AI 请求会发给「{0}」模型服务商。模型与凭证在「DSH 设置 → 模型」中管理。", [providerLabel(effectiveProvider)])
    : t("第三方模型与 API Key 在「DSH 设置 → 模型」中配置；看板只读取已配置的模型，不保存凭证。");

  const options = [h("option", { key: "follow", value: "" }, t("跟随 DSH 默认"))];
  if (current && !found) {
    options.push(
      h(
        "optgroup",
        { key: "saved", label: t("已保存") },
        h("option", { value: aiModelValue(current) }, t("{0}（目录中未找到）", [modelLabel(current.provider, current.model)])),
      ),
    );
  }
  for (const group of groups) {
    options.push(
      h(
        "optgroup",
        { key: group.provider.id, label: group.provider.name || group.provider.id },
        group.models.map((model) =>
          h(
            "option",
            { key: group.provider.id + "\u0000" + model.id, value: aiModelValue({ provider: group.provider.id, model: model.id }) },
            model.name || model.id,
          ),
        ),
      ),
    );
  }

  return h(
    "div",
    { className: "sk-settings-block" },
    h(
      "div",
      { className: "sk-settings-block-head" },
      h(
        "div",
        { className: "label" },
        h("label", { className: "sk-sr-only", htmlFor: selectId }, t("模型")),
        h("span", null, t("用于之后的扫描、重新研判、润色和快聊。")),
      ),
      catalog.status === "unavailable"
        ? null
        : h(
            "button",
            {
              type: "button",
              className: cx("sk-iconbtn-v3 sk-model-refresh", catalog.status === "refreshing" && "is-busy"),
              title: t("刷新模型目录"),
              "aria-label": t("刷新模型目录"),
              "aria-busy": busy ? "true" : undefined,
              disabled: refreshDisabled,
              onClick: catalog.refresh,
            },
            h(Icon, { name: "refresh", size: 14 }),
          ),
    ),
    h(
      "div",
      { className: "sk-settings-controls sk-model-controls" },
      h(
        "select",
        {
          id: selectId,
          className: "sk-select sk-model-select",
          "aria-describedby": `${selectId}-desc ${selectId}-guide`,
          title: current ? modelLabel(current.provider, current.model) : t("跟随 DSH 默认"),
          value: aiModelValue(current),
          disabled: saving,
          "data-sk-initial-focus": true,
          onChange: (event) => {
            const next = parseAiModelValue(event.target.value);
            // 一次 set 两个字段，避免出现「只有 provider / 只有 model」的混合态。
            set(next ? { aiProvider: next.provider, aiModel: next.model } : { aiProvider: "", aiModel: "" });
          },
        },
        options,
      ),
      h(Icon, { name: "chevronDown", size: 12, className: "sk-ws-caret" }),
    ),
    h(
      "p",
      { id: `${selectId}-desc`, className: cx("sk-catalog-note", note.warn && "is-warn") },
      note.text,
      // S2：文本按钮之间加可见分隔符，避免读屏/复制时连成「…改为跟随默认重试」。
      note.followDefault
        ? h(
            React.Fragment,
            null,
            h("span", { className: "sk-catalog-sep", "aria-hidden": "true" }, " · "),
            h("button", { type: "button", className: "sk-text", disabled: saving, onClick: () => set({ aiProvider: "", aiModel: "" }) }, t("改为跟随默认")),
          )
        : null,
      note.retry
        ? h(
            React.Fragment,
            null,
            h("span", { className: "sk-catalog-sep", "aria-hidden": "true" }, " · "),
            h("button", { type: "button", className: "sk-text", onClick: catalog.refresh }, t("重试")),
          )
        : null,
    ),
    h("p", { id: `${selectId}-guide`, className: cx("sk-catalog-note", thirdParty && "is-warn") }, guideText),
    h(
      "span",
      { role: "status", "aria-live": "polite", className: "sk-sr-only" },
      catalog.announce || "",
    ),
  );
}

function ModelModal({ settings, onClose, onSave, returnFocus }) {
  const [draft, setDraft] = React.useState(() => ({ aiProvider: settings.aiProvider || "", aiModel: settings.aiModel || "" }));
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState("");
  const dialogRef = React.useRef(null);
  const titleId = React.useId();
  const catalog = useAiCatalog();
  const close = () => { if (!saving) onClose(); };
  useDialogFocus(dialogRef, close, returnFocus);
  useBodyScrollLock();
  const changed = aiModelValue(aiModelRef(draft)) !== aiModelValue(aiModelRef(settings));
  const save = async (event) => {
    event.preventDefault();
    if (!changed || saving) return;
    setSaving(true);
    setError("");
    try {
      const { data } = await command("settings.model", { provider: draft.aiProvider, model: draft.aiModel });
      await onSave(data);
    } catch (cause) {
      setError(cause.message);
    } finally {
      setSaving(false);
    }
  };
  return h("div", { className: "sk-modal-mask", onMouseDown: (event) => event.target === event.currentTarget && close() },
    h("form", { className: "sk-modal sk-model-modal", ref: dialogRef, role: "dialog", "aria-modal": "true", "aria-labelledby": titleId, onSubmit: save },
      h("h3", { id: titleId }, h(Icon, { name: "spark", size: 15 }), t("选择模型")),
      h("div", { className: "sk-modal-body" },
        h(AiModelBlock, { draft, set: setDraft, catalog, saving }),
        error ? h("p", { role: "alert", className: "sk-error-detail" }, error) : null),
      h("div", { className: "sk-modal-foot" },
        h("button", { className: "sk-btn ghost", type: "button", disabled: saving, onClick: close }, t("取消")),
        h("button", { className: "sk-btn primary", type: "submit", disabled: !changed || saving }, saving ? t("保存中…") : t("应用模型")))));
}

function settingsChanges(baseline, next) {
  const { excludeWorkspaces: before, ...original } = baseline;
  const { excludeWorkspaces: after, ...draft } = next;
  const patch = Object.fromEntries(Object.keys(draft).filter((key) => draft[key] !== original[key])
    .map((key) => [key, draft[key]]));
  const previous = new Set(before);
  const selected = new Set(after);
  const workspaceChanges = [...new Set([...previous, ...selected])]
    .filter((id) => selected.has(id) !== previous.has(id))
    .map((id) => ({ id, excluded: selected.has(id) }));
  return { patch, workspaceChanges };
}

function SettingsModal({ settings, route, modelOpen, onModel, workspaces, prefs, usage, onPrefsChange, onClose, onSave, onMaintenance, pushToast }) {
  const [draft, setDraft] = React.useState(() => {
    return {
      aiEnabled: settings.aiEnabled === true,
      autoScan: settings.autoScan !== false,
      scanIntervalSeconds: settings.scanIntervalSeconds || 120,
      initialDays: settings.initialDays || DEFAULT_INITIAL_DAYS,
      // 新字段一律用 ?? 初始化（禁止 || 回退，否则 0 / "auto" 会被误判）。
      aiBudgetMode: settings.aiBudgetMode ?? AI_BUDGET_MODE_DEFAULT,
      maxAiCallsPerScan: settings.maxAiCallsPerScan ?? AI_MAX_CALLS_DEFAULT,
      dailyAiCallLimit: settings.dailyAiCallLimit || 150,
      excludeWorkspaces: Array.isArray(settings.excludeWorkspaces) ? settings.excludeWorkspaces.slice() : [],
    };
  });
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState("");
  const pendingSave = React.useRef(false);
  const originalSettings = React.useRef(draft);
  const originalPrefs = React.useRef(prefs);
  const [entryDraft, setEntryDraft] = React.useState(() => prefs);
  const dialogRef = React.useRef(null);
  const titleId = React.useId();
  const close = () => { if (!pendingSave.current) onClose(); };
  useDialogFocus(dialogRef, close);
  useBodyScrollLock();
  const set = (patch) => setDraft((value) => ({ ...value, ...patch }));
  const dailyLimit = Number(draft.dailyAiCallLimit) || 150;
  const dailyRemaining = usage ? Math.max(0, dailyLimit - usage.budgetUsed) : 0;
  // S1：禁止 || 回退（0 / 空串会被误判）；Host 钳制 5–150，非法值才用默认。
  const fixedLimitValue = Number(draft.maxAiCallsPerScan);
  const fixedLimit = Number.isFinite(fixedLimitValue) ? fixedLimitValue : AI_MAX_CALLS_DEFAULT;
  const changeEntry = (patch) => setEntryDraft((current) => ({ ...current, ...patch }));
  const toggleWorkspace = (id) => {
    setDraft((value) => {
      const set = new Set(value.excludeWorkspaces);
      if (set.has(id)) set.delete(id);
      else set.add(id);
      return { ...value, excludeWorkspaces: [...set] };
    });
  };
  const save = async () => {
    if (pendingSave.current) return;
    pendingSave.current = true;
    setSaving(true); setSaveError("");
    try {
      const changes = settingsChanges(originalSettings.current, draft);
      if (Object.keys(changes.patch).length || changes.workspaceChanges.length) await command("settings.update", changes);
      const changedPrefs = Object.fromEntries(Object.keys(entryDraft).filter((key) => entryDraft[key] !== originalPrefs.current[key])
        .map((key) => [key, entryDraft[key]]));
      if (Object.keys(changedPrefs).length) onPrefsChange(changedPrefs);
      pushToast(t("设置已保存"), "info");
      await onSave();
    } catch (cause) {
      setSaveError(t("保存失败：{0}", [cause.message]));
    } finally {
      pendingSave.current = false;
      setSaving(false);
    }
  };
  return h(
    "div",
    { className: "sk-modal-mask", inert: inertProp(modelOpen), onMouseDown: (event) => event.target === event.currentTarget && close() },
    h(
      "div",
      {
        className: "sk-modal",
        ref: dialogRef,
        role: "dialog",
        "aria-modal": modelOpen ? undefined : "true",
        "aria-labelledby": titleId,
      },
      h("h3", { id: titleId }, h(Icon, { name: "settings", size: 15 }), t("看板设置")),
      h(
        "div",
        { className: "sk-modal-body", inert: inertProp(saving) },
        h("h4", { className: "sk-settings-heading" }, t("AI 与扫描")),
        h(
          "div",
          { className: "sk-settings-row" },
          h("div", { className: "label" }, h("b", null, t("AI 联网研判")), h("span", null, t("开启后，所选模型服务会收到纳入扫描的会话摘要和相关任务标题。默认使用本地规则。"))),
          h("button", { type: "button", className: cx("sk-switch", draft.aiEnabled && "on"), onClick: () => set({ aiEnabled: !draft.aiEnabled }), "aria-label": t("AI 联网研判"), role: "switch", "aria-checked": draft.aiEnabled }, h("i")),
        ),
        h("div", { className: "sk-settings-row" },
          h("div", { className: "label" }, h("b", null, t("模型")), h("span", null, route?.message || selectedModelLabel(route))),
          h("button", { className: "sk-btn", type: "button", onClick: onModel }, t("切换模型"))),
        h(
          "div",
          { className: "sk-settings-row" },
          h("div", { className: "label" }, h("b", null, t("自动扫描")), h("span", null, t("按间隔增量扫描有变化的会话"))),
          h("button", { type: "button", className: cx("sk-switch", draft.autoScan && "on"), onClick: () => set({ autoScan: !draft.autoScan }), "aria-label": t("自动扫描"), role: "switch", "aria-checked": draft.autoScan }, h("i")),
        ),
        draft.autoScan ? h(
          "div",
          { className: "sk-settings-row is-stack" },
          h("div", { className: "label" }, h("b", null, t("扫描间隔")), h("span", null, t("会话轮次结束时可提前更新，定时扫描补齐遗漏"))),
          h(OptionPills, {
            label: t("扫描间隔"),
            value: draft.scanIntervalSeconds,
            compact: true,
            onChange: (value) => set({ scanIntervalSeconds: Number(value) }),
            options: [...new Set([60, 120, 300, 600, draft.scanIntervalSeconds])].sort((a, b) => a - b)
              .map((seconds) => ({ value: seconds, label: seconds % 60 ? t("{0} 秒", [seconds]) : t("{0} 分钟", [seconds / 60]) })),
          }),
        ) : null,
        h(
          "div",
          { className: "sk-settings-row is-stack" },
          h("div", { className: "label" }, h("b", null, t("活跃周期")), h("span", null, t("近期视图和增量扫描使用此周期。旧任务保留在历史，会话更新后重新纳入。"))),
          h(OptionPills, {
            label: t("活跃周期"),
            value: draft.initialDays,
            compact: true,
            onChange: (value) => set({ initialDays: Number(value) }),
            options: [...new Set([3, 7, 14, 30, 90, 180, 365, draft.initialDays])].sort((a, b) => a - b)
              .map((days) => ({ value: days, label: t("最近 {0} 天", [days]) })),
          }),
        ),
        draft.aiEnabled ? h("details", { className: "sk-settings-group" },
          h("summary", null, dailyRemaining > 0 || !usage ? t("研判额度和用量") : t("今日研判额度已用完")),
          h("div", { className: "sk-settings-group-body" },
            h(
              "div",
              { className: "sk-settings-row is-stack" },
              h(
                "div",
                { className: "label" },
                h("b", null, t("AI 预算 · 单次扫描上限")),
                h(
                  "span",
                  null,
                  isAutoBudgetMode(draft.aiBudgetMode)
                    ? t("自动使用当日剩余额度，单次最多约 10 分钟；超出后剩余会话下次扫描继续")
                    : t("超出后本次其余会话用规则卡，下次扫描继续研判"),
                ),
              ),
              h(OptionPills, {
                label: t("单次扫描 AI 调用上限"),
                value: isAutoBudgetMode(draft.aiBudgetMode) ? "auto" : String(draft.maxAiCallsPerScan),
                compact: true,
                onChange: (value) => {
                  if (value === "auto") set({ aiBudgetMode: "auto" });
                  else set({ aiBudgetMode: "fixed", maxAiCallsPerScan: Number(value) });
                },
                options: [
                  { value: "auto", label: t("自动（推荐）") },
                  ...withAiCallOptions(draft.maxAiCallsPerScan).map((value) => ({ value: String(value), label: t("固定 {0} 次", [value]) })),
                ],
              }),
            ),
            h(
              "div",
              { className: "sk-settings-row is-stack" },
              h("div", { className: "label" }, h("b", null, t("每日研判额度")), h("span", null, t("每次研判占 1 个额度，失败也计入。模型重试可能产生多个请求，快聊由提供方另行计量。"))),
              h(OptionPills, {
                label: t("每日 AI 调用上限"),
                value: draft.dailyAiCallLimit,
                compact: true,
                onChange: (value) => set({ dailyAiCallLimit: Number(value) }),
                options: withDailyAiCallOptions(draft.dailyAiCallLimit).map((value) => ({
                  value,
                  label: DAILY_AI_CALL_OPTIONS.includes(value) ? t("{0} 次", [value]) : t("{0} 次（当前值）", [value]),
                })),
              }),
            ),
            usage
              ? h(
                  "div",
                  { className: "sk-usage" },
                  h(
                    "div",
                    { className: "sk-usage-row" },
                    h("span", null, t("今日研判预算 "), h("b", null, usage.budgetUsed), " / ", h("b", null, dailyLimit), t(" 次")),
                    h("span", null, t("成功研判 {0} 次", [usage.calls])),
                    h("span", null, t("模型尝试 {0} 次", [usage.attempts])),
                    h("span", { className: "sk-usage-rest" }, t("剩余 "), h("b", null, dailyRemaining), t(" 次")),
                    h("span", null, "tokens ", h("b", null, fmtTokens(usage.tokens))),
                  ),
                  h(
                    "div",
                    { className: "sk-usage-row" },
                    h("span", null, t("上次扫描："), h("b", null, usage.lastScan.calls), t(" 次调用 · "), h("b", null, fmtTokens(usage.lastScan.tokens)), " tokens · ", h("b", null, fmtDuration(usage.lastScan.durationMs))),
                  ),
                  // 用量不足 / 耗尽只用安静的琥珀文字，不做彩色盒子或进度条。
                  dailyRemaining === 0
                    ? h("div", { className: "sk-usage-warn" }, t("已达今日 AI 上限，剩余会话明日继续；可调高每日上限或等待 0 点重置。"))
                    : isAutoBudgetMode(draft.aiBudgetMode)
                      ? h("div", { className: "sk-usage-note" }, t("单次上限：自动（本次最多 {0} 次，AI 阶段最多 10 分钟）", [dailyRemaining]))
                      : dailyRemaining < fixedLimit
                        ? h("div", { className: "sk-usage-warn" }, t("今日剩余仅 {0} 次，本次最多 {1} 次", [dailyRemaining, dailyRemaining]))
                        : null,
                  h(
                    "p",
                    { className: "sk-usage-note" },
                    t("每日上限按本机日历日 0 点重置（今日 {0}）。首次全量扫描会话较多时可能需要几分钟；可随时取消，已完成部分会保留。", [usage.date || t("今天")]),
                  ),
                )
              : h("div", { className: "sk-usage" }, h("div", { className: "sk-usage-row" }, t("暂时无法读取研判用量"))))) : null,
        h("details", { className: "sk-settings-group" },
          h("summary", null, draft.excludeWorkspaces.length ? t("扫描范围 · 已排除 {0} 个工作区", [draft.excludeWorkspaces.length]) : t("扫描范围")),
          h("div", { className: "sk-settings-group-body" },
            h(
              "div",
              { className: "sk-field" },
              h("span", { className: "sk-field-label", id: "sk-settings-exclude-label" }, t("排除工作区")),
              h(
                "div",
                { className: "sk-ws-pick", role: "group", "aria-labelledby": "sk-settings-exclude-label" },
                (workspaces || []).map((workspace) =>
                  h(
                    "button",
                    {
                      key: workspace.id,
                      type: "button",
                      "aria-pressed": draft.excludeWorkspaces.includes(workspace.id),
                      className: cx("sk-chip", draft.excludeWorkspaces.includes(workspace.id) && "on"),
                      onClick: () => toggleWorkspace(workspace.id),
                      title: workspace.path,
                    },
                    draft.excludeWorkspaces.includes(workspace.id) ? t("已排除 · ") : "",
                    workspace.title,
                  ),
                ),
              ),
            ))),
        h("details", { className: "sk-settings-group" }, h("summary", null, t("显示与入口")),
          h("div", { className: "sk-settings-group-body" },
            h("div", { className: "sk-settings-row is-stack" },
              h("div", { className: "label" }, h("b", null, t("默认看板形态")), h("span", null, t("点击会话页头的看板图标时打开。全局、右侧、悬浮三种形态同一时刻只显示一种"))),
              h(SurfacePicker, { value: entryDraft.surface, label: t("会话页头默认打开方式"),
                onChange: (surface) => changeEntry({ surface }) })),
            h("div", { className: "sk-settings-row" },
              h("div", { className: "label" }, h("b", null, t("悬浮入口")), h("span", null, t("在会话界面常驻，可拖动调整位置，右键可隐藏。进入全局看板时自动让位"))),
              h("button", { type: "button", className: cx("sk-switch", entryDraft.floatEnabled && "on"), role: "switch", "aria-checked": entryDraft.floatEnabled,
                "aria-label": t("常驻悬浮入口"), onClick: () => changeEntry({ floatEnabled: !entryDraft.floatEnabled }) }, h("i"))),
            entryDraft.floatEnabled ? h(React.Fragment, null,
              h("div", { className: "sk-settings-row is-stack" },
                h("div", { className: "label" }, h("b", null, t("入口样式与位置")), h("span", null, t("圆形图标最不占地方，胶囊和状态条直接显示数量"))),
                h("div", { className: "sk-inline-actions" },
                  h(OptionPills, {
                    label: t("悬浮样式"),
                    value: entryDraft.floatStyle,
                    segmented: true,
                    onChange: (floatStyle) => changeEntry({ floatStyle }),
                    options: Object.entries(FLOAT_STYLES).map(([key, label]) => ({ value: key, label })),
                  }),
                  h(OptionPills, {
                    label: t("悬浮位置"),
                    value: entryDraft.floatPosition,
                    segmented: true,
                    onChange: (floatPosition) => changeEntry({ floatPosition }),
                    options: [{ value: "left", label: t("左侧") }, { value: "right", label: t("右侧") }],
                  }))),
              h("div", { className: "sk-settings-row" },
                h("div", { className: "label" }, h("b", null, t("入口上的数量")), h("span", null, t("选择入口提示哪些类别。展开后的面板始终包含全部类别"))),
                h("fieldset", { className: "sk-float-options", "aria-label": t("悬浮摘要") },
                  Object.entries(FLOAT_SUMMARIES).map(([id, label]) => {
                    const checked = entryDraft.floatSummaries.includes(id);
                    return h("label", { key: id }, h("input", { type: "checkbox", checked,
                      disabled: checked && entryDraft.floatSummaries.length === 1,
                      onChange: () => changeEntry({ floatSummaries: checked ? entryDraft.floatSummaries.filter((item) => item !== id) : [...entryDraft.floatSummaries, id] }) }), label);
                  }))),
              h("div", { className: "sk-settings-row" },
                h("div", { className: "label" }, h("b", null, t("空闲时隐藏入口")), h("span", null, t("所选类别的数量都为零时暂时隐藏，有新事项时再出现"))),
                h("button", { type: "button", className: cx("sk-switch", entryDraft.floatHideEmpty && "on"), role: "switch", "aria-checked": entryDraft.floatHideEmpty,
                  "aria-label": t("所选摘要都为零时隐藏入口"), onClick: () => changeEntry({ floatHideEmpty: !entryDraft.floatHideEmpty }) }, h("i"))),
              h("div", { className: "sk-settings-row" },
                h("div", { className: "label" }, h("b", null, t("悬浮面板")), h("span", null, t("大面板适合宽屏。固定后点击面板外不会收起"))),
                h("span", { className: "sk-settings-controls" },
                  h(OptionPills, {
                    label: t("悬浮面板大小"),
                    value: entryDraft.floatSize,
                    segmented: true,
                    onChange: (floatSize) => changeEntry({ floatSize }),
                    options: [{ value: "normal", label: t("标准") }, { value: "large", label: t("大") }],
                  }),
                  h("label", { className: "sk-settings-check" }, h("input", { type: "checkbox", checked: entryDraft.floatPinned,
                    onChange: (event) => changeEntry({ floatPinned: event.target.checked }) }), t("固定"))))) : null)),
        h(
          "p",
          { className: "sub" },
          t("看板数据保存在本机，模型和凭证由 DSH 管理。AI 研判发送压缩摘要及少量相关任务信息。点击「AI 润色」时会发送当前草稿。"),
        ),
        saveError ? h("p", { role: "alert", className: "sk-error-detail" }, saveError) : null,
      ),
      h(
        "div",
        { className: "sk-modal-foot" },
        onMaintenance ? h("button", { type: "button", className: "sk-text", disabled: saving, onClick: onMaintenance }, t("查看维护")) : null,
        h("button", { type: "button", className: "sk-btn ghost", disabled: saving, onClick: close }, t("取消")),
        h("button", { type: "button", className: "sk-btn primary", onClick: save, disabled: saving }, saving ? t("保存中…") : t("保存设置")),
      ),
    ),
  );
}
