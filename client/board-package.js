// File contents never become a Base64 or JSON string in the UI.
function packageRequest(path, input, binary = false, onSyncExport, signal) {
  return apiRequest(path, { method: "POST", signal, ...(binary && { responseType: "package", onSyncExport }),
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
}

async function downloadBoardPackage(mode, options = {}) {
  const date = localDateKey(Date.now());
  let transfer = null;
  const blob = mode === "scheduled"
    ? await packageRequest("/backup-schedule", { op: "download", day: options.day }, true)
    : await packageRequest("/package/export", { mode, ...options }, true, value => {
      const parts = /^(full|delta)-(\d{1,16})$/.exec(value);
      const sequence = Number(parts?.[2]);
      if (mode === "sync" && Number.isSafeInteger(sequence) && sequence > 0) transfer = { sequence, kind: parts[1] };
    });
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  link.href = url;
  const locked = (await blob.slice(0, 8).text()) === "SKLOCK1\n";
  const sequence = transfer && String(transfer.sequence).padStart(6, "0") + "-" + transfer.kind;
  link.download = ["super-kanban", mode, sequence, options.day || date, locked ? "locked" : ""].filter(Boolean).join("-") + ".skpack";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 15_000);
  return transfer;
}

function requestPackageBody(file, password, choices, headers) {
  if (!password && !choices) return file;
  const data = new TextEncoder().encode(JSON.stringify({ password, choices }));
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, data.length);
  headers["Content-Type"] = "application/x-super-kanban-package";
  return new Blob([length, data, file]);
}

function PasswordFields({ fields, busy, setDraft }) {
  React.useEffect(() => () => setDraft(false), [setDraft]);
  return h("div", { className: "sk-pack-fields" },
    ...[t("备份口令"), t("再次输入口令")].map((label, i) => h("label", { key: label, className: "sk-field" }, label,
      h("input", { type: "password", autoComplete: "new-password", maxLength: 128, disabled: busy,
        onChange: () => setDraft(fields.current.some(el => el?.value)),
        ref: el => { fields.current[i] = el; } }))),
    h("p", { className: "sub" }, t("至少 12 位。口令会提交给当前看板服务，请仅在可信连接上操作。遗忘后无法恢复。")));
}

function readPassword(fields, setDraft) {
  const [first, second] = fields.current;
  if (first.value.trim().length < 12) throw new Error(t("请使用 12 至 128 位的备份口令。"));
  if (first.value !== second.value) throw new Error(t("两次输入的口令不一致。"));
  const password = first.value;
  first.value = second.value = "";
  setDraft(false);
  return password;
}

function ScheduledPackages({ busy, run, standalone, setDraft }) {
  const [status, setStatus] = React.useState(null);
  const [time, setTime] = React.useState("");
  const [rotate, setRotate] = React.useState(false);
  const [passwordDraft, setPasswordDraft] = React.useState(false);
  const dirty = Boolean(status && (time !== status.time || rotate || passwordDraft));
  React.useEffect(() => { setDraft(dirty); }, [dirty, setDraft]);
  const [error, setError] = React.useState("");
  const fields = React.useRef([]);
  const update = async input => {
    setError("");
    try {
      const { data } = await packageRequest("/backup-schedule", input);
      setStatus(data);
      setTime(data.time);
      setRotate(false);
    } catch (cause) { setError(cause.message); }
  };
  const refresh = () => run(() => update({ op: "read" }), null, false);
  const enabled = !!status?.enabled;
  const save = next => run(() => update({ op: "set", enabled: next,
    time: next ? time : status.time, expectedRevision: status.revision,
    ...(next && (!enabled || rotate) && { password: readPassword(fields, setPasswordDraft) }) }), null, false);
  return h("details", { className: "sk-pack-schedule", onToggle: e => {
    if (e.currentTarget.open) refresh();
    else { setStatus(null); setRotate(false); fields.current.forEach(el => { if (el) el.value = ""; }); }
  } },
    h("summary", null, t("定时加密备份"), status && " · " + (enabled ? t("每天 {0}", [status.time]) : t("未开启"))),
    h("p", { className: "sub" }, t("按服务本地时间运行，停机后下次启动补一份当前快照。本机保留最近 7 份完整包，建议另存到其他设备。")),
    status && h(React.Fragment, null,
      h("p", { className: "sub" }, scheduleTimeLabel(status.clock)),
      h("label", { className: "sk-field" }, t("每天备份时间"),
        h("input", { type: "time", value: time, disabled: busy, onChange: e => setTime(e.target.value) })),
      enabled && h("label", { className: "sk-pack-toggle" },
        h("input", { type: "checkbox", checked: rotate, disabled: busy, onChange: e => setRotate(e.target.checked) }),
        t("更换口令，旧备份仍使用原口令")),
      (!enabled || rotate) && h(PasswordFields, { busy, fields, setDraft: setPasswordDraft }),
      h("div", { className: "sk-inline-actions" },
        h("button", { type: "button", className: "sk-btn primary", disabled: busy || !time || (enabled && time === status.time && !rotate),
          onClick: () => save(true) }, enabled ? t("保存计划") : t("开启定时备份")),
        enabled && h("button", { type: "button", className: "sk-btn", disabled: busy, onClick: () => save(false) }, t("停止定时备份"))),
      !standalone && h(BackupAgent, { key: status.revision, busy, run, enabled }),
      status.delayed && h("p", { role: "alert" }, t("本次备份未完成，服务将自动重试。请检查存储空间和看板写入状态。")),
      status.history.length > 0 && h("h4", null, t("已加密的快照")),
      ...status.history.map(row => h("div", { className: "sk-pack-snapshot", key: row.day },
        h("span", null, t("计划日 {0} · {1}", [row.day, deliveryBytes(row.bytes)]),
          h("small", null, boardTime(row.at))),
        h("button", { type: "button", className: "sk-btn", disabled: busy, onClick: () =>
          run(() => downloadBoardPackage("scheduled", { day: row.day }), t("已请求下载备份，请确认文件已保存。"), false) }, t("下载加密包"))))),
    error && h("p", { role: "alert", className: "sk-error-detail" }, error),
    h("button", { type: "button", className: "sk-btn ghost", onClick: refresh, disabled: busy }, t("刷新备份记录")));
}

