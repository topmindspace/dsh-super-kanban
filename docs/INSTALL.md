# 安装、验证、更新与卸载

**先选正在使用的应用。** 两端分别安装、保存和升级。首次使用只需选一端。最近的 DSH 正式版本为 `v0.12.11`，当前双端预览尚未发布。实际可安装版本以插件市场或 npm 为准。

| 应用 | 获取和安装 | 核对位置 |
| --- | --- | --- |
| DSH 已发布版 | [插件市场](#方式-a插件市场索引推荐)或添加 npm 包 `dsh-super-kanban`，选择与宿主兼容的版本 | 「插件 → 已安装」和左侧「任务看板」 |
| DSH 开发预览 | 用[方式 D](#方式-d本地目录源码脚本)加载含有预览改动的仓库根目录 | [核对实际目录](#23-命令行查看实际安装版本)与界面，源码版号本身无法区分每次构建 |
| MiniMax Code 实验版 | 用[轻应用成品](#minimax-code-轻应用)，插件名 `super-kanban` | 「轻应用 → 已安装」和隐藏清单 `.minimax-plugin/plugin.json` |

> DSH 当前源码版号为 `0.12.12`。下文提到的同名 npm 包、市场记录和 Git 标签仅在发布后适用。已发布的 `v0.12.11` 清单未声明支持 DSH `0.3.0-rc.5`，升级宿主前请核对兼容性，或在[隔离目录](#8-开发者隔离环境安装与升级验证)验证预览版。旧界面的「待处理」「产出」对应预览中的「等我处理」「交付文件」。

**确认正在运行哪一份预览**　两端都可以打开「更多看板操作 → 维护与备份」，查看「界面版本」。同一版号后的 10 位标识可以区分不同的界面构建。找不到该行时，先检查是否仍在运行旧版。核对完整安装包请用配套的 SHA-256。

## MiniMax Code 轻应用

需要 MiniMax Code 桌面端 `>=3.1.20`。`0.2.0-beta.13` 是独立实验包的清单版本。DSH 的索引、npm 包和安装脚本只安装 DSH 插件。当前轻应用尚未上架。请勿在「从 Git 仓库导入」中直接粘贴本仓首页或源码模板链接。只有完整构建才具备运行文件。[分发与更新方式](RELEASE.md#minimax-code-投稿和更新)

1. 已有可信的 `super-kanban.zip` 与配套 `super-kanban.zip.sha256` 时，按[轻应用安装说明](../platform/minimax/README.zh-CN.md#安装)核对校验值。Windows 用户也可在 PowerShell 运行 `Get-FileHash -Algorithm SHA256 .\super-kanban.zip`，将输出的 Hash 与校验文件中的值逐位比对。只有源码时，在仓库根目录用 Node.js `>=22.19.0` 构建。

   ```sh
   npm ci --prefix platform --ignore-scripts
   npm run build:minimax --prefix platform
   node platform/scripts/check-minimax.mjs
   ```

2. 使用 `dist/minimax/super-kanban/` 成品目录或解压 ZIP。把完整的 `super-kanban/` 放入客户端数据目录下的 `plugins/`。默认清单路径是 `~/.minimax/plugins/super-kanban/.minimax-plugin/plugin.json`。直接复制 `platform/minimax/` 源码模板会缺少运行文件。
3. 登录、启用后，在「轻应用 → 已安装 → Super Kanban → 使用」手动建卡，重新打开确认保存。要绑定原会话，从已有本地会话右侧「添加标签页 → 轻应用 → 我的轻应用」打开。授权读取以后，可提取当前会话。无需先发消息。
4. **升级或卸载**前暂停配对并备份，在退出客户端后将旧安装目录移到 `plugins/` 之外。升级时放入新目录，重启后核对旧任务和会话提取。卸载只移除对应插件目录，宿主管理的数据可能仍保留。[旧包与降级风险](../platform/minimax/README.zh-CN.md#升级和卸载)

## 在两端之间迁移

如果原版只有 JSON 导出，先保留该备份和原机数据副本，在原应用内升级到支持迁移的版本并核对旧卡。若旧应用从未生成文件副本，迁移时仍需另存原文件。

- **换应用**　在「更多看板操作 → 维护与备份 → 复制到另一个应用」导出迁移包。接收端选同一入口，预览后确认追加。原会话绑定、设置和回收站留在来源端。
- **继续用两个应用**　选「保持两边更新」。同机同系统用户可配对，不同设备手动收发同步包。[范围、冲突和漏包处理](WORKFLOWS.md#把进度带到另一个应用)
- **回到原版本**　完整备份用于同一应用恢复，恢复会替换看板。旧版可能无法读取新版数据，需保留升级前的备份。[导出和恢复](WORKFLOWS.md#导出和恢复)

以下第 0–8 节只适用于 **DeepSeek Harness（DSH）**。

## 0. 前置条件

| 项 | 要求 |
| --- | --- |
| DeepSeek Harness | 看板 0.12.12 支持 DSH 0.2.1-rc.5 起的 0.2 系列、0.3.0-rc.1、0.3.0-rc.2、0.3.0-rc.3、0.3.0-rc.4、0.3.0-rc.5 和 0.4.0-alpha.1。可用桌面版，或使用下文的独立 Web profile。 |
| Node.js | 插件自身要求 `>= 22.19.0`。桌面版自带 Node；独立 CLI 还要满足相应 DSH 发行版的要求。 |
| 模型服务 | 可选。DSH 未提供模型服务（旧版本/极简组合）时用本地规则分析；DSH 提供原生模型服务后，可跟随 DSH 默认模型或选择第三方模型启用 AI 研判 |
| 本机 DSH Home | 源码脚本需要先启动过目标 profile：桌面版使用 `desktop`；`dsh web` 在当前 `DSH_HOME` 创建 `profiles/web`。 |
| `bash` + `python3` | 仅源码脚本（方式 D2）与卸载脚本需要：`install.sh` / `uninstall.sh` 用 python3 读写 profile 清单；用插件页安装则不需要 |

> Windows 用户如遇到 `~` 路径问题，请在 Git Bash 或 WSL 中执行命令；DSH 桌面版的插件页安装本身不需要命令行。

当前源码 0.12.12 的宿主范围为 `>=0.2.1-rc.5 <0.3.0-0 || 0.3.0-rc.1 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4 || 0.3.0-rc.5 || 0.4.0-alpha.1`。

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
| [0.3.0-rc.5](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.5/apps/cli/package.json) | `^24.22.3 \|\| >=26.13.1` |
| [0.4.0-alpha.1](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-alpha.1/apps/cli/package.json) | `^24.22.3 \|\| >=26.13.1` |

历次 DSH Web 隔离环境、插件包与桌面验证结果见[质量记录](QUALITY-REVIEW.md)。安装前请查看目标版本清单，旧的发布包沿用各自的宿主范围。

如果第三方插件市场在 DSH 0.3.0-rc.4 上仍尝试安装看板 0.12.7，请先刷新目录。0.12.7 仅声明支持到 rc.2，从 0.12.8 起才包含 rc.3 和 rc.4。也可从 npm 选择已发布且支持当前宿主的版本，无需豁免兼容性检查。见 [#33](https://github.com/topmindspace/dsh-super-kanban/issues/33)。

自动扫描支持 DSH v4 的压缩和明文日志，以及[可选 SQLite 存储](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/session/session-persistence-sqlite/README.zh.md)的第 3 版数据库。看板只读数据库中未冷归档的事件，不触发迁移或解冻。冷归档需先在 DSH 打开再扫描。若同一会话有两种文件编码、数据库版本未知或迁移记录不匹配，界面会提示扫描不完整。SQLite 会话的原生归档请在 DSH 中处理。

## 1. 安装（四种方式）

> 试用当前源码请直接用方式 D。市场、npm 和 Git 标签只提供已经发布的版本。
> 安装后可用 [2.3 节](#23-命令行查看实际安装版本)的命令验证实际版本。

### 方式 A：插件市场索引（推荐）

> 「发现（Discover）」来自 DSH 的实验性插件市场能力：先在 **插件 → 实验性插件** 中启用 **插件市场 / Plugin market** 并按提示重载 DSH。若你的 DSH 版本暂无该能力，请使用方式 B/C/D。

1. DSH → **插件** → **发现（Discover）**；
2. **添加索引源**，粘贴：

   ```
   https://topmindspace.github.io/dsh-super-kanban/index.json
   ```

3. 打开 **Super Kanban** 的详情页：这里会列出该插件在索引中的**全部可用版本**（按新→旧排列）；
4. 在版本列表中选择兼容的已发布版本，点**安装**，然后**启用**。第三方插件不会自动升级。
5. 回到主窗口按 `Cmd+R` 刷新。左侧栏出现「任务看板」即安装成功。

> 市场索引来自第三方（本仓库 `docs/`）。DSH 会在安装前提示信任风险，请确认来源为本仓库后再继续。
> 若索引 URL 暂时无法访问，请检查网络或改用方式 B、C、D。

### 方式 B：npm 包名

1. DSH → 插件 → **添加插件**；
2. 输入包名：
   - 不带版本：`dsh-super-kanban`（安装 npm latest）；
   - 带版本：`dsh-super-kanban@0.12.12`（仅为发布后的示例，现在请把版本号换成已发布的兼容版本）；
3. 安装 → 启用 → 刷新窗口。

适合能访问 npm registry 的用户。插件无第三方运行时依赖。

**Web profile 安装示例**（仅在目标版本发布后运行，先停止该 Web 实例）

```bash
dsh plugin --profile web add dsh-super-kanban@0.12.12
```

### 方式 C：Git 仓库

1. DSH → 插件 → **添加插件**；
2. 粘贴仓库地址：`https://github.com/topmindspace/dsh-super-kanban`；
3. 安装（DSH 会把来源 pin 到具体 commit）→ 启用 → 刷新窗口。

适合想跟踪最新代码、或所在团队自建 Git 镜像的用户。

> 在 DSH 插件页直接添加仓库地址会固定当前提交。要安装某个已发布版本，先检出相应 Git 标签，再按方式 D 安装。要试用尚未合入的代码，请选择已有的预览源码目录。

### 方式 D：本地目录（源码脚本）

试用预览时使用已有源码，跳过克隆和切换标签。请确认仓库根目录包含 `package.json`、`index.mjs` 和 `client.js`。

**D1. 插件页选择本地目录**：DSH → 插件 → 添加插件 → 选择本仓库根目录 → 安装 → 启用 → 刷新。

**安装特定版本**：先在干净的克隆目录检出目标标签（例如 `git checkout v0.12.11`），再在插件页选择该目录安装。

**D2. 命令行安装**（把工作区链接进 DSH profile）：先停止目标实例并等待插件安装、更新或卸载结束。指定 Web profile 时请按第 8 节操作。

```bash
cd /path/to/dsh-super-kanban   # 换成准备安装的源码根目录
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
  "dsh-super-kanban": "0.12.12",                    // 插件页/npm 安装：精确版本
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

1. 从左侧栏打开「任务看板」，新建一项待办，刷新后在「任务 → 列表」查找。升级后还应核对原有项目和一张旧卡。
2. 进入任一会话，确认页头有看板图标。悬浮入口可由外观设置隐藏。旧版的菜单和预览版可能不同。
3. 在预览版打开「今日 → 会话收件箱」或「项目 → 从工具导入项目」。新看板默认自动扫描并使用本机规则。只测试安装时建议使用[隔离环境](#8-开发者隔离环境安装与升级验证)。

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
| `0.12.12` | 精确版本（插件页/npm 安装的典型结果） |
| `^0.12.0` | 可安装 0.12.x 补丁版本 |
| `^0.11.0` | 可安装 0.11.x 补丁版本 |
| `^0.10.0` | 可安装 0.10.x 补丁版本 |
| `link:/path/to/checkout` | 源码安装，版本跟随该目录，无需按版本升级 |

## 3. 更新插件（升级）

### 3.1 先理解升级模型（重要）

第三方插件通过市场或 npm 安装后不会自动替换版本。按宿主提示卸载再安装目标版本。Git 安装固定到提交，源码链接跟随所选目录。`^0.11.0` 只会解析到 0.11.x。

从 0.9.x 升级后，悬浮入口默认常驻，可右键隐藏。绿色对号只标记本轮已查看。核对交付后，请在任务详情另行「确认验收」。

### 3.2 推荐升级步骤（所有安装方式通用）

1. 记录当前版本、来源与 DSH 版本，确认目标版本兼容。使用配对时先暂停同步。
2. 在「维护与备份」保存完整备份。旧版只有 JSON 时先导出 JSON。完全退出所有共用数据的 DSH 实例，再另存 `storages/super-kanban/` 整个目录。保留升级前副本。
3. 按原来源操作。通过插件页更新时重新打开 DSH，命令行更新时保持目标实例退出。

   | 来源 | 如何更新 |
   | --- | --- |
   | 市场或 npm | 在「插件 → 已安装」卸载旧版，再从「发现」选择已发布的目标版本，或用「添加插件」安装精确版本 |
   | Git | 卸载后重新添加仓库地址以固定到新提交。指定标签请按方式 D 安装 |
   | 源码链接 | 核对目录后更新该目录的代码，保留自己的本地改动，运行 `./install.sh --check`。链接未变时无需重装 |

4. 启用并重载。按第 2 节核对版本、旧卡和项目。检查自动扫描、AI 接收方和外部来源，再恢复已同意的同步。

### 3.3 跨 minor 必须用精确版本

| 当前依赖规格 | 可安装版本 |
| --- | --- |
| `^0.10.0` | `>=0.10.0 <0.11.0` |
| `^0.11.0` | `>=0.11.0 <0.12.0` |
| `^0.12.0` | `>=0.12.0 <0.13.0` |
| `0.12.12` | 仅 `0.12.12` |

从旧版升级时，卸载后安装目标精确版本，例如在发布后安装 `dsh-super-kanban@0.12.12`。刷新窗口后按第 2 节核对实际运行版本。

### 3.4 高级：命令行升级（可选）

以下命令适用于由 CLI 管理的 Web profile。桌面应用提示 `managed exclusively by the Electron application` 时，通过桌面插件页安装，或按方式 D2 链接本地源码。

```bash
# 仅在该版本发布后使用，或替换为兼容的已发布版本
dsh plugin --profile web add dsh-super-kanban@0.12.12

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

回退前暂停两端配对，先确认目标插件与当前宿主兼容。例如 DSH 0.3.0-rc.5 会拒绝安装未声明支持它的 0.12.11。不要绕过版本检查。可在兼容宿主的独立资料目录中使用升级前的备份验证。

旧插件未必能读取新版状态。重扫会话不能恢复手建任务、项目、备注或人工验收，不要靠删除状态文件回滚。

1. 在当前插件的「维护与备份」中保存一份备份。若要保留已存文件，请选择完整备份。单独导出的 JSON 只有明文记录。
2. 要保留可原样恢复的本机副本，先退出共用该存储的所有 DSH 实例，再复制当前 DSH home 下的整个 `storages/super-kanban/` 到新的私有目录。不要覆盖以前的备份；通过桌面插件页切换版本时可在备份后重开。
3. 卸载当前版本（桌面使用插件页，Web profile 使用 `dsh plugin --profile web remove dsh-super-kanban`）；
4. 安装目标旧版本的**精确版本**（例如从 `0.12.0` 回滚到 `0.11.1`）：
   - 插件页：在市场详情页选择 `0.11.1`，或添加 `dsh-super-kanban@0.11.1`。
   - 源码：`git checkout v0.11.1 && ./install.sh -y`。
5. 重新打开宿主，按第 2 节核对实际加载的版本。检查原任务、备注、交付验收和附件下载，再决定是否恢复配对。旧版没有交付文件入口时，先保留原存储目录，换回兼容版本后再核对附件。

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

如果还需要清除本机数据，先核对实际 `DSH_HOME`，停止共用目录的所有实例与系统备份调度，另存整个看板目录。文件副本和定时简报无法从 JSON 恢复。

## 6. 数据位置

下表使用默认的 `DSH_HOME`。定时简报、存档文件和记录分开保存。完整备份与 JSON 的范围不同，详见[恢复流程](WORKFLOWS.md#导出和恢复)。

| 内容 | 路径 |
| --- | --- |
| 看板状态（任务 / 设置 / 扫描状态） | `~/.dsh/storages/super-kanban/state.json` |
| 会话分析缓存 | `~/.dsh/storages/super-kanban/sessions-cache.json` |
| 损坏文件备份 | `~/.dsh/storages/super-kanban/backups/` |
| 多实例写入互斥与 AI 额度 | 同目录 `write-lock.sqlite` 和 DSH 专用的 `ai-budget.json` |
| 定时备份及加密快照 | 同目录 `backup-schedule.json` 与 `scheduled/` |
| 手动同步历史 | 同目录 `sync-ledger.json` |
| 本机配对、密钥与收发进度 | 同目录 `paired-sync.json` 和 `paired-ledger.json`，同账户加密交换目录为 `~/.super-kanban-exchange/` |
| 已存交付文件副本 | `~/.dsh/storages/super-kanban/delivery-files.sqlite` |
| 定时简报及设置 | `~/.dsh/storages/super-kanban/brief-schedule.json` |
| 导出 | 看板页头「⋯」→「只导出记录 · 明文，不含文件」，文件名为 `super-kanban-YYYY-MM-DD.json`（如 `super-kanban-2026-11-05.json`） |

轻应用由宿主分配 `context.dataDir/super-kanban/`，独立保存看板、恢复点、文件副本、简报、备份和同步文件，不使用 DSH 会话缓存或额度账本。SQLite 运行时还可能有日志和共享内存文件。迁移请用界面导出并核对恢复范围，不要复制运行中数据库、配对密钥或交换目录。

只读的数据源（插件不会修改）：`~/.dsh/storages/workspace.json`、`~/.dsh/sessions/**`、`~/.dsh/storages/session_projcache/**`。

## 7. 排障

常见问题的完整排查手册见 **[TROUBLESHOOTING.md](TROUBLESHOOTING.md)**。下面是最常见的几条：

| 现象 | 先做什么 |
| --- | --- |
| 更新后界面仍旧 / 看不到新功能 | 第 3.5 节：刷新 → 完全退出重开 → 检查版本与依赖规格 → 精确版本重装 |
| 左侧栏没有「任务看板」 | 刷新窗口 / 重启 DSH；仍没有见 [TROUBLESHOOTING](TROUBLESHOOTING.md#入口缺失) |
| 有入口但面板空白 / 一直加载 | 见 [TROUBLESHOOTING](TROUBLESHOOTING.md#看板空白或加载失败) |
| 扫描不跑 / 卡片不更新 | 手动点扫描；检查设置里「自动扫描」；见 [TROUBLESHOOTING](TROUBLESHOOTING.md#扫描不跑卡片不更新) |
| AI 一直不生效 / 模型不可用 | 检查「使用 AI 分析会话」和「更多看板操作 → 选择模型」里的配置；见 [TROUBLESHOOTING](TROUBLESHOOTING.md#ai-不生效或一直等待) |
| 升级 DSH 后插件失效 | 先核对 DSH 版本是否在第 0 节支持范围内，再按 2.3 核对当前 profile 的版本与来源。源码链接指向正确目录时，重启目标实例即可加载已构建的代码，不必重装。若只是右栏或 AI 不可用，先检查对应宿主能力；需要换版本时先备份数据。 |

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

**复现升级行为**　请先停止该 Web 实例，再在独立的测试 profile 里验证。已有两份本机成品时，优先使用[离线升级、回退与重装演练](RELEASE.md#隔离验证更新与文件同步)。在支持的 CLI 中，安装本地目录可用 `add` 的 `--offline --ignore-scripts` 参数，卸载用上文的 `remove` 命令，不要沿用这两个安装参数。

```bash
# 1) 在隔离 profile 里安装一个旧范围，观察它不会跨 minor
dsh plugin --profile web add dsh-super-kanban@^0.4.0

# 2) 在该终端设置 DSH_PROFILE=web，执行第 2.3 节的跨平台命令，对照 Requested / Installed / Source
export DSH_PROFILE=web

# 3) 该版本发布后，用精确版本重装并核对界面
dsh plugin --profile web add dsh-super-kanban@0.12.12
```

> 桌面版和 Web 实例使用各自的 profile。源码链接安装至 `desktop` 后重新打开桌面应用，核对项目页入口。
