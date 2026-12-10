/** 通用展开式标签选择器：替代短枚举下拉框，减少用户点击次数并保持选项一眼可见。 */
function OptionPills({ options, value, onChange, label, labelledBy, disabled = false, className = "", compact = false, segmented = false }) {
  return h(
    "div",
    {
      className: cx("sk-pills", compact && "is-compact", segmented && "is-segmented", className),
      role: "group",
      "aria-label": labelledBy ? undefined : label,
      "aria-labelledby": labelledBy || undefined,
    },
    options.map((item) => {
      const opt = typeof item === "object" && item !== null ? item : { value: item, label: String(item) };
      const active = String(value ?? "") === String(opt.value ?? "");
      return h(
        "button",
        {
          key: String(opt.value),
          type: "button",
          className: cx("sk-pill", active && "is-on", opt.tone && "has-tone", opt.className),
          "aria-pressed": active,
          disabled: disabled || opt.disabled,
          title: opt.title || undefined,
          style: opt.tone ? { "--pill-tone": opt.tone } : undefined,
          onClick: () => { if (!disabled && !opt.disabled) onChange(opt.value); },
        },
        opt.dot ? h("span", { className: cx("sk-dot", opt.dot), "aria-hidden": "true" }) : null,
        opt.label,
        opt.count !== undefined && opt.count !== null ? h("span", { className: "sk-pill-count" }, opt.count) : null,
      );
    }),
  );
}

function SurfacePicker({ value, onChange, className, label = t("看板形态") }) {
  return h(OptionPills, {
    label,
    value,
    onChange,
    segmented: true,
    className,
    options: Object.entries(SURFACES).map(([id, text]) => ({ value: id, label: text, title: SURFACE_HINTS[id] })),
  });
}

/** 看板工具栏里的形态切换：三个图标按钮，当前形态高亮。 */
function SurfaceSwitch({ value, onChange }) {
  return h("div", { className: "sk-surface-switch", role: "group", "aria-label": t("看板形态") },
    Object.entries(SURFACES).map(([id, text]) => h("button", {
      key: id, type: "button", "aria-pressed": value === id, "aria-label": text, title: `${text} · ${SURFACE_HINTS[id]}`,
      onClick: () => { if (value !== id) onChange(id); },
    }, h(Icon, { name: SURFACE_ICONS[id], size: 15 }))));
}

/* ================================ icons =============================== */

function Svg({ size = 16, children, ...props }) {
  return h(
    "svg",
    {
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.8,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": "true",
      ...props,
    },
    children,
  );
}

