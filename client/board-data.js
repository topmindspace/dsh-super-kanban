/**
 * /state 内容指纹：同一份数据返回同一签名；变化时 useBoardData 才替换 data 触发重渲染。
 * v0.5.1 轻量化（审计 S5）：不再 stringify 完整 payload —— tasks[].evidence / keyFacts / sessions
 * 等大字段每轮可达数十 KB，4s（扫描中 1.2s）轮询会持续占用主线程。签名覆盖所有会驱动 UI 的字段：
 *  - tasks：顺序 + id / updatedAt / status / archived。按 Host 契约，任何任务字段更新（title、goal、
 *    priority、progress、ai、subtasks…）都会同时刷新 updatedAt，新增/删除任务会改变列表；
 *  - scan：整体 stringify（全部为标量，很小；state/message/aiCalls/aiBudget/aiPending/error… 都用于页头与播报）；
 *  - settings / usage / stats / activity / workspaces：对象较小，整体 stringify（含嵌套字段）。
 * 不覆盖：tasks 的大数组「内容」（evidence 等）——按契约不会脱离 updatedAt 单独变化；
 * generatedAt 每轮都变，和旧实现一样不参与比较。
 */
function stateSignature(payload) {
  if (!payload || typeof payload !== "object") return "";
  try {
    const tasks = Array.isArray(payload.tasks) ? payload.tasks : [];
    return JSON.stringify({
      tasks: tasks.map((task) => (task ? [task.id, task.updatedAt, task.status, task.archived === true, task.casualConversation === true] : null)),
      scan: payload.scan || null,
      lastManualScan: payload.lastManualScan || null,
      storage: payload.storage || null,
      maintenance: payload.maintenance || null,
      writeOverlaps: payload.writeOverlaps || null,
      settings: payload.settings || null,
      aiRoute: payload.aiRoute || null,
      usage: payload.usage || null,
      stats: payload.stats || null,
      activity: payload.activity || null,
      workspaces: payload.workspaces || null,
      projects: payload.projects || null,
      ideas: payload.ideas || null,
      localSources: payload.localSources || null,
    });
  } catch {
    return "";
  }
}

let sharedStateRequest = null;
let previousBoardResponse = null;
let stateGeneration = 0;

function invalidateBoardState() {
  stateGeneration += 1;
  boardRefresh?.notify();
}

function requestBoardState() {
  const language = activeLanguage();
  if (sharedStateRequest?.generation !== stateGeneration || sharedStateRequest.language !== language) {
    const entry = { generation: stateGeneration, language };
    const cached = previousBoardResponse?.language === language ? { ...previousBoardResponse } : { language };
    entry.promise = apiRequest("/state?maintenance=summary", { signal: AbortSignal.timeout(12_000),
      ...(cached.etag ? { headers: { "If-None-Match": cached.etag } } : {}) }, cached)
      .then((payload) => {
        if (!Array.isArray(payload?.tasks)) throw new Error(t("未收到任务列表，请重试。"));
        entry.etag = cached.etag;
        entry.notModified = Boolean(cached.notModified);
        if (entry.generation === stateGeneration && entry.language === activeLanguage()) previousBoardResponse = cached;
        return payload;
      })
      .catch((error) => {
        if (error?.name === "TimeoutError") throw new Error(t("看板连接超时，请重试"));
        throw error;
      })
      .finally(() => {
        if (sharedStateRequest === entry) sharedStateRequest = null;
      });
    sharedStateRequest = entry;
  }
  return sharedStateRequest;
}

const boardSubscribers = new Map();
let boardRefresh = null;

