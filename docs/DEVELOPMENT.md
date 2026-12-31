# 开发指南

按[协作约定](../AGENTS.md)在本机或云端开发。先看已有进度，试用和返修沿用同一分支，稳定再提 PR。交接时留分支、提交号、已验和缺项。

开发中按需推分支，不必随首次推送建 PR。稳定或需要审阅时一批一个 PR，试用返修用原分支。PR 摘要只留最新范围、证据、未验项和待决事项。按目标交付时只查一次远端 SHA、已有 PR 与 CI 链接和状态。没有 PR 时可只交分支。排队、取消或未触发均列为未验，真实失败报告影响，默认不等 CI、不轮询。

## 1. 环境

- **插件开发与测试**需要 Node.js `>= 22.19.0`（使用内置 `node:zlib` 的 zstd API）。独立运行 DSH CLI 还要满足[对应宿主发行版的 Node 要求](INSTALL.md#桌面版与独立-cli-的-node-版本)。
- 测试 DSH 时使用桌面版或 `dsh web`。桌面版未必将 CLI 放入 `PATH`，可从插件页加载源码目录。
- DSH 直接加载已生成的 `client.js`，没有外部运行时依赖。修改 `client/` 或英文文案后运行 `npm run build:client`。
- 实测 MiniMax Code 轻应用需要桌面版 `>=3.1.20`。按[双端指南](INSTALL.md#minimax-code-轻应用)构建和校验，React 与 ReactDOM 随包提供。演示页单独构建。

### 构建个人工作台

DSH 仍在根目录构建。MiniMax Code 的构建依赖、包清单和测试独立放在 `platform/`，只改 DSH 无需安装它们。修改共享界面、服务或英文目录时，请同时核对[两种宿主的构建与验收](WORKSPACE.md)。

双端预发布走查、版本和回滚见[发版清单](RELEASE.md)。四周多项目场景见[离线回放](REPLAY.md)。

### 编译演示页

运行 `npm run build:demo`。构建从双语章节轨道生成时间导航，更新 Pages 入口 `docs/index.html`，并在 `dist/demo/` 生成可单独分发的页面，包含 MP4、封面、字幕、截图和市场索引。要预览字幕与任意章节跳转，请将 `dist/demo/` 设为静态站点根目录。服务器需支持 HTTP Range，收到视频字节范围请求时返回 206；仅返回 200 的服务器可能从头播放。直接打开 MP4 也能看到完整演示。

### 重录「你的个人 AI 项目看板」

准备 platform 与 tests/browser 的锁定依赖、Playwright Chromium、含中文字符的字体和 PATH 下带 libx264 的 FFmpeg、ffprobe。定稿在 macOS 使用苹方、Helvetica Neue 和 Georgia。换字体后先复核换行与按钮位置。

```sh
npm run check:client
npm run record:demo
npm run check:docs
```

若客户端源码有更新，先运行 `npm run build:client`。重录会覆盖双端 MP4、封面、两份 README 横幅、示例截图、[中文字幕](media/super-kanban-dual.zh.vtt)、[英文字幕](media/super-kanban-dual.en.vtt)和[双语章节](media/super-kanban-dual.zh.chapters.vtt)，并重建演示页。旧的 DSH 专题片保留。插件安装包不含影片或配乐。

- [场景与操作](../scripts/demo/scenes.mjs)在两套隔离看板中实际点击，保存两倍分辨率的界面状态及点击位置。DSH 会话、桌面宿主接口、模型回复和跨日时钟使用虚构数据或模拟响应。安装和入口镜头来自[本机取景](../scripts/demo/footage/README.md)，镜头移动和指针为后期合成。
- [时间表](../scripts/demo/art.mjs)控制章节、文案和操作顺序校验。[镜头](../scripts/demo/workbench.mjs)按 872 × 856 的界面坐标取景，使用实际点击位置，左侧 DSH 跟进长文和图文，右侧 MiniMax Code 跟进短片。两端的数据独立保存。自动扫描由隔离服务的定时器实际触发，使用离线模型回复。拍摄时检查自动触发标记、模型调用和任务更新数。[卡片动效](../scripts/demo/motion.mjs)根据界面实测位置移动。检查公众号稿进入进行中、AI 建议需手动采纳、小红书图文由用户验收后进入已完成。
- [片头、封面与双语横幅](../scripts/demo/studio.mjs)复用产品图标和两端的四列看板。片头从双窗展开，片尾从验收结果收回。演示时两边各占一半，操作时短暂向一侧倾斜，另一侧至少保留画宽的 38%。[配乐](../scripts/demo/river.m4a)为 Sound 生成的原创器乐，按 120 BPM 设计。合成时复用第 4 至 12 秒的四小节，保留原曲结尾，整体降低 1.5 dB。
- [合成脚本](../scripts/demo/compose.mjs)检查 1080p、帧数、音视频与字幕时长、语言及章节数。发布前在桌面和窄屏抽查播放、跳转、遮挡和复制操作。用三行清单建卡后追加剪辑反馈，确认总数仍是三张。

## 2. 目录速览

| 路径 | 说明 |
| --- | --- |
| `index.mjs` | Host 入口（路由、鉴权、服务生命周期） |
| `server/` | Host 实现：服务主协调器、SSE、AI 路由、扫描/规则/LLM、续做模板、合并、本地工具命令与适配器、本地化、存储与 HTTP |
| `locale/` / `locales/` | 插件元数据中英文（`locale/*.json`）与共享英文文案目录（`locales/en.mjs`） |
| `client/` → `client.js` | 浏览器源码与样式经零依赖 `scripts/build-client.mjs` 装配为宿主加载的单文件产物 |
| `cordis.patch.yml` | 把 host 插件插入 DSH profile（无 `config:` 块，设置存看板 `state.json`） |
| `install.sh` / `uninstall.sh` | 本地链接安装 / 定向卸载（移除依赖与 bundle 条目，不用安装前备份整体覆盖 profile） |
| `platform/` | MiniMax Code 模板、Web 入口、独立构建与安装包测试 |
| `scripts/` | i18n 同步检查、validate、文档检查、版本一致性、隐私扫描、市场索引、发布辅助 |
| `tests/` | `node --test` 套件 |
| `docs/` | 公开文档（含 `LOCALIZATION.md`、`plugin/` 详情页）、截图、GitHub Pages 落地页（`index.html`）与市场索引（`index.json`） |
| `.github/` | CI / Release 工作流、Dependabot 配置、Issue/PR 模板 |
| `CHANGELOG.md` | Keep a Changelog 格式的版本记录 |

## 3. 隔离开发实例

不要直接用自己日常使用的 `~/.dsh`。推荐：

```bash
export DSH_HOME="$HOME/.dsh-dev"     # 独立 home
dsh web --host 127.0.0.1 --port 56790 --no-open
# 首次启动创建 profiles/web；看到本机登录地址后按 Ctrl+C 停止这个实例。
DSH_PROFILE=web ./install.sh -y      # 在同一终端、同一仓库目录链接
dsh web --host 127.0.0.1 --port 56790 --no-open
```

用第二次启动打印的本机登录地址打开 Web 界面，从左侧栏打开「任务看板」。登录地址中的 token 仅供本机使用。未指定 `DSH_PROFILE` 时，源码脚本会选择 `desktop`，不会自动选择刚创建的 `web`。

- host 半（`index.mjs` / `server/**`）改动：重启该 DSH 实例（或触发 profile 重新加载）后生效。
- 修改 `client/` 后运行 `npm run build:client`，提交时带上生成的 `client.js`。相同内容保留原文件，内容有变时整文件替换，源码链接的 DSH 可能随即热重载。在隔离实例里调试。Windows 若因文件正在读取而拒绝替换，旧文件仍可用。关闭读取它的 DSH 实例后重试构建。
- 想验证 AI 引擎，在隔离 DSH 中配置本地测试模型，用看板的「选择模型」切换。分别验证共享路由、无默认模型时的本地规则，以及缺少模型时快聊的提示。

## 4. 调试

### 4.1 API

`dsh web` 启动日志里会输出带 token 的本地 URL，用它换取 cookie 后可直接调用插件 API：

```bash
# 用浏览器打开一次带 token 的 URL，然后在同源页面里 fetch
curl -s -b "<cookie>" http://127.0.0.1:56790/super-kanban/api/state | head -c 400
```

常用端点：

- `GET /super-kanban/api/state`：看板快照；
- `POST /super-kanban/api/command`：`{ "op": "scan.start", "payload": { "mode": "incremental" } }` 等；
- `GET /super-kanban/api/session/<id>`：单会话事件时间线；
- `GET /super-kanban/api/session/<id>/tool-call?callId=<callId>`：单次工具调用只读详情（知情审批命令预览）。

完整契约见 [CONTRACT.md](CONTRACT.md)。

### 4.2 日志

- host 侧日志（插件 warn / scan 结果）通常输出到 DSH 实例日志；开发时也可以在看板设置里观察扫描状态与 AI 用量。
- 浏览器侧：打开 DSH 窗口的开发者工具查看控制台与 `/super-kanban/api/*` 网络请求；插件不会吞掉 console 中的异常。

### 4.3 数据

开发用 home 的看板数据在 `$DSH_HOME/storages/super-kanban/`。调试时可以：

- 从「维护与备份」运行全量扫描；需要干净初始状态时另建一个空的隔离 home，保留已有的手工任务、项目和备注；
- 直接查看 `sessions-cache.json` 的 `sigKey` 判断某个会话为什么被跳过；
- 用测试夹具验证格式损坏、权限错误和新版本数据。格式损坏可转存到 `backups/`，无法安全保存或数据来自较新版本时禁止覆盖；这与扫描重建是两件事。

## 5. 分析流水线开发

扫描分为「发现 → 解析 → 规则 →（可选）LLM → 合并」五段，细节见 [ARCHITECTURE.md](ARCHITECTURE.md)。

开发建议：

1. **先用规则引擎验证**：规则路径不消耗额度，是最容易复现的入口；改 `analyzer-rules.mjs` 后用测试夹具跑。
2. **再验证 LLM 路径**：给 `createLlmAnalyzer({ ctx })` 注入 fake `ctx.llm`（参考 `tests/analyzer-llm.test.mjs`），构造固定的会话解析结果（`parsed`）与 digest，不依赖真实网络；失败路径（超时 / 非法 JSON / 预算耗尽）要有降级。
3. **保持 digest 预算**：`buildDigest` 输出必须 ≤1.5KB；新增字段时在测试里断言 UTF-8 字节数。
4. **保持合并幂等**：同一个会话多次扫描不应重复建卡；用户锁定字段不得被覆盖。
5. **隔离单会话失败**：解析失败只跳过该会话并计数，不能让整次扫描失败。
6. **文本上限只有一处**：截断值统一用 `server/store.mjs` 的 `TEXT_LIMITS`（客户端 `client/main.js` 有镜像常量）；新增/调整上限时同步改两处、补 `tests/store.test.mjs`，别在各调用点写魔法数字。
7. **状态信任规则**：AI/规则 `done` 在存在未完成手动子任务或锁定子任务清单时会被降级为 `in_progress`（见 `service.mjs` 的 trust rule）；改这块要补 `tests/service.test.mjs`，并确保历史记录里能解释原因。
8. **`seq` 语义**：引用序号用 `positiveSeqOrNull` 归一化——正整数或 `null`（永不为 0）；新增列表字段时同样处理，UI 只在有效时显示 `#N`。
9. **每日用量按本地日**：`todayKey` 使用用户本地日历日；改预算/用量逻辑时不要退回 UTC 日。
10. 使用 `discover({ trackParents: true })` 或 `parentClaimsCurrent()` 的调用方负责在退出、重启和删除临时目录前调用 `source.close()`。Windows 上 `persistent: false` 仍会持有目录句柄。读取线程在空闲回收和正常停止时先关闭监听，再退出。

### 存储与版本

- 存储版本常量在 `store.mjs`（当前 v2）。新增字段时同步更新裁剪逻辑与迁移函数。
- v1 → v2 的迁移路径已有测试覆盖；新版本迁移要新增对应测试夹具。
- 写文件必须走原子写（临时文件 + rename）。

## 6. 测试与检查

先用最相关的用例复现问题并检验修复，例如 `node --test tests/titles.test.mjs`。界面按场景筛选，权限和存储补拒绝与恢复用例，共享功能核对两端，交换或同步加验 `node platform/tests/cross-host.mjs`。日常按影响选命令。需要扩大范围时选 `npm run check`，需要双端构建时可直接选包含它的 `npm run check:preview`。同一提交、同一环境复用有效结果，不把下方命令表串跑一遍。正式发布演练已含预览检查和浏览器测试。

浏览器用独立的本机临时看板。可先列出名称，按不区分大小写的子串筛选，或用不同进程并发运行互不重叠的分片。每个分片单独返回结果，未命中场景会报错。

```sh
node tests/browser/run.mjs --list
node tests/browser/run.mjs --filter=SessionInbox
node tests/browser/run.mjs --shard=1/2
node tests/browser/run.mjs --shard=2/2
```

隐私检查可从本机环境变量 `SK_PRIVACY_TERMS` 接收逐行列出的额外字面量。不要把个人词表写入仓库。扫描结果只输出相对路径、行号和规则。超过 4 MiB 的候选文本会阻止通过，请先拆分或移出发布内容。

```bash
npm run build:client  # 将 client/ 源码、样式和共享英文文案组装为 client.js（检测孤儿文件与未展开 include）
npm run check:client  # 检查工作树中的 client.js 与源码一致
npm test              # node --test "tests/**/*.test.mjs"
npm run validate      # 包清单 / Cordis patch / 服务端模块与文件清单 / 市场索引
npm run check:privacy # 个人路径、凭证、真实会话 id 等敏感内容扫描（含 .vtt 字幕）
npm run check:docs    # 文档链接 / 同文件锚点 / 双语互链 / 截图 / 中英 README 结构 / Pages 落地页防硬编码版本
npm run build:demo    # 生成 dist/demo/ 独立演示页并同步 docs/index.html 章节导航（--check 只验不写）
npm run check:version # package.json、CHANGELOG、市场索引、SECURITY 与兼容范围一致性
npm run check         # 运行客户端同步、单元测试、演示校验与仓库全量门禁
node scripts/build-market-index.mjs --check # 校验 docs/index.json 与 docs/icon.svg 无漂移
npm pack --dry-run    # 查看将发布的 tarball 内容
```

每个 PR 只做一次[范围分类](../scripts/ci-scope.mjs)，再由两个 Linux 必需检查分工。新提交取消同一 PR 的过期运行。分类任务失败，两项检查都失败。

| PR 改动 | Node 22.19 | Node 24 |
| --- | --- | --- |
| 说明、市场索引和发版后入口更新 | 市场和发布记录测试 | 隐私、文档、演示资源、版本、市场生成 |
| 产品、共享代码、源码适配或测试 | 一次根单测 | 上述校验加客户端同步、仓库校验和 npm 包检查 |
| 外部 PR、工作流、未知路径或无法可靠比较 | 根单测和轻应用检查 | 全部仓库和 npm 包检查 |

随包指南变化也要验对应包。涉及共享源码或轻应用时，Node 22.19 加验平台测试、ZIP 和 Git 导入目录。新宿主按[准入规则](MARKET.md#预发布版的准入)验证。涉及平台行为时按影响在分支补测，可直接用本机或云端结果。

普通合入不重复跑。主线的任一预览标记或 `scripts/verify-main-ci.mjs` 变化才触发两份工作流。新增或更新标记、调整发版检查清单时，跑 Linux Node 22.19 和 24、两组 Chromium、MiniMax 成品检查。正常移除标记走精简检查。标签[复用同一提交的完整结果](MARKET.md#发布时怎样复用主线检查)。

修改安装说明、准备候选或更新入口时，推送前运行 `npm run check:docs`。这一步同时检查双语说明、固定链接的历史日期、候选与正式版标识、MiniMax 源码和两份下载链接，无需安装平台依赖。

覆盖率默认关闭。需要报告时，在 GitHub 的 **Actions → CI → Run workflow** 选择分支并勾选 `coverage`。这次手动运行会在 Linux Node 22.19 的运行摘要附上 **非阻塞** 报告，仅供参考。PR、推送、标签补跑和可复用调用均跳过覆盖率。也可在仓库根目录直接运行同一条命令。

```sh
node --test --experimental-test-coverage "tests/**/*.test.mjs"
```

候选 CI 在 Linux Chromium 中验证便签转任务、双窗口编辑与清理、任务验收、窄屏会话关联和备份预览冲突。浏览器测试在临时 DSH 目录中运行，使用模拟宿主界面和实际看板服务。本地运行：

```bash
npm ci --prefix tests/browser
npm run install:chromium --prefix tests/browser
npm test --prefix tests/browser
```

### 按需验证桌面平台

- 日常改动只跑相关用例。涉及路径、安装、文件权限或原生集成时，选择受影响系统。涉及浏览器差异时，选对应引擎和场景。优先复用本机或云端实测，记录提交、环境、结果和未验项。只有文档或 CI 变化且相关输入未变时，保留原有验证。
- 本机 macOS 安装浏览器依赖后，首次运行 `npm run install:webkit --prefix tests/browser`。用 `KANBAN_BROWSER_ENGINE=webkit npm test --prefix tests/browser -- --collect` 验证 WebKit。Windows 上安装 Chromium 后运行 `npm test --prefix tests/browser -- --filter=FirstUse`。验证两端打包时用 `npm run check:preview`。
- 缺少设备时，用 **Actions → Desktop checks → Run workflow** 选择已审阅的同仓分支、系统和一项检查。Browser 在 macOS 跑 WebKit，在 Windows 跑 Chromium 首次使用。Node 选 22.19 或 24。只启动一个任务，PR、主线与标签不会自动启动它。排队不算通过，确认存在影响发布的问题时先修复。

新增行为时：

- 规则引擎变化 → 补 `tests/analyzer.test.mjs`；模型解析 / 流解析 / 预算 → 补 `tests/analyzer-llm.test.mjs`、`tests/ai-models.test.mjs`、`tests/ai-budget.test.mjs`；
- 会话发现 / 解析 / digest / 产物提取 → 补 `tests/sessions.test.mjs`；
- 存储字段 / 迁移 / 损坏恢复 → 补 `tests/store.test.mjs` 或 `tests/store-robustness.test.mjs`；
- 扫描 / 合并 / 命令编排 → 补 `tests/service.test.mjs`；
- HTTP 设施 / 鉴权 → 补 `tests/http.test.mjs`、`tests/auth.test.mjs`、`tests/host-entry.test.mjs`；
- 包结构 / files 列表 → 补 `tests/package.test.mjs`；
- 市场索引 → 补 `tests/market-index.test.mjs`；
- 隐私相关改动 → 补 `tests/check-privacy.test.mjs`。

## 7. UI 开发与截图

- 按职责编辑 `client/` 中的源码，在 `client/board.css` 中使用 DSH 设计 token（见 [DESIGN.md](DESIGN.md)）。
- 打开浅色 / 深色两套主题、1680px 与 1280px 两档宽度、右侧栏 420/756 两档宽度自检。
- 交互自检覆盖扫描按钮三态、完成卡样式、抽屉重新研判、草稿冲突处理及可展开内容。
- 在最低支持版和当前桌面版的隔离 DSH 中验证两行页头、长列分页、完成列折叠、菜单键盘焦点、归档成功与失败，以及产物复制和预览。桌面文件操作可用测试替身记录系统打开参数。
- 截图可以用任意 CDP 工具（Playwright、Puppeteer、Chrome DevTools Protocol 脚本）驱动：

```js
// 伪代码：连接一个 headless Chrome，设置视口后截图
await page.setViewportSize({ width: 1680, height: 1050 });
await page.goto(instanceUrl);           // 带 token 的本地 URL
await page.getByText("任务看板").click(); // 打开看板
await page.screenshot({ path: "board-light.png" });
```

- 制作公开截图时**不要**使用真实会话 / 工作区 / 账号数据；建议构造一套完全虚构的 DSH home（自建 `workspace.json`、会话日志与看板状态），确认左下角不出现真实账号信息后再截图。
- 深色模式可通过页面注入 `prefers-color-scheme: dark`（CDP `Emulation.setEmulatedMedia`）或切换系统主题验证。

### 7.1 版本、升级与文档一致性

使用[隔离演练](RELEASE.md#隔离验证更新与文件同步)检查旧包读写、回退和重升。普通板保持 v2。MiniMax 将验收摘要分成两条带版本的固定项，仅用于本机存储和同端备份，不占用历史条目。读取时还原原始摘要并核对范围。超过 18 项固定字段的非标准卡片保留原生摘要，旧版可能拒绝导出。不要调用旧版内部接口清空所有固定项，这会一并删除兼容记录。

两端发现损坏时用 `.board-recovery` 保留隔离状态，将原配对配置移到 `paired-recovery.json`。原始损坏文件尚未替换时，旧程序仍可能手工迁移或新建配对。仅在新版保存抢救结果后，本机主文件才采用旧版只读的专用格式。旧程序仍可能导出缺少隔离标记的 JSON。切勿在用户目录试验降版。

开发版核验恢复与扫描时，使用独立 `DSH_HOME` 和 MiniMax 用户数据目录。切换 DSH 配置档仍会共享看板。先跑 `node --test tests/first-transfer.test.mjs tests/delivery-recovery.test.mjs tests/source-restore-workspace.test.mjs tests/scan-local-source-scope.test.mjs tests/scan-workspace-ownership.test.mjs tests/session-pending-user.test.mjs tests/backup-schedule.test.mjs`。用 `node tests/browser/run.mjs --filter=RecoveryIsolation` 和 `node platform/tests/browser.mjs` 核对抢救下载、归属不明副本的保护和确认流程。独立定时备份应使用解码后的 DSH 锁字段，与运行中的定时备份一致。

- **页头布局**。扫描、模型、快聊、设置和形态切换常驻，更多菜单收纳扫描详情与导出。窄栏用下拉选择视图。
- **核对未发布的宿主适配**。同版号的源码链接和 npm 包可能有不同的 `engines.dsh`。使用同一 `DSH_HOME` 和 `DSH_PROFILE` 运行 `./install.sh --check`，再对照[索引保证](MARKET.md#索引保证)核对实际目录和清单。这个命令只检查磁盘，宿主是否接受插件还需重启验证。
- **验证运行时版本**：以 profile 的 `node_modules` 为准，而不是仓库 `package.json`：

  ```bash
  node -p "require(require('os').homedir() + '/.dsh/profiles/desktop/node_modules/dsh-super-kanban/package.json').version"
  ```

- **演练升级**　在同时兼容新旧插件的宿主中，按[隔离验证](INSTALL.md#8-开发者隔离环境安装与升级验证)用两份解包目录检查旧卡、升级、回退和恢复。已发布版本可直接指定包名 `dsh-super-kanban@0.14.2`。
- **文档同步**：涉及安装/升级/UI 入口的改动，需同步更新 [INSTALL.md](INSTALL.md)、[TROUBLESHOOTING.md](TROUBLESHOOTING.md)、[MARKET.md](MARKET.md) 以及中英文 README 的截图与描述。
- **文档检查（CI 强制）**：`npm run check:docs` 会校验公开文档的相对链接与锚点、README 中英结构（章节数 / 表格 / 代码块 / 截图集合）、截图引用、GitHub Pages 落地页与历史 `plugin/` 布局残留；`npm run check:version` 会校验 `package.json`、`CHANGELOG.md`、`docs/index.json`、`SECURITY.md` 与文档中兼容范围的一致性。改文档后核对文档与隐私，涉及版本和兼容说明时加验版本。聚合检查已覆盖的项目无需重复。
- **发布包与文档版本**　README 的默认安装入口保持动态。正式版验包后，随市场更新核对折叠区的版本示例和兼容范围。安装时以公开索引与 npm `latest` 一致的版本为准。

### 手动核对 DSH 宿主

先运行 `node scripts/check-host-updates.mjs`。它只读查询 DSH 官方 Git 标签和 MiniMax Code 国内 macOS 正式更新源。DSH 从 0.3.0 预发布版起按 X.Y.Z 分组，对照 `scripts/check-host-updates.mjs` 的 `REVIEWED_DSH` 记录，能发现较早分支后来发布的新候选版。各组只记最高已核验版本，与清单中的加载范围分开。MiniMax 对比英文安装指南中最新的 macOS 实测版本。退出码 `0` 表示未发现更高版本，`1` 表示有待验版本，`2` 表示至少一端未能核实。检查不会下载宿主或改变兼容范围。发现新版本后，按接口变动选择验证。

使用已核对来源的官方 npm CLI 可执行文件。脚本会执行它并加载相邻的 `@deepseek-ai/dsh-app-boot`，仅适用于能解析该模块的安装。下例假设 `DSH_CLI` 已指向这个文件。

```bash
node scripts/check-dsh-host.mjs "$DSH_CLI"
node scripts/check-dsh-host.mjs "$DSH_CLI" --latest --smoke
```

- 默认离线核对 CLI 和加载器版本，分别以源码清单和本地市场首项调用官方检查器，不使用兼容豁免。市场被拒会单列，源码被拒、数据缺失或检查失败会返回非零。
- `--latest` 才通过 `git ls-remote` 查询官方 `dsh-v*` 标签，按 SemVer 取最高版本，打印标签和对象号。CLI 版本不一致或查询失败时返回非零并跳过试装。版本相同仍需核对安装来源。
- `--smoke` 在源码获准后检查 `client.js`，用临时 HOME 和 Web profile 离线安装。验证匿名拒绝、所有者建卡、导出及重启回读。默认测试不下载宿主，此命令不更新版本或市场，也不替代桌面验收。
- 有新标签时对照[准入规则](MARKET.md#预发布版的准入)。覆盖范围内的版本无需逐个修改清单。先检查加载、工作区、文件、模型和侧栏契约，按风险补测。接口行为无法从源码和自动化判断时再试装。核验完成后更新 `REVIEWED_DSH` 中对应 X.Y.Z 的记录。

#### DSH 0.4.0-rc.2 与 0.4.1-alpha.1

从 `dsh-v0.4.0-rc.1` 对照官方 [rc.2](https://github.com/deepseek-ai/deepseek-harness/tree/29eacede0b60be1d4943f53ab40854d55a207ffd) 和 [alpha.1](https://github.com/deepseek-ai/deepseek-harness/tree/c66d0951286d8351e85186dc50d660ae2703ba4c)。两版 CLI 均要求 Node.js `^24.22.3 || >=26.13.1`。插件 `0.13.3` 的历史市场记录精确列出这两个宿主。从 `0.14.2` 起，插件清单和市场记录只声明最低版本。用官方加载器核对下限、后续预发布版和跨主版本的加载资格。按宿主实际提供的接口启用功能，身份未知时拒绝访问。

- 加载器仍按包含预发布版本的规则核对 `engines.dsh`。保留宿主的配置解析、插件分组和令牌认证。使用上述两版官方 CLI 分别试装，复测匿名拒绝、所有者建卡、导出和重启。
- 工作区控制器新增的安装目录许可不由看板代选。文件核对走现有 `workspaceFiles.stat`，按会话核对路径、版本和可选大小。文件变化后重新核对。无需调用新二进制读取接口。
- 侧栏分栏、会话收件队列和模型重试生命周期调整均沿用现有宿主接口。只用已落地的助手回复时间推算承诺日期。保留原来的模型选择、取消与授权校验。
- alpha.1 的 Web 预设改用 PTC。按官方 [事件定义](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.1-alpha.1/packages/core/tool-registry-ptc/src/types.ts) 和 [工作树样例](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.1-alpha.1/snapshots/session/ptc-worktree/session.v4.jsonl)，在同轮配对 `tool/ptc-dispatch-start` 与 `tool/ptc-dispatch`。只收录已知本机根目录内、参数匹配且子调用明确成功的 `write` 或 `edit`。路径绑定开始时的目录。仍优先使用显式交付，文件是否存在按原有规则检查。回归入口为 `tests/ptc-dispatch.test.mjs` 和 `tests/service.test.mjs`。

本轮的取舍、复现条件和折叠简报基准见[质量复核](QUALITY-REVIEW.md)。

## 8. 代码风格

- Node ESM（`import` / `export`），浏览器半边使用 DSH 的模块加载器与 `React.createElement`。
- 不引入 `node_modules` 依赖；工具脚本只用 Node 内置模块。
- 对外部输入（会话日志、HTTP 请求、存储文件）保持防御式解析：非法内容只降级，不抛到上层。
- 不写死绝对路径；不在日志中打印凭证或完整会话原文。
- 注释解释「为什么」，而不是复述代码。

## 9. 发布流程

MiniMax Code 轻应用独立构建。个人作者的[社区投稿与更新](RELEASE.md#minimax-code-投稿和更新)不使用 DSH 版本标签。

[按影响合入](RELEASE.md#按影响审核与合并)后可继续累积改动。定版再按[发版清单](RELEASE.md)验证实际候选，按[市场步骤](MARKET.md)核实公开版本。DSH 和 MiniMax Code 独立发版。

本地来源适配修改后，可先运行 `node --test tests/local-sources.test.mjs tests/service.test.mjs tests/client.test.mjs`。隐私检查包括已跟踪文件和 Git 未忽略的新源码。用临时目录、合成索引和生成的会话 ID 验证目录发现、项目建议、预览与按 ID 刷新，再在隔离 DSH 中试走导入、项目归属和宽窄屏切换。

发布前在隔离 DSH 中检查 npm 打包产物。使用合成会话和本地测试模型覆盖项目编辑、日程、会话状态、三种形态的切换与互斥、悬浮入口的拖动和隐藏、共享模型切换、快聊各模式、追问、放入会话与取消。发布前在已安装两套测试依赖的检出目录运行 `npm run release`。预览期由 `.github/market-preview.json` 明确当前候选与已发布版的对应关系。仅在稳定版通过 npm 公网验包后审阅索引更新补丁，再合入并核对 Pages。详见[发布清单](RELEASE.md)。

## 10. 常见开发问题

| 现象 | 排查 |
| --- | --- |
| 改了 host 代码没生效 | 重启隔离 DSH 实例；确认 profile 的 bundles 中包含本插件 |
| 修改浏览器源码后没生效 | 运行 `npm run build:client` 并刷新窗口（必要时清缓存）；确认插件 bundle 从工作区加载 |
| 扫描总是 0 个会话 | 检查 `$DSH_HOME/storages/workspace.json` 与会话目录是否匹配；看扫描消息 |
| AI 不调用 | 确认设置里 AI 开启、隔离 DSH 已配置模型（默认或第三方 provider + API Key）、预算未用完、门控条件满足 |
| 截图出现真实信息 | 立即改用虚构演示数据，并在 PR 前跑一遍 `npm run check:privacy` |
| DSH 升级后接口报错 | 对照 DSH 插件机制变化，先确认 `cordis.patch.yml` 与 client 注入列表 |
