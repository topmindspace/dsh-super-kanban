# Super Kanban 质量审查

本页说明双端版本的复测方法与覆盖范围。正式版以 [发布记录](https://github.com/topmindspace/dsh-super-kanban/releases) 和市场索引为准。同版号的测试包可能来自不同源码，安装前请核对本次构建的摘要。

## 按目的选择入口

| 读者 | 先看什么 | 需要核对什么 |
| --- | --- | --- |
| 用户 | [日常使用](WORKFLOWS.md) · [双端选择](WORKSPACE.md) | 来源、目标项目、备份类型和当前宿主 |
| 贡献者 | [开发指南](DEVELOPMENT.md) · [架构](ARCHITECTURE.md) | 所改模块、原有数据兼容和双端交互 |
| 安全审查者 | [安全策略](../SECURITY.md) · [接口契约](CONTRACT.md) | 宿主权限、文件边界、模型请求和恢复事务 |
| 发布者 | [发布清单](RELEASE.md) · [市场索引](MARKET.md) | 包内容、真实安装、公开验包和索引顺序 |

## 可重复验证

在独立检出目录按[开发指南](DEVELOPMENT.md)安装浏览器和轻应用构建依赖。默认测试使用临时看板与合成会话，不应指向正在使用的个人资料。

```sh
npm run check:preview
npm test --prefix tests/browser
node platform/tests/browser.mjs
node platform/tests/cross-host.mjs
```

| 场景 | 核验要点 | 复测入口 |
| --- | --- | --- |
| 宿主权限 | DSH 拒绝非所有者，轻应用缺少回环保护则停止启动，未授权命令不可用 | `tests/host-entry.test.mjs`、`platform/tests/minimax.test.mjs` |
| 恢复和回收站 | 输入变化、跨窗冲突和批次不完整时停止，关联关系可恢复 | `tests/board-boundaries.test.mjs`、`tests/batch-recovery-durability.test.mjs` |
| 传包和文件 | 重放、暂停、写锁冲突、异步打包中途改动及交付副本回滚 | `tests/paired-sync.test.mjs`、`tests/board-package.test.mjs`、`tests/delivery-files.test.mjs` |
| 会话和研判 | 截断日志、多帧边界、来源变化、预算与验收分离 | `tests/sessions.test.mjs`、[多日回放](REPLAY.md) |
| 界面 | 两种语言、深浅色、320 像素窄屏、归档撤销和单侧缺失的同步预览 | `node tests/browser/run.mjs --list` 查看场景 |

## 本次验证范围

| 对象 | 结果 | 尚待确认 |
| --- | --- | --- |
| 未发布源码 · DSH [0.4.0-alpha.3](https://github.com/deepseek-ai/deepseek-harness/commit/aea4633933c8dbe57e6f1dec92d368e28f117ce4) 与 [0.4.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/commit/a27af8b2726eccfcbdbffc1c79b5100248bb81bc) | Linux、Node.js 24.22.3、两版官方 CLI 的独立 Web profile。检查匿名拒绝、建卡、Chromium 侧栏打开、重启回读，以及脚本链接、检查与卸载 | 桌面端、真实远程主机和模型 |
| DSH 0.4.0-alpha.2 | macOS arm64、Node.js 24.24.0、官方 CLI 隔离 Web 环境中安装、打开、保存、重启与卸载重装保留数据。文件接口已对照 [迁移说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-alpha.2/docs/upgrade-guide/v0.4.0-alpha.2/explicit-hostid-workspace-files/guide.zh.md)检查 | 原生桌面文件操作、真实远程主机和 Windows |
| DSH 升级 | 兼容两版插件的 0.3.0-rc.4 中，从 0.12.11 升到 0.13.0，回退、再次升级、恢复三份备份及核对附件均通过 | 在目标桌面客户端复查实际安装来源和按钮 |
| [后台作业回执](JOB-RECEIPTS.md) | 合成样例覆盖重跑、过期回执、错误绑定、关闭后停止读取，检查回执与人工验收分开 | 第三方工具导出和重跑联调 |
| MiniMax Code | macOS arm64 的 3.1.30 从 beta.13 升到 0.2.0，实测 Git 导入、权限、今日草稿、刷新和重启。再手动升级到 0.2.1，核对界面版本、旧卡保留和「允许同机配对」默认关闭 | 测试账号未开放作者市场，无法验证该渠道的自动更新。Windows 桌面和真实模型待验 |

### 本轮宿主契约核对

从 [alpha.2](https://github.com/deepseek-ai/deepseek-harness/commit/22f5e5ba5fe4990824a6d5101e75d752763d9ac0) 到 alpha.3，[LLM 迁移](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-alpha.3/docs/upgrade-guide/v0.4.0-alpha.3/llm-type-map-declarations/guide.zh.md)涉及 TypeScript 声明合并。看板使用运行时的 `ctx.llm`，没有扩展类型映射。侧栏滚动样式变化保留了看板注册的插槽。rc.1 的引导文案更新不改变插件契约。两版继续使用 `auth: "required"` 与 owner 校验、四个客户端注入项、工作区文件位置对象和 profile 的依赖与 bundles 注册。[宿主检查](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/packages/boot/app-boot/src/plugin-compatibility.ts)包含预发布版本，只追加已核对的精确版本。

MiniMax 的配对授权与临时存储分别验收。用 `tests/paired-sync.test.mjs` 核对旧配对、撤权、重启和未授权拒绝，用 `tests/board-package.test.mjs` 核对在未开启配对时导出、解密、预览失败与恢复的暂存位置和清理。新的暂存行为仅在开发构建中验证，社区投稿与正式包需单独核对。

## 发布前另验

真实 DSH 和 MiniMax Code 客户端各自安装、升级、重启与回退。用专用测试数据检查登录、授权撤回、跨日休眠、Windows 缩放、剪贴板和大文件空间不足。跨设备手动传包需核对两台设备的序号、重放拒绝和冲突选择。模拟模型不能衡量线上模型准确率，模拟回环保护不能证明特定桌面版本的运行时配置。公开分发前按发版清单单独记录这些结果。
