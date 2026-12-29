// A memory selection belongs to the current copy-only draft. Never splice it
// into the editable text, the host prompt, or the private follow-up record.
function handoffMemoryOptions(owner, board, visible) {
  if (!owner?.boardId || !owner.projectId || !owner.createdAt || !owner.updatedAt ||
      owner.boardId !== board?.storage?.boardId || board.storage.recoveryRequired || board.storage.writable !== true ||
      !Array.isArray(visible) || !Array.isArray(board.tasks)) return null;
  const project = board.projects?.find(item => item.id === owner.projectId);
  if (!project?.updatedAt || project.archived || !project.memories?.length) return null;
  const allowed = new Map(visible.map(task => [task.id, task]));
  const scoped = new Map();
  for (const task of board.tasks) {
    if (task.projectId !== project.id || task.archived) continue;
    const shown = allowed.get(task.id);
    if (scoped.has(task.id)) return null;
    if (sameTaskChoice(shown, task) && shown.updatedAt === task.updatedAt &&
        shown.projectId === project.id && !shown.archived) scoped.set(task.id, task);
  }
  const current = scoped.get(owner.id);
  if (!sameTaskChoice(owner, current) || owner.updatedAt !== current.updatedAt) return null;
  const today = localDateKey(Date.now());
  const rows = project.memories.filter(row => safeMemoryText(row.text) &&
    projectMemoryStatus(row, project.id, scoped, today) === "active");
  return rows.length ? { project, rows, scoped } : null;
}

function composeHandoffMemory(draft, available, picked) {
  if (!picked?.items.length || picked.items.length > 3) return null;
  if (!available || !picked.items.every(item => available.rows.some(row => row.id === item.id))) return null;
  const text = projectMemoryHandoff(available.project, picked, available.scoped);
  return text ? draft + "\n\n" + t("项目记忆") + "\n" + text : null;
}

function handoffMemoryText(draft, owner, board, visible, picked) {
  return draft.trim() ? composeHandoffMemory(draft, handoffMemoryOptions(owner, board, visible), picked) : null;
}

function HandoffMemoryPicker({ options, picked, onChange }) {
  const [open, setOpen] = React.useState(false);
  const items = picked?.items || [];
  const kinds = projectMemoryKinds();
  return h("details", { className: "sk-handoff-memory", onToggle: event => setOpen(event.currentTarget.open) },
    h("summary", null, t("引用项目记忆（已选 {0}）", [items.length])),
    open && h(React.Fragment, null,
      h("p", { className: "sub" }, t("最多选 3 条，按勾选顺序附在交接稿末尾。只用于这次复制。")),
      options.rows.map(row => {
        const checked = items.some(item => item.id === row.id);
        return h("label", { key: row.id },
          h("input", { type: "checkbox", checked, disabled: !checked && items.length >= 3, onChange: () => {
            const next = checked ? items.filter(item => item.id !== row.id) : [...items, row];
            onChange(next.length ? { id: options.project.id, revision: options.project.updatedAt, items: next } : null);
          } }),
          h("span", null, h("strong", null, kinds[row.kind]), " · ", row.text));
      })));
}
