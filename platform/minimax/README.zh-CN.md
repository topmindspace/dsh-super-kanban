# Super Kanban · MiniMax Code 轻应用

**简体中文** · [English](README.md) · [安装](#安装) · [升级](#升级和卸载) · [权限](#数据与访问权限)

把对话里的待办变成任务卡，明天回来接着做。手动记任务无需读取对话或使用模型。

适用于 MiniMax Code 桌面端 `>=3.1.20`。无需安装 DSH。已经安装？请先看[升级步骤](#升级和卸载)。

已装更高版本的内部试装包时，先保存草稿、暂停同步、导出完整备份并完全退出两端。保留原安装和数据，另用独立用户环境试装。

可以核对回复中的承诺、查看项目简报，并从原卡起草补验请求。试用[本地构建](#从源码构建)请在独立测试数据目录中使用虚构数据。

## 安装

📦 **安装**　轻应用 →「创建」旁的下拉箭头 → 从 Git 仓库导入。粘贴下面的地址，预览并确认权限后点「导入」。

```text
https://github.com/topmindspace/dsh-super-kanban/tree/minimax-dist/super-kanban
```

🚀 **打开**　轻应用 → 已安装 → Super Kanban → 使用。

🤖 **也可以交给智能体**　在 MiniMax Code 的本地对话里发这句话。

```text
请从 https://github.com/topmindspace/dsh-super-kanban/releases 找到最新的 minimax-v 正式版，从同一标签下载 super-kanban.zip 和 super-kanban.zip.sha256。核对校验值和 plugin.json 版本后告诉我版本和权限，等我确认再安装。已有安装就停下，不要覆盖。
```

<details>
<summary>希望以后能在客户端检查更新？通过作者市场安装</summary>

没有「添加插件市场」入口时，用上方的 Git 导入即可。

在「添加插件市场」填入仓库地址 `topmindspace/dsh-super-kanban`，Git 版本填 `minimax-dist`，拉取目录留空。确认市场名 `topmindspace-super-kanban`，选择 Super Kanban 安装。

这是作者维护的第三方市场。开启「自动同步」可能自动更新本地未修改的插件。只选一种安装方式，避免重名。

</details>

## 升级和卸载

**先比较已装版本和目标正式版。** 版本不明、相同或目标更旧时，不要卸载或覆盖。确认目标版本更高后，暂停同步，在「维护与备份 → 备份到文件」选「备份记录和已存文件」。

🔄 **从作者市场安装**　管理 → 市场 → 检查更新，按提示点「更新」。

**从 Git 导入或手动安装**　[直接导入](https://code.minimax.cn/docs/miniapp/authors/share)不会自动升级，重复导入可能重名。请按下方步骤校验并安装新版 ZIP。

重开后核对旧卡和交付文件，再恢复同步。

<details>
<summary>下载 ZIP、手动安装、回退或卸载</summary>

在 [Releases](https://github.com/topmindspace/dsh-super-kanban/releases) 选择最新的 `minimax-v` 正式版，从同一标签下载 `super-kanban.zip` 和 `super-kanban.zip.sha256`。[交给智能体安装](https://code.minimax.cn/docs/miniapp/authors/quickstart#finished)

1. 两个文件放在同一目录。macOS 运行 `shasum -a 256 -c super-kanban.zip.sha256`，应显示 `OK`。Windows 用 PowerShell 运行 `Get-FileHash -Algorithm SHA256 .\super-kanban.zip`，与校验文件逐位核对。不一致就停止。
2. 解压到临时目录，核对 `super-kanban/.minimax-plugin/plugin.json` 的 `version` 与标签中的版本号一致。升级时还要确认它高于已装版本。无法确认就停止。
3. 完全退出客户端。升级时先把旧的 `super-kanban/` 移到 `plugins/` 之外保留。找不到旧版时先停下。
4. 把解压得到的整个 `super-kanban/` 放入客户端数据目录的 `plugins/`，保留隐藏文件。默认清单为 `~/.minimax/plugins/super-kanban/.minimax-plugin/plugin.json`。重开客户端，登录并启用。

卸载手动版时退出客户端并移走插件目录。要回退，先暂停两端同步，分开保存升级前后的完整备份并退出两端。用独立用户环境和数据目录安装旧包，恢复升级前的正常备份。不要给抢救中的看板原地降版，旧版导出的 JSON 可能丢失隔离标记。回到新版时用新版恢复升级后的备份，核对两端后再配对。

</details>

## 从一条回复跟进到验收

以虚构回复“登录按钮已修复，英文界面还没复测”为例。

1. 在已有本地对话右侧点「添加标签页 → 轻应用 → 我的轻应用 → Super Kanban → 使用」。
2. 点「今日 → 会话收件箱 → 提取当前会话」，勾选“复测英文界面”，保存到新卡或原卡。
3. 点「继续此任务 → 追加到对话」，核对草稿后自己发送。完成后在「交付文件」中核对版本，最后验收任务。

[从其他工具建卡](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/LOCAL-TOOLS.md) · [项目拆分、今日重点和复盘](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.md)

## 自动跟进和 AI 授权

| 操作 | 何时读取或发送 |
| --- | --- |
| 保存后自动补查此会话（开发版） | 默认关闭。重开或返回看板时按 ID 读取最新回复。即使会话已滑出最近 50 条，也能按原关联查找 |
| 跟踪此会话 | 默认关闭。开启后在轻应用运行时接收该会话的新动态，关掉收件箱仍会继续 |
| 开启自动发现 | 默认关闭。宿主可能推送各会话的回复。只为单独跟踪或关联在办任务的对话生成本机建议，其余仅处理元数据 |
| 暂停跟踪 | 停止接收并保留提案。页面卸载也会停止跟踪。解除卡片关联不会取消单独开启的跟踪 |
| 检查关联会话有没有更新 | 在最近 50 条里核对时间，选择后读取最新回复。无法回放离线期间的中间轮次 |
| AI 提炼 → 确认提炼 | 每次发送提取的标题和最多 4,000 字符的最新最终回复。手改内容和粘贴的前文不随请求发送 |

**开发版随轻应用安装聊天提醒扩展。** 在本地会话输入 `/kanban-remind on` 开启中文提醒，`/kanban-remind en` 切到英文，`/kanban-remind off` 关闭。看板关闭时，扩展也能在当前会话成功结束一轮后显示提示。提醒和自动补查各自独立。扩展不转发对话或调用模型。

**离开后继续核对。** 建卡或关联前勾选「保存后自动补查此会话」。已有卡片可再次提取原会话，点「开启自动补查」。旧卡只凭指纹无法恢复 ID。可从原对话打开看板，提取当前会话。收件箱的「自动补查」可立即检查或逐条停止。最多同时选 20 条。看板停止期间不会逐轮存档，重新打开后按当前权限补查最新回复。权限设为「下次询问」时仍会弹窗。

跟踪不会自动调用 AI、改卡或验收。返回列表点「清空并停止」可清除未保存的提案和本机补查设置。

## 跨工具建卡和对话操作

在「今日」或「项目」点 **发现近期任务**。看板在本机按多个工具近 7 天的会话标题推荐，无需模型。点「勾选推荐」，核对标题和项目，再确认建卡。筛选后只处理可见的勾选项。已建卡的会话和同一项目的同名任务会跳过，相似标题由你判断。5 分钟内在同一页面重开窗口，仍可点「撤销本次」，只把最近一批未改动、未被引用的新卡移入回收站。

从其他工具提取时，若能看到会话标题却读不到回复，可选「只用标题」继续编辑草稿。需要记录进展时，可粘贴回复并核对后再保存。

在 **更多看板操作 → AI 对话操作** 选「只查任务」或「查任务和新建待办」，选一个项目或「未归属」并保存。回到宿主对话问“Super Kanban 里有哪些未完成的任务？”允许新建后也可说“帮我在 Super Kanban 建个待办，标题是整理试用反馈”。

权限默认关闭。开启后，能调用这些工具的所有宿主对话都可获取所选范围的任务编号、标题和状态。允许新建时可直接建卡，工具不能读备注、修改或删除旧卡。在看板顶部可随时关闭，服务重启后权限失效。

看板调用宿主 AI 做分析时，所有对话都会暂停查询和建卡，防止分析材料触发看板操作。正常结束后自动恢复。如果宿主失联，无法确认分析已结束，请重启轻应用后再开启权限。

## 数据与访问权限

- **开发版自动补查。** 仅启用时在 `context.dataDir/super-kanban/session-follow.json` 单独保存会话 ID、指纹、关联标识及有效期。文件为本机明文，不含对话正文，不随看板备份、同步或共享给 MCP。30 天后失效，下一次检查或保存看板时清理。解除关联、归档、完成或删除任务也会结束补查。收到宿主拒绝时清除本机补查列表。
- **对话操作。** 宿主管理的 MCP 工具使用看板里的独立授权。返回的任务信息可能进入对话记录或发送给模型。
- **对话。** `session:read` 覆盖全部用户对话，即使你只点了一条。在「轻应用 → 已安装 → 应用操作 → 查看详情」检查「读取你的对话」。部分版本直接使用权限开关。撤权后可能要到下一次读取才收到拒绝，已保存的卡片仍保留。
- **智能体。** 提炼、排序、拆分和复盘按次确认后通过 `agent:run` 请求宿主，可能使用远程模型和额度。智能体可能有文件、命令和工具权限。看板要求只返回文字、拒绝工具授权并尝试取消工具调用。预授权操作仍可能执行，停止或超时也可能已计费。
- **本机。** 宿主启动 Node 服务，仅在 `127.0.0.1` 提供页面和接口。看板和已存文件写入 `context.dataDir/super-kanban/`。导入会读取所选文件、日志或本机工具历史。轻应用不直接启动外部程序、调用已安装的工具或连接器，不用麦克风或摄像头，不发系统通知，不注册文件扩展名，不跟踪你当前查看的宿主页面。

**同机配对默认关闭。** 要和 DSH 自动同步，打开「维护与备份 → 保持两边更新 → 后台自动同步 → 允许同机配对」。首次配对还要在两端确认同步范围。升级前已有的配对会在开启后恢复。

开关保存在 `context.dataDir/super-kanban/paired-exchange.json`。开启后，轻应用可在应用目录外的 `~/.super-kanban-exchange/` 创建、读写和清理加密交换文件。关闭后不再访问该目录，保留配对关系。需要解绑时，先在两端断开配对，再关闭开关。

**临时文件。** 手动导出、上传和解密的工作副本临时存放在 `context.dataDir/super-kanban/` 下。请为原包和解密副本预留空间。手动传包无需开启配对。

## 备份与跨应用迁移

DSH 和 MiniMax Code 默认各自保存。在「更多看板操作 → 维护与备份」按目的选择。

| 目的 | 怎么做 |
| --- | --- |
| 恢复本应用 | 用含已存文件的完整备份。恢复会替换看板。JSON 仅含明文记录 |
| 复制到 DSH | 两端均需支持迁移。在「复制到另一个应用」导出迁移包，到另一端预览并追加 |
| 持续更新 | 同机同账户可在「保持两边更新」用配对码连接两个看板，之后自动同步。跨设备需按顺序传手动同步包。首次包含整个看板的可迁移内容 |

会话关联、设置和删除操作留在原端。备份不含定时设置和简报历史。只导入可信文件。手动导出的 `.skpack` 可选口令加密，忘记口令无法恢复。[迁移与同步步骤](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.md#把进度带到另一个应用)

## 从源码构建

复现正式版时，检出与 ZIP 同一 `minimax-v` 标签的源码。构建候选版时，检出待验收的提交。在仓库根目录使用 Node.js `>=22.19.0` 运行。

```sh
npm ci --prefix platform --ignore-scripts
npm run build:minimax --prefix platform
node platform/scripts/check-minimax.mjs
```

使用 `dist/minimax/super-kanban/` 或同次构建的 ZIP 和校验文件。核对「维护与备份 → 界面版本」与 `miniapp/client/board.js` 中的 `CLIENT_BUILD`。React 和 ReactDOM 的 MIT 许可在 `miniapp/client/`。

<details>
<summary>2026-12-30 正式版与下载文件</summary>

轻应用 `0.2.4` · [源码](https://github.com/topmindspace/dsh-super-kanban/tree/minimax-v0.2.4) · [ZIP](https://github.com/topmindspace/dsh-super-kanban/releases/download/minimax-v0.2.4/super-kanban.zip) · [校验文件](https://github.com/topmindspace/dsh-super-kanban/releases/download/minimax-v0.2.4/super-kanban.zip.sha256)

`.minimax-plugin/plugin.json` 的版本须与发布标签一致。`miniapp/miniapp.json` 声明的桌面端最低版本为 `>=3.1.20`。

</details>

## 测试环境

**开发版 · MiniMax Code 3.1.31，macOS arm64。** 隔离桌面副本验证了本地同包加载、关闭看板后的主会话事件、轻应用独立窗口和拒绝读取。对话使用本机模拟模型。另用成品页面和模拟会话接口验证自动补查与撤权。

**0.2.4 试用 · MiniMax Code 3.1.30，macOS arm64。** 在隔离轻应用中用真实模型验证了查任务和建卡。跨工具推荐、批量建卡、去重和撤销使用模拟会话验证。Windows 桌面端待验。

**0.2.0 实测 · MiniMax Code 3.1.30，macOS arm64。** 从手动安装的 beta.13 升级，核对版本、旧任务数量、今日草稿、刷新、停止与重启。两项权限保持「下次询问」。测试账号未显示第三方市场入口。

早期版本的实测记录

- **MiniMax Code 3.1.30，macOS arm64。** 验证过启动、授权和撤权、与 DSH 双向同步、向 DSH 传输 512 MiB 附件、回退和升级。测试账号的最近会话列表为空，带回复的场景用合成数据验证，未调用真实模型。
- **MiniMax Code 3.1.29，macOS arm64。** 验证过独立窗口、会话侧栏、单会话跟踪、提炼和 JSON 恢复。

宿主需支持 `node:sqlite` 和[回环认证](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/blob/main/docs/runtime.md#loopback-authentication)。启动时如果宿主允许无凭据的本机请求，看板会关闭服务。[常见问题](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/TROUBLESHOOTING.md)
