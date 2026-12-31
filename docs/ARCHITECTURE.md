# 架构说明

开发树共用任务逻辑和界面。两个应用分别安装、启动和存储。下图中的服务与数据目录在每端各有一份，跨端交换需要用户主动发起或配对。

```mermaid
flowchart TD
  D["DSH 插件 · client.js"] -->|"Owner API / SSE"| H["index.mjs"]
  M["MiniMax · 打包页面与桌面接口"] -->|"本机 HTTP"| W["miniapp/node/server.mjs"]
  W --> R["board-runtime.mjs · 独立端能力清单"]
  H --> S["service.mjs · 每端独立实例"]
  R --> S
  H --> T["DSH 会话、外部索引、模型"]
  S --> B["store.mjs · 看板、回收站与恢复点"]
  S --> F["delivery-files.mjs · 手选文件副本"]
  S --> C["简报、备份调度与各端历史"]
  S --> P["board-package.mjs · 预览与提交"]
  P --> X["portable-state.mjs / sync-plan.mjs / sync-ledger.mjs"]
  X --> E["手动文件或同账户配对交换"]
```

## 修改一项功能时需要一起检查的边界

| 边界 | 约定 | 核对入口 |
| --- | --- | --- |
| 浏览器装配 | DSH 交付单文件，独立版复用共享区段。导航保留已保存的视图键，表单独立管理尚未提交的内容 | [装配](../scripts/build-client.mjs) · [导航](../client/board-navigation.js) · [新建](../client/new-task.js) |
| 行动与结论 | 用户验收与版本决策分开。版本身份和可执行动作由服务和界面共享，提交再校验修订。筛选仅影响展示与引用范围 | [任务信号](../client/task-signal.js) · [版本](../server/delivery-versions.mjs) · [记忆](../client/project-memory.js) |
| 草稿与权限 | 页面、会话、项目各自持有输入。隐藏面板暂停界面读取，服务端授权调度独立运行。客户端给出原因，服务端对命令再检查 | [看板读取](../client/board-data.js) · [建卡](../client/task-create.js) · [独立端](../server/board-runtime.mjs) |
| 人工修改 | 普通编辑、拖动换列与合并同步使用共享的人工变更记录。会话新建、关联和更新均核对已审阅的回合。失败时保留旧状态和输入 | [存储](../server/store.mjs) · [会话](../server/session-capture.mjs) · [同步](../server/sync-plan.mjs) |
| 交换和回退 | 看板与手选副本分开存放。回退看板保留新增副本。手动与自动快照分别保留，配对状态、简报及定时设置各归原应用 | [交换与校验](../server/board-package.mjs) · [后台同步](../server/paired-sync.mjs) · [跨端回归](../platform/tests/cross-host.mjs) |

### 从会话证据到用户决定

| 入口 | 本机和模型分别做什么 | 哪一步会改变数据 |
| --- | --- | --- |
| [会话收件箱](../client/session-inbox.js) | [共享规则](../server/session-insights.mjs)提取目标、进展、待办与引用。仅 MiniMax 原生会话支持手动 AI 提炼。前文粘贴和编辑不进入模型输入 | 确认创建、关联或更新时检查归属和版本。已关联的完成或归档任务直接回看原卡 |
| [DSH 扫描](../server/analyzer-rules.mjs) | 和收件箱共用 `verificationState`。区分未执行、失败和零失败。独立决定是否提示验收。可选[模型分析](../server/analyzer-llm.mjs)校验结构、模板和拆分标题 | 扫描按策略合并。首次同名拆分退回规则结果，既有多卡需能确认对应关系。保留人工修改 |
| [跨工具跟踪](../server/intake-watch.mjs) | 服务启动及每 5 分钟由[发现服务](../server/recent-intake.mjs)检查近 7 天活动。最多 8 轮，每轮每工具最多 3 个目录或分页。跟踪文件保留本机授权、计数、活动指纹、时间、已看状态、建议类别和卡片对应关系等，最多 2000 条 | 仅跟踪时不提取问答。授权与记录不进备份或同步。看板恢复或清空时，随状态原子轮换本机 `intakeEpoch`，启动时忽略代际不符的跟踪记录。日常同步不轮换。撤销时中止在途工作并清除对应记录，已保存卡片保留 |
| [跨工具手动研判](../client/intake-advisor.js) | 每次最多勾选 12 条可见会话。手动和自动共用[多轮筛选](../server/intake-context.mjs)，在适配器可读历史内（至多 100 轮）合并重复内容，按篇幅选取当前目标的请求、纠正和进展。手动研判在历史不可用时可明确标示仅核实最近一轮，孤立的“继续”不送模型。预览后发送过滤摘录、标题和每条至多两张相关在办卡的必要字段 | 先在本机检查未过滤请求的外发和写卡限制。手动请求在 MiniMax 由宿主发送时选择模型。用户核对建议，[正文服务](../server/transcript-review.mjs)按原读取范围复核全部问答版本与卡片修订。超出当前目标的旧内容不作证据。失效后可放弃建议重新核对 |
| [跨工具自动研判](../server/intake-automation.mjs) | 本机授权绑定工具范围、模型与可发送内容。仅处理授权后的新活动，按[研判策略](../server/intake-policy.mjs)匹配同项目任务。每日条数默认 12，可选正整数或不限制条数。领取时计数，失败也计入，调额保留当天用量。每次按时间与额度处理，余下排队，未决请求不自动重试 | 建议模式不写卡。自动写卡要求模型高把握与本机证据一致，复核授权、模型、历史、目录对应的项目及任务修订。原先未归属的目录也要核对。低置信度、已取消或资料不完整时转人工核对。新卡使用本机提取的标题与摘要，已有卡只追加备注。目标变化、匹配冲突或信息不足留待复核 |
| 自动研判的模型请求 | 新授权可发送会话标题、按篇幅选取的过滤问答和至多两张匹配卡的必要字段。DSH 仍检查 AI 开关和每日总预算，旧授权保持最多 4 轮。[MiniMax](../platform/minimax/miniapp/node/intake-model.mjs)还可只发送数字和标记，旧授权保留该模式。宿主限流和额度仍适用 | MiniMax 主智能体可能已有文件和工具权限，宿主可能保留研判会话。看板在研判期间暂停自己的 MCP 工具，拒绝工具授权请求，收到工具事件时尝试停止研判。已获授权的操作仍可能执行。超时、取消后未获结束确认时保持工具暂停，明确提示等待或重启 |
| [今日排序](../client/today-advisor.js) | 最多 12 项，只传编号、日期和限定的排序因素。标题对照留在本机。编号不唯一或理由无法核对时整组不采用 | 用户采用后改变今日重点，任务本身与优先级不变。起草计划和发出指令仍是独立操作 |
| [项目复盘](../client/project-review-modal.js) | 以本地日历、当前范围和版本快照核对结果。只在单项目明确勾选时附上记忆原文。整段回显、连续重复内容回退到本机复盘 | [跨项目行动](../client/portfolio-review.js)逐条匹配，含糊建议不提供转任务操作。用户确认后才创建跟进任务 |

DSH 的手动排序、复盘走看板快聊通道。MiniMax 的提炼、排序、复盘和记忆精简通过[宿主接口](../platform/web/sessions.js)请求。宿主不响应取消时，界面停止等待并忽略迟到事件。取消无法保证撤销已计费用量，也无法隔离宿主已有的工具权限。

### 跨窗口操作的三个边界

1. 确认框绑定打开时的任务、创建时间和更新时间。验收与删除在服务端重新核对，批量命令在写第一项前检查全部目标。回收站撤销另用该次删除的凭据。协议兼容范围见[命令说明](CONTRACT.md)。
2. 只读、失权和临时断线分别处理。只读阻止修改，仍允许查看和取消。会话权限失效时清除受限内容。普通读取失败保留可重试输入。定时设置冲突时先比较两个版本，只有明确保存才写入。
3. 收起侧栏暂停对应的界面轮询。简报收起时只读取摘要，展开内层设置才读取历史。不要把此生命周期传给已授权的服务端调度。页面恢复可见时重新核对当前来源。

