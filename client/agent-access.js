// Permissions belong to the running host. A stale tab may close access
// but cannot silently re-enable it or switch destinations.
function AgentAccessDialog({ access, projects, preferred, tasks, onClose, onRefresh, pushToast, writeBlock, pause }) {
  const dialog = React.useRef(null), heading = React.useId();
  const [draft, setDraft] = React.useState(() => ({ ...access, projectId: access.mode === "off" ? preferred : access.projectId }));
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const close = () => { if (!busy) onClose(); };
  useDialogFocus(dialog, close);
  useBodyScrollLock(dialog);
  const active = projects.filter(p => !p.archived);
  const names = reviewNameMap(active);
  const enabled = draft.mode !== "off";
  const missing = enabled && draft.projectId && !names.has(draft.projectId);
  const count = tasks.filter(task => !task.archived && (task.projectId || "") === draft.projectId).length;
  const changed = draft.mode !== access.mode || enabled && draft.projectId !== access.projectId;
  const stale = draft.revision !== access.revision;
  const example = draft.mode === "write" ? t("帮我在 Super Kanban 建个待办，标题是整理试用反馈。") :
    t("帮我查一下 Super Kanban 里有哪些未完成的任务。");
  async function save(mode) {
    if (busy) return;
    setBusy(true);
    try {
      await command("agent.access", { mode, projectId: draft.projectId, revision: draft.revision });
      pushToast(mode === "off" ? t("已关闭 AI 对话操作") : pause || t("权限已生效，回到宿主对话即可试用。"), "info");
      onClose();
    } catch (cause) { setError(cause.message); setBusy(false); }
    finally { onRefresh(); }
  }
  const btn = (label, run, disabled, primary) => h("button", { type: "button", className: cx("sk-btn", primary && "primary"),
    disabled: !!(busy || disabled), onClick: run }, label);
  return h("div", { className: "sk-modal-mask", "data-window-drag-exclude": "",
    onMouseDown: e => { if (e.target === e.currentTarget) close(); } },
    h("section", { ref: dialog, className: "sk-modal sk-native-review sk-agent-access", role: "dialog", "aria-modal": "true", "aria-labelledby": heading },
      h("h3", { id: heading }, t("AI 对话操作")),
      h("div", { className: "sk-modal-body" },
        !access.available ? h("p", { role: "status" }, t("当前宿主没有加载看板工具。请检查插件是否启用，再重启宿主。")) :
        h(React.Fragment, null,
          h("div", { className: "sk-inline-actions", role: "group", "aria-label": t("对话权限") },
            [["off", t("未开启")], ["read", t("只查任务")], ["write", t("查任务和新建待办")]].map(([mode, label]) =>
              mode === "off" && access.mode !== "off" ? null :
              h("button", { type: "button", key: mode, disabled: busy, "aria-pressed": draft.mode === mode,
                className: cx("sk-chip", draft.mode === mode && "on"),
                onClick: () => { setDraft({ ...draft, mode }); setError(""); } }, label))),
          enabled && h("label", { className: "sk-field" }, t("仅限这个项目"),
            h("select", { className: "sk-select", value: draft.projectId, disabled: busy, onChange: e => setDraft({ ...draft, projectId: e.target.value }) },
              missing && h("option", { disabled: true, value: draft.projectId }, t("请选择可用项目")),
              h("option", { value: "" }, t("未归属")),
              active.map(p => h("option", { key: p.id, value: p.id }, names.get(p.id))))),
          h("p", { className: "sk-settings-hint" }, enabled && !missing ? t("当前范围有 {0} 张未归档卡。", [count]) + " " : "",
            t("开启后，能调用工具的宿主对话都可查看所选范围的标题和状态。允许新建时可直接建卡，不能改旧卡或读取备注。服务重启后自动关闭。")),
          pause ? h("p", { role: "status" }, pause) : enabled && h("div", { className: "sk-agent-example" }, h("strong", null, t("在宿主对话里试试")), h("p", null, example),
            h("button", { type: "button", className: "sk-text", onClick: async () => {
              if (await copyToClipboard(example)) pushToast(t("已复制"), "info");
              else setError(t("请手动复制示例。"));
            } }, t("复制示例"))),
          (stale || error || enabled && writeBlock) && h("p", { role: "alert" }, stale ? t("对话权限已变化，请重新核对。") : error || writeBlock))),
      h("div", { className: "sk-modal-foot" },
        access.mode !== "off" && draft.mode !== "off" && btn(t("立即关闭权限"), () => save("off")),
        btn(t("取消"), close),
        access.available && (stale ? btn(t("重新核对"), () => { setDraft(access); setError(""); }, false, true) :
          btn(t("保存"), () => save(draft.mode), !changed || missing || enabled && writeBlock, true)))));
}