function BoardPackages({ goal, picker, run, busy, clearPreview, standalone, pushToast, syncAttention, onOpen, panelActive,
  reviewVersion, onReviewed, recovery, fullBlocked, exportRef, setHasDraft }) {
  const [locked, setLocked] = React.useState(false);
  const [reset, setReset] = React.useState(false);
  const [result, setResult] = React.useState(null);
  const [passwordDraft, setPasswordDraft] = React.useState(false);
  const [scheduleDraft, setScheduleDraft] = React.useState(false);
  const fields = React.useRef([]);
  const resend = React.useRef(null);
  const full = goal === "full", sync = goal === "sync";
  React.useEffect(() => { setHasDraft(full && (passwordDraft || scheduleDraft)); }, [full, passwordDraft, scheduleDraft, setHasDraft]);
  React.useEffect(() => { setResult(null); }, [goal, recovery]);
  if (goal === "restore" || (recovery && goal === "migrate")) return null;
  const app = standalone ? "MiniMax Code" : "DSH";
  const label = full ? t("备份记录和已存文件") : sync ? t("导出同步包") : t("导出迁移包");
  const controls = h("div", { className: "sk-packages" },
    full && h("p", null, t("推荐完整备份。包含回收站和所有已存副本。仅用于 {0}，恢复时替换看板。", [app])),
    full && h("p", { className: "sub" }, standalone
      ? t("不含未保存副本的原文件、聊天记录、定时设置或同步记录。")
      : t("含看板设置和来源路径。不含未保存副本的原文件、定时设置或同步记录。")),
    goal === "migrate" && h("p", null, t("在另一个应用选择迁移包，追加项目、记忆、任务、便签和关联副本。不会删除原记录，也不带会话绑定、设置或回收站。")),
    sync && h("p", null, t("跨设备请手动传递同步包。首次包含全部内容，之后只带变动与关联副本。按顺序导入，不会同步删除。")),
    sync && h("label", { className: "sk-pack-toggle" },
      h("input", { type: "checkbox", ref: resend, checked: reset, disabled: busy, onChange: e => setReset(e.target.checked) }),
      t("重新发送全部可同步内容（取消下载或漏包时勾选）")),
    h("label", { className: "sk-pack-toggle" },
      h("input", { type: "checkbox", ref: full ? exportRef : undefined, checked: locked, disabled: busy, onChange: e => setLocked(e.target.checked) }),
      t("用口令加密此文件")),
    locked && h(PasswordFields, { key: goal, fields, busy, setDraft: setPasswordDraft }),
    full && fullBlocked && h("p", { role: "status" }, fullBlocked),
    h("div", { className: "sk-pack-action" },
      h("button", { type: "button", className: "sk-btn primary", disabled: busy || (full && Boolean(fullBlocked)), onClick: () => run(async () => {
        clearPreview();
        setResult(null);
        const transfer = await downloadBoardPackage(goal, { ...(sync && { reset }),
          ...(locked && { password: readPassword(fields, setPasswordDraft) }) });
        if (sync) { setReset(false); setResult(transfer || {}); }
      }, sync ? null : t("已请求下载备份，请确认文件已保存。"), false) }, label),
      h("span", { className: "sub", role: "status" }, locked ? t("加密文件 · 需要口令才能打开") : t("明文文件 · 请妥善保存"))),
    sync && result && h("div", { className: "sk-sync-export-result" },
      h("p", { role: "status" },
        result.kind && h("strong", null, result.kind === "full" ? t("第 {0} 包 · 全量同步包", [result.sequence])
          : t("第 {0} 包 · 增量同步包", [result.sequence]), " "),
        t("已请求下载同步包。请确认文件已保存，并向接收方核对是否收到。")),
      h("button", { type: "button", className: "sk-btn", disabled: busy || reset,
        onClick: () => { setReset(true); resend.current?.focus(); } }, t("漏包或取消下载？下次导出全量包"))),
    full && h(ScheduledPackages, { busy, run, standalone, setDraft: setScheduleDraft }));
  return sync ? h(React.Fragment, null,
    h(PairedSync, { key: Boolean(recovery), recovery, busy, run, standalone, clearPreview, pushToast, syncAttention, onOpen, panelActive, onReviewed }),
    recovery && fullBlocked ? h("div", { className: "sk-sync-receipts" },
      h("strong", null, t("最近核对结果")),
      h("p", { className: "sub" }, t("存储不可写或扫描尚未结束，暂时无法读取核对结果。")))
      : h(SyncReceipts, { key: reviewVersion, busy, run, onOpen }),
    !recovery && h("details", { className: "sk-manual-sync sk-pack-schedule" },
      h("summary", null, t("跨设备手动收发同步包")), controls, picker)) : controls;
}

