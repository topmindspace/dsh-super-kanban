// Some desktop bridges cannot abort a list/get request. Discard late
// deliveries even then. A timed-out write is never retried automatically.
async function inboxRequest(operation, parent, timeout = 45000) {
  const req = new AbortController();
  const cancel = () => req.abort();
  const timer = setTimeout(cancel, timeout);
  parent?.addEventListener("abort", cancel, { once: true });
  try {
    if (parent?.aborted) throw { code: "CANCELLED" };
    const stopped = new Promise((_, reject) => req.signal.addEventListener("abort",
      () => reject({ code: parent?.aborted ? "CANCELLED" : "TIMEOUT" }), { once: true }));
    return await Promise.race([stopped, operation(req.signal)]);
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener("abort", cancel);
  }
}

async function captureFingerprint(id) {
  const bytes = new TextEncoder().encode("mm-session/v1:" + id);
  const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

// MiniMax capture keys have a single owner. A DSH primary can represent
// several subjects. Resolve it once for the list, catch-up and review.
function sessionOwnerLookup(tasks, standalone) {
  let owners;
  const shared = new Map(), ambiguous = new Set();
  const active = task => !task.archived && task.status !== "done";
  const add = (id, task) => {
    if (!id) return;
    const prior = owners.get(id);
    if (!prior) { owners.set(id, task); return; }
    if (prior !== task) ambiguous.add(id);
    if (standalone || prior === task || !active(task)) return;
    if (!active(prior)) { owners.set(id, task); return; }
    if (prior.id === task.id) return;
    if (!shared.has(id)) shared.set(id, [prior]);
    const choices = shared.get(id);
    if (choices.at(-1) !== task) choices.push(task);
  };
  const lookup = row => {
    if (!owners) {
      owners = new Map();
      for (const task of tasks) {
        if (standalone) for (const link of captureLinks(task)) add(link.key, task);
        else {
          add(task.primarySessionId, task);
          for (const item of task.sessions || []) add(item.id, task);
        }
      }
    }
    return shared.has(row.id) ? undefined : owners.get(standalone ? row.key : row.id);
  };
  lookup.shared = row => {
    if (!owners) lookup(row);
    return shared.get(row.id);
  };
  // A closed card can still own this chat. Keep the single-chat picker
  // unchanged, but never include ambiguous ownership in a group read.
  lookup.unique = row => {
    const owner = lookup(row);
    return owner && !ambiguous.has(standalone ? row.key : row.id) ? owner : null;
  };
  return lookup;
}

// A lost source invalidates the entire proposal, including its destination.
// Keep only edited fields and unapplied pasted text for explicit local copying.
function recoverSessionEdits(draft) {
  if (!draft?.dirty) return null;
  if (draft.recovery) return draft;
  const edits = ["title", "goal", "summary", "steps", "criteria"].map(key => {
    const original = draft.modelKeys?.includes(key) ? draft.model : draft.insight;
    const value = key === "steps" ? original.nextSteps.join("\n") : original[key];
    return draft[key] !== value ? draft[key] : "";
  });
  const recovery = [...edits, draft.earlierText].filter(Boolean).join("\n\n");
  return recovery ? { dirty: true, recovery } : null;
}

// Store metadata and bounded proposals in memory only. Serializing event
// reduction keeps a slow digest from reordering a fast start / reply / finish.
function useSessionFeed(host, tasks, active, expired = false, boardId, handoffBoard) {
  const source = host.conversations;
  // Owned by this board instance, not by the transient dialog. Keep only one
  // reviewed source and destination. Never serialize replies or user edits.
  const [review, setReview] = React.useState(null);
  const [rows, setRows] = React.useState([]);
  const [reconciliation, setReconciliation] = React.useState(null);
  const [watching, setWatching] = React.useState(null);
  const [notice, setNotice] = React.useState("");
  const [check, setCheck] = React.useState(null);
  const [listed, setListed] = React.useState(false);
  const lifecycle = React.useRef({ epoch: 0, stop: null, order: 0 });
  const state = lifecycle.current;
  const owner = React.useMemo(() => sessionOwnerLookup(tasks, host.standalone), [tasks, host.standalone]);
  state.owner = owner;
  state.rows = rows;
  state.tasks = tasks;
  const linked = React.useMemo(() => catchupScope(tasks, host.standalone).size, [tasks, host.standalone]);
  const pause = () => {
    state.epoch++;
    state.stop?.();
    state.stop = null;
    setWatching(null);
  };
  const reset = (recover = false) => {
    pause();
    setReview(recover ? recoverSessionEdits : null);
    setReconciliation(null);
    setRows([]);
    setListed(false);
    setCheck(null);
    setNotice("");
  };
  React.useLayoutEffect(() => {
    if (expired || (state.source && state.source !== source) || state.boardId && state.boardId !== boardId) reset(true);
    else if (!active) {
      pause();
      setReview(current => current && { ...current, recheck: true });
    }
    state.source = source;
    state.boardId = boardId;
    return () => { state.epoch++; state.stop?.(); state.stop = null; };
  }, [active, source, expired, boardId]);
  const denied = err => {
    if (err?.code !== "PERMISSION_DENIED" && err?.status !== 401 && err?.status !== 403) return false;
    if (state.source === source) {
      if (err?.code === "PERMISSION_DENIED") forget();
      reset(true);
      if (err?.code !== "connection-expired") setNotice(host.chatHelp?.denied || t("无法读取会话，请检查权限后重试。"));
    }
    return true;
  };
  // A title-only read outside the inbox can also reveal a lost grant.
  React.useLayoutEffect(() => source?.onReadDenied?.(denied), [source, boardId]);
  const fail = (err, current = false) => {
    if (err?.code === "CANCELLED") return;
    if (err?.code === "TIMEOUT") { setNotice(t("看板连接超时，请重试")); return; }
    if (denied(err)) return;
    const missing = err?.code === "SESSION_NOT_FOUND" || err?.status === 404;
    setNotice(missing ? (current && host.chatHelp?.unbound) || t("会话已不可用，请刷新列表。") :
      t("无法读取会话，请检查权限后重试。"));
  };
  const meta = async row => ({
    id: row.id, title: row.title || "", workspaceTitle: row.workspaceTitle || "", status: row.status,
    version: host.standalone ? null : row.version,
    stamp: Number.isSafeInteger(row.updatedAt) && row.updatedAt >= 0 ? row.updatedAt : 0,
    key: host.standalone ? await captureFingerprint(row.id) : null,
  });
  const merge = (incoming, replace) => setRows(previous => mergeSessionRows(previous, incoming, replace));
  const list = async (signal, linkedOnly = false) => {
    const epoch = state.epoch, order = ++state.order;
    setNotice("");
    setCheck(null);
    try {
      const result = await inboxRequest(child => source.list(child), signal);
      const values = await Promise.all(result.slice(0, 50).map(meta));
      if (signal?.aborted || state.epoch !== epoch) return false;
      const report = linkedOnly && catchupReport(values, state.tasks, host.standalone, state.owner);
      const batch = linkedOnly ? report.matches : values;
      if (linkedOnly) {
        setCheck({ at: Date.now(), order, seen: batch.length, ids: report.ids, newer: report.newer,
          uncertain: report.uncertain, missing: report.missing });
      }
      merge(batch.map(item => ({ ...item, order })), !linkedOnly && !state.stop ? order : 0);
      setListed(true);
      return true;
    } catch (err) { if (state.epoch === epoch) fail(err); }
  };
  const read = async (id, signal, collectOnly = false) => {
    const epoch = state.epoch, order = ++state.order;
    setNotice("");
    try {
      const value = await inboxRequest(child => source.read(id, child), signal);
      if (!value?.id || (id !== undefined && value.id !== id)) throw { code: "SESSION_NOT_FOUND" };
      const row = { ...await meta(value), order };
      if (signal?.aborted || state.epoch !== epoch) return;
      const old = state.rows.find(item => item.id === row.id);
      if (!row.workspaceTitle && old?.workspaceTitle) row.workspaceTitle = old.workspaceTitle;
      const task = state.owner(row);
      if (old?.order > order || (row.stamp && old?.hostStamp > row.stamp) ||
          (host.standalone && sessionWatermark(task, row) > row.stamp)) {
        setNotice(t("会话已变化，请重新补查。"));
        return;
      }
      const insight = sessionInsight(value);
      const pending = isActiveSession(row.status) || row.status === "pending";
      const last = !pending && value.text ? replySnapshot(insight, row.stamp) : null;
      const previous = value.previous?.text ? replySnapshot(sessionInsight(value.previous), value.previous.updatedAt) : null;
      const prior = last && (previous || priorReply({ last }, old));
      const extractedFor = task && { ...taskChoice(task), projectId: task.projectId, workspaceId: task.workspaceId };
      const utterance = host.standalone ? { text: value.text } : value.utterance;
      const commitments = last && utterance && (row.status === "idle" || row.status === "completed") ?
        replyCommitments(utterance.text, utterance) : [];
      // Resolve against the board from the original click, not a new wait
      // that appeared while the host was still returning this reply.
      const pinned = task && owner.unique(row);
      const waitReply = last && pinned && sameTaskChoice(task, pinned) &&
        nativeWaitEvidence(waitTarget(handoffBoard, pinned), row, utterance);
      const entry = { ...row, selected: true, proposal: insight, last, prior, extractedFor, commitments, waitReply };
      if (collectOnly) return entry;
      merge([entry]);
      const excerpt = sessionInsightText(value.text);
      return { row, insight, excerpt, input: JSON.stringify({ title: insight.title, reply: excerpt }), shared: state.owner.shared(row),
        task, prior, priorFromHost: !!previous, requestId: newCreationIntentId() };
    } catch (err) { if (state.epoch === epoch) fail(err, id === undefined); }
  };
  function watch(id) {
    pause();
    setNotice("");
    const epoch = state.epoch;
    let queue = Promise.resolve();
    const committed = new Map();
    const end = err => {
      if (state.epoch !== epoch) return;
      // MiniMax resolves a running observer on revocation or source deletion.
      // A user pause already advanced epoch, so it never drops the preview.
      if (!err && host.standalone) {
        forget();
        reset(true);
        setNotice(t("宿主已停止跟踪。请检查会话和读取权限后重新提取。"));
        return;
      }
      pause();
      if (err) fail(err);
      else setNotice(t("跟踪已停止，可重新开启。"));
    };
    try {
      state.stop = source.watch(id, (item, getText) => {
        const order = ++state.order;
        queue = queue.then(async () => {
          if (epoch !== state.epoch) return;
          const row = { ...await meta(item), order, event: true };
          if (epoch !== state.epoch) return;
          const linkedTask = state.owner(row);
          if (id === row.id || (linkedTask && !linkedTask.archived && linkedTask.status !== "done")) {
            if (item.status === "running") committed.delete(row.id);
            const text = item.status === "idle" ? getText() || committed.get(row.id) || ""
              : item.status === "committed" ? getText() || "" : "";
            if (item.status === "committed") {
              if (committed.size >= 50) committed.delete(committed.keys().next().value);
              committed.set(row.id, text.slice(0, 65537));
            } else committed.delete(row.id);
            row.proposal = sessionInsight({ ...row, text, status: item.status === "committed" ? "running" : item.status });
            if (text && item.status === "idle") row.last = replySnapshot(row.proposal, row.stamp);
          }
          merge([row]);
        }).catch(end);
      }, end);
      setWatching(id || "*");
    } catch (err) { end(err); }
  }
  function mark(row, hidden = false, receipt) {
    if (hidden) setReconciliation(current => current?.group.sources.some(source => source.item.id === row.id) ? null : current);
    setRows(all => all.map(item => item.id === row.id && item.order <= row.order ?
      { ...item, hidden, seen: true, ...(receipt && { extractedFor: {
        ...taskChoice(receipt), projectId: receipt.projectId, workspaceId: receipt.workspaceId } }) } : item));
  }
  // The opt-in travels only to the local Mini App service. No raw id in board
  // state, task changes, model prompts, MCP, exports or sync.
  const [saved, setSaved] = React.useState([]);
  const [checking, setChecking] = React.useState(false);
  const [retryClear, setRetryClear] = React.useState(false);
  const canFollow = !!(active && !expired && boardId && host.standalone && source?.follow);
  const target = link => {
    const task = state.owner.unique({ key: link.key, id: link.sessionId });
    return task && !task.archived && task.status !== "done" && sameTaskChoice(link, task) &&
      link.expiresAt > Date.now() ? task : null;
  };
  const following = canFollow ? saved.flatMap(link => {
    const task = target(link);
    return task ? [{ ...link, number: captureLinks(task).findIndex(item => item.key === link.key) + 1 }] : [];
  }) : [];
  function cancelChecks() {
    state.followRun?.abort();
    state.followRun = null;
    setChecking(false);
  }
  async function changeFollow(action, sessionId, task) {
    if (!canFollow || state.blocked || state.source !== source || state.boardId !== boardId || state.epoch !== epoch) return false;
    cancelChecks();
    const revision = state.followRevision = (state.followRevision || 0) + 1;
    try {
      const links = await source.follow({ boardId, action, sessionId,
        ...(task && { ...taskChoice(task), updatedAt: task.updatedAt }) });
      if (revision !== state.followRevision || state.boardId !== boardId || state.source !== source) return false;
      setSaved(links);
      setNotice("");
      return true;
    } catch (err) {
      if (revision === state.followRevision) setNotice(err?.message === "session-follow-limit" ?
        t("最多自动补查 20 条会话，请先停用一条。") : t("未能确认自动补查设置，请重新打开看板核对。"));
      return false;
    }
  }
  function forget() {
    cancelChecks();
    const revision = state.followRevision = (state.followRevision || 0) + 1;
    setSaved([]);
    if (!source?.follow || !boardId || !state.tasks.some(task => task.captureKey)) return;
    state.blocked = true;
    source.follow({ boardId, action: "clear" }).then(() => {
      if (revision !== state.followRevision) return;
      state.blocked = false;
      setRetryClear(false);
    }).catch(() => {
      if (revision === state.followRevision) setRetryClear(true);
    });
  }
  async function checkSaved(manual = false) {
    if (!canFollow || state.blocked || state.followRun || state.source !== source || state.boardId !== boardId) return;
    const run = state.followRun = new AbortController();
    const at = state.epoch;
    const live = () => !run.signal.aborted && state.epoch === at && state.boardId === boardId && state.source === source;
    setChecking(true);
    try {
      const authorized = () => source.follow({ boardId, action: "list" },
        AbortSignal.any([run.signal, AbortSignal.timeout(5000)]));
      const links = await authorized();
      if (!live()) return;
      setSaved(links);
      // Never enumerate conversations. Even a stale or corrupt private file
      // cannot opt an unrelated chat into this batch. Check both sides of get.
      const batch = [];
      let skipped = 0;
      const currentGrant = (list, link) => list.some(item => item.key === link.key &&
        item.expiresAt === link.expiresAt && sameTaskChoice(link, item));
      for (const link of links) {
        if (!live()) return;
        if (link !== links[0] && !currentGrant(await authorized(), link)) continue;
        const task = target(link);
        if (!task || await captureFingerprint(link.sessionId) !== link.key || !live() || target(link) !== task) continue;
        const order = ++state.order;
        try {
          const value = await inboxRequest(signal => source.read(link.sessionId, signal), run.signal);
          if (!live()) return;
          const current = target(link);
          if (!current || current.updatedAt !== task.updatedAt || value?.id !== link.sessionId ||
              value.status !== "idle" || !value.text || !Number.isSafeInteger(value.updatedAt) || !value.updatedAt) {
            skipped++;
            continue;
          }
          const stamp = sessionWatermark(current, { key: link.key });
          if (!stamp || value.updatedAt <= stamp) continue;
          const row = await meta(value);
          const insight = sessionInsight(value);
          batch.push({ ...row, order, proposal: insight, last: replySnapshot(insight, row.stamp),
            followed: link, revision: current.updatedAt });
        } catch (err) {
          if (!live()) return;
          if (denied(err)) return;
          skipped++;
          if (err?.code === "TIMEOUT") break;
        }
      }
      if (!live()) return;
      let count = 0;
      if (batch.length) {
        // A different window can withdraw consent while a get is waiting.
        const grants = await authorized();
        if (!live()) return;
        setSaved(grants);
        const updates = batch.filter(row => currentGrant(grants, row.followed) &&
          target(row.followed)?.updatedAt === row.revision);
        count = updates.length;
        if (count) merge(updates);
      }
      if (skipped) setNotice(t("部分会话暂时无法核对，稍后可重新补查。"));
      else if (manual) setNotice(t("已核对 {0} 个关联会话 · {1} 个有更新", [links.length, count]));
    } catch (err) {
      if (live() && !denied(err)) {
        setRetryClear(true);
        state.blocked = true;
        setNotice(t("未能确认自动补查设置，请重新打开看板核对。"));
      }
    } finally {
      if (state.followRun === run) cancelChecks();
    }
  }
  React.useLayoutEffect(() => {
    setSaved([]);
    state.blocked = false;
    setRetryClear(false);
    if (!canFollow) return;
    // No startup read without a saved opt-in. Recheck on return from a
    // hidden Mini App tab as well as on a fresh page or service restart.
    const resume = () => { if (document.visibilityState === "visible" && state.tasks.some(task => task.captureKey)) checkSaved(); };
    resume();
    document.addEventListener("visibilitychange", resume);
    return () => {
      state.followRevision = (state.followRevision || 0) + 1;
      cancelChecks();
      document.removeEventListener("visibilitychange", resume);
    };
  }, [boardId, source, canFollow, handoffBoard?.storage?.instanceId]);
  const items = rows.filter(row => !row.followed || following.some(link => link.key === row.key &&
    sameTaskChoice(link, row.followed) && link.expiresAt === row.followed.expiresAt)).map(row => {
    const task = owner(row), shared = owner.shared(row);
    const eligible = task && !task.archived && task.status !== "done";
    const unread = !row.seen && !row.hidden && (shared ? shared.some(item => row.stamp > sessionWatermark(item, row)) :
      !task || (eligible && (row.event || row.stamp > sessionWatermark(task, row))));
    return { ...row, task, shared, unread, catchup: !!(eligible || shared) && !row.seen && (check?.ids.has(row.id) || (check && unread)) };
  });
  const tracking = watching === "*" ? t("正在自动发现") : watching ?
    t("跟踪中 · {0}", [items.find(item => item.id === watching)?.title || t("未命名会话")]) : "";
  // A host listener can revoke a grant before React rerenders the list.
  // Check the current generation, owner and exact extracted reply at send time.
  const epoch = state.epoch;
  // The button describes a frozen list. Stop at the first invalidation.
  // Never replace a missing row with a different chat or publish a partial read.
  const readLinked = async (items, signal) => {
    if (!check || items.length < 2 || items.length > 10 || new Set(items.map(item => item.id)).size !== items.length ||
        items.some(item => item.task !== items[0].task || !item.catchup || !check.ids.has(item.id) || item.order !== check.order)) return;
    const allowed = () => !signal.aborted && active && !expired && state.source === source &&
      state.epoch === epoch && boardId && state.boardId === boardId && items.every(item => {
        const current = state.rows.find(row => row.id === item.id);
        const task = current && state.owner.unique(current);
        return current && !current.hidden && !current.event && !current.seen && current.order === item.order && current.stamp === item.stamp &&
          current.key === item.key && sameTaskChoice(item.task, task) && item.task.updatedAt === task.updatedAt &&
          task.projectId === item.task.projectId && task.workspaceId === item.task.workspaceId;
      });
    const entries = [];
    for (const item of items) {
      if (!allowed()) break;
      const fresh = await read(item.id, signal, true);
      if (!fresh) return;
      if (fresh.stamp !== item.stamp || fresh.key !== item.key || !fresh.last || fresh.title !== item.title ||
          fresh.workspaceTitle !== item.workspaceTitle || (item.version && item.version !== fresh.version) ||
          (fresh.status !== "idle" && fresh.status !== "completed") || (!fresh.key && !fresh.version)) break;
      entries.push(fresh);
    }
    if (entries.length !== items.length || !allowed()) {
      if (!signal.aborted && state.epoch === epoch) {
        setCheck(null);
        setNotice(t("会话已变化，请重新补查。"));
      }
      return;
    }
    merge(entries);
    return entries.map(entry => ({ ...entry, task: items[0].task }));
  };
  const canReconcile = sources => active && !expired && state.source === source && state.epoch === epoch &&
    sources.every(({ item }) => {
      const current = state.rows.find(row => row.id === item.id);
      return current && !current.hidden && current.order === item.order && current.key === item.key &&
        current.stamp === item.stamp && current.version === item.version && current.proposal === item.proposal &&
        sameTaskChoice(item.task, state.owner(current)) && item.task.updatedAt === state.owner(current).updatedAt;
    });
  const canUseWait = sources => state.boardId === boardId && canReconcile(sources) &&
    sources.every(({ item }) => !item.waitReply || sameTaskChoice(item.task, state.owner.unique(item)));
  const canUseReply = (item, selected) => {
    if (!active || expired || state.source !== source || state.boardId !== boardId || state.epoch !== epoch) return false;
    const row = state.rows.find(row => row.id === item.id);
    if (!row || row.hidden || row.event || row.order !== item.order || !row.selected || row.proposal !== item.proposal) return false;
    const owner = state.owner(row);
    return item.task ? sameTaskChoice(owner, selected) : !owner && !state.owner.shared(row);
  };
  return { canFollow, following, checking, retryClear, changeFollow, checkSaved, forget,
    items, tracking, check, linked, reconciliation, setReconciliation, canReconcile, canUseReply, canUseWait, count: items.filter(item => item.unread).length, listed, watching, notice,
    pause, watch, list, read, readLinked, uniqueOwner: owner.unique, mark, reset, denied, review, setReview };
}
