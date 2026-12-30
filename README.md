# Super Kanban · 个人 AI 项目看板

**简体中文** · [English](https://github.com/topmindspace/dsh-super-kanban/blob/main/README.en.md) · [安装与升级](#安装与升级) · [50 秒演示](https://topmindspace.github.io/dsh-super-kanban/#demo) · [使用指南](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.md)

写代码、写稿、做研究，用一块轻量的 AI 看板，从开工跟到交付。按项目目录找回不同智能体里的会话，把进展归到同一张任务卡上。**手动建卡、拆清单和验收都不需要模型。**

[![Super Kanban · 你的个人 AI 项目看板。观看 DeepSeek Harness 插件与 MiniMax Code 轻应用的 50 秒同屏演示](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/cover.png)](https://topmindspace.github.io/dsh-super-kanban/#demo)

「河畔夜市」是虚构示例，安装后不会自动创建。[试试示例清单](https://topmindspace.github.io/dsh-super-kanban/#examples) · [看截图](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/SCREENSHOTS.md)

## 安装与升级

以下入口安装正式版。DSH 插件 `0.14.1` 和 MiniMax Code 轻应用 `0.3.1` 是[未发布的候选版](https://github.com/topmindspace/dsh-super-kanban/blob/main/CHANGELOG.md)。试装请用独立数据目录。仅切换 DSH 配置仍可能共用看板数据。

### DeepSeek Harness（DSH）

📦 **安装**　插件 → 添加插件 → 输入 `dsh-super-kanban@0.13.1`，安装后点「立即启用」。<br>
🚀 **打开**　刷新窗口，点左侧「任务看板」。<br>
🔄 **升级**　先备份。有「更新」就点它，没有就卸载旧插件，再按上面的方法安装。[升级指南](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md)

### MiniMax Code 桌面端

📦 **安装**　轻应用 →「创建」旁的下拉箭头 → 从 Git 仓库导入，粘贴下面的地址。

```text
https://github.com/topmindspace/dsh-super-kanban/tree/minimax-dist/super-kanban
```

🚀 **打开**　轻应用 → 已安装 → Super Kanban → 使用。<br>
🔄 **升级**　作者市场安装的，点「检查更新」。Git 导入的，请智能体帮你更新或[手动升级](https://github.com/topmindspace/dsh-super-kanban/blob/main/platform/minimax/README.zh-CN.md#升级和卸载)。

[下载 ZIP](https://github.com/topmindspace/dsh-super-kanban/releases/download/minimax-v0.2.2/super-kanban.zip) · [添加作者市场](https://github.com/topmindspace/dsh-super-kanban/blob/main/platform/minimax/README.zh-CN.md#安装) · 需要 MiniMax Code 3.1.20 及以上

### 🤖 也可以直接发给智能体

```text
请按 https://github.com/topmindspace/dsh-super-kanban 的说明，帮我安装或升级 Super Kanban。先确认我用的是 DSH 还是 MiniMax Code，已有数据先备份。核对正式版和权限后再装。
```

两端可单独使用，数据默认分开。升级前先暂停同步，导出完整备份。需要[回退](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md#4-回滚到旧版本)时，在独立目录恢复升级前的正常备份。

## 第一次使用

- **先记一件事**　在「今日」输入“确认周五场地”，回车保存。收到答复后打开原卡，点「补充进展」。
- **试一个示例项目**　在「项目」新建「河畔夜市」，点「拆分项目」，粘贴[三项示例任务](https://topmindspace.github.io/dsh-super-kanban/#examples)，选「逐行列任务」。确认添加后会写入你的看板。
- **只想看看效果**　空看板的「项目 → 用示例项目体验复盘」使用三条虚构任务，关闭后不留卡片。请求 AI 复盘可能消耗额度。

## 会读取哪些数据？

DSH 新看板默认用本机规则扫描会话，可在「看板设置」关闭。让模型参与扫描需另开「使用 AI 分析会话」。MiniMax 默认关闭跟踪，读取对话的授权覆盖**全部对话**。只记待办无需授予该权限。发送给模型前请核对内容和接收方。

[从其他工具建卡](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/LOCAL-TOOLS.md) · [迁移与同步](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.md#把进度带到另一个应用) · [常见问题](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/TROUBLESHOOTING.md) · [安全与隐私](https://github.com/topmindspace/dsh-super-kanban/blob/main/SECURITY.md)

<details>
<summary>版本、兼容性与贡献</summary>

只输入 `dsh-super-kanban` 有时会装到旧版，建议复制上面的完整包名。MiniMax Code 轻应用 `0.2.2` 独立更新。源码开发需要 Node.js `>=22.19.0`。[独立 CLI 要求](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md#桌面版与独立-cli-的-node-版本)

插件 `0.13.1` 支持的 DSH 版本为 `>=0.2.1-rc.5 <0.3.0-0 || 0.3.0-rc.1 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4 || 0.3.0-rc.5 || 0.4.0-alpha.1 || 0.4.0-alpha.2 || 0.4.0-alpha.3 || 0.4.0-rc.1`。

**候选版 0.14.1 新增** DSH `0.4.0-rc.2 || 0.4.1-alpha.1`。正式版 0.13.1 不支持这两个宿主版本。两版官方 CLI 均要求 Node.js `^24.22.3 || >=26.13.1`。

DSH 会在加载前检查兼容范围，预发布版也参与匹配。我们逐版验证后才加入新的预发布版。在开发目录可运行 `node scripts/check-dsh-host.mjs <官方 npm CLI 路径>`，分别查看源码和已发布条目的准入结果。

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
