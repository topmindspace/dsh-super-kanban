# 发布与分发（Marketplace & Distribution）

本文说明 **Super Kanban 如何分发给其他 DSH 用户**，以及维护者的发布流程。

## 1. DSH 的插件分发机制（事实说明）

DSH 当前**没有内置的公共插件商店**。它的插件分发有四种官方支持的路径：

| 路径 | 说明 | 适合 |
| --- | --- | --- |
| **插件市场索引（Discover）** | DSH「插件 → 发现」支持添加第三方 **市场索引 URL**（一个 format 1 的 JSON），用户可浏览、查看版本与来源、一键安装 | 普通用户（推荐） |
| **npm 包名** | 「插件 → 添加插件」输入 npm 包名（及版本），要求包内声明 `dsh.bundle` / `dsh.client` | 已发布 npm 的插件 |
| **Git 仓库** | 输入 Git 地址（提交被 pin 到 commit），要求仓库根目录是插件包 | 未发布 npm / 想跟进 main |
| **本地目录** | 输入本机插件包目录，适合开发与内部安装 | 开发者 |

> 官方随 DSH 安装附带的插件（`@deepseek-ai/*`）属于内置 on-demand 目录，第三方插件目前**不能直接提交进该目录**；第三方分发实际走上面的索引 / npm / Git / 本地目录四条路径。

## 2. 我们提供的分发物

| 分发物 | 地址 / 名称 | 状态 |
| --- | --- | --- |
| 市场索引（Discover 用） | `https://topmindspace.github.io/dsh-super-kanban/index.json` | 已上线（GitHub Pages，经典「从分支部署」：`main` 分支 `/docs`；发布前生成索引并与版本一起提交） |
| npm 包 | `dsh-super-kanban`（npm latest） | 由 GitHub Actions 在打 tag 时自动发布（npm Trusted Publishing） |
| Git 仓库 | `https://github.com/topmindspace/dsh-super-kanban` | 公开 |
| 本地/手动安装 | 仓库内 `./install.sh` | 可用 |

## 3. 用户怎么安装（给其他用户）

### 方式 A：市场索引（Discover，推荐）

> Discover 来自 DSH 的**实验性插件市场**，部分发行版默认关闭。先在「插件 → 实验性插件」中启用 **插件市场 / Plugin market**，按提示重载 DSH；「插件」页出现 **发现（Discover）** 标签即可继续。

1. DSH → **插件** → **发现（Discover）**
2. **添加索引源**，粘贴：`https://topmindspace.github.io/dsh-super-kanban/index.json`
3. 在列表中选中 **Super Kanban** → 打开详情页（`versions` 里会列出索引中的全部可用版本）→ **安装** 目标版本 → 启用 → 刷新窗口（`Cmd+R`）

> 如果你的 DSH 版本还没有 Discover 能力，直接使用方式 B（npm）或方式 C（Git 仓库）。

### GitHub Pages 发布路径（维护者事实）

仓库 Settings → Pages 使用 **Deploy from a branch**（`main` / `/docs`），页面地址为 `https://topmindspace.github.io/dsh-super-kanban/`。

- `docs/index.html` 是真实对外落地页，`docs/index.json` 是被 Discover 拉取的索引；
- `docs/.nojekyll` 关闭 Jekyll 处理，保证 `index.json` 与静态资源按原样发布；
- 市场索引在推送 tag 前生成并与版本一起提交，Pages 随 `main` 自动更新；
- CI 的 `npm run check:docs` 会校验落地页（`lang`、`<title>`、指向 `./index.json` 的链接、
  `.nojekyll`、无硬编码版本号、本地资源存在），防止页面提前失效。

> 落地页从 `./index.json` 读取当前版本。安装示例使用本次发布的精确版本。

### 方式 B：npm 包名

DSH → 插件 → 添加插件 → 输入包名：`dsh-super-kanban`（安装 npm latest），或写**精确版本**（如 `dsh-super-kanban@0.12.10`，升级时推荐）→ 安装 → 启用 → 刷新。

### 方式 C：Git 仓库

插件 → 添加插件 → 粘贴 `https://github.com/topmindspace/dsh-super-kanban` → 安装（DSH 会 pin 到具体 commit）→ 启用 → 刷新。

### 方式 D：本地目录

插件 → 添加插件 → 选择本地目录（本仓库根目录）→ 安装 → 启用 → 刷新；或直接运行仓库内 `./install.sh`。

安装完成后：左侧栏出现「任务看板」；会话页头出现看板图标，会话界面出现悬浮入口。

### 从市场升级（用户视角）

市场（Discover）只负责**展示版本并执行安装**，**没有自动升级动作**：不会在后台替换已安装版本。第三方插件也没有插件页的「更新」按钮（该按钮只给按需安装的官方插件），DSH 对第三方插件的提示是「其他插件请先卸载再安装新版」。

