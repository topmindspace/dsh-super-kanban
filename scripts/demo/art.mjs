// Single source for the site's navigation, MP4 chapters and optional subtitles.
export const title = "你的个人 AI 项目看板";
export const titleEn = "Your personal AI project board";
export const score = [
  [4, title, titleEn],
  [8, "安装与打开", "Install and open"],
  [4, "看项目全局", "Explore your projects"],
  [6, "让 AI 拆分目标", "Plan with AI"],
  [4, "接入本机会话", "Connect local chats"],
  [7, "自动扫描与 AI 研判", "Scan and analyze chats"],
  [4, "约好明天跟进", "Set a reminder"],
  [4, "让 AI 建议先做什么", "Rank today’s tasks"],
  [4, "跟进与验收", "Review deliverables"],
  [5, "回到项目看板", "See where work stands"],
];
export const total = score.reduce((n, row) => n + row[0], 0);
export const cues = [
  [0, "Super Kanban，你的个人 AI 项目看板。长文、图文、短片，先跟进哪项？", "Super Kanban. Your personal AI project board. What needs attention first?"],
  [4, "选一端安装。左侧 DeepSeek Harness（DSH），右侧 MiniMax Code。", "Choose DeepSeek Harness (DSH) or MiniMax Code."],
  [7, "启用 DSH 插件，或解压到 ~/.minimax/plugins/。", "Enable in DSH or move the app to ~/.minimax/plugins/."],
  [9.5, "DSH 点「任务看板」。MiniMax Code 点「＋ → 轻应用 → 使用」。", "DSH → Task board. MiniMax Code → + → Mini Apps → Use."],
  [12, "选「河畔夜市」，看公众号长文、图文和短片进展。两端默认独立保存。", "Open the night market project. Each app stores its own board by default."],
  [16, "右侧点「拆分项目」，写下这次的制作目标。", "Choose Plan tasks on the right and enter your goal."],
  [19, "确认发给 AI 的内容，核对建议后添加任务。", "Check the request. Review the suggested tasks before adding them."],
  [22, "「会话收件箱」可查 Codex、Claude Code、OpenCode、WorkBuddy、Antigravity。", "Find Codex, Claude Code, OpenCode, WorkBuddy and Antigravity chats."],
  [24.15, "勾选 pi 或 Grok Build。Grok Build 2.x 需粘贴回复。", "Opt in to pi and Grok Build. Paste Grok Build 2.x replies."],
  [26, "DSH 默认用本机规则扫描。可另开「使用 AI 分析会话」。", "DSH scans with local rules. AI analysis is optional."],
  [29, "左侧自动更新原卡。右侧提取当前回复，读取授权覆盖所有对话。", "DSH updates the card. MiniMax read access covers all chats."],
  [31.3, "勾选「把开场压到 3 秒」，建短片任务。", "Save “Trim intro to 3 seconds” as a subtask."],
  [33, "打开任务，选「提醒我跟进 → 明天提醒」，截止日不变。", "Set a reminder for tomorrow without changing the due date."],
  [37, "次日点「AI 帮我排序」，核对理由后把短片设为今日重点。", "Choose Prioritize with AI. Review the reason and focus on the video."],
  [41, "图文核对后验收，短片还要剪，只标记「已跟进」。", "Accept the photo guide. Mark the follow-up done while the video stays open."],
  [45, "图文已完成，短片仍在进行中。", "Guide accepted. Video still in progress."],
  [47.25, "和 AI 一起，把项目做好。", "Plan, track and deliver with AI."],
];
export const stamp = t => new Date(t * 1000).toISOString().slice(11, 23);
export function subtitles(lang) {
  return "WEBVTT\n\n" + cues.map(([start, zh, en], i) =>
    stamp(start) + " --> " + stamp(cues[i + 1]?.[0] ?? total) + "\n" + (lang === "zh" ? zh : en)
  ).join("\n\n") + "\n";
}

export const viewport = { width:872, height:856 };
const sequence = [
  "overview","opening","split","goal","permission","suggestions","saved","expanded",
  "start","session","sources","tools","before-scan","settings","automatic","analysis","enabled","scanned","details",
  "extracted","inbox","ai-confirm","ai-result","preview","created","updated","resume",
  "drawer","reminder","scheduled","today","follow","rank","advice","picked","plan","priorities","review","accept",
  "done","reviewed","portfolio","projects",
];
const stills = new Set(["overview","goal","expanded","start","before-scan","scanned","today","follow","priorities","reviewed"]);

// Validate complete takes before cutting between them. An optional scroll is
// captured only when Playwright had to reveal a control before clicking.
export function timeline(takes) {
  return takes.map((steps, side) => {
    const skip = new Set(side ?
      ["tools","before-scan","settings","automatic","analysis","enabled","scanned","details","accept"] :
      ["split","goal","permission","suggestions","saved","expanded","extracted","inbox","ai-confirm","ai-result","preview","created","rank","advice","done"]);
    let last = -1;
    const track = steps.map(({key,x,y,cards,panel}) => {
      const name = key.replace(/-scroll$/, "");
      const index = sequence.indexOf(name) - (name===key ? 0 : .5);
      const action = name===key && !stills.has(key);
      if (index <= last || skip.has(name) || (action && (!Number.isFinite(x) || !Number.isFinite(y))) ||
          (x == null) !== (y == null) || x < 0 || x >= viewport.width || y < 0 || y >= viewport.height)
        throw new Error("Check capture timing or coordinates for " + key);
      last = index;
      return {key,x,y,cards,panel};
    });
    for(const key of sequence) if(!skip.has(key) && !track.some(s=>s.key===key))
      throw new Error("Missing demo action: " + key);
    return track;
  });
}

// Host controls were photographed separately from the demo boards.
export const hostNames = ["DeepSeek Harness","MiniMax Code"];
export const hostIcons = ["deepseek-harness.png","minimax-code.png"];
export const footage = [
  "start.png","menu.png","absolute.png","success.png","sidebar.png",
  "mini-zip.png","mini-unzip.png","mini-plugins.png","mm-tab.jpg","mm-picker.jpg",
];