function syncSelection({ conflicts }, draft) {
  // Only decisions for fields in this preview may count or go on the wire.
  const choices = Object.create(null);
  let local = 0, incoming = 0;
  for (const { id } of conflicts) {
    if (!Object.hasOwn(draft, id)) continue;
    const value = draft[id];
    if (value === "local") local++;
    else if (value === "incoming") incoming++;
    else continue;
    choices[id] = value;
  }
  return { choices, local, incoming, remaining: conflicts.length - local - incoming };
}

function syncCounts({ automatic, retained, summary, newFiles, skippedFiles }, { local, incoming }) {
  const adopted = (automatic?.length ?? summary.added + summary.updated) + incoming + newFiles;
  const kept = (retained?.length ?? summary.skipped + (summary.partial || 0)) + local + skippedFiles;
  return { adopted, kept };
}

function syncActionLabel(preview, choices) {
  const selection = syncSelection(preview, choices);
  if (selection.remaining) return t("请先选择冲突项");
  const { adopted, kept } = syncCounts(preview, selection);
  const label = !adopted ? (kept ? t("保留本机 {0} 项并确认", [kept]) : t("确认没有变动"))
    : kept ? t("合并 {0} 项，保留本机 {1} 项", [adopted, kept]) : t("合并 {0} 项", [adopted]);
  return preview.conflicts.length ? t("{0}（预估）", [label]) : label;
}

function syncResultLabel(result, choices = {}) {
  // Checklist choices can recompute progress. Only the confirmed plan
  // includes those changes. Paired sync returns an acknowledgement alone.
  if (result?.mode === "sync" && !result.pending && Array.isArray(result.conflicts) &&
      Array.isArray(result.automatic) && Array.isArray(result.retained) &&
      [result.newFiles, result.skippedFiles].every(n => Number.isSafeInteger(n) && n >= 0)) {
    const selection = syncSelection(result, choices);
    if (!selection.remaining) {
      const { adopted, kept } = syncCounts(result, selection);
      return t("已采用 {0} 项，保留本机 {1} 项。可查看「最近核对结果」。", [adopted, kept]);
    }
  }
  return t("核对完成，可查看「最近核对结果」。");
}

