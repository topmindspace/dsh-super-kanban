# Super Kanban · 个人 AI 项目看板

**简体中文** · [English](https://github.com/topmindspace/dsh-super-kanban/blob/main/README.en.md) · [安装与升级](#安装与升级) · [50 秒演示](https://topmindspace.github.io/dsh-super-kanban/#demo) · [使用指南](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.md)

把几次对话里的进展记到同一张任务卡。打开「今日」决定先做什么，在「项目」看哪件事卡住了，到「等我处理」核对交付。**手动记任务、拆清单和验收都不需要模型。**

[![Super Kanban · 你的个人 AI 项目看板。观看 DeepSeek Harness 插件与 MiniMax Code 轻应用的 50 秒同屏演示](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/cover.png)](https://topmindspace.github.io/dsh-super-kanban/#demo)

视频里的「河畔夜市」是虚构示例，安装后不会自动创建。演示使用开发预览，项目、会话和 AI 回复为模拟。[复制示例清单](https://topmindspace.github.io/dsh-super-kanban/#examples) · [看截图](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/SCREENSHOTS.md)

## 安装与升级

选你常用的一端就行。两端独立安装，数据默认分开保存。**升级前先暂停配对，导出完整备份**。旧版只有 JSON 导出时，另存交付文件。升级后先核对版本和一张旧卡，再恢复同步。

### DeepSeek Harness（DSH）

适合自动跟进工作区会话、处理审批和验收文件。

1. **已发布版**　在「插件 → 添加插件」输入 `dsh-super-kanban`。也可以在「插件 → 发现」添加下方索引，选择兼容版本。
2. **打开**　安装并启用，刷新窗口，点左侧「任务看板」。
3. **升级**　在插件详情核对目标版本，点「升级」或「更新」。没有按钮时，备份后按原来源重装兼容版本。本地链接只需更新原目录后重启。[升级与回退步骤](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md#3-更新插件升级)

```text
https://topmindspace.github.io/dsh-super-kanban/index.json
```

> **使用 DSH 0.3.0-rc.5 或 0.4.0-alpha.1 / alpha.2？** 已发布的看板 `0.12.11` 尚未声明支持这些版本。试用预览时，在「添加插件」粘贴 `https://github.com/topmindspace/dsh-super-kanban` 并核对提交，或选择包含适配代码的本地根目录。[预览安装与版本核对](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md)

### MiniMax Code 桌面端

适合在本地对话旁提取进展，确认后再更新任务。需要客户端 `>=3.1.20`。**轻应用 `0.2.0-beta.14` 仍在测试，尚未上架。**

1. **安装**　拿到成品目录链接后，在「插件市场 → 创建 → 轻应用 → 从 Git 仓库导入」预览并核对权限。已有测试包时，可把校验过的 `super-kanban.zip` 交给智能体安装。只有源码时，先按[轻应用指南](https://github.com/topmindspace/dsh-super-kanban/blob/main/platform/minimax/README.zh-CN.md)构建。仓库首页和源码模板都不能直接导入。
2. **打开**　在「轻应用 → 已安装 → Super Kanban」点「使用」。要绑定对话，在已有本地对话右侧选「添加标签页 → 轻应用 → 我的轻应用」。
3. **升级**　Git 导入固定在当次提交，重复导入可能重名。手动升级先退出客户端，保留备份，用新成品替换整个插件目录。作者市场仍在试验，开放后可在「管理 → 市场」检查更新。[安装、更新与卸载](https://github.com/topmindspace/dsh-super-kanban/blob/main/platform/minimax/README.zh-CN.md#升级和卸载)

## 第一次使用

- **先记一件事**　在「今日」输入“确认周五场地”，回车保存。收到答复后打开原卡，点「补充进展」。
- **试一个示例项目**　在「项目」新建「河畔夜市」，点「拆分项目」，粘贴[三项示例任务](https://topmindspace.github.io/dsh-super-kanban/#examples)，选「逐行列任务」。确认添加后会写入你的看板。
- **只想看看效果**　空看板的「项目 → 用示例项目体验复盘」使用三条虚构任务，关闭后不留卡片。请求 AI 复盘可能消耗额度。

## 会读取哪些数据？

DSH 新看板默认用本机规则扫描会话，可在「看板设置」关闭。让模型参与扫描需另开「使用 AI 分析会话」。MiniMax 默认关闭跟踪，读取对话的授权覆盖**全部对话**。只记待办无需授予该权限。发送给模型前请核对内容和接收方。

[从其他工具建卡](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/LOCAL-TOOLS.md) · [迁移与同步](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.md#把进度带到另一个应用) · [常见问题](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/TROUBLESHOOTING.md) · [安全与隐私](https://github.com/topmindspace/dsh-super-kanban/blob/main/SECURITY.md)

<details>
<summary>开发预览兼容范围与贡献入口</summary>

DSH 插件 `0.12.12` 尚未发布。发布后才能用 `dsh-super-kanban@0.12.12` 安装。源码要求 Node.js `>=22.19.0`，桌面版自带运行时，独立 CLI 另看[版本对照](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md#桌面版与独立-cli-的-node-版本)。

当前源码声明的 DSH 范围为 `>=0.2.1-rc.5 <0.3.0-0 || 0.3.0-rc.1 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4 || 0.3.0-rc.5 || 0.4.0-alpha.1 || 0.4.0-alpha.2`。

[已发布版本](https://github.com/topmindspace/dsh-super-kanban/releases) · [更新记录](https://github.com/topmindspace/dsh-super-kanban/blob/main/CHANGELOG.md) · [贡献指南](https://github.com/topmindspace/dsh-super-kanban/blob/main/CONTRIBUTING.md) · [开发与测试](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/DEVELOPMENT.md) · [投稿与发布](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/RELEASE.md)

</details>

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