`client/brief-schedule.js` 独立维护全看板定时设置和历史。停用草稿沿用已保存时间，允许收回展示权限。遇到版本冲突时先只读刷新，选择保留后才采用最新版本号和停用时间。清除历史绑定首次确认的版本，折叠、失活或版本变化会撤销确认。服务端仍检查 `expectedRevision`。

`client/daily-brief.js` 负责本次筛选。折叠时用 `WeakMap` 按任务对象缓存昨天活动、当天到期和待处理标记，在本轮筛选范围内去重计数。任务投影和实时信号按对象替换，任一变化重算该卡。昨日或今日的本地零点变化时清空缓存。展开时才按共享的活动和验收规则生成七天详情。新增可变输入时要同步更新缓存失效条件和结果对照测试。

以下 DSH 专项说明适用于全局看板、侧栏、会话页头和悬浮面板。独立端的对话授权、分发与验证见[个人工作台](WORKSPACE.md)。

设计原则：

- **运行时零第三方依赖**。Host 直接加载 Node 模块，DSH 加载仓库随包提供的 `client.js`。开发时使用 Node 脚本组装浏览器源码。
- **浏览器半边只通过 HTTP API 访问 host**：通过浏览器文件选择器读取用户选定的文件，模型与索引访问均由 host 管理。
- **分析永远可降级**：规则引擎是基线，LLM 只是增强；任何 LLM 失败都不影响看板。
- **模型由 DSH 提供**：AI 研判不直连任何模型端点，统一经 DSH 原生 LLM 服务（`ctx.llm`）发起；
  模型目录、默认模型、第三方 provider 与凭证全部由 DSH 管理，看板只做「目录消费者」。
- **本机优先**：任务、项目、备注与快照保存在本机。模型调用按用途发送摘要、选中的润色草稿或快聊内容，接收方为 DSH 配置的模型服务。

## 双端运行与数据交换

MiniMax 的入口在 `platform/minimax/miniapp/node/server.mjs`。宿主负责每个进程的访问保护。轻应用在匿名探测被拒绝后才开放路由。`platform/web/build.mjs` 从共享客户端装配页面，`platform/web/minimax.js` 和 `platform/web/sessions.js` 适配授权与对话。`platform/scripts/` 生成和复核 ZIP，`platform/tests/` 验证打包后的服务及跨端行为。

| 领域 | 服务端模块（server/） | 客户端模块（client/） |
| --- | --- | --- |
| 宿主与视图范围 | board-runtime.mjs、native-schedules.mjs、native-session-ownership.mjs | board-boundary.js、workbench-scope.js、native-schedules.js、native-session-review.js |
| 会话证据与人工提取 | agent-log-index.mjs、agent-log-transcript.mjs、manual-transcript.mjs、session-plan.mjs、session-task-read.mjs | session-feed.js、session-history.js、session-insights.js、session-review.js、progress-update.js |
| 计划与复盘 | project-plan.mjs、portfolio-actions.mjs、todo-progress.mjs、portable-handoff.mjs | today.js、personal-tasks.js、personal-workspace.js、project-planner.js、project-match.js、project-review.js、review-facts.js、memory-candidates.js |
| 交付与验收 | acceptance.mjs、delivery-versions.mjs、delivery-files.mjs | deliveries.js、delivery-archive.js、markdown.js |
| 备份、简报和独立调度 | brief-events.mjs、brief-once.mjs、brief-schedule.mjs、schedule-time.mjs、backup-agent.mjs、backup-once.mjs、backup-schedule.mjs | daily-brief.js、brief-schedule.js、backup-agent.js |
| 包与配对 | private-sidecar.mjs、package-lock.mjs、board-package.mjs、restore-policy.mjs、paired-relay.mjs、paired-sync.mjs、sync-plan.mjs、sync-ledger.mjs | board-package.js、paired-sync.js |

两端各自持有服务和存储。接收整包前核对来源、序号、版本与文件绑定。存在需裁决的字段时整包等待，避免用户取消后留下半份更新。独立端不继承 DSH 连接、AI 设置或宿主权限。手动保留本机的普通字段需要在下一次交换中回传，受保护的验收和归档决定由两端分别保留。

## 仓库结构

