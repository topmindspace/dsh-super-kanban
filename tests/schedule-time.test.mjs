import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { assembleClient } from "../scripts/build-client.mjs";

const script = new vm.Script(assembleClient({ web: true }) + "\n;({ boardTime, localDateKey, scheduleTimeLabel })");
const load = lang => script.runInNewContext({ React: { Component: class {}, createElement() {} },
  document: { documentElement: { lang } } });

test("downloads use the browser calendar while schedules name the service zone and its next local run", t => {
  const previous = process.env.TZ;
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
  const instant = Date.parse("2026-01-01T03:30:00Z");
  process.env.TZ = "America/Los_Angeles";
  const en = load("en");
  assert.equal(en.localDateKey(instant), "2025-12-31");
  assert.match(en.boardTime(instant), /12\/31\/2025.*07:30:00.*PM.*GMT-8/);
  assert.match(en.scheduleTimeLabel({ zone: "Asia/Tokyo", nextAt: instant }),
    /Service time zone Asia\/Tokyo.*Next run.*01\/01\/2026.*12:30:00.*GMT\+9/);
  assert.match(en.scheduleTimeLabel({ zone: "Asia/Tokyo", dueNow: true }), /Due now/);
  assert.match(en.scheduleTimeLabel(null), /board service/);
  process.env.TZ = "Asia/Tokyo";
  const zh = load("zh");
  const next = Date.parse("2025-12-31T16:00:00Z");
  assert.equal(zh.localDateKey(next), "2026-01-01");
  assert.match(zh.boardTime(next), /2026\/01\/01.*01:00:00/);
  assert.match(zh.boardTime(next), /GMT\+9/);
  assert.match(zh.scheduleTimeLabel({ zone: "America/Los_Angeles", nextAt: next }),
    /服务时区 America\/Los_Angeles.*下次计划.*2025\/12\/31.*08:00:00/);
  assert.match(zh.scheduleTimeLabel({ zone: "America/Los_Angeles", nextAt: next }), /GMT-8/);
  assert.equal(zh.boardTime("invalid"), "—");
  assert.equal(zh.boardTime(null), "—");
});