const ICONS = {
  bulb: (p) => h(Svg, p, h("path", { d: "M9 18h6m-5 3h4M8 14.5a6 6 0 1 1 8 0c-.7.7-1 1.2-1 2h-6c0-.8-.3-1.3-1-2Z" })),
  chat: (p) => h(Svg, p, h("path", { d: "M20 5H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h5l4 3.5V17h7a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1z" })),
  board: (p) =>
    h(Svg, p, h("rect", { x: 3, y: 4, width: 5, height: 16, rx: 1.5 }), h("rect", { x: 9.5, y: 4, width: 5, height: 10, rx: 1.5 }), h("rect", { x: 16, y: 4, width: 5, height: 13, rx: 1.5 })),
  filter: (p) => h(Svg, p, h("path", { d: "M4 5.5h16l-6.2 7.2v5.6l-3.6 1.8v-7.4z" })),
  more: (p) => h(Svg, p, h("circle", { cx: 5, cy: 12, r: 1, fill: "currentColor", stroke: "none" }), h("circle", { cx: 12, cy: 12, r: 1, fill: "currentColor", stroke: "none" }), h("circle", { cx: 19, cy: 12, r: 1, fill: "currentColor", stroke: "none" })),
  back: (p) => h(Svg, p, h("path", { d: "m15 18-6-6 6-6" })),
  stop: (p) => h(Svg, p, h("rect", { x: 6.5, y: 6.5, width: 11, height: 11, rx: 2 })),
  chevronDown: (p) => h(Svg, p, h("path", { d: "m6 9 6 6 6-6" })),
  copy: (p) => h(Svg, p, h("rect", { x: 9, y: 9, width: 11, height: 11, rx: 2 }), h("path", { d: "M5.5 14.5H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h8.5a1 1 0 0 1 1 1v.5" })),
  play: (p) => h(Svg, p, h("path", { d: "M7 5.2 18 12 7 18.8z" })),
  target: (p) => h(Svg, p, h("circle", { cx: 12, cy: 12, r: 8.5 }), h("circle", { cx: 12, cy: 12, r: 4.4 }), h("circle", { cx: 12, cy: 12, r: 1.1 })),
  layout: (p) => h(Svg, p, h("rect", { x: 3.5, y: 4.5, width: 17, height: 15, rx: 2 }), h("path", { d: "M9.5 4.5v15" })),
  panelRight: (p) => h(Svg, p, h("rect", { x: 3.5, y: 4.5, width: 17, height: 15, rx: 2 }), h("path", { d: "M14.5 4.5v15" }), h("path", { d: "M14.5 8.5h6" })),
  surfacePage: (p) => h(Svg, p, h("rect", { x: 3.5, y: 4.5, width: 17, height: 15, rx: 2 }), h("path", { d: "M3.5 9h17" })),
  surfaceFloat: (p) => h(Svg, p, h("path", { d: "M20.5 10V6.5a2 2 0 0 0-2-2h-13a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2H9" }), h("rect", { x: 12, y: 12.5, width: 8.5, height: 7, rx: 1.5 })),
  pin: (p) => h(Svg, p, h("path", { d: "M9 4h6l-1 6 3.5 3.5h-11L10 10z" }), h("path", { d: "M12 13.5V20" })),
  expand: (p) => h(Svg, p, h("path", { d: "M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" })),
  shrink: (p) => h(Svg, p, h("path", { d: "M20 10h-6V4M4 14h6v6M14 10l6-6M10 14l-6 6" })),
  eyeOff: (p) => h(Svg, p, h("path", { d: "M3 3l18 18M10.6 6.2A9.6 9.6 0 0 1 12 6c5 0 8.5 4 9.5 6a13 13 0 0 1-2.6 3.4M6.5 7.6A13.5 13.5 0 0 0 2.5 12c1 2 4.5 6 9.5 6a9.3 9.3 0 0 0 4-.9M9.9 10a3 3 0 0 0 4.1 4.1" })),
  eye: (p) => h(Svg, p, h("path", { d: "M2.5 12c1-2 4.5-6 9.5-6s8.5 4 9.5 6c-1 2-4.5 6-9.5 6s-8.5-4-9.5-6z" }), h("circle", { cx: 12, cy: 12, r: 3 })),
  sideLeft: (p) => h(Svg, p, h("path", { d: "M11 6 5 12l6 6M5 12h14" })),
  refresh: (p) => h(Svg, p, h("path", { d: "M20 11a8 8 0 1 0-2.34 5.66" }), h("path", { d: "M20 4v7h-7" })),
  plus: (p) => h(Svg, p, h("path", { d: "M12 5v14M5 12h14" })),
  settings: (p) => h(Svg, p, h("circle", { cx: 12, cy: 12, r: 3.2 }), h("path", { d: "M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1.11 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34H9a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87V9a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1z" })),
  close: (p) => h(Svg, p, h("path", { d: "M18 6 6 18M6 6l12 12" })),
  edit: (p) => h(Svg, p, h("path", { d: "M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17z" }), h("path", { d: "m13.5 6.5 4 4" })),
  search: (p) => h(Svg, p, h("circle", { cx: 11, cy: 11, r: 7 }), h("path", { d: "m20 20-3.5-3.5" })),
  user: (p) => h(Svg, p, h("circle", { cx: 12, cy: 8, r: 3.6 }), h("path", { d: "M4.5 20a7.5 7.5 0 0 1 15 0" })),
  bot: (p) => h(Svg, p, h("rect", { x: 4, y: 7, width: 16, height: 12, rx: 3 }), h("path", { d: "M12 3v4M8 13h.01M16 13h.01M9 17h6" })),
  tool: (p) => h(Svg, p, h("path", { d: "M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17v3h3l5.3-5.3a4 4 0 0 0 5.4-5.4l-2.1 2.1-2.2-2.2z" })),
  check: (p) => h(Svg, p, h("path", { d: "M20 6 9 17l-5-5" })),
  file: (p) => h(Svg, p, h("path", { d: "M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" }), h("path", { d: "M14 3v6h6" })),
  folder: (p) => h(Svg, p, h("path", { d: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" })),
  send: (p) => h(Svg, p, h("path", { d: "m22 2-7 20-4-9-9-4z" }), h("path", { d: "M22 2 11 13" })),
  alert: (p) => h(Svg, p, h("path", { d: "M12 9v4M12 17h.01" }), h("path", { d: "M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" })),
  lock: (p) => h(Svg, p, h("rect", { x: 4.5, y: 10, width: 15, height: 10, rx: 2 }), h("path", { d: "M8 10V7a4 4 0 0 1 8 0v3" })),
  unlock: (p) => h(Svg, p, h("rect", { x: 4.5, y: 10, width: 15, height: 10, rx: 2 }), h("path", { d: "M8 10V7a4 4 0 0 1 7.5-2" })),
  archive: (p) => h(Svg, p, h("rect", { x: 3, y: 4, width: 18, height: 4, rx: 1 }), h("path", { d: "M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4" })),
  trash: (p) => h(Svg, p, h("path", { d: "M4 7h16M10 11v6M14 11v6M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13M9 7V4h6v3" })),
  spark: (p) => h(Svg, p, h("path", { d: "M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" })),
  chevron: (p) => h(Svg, p, h("path", { d: "m9 18 6-6-6-6" })),
  arrow: (p) => h(Svg, p, h("path", { d: "M5 12h14M13 6l6 6-6 6" })),
};

function Icon({ name, size = 16, style, className }) {
  const render = ICONS[name] || ICONS.spark;
  return render({ size, style, className });
}

/* ================================ styles ============================== */

function ensureStyle() {
  const tagId = "dsh-super-kanban/style.css";
  let tag = document.querySelector(`style[data-plugin-css="${tagId}"]`);
  if (!tag) {
    tag = document.createElement("style");
    tag.dataset.plugin = "dsh-super-kanban";
    tag.dataset.pluginCss = tagId;
    tag.textContent = CSS;
    document.head.appendChild(tag);
  }
  return tag;
}

/* =============================== hooks ================================ */

/* -------------------- 对话框基础：焦点 / Esc / 滚动锁定 -------------------- */

// 所有打开中的对话框按挂载顺序入栈；只有栈顶对话框响应 Esc 和焦点逃逸，
// 保证「抽屉 → 继续此任务」这类嵌套浮层的层级正确。
// One document can briefly contain dialogs from two independently evaluated plugin factories.
const modalStateKey = Symbol.for("dsh-super-kanban/modal-layers");
const ownedModalCleanups = new Map();
function modalState(doc) {
  return doc[modalStateKey] ||= { stack: [], locks: new Set(), previousOverflow: "" };
}
function updateDialogCount(state) {
  for (const store of new Set([dialogCountStore, ...state.stack.map(layer => layer.store)])) store.set(state.stack.length);
}
function retireModalLayers(lifetime) {
  // Disconnect immediately; later React cleanup for the same layer is a no-op.
  for (const [release, owner] of [...ownedModalCleanups]) if (owner === lifetime) release(false);
}
function hasOpenDialog() {
  return typeof document !== "undefined" && Boolean(document[modalStateKey]?.stack.length);
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "details > summary:first-of-type",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function focusableIn(node) {
  if (!node) return [];
  return [...node.querySelectorAll(FOCUSABLE_SELECTOR)].filter(
    (element) => element.tabIndex >= 0 && !element.matches(":disabled") && element.getClientRects().length > 0,
  );
}

/** 对话框：初始焦点 + Tab 焦点陷阱 + 关闭后焦点归还；Esc 交给最上层对话框。 */
function useDialogFocus(rootRef, onEscape, returnFocus) {
  const lifetime = React.useRef(boardLifetime).current;
  const escapeRef = React.useRef(onEscape);
  React.useEffect(() => {
    escapeRef.current = onEscape;
  });
  React.useEffect(() => {
    if (!lifetime.active) return;
    const node = rootRef.current;
    const doc = node?.ownerDocument || document, state = modalState(doc);
    const token = { node, store: dialogCountStore };
    const previous = returnFocus?.current || doc.activeElement;
    state.stack.push(token);
    updateDialogCount(state);
    const initial = node?.querySelector("[data-sk-initial-focus]") || focusableIn(node)[0];
    if (initial) {
      initial.focus({ preventScroll: true });
    } else if (node) {
      node.setAttribute("tabindex", "-1");
      node.focus({ preventScroll: true });
    }
    const onKeyDown = (event) => {
      if (state.stack.at(-1) !== token || isComposingKey(event)) return;
      if (event.target?.closest?.(".sk-quick-menu")) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (escapeRef.current) escapeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusableIn(node);
      if (!items.length) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = doc.activeElement;
      if (!node.contains(active) || active === node) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    // 焦点若被脚本/鼠标拖出对话框，拉回第一个可聚焦元素。
    const onFocusIn = (event) => {
      if (state.stack.at(-1) !== token) return;
      if (node && !node.contains(event.target)) {
        const items = focusableIn(node);
        if (items[0]) items[0].focus({ preventScroll: true });
      }
    };
    doc.addEventListener("keydown", onKeyDown, true);
    doc.addEventListener("focusin", onFocusIn, true);
    const release = (restore = true) => {
      if (!ownedModalCleanups.delete(release)) return;
      doc.removeEventListener("keydown", onKeyDown, true);
      doc.removeEventListener("focusin", onFocusIn, true);
      const wasTop = state.stack.at(-1) === token;
      const index = state.stack.indexOf(token);
      if (index >= 0) state.stack.splice(index, 1);
      updateDialogCount(state);
      if (!restore || !wasTop || !lifetime.active) return;
      const fallback = returnFocus?.current;
      const target = previous && previous.isConnected
        ? previous
        : fallback && fallback.isConnected
          ? fallback
          : null;
      const next = state.stack.at(-1)?.node;
      const safeTarget = next && !next.contains(target) ? focusableIn(next)[0] || next : target;
      safeTarget?.focus?.({ preventScroll: true });
    };
    ownedModalCleanups.set(release, lifetime);
    return release;
  }, [rootRef, returnFocus, lifetime]);
}

// Release only this surface's scroll lock, even across host reload and reversed unmount order.
function useBodyScrollLock() {
  const lifetime = React.useRef(boardLifetime).current;
  React.useEffect(() => {
    const body = document.body;
    if (!lifetime.active || !body) return;
    const state = modalState(document), token = {};
    if (!state.locks.size) {
      state.previousOverflow = body.style.overflow;
      body.style.overflow = "hidden";
    }
    state.locks.add(token);
    const release = () => {
      if (!ownedModalCleanups.delete(release) || !state.locks.delete(token)) return;
      if (!state.locks.size && body.style.overflow === "hidden") body.style.overflow = state.previousOverflow;
    };
    ownedModalCleanups.set(release, lifetime);
    return release;
  }, [lifetime]);
}

// Only a button that actually displayed confirmation for this revision may
// delete. A rerender, stale callback, or rapid second activation cannot borrow
// a newer revision. This state belongs to each open menu, not to the board.
function useTaskDeleteReview(task, pushToast) {
  const id = task?.id, revision = task?.updatedAt;
  const [review, setReview] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const gate = React.useRef({ id, revision, armed: null, sending: false });
  const confirmed = Boolean(review && review.id === id && review.expectedUpdatedAt === revision);
  const clear = () => { gate.current.armed = null; setReview(null); };
  React.useLayoutEffect(() => {
    gate.current.id = id;
    gate.current.revision = revision;
    if (review && !confirmed) {
      clear();
      if (review.id === id) pushToast(t("任务已更新，请查看最新状态后再确认。"), "info");
    }
  }, [id, revision, review, confirmed, pushToast]);

  const begin = (prompt) => {
    const live = gate.current;
    if (live.sending || !id || id !== live.id || revision !== live.revision) return null;
    if (typeof revision !== "string" || !revision) {
      pushToast(t("部分任务缺少可核对的版本。请刷新列表；若仍无法删除，请先打开并保存这些任务。"), "error");
      return null;
    }
    if (!confirmed) {
      const next = { id, expectedUpdatedAt: revision };
      live.armed = next;
      setReview(next);
      pushToast(prompt, "info");
      return null;
    }
    if (live.armed !== review) return null;
    live.sending = true;
    setBusy(true);
    clear();
    return review;
  };
  const finish = () => { gate.current.sending = false; setBusy(false); };
  return { confirmed, busy, clear, begin, finish };
}

function useToasts() {
  const [toasts, setToasts] = React.useState([]);
  const timers = React.useRef(new Set());
  React.useEffect(
    () => () => {
      for (const timer of timers.current) clearTimeout(timer);
      timers.current.clear();
    },
    [],
  );
  const push = React.useCallback((text, tone) => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    setToasts((list) => [...list.slice(-3), { id, text, tone: tone || "info" }]);
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      setToasts((list) => list.filter((item) => item.id !== id));
    }, tone === "error" ? 5200 : 3200);
    timers.current.add(timer);
  }, []);
  return [toasts, push];
}