| 路径 | 职责 |
| --- | --- |
| `index.mjs` | Host 入口：挂载 `/super-kanban/api` 前缀路由，校验 owner 身份，启动/停止服务 |
| `client.js` | 浏览器半边：单文件 bundle，注册面板 / 入口 / 右侧栏 tab / 会话头部按钮 |
| `client/` | 浏览器源码（经零依赖 `scripts/build-client.mjs` 与 `locales/en.mjs` 装配为 `client.js`）：<br>核心与宿主桥接：`main.js`、`host-bridge.js`、`board-data.js`、`approvals-data.js`、`ai-catalog.js`、`ui-primitives.js`、`board.css`<br>页面与视图：`board-page.js`、`board-columns.js`、`task-views.js`、`projects.js`、`timeline.js`、`maintenance.js`<br>任务与交互：`task-create.js`（手动建卡回执与重试）、`task-drawer.js`、`continuation.js`、`approvals-ui.js`、`floating-panel.js`、`idea-pad.js`、`quick-chat.js`、`settings-modal.js`、`task-signal.js`、`task-search.js` |
| `server/service.mjs` | 服务主协调器：路由分发、状态编排、扫描生命周期与命令入口 |
| `server/sse.mjs` | SSE 订阅通道管理与状态变更广播（`GET /events`） |
| `server/ai-route.mjs` | 共享 AI 模型解析、DSH 模型目录缓存与 `GET /ai/models` 路由 |
| `server/ai-budget-ledger.mjs` | 仅保存本地日期和已预留的逻辑调用次数，不保存提示词或会话内容 |
| `server/continue-prompt.mjs` | 续做草稿本地模板构建（目标、验收条件、未完成项与交付物） |
| `server/task-merge.mjs` | 显式任务合并、历史与验收条件归集、撤销合并与冲突检测 |
| `server/local-source-commands.mjs` | 本地外部工具的 `source.*` 命令处理器与会话关联/凭据事务 |
| `server/ideas.mjs` | 灵感便签命令、并发版本校验与转任务事务 |
| `server/source-records.mjs` | 来源标识、目录与记录归一化（存储层和工具适配器共用） |
| `server/board-response.mjs` | 看板快照、展示投影与 HTTP 条件读取（ETag / 304） |
| `server/scan-task-index.mjs` | 扫描期间按任务 ID、会话绑定和验收归属查找任务，命令提交后按需重建 |
| `server/local-sources.mjs` | 只读来源调度、限时工作线程、授权时间窗口、查询与分页 |
| `server/sqlite-adapters.mjs` | Codex、OpenCode、WorkBuddy 和 Antigravity 的索引定位、可见性条件、时间字段与目录解析 |
| `server/minimax-source.mjs` | MiniMax 本地 SQLite 版本、可见性和项目归属校验。只在明确选择或已授权的连接中使用 |
| `server/dsh-local-index.mjs` | 轻应用侧按工作区登记和投影查找 DSH 会话，验证日志身份，不加载事件正文 |
| `server/external-turn.mjs` | 只接受服务端从本次列表解析的记录。工作线程前后校验目录、身份和可见性，输出经处理的提议和瞬时摘要 |
| `server/dsh-transcript.mjs`、`server/minimax-transcript.mjs`、`server/tool-transcripts.mjs`、`server/workbuddy-transcript.mjs` | 按各自的会话身份、序列与完成标记复核单轮或完整问答。缺少归属、超限或失败时拒绝降级到旧回复 |
| `server/antigravity-transcript.mjs` | 内嵌于客户端的纯函数。只对显式选择或粘贴的 JSONL 检查序号、角色、时间和成对文本，跳过系统上下文及内部字段。无文件定位与网络权限 |
| `server/session-insights.mjs` | 工作线程和浏览器共用纯函数。按目标划分历史建议，追踪取消、重提和撤回，不把旧进度当作当前进度。粘贴的带角色问答及 Antigravity 选段只在浏览器解析 |
| `server/transcript-review.mjs`、`client/transcript-review.js` | 同一弹窗内核对字段。短时凭据绑定来源和原卡版本。保存前重新验证，在同一事务中复用建卡与更新逻辑 |
| `server/external-import.mjs` | 轻应用独立的三步选择与建卡。服务端签发短时选择标识，提交前重查并核对身份、时间和标题 |
| `server/sessions.mjs` | 会话扫描与解析：发现、zstd 解压、事件解析、摘要 / 证据 / 子任务 / 产物提取 |
| `server/session-sqlite.mjs` | 只读访问 DSH 第 3 版 SQLite 数据库，校验会话身份、分支、事件编码和版本 |
| `server/session-goal.mjs` | 解析目标投影与日志变更，统一旧格式和 v4 的目标阶段 |
| `server/claude-index.mjs` | 在外部来源工作线程内按文件名与首个主会话目录核实 Claude Code 会话，限量读取标题 |
| `server/analysis-text.mjs` | 在生成研判摘录、绑定卡片提示和纠错请求时遮盖常见凭据，保留本地证据 |
| `server/analyzer-rules.mjs` | 从解析结果推导任务、状态、进度、问题、优先级。`trustedAnalysis` 在写卡前核对模型建议与原生证据 |
| `server/native-llm.mjs` | 惰性获取 DSH 模型服务、选择推理设置、读取流式输出和映射用量 |
| `server/analyzer-llm.mjs` | 可选 LLM 引擎，负责研判提示词、JSON 提取、重试与预算 |
| `server/quick-chat.mjs` | 快聊模型调用，负责各模式的提示词、参考资料校验、流式 HTTP 响应、并发、断开取消和限时 |
| `server/projects.mjs` | 项目、日期及任务规划字段的存储格式与文本上限 |
| `server/backup-file.mjs` | 网页备份 JSON 的字节计量、文件摘要及有界导出；兼容旧版 JSON 文件 |
| `server/session-reads.mjs` | 限并发会话查询线程、磁盘查询超时与取消、短期共享发现索引 |
| `server/session-exclusions.mjs` | 原生 DSH 忽略和删除后排除的去重、查找与持久保留；恢复记录仍独立限量 |
| `server/store.mjs` | 持久化：`state.json` / `sessions-cache.json`，原子写、裁剪、版本迁移、损坏恢复 |
| `server/auth.mjs` | owner 鉴权决策表：优先校验 宿主 `WebServer` 传入的 `PeerScope`，旧版回退 `connection.admit()`；非 owner / 已中止 / 畸形输入一律 fail-closed |
| `server/task-relations.mjs` | 任务关系原始校验、按类型线性检测备份关系环、问题文本标识 |
| `server/http.mjs` | HTTP 公共设施：JSON 响应、受控请求体读取、错误分类、id / 载荷校验 |
| `server/i18n.mjs` | 无依赖翻译器与请求级语言上下文，供服务端和 `scripts/build-client.mjs` 共用 |
| `server/locale.mjs` | 从 DSH profile / home 的 `cordis.patch.yml` 读取持久语言偏好与请求头语言解析 |
| `server/text-projection.mjs` | 可选本机私有展示翻译投影（只读投影，不改写权威存储与证据） |
| `server/titles.mjs` | 标题相似度：为用户发起的相似任务查询提供确定性的纯字符串打分 |
| `locale/` | 插件市场与 DSH 插件页的中英元数据（`zh.json` / `en.json`） |
| `locales/en.mjs` | 单一来源的英文文案目录（经 `scripts/build-client.mjs` 嵌入 `client.js`） |
| `cordis.patch.yml` | Cordis bundle patch：只把 host 插件 insert 进 profile，**不含 `config:` 块**；看板设置来自 `state.json`（设置页） |
| `install.sh` / `uninstall.sh` | 把仓库链接进 DSH profile / 定向移除本插件的依赖与 bundle 条目 |
| `scripts/` | i18n 嵌入检查、校验、文档检查、版本一致性、隐私扫描、市场索引生成、发布辅助 |
| `tests/` | 使用 `node --test` 的零依赖回归套件，覆盖存储、研判、会话、宿主适配、客户端、安装及发布等路径与 `tests/browser/` Chromium 端到端回归套件 |
| `docs/` | 公开文档（含 `LOCALIZATION.md`、`plugin/` 详情页）、截图、GitHub Pages 落地页（`index.html`）与插件市场索引（`index.json`） |
| `.github/` | CI、发布工作流、Dependabot、Issue/PR 模板 |
| `CHANGELOG.md` | Keep a Changelog 格式的版本变更记录 |

> npm 发布包由 `package.json` 的 `files` 声明，包含 Host 与客户端、语言包、插件详情页 `docs/plugin/`、图标和更新日志。CI 校验打包结果，并在 `docs/` 下只允许插件详情页和同名市场图标。

## Host 半边

### 入口与鉴权（`index.mjs`）

1. 创建 `createKanbanService({ ctx })`，通过 `ctx.effect` 管理服务生命周期；
2. `ctx.inject(["connection", "webServer"])` 后，把 `/super-kanban/api` 注册为 `auth: "required"` 的前缀路由；
3. 每个请求先经过 `server/auth.mjs` 的 `ownerAdmission(connection, req, peer)`：按实际宿主契约优先校验 `WebServer` 第 3 参数传入的 `peer`（要求 `principal.kind === "owner"` 且 `!peer.signal?.aborted`，非 owner 直接 403 且绝不回退），在旧版 2 参数 `WebServer`（`peer === undefined`）中回退调用 `connection.admit(req)`；admission 拒绝、抛错或返回非预期结构时统一 fail-closed 并附带本地化错误说明；
4. 路由处理统一交给 `service.handle(req, res, { route, url, method })`，错误不会打穿 host。

插件不监听独立端口。Web 地址能否从本机以外访问取决于 DSH 的监听与网络配置，不是插件的保证；不论访问地址如何，路由都要求宿主认可的 owner。

### 扫描流水线（`service.mjs` + `sessions.mjs` + `scan-task-index.mjs`）

```mermaid
flowchart LR
  Discover["1. 会话发现<br/>workspace.json + sessions + projcache"] --> Sig{"2. 签名比对<br/>sessions-cache"}
  Sig -->|"未变化"| Skip["跳过解析"]
  Sig -->|"新增 / 变化 / 待应用"| Parse["3. zstd 多帧解压与解析<br/>扫描专用 worker · 压缩文件≤64MiB"]
  Parse --> Rules["4. 规则引擎基线<br/>analyzer-rules.mjs"]
  Rules --> Gate{"5. AI 门控与预算<br/>ai-route.mjs"}
  Gate -->|"通过且在预算内"| LLM["DSH 原生 LLM<br/>digest≤1.5KB · ≤3次尝试"]
  Gate -->|"关闭 / 不可用 / 超预算"| Fallback["沿用规则结论<br/>未研判会话顺延下次"]
  LLM -->|"成功"| Merge["6. 合并落卡<br/>scan-task-index + 用户锁定保护"]
  LLM -->|"失败 / 超时(冷却5m)"| Fallback
  Fallback --> Merge
  Merge --> Save["7. 原子写 state.json<br/>SSE 推送 + 条件轮询刷新"]
```

### 看板内知情审批数据流