function SyncReceipts({ busy, run, onOpen }) {
  const [rows, setRows] = React.useState(null);
  const [error, setError] = React.useState("");
  const load = () => run(async () => {
    setRows(null);
    setError("");
    try { setRows((await packageRequest("/paired-sync", { op: "receipts" })).data); }
    catch (cause) { setError(cause.message); }
  }, null, false);
  return h("details", { className: "sk-sync-receipts", onToggle: e => { if (e.currentTarget.open) load(); } },
    h("summary", null, t("最近核对结果")),
    h("p", { className: "sub" }, t("分别显示手动同步和配对同步最近一次确认的结果。任务名取自当前看板。")),
    error && h("p", { role: "alert" }, error),
    rows?.length === 0 && h("p", null, t("还没有确认过的同步记录。")),
    rows?.map(row => h("div", { key: String(row.paired) },
      h("strong", null, row.paired ? t("后台自动同步") : t("手动同步"), " · ", boardTime(row.at)),
      h("p", null, t("第 {0} 包 · 已采用 {1} 项 · 保留本机 {2} 项", [row.sequence, row.adopted, row.retained])),
      row.tasks.length > 0 && h("ul", null, row.tasks.map(item => h("li", { key: item.taskId },
        item.title, " ", h("button", { type: "button", className: "sk-text", disabled: busy, onClick: () => onOpen(item) },
          item.review ? t("打开任务核对验收") : t("查看任务详情"))))),
      row.totalTasks > row.tasks.length && h("p", { className: "sub" }, t("只列出仍在本机的任务，最多 100 项。")))),
    h("button", { type: "button", className: "sk-btn", disabled: busy, onClick: load }, t("刷新")));
}

function syncComparison(row, apps) {
  // A one-sided conflict still needs two labeled choices and the complete
  // available value. Summary rows without any comparison are handled below.
  const value = text => text == null || text === "" ? t("（空）") : String(text);
  const local = value(row.local), incoming = value(row.incoming);
  const long = Math.max(local.length, incoming.length) > 280;
  let offset = 0;
  while (long && offset < local.length && local[offset] === incoming[offset]) offset++;
  const short = text => {
    if (!long) return text;
    const start = Math.max(0, offset - 80);
    return (start ? "…" : "") + text.slice(start, start + 240).replace(/^[\uDC00-\uDFFF]/, "").replace(/[\uD800-\uDBFF]$/, "") +
      (start + 240 < text.length ? "…" : "");
  };
  return { local: short(local), incoming: short(incoming),
    full: long && h("details", { className: "sk-sync-full" },
      h("summary", null, t("展开两份全文，选择会替换整个字段")),
      h("b", null, apps?.local || t("本机")), h("p", null, local),
      h("b", null, apps?.incoming || t("来自同步包")), h("p", null, incoming)) };
}

function SyncChangeGroup({ rows, local, onOpen, busy, apps }) {
  const [count, setCount] = React.useState(12);
  if (!rows.length) return null;
  return h("details", { className: "sk-sync-group", open: local },
    h("summary", null, local ? t("保留本机 {0} 项", [rows.length]) : t("自动采用 {0} 项", [rows.length])),
    h("ul", null, rows.slice(0, count).map((row, i) => {
      const values = row.local == null && row.incoming == null ? null : syncComparison(row, apps);
      return h("li", { key: i },
        h("strong", null, row.title, " · ", row.field), h("p", { className: "sub" }, row.reason),
        values && h(React.Fragment, null,
          h("p", null, apps?.local || t("本机"), " · ", values.local),
          h("p", null, apps?.incoming || t("来自同步包"), " · ", values.incoming), values.full),
        row.review && onOpen && h("button", { type: "button", className: "sk-text", disabled: busy,
          onClick: () => onOpen(row) }, t("打开任务核对验收")));
    })),
    count < rows.length && h("button", { type: "button", className: "sk-btn", onClick: () => setCount(n => n + 12) }, t("查看更多")));
}

