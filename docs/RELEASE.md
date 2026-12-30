# Super Kanban 双端发版清单

一个仓库，两份安装包。DSH 走 npm 和 DSH 市场，MiniMax Code 单独构建可导入的 Git 目录和轻应用 ZIP。用户任选一端。演示页单独部署，不会替用户安装插件。

开发中按目标交付，按需推分支。稳定或需要审阅时一批一个 PR，试用返修回原分支。各端试装用完整源码 SHA 和整包 SHA-256 区分，不按轮次升版。定版时根据各端上一正式版和累计变化一次确定新版本，未发布试装号不作为递增基准。已公开版本不可覆盖。

高风险合并、正式发布及更新市场、Pages、Git 分发等公开入口需维护者另行明确授权。可在批次开始时一次指定目标、动作、渠道和同范围返修，按实际范围执行。越界先确认，不开启自动合并。通常在云端实现，本机可按任务和能力直接接手真机、权限或其他工作，无需先派云或重新询问。按[开发指南](DEVELOPMENT.md)在两端交接分支、SHA、已验结果、缺项和授权，同一时间仅一端写入。

## 现在可以做的本地演练

公开安装版本为 DSH 插件 `0.13.2` 和 MiniMax Code 轻应用 `0.2.3`。复现正式包时分别检出对应的发布标签。验收时记录各自的源码提交号、「维护与备份 → 界面版本」和安装包 SHA-256。仅凭版本号无法区分同版的不同构建。

**旧内部试装包单独处理**　DSH `0.14.0`、`0.14.1` 和 MiniMax Code `0.3.0`、`0.3.1` 均为未发布的内部构建，版本号分别高于 DSH `0.13.2` 和 MiniMax Code `0.2.3`。不要为它们打发布标签，也不要当成正式升级的起点。先保存草稿，暂停两端同步，导出含附件的完整备份，完全退出两端，另存原数据目录。用独立用户环境、全新数据目录和虚构数据试装，不覆盖日常安装，不让低版本直接读取试装目录。仅切换 DSH profile 仍可能共用存储。正式升级回退以各端上一正式版为起点。

按需选用下列预览或交互检查。准备正式发布时可直接做下文的发布演练，已含 `check:preview`、浏览器、跨端和同版重启，无需先逐项跑一遍。使用项目要求的 Node.js，在仓库根目录执行。无需发布凭据，不会推送或切换用户的看板。

```sh
npm ci --prefix platform --ignore-scripts
npm run build:client
npm run check:preview
```

该命令检查生成文件、单测、[四周回放](REPLAY.md)、文档、隐私、版本、市场索引和轻应用测试，再生成下列本地产物。只想重打包时执行 `npm run pack:preview`。不在 Git 中提交 dist 目录。

| 用途 | 本地产物 | 如何确认 |
| --- | --- | --- |
| DSH 试装 | `dist/dsh/dsh-super-kanban-<版本>.tgz` 和同名 .sha256 | 检查 npm 文件清单和完整性。隔离环境中解包，加载 package 目录 |
| MiniMax Code 试装 | `dist/minimax/super-kanban.zip` 和同名 .sha256 | 清单、权限、随包文档和最低版本匹配。独立重建并比对 ZIP、完整目录和暂存的 Git 内容 |
| MiniMax Code 的 Git 分发 | `dist/minimax/super-kanban/` 和同级 `.agents/plugins/marketplace.json` | 仅暂存这两项，检出后比对清单和所有文件。普通导入只选插件目录 |
| 产品演示 | `dist/demo/index.html` 及同目录资源 | 用支持 HTTP Range 的静态服务预览，核对中英文字幕、10 个章节跳转、夜市清单与剪辑反馈、网站改版示例、48 秒 DSH Web 实录和早期专题片 |

