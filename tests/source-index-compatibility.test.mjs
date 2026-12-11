import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readLocalIndex } from "../server/local-sources.mjs";

function fixture(t, tool) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-source-compat-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const now = Date.UTC(2026, 0, 8, 1, 0, 0, 750);
  return { home, now, read: q => readLocalIndex({ tool, ...q }, { home, env: {}, now }) };
}

for (const tool of ["opencode", "workbuddy"]) {
  test(tool + " orders mixed-unit metadata before paging and applies the exact intake boundary", async t => {
    const { home, now, read } = fixture(t, tool);
    const directory = path.join(home, "work"), elsewhere = directory + "-other";
    const file = tool === "opencode" ? ".local/share/opencode/opencode.db" : ".workbuddy/workbuddy.db";
    fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
    const db = new DatabaseSync(path.join(home, file));
    const second = Math.floor(now / 1000);
    try {
      let insert;
      if (tool === "opencode") {
        db.exec("CREATE TABLE session(id, title, directory, parent_id, time_archived, time_updated)");
        const row = db.prepare("INSERT INTO session VALUES(?,'Title',?,?,NULL,?)");
        insert = (id, dir, at, privateRow = false) => row.run(id, dir, privateRow ? "parent" : null, at);
      } else {
        db.exec("CREATE TABLE sessions(id,title,custom_title,cwd,user_id,deleted_at,is_background_automation,visibility,updated_at,last_activity_at)");
        const row = db.prepare("INSERT INTO sessions VALUES(?,'Title',NULL,?,'owner',NULL,0,?,?,?)");
        insert = (id, dir, at, privateRow = false) =>
          row.run(id, dir, privateRow ? "private" : "", id === "at-second" ? 1 : at, id === "at-second" ? at : null);
      }
      insert("at-ms", directory, now);
      insert("at-second", directory, second);
      // More than one page of older milliseconds: sorting raw storage puts
      // the seconds row on the wrong page even if it passes the time window.
      for (let i = 0; i < 55; i++) insert("prior-" + i, directory, second * 1000 - 1 - i);
      insert("elsewhere", elsewhere, second);
      insert("private", directory, second, true);
      insert("ancient", directory, 1);
      insert("future", directory, second + 600);
      insert("fraction", directory, second - 0.5);
      insert("text", directory, String(second));
      insert("micros", directory, now * 1000);
    } finally { db.close(); }
    assert.deepEqual((await read({ directory })).rows.slice(0, 2).map(r => [r.nativeId, r.at]),
      [["at-ms", now], ["at-second", second * 1000]]);
    assert.deepEqual(await read({ directory: elsewhere, matchOnly: true }), { matched: true });
    assert.deepEqual((await read({ matchDirectories: [elsewhere] })).directories, [elsewhere]);
    assert.deepEqual((await read({ discover: true })).directories,
      [{ directory, at: now }, { directory: elsewhere, at: second * 1000 }]);
    const ids = ["at-second", "ancient", "future", "private", "fraction", "text", "micros"];
    assert.deepEqual((await read({ directory, ids })).rows.map(r => [r.nativeId, r.at]).sort(),
      [["ancient", 1], ["at-second", second * 1000]]);
    const page = { filter: "new", offset: 0 };
    const intake = floor => read({ directory, importSince: floor, page });
    assert.deepEqual((await intake(second * 1000)).rows.map(r => r.nativeId), ["at-ms", "at-second"]);
    assert.deepEqual((await intake(second * 1000 + 1)).rows.map(r => r.nativeId), ["at-ms"]);
    const secondPage = await read({ directory, page: { filter: "all", allTime: true, offset: 50 } });
    assert.equal(secondPage.rows.length, 8);
    assert.ok(!secondPage.rows.some(r => r.nativeId === "at-second"));
  });
}

