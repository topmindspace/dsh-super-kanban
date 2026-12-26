// Only synthetic workspaces. Both boards run their packaged client and actual HTTP service.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { zstdCompressSync } from "node:zlib";
import { createEmptyState, createStore } from "../../server/store.mjs";
import { SESSION_FILE_NAME } from "../../server/sessions.mjs";
import { startFixture } from "../../tests/browser/fixture.mjs";
import { packagedHost } from "../../platform/tests/packaged-host.mjs";

function seed(state, mini) {
  const clock = new Date();
  const day = n => new Date(clock.getFullYear(), clock.getMonth(), clock.getDate() + n, 12).toLocaleDateString("sv-SE");
  const [market, side, site, review] = state.projects = ["河畔夜市", "城市漫游", "网站改版", "AI 工具测评"]
    .map(name => ({ id: "p_" + crypto.randomUUID(), name, archived: false, updatedAt: clock.toISOString() }));
  const checklist = (count, ...items) => items.map((text, i) =>
    ({ id: "st_" + crypto.randomUUID(), source: "manual", text, done: i < count }));
  state.localSources = [];
  state.settings.autoScan = false;
  state.tasks = [
    ...(mini ? [] : [["核对公众号稿", "backlog", {
      origin: "auto", workspaceId: "ws", lockedFields: ["projectId"], primarySessionId: "article", sessions: [{ id: "article", title: "核对公众号稿" }],
    }], ["小红书图文", "in_progress", {
      attention: "acceptance", goal: "检查夜市攻略的封面和路线图。", acceptanceCriteria: "封面用亮灯全景，末图标出地铁出口",
      primarySessionId: "guide", sessions: [{ id: "guide", title: "整理小红书九图攻略" }],
      artifacts: [{ kind: "deliverable", name: "河畔夜市九图攻略.pdf", path: "河畔夜市九图攻略.pdf" }],
      nextSteps: ["对照地图核查出口编号。"]
    }]]),
    [mini ? "补拍出锅特写" : "整理采访原话", mini ? "blocked" : "in_progress", {
      dueDate: day(1), priority: "P1", nextSteps: [mini ? "等摊主确认补拍时间。" : "请摊主确认引语。"],
      subtasks: mini ? [] : checklist(2, "标记录音时间", "整理文字稿", "请摊主确认引语")
    }],
    [mini ? "选定 B 站封面" : "绘制步行路线", "backlog", { dueDate: day(2) }],
    [mini ? "校对双语字幕" : "整理读者提问", "backlog", { dueDate: day(3) }],
    [mini ? "整理素材库" : "校对夜市地图", "in_progress", {
      tags: [mini ? "视频" : "图文"],
      subtasks: mini ? checklist(1, "按机位分组", "标记出锅镜头", "核对时间码") :
        checklist(1, "标出三家摊位", "核对地铁出口")
    }],
    [mini ? "调色夜景镜头" : "精修封面照片", "in_progress", {
      subtasks: checklist(1, "调整亮度", "匹配色温", "导出预览", "核对肤色")
    }],
    [mini ? "混音环境声" : "排版采访侧记", "in_progress", {
      nextSteps: [mini ? "降低背景人声。" : "补上摊主肖像。"]
    }],
    ...(mini ? [] : [
      ["编排发布日历", "backlog", { dueDate: day(4), tags: ["排期"] }],
      ["写下期预告", "backlog", { nextSteps: ["征集读者选题。"] }],
      ["等菜单报价", "blocked", { nextSteps: ["确认套餐价格。"] }],
    ]),
    [mini ? "等配乐授权" : "等摊主授权", "blocked", {
      tags: ["授权"], nextSteps: [mini ? "确认片尾署名格式。" : "确认人物肖像使用范围。"]
    }],
    [mini ? "等航拍原片" : "等开市时间表", "blocked", { nextSteps: [mini ? "向摄影师索取原片。" : "等主办方确认。"] }],
    [mini ? "备份亮灯延时" : "精选 9 张照片", "done", { progress: 100, tags: [mini ? "延时" : "选片"] }],
    [mini ? "录制环境声" : "走访 3 家摊位", "done", { progress: 100 }],
    [mini ? "同步双机音轨" : "确定拍摄动线", "done", { progress: 100 }],
    [mini ? "标注镜头编号" : "定好采访提纲", "done", { progress: 100 }],
    ["策划老街漫游路线", "backlog", { projectId: side.id, dueDate: day(4), nextSteps: ["标出沿途 5 个拍照点。"] }],
    ["踩点码头日落机位", "done", { projectId: side.id, progress: 100 }],
    ["整理首页案例", "backlog", { projectId: site.id, dueDate: day(5) }],
    ["复核移动端布局", "backlog", { projectId: site.id, dueDate: day(6) }],
    ["完成首页线框图", "done", { projectId: site.id, progress: 100 }],
    ["测试多轮改稿", "backlog", { projectId: review.id, dueDate: day(7) }],
    ["拟定评分标准", "done", { projectId: review.id, progress: 100 }],
    ["收集测试样本", "done", { projectId: review.id, progress: 100 }],
  ].map(([title, status, extra], i) => {
    const createdAt = new Date(clock - (i + 10) * 60000).toISOString();
    return { id: "t_" + crypto.randomUUID(), title, status, origin: "manual", createdAt, updatedAt: createdAt,
      priority: "P2", projectId: market.id, ...extra };
  });
}

