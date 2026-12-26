import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = name => readFileSync(new URL("../client/" + name + ".js", import.meta.url), "utf8");
const catalog = read("task-views");
const { confirm, tools } = vm.runInNewContext(
  catalog.slice(catalog.indexOf("function availableLocalTools("), catalog.indexOf("function taskTools(")) +
  read("project-match") + "\n({ confirm: confirmedProjectMatch, tools: availableLocalTools })"
);
const match = { scope: "project:one", directory: "/demo/a", tools: ["codex", "opencode"] };
const fresh = { ...match, token: "single-offer", tools: ["claude", ...match.tools] };

test("newly detected tools cannot join an already displayed quick link", () => {
  const result = confirm(match, fresh);
  assert.deepEqual(structuredClone(result), { token: fresh.token, tools: match.tools, autoRefresh: false });
  assert.notEqual(result.tools, match.tools);
  for (const delta of [{ scope: "project:two" }, { directory: "/demo/b" }, { token: "" },
    { tools: ["opencode"] }, { tools: [] }]) assert.equal(confirm(match, { ...fresh, ...delta }), null);
});

test("one-click offers never probe the native client or the shared MiniMax index", () => {
  for (const native of ["minimax", "dsh"]) {
    assert.equal(tools(native).length, 8);
    for (const id of ["pi", "grok"]) {
      assert.ok(tools(native).includes(id));
      assert.ok(!tools(native, true).includes(id));
    }
  }
  assert.equal(tools("dsh", true).length, 5);
  for (const key of ["dsh", "minimax", "other", "pi", "grok"]) {
    const offer = { ...match, tools: [key] };
    assert.equal(confirm(offer, { ...offer, token: fresh.token }), null);
  }
});
