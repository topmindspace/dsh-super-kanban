import { json } from "./http.mjs";

/**
 * Manage SSE clients with heartbeat keep-alive, backpressure eviction and
 * throttled scan progress broadcasts.
 */
export function createSseHub({
  getScanState,
  getTaskCount,
  maxClients = 32,
  heartbeatMs = 25_000,
  maxBufferBytes = 1024 * 1024,
}) {
  const sseClients = new Set();
  let lastScanBroadcast = 0;
  let scanBroadcastTimer = null;

  function removeClient(client, stalled = false) {
    if (!sseClients.has(client)) return;
    sseClients.delete(client);
    clearInterval(client.heartbeat);
    try {
      // Ending a blocked Node response only queues an EOF behind the data.
      // Abort that transport when possible; old DSH adapters can only end it.
      if (stalled && typeof client.res.destroy === "function") client.res.destroy();
      else client.res.end();
    } catch {
      /* response already closed */
    }
  }

  function writeFrame(client, payload) {
    if (!sseClients.has(client)) return false;
    const { res } = client;
    // Apply one policy to initial frames, broadcasts and heartbeats. In
    // particular a slow first write must not retain a subscriber until a ping.
    const buffered = () => (Number(res.writableLength) || 0) > maxBufferBytes;
    if (res.writableEnded || res.destroyed) {
      removeClient(client);
      return false;
    }
    try {
      if (!buffered() && res.write(payload) !== false && !buffered() && sseClients.has(client)) return true;
    } catch { /* a closed/failed transport no longer owns a subscriber */ }
    removeClient(client, true);
    return false;
  }

  const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

  function broadcast(event, data) {
    if (sseClients.size === 0) return;
    const payload = frame(event, data);
    for (const client of [...sseClients]) writeFrame(client, payload);
  }

  function emitChanged(reason, tasksChanged = 0) {
    broadcast("changed", { reason, tasksChanged });
  }

  function broadcastScan(force = false) {
    if (sseClients.size === 0) return;
    const now = Date.now();
    const send = () => {
      lastScanBroadcast = Date.now();
      broadcast("scan", getScanState());
    };
    if (force || now - lastScanBroadcast > 450) {
      if (scanBroadcastTimer) {
        clearTimeout(scanBroadcastTimer);
        scanBroadcastTimer = null;
      }
      send();
      return;
    }
    if (!scanBroadcastTimer) {
      scanBroadcastTimer = setTimeout(() => {
        scanBroadcastTimer = null;
        send();
      }, Math.max(50, 450 - (now - lastScanBroadcast)));
    }
  }

  function handleSse(req, res) {
    if (sseClients.size >= maxClients) {
      // Bound host memory: every open tab holds a socket + timer.
      json(res, 429, { ok: false, error: "too-many-clients", message: "too many event streams" });
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Content-Type-Options": "nosniff",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    if (typeof res.flushHeaders === "function") res.flushHeaders();
    const client = { res, heartbeat: null };
    client.heartbeat = setInterval(() => writeFrame(client, ": ping\n\n"), heartbeatMs);
    if (typeof client.heartbeat.unref === "function") client.heartbeat.unref();
    sseClients.add(client);
    const cleanup = () => removeClient(client);
    // 'close' is the normal path; 'error' must be handled too, otherwise a
    // socket error surfaces as an unhandled EventEmitter error and can take the
    // host process down.
    req.on("close", cleanup);
    req.on("error", cleanup);
    res.on("close", cleanup);
    res.on("error", cleanup);
    try {
      if (writeFrame(client, frame("scan", getScanState()))) {
        writeFrame(client, frame("changed", { reason: "init", tasksChanged: getTaskCount() }));
      }
    } catch {
      removeClient(client);
    }
  }

  function closeAll() {
    if (scanBroadcastTimer) clearTimeout(scanBroadcastTimer);
    scanBroadcastTimer = null;
    for (const client of [...sseClients]) removeClient(client);
  }

  return { broadcast, emitChanged, broadcastScan, handleSse, closeAll };
}
