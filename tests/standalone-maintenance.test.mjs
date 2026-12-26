import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = ["board-package", "maintenance"].map(name => readFileSync(new URL("../client/" + name + ".js", import.meta.url), "utf8")).join("\n");
const mounted = new vm.Script(source + "\n;MaintenanceView");

test("MiniMax maintenance requires an explicit confirmation of the latest preview, including after conflicts", async () => {
  const cells = [], nodes = [], calls = [], messages = [];
  let slot, version = 1, reloads = 0;
  const React = {
    useState(initial) {
      const key = slot++;
      if (!(key in cells)) cells[key] = typeof initial === "function" ? initial() : initial;
      return [cells[key], value => { cells[key] = value; }];
    },
    useRef(value) { return this.useState({ current: value })[0]; },
    useEffect() {},
    useCallback(fn) { return fn; },
    Fragment: "fragment",
  };
  const view = mounted.runInNewContext({
    React, DEFAULT_INITIAL_DAYS: 7, CLIENT_BUILD: "1.0 · 123456789a",
    t: (key, args) => key.replace(/\{(\d+)\}/g, (_, n) => args[n]),
    h(type, props, ...children) {
      const element = { type, props, children };
      nodes.push(element);
      return element;
    },
    downloadExport() {}, invalidateBoardState() {},
    async apiRequest(route, options) {
      calls.push({ route, options });
      if (route === "/backup/preview") return {
        data: { current: version, incoming: 1, currentRecovery: 2, incomingRecovery: 1,
          expectedSavedAt: "rev" + version, backupHash: "digest" },
      };
      if (version === 1) {
        version++;
        throw Object.assign(new Error("changed"), { code: "revision-conflict" });
      }
      return { ok: true };
    },
  });
  function render(writable = true) {
    slot = 0;
    nodes.length = 0;
    view({
      standalone: true,
      data: { storage: { writable, requiresRestart: !writable }, maintenance: { backupFileMaxBytes: 1024 ** 2 } },
      reload: () => { reloads++; }, pushToast: text => messages.push(text),
    });
  }
  const button = text => nodes.find(row => row.type === "button" && row.children.includes(text))?.props;
  const select = async file => {
    nodes.find(row => row.type === "input" && row.props.type === "file").props.onChange({ target: { files: [file] } });
    await new Promise(resolve => setImmediate(resolve));
  };
  render();
  assert.match(nodes.find(row => row.props?.className === "sk-build-id").children.join(""), /MiniMax Code 1\.0 · 123456789a/);
  assert.ok(button("只导出记录 · 明文，不含文件"));
  assert.equal(button("扫描全部历史"), undefined);
  assert.equal(button("确认恢复"), undefined);
  assert.equal(nodes.some(node => node.props?.type === "file"), false);
  const file = new File([new Uint8Array(4096)], "board.json");
  for (const label of ["复制到另一个应用", "保持两边更新"]) {
    button(label).onClick();
    render();
    await select(file);
    render();
    assert.equal(button("确认恢复"), undefined);
    assert.match(nodes.find(row => row.props?.role === "alert").children[0], /替换整个看板/);
    assert.equal(calls.pop().route, "/backup/preview");
  }
  button("从备份恢复").onClick();
  render();
  await select(new File([new Uint8Array(1024 ** 2 + 1)], "large.json"));
  render();
  assert.match(nodes.find(row => row.props?.role === "alert").children[0], /工作台/);
  assert.equal(calls.length, 0);
  await select(file);
  render(false);
  assert.ok(button("确认恢复").disabled);
  assert.equal(button("备份到文件").disabled, false);
  assert.equal(calls.length, 1);
  render();
  assert.ok(nodes.some(node => node.children.some(value => typeof value === "string" && value.includes("回收站与合并记录 2 → 1"))));
  const confirm = button("确认恢复").onClick;
  await Promise.all([confirm(), confirm()]);
  render();
  assert.deepEqual(calls.map(call => call.route), ["/backup/preview", "/backup/restore", "/backup/preview"]);
  assert.match(messages.at(-1), /再次确认/);
  await button("确认恢复").onClick();
  render();
  assert.equal(calls.length, 4);
  assert.ok(calls.every(call => call.options.body === file));
  assert.equal(calls.at(-1).options.headers["X-Super-Kanban-Expected-Saved-At"], "rev2");
  assert.equal(calls.at(-1).options.headers["X-Super-Kanban-Backup-Hash"], "digest");
  assert.equal(reloads, 2);
  assert.equal(button("确认恢复"), undefined);
});
