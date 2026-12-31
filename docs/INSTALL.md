# Super Kanban 安装与升级

选你常用的应用，装一个就能用。两端默认分别保存任务。[想在两边接着做？](WORKFLOWS.md#把进度带到另一个应用)

本页安装入口指向 DSH 插件 `0.13.3` 和 MiniMax Code 轻应用 `0.2.4`。升级前请核对已装版本、目标版本和兼容范围。

**装过版本号更高的内部试装包？** 先保存草稿，暂停两端同步，导出含附件的完整备份，再完全退出两端并保留原数据目录。请在独立用户环境和全新数据目录试装，勿覆盖日常安装或用低版本直接打开试装数据。仅切换 DSH 配置仍可能共用存储。[核对试装版本与隔离步骤](RELEASE.md#现在可以做的本地演练)

## DeepSeek Harness（DSH）

📦 **安装**　插件 → 添加插件，输入 `dsh-super-kanban@0.13.3`，安装后点「立即启用」。<br>
🚀 **打开**　刷新窗口，点左侧「任务看板」。<br>
🔄 **升级**　先核对版本并备份，点「更新」。没有按钮时，只有确认目标版本更高且兼容，才卸载重装。[旧版被禁用？](#按安装来源升级)

## MiniMax Code 轻应用

📦 **安装**　点左侧「轻应用」→「创建」旁的下拉箭头 →「从 Git 仓库导入」。粘贴下面的地址，预览并确认权限后点「导入」。

```text
https://github.com/topmindspace/dsh-super-kanban/tree/minimax-dist/super-kanban
```

🚀 **打开**　轻应用 → 已安装 → Super Kanban → 使用。<br>
🔄 **升级**　从作者市场安装的，在「管理 → 市场」检查更新。直接从 Git 导入的版本不会自动升级，请按[轻应用升级步骤](../platform/minimax/README.zh-CN.md#升级和卸载)更新。

轻应用 `0.2.4` 需要 MiniMax Code 桌面端 3.1.20 及以上。手动安装时，先用同一标签的校验文件核对 ZIP，再核对包内 `.minimax-plugin/plugin.json` 的版本。版本或校验值不符时请停止安装。

[下载 ZIP](https://github.com/topmindspace/dsh-super-kanban/releases/download/minimax-v0.2.4/super-kanban.zip) · [校验文件](https://github.com/topmindspace/dsh-super-kanban/releases/download/minimax-v0.2.4/super-kanban.zip.sha256) · [同版源码](https://github.com/topmindspace/dsh-super-kanban/tree/minimax-v0.2.4) · [作者市场与安装指南](../platform/minimax/README.zh-CN.md#安装) · [从源码构建](../platform/minimax/README.zh-CN.md#从源码构建)

## 想请智能体帮忙？

把下面这句话发给能操作本机的智能体。

```text
请按 https://github.com/topmindspace/dsh-super-kanban 的说明，帮我安装或升级 Super Kanban。先确认我用的是 DSH 还是 MiniMax Code，核对正式版和权限。已有安装时，只有确认目标版本更高并备份后才能升级。
```

**升级前先备份。** 已配对就先暂停同步，在「维护与备份 → 备份到文件」选「备份记录和已存文件」。旧版只有 JSON 导出时，另存交付文件。升级后核对一张旧卡和交付文件，再恢复同步。MiniMax Code 从 0.2.0 或更早版本升级后，要在「保持两边更新 → 后台自动同步」打开「允许同机配对」才能继续自动同步。

**第一次使用**　在「今日」输入一件事，回车保存。演示里的「河畔夜市」是虚构示例，安装后不会自动出现。[跟着示例试一遍](WORKFLOWS.md#第一次打开看板)

只安装可信来源的插件。DSH 新看板默认用本机规则扫描会话，可在「看板设置」关闭。MiniMax 的会话跟踪默认关闭，读取授权覆盖全部对话。只记待办无需使用模型。轻应用候选版 `0.3.2` 把聊天提醒扩展与轻应用放在同一个插件目录，更新时保留整个目录结构。[自动补查的本机记录和停用方式](../platform/minimax/README.zh-CN.md#自动跟进和-ai-授权)[数据与权限](../SECURITY.md)

---

## 1. 安装 DSH 插件

**方式 A · 输入包名**　只填 `dsh-super-kanban` 有时会装到旧版。请复制完整包名 `dsh-super-kanban@0.13.3`。[查看已发布的版本](https://github.com/topmindspace/dsh-super-kanban/releases)

<details>
<summary>其他方式 · 发现页、Git 仓库或本地目录</summary>

**方式 B · 发现页**　在「插件 → 发现 → 添加索引源」粘贴下面的地址，搜索 **Super Kanban**，安装并启用。已添加过别的源时，点「管理索引源」。没有「发现」时，按方式 A 输入带版本号的完整包名。

```text
https://topmindspace.github.io/dsh-super-kanban/index.json
```

**方式 C · Git 仓库**　在「添加插件」输入 `https://github.com/topmindspace/dsh-super-kanban`。这种方式只安装当次提交，默认分支可能包含开发中的变更。

### 方式 D：本地目录（源码脚本）

在「添加插件」选择包含 `package.json`、`index.mjs`、`client.js` 和 `server/` 的仓库根目录。安装后保留原目录。

Bash 和 Python 3 用户也可以用脚本。首次先启动 DSH 创建配置，然后完全退出。在仓库根目录运行以下命令，默认关联桌面版。Web 版见[隔离环境](#8-开发者隔离环境安装与升级验证)。

```sh
./install.sh
./install.sh --check
```

脚本会链接源码、启用插件，首次保留配置快照 `super-kanban-profile-backup.json`。`--check` 检查磁盘上的链接和构建。构建过期时先退出 DSH，运行 `npm run build:client` 后重试。提示 `different installation` 时先[核对实际来源](#命令行查看实际安装版本)，按原来源卸载。

</details>

## 2. 验证安装与版本

在 DSH「插件 → 已安装」找到 Super Kanban，查看版本和安装来源。打开「任务看板」保存一条待办，刷新后确认它还在。还可在「维护与备份」查看「界面版本」。

<details>
<summary>有多个安装目录，想确认正在使用哪一个？</summary>

### 命令行查看实际安装版本

在启动 DSH 的终端运行。默认检查桌面端。Web 版请先设置 `DSH_PROFILE=web`，有独立数据目录时也要指定同一个 `DSH_HOME`。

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

`Requested` 是登记的依赖，`Installed` 是磁盘上的版本，`Source` 是实际目录。核对后重启 DSH，检查界面是否更新。

</details>

## 3. 更新插件（升级）

先[核对已装版本](#2-验证安装与版本)。版本不明、相同或目标更旧时，不要卸载或覆盖。确认目标版本更高且兼容后，暂停同步并备份。打开「插件」找到 Super Kanban，点「升级」或「更新」。完成后刷新窗口，检查旧卡和交付文件。

### 按安装来源升级

**旧插件被禁用，打不开看板？** 先完全退出 DSH，复制一份[看板数据目录](#6-数据位置)作为备份。仅当 `dsh-super-kanban@0.13.3` 比已装版本更新且兼容时，才重开 DSH，卸载旧插件并保留数据目录。点「添加插件」，输入完整包名，安装后点「立即启用」。

| 最初如何安装 | 如何更新 |
| --- | --- |
| 包名或发现页 | 没有更新按钮时，先确认上面的完整包名对应更高且兼容的版本，再备份、卸载旧插件并按该包名安装 |
| 直接粘贴 Git 地址 | 备份后卸载插件，重新添加仓库并确认新提交 |
| 链接本地源码 | 保留本地改动，退出 DSH，更新原目录的代码和构建，再启动 DSH |

切换安装来源时，先确认备份可用。卸载旧插件后再安装新版，保留看板数据。

### 更新后界面仍旧？（4 步快速排查）

先刷新窗口，再完全退出 DSH 重开。若仍是旧版，[核对来源和版本](#命令行查看实际安装版本)，最后按原来源重装。[更多排查方法](TROUBLESHOOTING.md#更新后-ui-未变)

## 4. 回滚到旧版本

1. 两端先暂停自动同步，另存当前完整备份，保留升级前的正常完整备份。完全退出两端，保留原数据目录及其中的隐藏文件。
2. 在独立的用户环境和数据目录安装兼容的旧版，使用**升级前**的正常完整备份。DSH 只换 profile 名仍可能共用存储，需要独立的 DSH 主目录。例如 `dsh-super-kanban@0.12.11` 支持 DSH 0.3.0-rc.4，无法安装在 0.4.0-alpha.2 上。
3. 核对任务、清单、验收和附件。回到新版时，用新版在另一个干净目录预览、恢复升级后的完整备份。分别保存两边新增的内容，核对后再配对。[恢复备份会替换看板](WORKFLOWS.md#导出和恢复)。

**不要在抢救中的看板上原地降版，也不要用旧程序重新研判新版数据。** 旧版不理解待核对提案和恢复隔离。即使能打开，也可能改写证据或导出缺少隔离标记的 JSON。若没有正常的升级前备份，请留在新版核对恢复结果。

## 5. 卸载

在「插件 → 已安装」选择 Super Kanban，点「卸载」后按提示重载。脚本安装的，先退出 DSH，在原源码目录用原来的 `DSH_HOME` 和 `DSH_PROFILE` 运行 `./uninstall.sh`。

卸载保留看板数据。不要用安装前的配置快照覆盖后来新增的插件配置。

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

插件 `0.13.3` 支持 DSH 0.2 系列（从 0.2.1-rc.5 起）、0.3.0-rc.1 至 rc.5、0.4.0-alpha.1 至 alpha.3、0.4.0-rc.1、0.4.0-rc.2 和 0.4.1-alpha.1。旧插件的支持范围可能不同。

**仅限候选版 0.14.2** DSH `>=0.2.1-rc.5`。后续正式版和预发布版均可尝试加载，具体功能取决于宿主接口和授权。已核验版本单独记录。已发布的 npm 包和市场条目保持原范围。

[找不到入口](TROUBLESHOOTING.md#入口缺失) · [看板空白](TROUBLESHOOTING.md#看板空白或加载失败) · [卡片不更新](TROUBLESHOOTING.md#扫描不跑卡片不更新) · [AI 无响应](TROUBLESHOOTING.md#ai-不生效或一直等待)

### 桌面版与独立 CLI 的 Node 版本

桌面版自带运行环境，无需另装 Node.js。

<details>
<summary>开发者 · 支持范围和独立 CLI 的 Node.js 要求</summary>

插件要求 Node.js `>=22.19.0`。插件 `0.13.3` 的 DSH 版本范围为 `>=0.2.1-rc.5 <0.3.0-0 || 0.3.0-rc.1 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4 || 0.3.0-rc.5 || 0.4.0-alpha.1 || 0.4.0-alpha.2 || 0.4.0-alpha.3 || 0.4.0-rc.1 || 0.4.0-rc.2 || 0.4.1-alpha.1`。独立 CLI 还需满足以下官方包清单中的要求。

| DSH CLI 版本（官方包清单） | CLI 声明的 `engines.node` |
| --- | --- |
| [0.2.1-rc.5](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.1-rc.5/apps/cli/package.json) | 未声明，需单独确认 |
| [0.2.2-rc.5](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/apps/cli/package.json) | `>=24.9.0` |
| [0.2.3-alpha.4](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/apps/cli/package.json)、[0.3.0-rc.1 至 rc.5](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.5/apps/cli/package.json)、[0.4.0-alpha.1 和 alpha.2](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-alpha.2/apps/cli/package.json) | `^24.22.3` 或 `>=26.13.1` |
| [0.4.0-alpha.3](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-alpha.3/apps/cli/package.json)、[0.4.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/apps/cli/package.json) | `^24.22.3` 或 `>=26.13.1` |
| [0.4.0-rc.2](https://github.com/deepseek-ai/deepseek-harness/blob/29eacede0b60be1d4943f53ab40854d55a207ffd/apps/cli/package.json)、[0.4.1-alpha.1](https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/apps/cli/package.json) | `^24.22.3` 或 `>=26.13.1` |

</details>

## 8. 开发者：隔离环境安装与升级验证

<details>
<summary>展开测试步骤</summary>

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

</details>
