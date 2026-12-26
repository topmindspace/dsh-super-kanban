import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkReleaseCandidate } from "../scripts/release.mjs";

const repository = "topmindspace/dsh-super-kanban";
const version = "1.2.3-rc.4";

function context(version) {
  const ref = "refs/tags/v" + version;
  return {
    GITHUB_REPOSITORY: repository, GITHUB_REPOSITORY_ID: "1445998344",
    GITHUB_REPOSITORY_OWNER: "topmindspace", GITHUB_REPOSITORY_OWNER_ID: "11499866",
    GITHUB_ACTOR: "topmindspace", GITHUB_ACTOR_ID: "11499866", GITHUB_TRIGGERING_ACTOR: "topmindspace",
    GITHUB_EVENT_NAME: "push", GITHUB_SHA: "ab".repeat(20), GITHUB_REF_TYPE: "tag",
    GITHUB_REF: ref, GITHUB_REF_NAME: "v" + version,
    GITHUB_WORKFLOW_REF: repository + "/.github/workflows/release.yml@" + ref,
  };
}

test("only owner pushes and owner reruns of the tagged release workflow qualify", () => {
  for (const candidate of ["0.0.0", "10.21.1", version, "2.1.0-beta-x.0"]) {
    for (const attempt of ["1", "2"]) {
      checkReleaseCandidate(candidate, { ...context(candidate), GITHUB_RUN_ATTEMPT: attempt });
    }
  }
  const valid = context(version);
  for (const key of Object.keys(valid)) {
    assert.throws(() => checkReleaseCandidate(version, { ...valid, [key]: undefined }), /release/, key);
  }
  for (const change of [
    { GITHUB_REPOSITORY: "fork/dsh-super-kanban" }, { GITHUB_REPOSITORY_ID: "42" },
    { GITHUB_REPOSITORY_OWNER: "other" }, { GITHUB_REPOSITORY_OWNER_ID: "42" },
    { GITHUB_ACTOR: "other" }, { GITHUB_ACTOR_ID: "42" }, { GITHUB_TRIGGERING_ACTOR: "other" },
    { GITHUB_EVENT_NAME: "workflow_dispatch" }, { GITHUB_REF_TYPE: "branch" },
    { GITHUB_REF: "refs/heads/v" + version }, { GITHUB_REF_NAME: "v9.1.0" },
    { GITHUB_SHA: "0".repeat(40) }, { GITHUB_SHA: "abc" }, { GITHUB_SHA: "z".repeat(40) }, { GITHUB_SHA: [valid.GITHUB_SHA] },
    { GITHUB_WORKFLOW_REF: valid.GITHUB_WORKFLOW_REF.replace("release.yml", "other.yml") },
    { GITHUB_WORKFLOW_REF: valid.GITHUB_WORKFLOW_REF.replace(valid.GITHUB_REF, "refs/heads/main") },
  ]) {
    assert.throws(() => checkReleaseCandidate(version, { ...valid, ...change }), /release/);
  }
});

test("invalid package versions cannot be used even when every tag reference agrees", () => {
  for (const invalid of ["", null, ["1.2.3"], "1.2", "01.0.0", "1.2.3-01", "1.2.3-a..b", "1.2.3+build.2", "v1.2.3", "1.2.3\n", "1.2.3/extra"]) {
    assert.throws(() => checkReleaseCandidate(invalid, context(invalid)), /version/);
  }
});

test("release candidate CLI verifies the selected checkout offline and rejects unknown or conflicting flags", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "release-candidate-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const script = fileURLToPath(new URL("../scripts/release.mjs", import.meta.url));
  const offline = "globalThis.fetch=()=>{throw new Error('unexpected network request')}";
  const invoke = (...args) => spawnSync(process.execPath, ["--import", "data:text/javascript," + encodeURIComponent(offline),
    script, ...args, "--root=" + root], { encoding: "utf8", env: { ...process.env, ...context(version) } });

  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version }));
  const valid = invoke("--verify-candidate");
  assert.equal(valid.status, 0, valid.stderr);
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "1.2.3" }));
  assert.equal(invoke("--verify-candidate").status, 1);
  for (const flag of ["--verify-environment", "--verify-approval", "--unknown"]) {
    assert.equal(invoke(flag).status, 2);
  }
  assert.equal(invoke("--verify-candidate", "--verify-pin").status, 2);
  assert.equal(invoke("--dry-run", "--verify-candidate").status, 2);
});