在有浏览器环境的机器按影响选用下面的交互测试和同版重启。双端交换测试会建立临时看板。录制脚本和所需字体见[开发指南](DEVELOPMENT.md#编译演示页)。

```sh
npm ci --prefix tests/browser --ignore-scripts
npm run install:chromium --prefix tests/browser
npm test --prefix tests/browser
node platform/tests/browser.mjs
node platform/tests/cross-host.mjs
node platform/tests/upgrade-sync.mjs --reopen
```

同版重启不覆盖跨版本迁移。另行准备可信旧版 ZIP 和同名 .sha256，用 `node platform/tests/upgrade-sync.mjs <旧版ZIP路径>` 测试不同版本间的恢复、增量与冲突处理。脚本会运行包内代码，只能使用经独立核实的可信安装包。

若开发包与已发布包版本号相同，用 `node platform/tests/upgrade-sync.mjs --same-version <已发布ZIP路径>` 核对两份不同构建。脚本还会在一次性目录内故意损坏清单，核对配对隔离、回退只读和健康备份恢复。此项不能代替跨版本演练，勿在用户目录复现。

**回退只读断言的适用范围**　`isolatedRollback` 要求不识别救援格式的旧端只读。正式版 `0.2.2` 属于这一类，必须保留这项检查。未发布的 `0.3.0` 试装包已支持同一隔离协议，允许在本机编辑救援副本。用它回退时，脚本在 `storage.writable` 得到 `true`，与预期的 `false` 不符。记录该项失败和未运行的后续步骤，不能据此判定救援编辑已传到对端，也不能将整套记为通过。

同协议试装包另用隔离数据核对重启前后仍处于 `partial`，同步和迁移被拒绝，双方游标、损坏原件及对端清单不变。解除配对并恢复健康备份后，再检查清单与迁移。单列这些结果，保留正式旧版回退测试。

### 隔离验证更新与文件同步

仅使用来源可信、校验值已独立核对的两版安装包。下列命令运行包内代码。先在终端设置 `DSH_CLI` 为官方命令的可执行文件路径，`DSH_OLD` 和 `DSH_NEW` 为分别解开两份 npm 包后的 `package` 目录，`MINI_OLD` 为旧版 ZIP 路径。CLI 自身也要满足其 Node 版本要求，能在离线状态使用所需包管理器。旧版与候选版必须都支持这一宿主。

```sh
node scripts/verify-dsh-upgrade.mjs "$DSH_CLI" "$DSH_OLD" "$DSH_NEW"
node platform/tests/upgrade-sync.mjs "$MINI_OLD" dist/minimax/super-kanban.zip
node platform/tests/http-transfer.mjs "$DSH_CLI" "$DSH_NEW" dist/minimax/super-kanban.zip --full
node platform/tests/http-transfer.mjs "$DSH_CLI" "$DSH_NEW" dist/minimax/super-kanban.zip --incremental
node platform/tests/http-transfer.mjs "$DSH_CLI" "$DSH_NEW" dist/minimax/super-kanban.zip --paired
```

- DSH 使用新建的临时 Web profile 和回环端口，验证旧版写入、升级后交付与验收、回退编辑、再升级、恢复三个时间点、卸载重装与附件原文。可用同时支持两版插件的 0.3.0-rc.4 复测 0.12.11 和 0.13.0。
- 轻应用核对 ZIP 同名 `.sha256` 或同目录 `SHA256SUMS.txt` 中唯一匹配项。运行实际成品入口，模拟宿主请求鉴权。仍需登录桌面客户端检查真实安装列表、打开入口、权限提示、撤权和重启。
- HTTP 传输不加参数只传 16 MiB。`--full` 测试双向 32 × 16 MiB，`--incremental` 从 16 MiB 增至 512 MiB。两者都核对任务身份、每份文件的内容与归属、重启、纯任务增量和拒绝重放。大包测试请预留数 GiB 临时空间。
- `--paired` 让两端使用同一个临时系统用户目录，分开保存两份测试看板。脚本在测试资料内配对，等待后台定时器传输 512 MiB，暂停一个调度周期，恢复后核对反向任务、解绑和两端重启。只读取进度，遇到需人工确认的冲突就停止。
- 本地可另跑 `node scripts/bench-board-package.mjs` 检查大包配对、损坏、并发修改和失败撤销。加 `--existing` 或 `--wal` 测已有附件库，加 `--quick` 缩小负载。脚本模拟状态发布时空间不足，不会刻意写满磁盘。

准备好 DSH 候选标记和依赖后，在干净检出执行 `npm run release -- --dry-run` 检查两端构建、浏览器与同版重启。演练不推送、不发布，也不申请 npm 发布凭据。可单独按[市场说明](MARKET.md#发布前)只读核对现有 Trusted Publisher。当前采用仓主推送版本标签自动发布，不需要 GitHub 部署环境或第二位审核人。

## MiniMax Code 投稿和更新

### 先选分发方式

| 想让用户怎么装 | 发布者准备什么 | 怎样更新 |
| --- | --- | --- |
| 无需手动下载 | 独立 Git 分支的完整成品目录。用户在「轻应用 → 创建旁的下拉箭头 → 从 Git 仓库导入」预览链接 | 固定提交，不自动跟随分支。重名时不要重复导入，按[升级指南](../platform/minimax/README.zh-CN.md#升级和卸载)处理 |
| 在客户端检查更新 | 同一成品分支附作者市场清单。仅在提供「添加插件市场」的客户端上试用 | 在「管理 → 市场」检查更新，核对自动同步开关。这个入口仍待真实客户端验证 |
| 本地测试或离线回退 | 同次构建的 ZIP 和校验文件 | 退出客户端后替换整个插件目录，保留数据和旧包 |
| 分享给社区 | 向 [MiniApps 社区](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps) 提交独立 PR | 每次更新沿用 ID、递增版本并提交新 PR。收录不保证出现在官方市场 |
| 企业申请上架 | 按[轻应用分享说明](https://code.minimax.cn/docs/miniapp/authors/share)联系官方，确认资质和分发安排 | 以双方约定为准 |

[通用插件表单](https://code.minimax.cn/docs/code/agents/plugin-submission)受理的 App 指 Connector 管理的远程 MCP 服务。当前包只提供 Mini App，不应选 App、MCP 或 Skill 代投。所有轻应用渠道独立于 DSH 的 `v*` 标签。推送 `main` 会跑 CI、刷新演示页，不分发成品或自动投稿。

### 准备 Git 导入和作者市场

在已审阅的干净主分支检出运行。先核对版本、测试结果和 ZIP 校验值。第二次起必须取回上一版 `origin/minimax-dist`，保留发布历史。

```sh
git fetch origin
# 全新检出即使复用同一提交的成品，也需要平台依赖才能校验 ZIP。
npm ci --prefix platform --ignore-scripts
# 缺少产物时先运行 npm run build:minimax --prefix platform 并核对摘要。
node scripts/prepare-minimax-import.mjs --prepare
```

- 常规检查只在临时仓库生成文件树。最后一条命令在本地生成一个独立的 Git 提交对象，记录来源提交和 ZIP 摘要，不切分支、不影响暂存区、不推送。已有分发分支时要求新版本更高。检查输出中的提交，不得带源码工作区、个人文件、缓存、ZIP 或多余的目录层级。
- 只有决定公开分发时才执行脚本打印的单分支推送命令。如远端已前进，重新获取、核对并准备，禁止强推。发布后核对 `https://github.com/topmindspace/dsh-super-kanban/tree/minimax-dist/super-kanban` 可访问且包含隐藏清单，在干净客户端预览提交和权限，实测安装与更新成功后再把链接放到双语首页和演示页。
- 作者市场使用同仓库、Git 版本 `minimax-dist`、空拉取目录。以首次安装、升一版、保留原任务和撤销授权为验收条件。不要让测试账号同时从 Git 导入和市场安装同名插件。公开前不要承诺自动升级。

### 个人作者投稿

1. 投稿前检查社区仓库所有作者目录中的插件 ID，按[最新贡献规则](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/blob/main/CONTRIBUTING.zh-CN.md)准备。首次提交先 fork，在 `plugins/topmindspace/super-kanban/` 放入完整可运行的成品目录内容，包含隐藏的 `.minimax-plugin/`、双语指南、`catalog.json`、许可证与第三方声明。不要嵌套第二层同名目录，不手改社区根目录生成的表格。
2. 附与成品对应的源码和构建说明，保留可核验的来源提交号。禁止上传依赖缓存、个人会话、凭据和真实工作区。当前源码模板依赖仓库内的共享模块，直接导入 `platform/minimax/` 不能运行。下方提供一个只导出必要源码的例子。
3. 在社区仓库根目录用 Node.js 22 或更高版本运行 `npm run check`，逐条核对警告。再在真实客户端安装并打开成品，记录操作系统、宿主版本、测试结果、未验项和数据访问范围。如用 AI 撰写 PR，请作者亲自写开头一到三句，保留测试结果、未验项可见，其余 AI 内容按社区规则折叠。核对发布授权后再投稿。
4. 已收录应用沿用同一插件 ID 与目录，递增轻应用清单版本，更新实际文件、目录说明和测试记录，再提交社区 PR。更新前先备份并实测旧版升级和回退。已手动安装的用户需要自行安装新构建。

仅在干净的临时社区检出中试装。将 `community` 设为该目录的绝对路径。下面的 Bash 示例适合首次投稿，先确认目标目录都不存在。

```bash
set -eu -o pipefail
: "${community:?请设置社区仓库绝对路径}"
app="$community/plugins/topmindspace/super-kanban"
test -f "$community/CONTRIBUTING.zh-CN.md"
test ! -e "$app"
test ! -e "$community/sources/topmindspace/super-kanban"
mkdir -p "$community/plugins/topmindspace"
cp -R dist/minimax/super-kanban "$app"
node platform/scripts/check-minimax.mjs --folder "$app"
git archive --prefix=sources/topmindspace/super-kanban/ HEAD LICENSE .gitattributes client server locales/en.mjs scripts/build-client.mjs scripts/validate.mjs platform/minimax platform/web platform/scripts platform/package.json platform/package-lock.json | tar -xf - -C "$community"
(cd "$community" && npm run check)
```

在导出的源码目录按[构建说明](../platform/minimax/README.zh-CN.md#从源码构建)重建，核对与投稿成品一致。提交前检查完整文件清单，尤其是隐藏文件。仅提交审核过的成品和对应源码，作者市场清单不属于社区插件目录。

## 按影响审核与合并

合并前确认最新头提交、当前 `main` 基线、实际差异、分类和审阅仍有效。核对维护者的合并授权、`Node 22.19` 与 `Node 24` 两项必需检查及受影响部分的证据。普通改动可先合入，累积多批再发布。日常交付时 CI 留在后台，合并时缺必需结果、仍有失败或风险未核实时停下。

**仅本项目的长期授权**　维护者已授权低风险改动在上述检查通过后直接走正常 PR 合并，无需重复询问。纯说明、测试小修、局部可回退且无敏感副作用的修复可按实际差异判断。精简 CI 不代表低风险。权限、隐私、数据、同步、CI 或发布机制、依赖、公开发布与入口更新、风险不明等须另获明确授权。不得绕过保护、强推、启用自动合并或自行发版。

| 涉及范围 | 按影响补充的证据 |
| --- | --- |
| 界面、共享行为 | 相关浏览器场景和受影响宿主的操作结果。依赖桌面特性的部分在对应真机验证 |
| 权限、隐私、数据、迁移和同步 | 拒绝、撤权、隔离、恢复、回退或跨端冲突的回归，使用合成数据 |
| 构建、依赖、发布或工作流 | 受影响包的清单与摘要、平台差异或规则回归。检查权限、来源和失败路径 |
| 市场和安装入口 | 公开验包、版本与链接、页面、历史记录及随包指南，确认公开更新已获授权 |

确需额外平台证据时，先复用同一提交有效结果。需要手动全量时，在已审查的同仓分支按需运行 `ci.yml` 或 `minimax.yml`，核对运行链接、事件、分支、完整 SHA 与具体任务。分支前进后重核差异。手动结果不能替代标签流程要求的主线检查。

## 正式发布前

锁定实际合入 `main` 的候选 SHA，云端核对两份全量 CI，本机并行隔离构建和双端真机验收。核对两包摘要、正式发布授权及下列结果。提交变化后重新比较差异、包和 CI，复测受影响部分。旧 SHA 的 CI 不能用于新提交，浏览器模拟不能替代真机。

按[必测清单](../scripts/verify-main-ci.mjs)核对 CI 的 5 个 Node、4 个浏览器任务及 MiniMax 的 `package`（含跨宿主和重启）。主线新增或修改任一预览标记会跑全量。DSH 标签[只复用同一 SHA 的可信完整成功](MARKET.md#发布时怎样复用主线检查)，缺失、取消或明确精简的套件须在原标签补齐，失败不得发布。MiniMax 独立发布也须确认该 SHA 双端全量通过。

- [ ] 核对两个独立的候选版本和远端占用情况。核对「维护与备份 → 界面版本」与目标包的 CLIENT_BUILD，并记录提交和整包校验值。不同内容的公开轻应用构建必须递增版本，方便市场识别更新。
- [ ] 核对 `CHANGELOG.md`。将本次中英文变更归入候选章节，留空 `Unreleased`。替换未发布候选时，比较链接从上一正式版开始。候选与公开渠道的状态只写在版本章节之外，并注明核对日期。
- [ ] 用 `release.yml` 中的 awk 规则在本地提取版本说明。确认中英文修复齐全，未混入其他版本的变更、未发布声明或旧版安装指引。两端独立发布，核对文案在任一端先发布时仍然准确。
- [ ] DSH 同步根清单、变更记录日期与比较链接、支持范围和 `.github/market-preview.json`。公开索引和安装示例保留已发布版本。MiniMax Code 同步插件清单、两份随包指南、目录说明和最低宿主要求。在 `.github/minimax-preview.json` 分别记录清单版本 `candidate` 与已核实的正式版 `latest`。公开 ZIP、校验文件和正式版源码链接仍指向 `latest`。
- [ ] 解开 npm 包和轻应用 ZIP，核对两端双语 README 及 Git 导入目录。发布后修改 `main` 无法改写已发包。默认安装入口应能查到正式版，升级前确认目标版本更高，ZIP、校验文件和源码须来自同一轻应用标签。固定版本示例只作注明日期的核验记录。
- [ ] 两端分别完成发布和公开验包后，随对应端的市场更新移除该端预览标记，同步更新安装示例、支持范围、变更记录和中英文首页、演示页的候选说明。保留另一端尚未发布的标记和正式版入口。
- [ ] 逐项检查待提交文件，纳入新增脚本、测试、平台文件、锁文件和演示资源。禁止混入个人会话、配置、模型凭据、用户备份和构建缓存。用干净检出重新执行演练。
- [ ] 在隔离的真实 DSH 与 MiniMax Code 桌面端分别做新装和旧版升级。先导出备份，再测试拒绝权限、重新授权、模型中断、重开应用、跨日跟进和恢复。核对两端没有意外读取、重复建卡、自动发信或重复调用。
- [ ] 从两个同名项目各取一件任务，在同一台设备手动交换，检查私有会话不随卡迁移，双方改动需处理冲突。停用同步后验证断开。按[日常使用](WORKFLOWS.md)核对交付和退修。
- [ ] 由试用者在本机核对真实多日样本，按误判、遗漏、重复、接错任务分别计数。合成回放只保证固定场景，不代表真实模型命中率。记录系统版本、宿主版本、构建校验值和结果，不收集原始对话。
- [ ] 检查 CI 的 Linux、Windows、macOS、浏览器和跨端任务。确认当前提交、版本、分发渠道、备份及回退包符合维护者明确批准的发布范围。

### 容量阻塞时的定向重试

**本机脚本仅用于非草稿 PR 或 `main`，禁止用于标签。** 仅在获准合并或发版且被阻塞时，用本机已有的 `gh` 权限检查一个任务。按场景选一行，填入 PR 编号（仅合并时）、完整候选 SHA 和目标任务的 `databaseId`。工作流选 `ci` 或 `minimax`。

```sh
node scripts/retry-hosted-job.mjs merge "$PR" ci "$SHA" "$JOB_ID"
node scripts/retry-hosted-job.mjs release main minimax "$SHA" "$JOB_ID"
```

默认只读。当前候选的最新运行须已结束，结论可为 `cancelled` 或 `failure`。除成功项外，每个任务都必须满足以下条件，包括指定的目标。

- 任务为 `cancelled`，未分配 runner，步骤列表为空。`started_at` 为 `null`，或与有效的 UTC `created_at` 完全相同。
- 唯一的 `failure` 注解明确说明多次尝试仍未获得 hosted runner。macOS 仅可另附一条已知的 arm64 容量排队 `notice`。

确认仍阻塞才在原命令末尾加 `--retry`，重核后仅补跑指定任务，每次运行最多补两次，保留通过项。真实失败、运行中取消、额外错误、过期、证据不全或超限即停，附链接和未验项。禁止循环或整套重跑。

#### 原标签的手动恢复

**仅限已获明确授权恢复本次正式发布的仓主。** 在 [Actions → Release](https://github.com/topmindspace/dsh-super-kanban/actions/workflows/release.yml) 打开已结束的原运行。确认是新建原版本标签的 `push` 触发了 `.github/workflows/release.yml`，发起人和重跑人均为仓主，`Verify release` 已通过。仅以下两种情况允许手动恢复。

- **发布前遇到容量取消**　主线[合法精简、缺失或取消](MARKET.md#发布时怎样复用主线检查)时，原标签会补跑 `Tagged CI` 或 `cross-host` 全量检查。确认 `Publish to npm` 尚未执行，逐项核对所有未通过任务及跳过原因。若有实际失败或其他疑点，立即停止。仅当上述证据确认阻塞完全源于 hosted runner 容量不足，才可单独补跑未获分配而取消的检查（如 `Tagged CI / Node 24` 或 `cross-host / package`）。保留通过项，同一标签仍须通过完整发布门槛，独立手动 CI 不能替代。
- **发布成功后验包重试耗尽**　按[验包恢复步骤](MARKET.md#验包重试耗尽时)核实，只重跑只读验包任务。

从原运行网址 `/actions/runs/<RUN_ID>` 取运行 ID，将 `TAG` 设为原标签名，先只读核对。

```sh
gh run view "$RUN_ID" -R topmindspace/dsh-super-kanban --json event,headBranch,headSha,jobs \
  --jq '{event, headBranch, headSha, jobs: [.jobs[] | {name, conclusion, databaseId}]}'
git ls-remote --tags https://github.com/topmindspace/dsh-super-kanban.git "refs/tags/$TAG" "refs/tags/$TAG^{}"
```

远端原标签指向的提交（附注标签取 `^{}` 行）、运行的 `headSha` 和已审定的主线提交须为同一完整 SHA。证据不全或不符即停，禁止移动或重打标签。按完整任务名和结论取目标任务的 [`databaseId`](https://cli.github.com/manual/gh_run_rerun) 作为 `JOB_ID`，不要用 `RUN_ID` 或任务网址末尾的数字。

[重跑单个任务也会触发依赖它的下游任务](https://docs.github.com/en/rest/actions/workflow-runs#re-run-a-job-from-a-workflow-run)，可能自动继续发布。确认符合上述条件后，仓主仅执行一次 `gh run rerun -R topmindspace/dsh-super-kanban --job "$JOB_ID"`，回到原运行核对结果。禁止循环或整套重跑。

## 发布顺序和回退

1. **DSH**　按[市场发布步骤](MARKET.md)完成版本提交、索引校验和标签前检查。仅在决定正式发布时，由仓主为已合入 `main` 的提交推送匹配版本的新标签。标签工作流[复用同一提交通过的双端 CI](MARKET.md#发布时怎样复用主线检查)，缺失、取消或合法精简的套件自动补跑全量。全部通过后自动发布 DSH，核对公开包与 npm 分发标签后创建 GitHub Release。普通推送和本地演练不会启动发布。
2. **MiniMax Code**　复用审核过的同一主线提交的已验构建。需要下载构建产物时手动运行 MiniMax Code preview 工作流，取同一次构建的 ZIP 和校验文件。确认桌面实测通过、包名和文件层级正确。在源码提交上创建 `minimax-v<轻应用版本>` 标签和独立 GitHub Release，附 ZIP 和校验文件，指定 `--latest=false` 保留 DSH 默认发行页。推送核验过的 `minimax-dist` 成品后，用客户端预览 Git 目录，重新下载发行包并比对摘要。两个标签各自独立，均不会自动上架轻应用。个人作者按[投稿和更新](#minimax-code-投稿和更新)办理社区收录。
3. **演示页**　Pages 随 main 分支的 docs 目录更新。稳定版公开验包通过后，按[市场步骤](MARKET.md)审核并合入同次运行的索引补丁。核对线上索引、视频跳转及两条安装路径。各端的安装入口与版本标识分别按实际发布状态更新。
4. **交付**　逐项核验本次授权的公开安装包、摘要、两个标签的源码 SHA、发行页、Git 分发与市场、Pages 和安装入口。全部通过即交付。索引合并后的重复 CI 只查一次，附运行链接、状态与未验项，默认由 GitHub 后台完成。除非明确要求，不等待、不另建跟踪。真实失败须报告并评估，影响公开目标时停止交付。
5. **出现问题**　暂停对应渠道的分发。关闭自动配对，保留新旧两份备份。DSH 退到已验证的精确版本，MiniMax Code 恢复先前已校验的完整插件文件夹。先在隔离目录验证版本可读性，再恢复兼容备份。保留历史标签、市场版本和发布页，用新版本修复。