从 DSH 0.3.0-rc.3 起，电脑操作请求可携带自动拒绝期限。审批卡订阅当前问题的 `snapshot().autoReject`，倒计时更新只重绘卡片。主动查看会请求宿主取消该项超时。宿主确认前保留倒计时，提交前重新校验通道与期限。普通提问、首次使用说明和历史答案不触发此操作。

```mermaid
sequenceDiagram
  participant DSH as DSH 宿主事件 / useSessionStatus
  participant Host as Host · index.mjs / service.mjs
  participant UI as 看板前端（全局/右侧/抽屉/悬浮）
  DSH-->>Host: session/event (tool/call, workspace-root/change)
  Host->>Host: 预裁剪写入有界实时 LRU (200)
  DSH-->>UI: pending (approval / plan-review / question)
  UI->>Host: GET /super-kanban/api/session/:id/tool-call?callId=...
  Host-->>UI: 返回命令 / 工作目录 / 越权理由（缓存未命中回退日志）
  UI->>DSH: 用户确认后调用原生 pending.answer(...)
```

关键行为：

- **会话锚点**：自动任务以来源会话为种子生成稳定 ID，显式关联优先。相似标题仅用于用户查询，扫描不自动合并任务。
- **自动任务标题**：跟随主来源会话的最新标题。用户编辑过的标题（`lockedFields` 含 `title`，或旧数据中已不同于占位 / 上次会话标题的）和手动任务的标题不会被覆盖；多会话任务只跟主会话，辅助会话改名只更新 `sessions[].title`。旧版缓存若把占位标题写进了解析结果，升级后第一次增量扫描会重新解析一次（`meta.titleRev`），不触发额外的 AI 研判。
- **插件后台维护会话过滤**：顶层会话若在首次助手回复前出现独占首行的委托标记（如 `[dsh-mnemon:delegated review]`），解析器记录 `delegatedTask` 并将其排除出 `users`，从而阻断自动建卡、证据归集与审阅条钉卡。旧缓存通过 `meta.delegatedRev` 触发一次重分类（含活跃旧卡超出 `initialDays` 的来源会话），扫描结束时对历史遗留的纯维护卡自动收尾（未编辑自动卡移入 `recovery` 并抑制会话，用户编辑过或被引用的自动卡归档保留，手动卡与用户显式恢复/取消归档的卡保持活跃），同时清除混合卡上指向维护会话的残留 `review`。
- **增量门控**：仅在「用户消息数增加、上一轮 turn 已结束、首次分析、手动重新分析」时调用模型；活跃 turn 内不重复分析；同一会话有最小间隔。
- **AI 跳过结论**：有效的跳过结果与实际研判轮次一起保存。在新用户消息或新轮次结束前，正常重扫和重启继续尊重该结论。
- **本轮结果待查看**（不是工具审批或任务验收）：`turn/end` 事件先把 `task.review` 写到该会话的主任务上（不依赖扫描是否开启或正忙），卡片立刻钉在悬浮入口上方；随后扫描用准确的 `seq` / `kind` 补齐。
  `state.reviewSeen` 记录每个会话已处理到的轮次序号：安装时只播种账本，历史会话不会一次性堆满未读结果条；此后每个新轮次只弹一次。验收、手动改状态和忽略会话都会清空 `review` 并记入账本。实时事件可能以 `seq` 为 0 先落，此时若用户已清除，`reviewDeferred` 记下清除时刻，结算扫描只对不晚于该时刻、且本会钉卡的观察补真实序号、不再钉卡（提前扫描到更早序号时保留标记）；其后的新轮次仍会钉一张新卡。
- **轮次结束触发**：开启自动扫描后，Host 合并 DSH 的 `turn/end` 事件，通常在最新轮次结束至少 2 秒后扫描。连续事件达到 10 秒合并上限时可先扫描已落盘部分，保留仍在等待落盘的更新。事件触发的扫描至少间隔 15 秒，繁忙时顺延。
- **扫描范围**：会话发现保留全局索引和工作区目录。读取日志和研判之前应用排除清单；用户从项目扫描时只处理指定工作区，保留全局扫描的定时记录。
- **扫描响应性**：启动、定时、手动扫描各自受同一扫描互斥约束，复用一个独立的有界 worker。无论压缩文件大小，扫描的解压、规则分析、摘要和引用核对都不占用 HTTP 会话读取通道。只有紧凑的元数据、规则结果及所需摘要或引用返回 Host，不传完整事件日志。取消、超时或停止不会回退到主线程解压。Host 应用前再核对文件版本和扫描范围，避免发布过期结论。
- **模型解析**。每次扫描的 AI 阶段、单卡重判、润色和快聊共用解析逻辑。已保存模型优先，否则实时读取 DSH 默认。模型不可用时，扫描走本地规则。
- **解析缓存与重试**：扫描和交互读取分别维护有界的内存解析缓存，并校验文件签名与解析所需的元数据。在持久扫描缓存中，已确认的格式错误在文件未变化时只保留失败记录，不重复解码；仍可显式重试。临时无法读取文件或扫描 worker 短时不可用时，本轮报告读取失败，下次范围内的普通增量扫描会再试，重启后也一样。
- **刷新成本**：浏览器每 4s（扫描中 1.2s）轮询 `/state`，但只在轻量 `stateSignature`（任务 id/updatedAt/status/archived + scan/settings/usage/stats/activity/workspaces）变化时才重渲染，避免大 evidence 数组的重复序列化。
  全局、右侧和悬浮看板在同一窗口共享轮询、SSE 和在途读取。写入成功或收到变更事件后开启新一轮，迟到的旧响应会被丢弃。 项目的「其他工具动态」按当前范围独立轮询：同一时间只保留一个请求或下次刷新计时，隐藏页暂停调度，切换范围时取消旧请求并丢弃旧结果。
- **活跃周期与历史任务** · 增量扫描默认覆盖近 7 天，可在设置中调整。旧会话没有新证据时，闲置时长不会成为完成依据。未编辑的自动任务在满足清理条件后移出待处理，进行中的任务回到待办。用户已固定状态、已置顶、已编辑、有验收条件或仍有人工未完成事项的卡保留。手动全量扫描覆盖全部历史。
- **研判上下文** · 摘要不超过 1500 UTF-8 字节，优先保留原始委托、最新要求和错误类型/序号。符合当前轮次和来源核验的 Node 测试报告可提供结果与通过/失败数，不发命令、参数或原始输出；测试结果不等于任务完成或人工验收。只有本会话已绑定的当前卡可以附上短标题和状态，不给相邻卡清单、其他卡内容、用户备注或验收条件。
  显式或默认 provider 不可用时不自动换模型，直接规则降级并在扫描结论说明；无 `ctx.llm` 的旧 DSH 同样规则降级。
  请求不传 `sessionId`、不传 tools / 图片。
- **预算**：单次预算按 `aiBudgetMode` 解析（`auto` = min(待研判会话, 每日剩余)；`fixed` = min(单次上限 5–150, 每日剩余)）。
  按本地日历日累计 `usage.budgetUsed`，失败也占用单位。 每次发出模型请求前先持久化预留一个逻辑单位，重启时取同日已用量的较高值；额度存储不可写就不派发模型调用。成功次数与 token 用量独立统计，扫描与手动操作均累加各次尝试实际报告的用量。AI 阶段到 10 分钟时取消在途研判；
  超预算 / 到点 / 每日耗尽的剩余会话降级规则引擎并保留到下次扫描继续，失败会话在同一模型下有 5 分钟冷却。改用其他模型可立即重试。修改 AI 开关、模型或预算后，当前扫描结束未完成的模型请求并继续应用本地结论。
  任务优先级：从未 AI 研判的欠账 > 本轮有变化 > 最近活跃 > 会话 id 兜底（确定性）。
- **模型目录**：`GET /ai/models` 读取 `listProviders()` + 逐 provider `listModels()`，Host 侧 30s 缓存 + 目录事件失效；
  单个 provider 失败只记入 `failures[]`，不影响扫描。
