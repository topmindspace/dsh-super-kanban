# Super Kanban 双端发版清单

一个仓库，两份安装包。DSH 走 npm 和 DSH 市场，MiniMax Code 单独构建可导入的 Git 目录和轻应用 ZIP。用户任选一端。演示页单独部署，不会替用户安装插件。

日常按[影响审核与合并](#按影响审核与合并)，可积累多批再发版。只有决定发布时才走[候选验收](#正式发布前)和[发布步骤](#发布顺序和回退)。下方的[本地演练](#现在可以做的本地演练)按需选用。

## 按影响审核与合并

- 维护者本人或本人已授权的任务，云端和本机沿用同一分支，稳定后提一个 PR。开发、换端、同范围返修和正常合入无需反复请示。指定只试用或暂不合并时，按指示停在该步。外部贡献须由维护者批准最新改动。
- 核对 PR 最新提交相对当前 `main` 的实际差异。受影响验证和两项必需检查通过、没有未解决的失败，即可正常合并。保留分支保护，不强推、不开启自动合并。**是否发版、更新哪些公开安装渠道由维护者本人决定**，已经明确的范围沿用原授权。
- 每个 PR 每次更新只分类一次，Linux `Node 22.19` 和 `Node 24` 分工验证。日常无需等待跨平台矩阵，普通合入不在主线重复跑。额外平台验证先复用有效结果，确有缺口再对已审阅的同仓提交选跑 `ci.yml` 或 `minimax.yml`。

| 改动 | 按影响选验 |
| --- | --- |
| 界面或宿主行为 | 看渲染、试关键操作。依赖桌面特性时在对应真机验证 |
| 权限、隐私、数据、迁移或同步 | 用隔离数据验证拒绝、撤权、恢复、回退或跨端冲突 |
| 构建、依赖、发布或工作流 | 核对受影响包的内容与摘要、权限、来源和失败路径 |
| 市场和安装入口 | 核对公开包、版本、链接、历史记录及随包指南 |

## 正式发布前

1. **定版**　试装用完整源码 SHA 和包 SHA-256 区分。从各端上一正式版按累计变化一次定号，不覆盖公开版本。核对远端版本占用、兼容范围和清单。DSH 按[市场说明](MARKET.md#索引保证)设置 `.github/market-preview.json`。MiniMax 更新插件清单、最低宿主要求、目录说明和随包双语指南，在 `.github/minimax-preview.json` 填候选版 `candidate` 和正式版 `latest`。公开入口仍指向已发布版本。
2. **核对发布内容**　把本次双语变更归入 `CHANGELOG.md` 对应章节，留空 `Unreleased`，比较链接从上一正式版开始。按 `release.yml` 的提取规则预览说明，确保任一端先发布时文案都准确。候选状态和带日期的公开版本核对记录放在版本章节外。排除个人数据、配置、凭据、备份和缓存。
3. **全量自动检查**　只验实际合入 `main` 的候选 SHA。主线仅在上述任一预览标记路径变化时触发两份工作流，新增或修改标记跑全量，正常移除时精简。按[必测清单](../scripts/verify-main-ci.mjs)核对 5 个 Node、4 个浏览器任务及 MiniMax 的 `package`。DSH 标签[复用同一 SHA 的可信主线结果，按套件补齐缺项](MARKET.md#发布时怎样复用主线检查)。MiniMax 独立发布也须在该 SHA 确认双端全量通过。
4. **按影响试装**　用干净检出构建或复用该候选的已验成品，核对包 SHA-256、随包说明和「维护与备份 → 界面版本」。只在受影响宿主做隔离真机验收，按改动选新装、从上一正式版升级、权限、重启或恢复。涉及跨端交换时再用两端验证冲突、隐私和停用同步。模拟结果与真机分开记录，合成回放不能证明真实模型命中率。
5. **返修**　提交改变后核对新 SHA 的差异、包和自动检查，手测只补受影响部分。相同输入和环境已有有效结果就复用，无需再在本地重跑全套。

## 现在可以做的本地演练

公开安装版本为 DSH 插件 `0.13.2` 和 MiniMax Code 轻应用 `0.2.3`。复现正式包时分别检出对应的发布标签。验收时记录各自的源码提交号、「维护与备份 → 界面版本」和安装包 SHA-256。仅凭版本号无法区分同版的不同构建。

**旧内部试装包单独处理**　DSH `0.14.0`、`0.14.1` 和 MiniMax Code `0.3.0`、`0.3.1` 均为未发布的内部构建，版本号分别高于 DSH `0.13.2` 和 MiniMax Code `0.2.3`。不要为它们打发布标签，也不要当成正式升级的起点。先保存草稿，暂停两端同步，导出含附件的完整备份，完全退出两端，另存原数据目录。用独立用户环境、全新数据目录和虚构数据试装，不覆盖日常安装，不让低版本直接读取试装目录。仅切换 DSH profile 仍可能共用存储。正式升级回退以各端上一正式版为起点。

使用项目要求的 Node.js，在仓库根目录按需执行。需完整演练时直接用[发布脚本](MARKET.md#发布前)，无需串跑下列检查。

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
- 轻应用核对 ZIP 同名 `.sha256` 或同目录 `SHA256SUMS.txt` 中唯一匹配项。运行实际成品入口，模拟宿主请求鉴权。涉及桌面特性时，用真实客户端检查安装列表、打开入口、权限提示、撤权或重启。
- HTTP 传输不加参数只传 16 MiB。`--full` 测试双向 32 × 16 MiB，`--incremental` 从 16 MiB 增至 512 MiB。两者都核对任务身份、每份文件的内容与归属、重启、纯任务增量和拒绝重放。大包测试请预留数 GiB 临时空间。
- `--paired` 让两端使用同一个临时系统用户目录，分开保存两份测试看板。脚本在测试资料内配对，等待后台定时器传输 512 MiB，暂停一个调度周期，恢复后核对反向任务、解绑和两端重启。只读取进度，遇到需人工确认的冲突就停止。
- 本地可另跑 `node scripts/bench-board-package.mjs` 检查大包配对、损坏、并发修改和失败撤销。加 `--existing` 或 `--wal` 测已有附件库，加 `--quick` 缩小负载。脚本模拟状态发布时空间不足，不会刻意写满磁盘。

## MiniMax Code 投稿和更新

### 先选分发方式

| 想让用户怎么装 | 发布者准备什么 | 怎样更新 |
| --- | --- | --- |
| 无需手动下载 | 独立 Git 分支的完整成品目录。用户在「轻应用 → 创建旁的下拉箭头 → 从 Git 仓库导入」预览链接 | 固定提交，不自动跟随分支。重名时不要重复导入，按[升级指南](../platform/minimax/README.zh-CN.md#升级和卸载)处理 |
| 在客户端检查更新 | 同一成品分支附作者市场清单。仅在提供「添加插件市场」的客户端上试用 | 在「管理 → 市场」检查更新，核对自动同步开关。这个入口仍待真实客户端验证 |
| 本地测试或离线回退 | 同次构建的 ZIP 和校验文件 | 退出客户端后替换整个插件目录，保留数据和旧包 |
| 分享给社区 | 向 [MiniApps 社区](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps) 提交独立 PR | 每次更新沿用 ID、递增版本并提交新 PR。收录不保证出现在官方市场 |
| 企业申请上架 | 按[轻应用分享说明](https://code.minimax.cn/docs/miniapp/authors/share)联系官方，确认资质和分发安排 | 以双方约定为准 |

[通用插件表单](https://code.minimax.cn/docs/code/agents/plugin-submission)受理的 App 指 Connector 管理的远程 MCP 服务。当前包只提供 Mini App，不应选 App、MCP 或 Skill 代投。所有轻应用渠道独立于 DSH 的 `v*` 标签。`main` 的 `docs/` 更新会刷新演示页，不分发成品或自动投稿。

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

## 容量阻塞时的定向重试

仅在合并或发布确被容量阻塞时，用本机 `gh` 权限核对目标任务。下列脚本适用于同仓非草稿 PR 和 `main`，**不用于标签**。填入完整候选 SHA 和任务的 `databaseId`，按场景选一行。主线工作流可选 `ci` 或 `minimax`。

```sh
node scripts/retry-hosted-job.mjs merge "$PR" ci "$SHA" "$JOB_ID"
node scripts/retry-hosted-job.mjs release main minimax "$SHA" "$JOB_ID"
```

默认只读。脚本检查最新运行已结束，除 PR 未展开的矩阵外，所有未成功项均有明确的 hosted runner 容量证据，且未分配机器、未执行步骤。核对通过后才在原命令末尾加 `--retry`，只补指定任务，同次运行最多两次。证据不足或有真实失败时保留链接和未验项，不循环或整套重跑。

### 原标签的手动恢复

**仅限仓主在本次发布授权范围内恢复。** 在 [Actions → Release](https://github.com/topmindspace/dsh-super-kanban/actions/workflows/release.yml) 打开已结束的原运行。确认是新建原版本标签的 `push` 触发了 `.github/workflows/release.yml`，发起人和重跑人均为仓主，`Verify release` 已通过。仅以下两种情况允许手动恢复。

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

1. **DSH**　仓主为已验主线提交推送匹配版本的新标签，按[自动发布与验包](MARKET.md#自动发布与验包)核对 npm 包、分发标签和 GitHub Release。普通推送和本地演练不会发布。
2. **MiniMax Code**　复用同一主线提交的已验成品。缺少可下载构建时手动运行 MiniMax Code preview，取同次 ZIP 和校验文件。核对包名、文件层级和摘要，在源码提交上创建 `minimax-v<轻应用版本>` 标签和独立 GitHub Release，附 ZIP 和校验文件，用 `--latest=false` 保留 DSH 默认发行页。重新下载并比对摘要。Git 分发、作者市场和社区投稿按[已选渠道](#minimax-code-投稿和更新)办理。
3. **公开入口**　各端公开验包成功后，按已定渠道更新索引、安装示例、支持范围和双语文档，移除对应预览标记。保留未发布端的标记和正式入口。Pages 随 `main` 的 `docs/` 更新，核对线上索引、落地页和受影响的安装路径。
4. **交付**　核实本批公开目标、标签对应的源码 SHA 和包摘要即交付。报告影响结果的失败与缺项。
5. **回退**　暂停对应渠道分发和自动配对，保留新旧备份。DSH 退到已验证的精确版本，MiniMax 恢复先前已校验的完整插件目录。先在隔离目录验证可读性，再恢复兼容备份。保留历史标签、市场版本和发布页，用新版本修复。
