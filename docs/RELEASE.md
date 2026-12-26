# Super Kanban 双端发版清单

一个仓库，两份安装包。DSH 走 npm 和 DSH 市场，MiniMax Code 走独立轻应用 ZIP。用户任选一端。演示页单独部署，不会替用户安装插件。

## 现在可以做的本地演练

使用项目要求的 Node.js，在仓库根目录执行。无需发布凭据，不会推送或切换用户的看板。

```sh
npm ci --prefix platform --ignore-scripts
npm run build:client
npm run check:preview
```

该命令检查生成文件、单测、[四周回放](REPLAY.md)、文档、隐私、版本、市场索引和轻应用测试，再生成下列本地产物。只想重打包时执行 `npm run pack:preview`。不在 Git 中提交 dist 目录。

| 用途 | 本地产物 | 如何确认 |
| --- | --- | --- |
| DSH 试装 | `dist/dsh/dsh-super-kanban-<版本>.tgz` 和同名 .sha256 | 检查 npm 文件清单和完整性。隔离环境中解包，加载 package 目录 |
| MiniMax Code 试装 | `dist/minimax/super-kanban.zip` 和同名 .sha256 | 清单、权限、随包文档和最低版本匹配。另起临时目录构建一次，校验 ZIP 字节一致 |
| 产品演示 | `dist/demo/index.html` 及同目录资源 | 用支持 HTTP Range 的静态服务预览，核对中英文字幕、10 个章节跳转、夜市清单与剪辑反馈、网站改版示例、48 秒 DSH Web 实录和早期专题片 |

