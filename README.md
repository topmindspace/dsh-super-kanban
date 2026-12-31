# Super Kanban · 个人 AI 项目看板

**简体中文** · [English](https://github.com/topmindspace/dsh-super-kanban/blob/main/README.en.md) · [安装与升级](#安装与升级) · [50 秒演示](https://topmindspace.github.io/dsh-super-kanban/#demo) · [使用指南](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.md)

写代码、写稿、做研究，用一块轻量的 AI 看板，从开工跟到交付。按项目目录找回不同智能体里的会话，把进展归到同一张任务卡上。**手动建卡、拆清单和验收都不需要模型。**

[![Super Kanban · 你的个人 AI 项目看板。观看 DeepSeek Harness 插件与 MiniMax Code 轻应用的 50 秒同屏演示](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/cover.png)](https://topmindspace.github.io/dsh-super-kanban/#demo)

「河畔夜市」是虚构示例，安装后不会自动创建。[试试示例清单](https://topmindspace.github.io/dsh-super-kanban/#examples) · [看截图](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/SCREENSHOTS.md)

## 安装与升级

两端独立发布，数据默认分开。**升级前先核对已装版本和目标正式版。** 版本不明、相同或目标更旧时，不要卸载或覆盖。确认目标版本更高后，暂停同步并导出完整备份。

### DeepSeek Harness（DSH）

📦 **安装**　从[安装页](https://topmindspace.github.io/dsh-super-kanban/#install)复制带版本号的完整包名。若版本与 [npm](https://www.npmjs.com/package/dsh-super-kanban) 的 `latest` 不一致，请先停下。只填 `dsh-super-kanban` 有时会装到旧版。在「插件 → 添加插件」粘贴完整包名，安装后点「立即启用」。<br>
🚀 **打开**　刷新窗口，点左侧「任务看板」。<br>
🔄 **升级**　在「插件 → 已安装」核对版本，点「更新」。没有按钮时，只有确认目标版本更高且兼容，才按[升级指南](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md)卸载重装。

### MiniMax Code 桌面端

📦 **安装**　轻应用 →「创建」旁的下拉箭头 → 从 Git 仓库导入，粘贴下面的地址。

```text
https://github.com/topmindspace/dsh-super-kanban/tree/minimax-dist/super-kanban
```

🚀 **打开**　轻应用 → 已安装 → Super Kanban → 使用。<br>
🔄 **升级**　作者市场安装的，点「检查更新」。Git 导入的，请智能体帮你更新或[手动升级](https://github.com/topmindspace/dsh-super-kanban/blob/main/platform/minimax/README.zh-CN.md#升级和卸载)。

**手动安装**　在 [Releases](https://github.com/topmindspace/dsh-super-kanban/releases) 选择最新的 `minimax-v` 正式版，从同一标签下载 `super-kanban.zip` 和 `super-kanban.zip.sha256`。校验通过后，核对包内 `.minimax-plugin/plugin.json` 的版本与标签一致。复现构建用同一标签的源码。

[添加作者市场](https://github.com/topmindspace/dsh-super-kanban/blob/main/platform/minimax/README.zh-CN.md#安装) · 需要 MiniMax Code 3.1.20 及以上

### 🤖 也可以直接发给智能体

```text
请按 https://github.com/topmindspace/dsh-super-kanban 的说明，帮我安装或升级 Super Kanban。先确认我用的是 DSH 还是 MiniMax Code，核对正式版和权限。已有安装时，只有确认目标版本更高并备份后才能升级。
```

已装更高版本的内部试装包时，先保存草稿、暂停同步、导出完整备份并完全退出两端。请用独立用户环境和全新数据目录试装，勿覆盖现有安装。仅切换 DSH 配置仍可能共用看板数据。需要[回退](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md#4-回滚到旧版本)时，在独立目录恢复升级前的正常备份。

## 第一次使用

- **先记一件事**　在「今日」输入“确认周五场地”，回车保存。收到答复后打开原卡，点「补充进展」。
- **试一个示例项目**　在「项目」新建「河畔夜市」，点「拆分项目」，粘贴[三项示例任务](https://topmindspace.github.io/dsh-super-kanban/#examples)，选「逐行列任务」。确认添加后会写入你的看板。
- **只想看看效果**　空看板的「项目 → 用示例项目体验复盘」使用三条虚构任务，关闭后不留卡片。请求 AI 复盘可能消耗额度。

**DSH 插件 `0.13.3` 和 MiniMax 轻应用 `0.2.4` 起**，在「今日 → 发现近期任务」一次查看多个工具近 7 天的会话标题。勾选推荐、核对项目再建卡，5 分钟内可撤销最近一批未改动、未被引用的新卡。也可在「更多看板操作 → AI 对话操作」开启一个项目的查询或建卡权限。[查看操作步骤](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.md#从多个工具批量建卡)

## 会读取哪些数据？

**候选版体验**　DSH 插件 `0.14.2` 和 MiniMax Code 轻应用 `0.3.2` 增加「跨工具发现」。在任务页或会话收件箱直接筛选会话、提取进展，也可按工具开启持续跟踪。AI 需单独授权，可只给建议，或在模型与本机证据一致时自动建待办、追加备注。服务停止时暂停，重启后补查近 7 天。

近期推荐在本机按标题生成，无需模型。AI 对话操作默认关闭。开启后，所有能调用看板工具的宿主对话都可获得所选范围的任务标题、编号和状态。开启新建权限后可直接建卡。在看板顶部可随时关闭，服务重启后权限失效。

DSH 新看板默认用本机规则扫描会话，可在「看板设置」关闭。让模型参与扫描需另开「使用 AI 分析会话」。MiniMax 默认关闭跟踪，读取对话的授权覆盖**全部对话**。只记待办无需授予该权限。发送给模型前请核对内容和接收方。

[从其他工具建卡](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/LOCAL-TOOLS.md) · [迁移与同步](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.md#把进度带到另一个应用) · [常见问题](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/TROUBLESHOOTING.md) · [安全与隐私](https://github.com/topmindspace/dsh-super-kanban/blob/main/SECURITY.md)

<details>
<summary>正式版示例与兼容范围 · 对应 2026-12-30 变更记录</summary>

DSH 插件 `dsh-super-kanban@0.13.3`，MiniMax Code 轻应用 `0.2.4`（[ZIP](https://github.com/topmindspace/dsh-super-kanban/releases/download/minimax-v0.2.4/super-kanban.zip) · [校验文件](https://github.com/topmindspace/dsh-super-kanban/releases/download/minimax-v0.2.4/super-kanban.zip.sha256)）。

插件 `0.13.3` 支持的 DSH 版本为 `>=0.2.1-rc.5 <0.3.0-0 || 0.3.0-rc.1 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4 || 0.3.0-rc.5 || 0.4.0-alpha.1 || 0.4.0-alpha.2 || 0.4.0-alpha.3 || 0.4.0-rc.1 || 0.4.0-rc.2 || 0.4.1-alpha.1`。

DSH `0.4.0-rc.2` 和 `0.4.1-alpha.1` 的官方 CLI 均要求 Node.js `^24.22.3 || >=26.13.1`。

**仅限候选版 0.14.2** DSH `>=0.2.1-rc.5`。后续正式版和预发布版均可尝试加载，具体功能取决于宿主接口和授权。已核验版本单独记录。已发布包仍使用上面的范围。

</details>

<details>
<summary>开发与贡献</summary>

源码开发需要 Node.js `>=22.19.0`。[独立 CLI 要求](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md#桌面版与独立-cli-的-node-版本)

在开发目录可运行 `node scripts/check-dsh-host.mjs <官方 npm CLI 路径>`，分别查看源码和已发布条目的准入结果。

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
