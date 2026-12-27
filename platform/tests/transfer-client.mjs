import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

export function connect({ prefix, headers }) {
  async function post(route, payload, { extra, expected = 200, download = false, poll = false } = {}) {
    const result = await fetch(prefix + "/" + route, { method: "POST", redirect: "error",
      headers: { ...headers, "content-type": "application/json", ...extra },
      body: extra ? payload : JSON.stringify(payload), duplex: "half", signal: AbortSignal.timeout(300000) });
    // A peer can briefly hold the relay lease while publishing its packet.
    // Only the background receipt check may defer a read to the next poll.
    if (poll && route === "paired-sync" && payload.op === "read" && result.status === 503) {
      const failure = await result.json();
      if (failure?.ok === false && failure.error === "storage-busy") return null;
    }
    assert.equal(result.status, expected, (payload.op || route) + " HTTP " + result.status);
    if (download) return result;
    const response = await result.json();
    assert.equal(response.ok, expected === 200, route + " response");
    return response;
  }
  const cmd = async (op, payload) => (await post("command", {op, payload})).data;
  const files = data => post("delivery-files", data);
  const state = async () => {
    const result = await fetch(prefix + "/export", { headers, redirect: "error", signal: AbortSignal.timeout(15000) });
    assert.equal(result.status, 200);
    return (await result.json()).state;
  };
  return { post, cmd, files, state };
}

export async function waitForCards(receiver, length) {
  const start = performance.now();
  while (performance.now() - start < 120_000) {
    const reply = await receiver.post("paired-sync", { op: "read" }, { poll: true });
    if (reply !== null) {
      const status = reply.data;
      assert.equal(status.state, "active");
      assert.ok(!status.issue || status.issue === "busy", "Background transfer failed");
      assert.ok(!status.pending?.count, "Unexpected review required");
      if (!status.pending && (await receiver.state()).tasks.length === length) return;
    }
    await delay(500);
  }
  assert.fail("No background receipt after two minutes");
}
