# 界面截图 / Screenshots

[简体中文](../README.md) | [English](../README.en.md)

## 双端预览 / Side by side

**示例项目 · Sample project**　「河畔夜市」仅用于演示，新安装的看板不会预置这些卡片。Riverside Night Market is fictional and is not included in a fresh install. [复制清单试做 / Try the sample](https://topmindspace.github.io/dsh-super-kanban/#examples)

[你的个人 AI 项目看板 · 50 秒双端演示](https://topmindspace.github.io/dsh-super-kanban/#demo) · [MP4](media/super-kanban-dual.mp4) · [封面](media/super-kanban-dual.jpg) · [中文字幕](media/super-kanban-dual.zh.vtt) · [English subtitles](media/super-kanban-dual.en.vtt) · [章节](media/super-kanban-dual.zh.chapters.vtt)

| DeepSeek Harness · 小红书图文已验收 / Guide accepted | MiniMax Code · B 站短片仍在剪辑 / Video in progress |
| --- | --- |
| ![浅色项目看板中的已验收图文 / Accepted photo guide on the light board](screenshots/dsh-projects.png) | ![深色项目看板中的短片剪辑任务 / Video edit on the dark board](screenshots/minimax-projects.png) |

左侧在 DeepSeek Harness（DSH）从本地目录安装并启用插件，从左栏打开「任务看板」。右侧展示 MiniMax Code 轻应用安装包在隔离目录中的解压结果。实机截取了「＋ → 轻应用」和「我的轻应用 → 使用」两个入口，镜头与指针为后期合成。要提取当前会话，请在本地对话旁打开。

从项目总览进入「河畔夜市」，看 AI 如何把目标拆成任务。左侧自动扫描在启用 AI 分析后更新公众号稿原卡，右侧把“开场压到 3 秒”列入短片的下一步。次日核对 AI 排序建议、选重点、验收图文，再回到完整看板查看进度。两端分别运行真实看板界面和本机服务，数据独立保存。项目为虚构示例，会话、AI 回复和日期变化为模拟。

**Your personal AI project board.** The 50-second demo shows the DeepSeek Harness (DSH) plugin on the left and the MiniMax Code Mini App on the right. Install the DSH plugin from a local folder, enable it and open **Task board** from the sidebar. The MiniMax Code sequence combines an isolated extraction of the verified package with captures of the desktop app. To connect a local chat, choose **+ → Mini Apps → My Mini Apps → Super Kanban → Use** beside that chat.

In the demo, AI turns the sample project goal into tasks. With AI analysis enabled, DSH automatically scans the chat and updates the article card. In MiniMax Code, capture the next video edit, “Trim the opening to three seconds.” The next day, review the suggested priorities, accept the photo guide and return to the full board. Each board runs its own interface and local service with separate data. The project is fictional. Chats, AI replies and the day change are simulated.

| DeepSeek Harness · 自动扫描 / Automatic scan | MiniMax Code · 今日排序 / Prioritize with AI |
| --- | --- |
| ![扫描明细，原卡已更新 / Scan details showing an updated card](screenshots/dsh-details.png) | ![核对短片优先的理由 / Review the AI recommendation](screenshots/minimax-advice.png) |

| DeepSeek Harness · 次日跟进 | MiniMax Code · 保存前核对 |
| --- | --- |
| ![次日打开「今日」，跟进公众号长文，核对小红书图文](screenshots/dsh-follow.png) | ![从会话提炼短片修改意见，勾选“把开场压到 3 秒”](screenshots/minimax-preview.png) |

## 第一天 / Your first day

[48 秒 DSH Web 实录](media/super-kanban-first-day.mp4) · [中文字幕](media/super-kanban-first-day.zh.vtt) · [English subtitles](media/super-kanban-first-day.en.vtt) · [章节](media/super-kanban-first-day.zh.chapters.vtt)

官方 DSH Web 宿主加载预览包，从空白看板开始。先保存读书会清单，次日处理提醒，再粘贴另一位助手的回复，更新原卡并生成交接草稿。使用隔离资料和模拟日期，未调用在线模型。两段录屏中的提醒都要打开看板才能看到。

Recorded in the official DSH web host with sample data and a simulated day change. Review a pasted reply, update one task and prepare a handoff without an online model.

以下保留早期 DSH 版本的操作示例。新版以双端录屏和[日常使用](WORKFLOWS.md)为准。

## Super Kanban v0.12.8 · DSH 0.3.0-rc.4

这组截图使用虚构的工作区和任务。看板、详情、日程、侧栏和悬浮面板来自隔离的 DSH 实例。列表和审批特写使用同一版插件及模拟的会话事件，没有向模型授予电脑操作权限。

These examples use fictional workspaces and tasks. The board, details, schedule, sidebar and floating panel were captured in an isolated DSH instance. The list and approval close-ups use the same plugin with simulated session events. No computer access was granted.

![浅色看板，四列任务按状态排列，标题旁显示会话图标 / Light board with session icons next to task titles](screenshots/board-light.png)

### 会话和任务进度 / Session status and task progress

看下图第三行的 Orbit 任务。上一轮会话已完成，但 8 项子任务只做完 6 项，所以卡片仍在「进行中」。在看板上悬停查看图标含义，或切到「列表」直接读文字。

In the third row, the Orbit session finished its last turn with 6 of 8 subtasks done. The card is still in progress. Hover over an icon on the board or switch to **List** for the labels.

![六种会话状态，包括待审批、出错、上一轮已完成、运行中、空闲和中断 / Six session states in List](screenshots/session-states.png)

### 限时审批 / Timed approvals

这条模拟请求还剩 24 秒。鼠标移入审批卡后，看板请求 DSH 取消这条请求的自动拒绝。倒计时消失后，仍需手动选择是否允许。

This simulated request has 24 seconds left. Moving the pointer inside the card asks DSH to cancel its timer. You still need to allow or deny the request.

![查看前，拒绝按钮显示剩余 24 秒 / Before review, Reject shows 24 seconds left](screenshots/approval-timer.png)

![取消倒计时后，仍可拒绝或仅本次会话允许 / After cancellation, both decisions remain available](screenshots/approval-held.png)

### 窄屏改期与悬浮看板 / Narrow schedule and floating board

在「列表 → 按到期日」中，逾期任务的两个改期按钮会随窗口宽度换行。打开悬浮看板也能查看待处理任务及其会话状态。

In **List → By due date**, the two date shortcuts wrap below the overdue task when space is tight. The floating board also shows session icons for tasks that need attention.

| 408 像素宽的日程 / 408 px schedule | 悬浮看板 / Floating board | 会话侧栏 / Session sidebar |
| --- | --- | --- |
| ![逾期任务下方的改到今天、改到明天 / Move to today or tomorrow](screenshots/schedule-narrow.png) | ![待处理任务与关联会话 / Tasks needing attention](screenshots/floating-attention.png) | ![侧栏中的任务列表 / Task list in the sidebar](screenshots/side-list.png) |

## 更多界面 / More views

| 悬浮看板 / Floating board | 快聊 / Quick chat |
| --- | --- |
| ![悬浮看板的待验收列表、验收条件和操作](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/floating-summary.png) | ![快聊的模式切换和 Markdown 回答](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/quick-chat.png) |

| 项目管理 / Projects | 按到期日分组 / Tasks by due date |
| --- | --- |
| ![项目管理](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/projects.png) | ![项目日程](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/project-schedule.png) |

| 项目时间线 / Project timeline | 看板（深色） / Board (dark) |
| --- | --- |
| ![项目时间线中的人工验收与来源会话](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/project-timeline.png) | ![看板深色](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/board-dark.png) |

| 任务详情 / Task details | 模型选择 / Model selection |
| --- | --- |
| ![任务详情](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/drawer-light.png) | ![模型选择](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/model-picker.png) |

## 项目概览与跨工具动态 / Project overview and tool activity

| DSH 项目概览 / DSH project overview | 其他工具动态 / Other tool activity |
| --- | --- |
| ![项目概览显示 DSH 研判和待处理事项](screenshots/project-overview.png) | ![项目任务未建卡时仍可浏览其他工具的动态](screenshots/project-activity.png) |

## 扫描与设置 / Scanning and settings

| 工作区扫描结论 / Workspace scan result | 看板设置 / Board settings |
| --- | --- |
| ![扫描结束后显示工作区、新增与更新](screenshots/scan-result.png) | ![常用扫描设置与按需展开的进阶选项](screenshots/settings-scan.png) |

## 本地工具 / Local tools

[项目卡自动标记 / Detected tools](screenshots/projects.png) · [多选导入 / Import multiple tools](screenshots/local-tool-picker.png) · [项目内勾选工具 / Project discovery](screenshots/project-suggestions.png) · [多工具筛选 / Multi-tool filters](screenshots/local-tool-filters.png) · [桌面浅色 / Desktop light](screenshots/local-tools.png) · [桌面深色 / Desktop dark](screenshots/local-tools-dark.png) · [窄屏 / Narrow layout](screenshots/local-tools-narrow.png)

## 产品演示 / Product demo

[播放 64 秒双语产品片 / Watch the 64-second bilingual film](https://topmindspace.github.io/dsh-super-kanban/#dsh-tour) · [下载 MP4](media/super-kanban-demo.mp4) · [中文字幕](media/super-kanban-demo.zh.vtt) · [English subtitles](media/super-kanban-demo.en.vtt)

采用 OpenMotion 原生动态合成制作，从初次打开看板出发，完整呈现自动连接 DSH 工作区、AI 研判动态上板、看板内知情审批、带着上下文续做与 AI 润色、会话推进自动刷新落位、核对交付物人工验收，以及跨工具项目整合与灵感便签。全程使用虚构演示数据。

Produced with OpenMotion native motion graphics: starting from first open, it shows live workspace auto-scan and AI card emergence, in-board informed approvals, context-aware handoff drafting with AI polish preview, automatic progress refresh and completion, human acceptance, multi-tool projects, and instant idea capture using fully synthetic demo data.

| 时间 / Time | 演示内容 / Scene |
| --- | --- |
| 00:00 | 多会话并行，一键进看板 / Work lives in parallel sessions |
| 00:06 | 初次打开，自动研判上板 / Open once. Auto-analyze live. |
| 00:13 | 看板内知情审批 / Informed approvals in place |
| 00:21 | 带着上下文续做与润色 / Continue with context & AI polish |
| 00:30 | 进展一变，看板自动跟上 / The board follows automatically |
| 00:39 | 核对交付物，亲自验收 / Review deliverables & accept |
| 00:47 | 多工具同项目与灵感便签 / Multi-tool projects & idea pad |
| 00:57 | 让下一步清清楚楚 / Make the next step clear |

- [演示动图 / Animated demo](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/demo.gif)
- 续做 / Continue a task · [生成续做草稿 / Draft a handoff](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/continue-modal.png) · [放入会话 / Place it in a session](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/continue-placed.png)
- 验收 / Review deliverables · [深色任务详情 / Dark task details](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/drawer-dark.png) · [产物预览 / Artifact preview](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/drawer-artifacts.png)
- 右侧看板 / Docked board · [会话侧栏 / Conversation sidebar](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/side-panel.png) · [右侧栏全屏 / Fullscreen sidebar](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/side-fullscreen.png)

> 其他工作流截图、视频和动图也使用虚构数据。部分素材保留早期版本的工具栏和布局。
> Other screenshots, video and animation also use fictional data. Some show an earlier toolbar or layout.
