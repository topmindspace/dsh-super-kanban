import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { verifyPublicArtifact } from "../scripts/verify-registry-release.mjs";

const bytes = Buffer.from("reviewed release bytes");
const commit = "a".repeat(40);
const pack = { name: "dsh-super-kanban", version: "1.2.3", size: bytes.length,
  integrity: "sha512-" + createHash("sha512").update(bytes).digest("base64") };
const meta = { name: pack.name, version: pack.version, gitHead: commit, dist: {
  integrity: pack.integrity, tarball: "https://registry.npmjs.org/dsh-super-kanban/-/dsh-super-kanban-1.2.3.tgz" } };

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
