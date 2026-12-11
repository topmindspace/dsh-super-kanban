import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readLocalIndex } from "../server/local-sources.mjs";

const stamp = Date.UTC(2026, 10, 15);
const id = crypto.randomUUID();
const first = path.resolve(os.tmpdir(), "synthetic-r37-project", "main");
const other = path.resolve(os.tmpdir(), "synthetic-r37-project-main");
const slug = p => p.replace(/[^a-zA-Z0-9]/g, "-");
function claude(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-recognition-"));
  t.after(() => fs.rmSync(home, {recursive:true, force:true}));
  const store = (folder, data) => {
    const dir = path.join(home, ".claude", "projects", folder);
    fs.mkdirSync(dir, {recursive:true});
    const file = path.join(dir, id + ".jsonl");
    fs.writeFileSync(file, data);
    fs.utimesSync(file, new Date(stamp), new Date(stamp));
  };
  const read = args => readLocalIndex({tool:"claude", ...args}, {home, env:{}, now:stamp});
  return {store, read};
}

test("a late cwd in the tail of a long Claude log cannot establish a different project's ownership", async t => {
  const {store, read} = claude(t);
  assert.equal(slug(first), slug(other));
  const line = info => JSON.stringify({sessionId:id, ...info});
  // The first cwd lies between the authorized prefix and the tail. After a cd
  // the tail shows another folder that happens to encode to the same index name.
  store(slug(first), [line({type:"progress", data:"a".repeat(4 * 1024 * 1024 + 128)}),
    line({cwd:first}), line({type:"progress", data:"b".repeat(70000)}),
    line({cwd:other, type:"custom-title", customTitle:"Title from the first project"})].join("\n"));
  assert.deepEqual((await read({directory:other, importSince:stamp-1, page:{filter:"new"}})).rows, []);
  assert.deepEqual((await read({directory:other, ids:[id]})).rows, []);
  assert.deepEqual(await read({directory:other, matchOnly:true}), {matched:false});
  assert.deepEqual((await read({matchDirectories:[first,other]})).directories, []);
  assert.deepEqual((await read({discover:true})).directories, []);
});

test("global Claude discovery does not advertise a folder that its exact-directory reader cannot use", async t => {
  const {store, read} = claude(t);
  const log = JSON.stringify({sessionId:id, cwd:first});
  store("stale-moved-index", log);
  assert.deepEqual(await read({directory:first, matchOnly:true}), {matched:false});
  assert.deepEqual((await read({directory:first})).rows, []);
  assert.deepEqual((await read({discover:true})).directories, []);
  store(slug(first), log);
  assert.deepEqual((await read({discover:true})).directories, [{directory:first, at:stamp}]);
  assert.deepEqual(await read({directory:first, matchOnly:true}), {matched:true});
});
