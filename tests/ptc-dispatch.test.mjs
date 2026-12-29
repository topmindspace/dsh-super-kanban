import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSessionSource, extractArtifacts, buildDigest } from "../server/sessions.mjs";

// DSH v4 supplies the sequence from the log offset. The native parent
// gets an arguments string, nested calls have JSON-normalized objects.
const root = { type: "tool/call", data: { name: "run_code", arguments: '{"code":"run()"}', callId: "run", turn: 1, step: 1 } };
const args = { file_path: "plan.md", content: "private-body-fixture" };
const sub = { name: "write", arguments: args, rootCallId: "run", parentCallId: "run", subCallId: "run:ptc:1" };
const start = (data = sub) => ({ type: "tool/ptc-dispatch-start", data });
const end = (data = sub) => ({ type: "tool/ptc-dispatch", data: { isError: false,
  content: [{ type: "text", text: "private-result-fixture" }], ...data } });
const finish = { type: "tool/result", data: { message: { source: { callId: "run" }, isError: false } } };
const move = data => ({ type: "workspace-root/change", data });
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-ptc-"));
  const source = createSessionSource({ dshHome: home });
  t.after(() => { source.close(); fs.rmSync(home, { force: true, recursive: true }); });
  const local = path.join(home, "local"), other = path.join(home, "other");
  for (const dir of [local, other]) {
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "plan.md"), "synthetic");
  }
  let counter = 0;
  const parse = events => {
    const id = "case-" + ++counter, dir = path.join(home, "sessions", "test", id);
    fs.mkdirSync(dir, { recursive: true });
    const createdAt = Date.now() - 60000;
    const items = [{ type: "session", id, cwd: local, createdAt, version: 4 },
      { type: "turn/start", data: { turn: 1 } }, ...events];
    fs.writeFileSync(path.join(dir, "session.v4.jsonl"), items.map((e, i) => JSON.stringify({ time: createdAt + i, ...e })).join("\n") + "\n");
    return source.loadParsed(source.discover().sessions.find(row => row.id === id));
  };
  return { parse, local, other, source };
}

test("nested writes require a successful dispatch, using the start root without publishing tool content", t => {
  const { parse, source, local, other } = fixture(t);
  const edit = { ...sub, name: "edit", subCallId: "opaque-child",
    arguments: { file_path: "plan.md", old_string: "a", new_string: "b" } };
  const log = parse([root, start(), move({ cwd: other }), end(), start(edit), end(edit), finish]);
  const files = extractArtifacts(log, { workspacePath: other });
  assert.deepEqual(files.map(row => row.absPath), [other, local].map(dir => path.join(dir, "plan.md")));
  assert.ok(files.every(row => row.kind === "modified"));
  assert.equal(source.findToolCall(log, sub.subCallId), null);
  const evidence = [buildDigest(log), source.collectEvidence(log), source.readApiEvents(log)];
  assert.doesNotMatch(JSON.stringify(evidence), /private-(body|result)-fixture/);
  const explicit = parse([root, start(), end(), finish,
    { type: "deliverables/presented", data: { files: [{ path: "plan.md", description: "final" }] } }]);
  assert.deepEqual(extractArtifacts(explicit).map(row => row.kind), ["deliverable"]);
});

test("a resumed PTC program ignores an old working-directory change but historical calls keep it", t => {
  const { parse, source, local, other } = fixture(t);
  const history = [
    { type: "working-directory/change", data: { cwd: other } },
    { type: "tool/call", data: { name: "bash", arguments: '{"command":"pwd"}', callId: "legacy" } },
    { type: "tool/result", data: { toolCallId: "legacy" } },
    { type: "turn/end", data: { turn: 1, reason: { kind: "completed" } } },
    { type: "turn/start", data: { turn: 2 } },
  ];
  const program = { ...root, data: { ...root.data, turn: 2 } };
  const pending = parse([...history, program, start()]);
  assert.equal(source.findToolCall(pending, "legacy").cwd, other);
  assert.equal(source.findToolCall(pending, "run").cwd, local);
  assert.equal(source.findToolCall(pending, sub.subCallId).cwd, local);
  for (const [events, directory] of [[[], local], [[move({ cwd: other })], other]]) {
    const target = path.join(directory, "plan.md");
    const settled = end({ ...sub, meta: { path: fs.realpathSync.native(target), operation: "update", diffs: [] } });
    const log = parse([...history, ...events, program, start(), settled, finish]);
    assert.deepEqual(extractArtifacts(log).map(row => row.absPath), [target]);
  }
});