function conversations(home) {
  const put = (file, value) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, Buffer.isBuffer(value) ? value : JSON.stringify(value), { flag: "wx" });
  };
  const talks = [
    ["article", "核对公众号稿", "目标：核准夜市探访稿中的营业信息\n进展：已写完 3 家摊位的采访稿\n下一步：核对 3 家摊位的营业时间"],
  ];
  const ws = { title: "内容运营", path: home, sessionIds: talks.map(row => row[0]) };
  put(join(home, "storages/workspace.json"), { global: { workspaceIds: ["ws"] }, tables: { workspaces: { ws } } });
  for (const [i, [id, title, text]] of talks.entries()) {
    const at = Date.now() - (i + 1) * 60000;
    const identity = { cwd: home, createdAt: at };
    const events = [
      ["session", { id, ...identity }], ["session/title", { title, source: { kind: "provider" } }],
      ["user/message", { content: [{ type: "text", text: title }] }], ["turn/start", { turn: 1 }],
      ["assistant/message", { message: { content: [{ type: "text", text: "已按摊位整理采访记录，等你确认核对范围。" }] } }],
      ["turn/end", { turn: 1, reason: { kind: "completed" } }],
      ["user/message", { content: [{ type: "text", text: "把采访稿逐家核对，营业时间单独标出来，留给我明天确认。" }] }],
      ["turn/start", { turn: 2 }],
      ["assistant/message", { message: { content: [{ type: "text", text }] } }],
      ["turn/end", { turn: 2, reason: { kind: "completed" } }],
    ].map(([type, data], k) => JSON.stringify({ type, seq: k + 1, time: at + k, data }));
    put(join(home, "sessions", "ws", id, SESSION_FILE_NAME), zstdCompressSync(Buffer.from(events.join("\n") + "\n")));
    put(join(home, "storages/session_projcache/sessions", id + ".json"), { record: { identity,
      rows: { title: { val: title }, sessionStats: { val: { turns: 2 } }, timeContext: { val: { lastMessageTime: at + 9 } } } } });
  }
}

export async function openBoards() {
  const home = mkdtempSync(join(tmpdir(), "sk-film-"));
  const key = process.platform === "win32" ? "USERPROFILE" : "HOME";
  const original = process.env[key];
  process.env[key] = home;
  let left, right;
  async function close() {
    try { await Promise.all([left?.close(), right?.dispose()]); }
    finally {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
      rmSync(home, { recursive: true, force: true });
    }
  }
  try {
    // The real scheduler scans only the synthetic DSH home. Its offline model
    // returns one grounded update for the single linked conversation.
    const answer = { ignore: false, sessionSummary: "采访稿已写完，营业时间待核对", tasks: [{
      title: "核对公众号稿", goal: "核准夜市探访稿中的营业信息", status: "in_progress", priority: "P1",
      keyFacts: [{ kind: "progress", text: "已写完 3 家摊位的采访稿", seq: 9 }],
      nextSteps: ["核对 3 家摊位的营业时间"], subtasks: [{ text: "核对 3 家摊位的营业时间", done: false, seq: 9 }],
      evidence: [{ kind: "assistant", quote: "已写完 3 家摊位的采访稿", seq: 9 }],
      issues: [], tags: [], confidence: .96, reason: "采访稿已写完，仍需核对 3 家摊位的营业时间",
    }] };
    left = await startFixture({ empty: true, chatAnswer: JSON.stringify(answer), prepareState: state => seed(state, false) });
    conversations(left.temporaryHome);
    right = await packagedHost(home);
    const state = createEmptyState();
    seed(state, true);
    createStore({ dataDir: join(home, "local") }).saveState(state);
    return { urls: [{ url: left.url }, { url: right.url, headers: right.headers }], close };
  } catch (error) { await close(); throw error; }
}