function SyncDetails({ preview, choices: draft, setChoices, busy, onOpen, apps }) {
  const { sequence, delta, summary, conflicts, skippedFiles } = preview;
  const { choices, remaining } = syncSelection(preview, draft);
  const [cursor, setCursor] = React.useState(-1);
  const nextUnchosen = event => {
    const fields = event.currentTarget.closest(".sk-sync-details").querySelectorAll(".sk-sync-conflicts fieldset");
    for (let step = 1; step <= conflicts.length; step++) {
      const index = (cursor + step) % conflicts.length;
      if (choices[conflicts[index].id]) continue;
      // Tab enters the choices. Navigation alone never selects a side.
      const field = fields[index];
      field.focus({ preventScroll: true });
      field.scrollIntoView({ block: field.offsetHeight > field.parentElement.clientHeight ? "start" : "nearest", inline: "nearest" });
      setCursor(index);
      break;
    }
  };
  const keepLabel = remaining === conflicts.length
    ? apps ? t("全部保留 {0} 的内容", [apps.local]) : t("全部保留本机")
    : apps ? t("剩余 {0} 处保留 {1} 的内容", [remaining, apps.local]) : t("剩余 {0} 处保留本机", [remaining]);
  return h("div", { className: "sk-sync-details" },
    h("strong", null, delta ? t("只同步变动 · 第 {0} 包", [sequence]) : t("全部可同步内容 · 第 {0} 包", [sequence])),
    !apps && h("p", null, t("新增 {0} · 可自动更新 {1} · 未变 {2} · 保留本机 {3} · 跳过 {4}",
      [summary.added, summary.updated, summary.unchanged, summary.kept, summary.skipped])),
    h("p", { className: "sub" }, t("已有任务保留本机的归档和验收状态。不会删除记录或替换会话关联。"),
      summary.added > 0 && t("新任务沿用来源的归档和验收状态。")),
    !!summary.partial && h("p", null, t("有 {0} 条记录只能部分合并，受保护的字段或关系会保留本机版本。", [summary.partial])),
    !!summary.parallelActions && h("p", { role: "status" }, t("有 {0} 项来源在两端分别创建了复盘行动。确认后两条行动都会保留，可在简报中核对并归档多余的任务。", [summary.parallelActions])),
    skippedFiles > 0 && h("p", null, t("未匹配的副本 {0} 份，已跳过。", [skippedFiles])),
    h(SyncChangeGroup, { busy, onOpen, apps, local: false, rows: [...(preview.automatic || []),
      ...(preview.addedFileNames || []).map(title => ({ title, field: t("归档副本"), reason: t("新增记录") }))] }),
    h(SyncChangeGroup, { busy, onOpen, apps, local: true, rows: [...(preview.retained || []),
      ...(preview.skippedFileNames || []).map(title => ({ title, field: t("归档副本"), reason: t("没有对应的本机版本") }))] }),
    conflicts.length > 0 && h("div", { className: "sk-sync-review-actions" },
      h("strong", { role: "status" }, t("待选择 {0}/{1} 处", [remaining, conflicts.length])),
      h("button", { type: "button", className: "sk-btn", disabled: busy || !remaining, onClick: nextUnchosen }, t("下一处未选")),
      h("button", { type: "button", className: "sk-btn", disabled: busy || !remaining, onClick: () =>
        setChoices(Object.fromEntries(conflicts.map(({ id }) => [id, choices[id] || "local"]))) }, keepLabel),
      h("span", { className: "sub" }, t("确认前可逐项改选。"))),
    conflicts.length > 0 && h("div", { className: "sk-sync-conflicts" },
      ...conflicts.map((row, index) => {
        const values = syncComparison(row, apps);
        return h("fieldset", { key: row.id, tabIndex: -1 },
          h("legend", null, row.title, " · ", row.field),
          row.reason && h("p", { className: "sub" }, row.reason),
          values.full,
          ...["local", "incoming"].map(key => h("label", { key },
            h("input", { type: "radio", name: (apps ? "paired-" : "manual-") + row.id,
              checked: choices[row.id] === key, disabled: busy,
              onChange: () => { setCursor(index); setChoices({ ...choices, [row.id]: key }); } }),
            h("span", null, h("b", null, apps ? apps[key] : key === "local" ? t("本机") : t("来自同步包")), values[key]))));
      })));
}

function PackageDetails({ preview, choices, setChoices, busy, onOpen, apps }) {
  const { source, mode, files, newFiles, bytes, memories, skipped, detached, converted, names, duplicates } = preview;
  return h("div", { className: "sk-package-summary" },
    h("strong", null, source === "minimax" ? "MiniMax Code" : "DSH", " · ",
      mode === "sync" ? t("同步变动") : mode === "migrate" ? t("追加到当前看板") : t("完整恢复")),
    preview.encrypted && !apps && h("p", null, t("已解锁并验证完整性")),
    mode === "sync" && h(SyncDetails, { key: preview.backupHash, preview, choices, setChoices, busy, onOpen, apps }),
    names.length > 0 && h("p", null, names.join(" · "), names.length === 5 ? " …" : ""),
    files || memories ? h("p", null, t("记忆 {0} 条 · 文件 {1} 份 · {2}", [memories, files, deliveryBytes(bytes)]))
      : mode === "full" && h("p", null, t("此备份不含文件副本。")),
    files > 0 && h("p", null, t("新增副本 {0} 份 · 复用 {1} 份", [newFiles, files - newFiles - (preview.skippedFiles || 0)])),
    mode === "migrate" && h("p", null, t("移除会话等关联的任务 {0} 项 · 仅保留文字引用的版本 {1} 个 · 不含副本 {2} 份", [detached, converted, skipped])),
    duplicates > 0 && h("p", null, t("相同记录已跳过 {0} 条", [duplicates])),
    mode !== "full" && (!apps || files > 0) && h("p", { className: "sub" }, t("现有副本不会被移除。恢复点只回退看板记录。")));
}