function subscribeBoardRefresh(load) {
  boardSubscribers.set(load, false);
  if (!boardRefresh) {
    let timer;
    let eventTimer;
    const refresh = () => {
      if (!document.hidden) for (const subscriber of boardSubscribers.keys()) subscriber(true);
    };
    const schedule = () => {
      clearTimeout(timer);
      if (document.hidden || !boardSubscribers.size) return;
      const delay = [...boardSubscribers.values()].some(Boolean) ? POLL_SCAN_MS : POLL_MS;
      timer = setTimeout(() => { refresh(); schedule(); }, delay);
    };
    const notify = () => {
      if (document.hidden || !boardSubscribers.size || eventTimer) return;
      eventTimer = setTimeout(() => { eventTimer = null; refresh(); }, 180);
    };
    let stream = null;
    let reconnectTimer = null;
    let reconnectDelay = 3000;
    const scheduleReconnect = () => {
      if (reconnectTimer || document.hidden || !boardSubscribers.size) return;
      const delay = reconnectDelay;
      reconnectDelay = Math.min(reconnectDelay * 2, 30_000);
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (!document.hidden && boardSubscribers.size) connectStream();
      }, delay);
    };
    const connectStream = () => {
      if (typeof EventSource !== "function") return;
      if (stream && stream.readyState !== EventSource.CLOSED) return;
      try {
        stream?.close();
        stream = new EventSource(new URL(`${API}/events`, document.baseURI));
        stream.addEventListener("open", () => { reconnectDelay = 3000; });
        stream.addEventListener("changed", invalidateBoardState);
        stream.addEventListener("scan", notify);
        stream.addEventListener("error", () => {
          if (stream && stream.readyState === EventSource.CLOSED) scheduleReconnect();
        });
      } catch {
        stream?.close();
        stream = null;
      }
    };
    const visible = () => {
      if (!document.hidden) {
        reconnectDelay = 3000;
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
        connectStream();
      }
      refresh();
      schedule();
    };
    connectStream();
    document.addEventListener("visibilitychange", visible);
    boardRefresh = {
      notify,
      schedule,
      dispose() {
        clearTimeout(timer);
        clearTimeout(eventTimer);
        clearTimeout(reconnectTimer);
        stream?.close();
        document.removeEventListener("visibilitychange", visible);
      },
    };
  }
  boardRefresh.schedule();
  return () => {
    boardSubscribers.delete(load);
    if (boardSubscribers.size) boardRefresh.schedule();
    else {
      boardRefresh.dispose();
      boardRefresh = null;
      // A reply already in flight predates our next visibility catch-up.
      // Do not cancel a request another visible surface is still consuming.
      if (sharedStateRequest) {
        stateGeneration += 1;
        sharedStateRequest = null;
      }
    }
  };
}

function useBoardData(active = true) {
  const language = useActiveLanguage();
  const [data, setData] = React.useState(null);
  const [error, setError] = React.useState(null);
  const [loading, setLoading] = React.useState(true);
  const inflight = React.useRef(null);
  const mounted = React.useRef(true);
  const signature = React.useRef("");
  const localOptimistic = React.useRef(false);
  const participating = React.useRef(active);

  // Stay mounted to preserve local drafts. Retire this surface's interest
  // before passive effects run, even if a previous request resolves late.
  React.useLayoutEffect(() => {
    participating.current = active;
    return () => { participating.current = false; inflight.current = null; };
  }, [active]);

  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = React.useCallback(async (silent) => {
    if (!participating.current) return null;
    const entry = requestBoardState();
    if (inflight.current?.entry === entry) return inflight.current.task;
    if (!silent) setLoading(true);
    const isCurrent = () => mounted.current && participating.current && inflight.current?.entry === entry &&
      entry.generation === stateGeneration && entry.language === activeLanguage();
    const task = entry.promise
      .then((payload) => {
        if (!isCurrent()) return null;
        if (entry.notModified && localOptimistic.current) {
          setError(null);
          setLoading(false);
          return payload;
        }
        // Localized projections can change without a task revision.
        const next = entry.language + ":" + (entry.etag || stateSignature(payload));
        if (next !== signature.current) {
          signature.current = next;
          localOptimistic.current = false;
          setData(payload);
        }
        setError(null);
        setLoading(false);
        return payload;
      })
      .catch((cause) => {
        if (!isCurrent()) return null;
        setError(String(cause?.message || cause));
        setLoading(false);
        return null;
      })
      .finally(() => {
        if (inflight.current?.entry === entry) inflight.current = null;
      });
    inflight.current = { entry, task };
    return task;
  }, []);

  React.useEffect(() => {
    if (active && !document.hidden) void load(true);
  }, [active, load, language]);

  const scanning = data?.scan?.state === "running";
  React.useEffect(() => active ? subscribeBoardRefresh(load) : undefined, [active, load]);
  React.useEffect(() => {
    if (!active || !boardSubscribers.has(load)) return;
    boardSubscribers.set(load, scanning);
    boardRefresh?.schedule();
  }, [active, load, scanning]);

  const applyLocalState = React.useCallback((update) => {
    // The next non-304 server snapshot reconciles any local change, while an
    // unchanged 304 response never snaps an optimistic move back.
    localOptimistic.current = true;
    signature.current = "";
    setData(update);
  }, []);
  return { data, error, loading, reload: load, setData: applyLocalState };
}
