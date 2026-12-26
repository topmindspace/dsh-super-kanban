import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { assertReceivedTasks, assertReleaseVersion, assertUpgrade, miniEnvironment } from "../scripts/dsh-test-host.mjs";

test("upgrade rehearsals reject equal, reversed and malformed versions", () => {
  assertUpgrade("0.2.0-beta.9", "0.2.0-beta.10");
  assertUpgrade("0.2.0-beta.10", "0.2.0");
  assert.throws(() => assertUpgrade("0.2.0", "0.2.0-beta.10"));
  assert.throws(() => assertUpgrade("1.0.0", "1.0.0+rebuilt"));
  assert.throws(() => assertUpgrade("1.0.1", "1.0.0"));
  for (const invalid of [null, ["1.2.3"], "v1.2.3", "1.0", "1.0.0-"]) assert.throws(() => assertReleaseVersion(invalid));
});

test("a marker must reach the receiver once with its identity and content", () => {
  const marker = { id: "unique", title: "Written on other board", notes: "After transfer" };
  assertReceivedTasks({ tasks: [{ ...marker }] }, [marker]);
  for (const tasks of [[], [marker, marker], [{ ...marker, id: "other" }], [{ ...marker, title: "Changed" }],
    [{ ...marker, notes: "Before transfer" }]]) {
    assert.throws(() => assertReceivedTasks({ tasks }, [marker]));
  }
});

test("the Mini App environment drops inherited source roots and arbitrary host variables", () => {
  const env = miniEnvironment("fixture", { HOME: "profile", USERPROFILE: "profile", DSH_HOME: "profile",
    XDG_DATA_HOME: "profile", CODEX_HOME: "profile", MINIMAX_DATA_DIR: "profile", CLAUDE_CONFIG_DIR: "profile",
    APPDATA: "profile", HOST_ONLY: "profile", PATH: "commands", SystemRoot: "system" });
  assert.ok(!Object.values(env).includes("profile"));
  assert.equal(env.PATH, "commands");
  assert.equal(env.DSH_HOME, join("fixture", "dsh"));
  for (const key of ["HOME", "USERPROFILE", "CFFIXED_USER_HOME", "TMPDIR", "TMP", "TEMP"]) {
    assert.equal(env[key], "fixture");
  }
});
