import type { Register } from "@minimax/mcode-plugin-extension";
import { Box, Button, Text } from "@minimax/mcode-plugin-extension/ui";
export { state } from "./state";

export const register: Register = (on) => {
  on("session.start", async (ctx) => {
    await ctx.command.register({
      name: "kanban-remind",
      description: "本对话回合结束提醒 · Remind me after turns in this chat",
      argumentHint: "on | en | off",
    });
  });

  on("command.run", { command: "kanban-remind" }, async (ctx, e) => {
    const mode = e.args.toLowerCase();
    if (mode !== "on" && mode !== "en" && mode !== "off") {
      return { text: "/kanban-remind on 开启中文提醒 · en for English · off 关闭 / disable" };
    }
    const english = mode === "en" || (mode === "off" && ctx.state.get("reminder").language === "en");
    const language = mode === "off" ? "" : english ? "en" : "zh";
    await ctx.state.set("reminder", { language, pending: "", visible: false });
    if (!language) return { text: english ? "Reminders off for this chat." : "已关闭本对话的提醒。" };
    return { text: english
      ? "Reminders on for this chat. Use /kanban-remind off to stop."
      : "已开启本对话的提醒。输入 /kanban-remind off 关闭。" };
  });

  on("turn.start", async (ctx, e) => {
    if (e.agentId !== undefined || !ctx.state.get("reminder").language) return;
    // Only the presence of a user prompt is relevant. Never read its text.
    const pending = e.prompt ? e.turnId : "";
    await ctx.state.update("reminder", current => ({ ...current, pending, visible: false }));
  });

  on("turn.complete", async (ctx, e) => {
    if (e.agentId !== undefined || !e.turnId) return;
    if (ctx.state.get("reminder").pending !== e.turnId) return;
    await ctx.state.update("reminder", current => current.pending === e.turnId
      ? { ...current, pending: "", visible: e.status === "completed" } : current);
  });

  on("ui.render", { site: "above-prompt" }, async (ctx, _e, next) => {
    const reminder = ctx.state.get("reminder");
    if (!reminder.language || !reminder.visible) return next();
    const english = reminder.language === "en";
    return (
      <Box direction="row" gap="2">
        <Text size="sm">{english
          ? "Turn finished · Review progress in Super Kanban’s Session inbox."
          : "本轮已结束 · 可在 Super Kanban 会话收件箱核对进展"}</Text>
        <Button key="dismiss" role="dismiss" label={english ? "Dismiss" : "收起"}
          onPress={async () => {
            await ctx.state.update("reminder", current => ({ ...current, visible: false }));
          }} />
      </Box>
    );
  });
};
