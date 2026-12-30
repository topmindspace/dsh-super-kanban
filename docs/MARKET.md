# DSH 市场与发布

DSH 在「插件 → 发现」中读取[市场索引](https://topmindspace.github.io/dsh-super-kanban/index.json)。若未显示「发现」，先检查实验性插件市场开关。也可在「添加插件」输入带版本号的完整包名 `dsh-super-kanban@0.13.2`。只填包名可能装到旧版。先核对[安装页](https://topmindspace.github.io/dsh-super-kanban/#install)与 [npm](https://www.npmjs.com/package/dsh-super-kanban) 的 `latest`，版本不一致时暂停安装。

第三方插件不会自动替换。升级前先暂停同步并导出完整备份，再按[安装与升级](INSTALL.md#3-更新插件升级)选择版本、启用并刷新。[回滚](INSTALL.md#4-回滚到旧版本)时用独立目录恢复升级前的正常备份。市场还支持固定 Git 提交。开发时可直接选择本地目录。MiniMax Code 轻应用使用[独立的成品目录或 ZIP](../platform/minimax/README.zh-CN.md)，不从 DSH 索引安装。

## 索引保证

[docs/index.json](index.json) 符合 DSH 市场 format 1。第一条版本记录决定落地页展示的版本和对应的 DSH 支持范围。每条记录保留原始发布时间、兼容范围和安装来源。Git 记录固定仓库与完整提交号，npm 记录对应公开 registry 的精确版本。

- 开发期间若仅源码新增宿主支持，在 `.github/unreleased-dsh.json` 填写当前已发布的 `version` 和新增的精确版本数组 `additional`。根清单范围必须等于索引首项范围按顺序追加这些版本。中英文 README 与安装说明把新增范围标为仅限源码。生成索引仍使用已发布范围，发布检查会拒绝此标记。
- 准备新候选版时，移除源码标记，按新版本更新清单、兼容说明和发布记录，再添加候选标记。两种标记不能并存。
- 预览期间，`.github/market-preview.json` 的 `candidate` 必须与根包版本相同，`latest` 必须与已发布索引首项相同，候选版本必须更新且尚未收录。普通构建和发版前检查均保留已发布记录。公开安装示例使用 `latest`，新增宿主单列在候选版下。
- `node scripts/build-market-index.mjs --check` 只读比对市场文案、版本记录和图标。修改展示信息时运行 `npm run market:index`，核对历史版本没有变化。候选期不能通过指定来源、提交或时间把候选版提前写入市场。
- 不可读、损坏、格式未知或混有其他插件的索引会阻止生成。先保留故障文件，核对可信发布提交与后续有效记录，仅修复损坏项。不要删掉索引重建、修改历史固定提交或移动发布标签。

## 预发布版的准入

[DSH rc.1 的宿主检查](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/boot/app-boot/src/plugin-compatibility.ts) 优先采用 `engines.dsh`，缺失时才检查 DSH 的 peer 依赖。SemVer 匹配开启 `includePrerelease`。[加载器](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/boot/app-boot/src/profile.ts) 会在应用补丁前跳过不满足要求且无豁免的插件。

逐个列出新预发布版是本项目的选择。宽范围可能接纳尚未验证的下一版候选，甚至下一次版本的预发布版。DSH 工作区已从单目录演进到环境和多根目录，插件还依赖认证、视图插槽、文件和模型接口。先用[手动检查](DEVELOPMENT.md#手动核对-dsh-宿主)发现版本差距，再核对接口并验证。仅当稳定系列有明确的兼容保证，最低和最高已测补丁、未支持预发布版的拒绝用例、Web 和桌面验收都有证据后，才考虑有边界的补丁范围。上界要排除下一系列的预发布版，范围内的预发布版也应逐一审查。

## 发布前

1. 试装用完整源码 SHA 和包 SHA-256 区分，返修沿用原分支。定版时从上一正式版一次定号，更新根清单、变更记录、兼容说明和预览标记，安装示例保留已发布版本。图标变化时同步 `docs/icon.svg`。本项目的低风险合并长期授权不含发布机制、正式发布和公开入口更新，这些操作另需明确授权，可按批次一次列明动作、渠道和同范围返修，不授予自动合并权。按[合并清单](RELEASE.md#按影响审核与合并)核对候选，保持工作区干净。
2. 安装[演练依赖与 Chromium](RELEASE.md)，按[正式发布清单](RELEASE.md#正式发布前)核对实际主线 SHA，云端核验全量 CI，本机并行隔离演练和双端真机验收。运行 `npm run release -- --dry-run` 即可覆盖下列演练项，无需串跑子命令。它会检查双端包、市场、浏览器、跨端和同版重启。`npm run release` 还会打印标签命令。两种方式都不会提交、打标签、推送、申请发布凭据或发布。
3. 检查待发提交里的 `.github/workflows/release.yml`、发布脚本、依赖和版本差异。确认发布提交已合入 `main`，并且正式仓库的写权限仍符合单人维护前提。普通分支推送、PR 和本地构建不会发布 npm 包。

### 核对 npm 绑定

当前采用单人自动发布。仓主推送匹配版本的新标签即表示决定发布。[npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) 的 GitHub 环境为可选项。保留现有连接，不创建 `npm-production`，无需第二位审批人、npm 暂存审批或长期发布令牌。

在包的 Settings → Trusted publishing 查看所有连接，或用支持 [npm trust list](https://docs.npmjs.com/cli/v11/commands/npm-trust/) 的 CLI 在交互式终端只读查询。如需二次验证，请在 npm 官方页面完成。

```sh
npm trust list dsh-super-kanban --registry=https://registry.npmjs.org --json
```

应只有一条 GitHub 连接，仓库为 `topmindspace/dsh-super-kanban`，工作流为 `release.yml`，不指定环境。需要直接发布权限 `createPackage`，允许同时具备 `createStagedPackage`。如已有仅含查询结果的 JSON，可用 `node scripts/verify-npm-trust.mjs < trust-list.json` 在本机离线核对。不要把登录链接、验证码或原始配置提交到仓库。CLI 需要交互验证时直接接管道可能返回 EOTP。字段核对不能证明连接仍在有效期内或实际 OIDC 已成功换取凭据。

仓主身份及标签检查由版本提交内的工作流执行。能修改工作流并推送标签的账号仍有发布能力。新增协作者、转移仓库或变更仓主时，先复核写权限、[标签规则](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets)和 npm 绑定，再决定是否引入受保护环境。连接不符时先排查，避免为演练删除旧连接或试发。[新建连接有首次发布时限](https://docs.npmjs.com/trusted-publishers/#trusted-publisher-configuration-expiry)。

## 发布时怎样复用主线检查

日常产品合入按影响及必需检查验收。正式发布集中核对全量检查和双端真机结果。主线新增或更改任一端候选标记时两份工作流均跑全量。标签前核对 `main` 实际提交的 **CI** 和 **MiniMax Code preview**。发布流程按[完整提交号查询 GitHub](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-workflow)，只认正式仓库由 `push` 触发的两份主线工作流。PR、手动触发、其他提交和同名检查均不能替代。

| 主线结果 | 发布流程 |
| --- | --- |
| 完整通过 | 逐项复用同一 SHA 的成功套件，保留标签、版本、市场和 npm 验包检查 |
| 合法精简 | 对应工作流的 `Classify changes` 明确记录 `Docs and market only` 或 `Core checks only` 步骤成功，CI 还须两个 Linux Node 检查成功。自动在标签上调用对应全量工作流，通过后才放行 |
| 仍在排队或执行 | 每 30 秒查询，约 30 分钟后仍未完成就停止发布。保留未验项并排查阻塞，禁止循环重试 |
| 某套已取消，或等 30 秒后仍查不到运行记录 | 只在标签上补跑缺少的那套，成功后才能发布 |
| 失败、无精简凭证却跳过必测任务、身份不符或查询异常 | 停止发布。仅当主线失败完全由未分配 runner 的容量取消造成时，按[定向重试](RELEASE.md#容量阻塞时的定向重试)核实处理。仍须全量通过，禁止重打标签 |

查看发布日志里的 `Verify successful main push jobs for this exact commit`，可找到复用的运行链接。变更 CI 任务名或矩阵时，同步核对[必测名单](../scripts/verify-main-ci.mjs)和[回归测试](../tests/verify-main-ci.test.mjs)。原标签补跑全量检查时若遇容量取消，按[原标签的手动恢复](RELEASE.md#原标签的手动恢复)处理，沿用原提交的流程。

## 自动发布与验包

1. 确定正式发布后，仓主在已核验的提交上按辅助脚本提示创建并单独推送新版本标签。工作流仅处理新建的版本标签，校验正式仓库和仓主的数字 ID、发起人、重跑人、工作流路径、标签与根清单版本、提交在 `main` 历史中、候选标记和索引。工作流在同一提交验证 Linux、Windows、macOS、浏览器和双端流程。
2. 双端 CI 通过后，发布任务复查身份、提交和远端标签，使用 OIDC 自动向 npm 发布并生成来源证明。只有精确版本元数据明确返回 404 才尝试首次发布。预发布版使用 [npm 的 next 标签](https://docs.npmjs.com/cli/v11/commands/npm-publish/#tag) 和 [GitHub prerelease](https://cli.github.com/manual/gh_release_create)，不设为最新版本，不生成市场补丁。
3. 独立的只读任务下载公开包，核验名称、版本、提交号、包地址、字节数与 SHA-512。稳定版必须对应 `latest`，预发布版必须对应 `next` 且 `latest` 保持稳定版本。公开缓存延迟时有限重试。失败即停，禁止重发、覆盖、移动标签或强改分发渠道。[验包重试耗尽时](#验包重试耗尽时)按下文核查。仅在验包通过且远端标签仍指向同一提交后，才从 CHANGELOG 创建 GitHub Release。默认保留发行页。显式开启 `PRUNE_OLD_RELEASE_PAGES` 后，稳定版仅保留最近三个稳定发行页，历史标签仍保留。
4. 稳定版通过后，从同次运行下载 `market-index.patch`，在与标签一致的分支核验并应用。补丁只能新增该 npm 版本并移除本次预览标记。若主分支已切换候选版本或补丁冲突，停止并先核对两边历史，禁止强制应用。

```sh
git apply --check market-index.patch
git apply market-index.patch
git diff -- .github/market-preview.json docs/index.json
node scripts/build-market-index.mjs --check
```

5. 生成补丁时仍按候选提交核对未改动的指南。提交前把安装示例、兼容范围和候选说明同步到已验包版本。轻应用也已验包时可一并移除其标记并更新随包双语指南，尚未发布则保留原入口和标记。核对 `npm run check:version`、`npm run check:docs` 和隐私检查。稳定或需要审阅时把本批市场与文档变更放在一个 PR。此类更新即使包含 `docs/index.html`、`platform/minimax/README.md` 和 `README.zh-CN.md`，同仓 PR 与主线也可免桌面和浏览器矩阵。两个 Linux 必需检查仍覆盖页面、索引历史及受影响包，按[实际影响](RELEASE.md#按影响审核与合并)审阅，核实合并与公开更新授权后合入。

分支部署以 `main` 的 `/docs` 为源，工作流使用 `GITHUB_TOKEN` 直接推送[不会触发 Pages 构建](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site#troubleshooting-publishing-from-a-branch)。必须核验 Pages 线上索引、落地页与精确版本安装。所有[授权目标](RELEASE.md#发布顺序和回退)通过即交付，重复 CI 只查一次并附链接、状态和未验项，默认不等、不另建跟踪，真实失败须报告。应用的授权与数据边界见[安全说明](../SECURITY.md)。

### 验包重试耗尽时

1. 获准恢复本次发布的仓主先按[原标签的手动恢复](RELEASE.md#原标签的手动恢复)核实运行身份、远端原标签和完整提交 SHA。确认原 `Release` 运行中 `Publish to npm` 已成功，唯一失败项为耗尽重试的只读任务 `Verify the published npm package`。
2. 在该提交的干净检出中按原工作流重建打包报告，用[验包脚本](../scripts/verify-registry-release.mjs)的 `--required` 模式只读核对 npm 公网的包名、精确版本、`gitHead`（同一 SHA）、tarball 地址、实际下载字节数及 SHA-512（`dist.integrity`）。核实稳定版的 `latest` 或预发布版的 `next` 指向该版本，预发布时 `latest` 仍指向稳定版。任一项未证实或不符即停。
3. 全部一致后，只在原运行定向重跑 `Verify the published npm package`，**绝不重跑 `Publish to npm`**。
4. 确认验包和原工作流均为 `success`，查验下游 `Create the GitHub Release for the verified package` 对应的原标签发行页。稳定版还须核对同次运行 `Prepare reviewed Pages update` 生成的 `market-index.patch`，再按[自动发布与验包](#自动发布与验包)第 4 步审阅。结果缺失或不符即停。