test("a conflicting PTC mutation receipt cannot attribute a same-named local file", t => {
  const { parse, other } = fixture(t);
  for (const reportedPath of [path.join(other, "plan.md"), null]) {
    const settled = end({ ...sub, meta: { path: reportedPath, operation: "update", diffs: [] } });
    assert.deepEqual(extractArtifacts(parse([root, start(), settled, finish])), []);
  }
});

test("a legacy execution environment cannot supply a local preview or a same-path PTC artifact", t => {
  const { parse, source, local } = fixture(t);
  const remote = move({ cwd: local, environment: { id: "old-remote", cwd: local } });
  const settled = end({ ...sub, meta: { path: fs.realpathSync.native(path.join(local, "plan.md")) } });
  assert.equal(source.findToolCall(parse([remote, root, start()]), sub.subCallId), null);
  assert.deepEqual(extractArtifacts(parse([remote, root, start(), settled, finish])), []);
  assert.deepEqual(extractArtifacts(parse([remote, move({ cwd: local }), root, start(), settled, finish]))
    .map(row => row.absPath), [path.join(local, "plan.md")]);
});

test("nested calls fail closed for reused IDs, changed arguments, parent mismatch, error, partial and remote writes", t => {
  const { parse, local, other } = fixture(t);
  const remote = move({ cwd: local, host: { id: "other-host", cwd: local } });
  const sibling = { ...sub, subCallId: "run:ptc:2" };
  for (const [key, events] of Object.entries({
    incomplete: [root, start(), finish], missingStart: [root, end()], missingParent: [start(), end()],
    staleParent: [root, finish, start(), end()], failed: [root, start(), end({ ...sub, isError: true }), finish],
    unknown: [root, start(), end({ ...sub, isError: undefined })], error: [root, start(), end({ ...sub, error: { code: "failed" } })],
    wrongRoot: [root, start(), end({ ...sub, rootCallId: "another" })], wrongParent: [root, start(), end({ ...sub, parentCallId: "other" })],
    wrongId: [root, start(), end(sibling)], changed: [root, start(), end({ ...sub, arguments: { ...args, content: "different" } })],
    duplicateStart: [root, start(), start(), end()], duplicateEnd: [root, start(), end(), end()],
    crossTurn: [root, start(), { type: "turn/end", data: { reason: { kind: "completed" } } }, end()],
    remote: [remote, root, start(), move({ cwd: local }), end()], invalid: [root, move({ cwd: local, host: {} }), start(), end()],
    alias: [root, ...[start, end].map(fn => fn({ ...sub, arguments: { ...args, host: "other-host" } }))],
    alternateAlias: [root, ...[start, end].map(fn => fn({ ...sub, arguments: { ...args, hostId: "remote" } }))],
    callHost: [root, start({ ...sub, host: "remote" }), end()],
    resultHost: [root, start(), end({ ...sub, hostId: "remote" })],
    legacyHost: [root, { type: "working-directory/change", data: remote.data }, start(), end()],
    indirect: [root, ...[start, end].map(fn => fn({ ...sub, arguments: { ...args, file_path: "link/../plan.md" } }))],
    outside: [root, ...[start, end].map(fn => fn({ ...sub, arguments: { ...args, file_path: path.join(other, "plan.md") } }))],
    parentAlias: [{ ...root, data: { ...root.data, arguments: { host: "remote" } } }, start(), end()],
  })) assert.deepEqual(extractArtifacts(parse(events)), [], key);
});

test("only an outstanding correlated child can supply a separate approval preview", t => {
  const { parse, source, local } = fixture(t);
  const lookup = (...events) => source.findToolCall(parse(events), sub.subCallId);
  const pending = lookup(root, start());
  assert.equal(pending?.name, "write");
  assert.equal(pending.path, "plan.md");
  assert.equal(pending.cwd, local);
  assert.equal(pending.callId, sub.subCallId);
  for (const rows of [[start()], [root, start(), start()], [root, start(), finish], [root, start(), end()]]) {
    assert.equal(lookup(...rows), null);
  }
  assert.equal(source.findToolCall(parse([root, start()]), "run").name, "run_code");
  assert.equal(source.findToolCall(parse([root, start({ ...sub, subCallId: "run" })]), "run")?.name, "run_code");
});
