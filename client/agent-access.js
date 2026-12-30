// One explicit grant per running host, never part of a project backup.
function AgentAccessDialog({ projects, preferred, onClose, pushToast }) {
  const dialog = React.useRef(null), heading = React.useId();
  const [draft, setDraft] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const close = () => { if (!busy) onClose(); };
  useDialogFocus(dialog, close);
  useBodyScrollLock(dialog);
  const active = projects.filter(p => !p.archived);
  const names = reviewNameMap(active);
  React.useEffect(() => {
    const controller = new AbortController();
    command("agent.access", {}, controller.signal).then(({ data }) => {
      if (!controller.signal.aborted) setDraft(data.mode === "off" ? { ...data, projectId: preferred } : data);
    }).catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, []);
  const save = async () => {
    if (!draft || busy) return;
    setBusy(true);
    try {
      const { data } = await command("agent.access", draft);
      pushToast(data.mode === "off" ? t("已关闭 AI 对话操作") : t("权限已生效，回到宿主对话即可试用。"), "info");
      onClose();
    } catch (cause) { setError(cause.message); setBusy(false); }
  };
  const enabled = draft && draft.mode !== "off";
  const missing = enabled && draft.projectId && !names.has(draft.projectId);
  return h("div", { className: "sk-modal-mask", "data-window-drag-exclude": "",
    onMouseDown: e => { if (e.target === e.currentTarget) close(); } },
    h("section", { ref: dialog, className: "sk-modal sk-native-review", role: "dialog", "aria-modal": "true", "aria-labelledby": heading },
      h("h3", { id: heading }, t("AI 对话操作")),
      h("div", { className: "sk-modal-body" },
        h("p", null, t("回到宿主对话，试试“帮我查一下测试任务”或“建个待办，明天整理反馈”。")),
        draft && h("label", { className: "sk-field" }, t("对话权限"),
          h("select", { className: "sk-select", value: draft.mode, disabled: busy, onChange: e => setDraft({ ...draft, mode: e.target.value }) },
            h("option", { value: "off" }, t("关闭")),
            h("option", { value: "read" }, t("只查任务")),
            h("option", { value: "write" }, t("查任务和新建待办")))),
        enabled && h("label", { className: "sk-field" }, t("仅限这个项目"),
          h("select", { className: "sk-select", value: draft.projectId, disabled: busy, onChange: e => setDraft({ ...draft, projectId: e.target.value }) },
            missing && h("option", { disabled: true, value: draft.projectId }, t("请选择可用项目")),
            h("option", { value: "" }, t("未归属")),
            active.map(p => h("option", { key: p.id, value: p.id }, names.get(p.id))))),
        h("p", { className: "sk-settings-hint" },
          t("开启后，能调用工具的宿主对话都可获取所选范围的任务标题和状态。允许新建时可直接建卡，不能改旧卡或读取备注。看板服务重启后自动关闭。")),
        error && h("p", { role: "alert" }, error)),
      h("div", { className: "sk-modal-foot" },
        h("button", { type: "button", className: "sk-btn", onClick: close, disabled: busy }, t("取消")),
        h("button", { type: "button", className: "sk-btn primary", onClick: save, disabled: !!(!draft || busy || missing) }, t("保存")))));
}
