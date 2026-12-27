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

## 开发分支复核

从 `6a8858b` 继续，按可能造成的越界读取、误写和日常操作成本排序。以下使用云端 Linux 隔离目录、虚构会话与模拟模型。下方历次记录中的 macOS 桌面结果仅适用于当时的版本。

| 优先级与维度 | 复现和影响 | 修复与复测 |
| --- | --- | --- |
| P1 · 功能和权限 | 已排除工作区 A 与可见工作区 B 都登记同一会话，旧扫描能随清单顺序把它导入 B。A 的环境损坏时也能按工作目录落入 B | `sessions.test.mjs` 和 `service.test.mjs` 覆盖两种顺序、无效环境和修复后再扫。归属冲突时停止发现，不创建任务或会话缓存 |
| P1 · 操作流程 | 开启定时简报，清空时间再取消勾选，时间框锁定且无法保存，后台仍按旧计划运行。清除历史时若另一个窗口有更新，确认对象也可能改变 | 将停用意图与填写时间分开，保留已保存时间，禁止新增标题授权。确认绑定历史版本。`BriefDisable`、`BriefClear` 覆盖冲突、读取重试、取消和重新启用 |
| P2 · 性能 | 「今日」收起简报后每次筛选仍计算七天项目明细和排序 | 只汇总三个计数，展开再构建详情。`daily-brief.test.mjs` 对照完整结果，覆盖换日、筛选、编辑和实时信号 |
| P2 · 架构 | 定时历史、设置冲突和本次筛选共用一个文件，工作区索引与文件读取耦合 | 将调度控件拆入 `brief-schedule.js`，提取 `indexWorkspaceRegistry`。维持原 HTTP 接口、持久化格式和两端权限分工 |
| P2 · 测试质量 | MiniMax 串行场景先清除当天历史，后续场景等不到同日重建 | 用新的临时数据目录验证打包入口，保留清除后当天不再生成的规则。跨端检查覆盖冲突、暂停、双向传递和解除配对 |
| P2 · 界面和键盘 | 420 像素窄栏按钮分行，清单折叠后标题回车无反馈 | 按实际容器宽度排版。`CaptureReview` 核对回车展开、Esc 退回、草稿保留和显式保存 |
| P2 · 兼容性 | 官方 rc.1 对同版号源码与市场条目给出不同结果。单看版本号会误判已发布包 | [手动核对宿主](DEVELOPMENT.md#手动核对-dsh-宿主)调用对应的官方加载器，区分两个结果，版本落后时跳过试装。保留[精确预发布范围](MARKET.md#预发布版的准入) |

### 折叠简报筛选基准

在优化前的 `65b9af0` 与优化后各用同一份 `scripts/bench-today.mjs` 和各自构建的 `client.js`。按锁安装浏览器依赖，执行 `node scripts/bench-today.mjs`。Node.js 24.22.3，Chromium 156.0.8078.79，1280 × 820，DSH 模拟宿主。每次独立启动，预热 3 轮，记录 20 轮，重复 3 次。5000 张卡、200 个项目，每卡三条编辑记录。每轮输入「资料」「资料 49」「资料 4999」「NoMatch」再清空。测量输入事件到 React 提交的同步处理时间，不含布局、绘制和浏览器驱动开销。

| 指标（毫秒） | 优化前三次 | 优化后三次 | 中位数变化 |
| --- | --- | --- | --- |
| 每轮五次输入合计 p50 | 109.4 / 114.1 / 113.8 | 35.1 / 41.3 / 41.2 | 113.8 → 41.2，减少 63.8% |
| 每轮五次输入合计 p95 | 131.6 / 138.0 / 128.7 | 42.7 / 48.2 / 49.1 | 131.6 → 48.2 |
| 单次输入 p95 | 53.3 / 61.0 / 56.1 | 13.5 / 13.8 / 13.2 | 56.1 → 13.5 |

五次任务计数均为 4996、248、1、0、3333，昨日活动计数均为 2855、143、1、空范围、2858。耗时仅用于相同负载下比较。另用 `node scripts/bench-single-card.mjs . 1000 40` 抽测写入，p50 为 19.8 毫秒，其中序列化中位数 14.3 毫秒。后续可测更大看板和存储较慢的设备，先验证回滚与恢复成本再决定是否改动落盘方式。

### 本轮渲染与宿主边界

Chromium 中分别运行 DSH 模拟入口和打包的 MiniMax 入口，检查 320 像素深色英文、420 像素深色中文、1280 像素浅色中文、1680 像素浅色英文的建卡、步骤、抽屉和搜索。另测窄屏和宽屏的定时设置及取消清除。官方 rc.1 Web 使用独立所有者登录，验证侧栏和任务渲染。模拟的桌面权限、主题和按键仍需在两款桌面客户端实测。

## 历次验证范围

| 对象 | 结果 | 尚待确认 |
| --- | --- | --- |
| 0.13.1 发布前验证 · DSH [0.4.0-alpha.3](https://github.com/deepseek-ai/deepseek-harness/commit/aea4633933c8dbe57e6f1dec92d368e28f117ce4) 与 [0.4.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/commit/a27af8b2726eccfcbdbffc1c79b5100248bb81bc) | Linux、Node.js 24.22.3、两版官方 CLI 的独立 Web profile。检查匿名拒绝、建卡、Chromium 侧栏打开、重启回读，以及脚本链接、检查与卸载 | 桌面端、真实远程主机和模型 |
| DSH 0.4.0-alpha.2 | macOS arm64、Node.js 24.24.0、官方 CLI 隔离 Web 环境中安装、打开、保存、重启与卸载重装保留数据。文件接口已对照 [迁移说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-alpha.2/docs/upgrade-guide/v0.4.0-alpha.2/explicit-hostid-workspace-files/guide.zh.md)检查 | 原生桌面文件操作、真实远程主机和 Windows |
| DSH 升级 | 兼容两版插件的 0.3.0-rc.4 中，从 0.12.11 升到 0.13.0，回退、再次升级、恢复三份备份及核对附件均通过 | 在目标桌面客户端复查实际安装来源和按钮 |
| [后台作业回执](JOB-RECEIPTS.md) | 合成样例覆盖重跑、过期回执、错误绑定、关闭后停止读取，检查回执与人工验收分开 | 第三方工具导出和重跑联调 |
| MiniMax Code | macOS arm64 的 3.1.30 从 beta.13 升到 0.2.0，实测 Git 导入、权限、今日草稿、刷新和重启。再手动升级到 0.2.1，核对界面版本、旧卡保留和「允许同机配对」默认关闭 | 测试账号未开放作者市场，无法验证该渠道的自动更新。Windows 桌面和真实模型待验 |

### 本轮宿主契约核对

从 [alpha.2](https://github.com/deepseek-ai/deepseek-harness/commit/22f5e5ba5fe4990824a6d5101e75d752763d9ac0) 到 alpha.3，[LLM 迁移](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-alpha.3/docs/upgrade-guide/v0.4.0-alpha.3/llm-type-map-declarations/guide.zh.md)涉及 TypeScript 声明合并。看板使用运行时的 `ctx.llm`，没有扩展类型映射。侧栏滚动样式变化保留了看板注册的插槽。rc.1 的引导文案更新不改变插件契约。两版继续使用 `auth: "required"` 与 owner 校验、四个客户端注入项、工作区文件位置对象和 profile 的依赖与 bundles 注册。[宿主检查](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/packages/boot/app-boot/src/plugin-compatibility.ts)包含预发布版本，只追加已核对的精确版本。

MiniMax 的配对授权与临时存储分别验收。用 `tests/paired-sync.test.mjs` 核对旧配对、撤权、重启和未授权拒绝，用 `tests/board-package.test.mjs` 核对在未开启配对时导出、解密、预览失败与恢复的暂存位置和清理。0.2.2 起，传包所需的临时空间由轻应用数据目录所在的磁盘提供。社区投稿状态需单独核对。

## 发布前另验

真实 DSH 和 MiniMax Code 客户端各自安装、升级、重启与回退。用专用测试数据检查登录、授权撤回、跨日休眠、Windows 缩放、剪贴板和大文件空间不足。跨设备手动传包需核对两台设备的序号、重放拒绝和冲突选择。模拟模型不能衡量线上模型准确率，模拟回环保护不能证明特定桌面版本的运行时配置。公开分发前按发版清单单独记录这些结果。