- **用户工作优先（trust rule）**：AI/规则判定 `done` 但仍有未完成的手动子任务、用户更改过完成状态的生成子任务、或
  `lockedFields` 含 `subtasks` 的未完成清单时，状态降级为 `in_progress` 并写历史说明；锁定的 `status` 优先；
  `done` 时只自动勾选用户未动过的生成子任务；手动子任务和用户改过的条目保持原值。用户取消勾选会让卡回到 `in_progress`。
- **隔离失败**：单个会话解析失败只记录日志并跳过，不影响其他会话和看板。
- **并发保护**：扫描与显式 AI 命令（`task.analyze` / `task.polishPrompt`）共享同一个 analyzer，三者互斥（并发返回 409 busy，
  自动扫描顺延到下一 tick）。扫描进行中再次触发返回 busy，支持取消。结论写入 `scan.message`，供扫描按钮提示和维护视图读取。

### 两个分析引擎

| 引擎 | 输入 | 输出 | 何时使用 |
| --- | --- | --- | --- |
| 规则（`analyzer-rules.mjs`） | 本地解析结果 | 任务标题 / 目标 / 状态 / 进度 / 问题 / 证据（启发式） | 默认基线；关闭 AI、无 DSH 模型服务、模型不可用、超预算时 |
| LLM（`analyzer-llm.mjs`，经 `native-llm.mjs`） | 压缩摘要 digest + 可选的当前已绑定卡短标题与状态 + 解析出的 provider/model | 结构化 JSON（任务、状态、进度、问题、关键事实、置信度、理由（不接受模型指定归并）） | AI 开启、解析出可用 route、预算内、门控通过时 |

LLM 请求经 **DSH 原生 LLM 服务**（`ctx.llm`）发出：插件不再直连模型端点、不读取 `.credentials.yaml`、不保存凭证；
模型与 provider 来自看板的模型选择（默认跟随 DSH 默认模型），第三方模型在「DSH 设置 → 模型」中配置。
调用失败（网络 / 鉴权 / 限流 / 非法 JSON）会按错误码重试（≤3 attempt）后降级规则引擎并写入失败冷却。
实际使用的 provider/model 记录到 `task.ai`。

### 任务判断与写入

- 自动研判先识别本轮用户要求、助手答复和测试记录。明确的验证缺口、仍有未完成阶段或失败的当前测试优先于清单全勾。仅讨论方案时跳过模型和进度更新。模型返回的百分比缺少完成依据时，用本轮可核对的清单比例或未知值。手动固定状态保留列，进度锁独立。
- 规则引擎分别记录会话运行情况、任务阶段和完成依据。普通轮次正常结束时保留待确认状态，明确的 DSH 目标完成、当前轮待办完成或用户确认可提供完成依据。维护重置不重建还有未读轮次的卡，即使它完全由扫描生成、真实轮次序号尚未落盘。
- 浏览器用 DSH `useSessionStatus` 读取关联会话的运行、待交互与未读错误状态，通过 `workspaces.list` 跟踪归档集合。仅有未读标记不足以证明本轮成功，缺少运行状态时也不推断会话已经删除。
- `sessionLiveState` 为卡片、列表、悬浮看板和抽屉提供相同的会话状态。优先展示待处理、运行、估计运行及错误，其他情况以主会话为准。仅无实时通道时允许依据近期扫描推测运行状态。图标只用于展示，任务阶段和验收规则不变。
- 用户填写的验收条件随任务保存。主会话提供完成依据时进入待验收。手动移入完成列只改状态，仍能显式验收。真正验收的时间与最近 20 条活动分开保存；重开或更改验收条件后不再作为当前凭据，旧卡缺少证据时不推断。续做草稿按用户选择的关联会话生成，保留当前验收条件、已知交付物、未完成项和来源定位。
- 文件证据按事件发生时的工作目录解析。扫描缓存只保留近 15 分钟、仍未结束轮次的成功写入摘要，按已核验 Git 工作树和实际文件聚合。浏览器再用 DSH 原生运行状态确认是否提示可能同时修改。
- 普通单卡编辑（如改标题、换列、勾子任务）复制目标卡、卡片顺序与看板元数据，复用其他未修改卡；扫描、AI 或延迟保存进行中、存储曾失败，以及批量、任务关系与恢复等跨卡操作，继续使用完整候选状态。两条路径都在整份 JSON 原子替换成功后才发布，写入失败回到旧状态。存储失败提示和待保存标记分开维护。回滚不产生新的待保存数据，退出时仍处理加载修复、未完成的扫描和失败的后台保存。
- 编辑器将草稿和打开时的字段值、当前值对比。不同字段自动同步；同一字段出现不同值时，由用户选择草稿或最新值，再用当前版本提交。
- 任务删除与显式合并保存恢复快照。恢复删除卡时逐条核对原出边和反向关系，不覆盖之后改过的父任务；过期的关系可跳过，不影响整张卡恢复。备份恢复校验预览的文件内容与看板版本，写入恢复点后才替换现有状态。
- 项目归属、到期日和备注通过用户命令提交。项目可绑定一个 DSH 工作区，自动建卡时按精确的工作区 ID 归入项目。工作区列表来自 DSH 注册表和扫描发现结果，关闭自动扫描时仍能从注册表绑定工作区。
- `quick-chat.mjs` 共用模型解析和 `native-llm.mjs` 的流处理，单独管理在途请求、断开取消和限时。客户端提交有限的问答历史，Host 核对实际模型后再转发。

### 持久化（`store.mjs`）

- `board-runtime.mjs` 将命令区分为直接处理、依赖会话读取、可取消请求和同步事务。新编辑默认使用完整草稿。单卡快速路径限于已审核命令，关系、恢复和批量操作共用整板提交边界。
- 两端均在独占创建的临时文件中写入状态，刷新文件后原子替换。派生缓存允许重建。SQLite 写租约设置短等待，冲突时拒绝旧写入。大包在后台装配，提交前重查版本。
- `store.createTransferDir()` 负责分配传输临时目录。DSH 沿用系统临时目录。轻应用在每次分配前检查宿主数据目录及看板目录，导入、解密、导出和配对接收均在看板目录下暂存。配对开关另行控制加密交换目录。收发流程结束后清理临时文件。
- 首次导入大批附件时，后台线程在同一文件系统的私有临时目录建库，提交时通过硬链接独占安装。文件系统不支持时走 SQLite 事务。已有库原位追加，在同一写事务内分批让出主线程，提交前复查文件身份、看板和配对状态。WAL 库可由后台连接完成最后一次关闭时的日志回写。状态替换失败时仅撤销本批新增行，完成撤销前保留看板写锁。SQLite 与状态文件分开提交，进程被强制终止时仍应核对未关联副本。
- 本机工具索引最多同时占用 3 个 Worker，最多排队 64 项，8 秒超时包含排队。空闲 15 秒回收。合并已存文件引用时不访问磁盘。

