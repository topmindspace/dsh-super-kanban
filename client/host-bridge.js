/* ============================= error boundary ========================= */

/**
 * 极简错误边界：插件面板任一 render 抛错时只坏这一块，不白屏整个 DSH。
 * fallback 复用页面 token / 空态样式；「重新加载」走整页刷新（无额外依赖）。
 */
class BoardErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    // 浮层出错时静默退出，避免错误页盖住整个 DSH 窗口。
    if (this.props.quiet) return null;
    const message = String((this.state.error && this.state.error.message) || this.state.error || t("未知错误"));
    return h(
      "div",
      { className: "sk-page", role: "alert", "data-super-kanban": "error" },
      h(
        "div",
        { className: "sk-empty-v3", style: { marginTop: "18vh" } },
        h("p", { className: "sk-error-title" }, h(Icon, { name: "alert", size: 14 }), t("看板加载出错")),
        h("p", { className: "sk-error-detail" }, message),
        h(
          "div",
          { className: "sk-inline-actions" },
          h(
            "button",
            { type: "button", className: "sk-btn", onClick: () => window.location.reload() },
            h(Icon, { name: "refresh", size: 12 }),
            t("重新加载"),
          ),
        ),
      ),
    );
  }
}

/* ================================ apply =============================== */

function apply(ctx) {
  localeService = ctx.get("locale");
  ctx.effect(() => {
    const tag = ensureStyle();
    return () => tag.remove();
  }, "super-kanban: styles");
  ctx.effect(() => {
    const sync = (event) => {
      if (event.key !== PREFS_KEY && event.key !== null) return;
      prefsStore.set(readPrefs());
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, "super-kanban: preferences");

  let resourceRequest = 0;
  let openSideTimer = null;
  ctx.effect(() => () => {
    clearTimeout(openSideTimer);
    openSideTimer = null;
    resourceRequest += 1;
    pendingHandoff = null;
    aiCatalogCache = null;
    if (typeof aiCatalogProviders?.clear === "function") aiCatalogProviders.clear();
    if (typeof toolCallCache?.clear === "function") toolCallCache.clear();
    previousBoardResponse = null;
    sharedStateRequest = null;
    boardRefresh?.dispose();
    boardRefresh = null;
    boardSubscribers.clear();
    if (Array.isArray(dialogStack)) dialogStack.length = 0;
    if (scrollLockCount > 0 && document.body) {
      document.body.style.overflow = scrollLockPrevious || "";
    }
    scrollLockCount = 0;
  }, "super-kanban: cleanup");
  const hostApi = {
    openSession(sessionId) {
      try {
        const workspace = ctx.get("uiWorkspace");
        if (workspace && typeof workspace.openSession === "function") {
          workspace.openSession(sessionId);
          return true;
        }
      } catch {
        /* navigation service unavailable */
      }
      return false;
    },
    openSide() {
      let service = null;
      try {
        service = ctx.get("sidebarRight");
      } catch {
        service = null;
      }
      if (!service || typeof service.openTab !== "function") return false;
      try {
        const layout = ctx.get("layout");
        if (layout && typeof layout.selectPanel === "function") layout.selectPanel(null);
      } catch {
        /* layout service unavailable */
      }
      const attempt = () => {
        try {
          const sidebarRight = ctx.get("sidebarRight");
          if (sidebarRight && typeof sidebarRight.openTab === "function") {
            sidebarRight.openTab(SIDE_KIND);
            return true;
          }
        } catch {
          /* sidebar service unavailable */
        }
        return false;
      };
      const ok = attempt();
      // 回到会话后右栏挂载可能晚一拍，补一次尝试。
      if (!ok) {
        clearTimeout(openSideTimer);
        openSideTimer = setTimeout(attempt, 280);
      }
      return true;
    },
    openSideTab(sessionId) {
      try {
        const sidebarRight = ctx.get("sidebarRight");
        if (sidebarRight && typeof sidebarRight.openTab === "function") {
          sidebarRight.openTab(SIDE_KIND, { params: { sessionId } });
          return true;
        }
      } catch {
        /* sidebar service unavailable */
      }
      return false;
    },
    openPage() {
      try {
        const layout = ctx.get("layout");
        if (layout && typeof layout.selectPanel === "function") {
          layout.selectPanel(PANEL_ID);
          return true;
        }
      } catch {
        /* layout service unavailable */
      }
      return false;
    },
    openTask(id) {
      if (!hostApi.openPage()) return false;
      setFloatingOpen(false);
      requestedPageTask = id;
      for (const listener of pageTaskListeners) listener();
      return true;
    },
    /** 当前选中的全局面板 id；会话视图为 null。旧版 DSH 读不到时返回 undefined。 */
    activePanel() {
      try {
        const info = ctx.get("layout")?.panelInfo;
        return typeof info?.getSnapshot === "function" ? info.getSnapshot()?.activePanelId ?? null : undefined;
      } catch {
        return undefined;
      }
    },
    watchPanel(listener) {
      try {
        const info = ctx.get("layout")?.panelInfo;
        if (typeof info?.subscribe === "function") return info.subscribe(listener);
      } catch {
        /* layout service unavailable */
      }
      return () => {};
    },
    /** 会话在侧栏里显示的标题（session-titles 等生成后以会话列表为准）。 */
    sessionTitle(sessionId) {
      try {
        const state = ctx.get("sessions")?.list?.getSnapshot?.();
        const title = state?.byId?.[sessionId]?.title;
        return typeof title === "string" ? title.trim() : "";
      } catch {
        return "";
      }
    },
    /** 当前在前台的会话 id（悬浮形态用它决定「放入会话」的目标）。 */
    currentSession() {
      try {
        return ctx.get("sidebarRight")?.screen?.()?.sessionId || null;
      } catch {
        return null;
      }
    },
    /** 关闭正在显示的右侧看板标签页；其他标签页不受影响。 */
    closeSide() {
      let closed = false;
      for (const close of [...sideClosers]) {
        try {
          if (close()) closed = true;
        } catch {
          /* tab already gone */
        }
      }
      if (closed) return true;
      try {
        const sidebarRight = ctx.get("sidebarRight");
        const tab = sidebarRight?.active?.();
        const shown = typeof sidebarRight?.isExpanded !== "function" || sidebarRight.isExpanded();
        if (shown && tab?.kind === SIDE_KIND && typeof sidebarRight.close === "function") {
          sidebarRight.close(tab.id);
          return true;
        }
      } catch {
        /* sidebar service unavailable */
      }
      return false;
    },
    /**
     * 三种形态互斥：打开全局或右侧看板时收起悬浮面板；
     * 打开悬浮看板时回到会话并关闭右侧看板标签页。
     */
    openSurface(surface, sessionId, from) {
      if (surface === "page") {
        if (!hostApi.openPage()) return false;
        setFloatingOpen(false);
        return true;
      }
      if (surface === "side") {
        const opened = sessionId ? hostApi.openSideTab(sessionId) : hostApi.openSide();
        if (opened) setFloatingOpen(false);
        return opened;
      }
      if (surface !== "float") return false;
      if (from === "page" || hostApi.activePanel() === PANEL_ID) {
        try {
          ctx.get("layout").selectPanel(null);
        } catch {
          /* layout service unavailable */
        }
      }
      hostApi.closeSide();
      setFloatingOpen(true);
      return true;
    },
    openChat(seed) {
      overlayChatStore.set({ ...(seed || {}), token: Date.now() });
      return true;
    },
    async prepareSession(workspaceId, prompt) {
      const ui = ctx.get("uiWorkspace");
      const sessions = ctx.get("sessions");
      const input = ctx.get("conversation")?.input;
      if (!workspaceId || typeof ui?.openWorkspace !== "function" || typeof sessions?.binding !== "function" ||
          typeof input?.requestDraftInitialization !== "function") return null;
      let placement = null;
      await ui.openWorkspace(workspaceId, (sessionId) => {
        const binding = sessions.binding(sessionId);
        if (!binding) throw new Error(t("新会话输入框尚未就绪"));
        const result = input.requestDraftInitialization(binding, { prompt, whenDraftExists: "keep" });
        if (result === "blocked") throw new Error(t("新会话输入框暂不可写"));
        placement = { sessionId, result };
      });
      return placement;
    },
    async openResource(sessionId, path) {
      const sid = String(sessionId || "");
      const raw = String(path || "").replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
      if (!sid || !raw.replace(/^\/+/, "") || raw.split("/").some((segment) => segment === "..")) return false;
      const encodedPath = raw
        .split("/")
        .map((segment, index) => index === 0 && /^[a-z]:$/i.test(segment) ? segment : encodeURIComponent(segment))
        .join("/");
      const address = "dsh-resource://file/session/" + encodeURIComponent(sid) + "/" + encodedPath;
      const request = ++resourceRequest;
      try {
        const sidebarRight = ctx.get("sidebarRight");
        if (typeof sidebarRight?.openResource !== "function") return false;
        const tryOpen = () => {
          const mountedId = sidebarRight.screen?.()?.sessionId;
          if (mountedId && mountedId !== sid) return false;
          try {
            sidebarRight.openResource(address);
            return true;
          } catch (error) {
            if (/no session surface is mounted/i.test(error?.message)) return false;
            throw error;
          }
        };
        if (tryOpen()) return true;
        if (!hostApi.openSession(sid)) return false;
        // Wait for DSH to mount the source Session instead of reusing another Session's pane.
        for (let attempt = 0; attempt < 20; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          if (request !== resourceRequest) return false;
          if (tryOpen()) return true;
        }
      } catch {
        /* sidebar service unavailable */
      }
      return false;
    },
    async canOpenNativeFile() {
      try {
        const session = ctx.get("remote")?.session;
        if (typeof session?.openWorkspacePath !== "function") return false;
        const result = await session.canOpenWorkspacePath();
        return result?.ok === true && result.value === true;
      } catch {
        return false;
      }
    },
    async openNativeFile(path, action, sessionId) {
      if (!path || !["open", "reveal"].includes(action)) return false;
      try {
        const remote = ctx.get("remote");
        const signal = AbortSignal.timeout(10_000);
        // DSH requires the canonical Host path. Resolve symlink aliases using the exact source Session.
        let resolved = path;
        if (sessionId && typeof remote?.workspaceFiles?.stat === "function") {
          const file = await remote.workspaceFiles.stat(sessionId, path, signal);
          if (!file?.ok) return false;
          resolved = file.value?.absolutePath;
        }
        if (!isHostAbsolutePath(resolved)) return false;
        const request = action === "reveal" ? { path: resolved, action } : { path: resolved };
        const result = await remote?.session?.openWorkspacePath(request, signal);
        return result?.ok === true && result.value?.opened === true;
      } catch {
        return false;
      }
    },
    openTerminal() {
      try {
        const sidebarRight = ctx.get("sidebarRight");
        if (sidebarRight && typeof sidebarRight.openTab === "function") {
          sidebarRight.openTab("terminal", { params: {} });
          return true;
        }
      } catch {
        /* sidebar service unavailable */
      }
      return false;
    },
    async placeDraft(sessionId, prompt) {
      const sid = String(sessionId || "");
      if (!sid) return { ok: false, reason: "missing-session" };
      let ui = null;
      let sessions = null;
      let conversation = null;
      try {
        ui = ctx.get("uiWorkspace");
        sessions = ctx.get("sessions");
        conversation = ctx.get("conversation");
      } catch {
        /* services unavailable */
      }
      if (!ui || typeof ui.openSession !== "function") return { ok: false, reason: "missing-workspace" };
      if (!conversation || !conversation.input || typeof conversation.input.requestDraftInitialization !== "function") {
        return { ok: false, reason: "missing-conversation" };
      }
      try {
        ui.openSession(sid);
      } catch {
        return { ok: false, reason: "open-failed" };
      }
      const startedAt = Date.now();
      let binding = null;
      while (Date.now() - startedAt < 3000) {
        try {
          binding = sessions && typeof sessions.binding === "function" ? sessions.binding(sid) : null;
        } catch {
          binding = null;
        }
        if (binding) break;
        await new Promise((resolve) => setTimeout(resolve, 120));
      }
      if (!binding) return { ok: false, reason: "no-binding" };
      try {
        const result = conversation.input.requestDraftInitialization(binding, {
          prompt: String(prompt || ""),
          whenDraftExists: "keep",
        });
        return { ok: true, result: result };
      } catch (cause) {
        return { ok: false, reason: "init-failed", error: String((cause && cause.message) || cause) };
      }
    },
  };

  const baseProps = Object.freeze({
    host: hostApi,
    openSession: (sessionId) => hostApi.openSession(sessionId),
  });
  // S3：任何 render 异常都被错误边界接住，只坏插件面板。
  const WithSessionStatus = (props) => {
    const active = props.surface !== "side" || props.visible !== false;
    const lastVisible = React.useRef(null);
    // Host status updates can arrive for every session in the app. A hidden
    // board keeps its last selection instead of reprojecting all its cards.
    const select = React.useCallback((snapshot) => active ? snapshot : lastVisible.current, [active]);
    const sessionStatuses = props.useSessionStatus(select);
    React.useLayoutEffect(() => { if (active) lastVisible.current = sessionStatuses; }, [active, sessionStatuses]);
    return h(BoardPage, { ...props, sessionStatuses });
  };
  const board = (props) => h(LocaleBoundary, { render: () => h(BoardErrorBoundary, null,
    h(typeof props.useSessionStatus === "function" ? WithSessionStatus : BoardPage, props)) });

  const PageKanbanBody = (slotProps) => board({ ...(slotProps || {}), ...baseProps, surface: "page" });
  const SideKanbanBody = (slotProps) => {
    const info = slotProps?.useTabInfo?.();
    const sessionId = slotProps?.sessionId || info?.tab?.navigation?.params?.sessionId || null;
    return board({ ...(slotProps || {}), ...baseProps, sessionId, surface: "side", closeTab: info?.tab?.actions?.close,
      visible: info?.tab?.visible !== false });
  };

  function KanbanSidebarIcon({ size }) {
    return h(Icon, { name: "board", size: size || 18 });
  }

  const HeaderKanbanButton = (slotProps) => h(LocaleBoundary, { render: () => h(HeaderEntry, { host: hostApi, sessionId: slotProps?.sessionId }) });

  {
    ctx.slots.inject("main", function* () {
      yield ctx.slots.register({ name: "main", key: PANEL_ID, locale: NS }, PageKanbanBody);
    });
    ctx.slots.inject("sidebar.panellist", () =>
      ctx.slots.register(
        {
          name: "sidebar.panellist",
          id: PANEL_ID,
          order: 2,
          label: () => t("任务看板"),
          locale: NS,
        },
        KanbanSidebarIcon,
      ),
    );
  }

  {
    ctx.effect(
      () =>
        ctx.sidebarRightTabs.register({
          id: SIDE_ID,
          kind: SIDE_KIND,
          priority: "extension",
          title: () => t("任务看板"),
          guide: [
            {
              id: "kanban",
              order: 20,
              title: () => t("任务看板"),
              description: () => t("各工作区会话的智能任务看板"),
            },
          ],
        }),
      "super-kanban: side tab type",
    );
    ctx.slots.inject("sidebar.right.pane.tab", () =>
      ctx.slots.register({ name: "sidebar.right.pane.tab", key: SIDE_ID }, SideKanbanBody),
    );
    ctx.slots.inject("conversation.session.header.utilities", () =>
      ctx.slots.register(
        { name: "conversation.session.header.utilities", id: "super-kanban-open", order: -4 },
        HeaderKanbanButton,
      ),
    );
  }
  ctx.slots.inject("shell.overlay", () =>
    ctx.slots.register({ name: "shell.overlay", id: "super-kanban-summary" },
      (props) => h(LocaleBoundary, { render: () => h(BoardErrorBoundary, { quiet: true },
        h(FloatingEntry, { ...props, host: hostApi }),
        h(OverlayChat, { host: hostApi })) })));
}
