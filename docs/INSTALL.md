# 安装、验证、更新与卸载

本文说明如何把 **Super Kanban** 装进 DeepSeek Harness（DSH），以及**如何正确更新**、验证版本、回滚和卸载。

- 插件名：`dsh-super-kanban`
- 仓库：<https://github.com/topmindspace/dsh-super-kanban>
- 市场索引：<https://topmindspace.github.io/dsh-super-kanban/index.json>
- 许可证：[MIT](../LICENSE)

> 文档按 **0.12.x** 系列编写；具体可用版本以 DSH 插件页显示与 npm latest 为准。遇到问题请先看 [TROUBLESHOOTING.md](TROUBLESHOOTING.md)。

## 0. 前置条件

| 项 | 要求 |
| --- | --- |
| DeepSeek Harness | 看板 0.12.11 支持 DSH 0.2.1-rc.5 起的 0.2 系列、0.3.0-rc.1、0.3.0-rc.2、0.3.0-rc.3 和 0.3.0-rc.4。可用桌面版，或使用下文的独立 Web profile。 |
| Node.js | 插件自身要求 `>= 22.19.0`。桌面版自带 Node；独立 CLI 还要满足相应 DSH 发行版的要求。 |
| 模型服务 | 可选。DSH 未提供模型服务（旧版本/极简组合）时用本地规则分析；DSH 提供原生模型服务后，可跟随 DSH 默认模型或选择第三方模型启用 AI 研判 |
| 本机 DSH Home | 源码脚本需要先启动过目标 profile：桌面版使用 `desktop`；`dsh web` 在当前 `DSH_HOME` 创建 `profiles/web`。 |
| `bash` + `python3` | 仅源码脚本（方式 D2）与卸载脚本需要：`install.sh` / `uninstall.sh` 用 python3 读写 profile 清单；用插件页安装则不需要 |

> Windows 用户如遇到 `~` 路径问题，请在 Git Bash 或 WSL 中执行命令；DSH 桌面版的插件页安装本身不需要命令行。

当前源码 0.12.11 的宿主范围为 `>=0.2.1-rc.5 <0.3.0-0 || 0.3.0-rc.1 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4`。

### 桌面版与独立 CLI 的 Node 版本

使用桌面版不需要自行升级系统 Node。单独安装 npm 版 `dsh` 时，请检查当前 `node --version` 是否同时满足插件和 CLI 的要求。以下版本的 CLI 分别声明了这些要求。

| DSH CLI 版本（官方包清单） | CLI 声明的 `engines.node` |
| --- | --- |
| [0.2.1-rc.5](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.1-rc.5/apps/cli/package.json) | 未声明；不能据此认定该 CLI 支持 Node 22 |
| [0.2.2-rc.5](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/apps/cli/package.json) | `>=24.9.0` |
| [0.2.3-alpha.4](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/apps/cli/package.json) | `^24.22.3 \|\| >=26.13.1` |
| [0.3.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/apps/cli/package.json) | `^24.22.3 \|\| >=26.13.1` |
| [0.3.0-rc.2](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/apps/cli/package.json) | `^24.22.3 \|\| >=26.13.1` |
| [0.3.0-rc.3](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/apps/cli/package.json) | `^24.22.3 \|\| >=26.13.1` |
| [0.3.0-rc.4](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/apps/cli/package.json) | `^24.22.3 \|\| >=26.13.1` |