因此从市场升级的流程是：

1. 插件 → 已安装 → Super Kanban → **卸载**；
2. 插件 → 发现 → 打开 Super Kanban 详情页：`versions` 会列出索引里的全部可用版本（新版本随每次 Release 更新索引后出现）；
3. 在版本列表里**选择目标版本** → **安装** → **启用** → 刷新窗口（必要时完全退出 DSH 再打开）。

注意：

- 插件页安装 npm/市场来源会用 `pnpm add --save-exact`，把**精确版本**写入 profile 依赖；所以升级需要重新安装目标版本，而不是只点一下刷新。
- 手动使用范围依赖时，`^0.11.0` 只解析 0.11.x。升级到 0.12.10 时，在版本列表选择该版本，或输入 `dsh-super-kanban@0.12.10`。
- 维护者在发版推送前提交 `docs/index.json`，GitHub Pages 随主分支部署。等待索引部署完成后，刷新发现页即可看到新版本。

更完整的用户升级/验证/回滚步骤见 [INSTALL.md](INSTALL.md#3-更新插件升级)。

## 4. 市场索引格式（format 1）

索引是单个 JSON 文件，由 DSH 的 `@deepseek-ai/dsh-plugin-market-index` 校验。核心结构：

```jsonc
{
  "format": 1,
  "title": { "en": "Super Kanban Market", "zh": "Super Kanban 市场" },
  "description": { "en": "…", "zh": "…" },
  "metadata": {
    "categories": { "productivity": { "title": { "en": "Productivity", "zh": "效率" } } },
    "labels": { "kanban": { "title": { "en": "Kanban", "zh": "看板" } } },
    "sortKeys": {}
  },
  "plugins": [
    {
      "name": "dsh-super-kanban",
      "title": { "en": "Super Kanban", "zh": "Super Kanban 任务指挥台" },
      "description": { "en": "…", "zh": "…" },
      "icon": "./icon.svg",                       // 相对索引 URL 解析
      "author": "topmindspace",
      "homepage": "https://github.com/topmindspace/dsh-super-kanban#readme",
      "repository": { "url": "https://github.com/topmindspace/dsh-super-kanban" },
      "metadata": { "category": "productivity", "labels": ["kanban"], "keywords": ["dsh", "kanban"] },
      // 详情页默认展示 versions 中的第一个（按版本号从新到旧排列）；
      // 也可选填 "defaultVersion": "0.5.2" 指定默认版本。
      "versions": [                              // 索引中的全部可用版本（新版本由维护者生成）
        {
          "version": "0.5.2",
          "publishTimestamp": 1794000000,          // Unix 秒
          "engines": { "dsh": ">=0.2.1-rc.5 <0.3.0" },
          "source": { "type": "npm" }              // 或 { "type": "git", "url": "...", "commit": "<40位 SHA>" }
        },
        {
          "version": "0.4.1",                    // 历史版本保留，便于回滚/固定版本安装
          "publishTimestamp": 1793700000,
          "engines": { "dsh": ">=0.2.1-rc.5 <0.3.0" },
          "source": { "type": "git", "url": "...", "commit": "<40位 SHA>" }
        }
      ]
    }
  ]
}
```

维护者运行 `npm run market:index`。新版本默认固定到当前 Git 提交，也可在**首次收录时**选择 `--commit=<sha>` 或 `--source=npm`。同一版本重复运行会保留原记录，不随 HEAD 改变，也不重写发布时间。提交索引后 GitHub Pages 自动更新。

## 5. 发布流程（维护者）

维护者完成验证后可合入自己的 PR，并直接向 main 提交发布版本。外部贡献通过 PR，由 Node 22.19、Node 24 的 CI 和维护者审批后合入。

1. 同步远端 main。默认只升补丁版本号，更新 package.json、CHANGELOG.md 和安装示例。支持版本线变化时更新 SECURITY.md。修改插件图标时，将对应的 `docs/icon.svg` 同步到同一版本代码提交。提交版本代码，保持工作区干净。
2. 运行 npm run release。辅助脚本生成索引，指向已提交的版本代码，并执行仓库检查。
3. 提交生成的 docs/index.json 与 docs/icon.svg，打版本 tag。一次推送 main 和本次 tag。
4. 发布工作流检查 tag、包版本和索引指向；同一 tag 的 Linux/Windows Node 与 Chromium 流程通过后才发布 npm。工作流匿名下载该精确版本并验证包内容，再从 CHANGELOG 创建 GitHub Release。Windows 单元测试与 Chromium 工作流并不等同于真实 Windows 桌面人工验收。
5. 核对 Release、npm 精确版本和公开市场索引。默认保留历史 Release 页面。仅当仓库变量 `PRUNE_OLD_RELEASE_PAGES` 设为 `true` 时，工作流才清理到最近三个页面，保留历史标签。

```bash
npm run release
git add docs/index.json docs/icon.svg
git commit -m "chore: refresh market index"
release_version=$(node -p "require('./package.json').version")
git tag -a "v$release_version" -m "v$release_version"
git push --atomic origin HEAD:refs/heads/main "refs/tags/v$release_version"
npm view "dsh-super-kanban@$release_version" version
```

首次打 tag 前，在 npm 包的 Trusted Publisher 中选择 GitHub Actions，绑定 `topmindspace/dsh-super-kanban` 的 `release.yml`，Environment 留空，仅允许 `npm publish`。发布任务通过 OIDC 获取短期凭证并生成来源证明。新绑定必须在 [48 小时内](https://github.blog/changelog/2026-10-02-unvalidated-npm-trusted-publishing-configurations-now-expire/) 成功发布一次，过期时需重新建立绑定。重跑相同 tag 时，已存在的版本只做核验，不重复推送：公开 npm 的 gitHead 必须等于 tag 的代码提交，下载的 tarball 字节数和 SHA-512 必须与通过文件清单检查的本地打包结果一致。发布前仅元数据明确返回 404 时允许首次发布。发布后等待公开索引和压缩包同步，遇到 404、限流或部分临时 HTTP 错误时，最多重试 24 次，重试间隔合计最多 601 秒，覆盖版本元数据与压缩包分别缓存 404 达 300 秒的情况。公开核验从开始计时，超过 11 分钟不再发起新一轮请求。最后一轮的元数据与压缩包请求各限时 30 秒，发布任务的总时限为 20 分钟。验证通过即结束等待。提交号、包地址或完整性不符时立即停止。重跑同一标签，不移动标签或覆盖已有版本。

### 索引提交与校验

市场首页的中英名称、简介和标签可独立更新。`node scripts/build-market-index.mjs --check` 只读比对生成结果；有漂移时运行 `npm run market:index`，核对仅展示信息变化，既有版本记录不应变化。

索引可以指向 tag 之前的版本代码提交。对当前发布版本，工作流先核对安装位置：Git 来源必须是包清单所指仓库的根目录，npm 来源必须使用公开 npm registry。再检查 Git 提交属于 tag 的历史，且包清单、声明的分发文件、两份 README、许可证及市场图标在两棵 Git 树中一致。CI 与发版共用 `scripts/check-package.mjs` 核对 npm 实际打包清单；意外纳入根目录文件也会失败。索引自身可在后续提交更新，但不能让相同版本的市场插件与 npm 运行代码分叉。已收录版本的来源、提交、发布时间、DSH 范围不随重跑改变；若要换源码或改变支持范围，升插件版本，追加一条新记录。

0.12.4 使用 `>=0.2.1-rc.5 <0.3.0-0`，排除 DSH 0.3 的预发布版。0.12.5 增加对 DSH 0.3.0-rc.1 的支持，0.12.7 再加入 0.3.0-rc.2，0.12.8 再加入 0.3.0-rc.3 和 0.3.0-rc.4。每个预发布版分别精确列出，后续版本需要单独验证。旧版索引仍保留发布时声明的范围。

**恢复索引**：如果文件不能读取、JSON 损坏、格式未知，或它还包含别的插件，生成器会停止。不要删除它再生成，否则会丢失历史；先保留故障文件。从可信的最新发布提交核对完整版本列表及其固定 SHA，恢复仅损坏的记录（或经核实完整的最后一份索引），保留之后的有效条目，然后运行 `node scripts/build-market-index.mjs --check`。恢复原有事实与重新发布不同：不要用新提交替换旧版的固定 SHA。

### npm staged release 批准

常规工作流运行 `npm publish`。若维护者另行使用 staged publishing，需在 npm 的 Staged Packages 页面审核并用 2FA 批准。也可用 npm CLI 11.15.0 及以上的 `npm stage approve <stage-id>`。见 [npm staged publishing](https://docs.npmjs.com/staged-publishing/)。

## 6. 索引来源

Super Kanban 的索引由本仓库维护，通过 GitHub Pages 提供。DSH 的发现页读取添加的索引并展示版本，Git 安装使用索引记录的提交。

## 7. 安全与信任

- 市场索引内容来自第三方，DSH 会在安装前提示信任风险；用户应自行确认来源（本仓库）。
- 看板只读本机会话并在本地保存任务。研判、润色与快聊经 DSH 使用看板选择的模型。数据范围见 [SECURITY.md](../SECURITY.md)。
- 发布物不包含任何凭证；仓库 CI 会运行隐私扫描（`scripts/check-privacy.mjs`）阻止个人路径/密钥进入 Git。
