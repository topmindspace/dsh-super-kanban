import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const src = readFileSync(new URL("../client/board-page.js", import.meta.url), "utf8");
const { matcher, archives, inventory } = vm.runInNewContext(src + "\n;({ matcher:boardTaskMatcher, archives:recoverableArchives, inventory:boardTagInventory })", {
  taskTools: t => t.tools || ["dsh"], taskRunningLabel: t => t.running || "",
});
const defaults = { project: "", workspace: "", activity: "recent", query: "", tools: [], priority: "", tag: "", source: "",
  showArchived: false, running: false };
const sample = { id: "keep", title: "Handoff task", archived: true, priority: "P1", origin: "manual", creationSource: "manual", projectId: "p",
  workspaceId: "w", tools: ["test-source"], tags: ["handoff"], sessions: [{ id: "current" }], running: "yes" };
const search = (row, terms) => terms.every(s => row.title.toLowerCase().includes(s));
const ranges = ["recent", "history", "all"];

test("tag options count cards once, keep archived selections and index hidden tags in one pass", () => {
  let reads = 0;
  const tasks = Array.from({ length: 3000 }, (_, i) => ({
    archived: true, get tags() { reads++; return ["old-" + i, "shared"]; },
  }));
  tasks.push({ tags: ["single", "single", "single", "shared"] }, { tags: ["shared", "", "   "] }, {});
  const active = inventory(tasks, false);
  assert.deepEqual([...active.options], ["shared", "single"]);
  assert.deepEqual([...active.choices("old-2")], ["shared", "single", "old-2"]);
  assert.deepEqual([...active.choices("gone")], ["shared", "single"]);
  assert.deepEqual([...active.choices("shared")], ["shared", "single"]);
  for (let i = 0; i < 3000; i++) assert.ok(active.known.has("old-" + i));
  assert.equal(reads, 3000);
  const all = inventory(tasks, true);
  assert.equal(all.options.length, 3002);
  assert.equal(all.options[0], "shared");
  assert.equal(reads, 6000);
});

test("archive recovery shares every normal scope, source, search and session constraint", () => {
  const f = { ...defaults, query: "  haNdoFF   TASK ", priority: "P1", tag: "handoff", tools: ["test-source"],
    project: "p", workspace: "w", source: "manual", running: true };
  const candidates = [sample, ...[
    { projectId: "other" }, { workspaceId: "outside" }, { tools: ["dsh"] }, { tags: [] }, { priority: "P0" },
    { title: "only handoff" }, { origin: "auto", creationSource: "llm" }, { sessions: [] }, { running: "" }, { archived: false },
  ].map((change,i) => ({ ...sample, id: "other-" + i, ...change }))];
  const accept = matcher(f, "current", true, null, search);
  for (const mode of ["board", "list", "hierarchy"]) assert.equal(archives(candidates, accept, new Set(), f, 0, mode, "flat", ""), 1);
  const unassigned = matcher({ ...defaults, project: "__none" }, null, false, null, search);
  assert.equal(unassigned(sample), false); assert.ok(unassigned({ ...sample, projectId: "" }));
  assert.ok(matcher(f, "current", true, null, search)({ ...sample, sessions: [], primarySessionId: "current" }));
  assert.equal(archives(candidates, matcher(f, "current", true, new Set(["other-0"]), search), new Set(), f, 0, "list", "hierarchy", ""), 0);
});

test("never widens the date window or offers recovery in views that exclude archives", () => {
  const tasks = [sample, { ...sample, id: "old-1" }, { ...sample, id: "old-2" }];
  const old = new Set(["old-1","old-2"]);
  const count = (items, settings, more = {}) => archives(items, () => true, old, settings, more.visible || 0,
    more.mode || "board", more.group || "flat", more.preset || "");
  assert.deepEqual(ranges.map(activity => count(tasks, { ...defaults, activity })), [1,2,3]);
  assert.equal(count(tasks.slice(1), defaults), 0);
  assert.equal(count([], defaults), 0);
  assert.equal(count(tasks, { ...defaults, showArchived: true }), 0);
  assert.equal(count(tasks, defaults, { visible: 1 }), 0);
  for (const mode of ["attention","schedule","artifacts","timeline","maintenance","projects"]) assert.equal(count(tasks, defaults, { mode }), 0);
  for (const preset of ["open", "review","casual"]) assert.equal(count(tasks, defaults, { mode:"list", preset }), 0);
  assert.equal(count(tasks, defaults, { mode:"list", group:"schedule" }), 0);
  assert.equal(count(tasks, defaults, { mode:"list", group:"hierarchy" }), 1);
});

test("the recovery count does not rescan a populated board", () => {
  const disallow = () => { throw Error("unexpected fallback search"); };
  assert.equal(archives([sample], disallow, new Set(), defaults, 99, "board", "flat", ""), 0);
  assert.equal(archives([sample], disallow, new Set(), { ...defaults, showArchived:true }, 0, "board", "flat", ""), 0);
});

test("source filters classify original creation, not the latest reviewer or the presence of a link", () => {
  const match = (task, source) => matcher({ ...defaults, source }, null, false, null, search)({ ...sample, creationSource: undefined, ...task });
  const cases = [
    [{ origin: "manual", externalRefs: [{ tool: "opencode" }] }, null],
    [{ origin: "manual", creationSource: "local-tool" }, "ai"],
    [{ origin: "manual", history: [{ kind: "create", by: "source" }] }, "ai"],
    [{ origin: "auto+edited", ai: { engine: "llm" } }, "ai"],
    [{ origin: "manual", history: [{ kind: "create", by: "user" }], ai: { engine: "llm" } }, "manual"],
  ];
  for (const [task, type] of cases) {
    assert.ok(match(task, ""));
    for (const name of ["ai", "manual"]) assert.equal(match(task, name), type === name, JSON.stringify({ task, name }));
  }
});

test("hidden tags exclude matches even in archive recovery without hiding untagged cards", () => {
  const f = { ...defaults, hiddenTags: ["later", "handoff"] };
  const matches = matcher(f, null, false, null, search);
  assert.equal(matches(sample), false);
  assert.equal(matches({ ...sample, tags: ["other", "later"] }), false);
  assert.equal(matches({ ...sample, tags: undefined }), true);
  assert.equal(matches({ ...sample, tags: ["later today"] }), true);
  assert.equal(archives([sample], matches, new Set(), f, 0, "board"), 0);
  const selected = matcher({ ...f, tag: "work" }, null, false, null, search);
  assert.equal(selected({ ...sample, tags: ["work", "later"] }), false);
  assert.equal(selected({ ...sample, tags: ["work"] }), true);
  const peek = matcher({ ...f, onlyHidden: true }, null, false, null, search);
  assert.equal(peek(sample), true);
  assert.equal(peek({ ...sample, tags: ["later"] }), true);
  assert.equal(peek({ ...sample, tags: undefined }), false);
  assert.equal(archives([sample], peek, new Set(), f, 0, "board"), 1);
  assert.equal(matcher({ ...f, onlyHidden: true, project: "other" }, null, false, null, search)(sample), false);
  assert.equal(matcher({ ...defaults, onlyHidden: true }, null, false, null, search)(sample), true);
});
