# Super Kanban 安装与升级

首次使用选一端就行。已经安装过，请先看[如何升级](#3-更新插件升级)。两端独立安装，默认各自保存数据。

| 使用的应用 | 现在怎么装 |
| --- | --- |
| DSH 0.2.1-rc.5 起的 0.2 系列、0.3.0-rc.1 至 rc.4 | 在「插件 → 添加插件」输入 `dsh-super-kanban`，或用[插件市场](#方式-a插件市场索引推荐)选择兼容版本 |
| DSH 0.3.0-rc.5、0.4.0-alpha.1 或 alpha.2 | 已发布的看板 `0.12.11` 不支持。试用 `0.12.12` 开发预览，可[粘贴 Git 地址](#方式-cgit-仓库)或[添加本地目录](#方式-d本地目录源码脚本) |
| MiniMax Code 桌面端 | 按[轻应用指南](#minimax-code-轻应用)安装成品包 |

**DSH 安装后**，启用插件，按提示刷新或重启 DSH，点左侧「任务看板」。可以先手动记一条待办，无需配置模型。演示中的「河畔夜市」是虚构示例，安装后不会自动建卡。

## MiniMax Code 轻应用

需要 MiniMax Code 桌面端 `>=3.1.20`。轻应用 `0.2.0-beta.14` 尚未上架。用已校验的 `super-kanban.zip` 或已发布的成品目录安装。不要直接导入本仓库首页或源码模板。DSH 的 npm 包、市场索引和安装脚本仅适用于 DSH。

[安装和打开](../platform/minimax/README.zh-CN.md#安装) · [升级和卸载](../platform/minimax/README.zh-CN.md#升级和卸载) · [从源码构建](../platform/minimax/README.zh-CN.md#从源码构建) · [两端迁移与同步](WORKFLOWS.md#把进度带到另一个应用)

## 1. 安装 DSH 插件

下列方式任选一种。**只安装可信来源的插件**，插件会以你的权限运行。新看板默认用本机规则扫描 DSH 会话，可在「看板设置」关闭。AI 参与扫描需另行开启。[数据与权限](../SECURITY.md)

### 方式 A：插件市场索引（推荐）

1. 打开「插件 → 发现 → 添加索引源」。已有其他索引时，在「管理索引源」里添加。若没有「发现」，检查「实验性插件」里的插件市场开关，或改用方式 B。
2. 粘贴以下地址，确认来源后添加。

   ```text
   https://topmindspace.github.io/dsh-super-kanban/index.json
   ```

3. 搜索 **Super Kanban**，打开详情，选择兼容版本，安装并启用。找不到兼容版本时，先刷新索引并核对宿主版本。不要跳过兼容性检查。

### 方式 B：npm 包名

在「插件 → 添加插件」输入 `dsh-super-kanban`。出现方式选择时点「安装第三方插件」。核对包名和版本，再安装、启用。

安装源可能暂不提供刚发布的版本。请在「已安装」核实结果。需要指定版本时输入包名加版本号，例如 `dsh-super-kanban@0.12.12` **仅在该版本发布后可用**。[已发布版本](https://github.com/topmindspace/dsh-super-kanban/releases)

### 方式 C：Git 仓库

「添加插件」也接受 `https://github.com/topmindspace/dsh-super-kanban`。安装会固定到一个提交，默认分支可能包含预览代码。要指定版本，先在干净目录检出对应标签，再用方式 D。

### 方式 D：本地目录（源码脚本）

在「插件 → 添加插件」选择或输入仓库根目录。该目录应包含 `package.json`、`index.mjs`、`client.js` 和 `server/`。核对 `package.json` 的 `engines.dsh` 包含你的 DSH 版本。安装后保留原目录。

<details>
<summary>可选的源码链接脚本，需要 Bash 和 Python 3</summary>

先启动过目标 DSH 以创建配置，随后完全退出它。默认安装到桌面版的 `desktop` 配置。在仓库根目录运行以下命令，Web 版见[第 8 节](#8-开发者隔离环境安装与升级验证)。

```sh
./install.sh
./install.sh --check
```

脚本把源码链接进目标配置的 `node_modules/dsh-super-kanban`，登记依赖并启用插件。首次安装会保留配置清单快照 `super-kanban-profile-backup.json`。重复安装同一目录时只修复缺失项。加 `-y` 可跳过确认。

- 有 Node.js 22.19 或更新版时，脚本会核对网页构建。若构建过期，先停止 DSH，在源码目录运行 `npm run build:client` 再重试。
- `--check` 只读检查链接、启用状态和构建。退出码 0 表示磁盘校验通过，1 表示不符或检查失败，2 表示 Node 不满足验证要求或参数无效。它无法证明当前窗口已加载这些字节。
- 提示 `different installation` 时先[核对实际来源](#命令行查看实际安装版本)，按原来源卸载。若配置正忙，等待插件操作结束并退出目标实例。不要手动删除锁或链接。

</details>

## 2. 验证安装与版本

1. 在 DSH「插件 → 我的 → 已安装」打开 Super Kanban，查看版本和来源。旧版可直接在「已安装」查找。
2. 点左侧「任务看板」，保存一条待办，刷新后在「任务」中确认它仍在。升级后再核对一个旧项目、一张旧卡和交付文件。
3. 同版预览可在「更多看板操作 → 维护与备份」查看「界面版本」。版号后的 10 位标识用于区分界面构建。核对完整安装包需使用配套 SHA-256。

### 命令行查看实际安装版本

<details>
<summary>同一台电脑有多个版本或不确定来源时展开</summary>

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

</details>

## 3. 更新插件（升级）

第三方插件需要手动确认更新。先看「已安装」或「发现」中是否提供兼容版本，再决定是否需要重装。

### 按安装来源升级

1. **备份**。记录 DSH 版本、插件版本和安装来源。已配对时先暂停同步。在「维护与备份」保存完整备份。旧版只有 JSON 时，先导出 JSON 并另存交付文件。再退出共用该存储的 DSH 实例，复制整个[看板数据目录](#6-数据位置)到安全位置。
2. **按原来源更新**。通过插件页操作时重新打开 DSH。更新源码或用命令行安装时保持目标实例退出。

   | 当前来源 | 更新方法 |
   | --- | --- |
   | npm 或市场的 npm 版本 | 在「已安装」刷新，打开插件详情，核对来源与版本，点「升级到…」 |
   | 市场的 Git 版本 | 在「发现」刷新，若有同仓库的兼容 Git 新版，点「更新」 |
   | 直接添加 Git 仓库 | 卸载后重新添加仓库地址，确认要使用的新提交 |
   | 本地源码链接 | 先保留本地改动，再更新原目录的代码与构建。目录未变无需重装。脚本安装可运行 `./install.sh --check` |

   **没有升级按钮或来源变化时**，先确认目标版本可安装，再卸载旧插件并按第 1 节安装目标版本。例如，从固定 Git 提交切换到 npm 时，可能需要手动重装。不要删除看板数据。旧配置若写的是 `^0.11.0`，它只会解析到 0.11.x，跨版本时明确选择目标版本。

3. **启用并重载**。按第 2 节检查旧数据、自动扫描、模型接收方和外部来源。确认无误后恢复原先启用的配对。

### 更新后界面仍旧？（4 步快速排查）

1. 刷新窗口，macOS 可按 `Cmd+R`。
2. 完全退出 DSH 后重开，关闭窗口可能仍有后台进程。
3. [核对版本与目录](#命令行查看实际安装版本)。桌面版默认使用 `desktop` 配置，独立 Web 版使用 `web`。源码版还要核对 `client.js`。
4. 仍是旧版时，按[原安装来源](#按安装来源升级)重装兼容的精确版本。若仍异常，参考[排障手册](TROUBLESHOOTING.md)。

## 4. 回滚到旧版本

1. 暂停同步并保留当前完整备份和数据目录。先检查旧插件是否兼容当前 DSH。例如 `0.12.11` 无法直接装在 DSH `0.4.0-alpha.2` 上。
2. 卸载现版，选择兼容的历史版本或输入精确包名，例如 `dsh-super-kanban@0.12.11`。旧版可能无法读新版数据，优先在独立环境里用升级前的备份验证。
3. 重启后核对旧卡、备注、验收记录和附件。出现「来自更新版本」或「不可写」时，保留原文件，先换回能读取数据的版本。恢复备份会替换看板，重扫会话无法还原手工内容。[恢复说明](WORKFLOWS.md#导出和恢复)

## 5. 卸载

插件页安装的，在「已安装」找到 Super Kanban，选择「卸载」，按提示重载。脚本安装的，退出 DSH 后在原源码目录、相同 `DSH_HOME` 和 `DSH_PROFILE` 下运行 `./uninstall.sh`。

卸载保留看板数据。源码脚本只移除本插件的依赖、启用项和链接，保留安装前的配置快照。不要用旧快照覆盖之后新增的插件配置。

## 6. 数据位置

默认目录为 `~/.dsh/storages/super-kanban/`。自定义 `DSH_HOME` 时，使用该目录下的 `storages/super-kanban/`。备份前退出所有共享该目录的实例。JSON 明文导出不含文件副本。

<details>
<summary>查看数据文件和备份范围</summary>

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

SQLite 在运行时还可能有日志和共享内存文件。跨应用传递请使用[迁移与同步](WORKFLOWS.md#把进度带到另一个应用)，不要直接复制运行中的数据库、配对密钥或交换目录。

</details>

## 7. 兼容性与排障

当前源码 `0.12.12` 声明的 DSH 范围为 `>=0.2.1-rc.5 <0.3.0-0 || 0.3.0-rc.1 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4 || 0.3.0-rc.5 || 0.4.0-alpha.1 || 0.4.0-alpha.2`。已发布的旧包沿用各自的兼容范围。

[入口缺失](TROUBLESHOOTING.md#入口缺失) · [看板空白](TROUBLESHOOTING.md#看板空白或加载失败) · [扫描不更新](TROUBLESHOOTING.md#扫描不跑卡片不更新) · [AI 无响应](TROUBLESHOOTING.md#ai-不生效或一直等待) · [测试范围](QUALITY-REVIEW.md)

### 桌面版与独立 CLI 的 Node 版本

桌面版自带运行时。独立 CLI 的 Node.js 需同时满足插件的 `>=22.19.0` 和宿主要求。下列版本链接指向官方包清单。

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
| [0.4.0-alpha.2](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-alpha.2/apps/cli/package.json) | `^24.22.3 \|\| >=26.13.1` |

## 8. 开发者：隔离环境安装与升级验证

在仓库根目录打开一个新终端。以下示例适用于 macOS 和 Linux，要求已安装兼容的 `dsh` CLI 与 pnpm。仅使用测试数据，不连接真实会话、模型或配对目录。

```sh
export DSH_HOME="$(mktemp -d)"
export DSH_PROFILE=web
dsh web --host 127.0.0.1 --port 56790 --no-open
# 首次启动创建 web 配置。看到本机登录地址后按 Ctrl+C 停止。
./install.sh -y
./install.sh --check
dsh web --host 127.0.0.1 --port 56790 --no-open
```

使用第二次启动输出的本机登录地址，在左侧打开「任务看板」。登录地址只留在本机。测试完按 Ctrl+C 停止实例并关闭该终端。

用 CLI 管理 Web 版时，先停止目标实例。`dsh plugin --profile web add` 后可接已发布的精确包名或本地成品目录。卸载用 `dsh plugin --profile web remove dsh-super-kanban`。桌面版使用插件页。

**演练升级与回退**时，选择新旧包都支持的宿主，准备两份经核验的解包目录，按[发版清单](RELEASE.md#隔离验证更新与文件同步)运行 `scripts/verify-dsh-upgrade.mjs`。脚本使用临时主目录和离线安装，检查旧卡、回退后写入、备份恢复、附件和卸载重装。
