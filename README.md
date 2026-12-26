# Super Kanban · 你的个人 AI 项目看板

**项目管理 · 智能规划 · 跨工具跟进 · 交付验收**

**简体中文** | [English](https://github.com/topmindspace/dsh-super-kanban/blob/main/README.en.md) · [DSH 安装](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md) · [MiniMax Code 安装](https://github.com/topmindspace/dsh-super-kanban/blob/main/platform/minimax/README.zh-CN.md) · [日常使用](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.md)

[![Super Kanban · 你的个人 AI 项目看板。观看 DeepSeek Harness 插件与 MiniMax Code 轻应用的 50 秒同屏演示](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/cover.png)](https://topmindspace.github.io/dsh-super-kanban/#demo)

把不同工具里的会话进展归到同一张任务卡上。在「项目」看哪些任务卡住了，在「等我处理」核对交付，第二天打开「今日」就能接着做。

你可以请 AI 把目标拆成任务，从会话中提炼下一步，或建议今天先做什么。**手动管理项目和任务无需配置模型。**

> **当前源码为开发预览。** DSH 插件 `0.12.12` 与 MiniMax Code 轻应用 `0.2.0-beta.13` 尚未发布。两端任选其一，数据默认分开保存。[DSH 已发布版本](https://github.com/topmindspace/dsh-super-kanban/releases)的功能和兼容范围可能不同。

**[50 秒双端演示](https://topmindspace.github.io/dsh-super-kanban/#demo)**　左侧是 DeepSeek Harness（DSH）插件，右侧是 MiniMax Code 轻应用。看夜市专题的三份稿如何从拆分任务、跟进会话走到验收。片中使用真实界面，项目、会话和 AI 回复为模拟。

[试用交互示例](https://topmindspace.github.io/dsh-super-kanban/#examples) · [双端演示 MP4](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/media/super-kanban-dual.mp4) · [48 秒 DSH Web 实录](https://topmindspace.github.io/dsh-super-kanban/#first-day) · [界面截图](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/SCREENSHOTS.md)

## 选择你的应用

| 想做什么 | DeepSeek Harness（DSH）插件 | MiniMax Code 轻应用 |
| --- | --- | --- |
| 打开看板 | 左侧「任务看板」、会话右侧或悬浮看板 | 独立窗口，或已有本地对话右侧的标签页 |
| 跟进会话 | 收件箱逐条核对，或扫描工作区，自动创建和更新任务 | 选当前或最近会话，按需开启跟踪，有新回复时核对建议再保存 |
| 调用 AI | 使用 DSH 已配置的模型，可开启扫描研判，也可快聊、润色草稿 | 单次确认后调用宿主智能体，可提炼最新回复、拆分项目或复盘 |
| 继续工作 | 放入关联会话或同工作区的新会话，可在看板处理宿主支持的审批 | 在宿主确认框核对后追加到绑定对话的输入框。独立窗口可复制草稿 |

两端都能管理项目、清单和跟进提醒，查看时间线、每日简报与项目记忆，登记交付版本并分别验收文件和整项任务。**续做草稿由你发送，验收由你确认。**

**还能从哪些工具建卡？** 两端都能按需查找对方和 **Codex、Claude Code、OpenCode、WorkBuddy、Antigravity** 的本机会话。**pi、Grok Build** 需另行勾选，DSH 查找 MiniMax Code 也需勾选。Grok Build 2.x 需粘贴回复才能提取正文，旧版 Cursor CLI 可手动导入日志。[支持的版本与读取范围](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/LOCAL-TOOLS.md)

## 安装

### DeepSeek Harness（DSH）

- **已发布版**　在「插件 → 发现」添加索引源 `https://topmindspace.github.io/dsh-super-kanban/index.json`，选择兼容版本。没有「发现」入口时，可在「插件 → 添加插件」输入 `dsh-super-kanban` 安装 npm 最新版。先核对宿主兼容性。
- **试用演示里的功能**　在「插件 → 添加插件」选择预览源码的仓库根目录，里面应有 `package.json`、`index.mjs` 和 `client.js`。发布后才可用 `dsh-super-kanban@0.12.12` 安装该版本。

安装后启用插件，刷新窗口，点左侧「任务看板」。已有看板请先备份，再按原安装来源升级。[验证、升级和回滚](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md)

### MiniMax Code

轻应用单独安装，无需 DSH。有可信的 `super-kanban.zip` 测试包时，先核对同次构建的 `super-kanban.zip.sha256`。只有源码时，在仓库根目录运行以下命令，使用生成的 `dist/minimax/super-kanban.zip`。直接复制 `platform/minimax/` 会缺少运行文件。

```sh
npm ci --prefix platform --ignore-scripts
npm run build:minimax --prefix platform
```

解压后把完整的 `super-kanban/` 放入客户端数据目录的 `plugins/` 下。默认清单路径是 `~/.minimax/plugins/super-kanban/.minimax-plugin/plugin.json`。登录并启用后，任选一个入口。

- **绑定当前对话**　在已有本地会话右侧选「添加标签页 → 轻应用 → 我的轻应用 → Super Kanban → 使用」。读取授权覆盖所有对话。
- **独立窗口**　选「轻应用 → 已安装 → Super Kanban → 使用」。手动记待办无需授权读取对话。

[轻应用安装、授权、升级与卸载](https://github.com/topmindspace/dsh-super-kanban/blob/main/platform/minimax/README.zh-CN.md)

## 快速开始

河畔夜市拍完了。小红书的九图攻略等着验收，公众号长文还要核对营业时间，B 站短片要从 72 秒剪到 60 秒。明天先做什么？

1. **从项目看全局。** 在「项目」新建「河畔夜市」，点「拆分项目」。输入“制作河畔夜市专题，准备公众号导读、小红书九图和 B 站预告”，点「预览 AI 拆分」，核对后发送。选好要做的任务再保存。也可以用「逐行列任务」手动建卡。
2. **跟进会话里的变化。** 片中 DSH 扫描到新采访记录，把原来的公众号任务移到进行中。MiniMax Code 在绑定对话后，点「今日 → 会话收件箱 → 提取当前会话」查看本地提取结果。需要 AI 时点「AI 提炼」，核对内容后点「确认提炼」。在「保存到」选回原卡，勾选“把开场压到 3 秒”后保存。
3. **决定明天先做什么。** 点「提醒我跟进 → 明天提醒」，截止日不变。次日在「今日」点靶心选最多三项重点。若有模型且至少有两项候选，可先点「AI 帮我排序」，确认发送，看过理由再点「设为今日重点」。
4. **分别验收。** 小红书攻略首图是亮灯全景，末图标明了地铁出口，核对无误就点「确认验收」。短片改动已反馈给剪辑师，点「已跟进」，任务仍在进行中。回到「项目」查看还差哪一步。

| DSH · 小红书图文已验收 | MiniMax Code · B 站短片仍在剪辑 |
| --- | --- |
| ![河畔夜市项目看板，已完成列中的小红书图文已人工验收](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/dsh-projects.png) | ![河畔夜市项目看板，精剪 B 站短片仍在进行中](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/minimax-projects.png) |

**拿不准先做什么？** 尚未选重点时，清空搜索，在「今日 → 建议先做」看推荐原因和下一步。普通建议可以点「明天再看」，任务仍在列表中，日期不变。需要时点「恢复建议」。

**只有一段回复？** 在「今日 → 会话收件箱 → 从其他工具建卡」点「粘贴回复建卡」，本地提取后选回原项目和任务，核对再保存。只想手动管理时，DSH 用户可在看板设置关闭自动扫描。

[一周跟进示例](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.md#从周一安排到下周交接) · [从其他工具建卡](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/LOCAL-TOOLS.md) · [修正 DSH 判断](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.md#判断不准时怎么修正)

## AI 与模型

**DSH** 新看板默认开启自动扫描，先用本机规则。要让 AI 在会话结束后参与研判，先在「更多看板操作 → 选择模型」核对接收方，再在「看板设置」开启「使用 AI 分析会话」。扫描与单卡重判可发送压缩会话摘要和对应卡片的简短标题、状态。关闭此项后，手动发起的排序、复盘、润色和快聊仍可使用。[模型配置和用量](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/TROUBLESHOOTING.md#ai-预算与剩余会话)

**MiniMax Code** 默认关闭跟踪。「跟踪此会话」或「开启自动发现」只在轻应用运行时接收动态，关闭收件箱后仍会继续，可点「暂停跟踪」。读取授权覆盖所有对话。跟踪不会自动调用 AI 或改卡。「AI 提炼」确认后会发送提取的标题和最多 4,000 字符的最新最终回复。智能体可能消耗额度并拥有工具和工作区权限。

## 数据与迁移

DSH 默认写入 `~/.dsh/storages/super-kanban/`，轻应用写入宿主分配的 `context.dataDir/super-kanban/`。外部工具提取在看板服务所在的电脑上进行。使用远程 DSH 时，请先核对主机。向模型发送内容、复制草稿或分享备份前，先检查其中的私密文字和文件路径。

在「更多看板操作 → 维护与备份」按目的选择。

| 目的 | 选择 | 结果 |
| --- | --- | --- |
| 恢复同一应用 | 备份到文件 | 完整包包含已保存副本，恢复会替换看板。仅导出记录的 JSON 为明文，不含文件 |
| 复制一次 | 复制到另一个应用 | 迁移包向目标追加项目、任务、记忆、便签及关联副本 |
| 持续更新 | 保持两边更新 | 同机同系统账户可配对，跨设备按顺序手动传包。首次传整个看板的可迁移内容，冲突由你核对 |

跨应用传递不带会话绑定、设置或删除操作。手动导出的 `.skpack` 可选口令加密。[迁移与同步步骤](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.md#把进度带到另一个应用) · [安全与隐私](https://github.com/topmindspace/dsh-super-kanban/blob/main/SECURITY.md)

## 兼容性

- **DSH** 当前源码声明 `>=0.2.1-rc.5 <0.3.0-0 || 0.3.0-rc.1 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4 || 0.3.0-rc.5 || 0.4.0-alpha.1`。插件要求 Node.js `>=22.19.0`，桌面版自带运行时。独立 CLI 另看[版本对照](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md#桌面版与独立-cli-的-node-版本)。
- **MiniMax Code** 要求桌面客户端 `>=3.1.20`。从源码构建需要 Node.js `>=22.19.0`。实机验证主要在 macOS，Windows 桌面端仍待完整验证。[测试范围](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/QUALITY-REVIEW.md)

## 文档与贡献

[常见问题](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/TROUBLESHOOTING.md) · [更新记录](https://github.com/topmindspace/dsh-super-kanban/blob/main/CHANGELOG.md) · [路线图](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/ROADMAP.md) · [贡献指南](https://github.com/topmindspace/dsh-super-kanban/blob/main/CONTRIBUTING.md) · [开发指南](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/DEVELOPMENT.md) · [架构](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/ARCHITECTURE.md) · [接口契约](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/CONTRACT.md) · [本地化](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/LOCALIZATION.md)

[![DSH CI](https://github.com/topmindspace/dsh-super-kanban/actions/workflows/ci.yml/badge.svg)](https://github.com/topmindspace/dsh-super-kanban/actions/workflows/ci.yml)
[![MiniMax Code CI](https://github.com/topmindspace/dsh-super-kanban/actions/workflows/minimax.yml/badge.svg)](https://github.com/topmindspace/dsh-super-kanban/actions/workflows/minimax.yml)
[![DSH npm](https://img.shields.io/npm/v/dsh-super-kanban.svg)](https://www.npmjs.com/package/dsh-super-kanban)
[![MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/topmindspace/dsh-super-kanban/blob/main/LICENSE)

## 贡献者

- [@mufanmu](https://github.com/mufanmu) · [#3](https://github.com/topmindspace/dsh-super-kanban/pull/3)
- [@tangyixiao](https://github.com/tangyixiao) · [#7](https://github.com/topmindspace/dsh-super-kanban/pull/7)
- [@evgyur](https://github.com/evgyur) · [#8](https://github.com/topmindspace/dsh-super-kanban/pull/8)
- [@Doraemon-AGI](https://github.com/Doraemon-AGI) · [#16](https://github.com/topmindspace/dsh-super-kanban/pull/16)
- [@cinvymoe](https://github.com/cinvymoe) · [#21](https://github.com/topmindspace/dsh-super-kanban/pull/21)
- [@maxid](https://github.com/maxid) · [#31](https://github.com/topmindspace/dsh-super-kanban/pull/31)

[MIT License](https://github.com/topmindspace/dsh-super-kanban/blob/main/LICENSE) © topmindspace