test("an unverified Codex index is distinguished from a missing index but never read as v5", async t => {
  const { home, read } = fixture(t, "codex");
  const root = path.join(home, ".codex"), directory = path.join(home, "work");
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, "state_6.sqlite-wal"), "");
  fs.mkdirSync(path.join(root, "state_7.sqlite"));
  await assert.rejects(read({ directory }), { message: "missing" });
  // Looks exactly like a supported schema internally; its version is not verified.
  const db = new DatabaseSync(path.join(root, "state_6.sqlite"));
  db.exec("CREATE TABLE threads(id,title,cwd,archived,agent_role,updated_at INTEGER)");
  db.close();
  for (const request of [{ discover: true }, { directory }, { directory, matchOnly: true }])
    await assert.rejects(read(request), { message: "incompatible" });
  assert.equal(fs.existsSync(path.join(root, "state_5.sqlite")), false);
  const v5 = new DatabaseSync(path.join(root, "state_5.sqlite"));
  v5.exec("CREATE TABLE threads(id,title,cwd,archived,agent_role,updated_at INTEGER)");
  v5.close();
  await assert.rejects(read({ directory }), { message: "incompatible" }); // never serve a stale v5 silently
  fs.unlinkSync(path.join(root, "state_6.sqlite"));
  fs.writeFileSync(path.join(root, "state_4.sqlite"), "");
  assert.deepEqual((await read({ directory })).rows, []); // an older leftover does not supersede verified v5
});

test("Unicode Claude slug collisions do not read the other project's title window or invent a title from chat", async t => {
  const { home, now, read } = fixture(t, "claude");
  const first = path.join(home, "工程"), other = path.join(home, "草稿");
  const slug = dir => dir.replace(/[^a-zA-Z0-9]/g, "-");
  assert.equal(slug(first), slug(other));
  const folder = path.join(home, ".claude/projects", slug(first));
  fs.mkdirSync(folder, { recursive: true });
  const own = randomUUID(), foreign = randomUUID();
  for (const [id, dir] of [[own, first], [foreign, other]]) {
    const file = path.join(folder, id + ".jsonl");
    const lines = [JSON.stringify({ sessionId: id, cwd: dir, type: "user", message: { content: "private input" } })];
    if (dir === other) {
      lines.push(JSON.stringify({ sessionId: id, type: "progress", data: "x".repeat(150000) }));
      lines.push(JSON.stringify({ type: "custom-title", customTitle: "Other project title" }));
    }
    fs.writeFileSync(file, lines.join("\n"));
    fs.utimesSync(file, new Date(now), new Date(now));
  }
  // For foreign metadata, its verified first cwd is in the first small window.
  // No filesystem interception changes that cwd, title, or either file's bytes.
  const reads = [];
  const readBytes = fs.readSync;
  const spy = t.mock.method(fs, "readSync", function(fd, buf, off, len, position) {
    reads.push([position, len]); return readBytes.call(this, fd, buf, off, len, position);
  });
  const preview = await read({ directory: first });
  spy.mock.restore();
  assert.deepEqual(preview.rows.map(r => [r.nativeId, r.title, r.titleFallback]),
    [[own, "Claude Code · " + own.slice(0, 8), true]]);
  assert.ok(reads.every(([pos, len]) => pos === 0 && len <= 65536), JSON.stringify(reads));
  assert.deepEqual((await read({ directory: first, ids: [foreign] })).rows, []);
});

test("a filesystem alias or path spelling alone cannot widen an external session grant", async t => {
  const { home, now, read } = fixture(t, "opencode");
  const original = path.join(home, "original"), alias = path.join(home, "alias");
  fs.mkdirSync(original);
  fs.symlinkSync(original, alias, process.platform === "win32" ? "junction" : "dir");
  const root = path.join(home, ".local/share/opencode");
  fs.mkdirSync(root, { recursive: true });
  const db = new DatabaseSync(path.join(root, "opencode.db"));
  db.exec("CREATE TABLE session(id,title,directory,parent_id,time_archived,time_updated)");
  db.prepare("INSERT INTO session VALUES('session','Title',?,NULL,NULL,?)").run(original, now);
  db.close();
  assert.deepEqual((await read({ directory: alias, importSince: now, page: { filter: "new" } })).rows, []);
  assert.deepEqual(await read({ directory: alias, matchOnly: true }), { matched: false });
  assert.deepEqual((await read({ matchDirectories: [alias, original] })).directories, [original]);
});