- `state.json`：`version`、`savedAt`、`projects`、`tasks`、`ideas`、`localSources`、`externalImportExclusions`、`settings`、`usage`、`ignoredSessions`、`suppressedSessions`、`reviewSeen`、`reviewDeferred`、`deletedLog`、`recovery`、`workspaces`、`activity`、`scan`、`scanHistory`。旧 v2 数据加载时补齐项目和规划字段。
- DSH 额度账本保存最近三个预留日的计数。旧版看板或恢复后的当日用量可能高于账本。跨日保存时，尚未写入账本的下限通过本机主文件的 `pendingAiBudget` 暂存，最多两条。下次预留时按日期合并。该字段不进入导出、同步或恢复点，账本损坏也不阻止手工编辑。
- `sessions-cache.json`：`sessions[sessionId] = { sigKey, meta }`，用于跳过未变化会话与 AI 门控。 子代理只缓存交付次数和限长片段，供重启后增量刷新已有父卡的证据；只更新证据，不重跑父任务研判、不创建子卡。
- 交互式搜索共享最近的完整会话索引。会话分页和未命中缓存的审批详情由后台线程读取。每条读取通道同时执行 1 个作业，最多排队 8 个，每项请求的 30 秒期限包含排队。取消或超时立即结束请求。正在解压的线程返回后才回收，结果会被丢弃。空闲线程在 15 秒后回收。
- 写入先生成临时文件，再原子替换。读取前后、备份和写入前都核对文件是否变动。JSON 解析失败或顶层结构非法时，成功移到 `backups/` 后才允许写入重建的文件。读取失败、备份失败或检测到其他实例改写时，禁止覆盖对应文件。
- JSON 读取严格核对 UTF-8。当前格式任务集合缺失、类型异常或任务、项目、便签、本地连接在标准化时丢行、交付历史或项目记忆损坏时，写入前在同一写锁下向 `backups/` 复制原始文件，保留最近十份 `.partial`。复制失败暂停写入。启动时隔离或保全了异常主文件的实例会通过 `storage.partialBackup` 提示核对。旧版允许缺省的集合仍可缺省。DSH 检测到会话或工作区排除名单异常时会关闭自动扫描和 AI。核对原件并重新设置排除项后再扫描。
- 同样检查卡片内部的项目归属、清单、会话关联、建议和字段锁。损坏的锁无法说明哪些字段允许更新，DSH 将暂停自动扫描和 AI。外部工具暂停或忽略记录损坏时暂停同工具同目录的连接，外部全局排除记录损坏时撤回自动建卡授权。
- 迁移 v1 看板前先备份原件。遇到高于当前版本的看板时禁止回写。会话缓存单独核对版本，遇到新版缓存时跳过读取和回写。
- 文本与载荷上限统一由 `TEXT_LIMITS` 常量定义（title 80 / goal 280 / acceptanceCriteria 600 / notes 4000 / tags 4×12 / subtasks 生成 12·手动 100×60 /
  issues·nextSteps 5×160 / milestones 20×120 / keyFacts 6×60 / evidence 8（text 200、quote 160）/
  artifacts 24（name 80）/ history 20）；加载与保存走同一个 `truncateTask`，客户端表单镜像同一组上限。
- `seq` 由 `positiveSeqOrNull` 归一化：正整数或 `null`（永不为 0），无法定位时间线时 UI 不显示 `#N`。

### HTTP API

所有路由前缀为 `/super-kanban/api`，同源 `credentials: same-origin`，错误结构统一 `{ ok: false, error, message }`。完整接口、字段与命令列表见 [CONTRACT.md](CONTRACT.md)。

| 路由 | 作用 |
| --- | --- |
| `GET /state` | 看板快照（支持 ETag / `If-None-Match` 304）：任务、项目、灵感便签、统计、工作区、本地来源、扫描状态、设置、模型路由、用量与维护状态 |
| `GET /ai/models` | AI 模型目录（DSH 原生 LLM 服务；只读，30s 缓存，provider 失败隔离） |
| `POST /command` | 任务 / 便签 / 项目 / 来源 / 设置 / 扫描 / 维护命令（强制 `Content-Type: application/json`） |
| `POST /backup/preview`、`POST /backup/restore` | 当前网页：提交原始 JSON 文件，与导出共用 64 MiB 字节上限；确认重传文件并验证摘要及看板修订 |
| `POST /backup` | 旧版 JSON 命令信封（请求体上限 16 MiB）与本机恢复点 |
| `POST /chat` | 快聊流式接口（`application/x-ndjson`，支持 7 种模式、追问上下文与任务参考资料） |
| `GET /sessions` | 搜索可关联的 DSH 会话元数据（支持 `?q=`，最多返回 50 条） |
| `GET /merge-candidates` | 返回指定任务的同工作区相似合并候选卡片（`?id=<taskId>`） |
| `GET /session/:id` | 单会话事件时间线（证据跳转用，支持 `?after=&limit=`） |
| `GET /session/:id/tool-call` | 按 `callId` 查询单次工具调用的命令、工作目录与参数摘要（内存事件缓存优先，日志回退，供看板知情审批） |
| `GET /export` | 导出完整看板 JSON（不含宿主内部账本与凭证） |
| `GET /events` | SSE 推送：扫描进度与状态变更通知（由 `server/sse.mjs` 管理，浏览器订阅触发刷新） |
| `GET /maintenance/ignored-sessions`、`GET /native-schedules` | DSH 分页读取忽略记录和宿主调度回执 |
| `GET /brief-schedule`、`POST /brief-schedule` | 简报历史、已读和计划 |
| `POST /backup-schedule`、`POST /delivery-files` | 加密快照和本机文件副本 |
| `POST /package/export`、`POST /package/preview`、`POST /package/restore` | 完整恢复、迁移与手动传包 |
| `POST /paired-sync` | 本机配对、冲突审阅、回执与停用 |
| `GET /ping` | 开发脚本探测实例，返回本机 DSH 目录路径，分享前请脱敏 |

## 浏览器半边（`client.js`）

开发脚本生成单文件模块，运行时通过 DSH 的 `window.__ModuleLoader__.load({ id, factory })` 注册插件。`factory` 内使用 `require("react")` 与 `React.createElement`（无 JSX）。

### 注册的扩展点

| 扩展点 | 内容 |
| --- | --- |
| `main` slot | 全局看板主面板（`key = "super-kanban"`） |
| `sidebar.panellist` | 左侧栏「任务看板」入口 |
| `sidebarRightTabs.register` | 右侧看板的 tab 类型（`kind = "super-kanban"`） |
| `sidebar.right.pane.tab` slot | 右侧看板内容 |
| `conversation.session.header.utilities` | 会话头部入口：按默认形态打开看板，菜单里切换形态、打开快聊、显示或隐藏悬浮入口 |
| `shell.overlay` | 窗口级浮层：悬浮入口、悬浮看板和快聊弹窗 |

### 状态与数据流

- 首屏拉取 `/state`，空闲约每 4 秒轮询，扫描中约每 1.2 秒。页面隐藏时暂停刷新，恢复可见时补一次。可用时，`GET /events` 的 SSE 更新会提前触发重读。
- 看板写操作通过 `POST /command` 和备份接口提交，快聊使用独立的流式接口。模型选择经 `settings.model` 保存，并更新当前路由显示。
- 模型弹窗按需读取 `GET /ai/models`，按提供方分组，凭证保留在 DSH。当前生效路由随 `/state` 返回，见 [接口契约](CONTRACT.md)。
- 设置弹窗的预算与用量：单次上限单下拉（自动（推荐）/ 20 / 40 / 80 / 150）、每日上限、今日用量行
  （已用 / 上限 / 剩余 / tokens / 上次扫描）；页头扫描运行中可显示 `· AI c/预算`。
- 抽屉展示 `task.ai`（引擎 / 提供方与模型 / 置信度 / 时间 / 理由）；无 `provider` 的旧任务只显示模型；
  来源会话在研判后又有新活动（`lastActivityAt > analyzedAt + 5 分钟`）才提示「可能已过期」；「重新分析」调用
  `task.analyze`；编辑中的草稿在后台更新后保留并显示提醒。
- 抽屉、浮层、筛选等纯 UI 状态保存在本地（localStorage / 组件状态），不入库。跨形态共享的界面状态（显示偏好、悬浮面板是否展开、
  快聊记录、打开的对话框数量）放在模块内的小型 store 里，组件用 `useStore` 订阅。快聊记录只在内存中，不写 localStorage。
- 深浅色、字体、圆角全部使用 DSH 设计 token，不引入外部字体 / 图片 / 网络资源。

### 三种形态与自适应

