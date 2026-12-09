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

  function removeClient(client) {
    if (!sseClients.has(client)) return;
    sseClients.delete(client);
    clearInterval(client.heartbeat);
    try {
      client.res.end();
    } catch {
      /* response already closed */
    }
  }

  function broadcast(event, data) {
    if (sseClients.size === 0) return;
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of [...sseClients]) {
      // A client that half-closed without firing 'close' yet is dropped instead
      // of accumulating buffered payloads in memory.
      if (client.res.writableEnded || client.res.destroyed) {
        removeClient(client);
        continue;
      }
      // Backpressure: a tab that stopped reading but kept the socket open would
      // make Node buffer event payloads without bound. Drop it when >1MB is
      // already queued (a write that reports back-pressure on an unread socket
      // is also dropped); EventSource reconnects automatically.
      if ((Number(client.res.writableLength) || 0) > maxBufferBytes) {
        removeClient(client);
        continue;
      }
      try {
        const accepted = client.res.write(payload);
        if (accepted === false || (Number(client.res.writableLength) || 0) > maxBufferBytes) {
          removeClient(client);
        }
      } catch {
        removeClient(client);
      }
    }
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
    client.heartbeat = setInterval(() => {
      try {
        // Same backpressure rule as broadcast(): never queue heartbeats for a tab
        // that stopped reading.
        const accepted = res.write(": ping\n\n");
        if (accepted === false || (Number(res.writableLength) || 0) > maxBufferBytes) {
          removeClient(client);
        }
      } catch {
        removeClient(client);
      }
    }, heartbeatMs);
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
      res.write(`event: scan\ndata: ${JSON.stringify(getScanState())}\n\n`);
      res.write(`event: changed\ndata: ${JSON.stringify({ reason: "init", tasksChanged: getTaskCount() })}\n\n`);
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