在有浏览器环境的机器补跑下面三组交互测试和同版重启。双端交换测试会建立临时看板。录制脚本和所需字体见[开发指南](DEVELOPMENT.md#编译演示页)。

```sh
npm ci --prefix tests/browser --ignore-scripts
npm run install:chromium --prefix tests/browser
npm test --prefix tests/browser
node platform/tests/browser.mjs
node platform/tests/cross-host.mjs
node platform/tests/upgrade-sync.mjs --reopen
```

同版重启不覆盖跨版本迁移。另行准备可信旧版 ZIP 和同名 .sha256，用 `node platform/tests/upgrade-sync.mjs <旧版ZIP路径>` 测试不同版本间的恢复、增量与冲突处理。脚本会运行包内代码，只能使用经独立核实的可信安装包。

### 隔离验证更新与文件同步

仅使用来源可信、校验值已独立核对的两版安装包。下列命令运行包内代码。先在终端设置 `DSH_CLI` 为官方命令的可执行文件路径，`DSH_OLD` 和 `DSH_NEW` 为分别解开两份 npm 包后的 `package` 目录，`MINI_OLD` 为旧版 ZIP 路径。CLI 自身也要满足其 Node 版本要求，能在离线状态使用所需包管理器。旧版与候选版必须都支持这一宿主。

```sh
node scripts/verify-dsh-upgrade.mjs "$DSH_CLI" "$DSH_OLD" "$DSH_NEW"
node platform/tests/upgrade-sync.mjs "$MINI_OLD" dist/minimax/super-kanban.zip
node platform/tests/http-transfer.mjs "$DSH_CLI" "$DSH_NEW" dist/minimax/super-kanban.zip --full
node platform/tests/http-transfer.mjs "$DSH_CLI" "$DSH_NEW" dist/minimax/super-kanban.zip --incremental
node platform/tests/http-transfer.mjs "$DSH_CLI" "$DSH_NEW" dist/minimax/super-kanban.zip --paired
```

- DSH 使用新建的临时 Web profile 和回环端口，验证旧版写入、升级后交付与验收、回退编辑、再升级、恢复三个时间点、卸载重装与附件原文。可用同时支持两版插件的 0.3.0-rc.4 复测 0.12.11 和 0.12.12。
- 轻应用核对 ZIP 同名 `.sha256` 或同目录 `SHA256SUMS.txt` 中唯一匹配项。运行实际成品入口，模拟宿主请求鉴权。仍需登录桌面客户端检查真实安装列表、打开入口、权限提示、撤权和重启。
- HTTP 传输不加参数只传 16 MiB。`--full` 测试双向 32 × 16 MiB，`--incremental` 从 16 MiB 增至 512 MiB。两者都核对任务身份、每份文件的内容与归属、重启、纯任务增量和拒绝重放。大包测试请预留数 GiB 临时空间。
- `--paired` 让两端使用同一个临时系统用户目录，分开保存两份测试看板。脚本在测试资料内配对，等待后台定时器传输 512 MiB，暂停一个调度周期，恢复后核对反向任务、解绑和两端重启。只读取进度，遇到需人工确认的冲突就停止。
- 本地可另跑 `node scripts/bench-board-package.mjs` 检查大包配对、损坏、并发修改和失败撤销。加 `--existing` 或 `--wal` 测已有附件库，加 `--quick` 缩小负载。脚本模拟状态发布时空间不足，不会刻意写满磁盘。

在干净检出执行 `npm run release -- --dry-run` 检查两端构建、浏览器与同版重启。演练不推送、不发布，也不申请 npm 发布凭据。可单独按[市场说明](MARKET.md#发布前)只读核对现有 Trusted Publisher。当前采用仓主推送版本标签自动发布，不需要 GitHub 部署环境或第二位审核人。

## MiniMax Code 投稿和更新

| 目的 | 需要的操作 | 是否需要本仓标签 |
| --- | --- | --- |
| 本地安装、升级或回退 | 使用完整的 `dist/minimax/super-kanban/` 或对应 ZIP，按[安装说明](INSTALL.md#minimax-code-轻应用)备份后替换 | 不需要 |
| 个人作者分享 | 向 [MiniApps 社区](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps) 提交独立 PR，由社区审核 | 不需要 |
| 企业申请市场上架 | 按 [MiniMax 官方上架与分享说明](https://code.minimax.cn/docs/miniapp/authors/share)联系官方，另行确认资质和分发安排 | 不通过本仓标签办理 |

[官方渠道说明](https://code.minimax.cn/docs/miniapp/overview)区分个人投稿和企业上架。社区收录并不保证出现在客户端市场。推送本仓 `main` 会跑双端 CI 并刷新预览站，不会投稿、更新已安装的轻应用或发布 ZIP。不要为轻应用推送 DSH 的 `v*` 标签。

1. 投稿前检查社区仓库所有作者目录中的插件 ID，按[最新贡献规则](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/blob/main/CONTRIBUTING.zh-CN.md)准备。首次提交先 fork，在 `plugins/topmindspace/super-kanban/` 放入完整可运行的成品目录内容，包含隐藏的 `.minimax-plugin/`、双语指南、`catalog.json`、许可证与第三方声明。不要嵌套第二层同名目录，不手改社区根目录生成的表格。
2. 附与成品对应的源码和构建说明，保留可核验的来源提交号。禁止上传依赖缓存、个人会话、凭据和真实工作区。当前源码模板依赖仓库内的共享模块，直接导入 `platform/minimax/` 不能运行。
3. 在社区仓库根目录用 Node.js 22 或更高版本运行 `npm run check`，逐条核对警告。再在真实客户端安装并打开成品，记录操作系统、宿主版本、测试结果、未验项和数据访问范围。确认内容和发布授权后才提 PR。
4. 已收录应用沿用同一插件 ID 与目录，递增轻应用清单版本，更新实际文件、目录说明和测试记录，再提交社区 PR。更新前先备份并实测旧版升级和回退。已手动安装的用户需要自行安装新构建。

## 正式发布前

- [ ] 选定两个独立的新版本，查清远端版本是否已使用。当前源码的版本号可能与旧测试包相同。核对「维护与备份 → 界面版本」与目标包的 CLIENT_BUILD，并记录提交和整包校验值。较大的双端更新建议 DSH 进入新的次版本，MiniMax Code 先用新的预览版号。
- [ ] DSH 同步根清单、变更记录日期与比较链接、支持范围、安装示例和 `.github/market-preview.json`。公开索引保留已发布版本。MiniMax Code 同步插件清单、两份随包指南、目录说明和最低宿主要求。检查中英文首页、演示页的预览标识，按真实分发情况逐端更新。
- [ ] 逐项检查待提交文件，纳入新增脚本、测试、平台文件、锁文件和演示资源。禁止混入个人会话、配置、模型凭据、用户备份和构建缓存。用干净检出重新执行演练。
- [ ] 在隔离的真实 DSH 与 MiniMax Code 桌面端分别做新装和旧版升级。先导出备份，再测试拒绝权限、重新授权、模型中断、重开应用、跨日跟进和恢复。核对两端没有意外读取、重复建卡、自动发信或重复调用。
- [ ] 从两个同名项目各取一件任务，在同一台设备手动交换，检查私有会话不随卡迁移，双方改动需处理冲突。停用同步后验证断开。按[日常使用](WORKFLOWS.md)核对交付和退修。
- [ ] 由试用者在本机核对真实多日样本，按误判、遗漏、重复、接错任务分别计数。合成回放只保证固定场景，不代表真实模型命中率。记录系统版本、宿主版本、构建校验值和结果，不收集原始对话。
- [ ] 检查 CI 的 Linux、Windows、macOS、浏览器和跨端任务。确认当前提交、版本、分发渠道、备份及回退包后，再单独批准正式发布。

## 发布顺序和回退

1. **DSH**　按[市场发布步骤](MARKET.md)完成版本提交、索引校验和标签前检查。仅在决定正式发布时，由仓主为已合入 `main` 的提交推送匹配版本的新标签。标签工作流跑完双端 CI 后自动发布 DSH，核对公开包与 npm 分发标签后创建 GitHub Release。普通推送和本地演练不会启动发布。
2. **MiniMax Code**　在审核过的提交上手动运行 MiniMax Code preview 工作流，取同一次构建的 ZIP 和校验文件。确认桌面实测通过、包名和文件层级正确，再按批准的渠道分发。手动构建不会自动上架，DSH 的标签也不会公开此 ZIP。个人作者按[投稿和更新](#minimax-code-投稿和更新)办理社区收录。
3. **演示页**　Pages 随 main 分支的 docs 目录更新。稳定版公开验包通过后，按[市场步骤](MARKET.md)审核并合入同次运行的索引补丁。核对线上索引、视频跳转及两条安装路径。各端的安装入口与版本标识分别按实际发布状态更新。
4. **出现问题**　暂停对应渠道的分发。关闭自动配对，保留新旧两份备份。DSH 退到已验证的精确版本，MiniMax Code 恢复先前已校验的完整插件文件夹。先在隔离目录验证版本可读性，再恢复兼容备份。保留历史标签、市场版本和发布页，用新版本修复。
