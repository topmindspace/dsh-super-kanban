import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { verifyNpmTrust } from "../scripts/verify-npm-trust.mjs";

const binding = {
  id: "private-fixture-id",
  type: "github",
  repository: "topmindspace/dsh-super-kanban",
  file: "release.yml",
  permissions: ["createPackage", "createStagedPackage"],
};
const single = JSON.stringify(binding, null, 2);

test("accept one flattened npm trust list entry, with or without the optional id", () => {
  assert.doesNotThrow(() => verifyNpmTrust(`\n${single}\n`));
  assert.doesNotThrow(() => verifyNpmTrust(JSON.stringify([{ ...binding, id: undefined }])));
});

test("direct publishing is required and staging is optional in either order", () => {
  for (const permissions of [["createPackage"], ["createPackage", "createStagedPackage"],
    ["createStagedPackage", "createPackage"]]) {
    assert.doesNotThrow(() => verifyNpmTrust(JSON.stringify({ ...binding, permissions })));
  }
});

test("reject missing, malformed, concatenated and multiple npm trust entries", () => {
  for (const input of ["", "   ", "null", "[]", "{}", "[null]", "[[]]", "error", single + "\n" + single,
    JSON.stringify([binding, { ...binding, type: "gitlab" }])]) {
    assert.throws(() => verifyNpmTrust(input));
  }
});

test("reject changed GitHub claims, environment bindings, missing or unexpected permissions", () => {
  for (const field of ["type", "repository", "file", "permissions"]) {
    assert.throws(() => verifyNpmTrust(JSON.stringify({ ...binding, [field]: undefined })));
  }
  for (const patch of [
    { type: "gitlab" }, { repository: "fork/dsh-super-kanban" }, { file: ".github/workflows/release.yml" },
    { environment: "npm-production" }, { environment: "" }, { environment: null },
    { permissions: [] }, { permissions: "createPackage" }, { permissions: ["createStagedPackage"] },
    { permissions: ["createPackage", "createPackage"] }, { permissions: ["createPackage", "other"] },
    { permissions: ["createPackage", "createStagedPackage", "createStagedPackage"] },
    { permissions: ["createPackage", "createStagedPackage", "other"] },
    { expired: true }, { status: "expired" }, { expiresAt: "2000-01-01T00:00:00Z" },
    { claims: { environment: "somewhere-else" } },
  ]) assert.throws(() => verifyNpmTrust(JSON.stringify({ ...binding, ...patch })));
});

test("stdin CLI distinguishes field matching from activation and does not echo sensitive input", () => {
  const script = fileURLToPath(new URL("../scripts/verify-npm-trust.mjs", import.meta.url));
  const check = input => spawnSync(process.execPath, [script], { input, encoding: "utf8" });
  const ok = check(single);
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /direct publish/i);
  assert.match(ok.stdout, /activation and expiry are not verified/i);
  assert.doesNotMatch(ok.stdout + ok.stderr, /private-fixture/);

  for (const input of ["", "private-fixture-invalid-json", single.replace("release.yml", "private-fixture.yml")]) {
    const failed = check(input);
    assert.equal(failed.status, 1);
    assert.equal(failed.stdout, "");
    assert.match(failed.stderr, /npm trust/i);
    assert.doesNotMatch(failed.stderr, /private-fixture/);
  }
});
