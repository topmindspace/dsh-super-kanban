import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { board, seed, raw } from "./helpers/package-fixture.mjs";

for (const host of ["dsh", "minimax"]) {
  test(host + " preserves a copy with damaged delivery ownership until the board is reviewed", async t => {
    const f = board(t, host);
    const { copy } = await seed(f, false);
    const archiveId = copy.archiveId;
    const inventory = async () => (await f.file({ action: "inventory" })).files;
    assert.equal((await inventory())[0].owner.title, "Check proof");
    const healthy = await f.pack("full");
    const damaged = JSON.parse(fs.readFileSync(f.disk));
    damaged.tasks[0].deliverySeries = {};
    fs.writeFileSync(f.disk, JSON.stringify(damaged));
    f.restart();
    assert.equal((await f.call("/state")).storage.recoveryRequired, "partial");
    const [unverified] = await inventory();
    const discard = () => f.rawRequest("/delivery-files", { action: "discard", archiveId });
    const attempted = await discard();
    assert.deepEqual({ status: attempted.status, remaining: (await inventory()).length }, { status: 409, remaining: 1 });
    assert.equal(unverified.ownerUnknown, true);
    assert.equal(unverified.owner, null);
    await f.cmd("task.create", { title: "Salvage note" });
    f.restart();
    assert.equal((await discard()).status, 409);
    assert.equal((await f.file({ action: "recover", archiveId })).base64, raw.toString("base64"));
    await f.restore(healthy, await f.preview(healthy));
    const [restored] = await inventory();
    assert.equal(restored.owner.title, "Check proof");
    assert.equal(restored.ownerUnknown, undefined);
    assert.equal(restored.archiveId, archiveId);
  });
}

test("the archive shelf keeps recovery downloads available and cancels a stale orphan confirmation", async () => {
  const script = fs.readFileSync(new URL("../client/maintenance.js", import.meta.url), "utf8");
  const cells = [], nodes = [], actions = [], downloads = [];
  let slot, ownerUnknown = false;
  const React = {
    useState(initial) {
      const key = slot++;
      if (!(key in cells)) cells[key] = initial;
      return [cells[key], value => { cells[key] = value; }];
    },
    useRef(value) { return this.useState({ current: value })[0]; },
    useEffect() {},
    Fragment: "fragment",
  };
  const shelf = vm.runInNewContext(script + "\n;ArchiveShelf", {
    React, AbortController,
    h(type, props, ...children) {
      const element = { type, props, children };
      nodes.push(element);
      return element;
    },
    t: text => text, boardTime: () => "", deliveryBytes: String,
    inboxRequest: (run, signal) => run(signal),
    async apiRequest(route, options) {
      assert.equal(route, "/delivery-files");
      const { action } = JSON.parse(options.body);
      actions.push(action);
      if (action === "recover") return { base64: "AA==" };
      return { files: [{ archiveId: "saved", owner: null, ownerUnknown, name: "proof.bin", sha256: "0".repeat(64) }] };
    },
    async downloadArchive(file, data) { downloads.push([file.archiveId, data]); },
  });
  function render(recovering) {
    nodes.length = slot = 0;
    shelf({ busy: false, recovering, pushToast() {} });
  }
  const button = text => nodes.find(row => row.type === "button" && row.children.includes(text))?.props;
  render(false);
  await button("刷新").onClick();
  render(false);
  button("移除副本").onClick();
  render(false);
  assert.ok(button("确认移除副本"));
  for (const recovery of [true, false]) {
    if (!recovery) {
      ownerUnknown = true;
      await button("刷新").onClick();
    }
    render(recovery);
    assert.equal(button("确认移除副本"), undefined);
    assert.equal(button("移除副本"), undefined);
    assert.ok(!nodes.some(row => row.children.includes("未关联到当前看板") || row.children.includes("仅看未关联副本")));
    assert.ok(nodes.some(row => row.children.some(label => typeof label === "string" && label.includes("暂时无法确认副本归属"))));
    await button("下载副本").onClick();
  }
  assert.deepEqual(actions, ["inventory", "recover", "inventory", "recover"]);
  assert.deepEqual(downloads, [["saved", "AA=="], ["saved", "AA=="]]);
});
