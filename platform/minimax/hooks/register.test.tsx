import { expect, find, mount, press, runCommand, test, waitFor } from "@minimax/mcode-plugin-extension/testing";
import { register } from "./register";

test("Reminders start hidden and can be enabled for this chat only", async () => {
  const site = await mount({ register, site: "above-prompt" });
  expect(find(site, { label: "收起" })).not.toBeDefined();
  expect((await runCommand(site, "kanban-remind", "on")).text).toContain("已开启本对话");
  expect((await runCommand(site, "kanban-remind", "en")).text).toContain("Reminders on");
  expect((await runCommand(site, "kanban-remind", "off")).text).toContain("Reminders off");
  expect(site.diagnostics).toEqual([]);
});

test("The user can dismiss a reminder without starting an action", async () => {
  const site = await mount({
    register, site: "above-prompt",
    state: { reminder: { language: "en", pending: "", visible: true } },
  });
  expect(find(site, { label: "Dismiss" })).toBeDefined();
  await press(site, { label: "Dismiss" });
  await waitFor(() => expect(find(site, { label: "Dismiss" })).not.toBeDefined());
  expect(site.diagnostics).toEqual([]);
});
