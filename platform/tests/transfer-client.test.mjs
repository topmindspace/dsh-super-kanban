import test from "node:test";
import assert from "node:assert/strict";
import { connect, waitForCards } from "./transfer-client.mjs";

const busy = { ok: false, error: "storage-busy" };
const client = () => connect({ prefix: "http://127.0.0.1/fixture", headers: {} });

test("a busy relay can recover on the next status poll without another transfer", async t => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push([url.split("/").at(-1), init.body && JSON.parse(init.body).op]);
    if (requests.length === 1) return Response.json(busy, { status: 503 });
    if (url.endsWith("/export")) return Response.json({ state: { tasks: [{}] } });
    return Response.json({ ok: true, data: { state: "active" } });
  });
  await waitForCards(client(), 1);
  assert.deepEqual(requests, [["paired-sync", "read"], ["paired-sync", "read"], ["export", undefined]]);
});

test("polling cannot hide other failures or replay a command, review or revision read", async t => {
  let reply = busy, status = 503, calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return Response.json(reply, { status });
  });
  const side = client();
  for (const op of ["read", "pause", "resolve"]) await assert.rejects(side.post("paired-sync", { op }), /HTTP 503/);
  reply = { ok: false, error: "storage-unavailable" };
  await assert.rejects(waitForCards(side, 1), /HTTP 503/);
  reply = busy;
  status = 409;
  await assert.rejects(waitForCards(side, 1), /HTTP 409/);
  status = 200;
  reply = { ok: true, data: { state: "active", pending: { count: 1 } } };
  await assert.rejects(waitForCards(side, 1), /Unexpected review/);
  assert.equal(calls, 6);
});

test("a busy relay cannot extend the two-minute receipt deadline", async t => {
  let elapsed = 0, calls = 0;
  t.mock.method(performance, "now", () => elapsed);
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    elapsed += 120_000;
    return Response.json(busy, { status: 503 });
  });
  await assert.rejects(waitForCards(client(), 1), /No background receipt after two minutes/);
  assert.equal(calls, 1);
});