- 同一个 Board 组件接受 `surface: "page" | "side"`。悬浮看板是独立的轻量面板，与前两者共用数据读取、任务信号和验收规则。
- 三种形态互斥，由 `host.openSurface(surface, sessionId, from)` 统一协调：打开全局或右侧看板时收起悬浮面板。打开悬浮看板时回到会话，
  并关闭看板自己的右侧栏标签页。右侧看板挂载时登记自己的关闭动作，全局看板是否显示读取 `layout.panelInfo`。
- 悬浮入口默认开启，常驻会话界面。全局或右侧看板显示、或有对话框打开时让位，DSH 收起右侧栏后重新出现。位置、样式和面板大小保存在显示偏好里。
- 按根容器宽度分档：窄（单列 + 状态分段）/ 中 / 宽（四列）。右侧栏可拖宽，拖到全屏时自动切到宽档。
- 抽屉在全局看板中从右侧覆盖，在右侧看板中覆盖整个面板。

### 页头与入口

全局看板和右侧看板共用模型、快聊、扫描、设置和形态切换入口。宽屏显示当前模型名称，窄栏保留图标。
快聊由 `shell.overlay` 承载，三种形态打开的是同一个全窗口弹窗。宿主没有这个插槽时，退回到面板内的弹窗。
扫描按钮显示进度、取消和重试，维护视图保留完整扫描结论。交互细节见 [设计规范](DESIGN.md)。

### 与 DSH 其他服务的联动

| 能力 | 使用的服务 |
| --- | --- |
| 打开原会话 | `uiWorkspace.openSession(sessionId)` |
| 新建会话并预置提示词 | `uiWorkspace.startSession(workspaceId, { prompt })` |
| 把提示词放入输入框（不发送） | `sessions.binding(id)` + `conversation.input.requestDraftInitialization` |
| 产物在 DSH 中预览 | `sidebarRight.openResource("dsh-resource://file/session/...")`。新版远程会话在来源会话就绪后附带执行主机标识 |
| 在桌面打开或定位文件 | 按宿主注册的 `workspaceFiles/stat` 签名选择旧版路径字符串或 [alpha.2 的绝对路径对象](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-alpha.2/docs/upgrade-guide/v0.4.0-alpha.2/explicit-hostid-workspace-files/guide.zh.md)。带远程主机标识的文件不能按本机路径打开。优先使用 `remote.desktopFiles.canOpen/open`，缺少该服务时使用旧版 `remote.session`。拒绝或服务切换后不重放操作 |
| 会话运行、归档与审批 | 根组件的 `useSessionStatus` 按会话 ID 读取 `running` 和 `pendingInteraction`，`workspaces.list` 按归档集合签名去重推送归档变化，隐藏侧栏与折叠浮层暂停更新 |
| 右栏终端 | `sidebarRight.openTab("terminal")` |
| 右栏全屏 | `sidebarRight.focusedTarget(el)` + `toggleFullscreen(target)` |

任何服务不可用时，对应按钮会提示「当前环境不支持」，不会抛出未捕获异常。

## 数据格式要点

### 工作区注册表

读取 `$DSH_HOME/storages/workspace.json` 时优先采用工作区记录中的 `sessionIds`。旧记录从 `tables.workspaces[id].path` 取目录。[DSH 0.4.0-alpha.1 的 v3 记录](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-alpha.1/packages/workspace/workspace/src/spec.ts) 通过 `defaultEnvironmentId` 引用 `tables.environments`。第一个有效本机目录作为主目录，其他目录仅用于匹配会话，不能据此自动扩大本机工具的访问范围。若多个工作区共用同一目录且没有明确归属，不按表顺序猜测。

`server/sessions.mjs` 的 `indexWorkspaceRegistry` 在读取会话元数据前验证明确归属。遵循 [rc.1 工作区约定](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/workspace/workspace/src/spec.ts)，按工作区清单遍历，对单个工作区内的会话 ID 去重。两个工作区认领同一个 ID，或带有明确认领的环境损坏时，返回 `workspace-registry` 诊断并中止本轮发现。工作目录和父会话仅可补充缺失的归属。修复后下次扫描重新应用工作区排除规则。

### 会话日志

`$DSH_HOME/sessions/<project-key>/<session-id>/session.v4.jsonl.zstd`：

- zstd 压缩的 **JSONL 追加日志**，一个文件由多个 zstd 帧拼成；第一帧只包含一行 `session` 头；
- 插件按帧边界逐段解压后拼成文本，再按行解析 JSON；解析失败的行走容错计数，不会让整个会话失败；
- 使用到的关键事件：`session`、`user/message`、`assistant/message`、`tool/call`、`tool/result`、`todo/write`、`turn/start`、`turn/end`、`session/title`、`deliverables/presented`、`workspace/changes`、`system/message`。

若 DSH 关闭压缩，读取同目录的 `session.v4.jsonl`，只解析已换行的完整记录。两种编码并存时跳过该会话，研判返回后也会复核是否出现了冲突副本。

文件缓存同时核对文件大小、修改时间、设备号、文件编号和状态变化时间。发现、读取、缓存复用和写回研判都使用同一签名。旧版签名会在首次扫描对应会话时失效。SQLite 的压缩事件每条只接受一个完整的 Zstandard 帧，解码时检查 UTF-8 和输出上限。

可选的 [SQLite 存储](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/session/session-persistence-sqlite/README.zh.md)使用 `$DSH_HOME/sessions/.segments/sessions.sqlite`。后台线程以只读连接检查应用标识和数据库版本 3，通过 `session_events` 读取共享分支中的事件，支持 JSON 和 Zstandard。读取前核对事件数和存储字节数，逐行解码时校验序号、继承边界与解压上限。签名取自单个会话的段标识、头部和事件水位，其他会话写入 WAL 不会让本次研判失效。

数据库已收录的会话及有迁移标记的会话均不再读取旧文件。标记与存储不符、冷归档或格式异常时提示覆盖不完整。插件不会迁移、解冻或改写会话记录。SQLite 本身可能创建 WAL 和共享内存辅助文件。看板无法从共享数据库确认单个会话可安全归档，原生归档请在 DSH 内操作。

同一个 `parentSession` 既可能表示分支来源，也可能表示代理委派。用户分支从最后一条 `session/end-seed` 的 `inherited: true` 标记起提取任务证据，保留此前选定的执行主机和工作目录。回退保留历史。子代理目录或非零委派深度优先于分支推断。日志身份冲突时跳过该会话。

除正常结束外，`blocked` 和 `error` 进入受阻状态，`max-tokens` 及无法识别的结束原因要求复核。未结束的轮次、新请求和人工锁定字段仍沿用各自的保护规则。

### 会话投影缓存

`$DSH_HOME/storages/session_projcache/sessions/<session-id>.json` 用于快速读取标题与 DSH Session Goal（`record.rows.goal.val.current`）。缓存缺失或损坏时，插件回退到从会话日志推断。

DSH 0.3 的[目标投影](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/goal/goal/src/types.ts)把目标正文和阶段放在 `current.goal.objective` 与 `current.goal.phase`。会话中最近一次 `goal/change` 优先，包括清除操作。旧版目标仅有投影时，增量扫描也会检查其变动。自动续跑消息不会充当用户的新要求。

`currentTurnEnd` 区分历史结束事件和当前轮次结果。新一轮未结束时，即使活跃锁已过期，规则、模型摘要、会话详情和子代理证据都不能借用之前的完成标记。模型省略状态时，`trustedAnalysis` 核对上次的自动完成依据。依据消失时按当前规则重算，写入仍遵守字段锁与人工验收。

会话标题优先取日志里最新一条可用的 `session/title` 事件（空标题或看起来像文件路径的标题会跳过）；投影缓存里的标题只作兜底，因为它常常是扫描器早期写入的占位「会话 + id 后六位」。解析缓存的指纹仍包含 `meta.title`，以便在没有事件标题、只改了投影缓存时失效；有事件标题时结果不随投影缓存标题变化，但不会因此少一次命中。

