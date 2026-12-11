import assert from "node:assert/strict";
import en from "../../locales/en.mjs";

export function partialClaudeCase(language) {
  const t = (key, ...values) => (language === "en" ? en[key] : key)
    .replace(/\{(\d+)\}/g, (_, index) => values[index]);
  return {
    options: {
      externalScan: true,
      readSyntheticSource: async ({ tool, directory, ids, partialLinked }) => ({
        rows: ids ? [{ tool, directory, nativeId: tool + "-demo", title: "Readable " + tool, at: Date.now() + 100 }] : [],
        ...(tool === "claude" && partialLinked ? { warning: "permission" } : {}),
        directories: [], more: false,
      }),
    },
    verify: async (page, url, fixture) => {
      await page.goto(url + "/?lang=" + language);
      const scan = await page.request.post(url + "/super-kanban/api/command", {
        headers: { Origin: url }, data: { op: "scan.start", payload: { mode: "incremental" } },
      });
      assert.ok(scan.ok(), await scan.text());
      const notice = page.locator(".sk-scan-result[data-tone=warn]");
      await notice.getByRole("button", { name: t("查看明细"), exact: true }).click();
      const dialog = page.getByRole("dialog", { name: t("扫描明细"), exact: true });
      await dialog.getByText(t("{0} · {1} 个连接仅部分刷新", "Claude Code", 1), { exact: true }).waitFor();
      await dialog.getByText(t("部分已关联会话无法读取，其余会话仍按原设置处理。"), { exact: true }).waitFor();
      const state = fixture.readState();
      assert.equal(state.scan.resultKind, "partial");
      assert.equal(state.scan.newTasks, 0, "a partial read is not a new consent");
      assert.deepEqual(state.tasks[0].externalRefs.map(ref => ref.title).sort(), ["Readable claude", "Readable opencode"]);
    },
  };
}