0.12.8 发布前在 macOS 的 Node 24.24.0 上分别启动 DSH CLI 0.3.0-rc.3 和 rc.4 的隔离 Web 实例，加载解压后的 0.12.8 安装包。两个版本均验证了侧栏入口、看板读取、合成会话扫描、状态图标、手动建卡和任务详情。[PR #31](https://github.com/topmindspace/dsh-super-kanban/pull/31) 另有 rc.4 桌面包加载源码的测试记录。此前已在 0.2.2-rc.5、0.3.0-rc.1 和 rc.2 的隔离环境验证过旧版插件。桌面文件操作通过接口测试覆盖。

0.12.10 发布前在 macOS 上用 DSH 桌面版自带的 0.3.0-rc.4 CLI 启动隔离 Web 实例，加载解压后的 npm 包。已验证侧栏入口、手动建卡、标签去重和保存、隐藏与临时查看、打开详情。

0.12.11 在同一版本的 macOS DSH Web 环境中复测了隔离安装包、建卡、标签隐藏和临时查看、详情、批量删除版本冲突保护及 ETag 条件轮询。未在 Windows 桌面端复测第三方市场安装。

如果第三方插件市场在 DSH 0.3.0-rc.4 上仍尝试安装看板 0.12.7，请先刷新目录。0.12.7 仅声明支持到 rc.2，从 0.12.8 起才包含 rc.3 和 rc.4。也可以在 DSH 的「插件 → 添加插件」输入 `dsh-super-kanban@0.12.11`，无需豁免兼容性检查。见 [#33](https://github.com/topmindspace/dsh-super-kanban/issues/33)。

自动扫描支持 DSH v4 的压缩和明文日志，以及[可选 SQLite 存储](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/session/session-persistence-sqlite/README.zh.md)的第 3 版数据库。看板只读数据库中未冷归档的事件，不触发迁移或解冻。冷归档需先在 DSH 打开再扫描。若同一会话有两种文件编码、数据库版本未知或迁移记录不匹配，界面会提示扫描不完整。SQLite 会话的原生归档请在 DSH 中处理。

## 1. 安装（四种方式）

> 每种方式都支持**安装特定版本**；示例使用 `0.12.11`。市场、npm 和 Git 标签以实际发布为准，未发布的源码可用方式 D 安装。
> 安装后可用 [2.3 节](#23-命令行查看实际安装版本)的命令验证实际版本。

### 方式 A：插件市场索引（推荐）

> 「发现（Discover）」来自 DSH 的实验性插件市场能力：先在 **插件 → 实验性插件** 中启用 **插件市场 / Plugin market** 并按提示重载 DSH。若你的 DSH 版本暂无该能力，请使用方式 B/C/D。

1. DSH → **插件** → **发现（Discover）**；
2. **添加索引源**，粘贴：

   ```
   https://topmindspace.github.io/dsh-super-kanban/index.json
   ```

3. 打开 **Super Kanban** 的详情页：这里会列出该插件在索引中的**全部可用版本**（按新→旧排列）；
4. **安装特定版本**：在版本列表里选择精确版本（如 `0.12.11`）→ **安装** → **启用**；选定哪个就安装哪个，第三方插件不会自动升级；
5. 回到主窗口按 `Cmd+R` 刷新。左侧栏出现「任务看板」即安装成功。

> 市场索引来自第三方（本仓库 `docs/`）。DSH 会在安装前提示信任风险，请确认来源为本仓库后再继续。
> 若索引 URL 暂时无法访问，说明对应版本尚未发布到 GitHub Pages，请改用方式 B/C/D。

### 方式 B：npm 包名

1. DSH → 插件 → **添加插件**；
2. 输入包名：
   - 不带版本：`dsh-super-kanban`（安装 npm latest）；
   - 带版本：`dsh-super-kanban@0.12.11`（**推荐写精确版本**，见第 3 节）；
3. 安装 → 启用 → 刷新窗口。

适合能访问 npm registry 的用户。插件无第三方运行时依赖。

**在 Web profile 安装特定版本**（先停止该 Web 实例）：

```bash
dsh plugin --profile web add dsh-super-kanban@0.12.11
```

### 方式 C：Git 仓库

1. DSH → 插件 → **添加插件**；
2. 粘贴仓库地址：`https://github.com/topmindspace/dsh-super-kanban`；
3. 安装（DSH 会把来源 pin 到具体 commit）→ 启用 → 刷新窗口。

适合想跟踪最新代码、或所在团队自建 Git 镜像的用户。

> **安装特定版本**：在 DSH 插件页直接添加仓库地址会 pin 到当时的 commit，不能直接指定 tag。
> 要固定到某个 Release，请克隆后 checkout 对应 tag，再按方式 D 安装：
>
> ```bash
> git clone https://github.com/topmindspace/dsh-super-kanban.git
> cd dsh-super-kanban
> git checkout v0.12.11        # 换成目标 Release 的 tag
> ./install.sh -y
> ```

### 方式 D：本地目录（源码脚本）

适合开发者和离线环境。

**D1. 插件页选择本地目录**：DSH → 插件 → 添加插件 → 选择本仓库根目录 → 安装 → 启用 → 刷新。

**安装特定版本**：先在克隆目录 `git checkout v0.12.11`（换成目标 tag），再在插件页选择该目录安装。

**D2. 命令行安装**（把工作区链接进 DSH profile）：先停止目标实例并等待插件安装、更新或卸载结束。指定 Web profile 时请按第 8 节操作。

```bash
git clone https://github.com/topmindspace/dsh-super-kanban.git
cd dsh-super-kanban
git checkout v0.12.11        # 安装特定版本：固定到目标 Release；跟随 main 则省略此行
./install.sh -y            # 交互式运行可去掉 -y
```

如果终端能找到 Node.js 22.19 或更新版，脚本会先只读核对 `client.js` 是否由当前 `client/` 和翻译源生成。若两者不一致，它会停止，既不改 profile 也不自动构建。先退出 DSH，在源码根目录运行 `npm run build:client`，再重试。没有合适的命令行 Node 时仍能链接可信的发布版检出，但会明确提示**未校验浏览器构建**；不要仅凭安装成功就认定开发中的界面已更新。

链接与启用分三步：

1. 把本目录链接到 `~/.dsh/profiles/desktop/node_modules/dsh-super-kanban`；
2. 原子更新 profile 的 `package.json`，登记依赖（`link:/path/to/checkout`）与 bundle；
3. 首次安装时把原 profile 清单快照到 `super-kanban-profile-backup.json`；该文件**仅作快照保留**，卸载时不会用它整体覆盖 profile（见第 5 节）。

源码安装链接的是工作区本身：`client.js` 改动刷新窗口即生效；host 半（`index.mjs` / `server/**`）改动需重载 profile
或重启 DSH 后生效，**无需重新安装**。同一个源目录已链接且启用时，重复执行安装脚本不会替换清单或模块链接；只有一侧缺失时只修复该侧。

> 安装或卸载提示 profile 忙、或 `package.json.lock` 正被占用时，等待 DSH 的插件操作结束，停止对应实例后再试。不要手动删除锁文件。

> 若提示 `different installation`，即使 `node_modules` 是软链或条目缺失，也不代表它归本仓库所有：先用本页 2.3 节核对来源。用原源码目录卸载（市场/npm 安装用 DSH 插件页卸载），再安装目标版本；不要手删链接、锁文件或其他插件配置。

> 想安装到其他已初始化的 profile 或隔离 home：
>
> ```bash
> DSH_PROFILE=my-profile ./install.sh -y
> DSH_HOME="$HOME/.dsh-dev" DSH_PROFILE=web ./install.sh -y
> ```

### 安装后写的依赖长什么样？

DSH 插件页安装 **npm/市场来源** 的包时，会把**精确版本**写入 profile 依赖；源码/本地目录安装写的是 `link:` 路径。两者升级方式不同（见第 3 节）：

```jsonc
// ~/.dsh/profiles/desktop/package.json
"dependencies": {
  "dsh-super-kanban": "0.12.11",                    // 插件页/npm 安装：精确版本
  // 或
  "dsh-super-kanban": "link:/path/to/checkout"    // 源码/本地目录安装
}
```

## 2. 验证安装与版本

在要核对的**源码目录**运行 `./install.sh --check`，不必先关 DSH。检查不会安装、修复、重编译、写配置或重载插件。默认核对桌面 profile；如要核对隔离 Web 实例，请使用启动它时相同的 `DSH_HOME` 和 `DSH_PROFILE=web`。

- **退出码 0**：磁盘上的依赖和模块链接都指向此目录，插件已列入启用清单，浏览器包也与当前源码一致。
- **退出码 1**：按提示检查具体原因，如 profile 不存在、来源不同、未启用、配置正忙或构建过期。不要用重装来代替核对。
- **已链接但缺少合适 Node（退出码 2）**：无法核对浏览器包。退出码 2 也用于无效参数；`--check` 不与安装的 `-y` 混用。

这项检查不联网、不比较 Git 远端，也不能证明正在运行的窗口已经载入这些字节。若刚改过 host 代码，请重启目标 DSH，再按下面的界面步骤验证。市场/npm 安装改看 2.3 节。

### 2.1 界面验证

安装或更新后，启用插件并刷新 DSH，再按以下步骤检查：

1. 从左侧栏打开「任务看板」，确认可以切换到「项目」与「列表 → 按到期日（日程）」。进入任一会话，确认页头有看板图标，界面上有悬浮入口。点入口展开悬浮看板，再点面板页头的「停靠到会话右侧」，确认右侧看板打开、悬浮面板随之收起。
2. 打开「更多看板操作 → 选择模型」核对当前选择，可跟随 DSH 默认或选定具体模型。点「应用模型」后，快聊和后续 AI 研判共用此选择。
3. 打开「快聊」，确认可以切换问答、写提示词、解释、总结、润色、译成中文和译成英文。有可用模型时，发送一条问答并追问，再试一次「放入会话」。

4. 测试本地源码时，打开「项目 → 从工具导入项目」，应能同时勾选 Codex 与 OpenCode。项目卡上的「可接入」表示该目录近 7 天有符合条件的会话，确认后会在项目内显示动态。源码预览可能沿用已发布包版本；核对实际 profile 的源码链接和这两个界面特征。[本地工具指南](LOCAL-TOOLS.md)

对照[界面截图](SCREENSHOTS.md)。入口缺失或界面仍是旧版时，先[核对实际安装版本](#23-命令行查看实际安装版本)，再按[刷新步骤](#35-更新后界面仍旧4-步快速排查)排查。

### 2.2 插件页查看版本

DSH → 插件 → **已安装** → 找到 **Super Kanban**：卡片/详情里会显示当前版本（「当前版本」字段或版本标签）。市场（发现）页也会标记「当前已安装 X.Y.Z」。

### 2.3 命令行查看实际安装版本

下面同一条 Node 命令适用于 macOS、Linux 和 Windows PowerShell。在启动 DSH 的同一环境执行：命令读取 `DSH_HOME` 和 `DSH_PROFILE`；没设置时默认检查用户目录下的 `.dsh/profiles/desktop`。如果之前只在安装那一行临时指定了 `DSH_PROFILE=web`，请先为当前终端指定它：

- bash / zsh：`export DSH_PROFILE=web`；PowerShell：`$env:DSH_PROFILE='web'`。
- 使用隔离 home 时也指定它。例：`export DSH_HOME="$HOME/.dsh-dev"`；PowerShell：`$env:DSH_HOME=Join-Path $HOME '.dsh-dev'`。

```bash
node -e "const fs = require('node:fs'), p = require('node:path');
const home = process.env.DSH_HOME || p.join(require('node:os').homedir(), '.dsh');
const profile = p.resolve(home, 'profiles', process.env.DSH_PROFILE || 'desktop');
const name = 'dsh-super-kanban', pkg = p.join(profile, 'node_modules', name);
const read = path => JSON.parse(fs.readFileSync(p.join(path, 'package.json'), 'utf8'));
console.log('Profile:', profile);
console.log('Requested:', read(profile).dependencies?.[name]);
console.log('Installed:', read(pkg).version);
console.log('Source:', fs.realpathSync(pkg));"
```

`Requested` 是 profile 记录的依赖规格，`Installed` 和 `Source` 是磁盘上的版本与实际目录。源码链接也可能沿用发布版号；检查 `Source` 是否为本次修改的仓库。Host 是否已加载这些改动，还要重载目标 profile 并核对界面或功能。

输出含义：

| 输出 | 含义 |
| --- | --- |
| `0.12.11` | 精确版本（插件页/npm 安装的典型结果） |
| `^0.12.0` | 可安装 0.12.x 补丁版本 |
| `^0.11.0` | 可安装 0.11.x 补丁版本 |
| `^0.10.0` | 可安装 0.10.x 补丁版本 |
| `link:/path/to/checkout` | 源码安装，版本跟随该目录，无需按版本升级 |

## 3. 更新插件（升级）

### 3.1 先理解升级模型（重要）

1. **第三方插件没有“自动升级”**。市场/索引只负责列出可用版本并执行**安装**动作；不会在后台自动替换已安装版本。
2. DSH 插件页只对**按需安装的官方插件**提供「更新」按钮；对第三方插件，界面会提示：**“其他插件请先卸载再安装新版”**。
3. 通过插件页/npm 安装的依赖是**精确版本**，所以升级 = **卸载旧版 → 安装目标版本**（不会只改个 `package.json` 就自动生效）。
4. 更新完成后：**先按 `Cmd+R` 刷新窗口**；如果界面没变，**完全退出 DSH 再重新打开**（客户端 bundle 有缓存）。
5. 跨 minor 升级必须用**精确版本**（见 3.3）；`^0.11.0` 只解析 0.11.x。
6. **升级到 0.11.0** 后会保留任务、项目、已选模型和活跃周期，并启用看板内知情审批（支持在全局看板、右侧看板、任务详情、悬浮看板与悬浮入口直接查看完整命令或方案正文并就地处理）。从 0.9.x 升级时，悬浮入口改为默认常驻，不需要时可右键入口选「隐藏悬浮入口」，或在「看板设置 → 显示与入口」关闭；默认看板形态沿用你之前的选择。新一轮结束后，入口上方可显示轮次结果。点对号标记本轮已查看；要验收整项任务，请打开任务详情，核对交付物和未完成子任务后点「确认验收」；安装时不会把历史轮次一次性堆上。

### 3.2 推荐升级步骤（所有安装方式通用）

1. **记录当前版本**（第 2 节），并确认目标版本（插件页 / npm / GitHub Releases / 市场索引）。
2. 需要回退保障时，在「维护与备份」导出 JSON，私下保存。要备份原机的整个看板存储目录，先完全退出共用该目录的 DSH 实例，再复制到新的私有位置，不要覆盖上一份备份。

3. 通过命令行更新桌面 profile 前，等待当前执行结束并完全退出 DSH；通过插件页更新时，保持窗口打开，按宿主的提示重载。
4. 按安装来源升级：

   **A. 市场（发现）**：插件 → 已安装 → Super Kanban → **卸载** → 插件 → 发现 → 打开 Super Kanban 详情 → 在版本列表里**选择目标版本**（如 `0.12.11`）→ **安装** → **启用**。

   **B. npm**：插件 → 已安装 → Super Kanban → **卸载** → 添加插件 → 输入**精确版本** `dsh-super-kanban@0.12.11` → 安装 → 启用。

   **C. Git**：插件 → 已安装 → 卸载 → 添加插件 → 重新粘贴仓库地址（DSH 会 pin 到当前 commit）→ 安装 → 启用。要**指定版本**，先按方式 C 的 tag 流程 `git checkout v0.12.11`，再用方式 D 的本地目录安装。

   **D. 源码 / 本地目录**：

   ```bash
   cd /path/to/dsh-super-kanban
   git fetch --tags
   git checkout v0.12.11     # 用目标 Release 的 tag；跟随 main 则用 git pull
   ./install.sh -y         # 重新链接（首次安装已 link 的可省略，但仍建议刷新 profile）
   ```

5. 重新打开 DSH → 按 `Cmd+R` → 按第 2 节验证版本与界面。

### 3.3 跨 minor 必须用精确版本

| 当前依赖规格 | 可安装版本 |
| --- | --- |
| `^0.10.0` | `>=0.10.0 <0.11.0` |
| `^0.11.0` | `>=0.11.0 <0.12.0` |
| `^0.12.0` | `>=0.12.0 <0.13.0` |
| `0.12.11` | 仅 `0.12.11` |

从旧版升级时，卸载后安装目标精确版本，例如 `dsh-super-kanban@0.12.11`。刷新窗口后按第 2 节核对实际运行版本。

### 3.4 高级：命令行升级（可选）

以下命令适用于由 CLI 管理的 Web profile。桌面应用提示 `managed exclusively by the Electron application` 时，通过桌面插件页安装，或按方式 D2 链接本地源码。

```bash
# 安装/升级到精确版本（dsh plugin 会把参数转发给 profile 里的 pnpm）
dsh plugin --profile web add dsh-super-kanban@0.12.11

# 卸载
dsh plugin --profile web remove dsh-super-kanban
```

- `dsh plugin …` 需要终端里能使用 `dsh` CLI；若没有，请优先使用插件页。

### 3.5 更新后界面仍旧？（4 步快速排查）

1. **刷新窗口**：`Cmd+R`（Windows/Linux 用 DSH 的重新加载入口）。
2. **完全退出 DSH 再打开**：只关窗口不够，插件/客户端 bundle 可能仍被旧进程持有。
3. **验证版本与依赖规格**：执行 2.3 节的两条命令。
   - node_modules 版本已是新版、但界面仍旧 → 多半是多 profile / 多窗口 / 旧进程问题：确认打开的 DSH 使用 `desktop` profile，关闭其他 DSH 实例后重开；
   - node_modules 版本仍是旧版 → 依赖规格问题（见 2.3 / 3.3），按 3.2 卸载重装精确版本。
4. **仍然不行** → 卸载后重新安装目标精确版本；再看 [TROUBLESHOOTING.md](TROUBLESHOOTING.md) 的「更新后 UI 未变」一节收集诊断信息。

## 4. 回滚到旧版本

旧插件未必能读取新版状态。重扫会话不能恢复手建任务、项目、备注或人工验收，不要靠删除状态文件回滚。

1. 在当前插件的「维护与备份」导出 JSON，保存在私有位置。
2. 要保留可原样恢复的本机副本，先退出共用该存储的所有 DSH 实例，再复制当前 DSH home 下的整个 `storages/super-kanban/` 到新的私有目录。不要覆盖以前的备份；通过桌面插件页切换版本时可在备份后重开。
3. 卸载当前版本（桌面使用插件页，Web profile 使用 `dsh plugin --profile web remove dsh-super-kanban`）；
4. 安装目标旧版本的**精确版本**（例如从 `0.12.0` 回滚到 `0.11.1`）：
   - 插件页：在市场详情页选择 `0.11.1`，或添加 `dsh-super-kanban@0.11.1`。
   - 源码：`git checkout v0.11.1 && ./install.sh -y`。
5. 启用 → 刷新窗口 → 按第 2 节验证。

> 出现「来自更新版本」或「不可写」时，保留原文件，先换回能读取该数据的插件，并检查磁盘与权限。可解析但版本较新的数据不应被当成损坏。确有损坏时先保留现场，优先在兼容版本的「维护与备份」预览已知良好的备份再恢复。

## 5. 卸载

- **插件页**：找到 Super Kanban → 禁用 / 卸载 → 刷新窗口。
- **源码脚本**：

  ```bash
  cd /path/to/dsh-super-kanban
  ./uninstall.sh -y
  ```

卸载逻辑：**定向移除**本插件在 profile 中的依赖项与 bundle 条目，并删除 `node_modules` 里的链接；**不会**用安装前的
`super-kanban-profile-backup.json` 整体覆盖 profile——避免丢掉首次安装之后其他插件 / 配置的改动。该备份文件仅作
首次安装前的快照保留，需要完全还原 profile 时可手动使用。**看板数据保留**，删除插件不会删除你的任务。

彻底清空数据请手动删除：

```bash
rm -rf ~/.dsh/storages/super-kanban
```

## 6. 数据位置

迁移或回滚前，可先在「维护与备份」导出 JSON，并按[恢复流程](WORKFLOWS.md#导出和恢复)核对导入预览。

| 内容 | 路径 |
| --- | --- |
| 看板状态（任务 / 设置 / 扫描状态） | `~/.dsh/storages/super-kanban/state.json` |
| 会话分析缓存 | `~/.dsh/storages/super-kanban/sessions-cache.json` |
| 损坏文件备份 | `~/.dsh/storages/super-kanban/backups/` |
| 导出 | 看板页头「⋯」→ 导出 JSON（或「维护与备份 → 导出备份」）：`super-kanban-YYYY-MM-DD.json`（如 `super-kanban-2026-11-05.json`） |

只读的数据源（插件不会修改）：`~/.dsh/storages/workspace.json`、`~/.dsh/sessions/**`、`~/.dsh/storages/session_projcache/**`。

## 7. 排障

常见问题的完整排查手册见 **[TROUBLESHOOTING.md](TROUBLESHOOTING.md)**。下面是最常见的几条：

| 现象 | 先做什么 |
| --- | --- |
| 更新后界面仍旧 / 看不到新功能 | 第 3.5 节：刷新 → 完全退出重开 → 检查版本与依赖规格 → 精确版本重装 |
| 左侧栏没有「任务看板」 | 刷新窗口 / 重启 DSH；仍没有见 [TROUBLESHOOTING](TROUBLESHOOTING.md#入口缺失) |
| 有入口但面板空白 / 一直加载 | 见 [TROUBLESHOOTING](TROUBLESHOOTING.md#看板空白或加载失败) |
| 扫描不跑 / 卡片不更新 | 手动点扫描；检查设置里「自动扫描」；见 [TROUBLESHOOTING](TROUBLESHOOTING.md#扫描不跑卡片不更新) |
| AI 一直不生效 / 模型不可用 | 检查「AI 联网研判」和「更多看板操作 → 选择模型」里的配置；见 [TROUBLESHOOTING](TROUBLESHOOTING.md#ai-不生效或一直等待) |
| 升级 DSH 后插件失效 | 先核对 DSH 版本是否在第 1 节支持范围内，再按 2.3 核对当前 profile 的版本与来源。源码链接指向正确目录时，重启目标实例即可加载已构建的代码，不必重装。若只是右栏或 AI 不可用，先检查对应宿主能力；需要换版本时先备份数据。 |

更多安全与隐私说明见 README 的「AI 与模型」一节与 [SECURITY.md](../SECURITY.md)；安全问题请按 SECURITY.md 私下报告。

## 8. 开发者：隔离环境安装与升级验证

不污染真实 `~/.dsh` 的推荐流程：

```bash
export DSH_HOME="$HOME/.dsh-dev"
dsh web --host 127.0.0.1 --port 56790 --no-open
# 首次启动创建 profiles/web；看到本机登录地址后按 Ctrl+C 停止这个实例。
DSH_PROFILE=web ./install.sh -y
dsh web --host 127.0.0.1 --port 56790 --no-open
```

在同一终端、同一仓库目录执行以上命令。用**第二次启动打印的本机登录地址**打开 Web 界面，再从左侧栏打开「任务看板」。`client.js` 改动刷新窗口即生效；host 半（`index.mjs` / `server/**`）改动需重载 profile（或重启该 DSH 实例）后生效。详见 [DEVELOPMENT.md](DEVELOPMENT.md)。

**复现/验证升级行为**（开发文档常用）：

```bash
# 1) 在隔离 profile 里安装一个旧范围，观察它不会跨 minor
dsh plugin --profile web add dsh-super-kanban@^0.4.0

# 2) 在该终端设置 DSH_PROFILE=web，执行第 2.3 节的跨平台命令，对照 Requested / Installed / Source
export DSH_PROFILE=web

# 3) 换成精确版本重装，确认界面换成 v0.12.11
dsh plugin --profile web add dsh-super-kanban@0.12.11
```

> 桌面版和 Web 实例使用各自的 profile。源码链接安装至 `desktop` 后重新打开桌面应用，核对项目页入口。