## 隐私边界

| 边界 | 实现 |
| --- | --- |
| 网络监听 | 复用 DSH 的 Web Server；插件没有独立端口，监听范围由宿主控制 |
| API 鉴权 | `WebServer` 预准入 `peer`（若宿主传入）或 `connection.admit` 回退（旧版 DSH）+ owner 身份校验；非 owner 一律 403 |
| 出站请求 | 模型请求经 **DSH 原生 LLM 服务**发出，目标是「你在 DSH 中配置的模型服务商」（官方账号 / API Key / 第三方 provider）。研判可选、可关闭，发送压缩摘要及当前已绑定卡的短标题和状态（如有）；润色和快聊仅在用户使用时发送对应内容。看板自身无其它出站请求（无遥测、无更新检查、无远程配置） |
| 凭证 | 不再由插件读取或保存：凭证由 DSH 的 credentials 机制解析，经 `ctx.llm` 使用；插件日志与导出中不含任何 token |
| 请求内容 | system prompt + 压缩会话摘要（≤1.5KB/会话）及可选的当前卡提示。会话摘要包括标题、原始委托、最新要求、有限的回复及待办、错误类型和序号、可核验的测试报告、相对文件和工具摘要；不含全文、文件内容或命令输出；不传 `sessionId`（不会附带官方会话日志扩展字段）、不传 tools / 图片 |
| 第三方模型 | 用户选择第三方 provider 时，相关请求内容会发送给该服务商（由用户自行在 DSH 中配置并承担其条款）；模型选择弹窗标明提供方，README / SECURITY 明确披露 |

## 扩展点一览

想扩展插件时，优先沿这些缝加：

- **新的 `POST /command` op**：在 `service.mjs` 的 `ops` 表加处理函数，同时在 `docs/CONTRACT.md` 登记。
- **新的分析信号**：在 `sessions.mjs` 的 `parseEvents` / `buildDigest` 增加字段，再在规则与 LLM prompt 中消费。
- **新的 UI 区块**：按界面入口在 `client/` 的对应模块内加组件，然后运行 `npm run build:client`，样式只用 DSH token。
- **新的入口形态**：注册新的 slot / sidebarRight tab 类型。
- **存储字段**：在 `store.mjs` 的 `truncateTask` / 迁移函数中维护版本与裁剪规则，并补测试。

## 版本、升级与运行时

- **运行时版本**：插件实际执行的是 DSH profile 的 `node_modules/dsh-super-kanban/`（或 `install.sh` 链接的工作区）。`package.json` 的 `version` 只描述发布包，不决定运行时。
- **源码链接与浏览器构建是两件事**：Host 读取 `index.mjs` / `server/`，界面运行生成的 `client.js`，不会直接加载 `client/`。改过界面或翻译时，先停 DSH，再构建、核对并重开；具体步骤见 [源码安装](INSTALL.md#方式-d本地目录源码脚本)。
- **profile 依赖规格决定升级行为**：
  - 插件页/npm 安装写入**精确版本**（`pnpm add --save-exact`）；
  - 源码/本地目录安装写入 `link:`；
  - 手工写成范围时，`^0.10.0` 只覆盖 0.10.x。升级到 0.11.x 时使用目标精确版本。
- **升级动作由 DSH 完成**：第三方插件没有自动升级，也没有官方「更新」按钮；升级 = 卸载旧版 → 安装目标版本，然后刷新窗口（客户端 bundle 有缓存，必要时完全退出 DSH）。
- 用户侧步骤、版本验证与排障见 [INSTALL.md](INSTALL.md) 与 [TROUBLESHOOTING.md](TROUBLESHOOTING.md)；插件数据（`state.json`）与插件版本解耦（存储格式版本见 `store.mjs`）。

## 失败与降级

| 场景 | 行为 |
| --- | --- |
| 没有 DSH 模型服务（无 `ctx.llm`） | 规则引擎继续工作，看板可用；扫描结论说明「当前 DSH 未提供 AI 模型服务」 |
| 模型提供方不可用 / 未配置凭证 / 未登录 | 该会话（或整轮）规则降级 + 明确文案 + 5 分钟失败冷却；不整轮失败、不 5xx |
| 所选模型已下线 / provider 被删 | 不自动换模型：规则降级并在扫描结论提示重选；模型只是不在目录时先按原 route 尝试 |
| LLM 返回非法 JSON / 输出截断 | 带纠正消息重试（≤3 attempt）；仍失败则该会话本次用规则结果，记录日志 |
| 会话日志损坏 / 格式升级 | 跳过该会话并计数，其余会话正常 |
| 存储文件损坏 | 备份成功后允许重建，读取或备份失败时阻止覆盖原文件 |
| 扫描被中断 / 取消 | 已完成部分保留，扫描状态标记取消；取消是静默的，不写 `llmError`、不进入失败冷却 |
| 浏览器服务缺失（如右侧栏不可用） | 相关按钮提示不支持，其余功能正常 |

## 测试

`tests/` 下是零依赖的 `node --test` 单元测试套件，另有 `tests/browser/` 承载 Chromium 端到端回归测试：

- `store.test.mjs` / `store-robustness.test.mjs`：默认值、裁剪、v1→v2 迁移、损坏文件与畸形 JSON 的自愈；
- `analyzer.test.mjs`：规则引擎的状态 / 进度 / 问题判断；
- `analyzer-llm.test.mjs`：原生 LLM 引擎的流累积 / usage 映射 / 失败码 / JSON 修复 / 截断重试 / 超时与降级（fake `ctx.llm`，不联网）；
- `ai-budget.test.mjs` / `ai-models.test.mjs`：AI 预算（auto / fixed、优先级、墙钟、冷却、剩余文案）与模型解析、目录端点（fake `ctx`）；
- `sessions.test.mjs` / `session-title.test.mjs`：会话发现、事件解析、标题优先策略、digest 预算、产物 / 子任务提取；
- `scan-task-index.test.mjs` / `board-response.test.mjs`：扫描任务索引与 ETag 条件响应；
- `local-sources.test.mjs`：外部本地工具只读索引适配器、过滤资格、分页与连接隔离；
- `service.test.mjs`：扫描 / 合并 / 级联删除恢复 / 并发冲突 / 命令编排（不启动 DSH）；
- `client.test.mjs`：前端组件行为、无障碍、键盘交互、乐观更新与 CSS 回归；
- `i18n.test.mjs` / `locale-server.test.mjs` / `text-projection.test.mjs`：中英文文案完整性、占位符一致性、持久语言读取与展示投影；
- `http.test.mjs` / `auth.test.mjs` / `titles.test.mjs` / `host-entry.test.mjs`：HTTP 设施、Content-Type 与载荷校验 / owner 鉴权 fail-closed / 标题相似度 / Cordis 入口；
- `install.test.mjs` / `package.test.mjs` / `market-index.test.mjs` / `check-privacy.test.mjs`：安装脚本保护、包清单、市场索引与隐私扫描器；
- `recover-relations.test.mjs` / `single-card-write.test.mjs`：恢复时的关系冲突、单卡事务落盘失败与回滚；
- `session-io-async.test.mjs` / `backup-roundtrip.test.mjs`：会话读取排队与取消、大日志期间的宿主响应、备份字节边界、损坏与大文件往返；
- `tests/browser/workflows.mjs`：隔离 Chromium 端到端回归，包括窄屏回收站恢复、真实备份下载、超过旧上传上限的恢复和预览过期重确认。

运行：`npm test`（全量门禁：`npm run check`）。 如需比较单卡写入延迟，运行 `node scripts/bench-single-card.mjs`。该基准创建临时合成看板，不读个人数据；可将另一份源码路径作为首个参数，在相同卡数和轮次下对比。
