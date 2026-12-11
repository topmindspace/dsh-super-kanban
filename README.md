# Super Kanban · DSH 任务看板

Super Kanban 把 DeepSeek Harness（DSH）会话整理成任务卡，集中查看进度、待处理事项和交付物。在看板上可以处理审批、跟进项目并验收结果。

[![CI](https://github.com/topmindspace/dsh-super-kanban/actions/workflows/ci.yml/badge.svg)](https://github.com/topmindspace/dsh-super-kanban/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/dsh-super-kanban.svg)](https://www.npmjs.com/package/dsh-super-kanban)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/topmindspace/dsh-super-kanban/blob/main/LICENSE)

**简体中文** | [English](https://github.com/topmindspace/dsh-super-kanban/blob/main/README.en.md)

![Super Kanban 封面](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/cover.png)

> 封面为功能示意。[查看实际界面](#界面演示)

## 快速开始

### 安装

- **插件市场** · 在 DSH 的 **插件 → 发现** 添加索引源 `https://topmindspace.github.io/dsh-super-kanban/index.json`，打开 **Super Kanban**，选择版本并安装。找不到「发现」时，按[安装指南](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md#方式-a插件市场索引推荐)开启实验性插件市场。
- **npm** · 在 **插件 → 添加插件** 输入 `dsh-super-kanban@0.12.4`。这里以 `0.12.4` 为例，可换成目标版本。
- **Git 或本地目录** · 在插件页添加仓库地址或选择本地目录。需要固定版本时，先检出对应标签，再按[源码安装步骤](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md#方式-d本地目录源码脚本)安装。

安装后启用插件并刷新 DSH。[验证版本、升级、回滚与卸载](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md)

### 第一次使用

1. 从左侧栏打开 **任务看板**。空看板可扫描近期会话，也可直接新建任务。新安装默认用本地规则扫描。
2. 在 **项目** 选择一个 DSH 工作目录，点 **打开项目** 查看任务，或点 **扫描此工作区** 更新该目录。扫描结果的 **查看明细** 可定位新增、更新或读取失败的会话。
3. 在 **待处理** 打开需要介入的会话，或进入任务详情查看验收条件和主交付物。
4. 核对交付物、完成子任务后点 **确认验收**。还需要补做时，点 **继续此任务**，检查草稿并放入关联会话或新会话，由你发送。

## 功能特色

### 核心概念

- **工作区** · 对应 DSH 的一个工作目录，自动出现在看板里。
- **项目** · 你自建的分组，可以把多个工作区的任务归到一起，带备注、到期日和归档。
- **任务** · 一项可单独验收的工作，可归入工作区或独立项目，并关联多条来源会话。
- **会话** · DSH 里实际执行工作的对话。看板从会话提取进展、阻塞和交付物；工具权限审批与方案审阅可直接在看板内查看命令或正文后知情处理，也可随时跳回会话，发送消息仍在会话里完成。

### 跟进多条会话

- **自动整理任务** · 增量扫描提取任务目标、进展、阻塞和交付物，用来创建或更新任务卡。同一任务可关联多条会话。开启自动扫描后，会话轮次结束可提前触发更新。
- **实时状态、看板审批与待处理** · 筛选正在运行的任务，集中查看待审批、待回答、待审阅、阻塞和待验收事项。支持在全局看板、右侧看板、悬浮看板、任务详情与悬浮入口直接查看待执行的完整命令、工作目录或方案 Markdown 正文并就地允许一次、拒绝或批准方案（含尚未建卡的活跃会话），也随时保留直达原会话的入口。
- **全局、右侧与悬浮** · 同一块看板可以占满主区域、停靠在会话右侧，或悬浮在会话之上，同一时刻只显示一种。悬浮入口默认常驻会话界面，可拖动位置，可从右键菜单或设置里隐藏。展开后处理待验收、待处理、运行中和最近的任务，也能随手记一条待办或打开快聊。
- **会话结果提醒** · 会话一轮结束后，卡片会出现在悬浮入口上方。点卡片回到来源会话，点绿色对号「标记本轮已查看」。需要验收整张任务时，进任务详情核对交付和子任务，再点「确认验收」。
- **长列与快捷操作** · 各列独立滚动，每页最多显示 30 张卡。「已完成」可折叠，折叠后仍可拖入任务。右键或点「⋯」即可移动、置顶和归档任务。

### 规划与交付

- **灵感便签** · 在全局看板或会话右侧看板点灯泡，或按 `I` 打开。按回车保存，按 `Shift + Enter` 换行。便签可编辑、置顶、勾选完成，也可转为任务，原文会填入任务备注。
- **工作区项目、时间线与日程** · 已纳入看板的工作区自动出现在项目页，自建项目可组织多个工作区的任务。用时间线回看状态、会话进展和交付，用日程跟进到期事项。近期和历史可以随时切换。
- **其他工具动态（本机会话预览）** · 项目会提示同目录有哪些工具可接入。一次勾选多个工具后，项目内直接显示这些工具的近期会话。想继续跟踪时可一键建待办，或把相关会话挂到同一任务。可在项目里随时暂停某个工具。Claude Code、WorkBuddy 和 Antigravity 提供实验适配。[操作与兼容范围](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/LOCAL-TOOLS.md)
- **手动整理与恢复** · 扫描时查看进度，在列表批量改状态、归档或恢复。锁定字段可保留人工编辑，按任务或来源会话搜索可归集合并。支持任务依赖、回收站和备份恢复。
- **交付证据与人工验收** · 在详情查看验收条件、主交付物和来源会话，在「产出」按文件类型筛选。可预览产物、复制路径或在文件管理器中定位，验收后保留确认记录。
- **带上下文续做** · 将验收条件、关键决策、未完成事项和产物生成草稿，可放入关联会话或同工作区的新会话。关闭已编辑的草稿前会提示继续编辑或明确放弃。

### 模型与快聊

- **共享模型选择** · 扫描、重新研判、润色和快聊共用看板选择。默认跟随 DSH，也可在「更多看板操作 → 选择模型」选用 DSH 已配置的模型。新看板默认用本地规则扫描。要启用联网研判，请在看板设置查看数据范围、选择模型后开启。
- **流式快聊** · 问答可连续追问，另有写提示词、解释、总结、润色和中英翻译。回答按 Markdown 显示，可复制、放入当前会话的输入框、存为任务或重新生成。在任务详情可就此任务快聊，任务摘要会作为参考。记录只在当前窗口的内存里，刷新窗口或点「新对话」即清空。

## 界面演示

**[观看《从打开，到交付》 · 64 秒 · 中英双语](https://topmindspace.github.io/dsh-super-kanban/#demo)**

演示开启了「AI 联网研判」。06 秒看扫描建卡，13 秒看工具审批，21 秒看续做草稿，39 秒看交付验收，47 秒看本地工具与灵感便签。

[下载 MP4](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/media/super-kanban-demo.mp4) · [观看演示动图](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/demo.gif) · [查看全部截图](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/SCREENSHOTS.md)

![浅色主题的全局看板](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/board-light.png)

| 项目管理 | 项目日程 |
| --- | --- |
| ![项目管理](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/projects.png) | ![项目日程](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/project-schedule.png) |

| 深色看板 | 任务详情 |
| --- | --- |
| ![深色看板](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/board-dark.png) | ![任务详情](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/drawer-light.png) |

| 悬浮看板 | 快聊 |
| --- | --- |
| ![悬浮看板的待验收列表、验收条件和操作](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/floating-summary.png) | ![快聊的模式切换和 Markdown 回答](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/quick-chat.png) |

> 界面截图使用虚构的演示数据。

## AI 与模型

模型和凭证在 **DSH 设置 → 模型** 配置。回到看板后可跟随 DSH 默认，或选择具体模型。[配置第三方模型](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/TROUBLESHOOTING.md#接入第三方模型或自定义模型-api)

扫描默认每天最多 150 个研判单位。可调整单次预算，未处理完的会话会在后续扫描继续。[预算与扫描进度](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/TROUBLESHOOTING.md#ai-预算与剩余会话)

任务和项目备注保存在本机 `~/.dsh/storages/super-kanban/`，插件无遥测。启用 AI 研判时，所选模型服务接收压缩会话摘要；若会话已有对应卡片，会附上该卡片的简短标题和状态。不发送其他卡片信息或看板任务 ID。主动使用润色或快聊时会发送对应输入。[安全与隐私说明](https://github.com/topmindspace/dsh-super-kanban/blob/main/SECURITY.md)

## 兼容性

插件声明的宿主范围是 DSH `>= 0.2.1-rc.5 < 0.3.0-0`，插件自身需要 Node.js `>= 22.19.0`。DSH 桌面版自带运行时，不必另装 Node；独立运行 `dsh web` 时，还要满足该版本 DSH CLI 的 Node 要求。[版本对照与安装说明](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md)。macOS 已验证，其他桌面平台尚未逐一验证。插件无第三方运行时依赖。

## 文档与贡献

- **使用** · [安装、升级与卸载](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md) · [日常使用](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.md) · [常见问题与排障](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/TROUBLESHOOTING.md)
- **版本** · [更新日志](https://github.com/topmindspace/dsh-super-kanban/blob/main/CHANGELOG.md) · [产品路线图](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/ROADMAP.md)
- **开发** · [贡献指南](https://github.com/topmindspace/dsh-super-kanban/blob/main/CONTRIBUTING.md) · [开发指南](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/DEVELOPMENT.md) · [架构](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/ARCHITECTURE.md) · [接口契约](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/CONTRACT.md) · [本地化](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/LOCALIZATION.md)

运行 `npm run check` 执行测试和校验。安全问题请按安全说明私下报告。

## 贡献者

- [@mufanmu](https://github.com/mufanmu) · [#3](https://github.com/topmindspace/dsh-super-kanban/pull/3)
- [@tangyixiao](https://github.com/tangyixiao) · [#7](https://github.com/topmindspace/dsh-super-kanban/pull/7)
- [@evgyur](https://github.com/evgyur) · [#8](https://github.com/topmindspace/dsh-super-kanban/pull/8)
- [@Doraemon-AGI](https://github.com/Doraemon-AGI) · [#16](https://github.com/topmindspace/dsh-super-kanban/pull/16)
- [@cinvymoe](https://github.com/cinvymoe) · [#21](https://github.com/topmindspace/dsh-super-kanban/pull/21)

[MIT License](https://github.com/topmindspace/dsh-super-kanban/blob/main/LICENSE) © topmindspace
