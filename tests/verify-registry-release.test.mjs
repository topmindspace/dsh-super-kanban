import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { verifyPublicArtifact, waitForPublicArtifact, verifyReleaseChannel } from "../scripts/verify-registry-release.mjs";

const bytes = Buffer.from("reviewed release bytes");
const commit = "a".repeat(40);
const pack = { name: "dsh-super-kanban", version: "1.2.3", size: bytes.length,
  integrity: "sha512-" + createHash("sha512").update(bytes).digest("base64") };
const meta = { name: pack.name, version: pack.version, gitHead: commit, dist: {
  integrity: pack.integrity, tarball: "https://registry.npmjs.org/dsh-super-kanban/-/dsh-super-kanban-1.2.3.tgz" } };

test("stable releases must reach latest, prereleases must reach next without replacing latest", async () => {
  const pre = { ...pack, version: "1.2.4-rc.1" };
  const current = { latest: pack.version, next: pre.version };
  const tags = value => async (url, opts) => {
    assert.equal(url, "https://registry.npmjs.org/-/package/dsh-super-kanban/dist-tags");
    assert.equal(opts.redirect, "error");
    assert.equal(opts.headers, undefined);
    return Response.json(value);
  };
  for (const pkg of [pack, pre]) await verifyReleaseChannel(pkg, tags(current));
  const skip = async () => {};
  for (const [pkg, actual] of [[pack, {latest: "1.2.2"}], [pre, {latest: pre.version, next: pre.version}],
    [pre, {latest: pack.version}], [pre, {next: pre.version}], [pack, {}]]) {
    await assert.rejects(verifyReleaseChannel(pkg, tags(actual), skip), /dist-tag/);
  }
  let count = 0;
  await verifyReleaseChannel(pack, async () => ++count === 1 ? Response.json({ latest: "1.2.2" }) : Response.json(current), skip);
  assert.equal(count, 2);
  await assert.rejects(verifyReleaseChannel(pack, async () => new Response(null, { status: 403 }), skip), /HTTP 403/);
});

function fixture(first, second) {
  const urls = [];
  const request = async (url, opts) => {
    assert.equal(opts.redirect, "error");
    assert.equal(opts.headers, undefined); // never attach credentials to public checks
    urls.push(url);
    const response = urls.length === 1 ? first : second;
    assert.ok(response, "unexpected additional network request");
    return response;
  };
  return { urls, request };
}

test("public release identity, reviewed archive length and actual bytes must all match", async () => {
  const f = fixture(Response.json(meta), new Response(bytes));
  assert.equal(await verifyPublicArtifact(pack, commit, f.request), "verified");
  assert.deepEqual(f.urls, ["https://registry.npmjs.org/dsh-super-kanban/1.2.3", meta.dist.tarball]);
  for (const wrong of [Buffer.alloc(bytes.length), bytes.subarray(1), Buffer.concat([bytes, Buffer.from("x")])]) {
    await assert.rejects(verifyPublicArtifact(pack, commit, fixture(Response.json(meta), new Response(wrong)).request), /tarball/);
  }
});

test("only a definite public-registry 404 permits a first publish", async () => {
  assert.equal(await verifyPublicArtifact(pack, commit, fixture(new Response(null, {status: 404})).request), "absent");
  for (const status of [301, 403, 429, 503]) {
    await assert.rejects(verifyPublicArtifact(pack, commit, fixture(new Response(null, {status})).request), /metadata returned HTTP/);
  }
  await assert.rejects(verifyPublicArtifact(pack, commit, async () => { throw new Error("offline"); }), /offline/);
  await assert.rejects(verifyPublicArtifact(pack, commit, fixture(Response.json(meta), new Response(null, {status: 404})).request), /tarball returned HTTP 404/);
});

test("metadata disagreement is not absence, and an unreviewed archive URL is never fetched", async () => {
  for (const change of [{name: "other"}, {version: "2.0.0"}, {gitHead: "b".repeat(40)},
    {dist: {...meta.dist, integrity: "different"}}, {dist: {...meta.dist, tarball: "https://example.invalid/artifact.tgz"}}]) {
    const f = fixture(Response.json({...meta, ...change}));
    await assert.rejects(verifyPublicArtifact(pack, commit, f.request), /differs from the tagged package/);
    assert.equal(f.urls.length, 1);
  }
  await assert.rejects(verifyPublicArtifact({...pack, size: 0}, commit, fixture().request), /Invalid expected/);
});

test("post-publish waits through registry propagation and a delayed archive, then verifies actual bytes", async () => {
  const missing = () => new Response(null, { status: 404 });
  const replies = [missing(), missing(), missing(), missing(), missing(), missing(),
    new Response(null, { status: 503 }), Response.json(meta), missing(), Response.json(meta), new Response(bytes)];
  let elapsed = 0;
  assert.equal(await waitForPublicArtifact(pack, commit, async () => replies.shift(), ms => { elapsed += ms; }), "verified");
  assert.ok(elapsed > 31000);
  assert.equal(replies.length, 0);
});

test("post-publish tolerates consecutive five-minute cached 404s for metadata and the tarball", async () => {
  let elapsed = 0, archiveAt;
  const request = async url => {
    const missing = () => new Response(null, { status: 404, headers: { "cache-control": "public, max-age=300" } });
    if (url !== meta.dist.tarball) return elapsed < 300000 ? missing() : Response.json(meta);
    archiveAt ??= elapsed;
    return elapsed - archiveAt < 300000 ? missing() : new Response(bytes);
  };
  const result = await waitForPublicArtifact(pack, commit, request, delay => { elapsed += delay; });
  assert.equal(result, "verified");
  assert.ok(elapsed >= 600000 && elapsed < 660000);
});

test("slow responses still allow all eleven original probes before the cutoff", async () => {
  let elapsed = 0, attempts = 0;
  const request = async url => {
    elapsed += 29_000;
    if (url !== meta.dist.tarball) return Response.json(meta);
    return ++attempts === 11 ? new Response(bytes) : new Response(null, { status: 503 });
  };
  const status = await waitForPublicArtifact(pack, commit, request, ms => { elapsed += ms; }, () => elapsed);
  assert.equal(status, "verified");
  assert.equal(elapsed, 819_000);
});

test("slow metadata and archive responses count against the post-publish time budget", async () => {
  let elapsed = 0;
  const request = async url => {
    elapsed += 29_000;
    return url === meta.dist.tarball ? new Response(null, { status: 503 }) : Response.json(meta);
  };
  await assert.rejects(waitForPublicArtifact(pack, commit, request, ms => { elapsed += ms; }, () => elapsed), /do not retag/);
  assert.ok(elapsed >= 780_000 && elapsed <= 900_000);
});

test("post-publish waits are bounded and never retry identity or content mismatches", async () => {
  let elapsed = 0;
  await assert.rejects(waitForPublicArtifact(pack, commit, async () => new Response(null, { status: 404 }),
    ms => { elapsed += ms; }), /do not retag/);
  assert.equal(elapsed, 601000);
  const unexpected = () => assert.fail("unexpected retry");
  for (const f of [fixture(Response.json({ ...meta, gitHead: "b".repeat(40) })),
    fixture(Response.json(meta), new Response(Buffer.alloc(bytes.length))), fixture(new Response(null, { status: 403 }))]) {
    await assert.rejects(waitForPublicArtifact(pack, commit, f.request, unexpected), /tagged package|HTTP 403/);
  }
});
