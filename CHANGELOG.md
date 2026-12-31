# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

**正式版本**　DSH 插件 [`0.14.2`](https://github.com/topmindspace/dsh-super-kanban/releases/tag/v0.14.2)，MiniMax Code 轻应用 [`0.3.2`](https://github.com/topmindspace/dsh-super-kanban/releases/tag/minimax-v0.3.2)。

**Public releases.** DSH plugin [`0.14.2`](https://github.com/topmindspace/dsh-super-kanban/releases/tag/v0.14.2) and MiniMax Code Mini App [`0.3.2`](https://github.com/topmindspace/dsh-super-kanban/releases/tag/minimax-v0.3.2).

## [Unreleased]

## [0.14.2] - 2026-12-31

DSH 插件 `0.14.2` 与 MiniMax Code 轻应用 `0.3.2` 分别分发。升级前请暂停同步，导出含附件的完整备份。确认目标版本和校验值后，再升级对应的一端。

- 从任务页或会话收件箱打开「跨工具发现」。按标题、项目、来源和建议筛选，直接从问答提取进展，核对后新建或更新任务。跳过和重复项不混入推荐，批量操作只处理可见勾选项。
- 可按工具授权持续跟踪。服务运行时每 5 分钟检查近 7 天活动，重启后补查。MiniMax Code 可能在看板关闭后暂停服务。
- AI 研判结合当前目标、纠正、关键进展和同项目在办任务。遇到“继续”会回看前文。可选手动预览、自动给建议或高把握时自动写卡。两端均可授权发送过滤摘录，MiniMax 也可只发数字和标记。每日条数默认 12，可调整或取消限制。DSH 仍受共享 AI 预算限制。
- 自动写卡需模型和本机证据一致。先核对用户限制，写入前复核归属和内容变化。只建待办或向唯一匹配的任务追加备注。恢复或清空看板会使旧跟踪授权失效。跟踪异常和模型停止未确认时提供处理指引。
- MiniMax 同包提供可选聊天提醒。为指定关联开启自动补查后，重开看板可按 ID 查询最近 50 条之外的最新回复。建议须手动确认，本机补查记录不备份、不同步。手动请求由宿主在发送时选择模型。
- DSH 保留最低宿主要求，后续正式版和预发布版可尝试加载。MiniMax Code 仍只设最低版本。可用 `node scripts/check-host-updates.mjs` 查看待核验的 DSH 标签和 MiniMax Code macOS 版本。

**English.** DSH plugin `0.14.2` and MiniMax Code Mini App `0.3.2` ship separately. Pause sync and export a full backup including attachments before upgrading. Verify the target version and checksum for each app.

- Find chats across tools directly from Tasks or the session inbox. Extract progress to create or update a task. Skip and duplicate decisions stay out of suggestions. Batch operations use visible selections only.
- Opt in by tool to track activity from the past seven days every five minutes while the service runs. MiniMax Code may suspend the service. Checks resume on restart.
- Review relevant exchanges, corrections and open tasks in the same project. Choose a one-time preview, automatic suggestions or high-confidence changes. Both hosts can send filtered excerpts with permission. MiniMax also offers scores and flags only. Set or remove the daily item limit (default 12). The shared DSH AI budget still applies.
- Automatic changes require agreement with local evidence. User restrictions and project changes can block writes. Only create to-dos or append notes to a unique match. Restoring or clearing a board invalidates tracking grants. Guidance covers damaged records and unconfirmed model cancellation.
- MiniMax bundles optional chat reminders and checks for selected linked chats beyond the latest 50. Review updates before applying them. Local checks stay out of backups and sync. The host chooses the model for manual requests at send time.
- DSH accepts later releases and prereleases above its minimum. MiniMax retains its minimum version. A read-only host update check reports unreviewed versions.

## [0.13.3] - 2026-12-30

DSH 插件 `0.13.3` 和 MiniMax Code 轻应用 `0.2.4` 独立发布。升级前请暂停同步，导出含附件的完整备份。

**English.** DSH plugin `0.13.3` and MiniMax Code Mini App `0.2.4` ship separately. Pause sync and export a full backup including attachments before upgrading.

- DSH 和 MiniMax Code 新增「发现近期任务」。跨工具推荐近期任务，减少已完成事项、提问和重复标题的干扰。筛选后只处理可见勾选项，逐项说明跳过原因。同一页面重开窗口仍可限时撤销。
- 在「更多看板操作」里为一个项目开启 AI 对话操作，可按状态分页查询任务或直接建待办。默认关闭，可从看板顶部撤权。MiniMax 内部 AI 提炼期间暂停查建。
- DSH 自动扫描会跳过只查卡或建卡的对话轮次。跨工具发现时，疑似看板操作的标题留待手动确认。
- 从其他工具提取时，区分读取权限、问答不完整和过滤后无可用文字。Codex 和 Claude Code 的长工具输出挤掉本轮开头时，在大小限制内补读核对。DSH 已连接来源可按标题建卡并关联。MiniMax Code 可从提取失败页转到标题草稿，保留已编辑的标题和目标项目，同名任务会提醒。

**English.** Both hosts can suggest recent chat titles across tools, assign a project in bulk, skip duplicates and undo a batch. Filters limit batch creation to visible selections. Reopen the same page’s picker to undo. Optional chat tools search by status, page through results or create tasks in one selected project. MiniMax pauses the tools during in-app AI analysis. DSH skips board-only tool turns during automatic scans. Likely board commands stay available for manual review across tools. DSH can use a linked source’s title after a failed extraction. External session imports distinguish access problems, incomplete exchanges and filtered replies. Codex and Claude Code can recover the start of a turn after long tool output within the read limit. The Mini App offers a title-only draft after a failed extraction, keeps edits and warns about matching task titles.

## [0.13.2] - 2026-12-30

DSH 插件与 MiniMax Code 轻应用独立发布。升级前请暂停同步并导出完整备份。回退时，在独立数据目录恢复升级前的正常备份。仅切换 DSH 配置仍会共用看板数据，详见[回滚指南](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md#4-回滚到旧版本)。

**English.** The DSH plugin and MiniMax Code app ship separately. Before upgrading, pause sync and export a full backup. To roll back, restore a healthy pre-upgrade backup in a [separate data directory](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md#export-restore-points-and-recovery). DSH profiles share board storage.

### 改进

- 「承诺对账」把已选回复与本机交接等待逐条核对。可按原话确认结束、改期或保留等待。只完成一部分或说法矛盾时保留原记录。
- 项目概览和复盘的「项目简报」按卡片汇总近期进展、优先事项、待决定事项、到期跟进和风险。可回原卡核对，预览后复制。交接只显示跟进提示，保留本机私密详情。
- 从原卡的验收缺口起草补验请求。默认按编号提问，可从本地对照选入单条要求，编辑后复制或放入对话草稿。收到回复可回原卡补记。

**English.** Compare a selected reply with a local handoff and confirm whether to stop waiting, reschedule or keep waiting. The project brief brings progress, priorities, pending decisions, due follow-ups and risks together by task. Handoff details stay private. Draft a verification request for remaining gaps, optionally include one requirement, then copy it or place it in a chat draft. Record the reply on the original task.

- 在项目概览和复盘查看近七天的阶段成果。按原卡核对验收、交付、已解决问题和待补项，预览后可复制阶段汇报。
- 从选定的回复、进展对账或原卡更新中识别可能未兑现的承诺。核对人、事项和日期后可保存为本机交接等待，原卡进度和手写稿保留。
- 验收前可在原卡逐项对照要求、验证记录、交付版本和问题。按需核对原文件或版本副本，复制只含编号与状态的核对摘要。
- DSH 插件 `0.13.2` 新增对宿主 `0.4.0-rc.2` 和 `0.4.1-alpha.1` 两个精确版本的支持。可识别 PTC 中已确认成功的本机嵌套写入，按调用标识核对待批详情。

**English.** Review the last seven days of project results, trace each item to its task and copy a progress report. Turn a specific promise in a selected reply into a local follow-up after checking the person, action and date. Compare acceptance requirements with reported tests, versions and issues. Check an original or a saved copy on demand and copy a checklist of item numbers and statuses. DSH plugin `0.13.2` adds support for two exact host versions, `0.4.0-rc.2` and `0.4.1-alpha.1`. It recognizes confirmed local writes inside PTC programs and matches pending approval details by call ID.

- 检查关联会话更新后，可一次提取列出的同卡会话并对账。可单独选取或一起勾选明确新增的进展。只追加到原备注，不改已读时间。
- 项目可提前发现前置或跟进日期晚于交付、临近交付仍受阻等风险，点建议可直达需要核对的位置。正常推进的任务使用中性图标，警告三角形只标记有风险的任务。
- 换工具续做时可选用同项目已验收任务的一条相关经验，先看依据和出处，手写稿保持原样。

**English.** Check linked chats, then extract and compare the listed chats for one task in a single action. Select new updates together or individually and append them without marking chats as read. Projects flag late prerequisites, follow-ups scheduled after delivery and blockers near a deadline. Warning triangles identify tasks at risk. When switching tools, you can include one relevant lesson from another accepted task in the project without changing your draft.

- 粘贴回复后可按原卡目标、验收条件和未完成项查看原句、失败与缺项。范围有出入时须先核对。可改写追问稿，复制或放进宿主输入框，自行决定是否发送。
- 项目卡、概览和复盘会说明当前先看哪项、为什么，点开可直达回复、问题、依赖或待核对的结果。安排在以后的跟进会显示等待原因。
- 在自建项目中，整项人工验收后可编辑并确认保存一条有来源的项目经验，换工具时可选用。修复混合测试结果误判、验证结果被吞入验收条件及交接稿泄露短会话标识的问题。

**English.** Compare a pasted reply with the original goal, checks and open steps. Review quoted claims, failures and gaps, then edit a follow-up to copy or place in the host input. Nothing is sent. Projects and reviews explain which task to open or why to wait. After accepting a whole task, you can save an edited lesson to project memory and select it for a later handoff. Verification reports stay separate from criteria, partial test runs retain their exceptions, and handoffs filter short session identifiers.

- 两端都可在「换工具续做」中预览并附上最多 3 条当前项目记忆。需要等回复时，在原卡「记下交接」，可单独改期或结束。复制不会发送消息或设置提醒。交接跟进只保存在本机，普通提醒保持不变。
- 「今日」、项目和任务详情可查看直接依赖的影响。区分只差这一步的任务、仍有其他前置或问题的任务。只统计当前可见范围，保留手排优先级和今日重点。
- 两端在「补充进展」里可直接粘贴 AI 回复，核对新增备注、下一步和文件引用后只更新原卡。保留手写草稿、原状态和进度。拆分项目时，每张卡可单独补填目标和验收条件。
- 在项目页逐项查看风险和待核对任务，从「今日」直达问题、剩余步骤或交付详情。项目复盘可分页查看全部任务，区分完成未验收、整项验收和单个版本的决定。处理后可回到原页。

**English.** Preview up to three project memories in a handoff. Track a reply locally on the original card and reschedule or stop waiting independently of regular reminders. Copying sends nothing and sets no reminder. See which visible tasks could move ahead after a prerequisite is complete. Your priorities and Today focus stay in place.

Paste an AI reply from **Add update** on the original task. Review additions locally while keeping your draft note, status and progress. Add an optional goal and acceptance criteria to each task when planning a project. Work through risks and pending reviews from Projects. Open the relevant details from Today, or check all tasks in Project review and return to the same page.

- DSH 保留明确改向，在原摘要预算内优先保留末句限制和失败报告。减少引用、否定和零失败统计触发的误报，避免把尚待执行的计划标成完成。去掉重复的模型建议。对“先不合并不发版”等明确要求，下一步和子任务会逐项过滤模型建议。
- 两端提取会话时，示例不再提供进度，计划和验收标准中的文件不计为交付。Codex 排除过程消息回显，Claude Code 核对分行返回的并行工具结果，旧版 Grok Build 排除子代理记录。
- 项目页可按风险、到期、待处理和高优先级跨项目定位任务。可按同名编号搜索，只有历史任务的项目会直接打开历史范围。
- 两端都可从自建项目打开会话收件箱，核对归属后建卡。未完成的子任务可单独起草续办内容，放入前重新核对任务版本。

**English.** DSH keeps explicit goal changes and fits final constraints and failed checks into the existing digest budget. It filters misleading quotes, negated failures and duplicate suggestions, and keeps planned work open. For instructions like “don't merge or release,” it filters each prohibited action from AI suggestions for next steps and subtasks. Both apps exclude examples and planned files from delivery evidence. Codex commentary echoes, Claude Code parallel tool results and legacy Grok Build subagent records now get separate checks.

Filter projects by risk, deadline, attention or high priority. Search by the number shown beside identical names and open history directly for older projects. Open the inbox from a custom project or draft a continuation for one open checklist item. The board checks the task again before placing the draft.

- DSH 可在当前列表内查找和筛选待核对的新范围，对照原验收后自行打开另建的任务或继续核对下一条。
- 两端同步可定位下一处未选，只为剩余项保留本机内容。核对结果按确认后实际返回的数据展示。手动导出后可核实包序号和类型，并为下次导出选好全量重发。
- 两端恢复页可直达抢救副本导出、正常备份预览和本机恢复点。核对期间保留收发记录和断开配对入口。

**English.** In DSH, search or filter pending proposals, compare them with accepted work and choose when to open a separate task or review the next proposal. Both apps can focus the next unresolved conflict and keep local values for the remaining choices. Review results use confirmed data. Manual exports show the available package number and type and offer a full sync for the next export. Recovery links lead to rescue export, backup preview and local restore points. Pairing history and disconnect remain available.

### 修复

- DSH 和 MiniMax Code 的配对看板如有任务或项目丢失截止日期字段，且同步记录能确认原来有日期，会保留原件并暂停同步，避免误清另一端的日期。手动清空仍可同步。
- DSH 首次把规则生成的卡拆成多个主题时，先匹配原卡，再应用建卡上限。输出过长后重试也会先核对所有候选主题。原卡有清单、交付物、私密交接等待或被其他卡引用时，无法唯一匹配就保留原卡并提示核对。
- 两端随包指南说明如何核对正式版和已装版本。轻应用的 ZIP、校验文件和源码按同一发布标签核对。

**English.** If a task or project loses its deadline field and the pairing history confirms a previous date, both apps preserve the original file and pause sync to protect the other board. Deliberate clears still sync. When DSH first splits a rule-generated task into topics, it matches the original task before applying the creation limit. Retries after truncated output also check all proposed topics. If the match is unclear, DSH keeps the original task and flags it for review when it has a checklist, a deliverable, a private follow-up or a link from another task. Both installation guides explain how to compare installed and published versions. Use the same Mini App release tag for the ZIP, checksum and source.

- 在 DSH 和 MiniMax Code 中拆分同名项目时，输入和预览弹窗沿用看板上的项目编号。窄屏截短长名称时仍能看到编号。
- DSH 扫描按会话分别显示已处理、读取失败和结果未应用的数量。会话内容或扫描范围变化时，提示核对后重扫，保留已用 AI 次数和 tokens，仅将其他待研判会话列为下次继续。

**English.** In DSH and MiniMax Code, the Plan tasks dialog shows the same project number as the board when names match. The number stays visible on narrow screens while you enter and review tasks. DSH scan results distinguish processed chats, read failures and results that could not be applied. If a chat or the scan scope may have changed, check both before scanning again. The summary keeps the AI call and token counts and lists only the other pending chats for the next scan.

- DSH 识别出多个主题但限建一张卡时，重启后仍按主题更新。其他主题的待办、目标和交付物不会写入原卡。
- DSH 恢复项目时，若已连接的项目丢失归档或工作区信息，暂停相关来源读取。其他窗口撤销权限后，旧窗口停止返回工具匹配和连接建议。
- 新版 DSH 恢复会话后，PTC 审批和交付物按当前工作区根目录核对。写入回执与文件路径不一致时，跳过该文件。

**English.** DSH keeps topics separate after a restart even when the creation limit allows only one task. Checklists, goals and deliverables for other topics stay off that task. When a restored DSH project lacks archive or workspace information, DSH pauses the affected sources. If another window revokes access, the original window stops suggesting tools and connections. After DSH resumes a chat, PTC approvals and deliveries use the current workspace root. DSH skips files when the write receipt and file path disagree.

- DSH 全局看板切到关联会话后，若输入框已有草稿或未确认放入，回原卡点「继续此任务」可取回本窗口保留的续做稿。关闭「使用 AI 分析会话」也会禁用续做草稿润色。放弃正在润色的草稿时，看板单独请求停止本次调用。
- 在 DSH 起草补缺追问或补验请求时，只有当前台会话与所选目标一致才会放入草稿。其他情况下保留编辑内容并提示复制，避免切换会话丢稿。

**English.** If the composer already contains a draft or placement is unconfirmed, reopen Continue this task on the original card in the same window to recover the draft. Turning off AI chat analysis also disables polishing. Discarding a draft during polishing requests cancellation of that call. DSH places follow-up and verification drafts only in the selected chat when it is active. Otherwise you can copy the draft and keep editing.

- 合并前须先在来源卡处理待核对的范围提案，合并后已忽略或另建的旧输入不会改写目标卡。
- 同一回复先称已完成，随后否定、更正、撤回或说明只完成一部分时，等待对账会并列显示两句原文，保留等待。紧接上句的「后来撤回了」「这条消息有误」也会核对。
- 打开任务或保存进展前会保护尚未复制或放入对话的手写追问稿，追问内容不会随进展保存。

**English.** Resolve a pending scope proposal on the source card before merging. Inputs already dismissed or split into another task stay resolved. When a reply contradicts a completion claim, retracts it or reports partial delivery, both statements stay visible and the wait stays open. This includes an immediate correction such as “She didn’t send the proof.” Opening a task or saving progress asks before discarding an edited follow-up that has yet to be copied or placed in a chat. The follow-up stays out of task updates.

- DSH 另一实例排除工作区后，旧窗口无法再列出、预览或根据过期预览导入本地会话。读取期间撤权也会拦截结果。

**English.** After another DSH instance excludes a workspace, stale windows cannot list, preview or import its local sessions. Revocation during a read also blocks the result.

- 项目备注意外损坏时保留原件并暂停配对同步。DSH 恢复已删除任务或撤销合并后，回退旧版扫描仍保护待核对的验收范围。单卡研判和待办导入会核对日志版本，登记表丢失时阻止不明归属的研判。另一窗口撤权后停止读取项目动态、交付会话正文。

**English.** Damaged project notes suspend paired sync and preserve the original. Restoring a deleted card or undoing a merge keeps accepted work protected when an older DSH version scans it. Single-card analysis and checklist imports check the log version. Analysis stops if a missing registry obscures ownership. Revoking access in another window blocks stale activity reads and transcript delivery.

- 在「继续此任务」中快速切换用途再切回时，原草稿可继续编辑和复制。迟到的模板不会覆盖手写内容。

**English.** Switching back to a previous task prompt while another template loads keeps the draft editable and ready to copy. A late response leaves your edits intact.

- 同一会话拆成多张卡后，会话级待办、交付物、证据和回合提醒不再落到首卡。仅解锁状态也不会因其他主题的待办撤销验收。能唯一匹配的模型结果仍可更新对应的卡。

**English.** When one session spans several tasks, session-wide checklists, deliveries, evidence and turn reminders stay off the individual cards. Unlocking a status no longer lets another subject’s checklist reopen accepted work. A uniquely matched model result can still update its own task.

- 任务或项目日期、项目归档标记损坏时，保留原件并隔离恢复，暂停配对同步和后台读取。旧版缺省字段和主动清除日期仍可使用。
- 自动扫描开始时固定当时到期且获授权的本机来源。扫描期间撤销再恢复授权，要到下一轮才会读取。

**English.** Invalid task or project dates or damaged project archive flags now preserve the original and pause synchronization and background reads during recovery. Older records with omitted fields and intentional date clearing still work. Automatic scans capture eligible local sources at the start. Restored permissions take effect on a later scan.

- 验证结果为零通过、部分通过或同时报告失败时，保留待核实的提示。MiniMax 回归用例分别验证手动状态锁定和显式解锁后的采纳。

**English.** Zero passes, partial passes and mixed failures still require review. MiniMax regression coverage checks both a protected manual status and adoption after an explicit unlock.

- 同名任务有不同归属时，旧回复不再推荐给另一张卡。目标切换时隔离旧步骤和文件，重复核对会忽略普通句末标点差异。复制项目记忆前会复核当前看板。

**English.** A late reply matching another task no longer suggests a namesake. Comparisons isolate steps and files across goal changes and recognize repeated sentences despite trailing punctuation. Copying project memory rechecks the current board.

- 项目复盘展开逐项核对时才加载任务行，折叠时仍可从编号对照核对新范围和原验收。调整窗口后立即打开项目菜单，迟到的同尺寸通知不会再关闭菜单。

**English.** Project review loads task rows when expanded. The task key still shows scope proposals and prior acceptance while collapsed. A delayed resize notification no longer closes a menu opened at the new window size.

- 恢复历史轮次被目标字段遮住的交付引用，排除计划、示例和验收标准中的文件。过滤带 Markdown 标记的敏感标签及其相邻值，避免进入提取备注和 AI 预览。
- DSH 按每张在办卡核对共享会话，多张在办卡需选定后再更新。两端不再快捷推荐目标冲突或不在所选项目的同名卡。项目导航保留完整名称和同名编号。
- 当前会话待验证时，移列不会解除逐卡核对要求。已完成或验收的卡仍能追踪未解决的手动问题。已有有效通过版本的卡可在详情中单独确认整项验收。

**English.** Earlier deliveries survive section changes. Planned files, examples and acceptance criteria stay out of the delivery list. Formatted credential labels and adjacent values are filtered from extracted notes and AI previews. DSH checks each open task linked to a shared chat and asks which one to update. Both apps avoid conflicting goal or project shortcuts and preserve full navigation names. Pending checks survive column moves. Open manual issues remain visible after acceptance. An approved, current version allows a separate task acceptance in details.

- DSH 扫描和单卡研判会核对日志中的真实工作目录。多个工作区共用目录时，显式会话归属也须登记该目录。扫描中临时排除再纳入工作区，要等新扫描才能读取对应的本机工具。部分发现不会重新授权未核实的工作区。
- DSH 在恢复确认前重新核对工具读取权限和建卡目标，结果变化时要求重新预览。即使版本标记丢失，DSH 也会根据有效建卡授权识别缺失的排除记录。全局清单缺失时停用工具自动建卡，连接忽略名单缺失时暂停同工具同目录的所有项目连接。恢复期间项目页停止自动查找工具和轮询，两端保留归属不明副本的下载并禁止移除。
- 新板首次接收无变化的同步包或首次恢复写入失败后可正常重启。DSH 独立定时备份保留人工锁，恢复时移除可核实的旧版临时保护锁。
- DSH 按会话记录已处理的提案轮次。忽略、另建或重开后，同一轮输入不会反复弹出或改写原卡。验收条件或同步变更撤销验收凭据后，未采纳的提案仍与原卡分开。

- MiniMax 普通看板验收后，旧版 0.2.1、0.2.2 也能导出记录和完整备份、预览新完整包。重新升级会核对原验收范围。DSH 会给待核对提案的原目标和步骤加上旧版认识的保护锁。
- 两端把恢复隔离状态单独保存在本机，暂存原配对配置。即使旧版改写看板，重新升级也不会自动解除隔离。回退请在独立目录恢复升级前的正常备份，勿用旧版处理抢救副本或重新研判新数据。
- DSH 把已验收会话中的新目标和步骤列为提案。可另建任务、重开原任务或忽略，原验收只覆盖原范围。双端同步变更已验收范围时需先核对。
- 两端在看板损坏或只救回部分记录时暂停后台读取、同步和定时备份，重启仍有效。DSH 已保存过的看板丢失主文件后也会暂停。可导出抢救副本、恢复正常备份或核对后明确保留当前看板。
- DSH 扫描和重试锁定点击时的接收方、范围和预算。会话归属或文件变化时停止向原目标派发或写回，工作区展示列表漏项不再绕过排除。读取线程退出和离线回放结束时释放目录监听，避免 Windows 清理临时目录时挂起。
- DSH 恢复旧 JSON、完整包或恢复点时保留较窄的扫描范围和较长的间隔。预览显示生效设置。同工具、同目录的跨项目忽略继续生效，恢复不能替用户选择有冲突的自动建卡目标。
- 两端合并任务后，同步会保留接收端已有的交付版本归属并提示核对。回收站恢复不能制造重复归属。已有冲突的文件副本仍可下载，不会列为未关联或被误清理。核对后可合并包含完全相同版本的两张卡，无法撤销为重复归属。
- 双端同步时可分别选择清单和进度。保留手动百分比（含 0%），自动进度跟随最终清单。解除进度锁后，卡面、详情和续办提示仍显示已保存的手动值，后续勾选可重新计算进度。
- 向本机已归档项目新增归属需确认。同分类同文的项目记忆不再重复添加，已有重复记录也能修改有效期。
- 发现任务等集合异常时先备份原件，备份失败则停止写入。DSH 发现字段锁损坏时关闭自动扫描和 AI。JSON 备份中的无效 UTF-8、清单或回收站记录会在导入前报错。
- DSH 本地工具的暂停或忽略记录损坏时，暂停受影响的连接。外部来源的全局排除记录损坏时，关闭这些来源的自动建卡，待核对后可手动重新开启。
- 合并后保留主卡的标题和优先级锁。超过五条建议时可选择保留项。日期输入不完整时保留草稿和原有日期，避免误清到期日或重新启用过期记忆。
- DSH 扫描发送前复查范围，换绑后不再把旧研判写给新卡。排除名单损坏时先暂停自动扫描和 AI，请核对名单后再启用。修正异常中止后的重试、日志替换后的忽略判断和跨时区返回近期日期的额度显示。
- DSH 英文界面用原文核对编辑冲突、追加进展和解决问题。修复日期编辑器的 Esc、跨午夜快捷日期和窄栏布局。官网获取发布版本后才启用包名复制，失败时可重试。示例复制按钮的读屏名称包含完整可见文字。

**English.** MiniMax 0.2.1 and 0.2.2 can export healthy boards with newer approvals and preview their full backups. DSH protects pending proposals with field locks older builds recognize. Both hosts keep a separate local recovery marker and set aside the original pairing. To roll back, restore a healthy pre-upgrade backup in a separate `DSH_HOME` or MiniMax user data directory. Changing the DSH profile alone still shares board storage. Keep rescue copies and new analyses in the newer app.

DSH checks the working directory in the chat log and remembers exclusions throughout a scan. A chat assigned to a workspace can use a shared directory only if that workspace has registered it. Restore asks for a new preview when effective tool access or import destinations change. An active import grant identifies a modern DSH board even if version markers are lost. A missing global exclusion list disables automatic imports. A missing ignore list pauses connections for that tool and folder across projects. During recovery, project pages stop discovery and polling, and both apps keep copies with unknown owners available for download while blocking removal. An unchanged first sync and an interrupted first restore no longer cause a false corruption warning. Standalone DSH backups preserve manual locks. A proposal remains separate if approval expires, and resolving it covers that source turn across restarts.

DSH shows new work on accepted tasks as a proposal. Create a separate task, reopen the original or ignore the proposal. Sync asks for review before changing accepted work. Both hosts pause background access, scheduled backups and sync after incomplete recovery. DSH also pauses if a previously saved board file disappears. It pins scan permissions and rechecks chat ownership before sending and applying results. DSH closes directory watchers when read workers retire or an offline replay ends to prevent hangs during Windows cleanup. Restore previews show the effective DSH limits. Restoring keeps the shorter scan window, slower schedule and shared import exclusions. Both hosts protect delivery ownership across merges, sync and recovery, preserve damaged board files and validate dates. You can keep a manual percentage when syncing a different checklist or unlocking progress. DSH rechecks scan scope and task ownership, preserves recent daily budget reservations and uses original text for edits. The installation page waits for a published version before enabling package-name copying.


## [0.13.1] - 2026-12-27

**DSH 插件 0.13.1 · MiniMax Code 轻应用 0.2.2**。升级前请先暂停同步并导出完整备份。两端独立安装，支持范围见[安装指南](docs/INSTALL.md)。

- DSH 新增对 `0.4.0-alpha.3` 和 `0.4.0-rc.1` 的支持。多个工作区登记同一会话，或其所属环境无法解析时，暂停本轮发现，避免将已排除的会话导入其他项目。
- MiniMax 手动传包和接收配对数据时，把临时文件和解密副本放在轻应用数据目录内。请为原包和解密副本预留空间。同机配对仍默认关闭。
- 清空生成时间后也能停用定时简报。保存前会提示旧计划仍在运行。清除历史时，其他窗口新生成的简报不会被误删。
- 收起每日简报后，「今日」筛选更快。窄栏里「查看步骤」和保存按钮并排。已有清单时，在标题按回车可核对步骤，按 Esc 返回标题并保留草稿。
- 修复编辑失败回滚后关闭窗口可能导致另一个窗口保存冲突的问题。保留尚未保存的扫描结果和启动修复的退出重试。
- 从本地会话建卡或关联任务后，另一窗口刷新时焦点不再跳回搜索框。回执出现后聚焦「查看任务」，已移到其他控件的焦点保持不变。

**English release notes.** DSH 0.13.1 adds support for 0.4.0-alpha.3 and 0.4.0-rc.1 and stops discovery when session ownership is ambiguous. MiniMax Code 0.2.2 keeps transfer files and decrypted copies in the app data directory. Pairing remains off by default. Both apps improve scheduled brief controls, protect newer history, speed up filtering in Today and preserve drafts and keyboard focus. Closing a window after a failed edit no longer causes a save conflict in another window.

## [0.13.0] - 2026-12-26

**Super Kanban 双端正式版。** DSH 插件 `0.13.0`，MiniMax Code 轻应用 `0.2.0`。新增对 DSH 0.3.0-rc.5、0.4.0-alpha.1 和 0.4.0-alpha.2 的支持。升级前建议导出完整备份。旧版看板和来源绑定留在原宿主。

### 任务与项目

- 今日支持手写待办、最多三项重点、可调序的建议、改期和跨日跟进。目标可以拆成可选步骤或一次确认的项目任务。项目支持记忆、复盘、简报和跟进日期。
- 按工作区区分同名会话和项目。支持分页查找、历史和归档搜索、时间线与交付文件。验收交付版本、确认任务完成和继续工作分别操作。
- 单条和批量归档、删除可撤销。跨窗口修改会复核任务版本和创建时间，整批撤销不覆盖变化后的回收记录。保留未发送的续做与编辑草稿。
- 修复任务保存后立即按 Esc 偶尔无法关闭详情的问题。未保存的草稿仍受保护。
- 项目记忆保存后，刷新完成前不再提供旧记录的操作，避免连续核对和停用时发生版本冲突。
- 在搜索结果中重命名项目后，列表会按保存后的名称定位项目。新名称仍匹配时保留搜索词。

### 会话与模型

- 采纳 [#37](https://github.com/topmindspace/dsh-super-kanban/issues/37) 的只读方案。可在 DSH 开启[后台作业回执](docs/JOB-RECEIPTS.md)，查看本地工具报告的本次运行状态。默认关闭，仍由用户验收。
- DSH 与 MiniMax Code 可按需提取当前或已选会话，核对变更、追溯原文、追加进度和复制交接稿。支持本机工具和手动粘贴。手动粘贴不会建立原生会话绑定。
- 改进多轮目标变化、未完成验证、拆分任务、取消与重试的判断。模型建议需与来源核对，验收由用户决定。发送前可检查模型、任务范围和资料。
- 增加外部索引并发限制，修复多帧日志中间截断，缩短第三方索引的读事务。增强研判、润色和快聊任务参考资料的常见凭据遮盖。

### 数据与兼容性

- 适配 DSH 0.4.0-alpha.2 的工作区文件接口，保留旧版读取方式。MiniMax Code 轻应用提供 [Git 成品目录](https://github.com/topmindspace/dsh-super-kanban/tree/minimax-dist/super-kanban)、[安装包](https://github.com/topmindspace/dsh-super-kanban/releases/download/minimax-v0.2.0/super-kanban.zip)和作者市场清单。
- 支持同端完整恢复、跨端追加、手动同步、同账户显式配对、交付文件副本和定时加密备份。设置、删除和会话绑定保留在原端。备份口令请另行妥善保管。
- 修复同步预览单侧缺失、保留本机后的回传和便签对照。大包导出在后台处理。存储检查文件链接，备份恢复入口共用互斥，旧回执及过期版本停止写入。
- 轻应用启动检查宿主回环保护。修正暗色前景、中文标点和英文提示，增加窄屏与键盘操作检查。更新双语指南、横幅和 50 秒双端演示，展示安装、项目总览、AI 拆分、自动扫描与 AI 研判、今日排序和交付验收。

**English release notes.** DSH 0.4.0-alpha.2 file access is supported. Optional read-only job receipts separate run status from task acceptance. MiniMax Code 0.2.0 ships as an importable Git folder and a matching ZIP with a checksum. Plan daily work, follow up across sessions and review individual delivery versions. DSH and MiniMax Code keep separate local boards. Review changes before importing, pairing or restoring. Encrypted backups, conflict review and revision-checked undo protect local decisions. This build also limits index workers, checks Mini App loopback protection, fixes multi-frame log parsing and improves dark themes and localization.

## [0.12.11] - 2026-12-23

- 批量修改、验收和删除会核对提交的每张卡片版本。传入的版本表有缺项、无效值或已过期时，整批取消。旧客户端仍可省略版本表。
- 大看板按标签筛选时一次整理归档和常规任务，避免按隐藏标签反复扫描。批量操作复用已找到的卡片。轮询支持等价的强、弱 ETag，内容未变时可直接返回 304。
- 存储诊断区分备份成功和暂停写入，省去原始文件片段和路径。补齐英文标签指南、插件介绍和存储恢复说明。
- [#36](https://github.com/topmindspace/dsh-super-kanban/pull/36) 延长 npm 公开版本和压缩包的同步等待时间，计入请求耗时，为创建 GitHub Release 留出时间。

English. Batch edits, acceptance and deletion reject incomplete or stale revision maps before changing any card. Older clients can omit the map. Large boards spend less time filtering tags and locating selected tasks. Conditional requests accept equivalent strong and weak tags. Storage diagnostics omit file contents and paths. The English guide covers hidden tags, and the release workflow allows more time for public npm caches to refresh.

## [0.12.10] - 2026-12-23

- 新建任务和便签转任务时可以直接填写标签。卡片显示已保护的标签，合并任务会保留目标卡锁定的分类，包括手动清空的标签。
- 切换项目保留隐藏设置。点「只看已隐藏」临时查看挂起或长期任务，随时切回。悬浮看板跟随全局隐藏设置，仍提示审批和提问。见 [#34](https://github.com/topmindspace/dsh-super-kanban/issues/34)。
- 修复从页头进入日程后快速按回车改期时，焦点可能被抢走的问题。
- 发布检查会拦截安装示例中的旧包版本，保留回滚示例。针对 [#33](https://github.com/topmindspace/dsh-super-kanban/issues/33)，DSH 0.3.0-rc.4 可直接安装 `dsh-super-kanban@0.12.10`。

English. Add tags when creating tasks or converting ideas. Protected tags appear on cards and survive merges. Hidden tags stay in effect across projects and on the floating board. View hidden tasks temporarily without muting live requests. This patch also fixes keyboard focus when rescheduling and checks exact installation examples before release.

## [0.12.9] - 2026-12-22

- 任务详情支持编辑标签，每行一个，最多四个。手改标签可防止重新研判覆盖。筛选时可以隐藏多个标签，随时恢复，不改变任务状态。见 [#34](https://github.com/topmindspace/dsh-super-kanban/issues/34)。
- 优化看板和侧栏在不同宽度下的扫描、重试按钮和空列标题布局。
- 补充第三方插件市场仍选到旧版时的安装指引。DSH 0.3.0-rc.4 需要看板 0.12.8 或更新的兼容版。见 [#33](https://github.com/topmindspace/dsh-super-kanban/issues/33)。
- 发版切换到 npm Trusted Publishing，保留来源证明和压缩包完整性校验。浏览器回归测试更新至 Playwright 1.66.0。

English. Edit and protect task tags, hide multiple tags and restore cards without moving them. Scan and retry labels stay readable in narrow panes. The installation guide covers stale catalog versions on DSH rc.4. Tagged releases use npm trusted publishing.

## [0.12.8] - 2026-12-20

- 任务标题旁新增会话状态图标，区分待处理、运行中、可能运行中、上一轮已完成、出错、中断、空闲、已归档和状态未知。图标不改变任务所在列，也不会被阻塞提示挤掉。列表、悬浮看板和任务详情使用相同规则。见 [#30](https://github.com/topmindspace/dsh-super-kanban/issues/30)。
- 增加 DSH 0.3.0-rc.3 与 0.3.0-rc.4 支持，保留原有宿主范围。感谢 [@maxid](https://github.com/maxid) 提交 [#31](https://github.com/topmindspace/dsh-super-kanban/pull/31)。
- 电脑操作审批如有自动拒绝期限，拒绝按钮会显示剩余秒数。查看或翻页处理当前请求时通知 DSH 取消本次自动拒绝，仍需你明确决定。其他请求继续倒计时。
- 修复窄屏日程列表在调整窗口宽度时的横向溢出，避免会话状态文字挤占改期按钮。

English. Linked session icons show live activity and the latest turn outcome independently of task status. This patch adds DSH 0.3.0-rc.3 and rc.4 support. Timed computer-use requests show the remaining seconds. Reviewing one asks DSH to cancel its automatic rejection without granting permission or affecting other requests. Quick date actions now wrap on narrow schedules.

## [0.12.7] - 2026-12-14

- 本次从公开版 0.12.5 升级，包含未单独发布的 0.12.6 开发版改动。
- 任务详情增加「固定状态」，手动改列自动固定。解除保护不会立即重判。合并任务时保留目标卡自己的状态和进度锁。
- 仅讨论不推进任务，未验证或只完成阶段工作时保留未完成状态。模型建议和闲置天数不能独立证明完成。已固定完成的卡不再把新待办自动勾成已完成。
- 修复同名待办、长清单、空进度锁和模型跳过研判造成的错误进度。列表显示固定标识，窄屏优先显示任务标题，批量验收说明受限原因。
- 新要求到达后，旧清单标为历史，保留勾选但不代算新进度。初次浏览已连接的本地工具时，刷新尚未结束也可以按 Esc 退出。
- 重新研判和润色前核对接收模型。窗口之间的选择不一致时停止发送，保留草稿和调用额度。补充快聊对仅提供预备调用接口的宿主支持。
- 增加 DSH 0.3.0-rc.2 支持。方案审批按宿主实际选项提交，电脑操作区分本次会话和记住选择。重复调用编号不会沿用旧命令预览。
- 支持明文 v4 日志和 SQLite 第 3 版中未冷归档的会话，按会话核对版本和分支继承边界。跳过冷归档与冲突副本，避免旧研判覆盖新内容。
- 补查文件被等大小替换、SQLite 压缩事件不完整等情况。升级后首次扫描会重新核对旧版文件缓存。
- 跟随工作目录和执行主机切换，预览优先使用交付时的绝对路径。修复首轮序号为零、同轮追加要求、目标编辑与工具结果替换导致的进度误判。
- 补齐模型纠错所需的消息来源，隔离目录刷新、超时与语言选择。自动研判加强对认证头、Cookie、签名链接和嵌套凭据的遮盖。
- 重复使用工具编号时保留每次执行证据，自动研判仍按不同编号计数。修复 Windows 悬浮入口与标题栏重叠。

English. Lock a task's status, keep unfinished verification visible, and distinguish discussion from progress. Reviews and draft polishing check the selected model before sending. This release adds DSH 0.3.0-rc.2 support, request-specific approval previews, plain v4 logs and read-only SQLite schema 3 sessions. It also fixes duplicate checklist items, stale file reads, narrow layouts, execution host selection, model retries and credential masking.

## [0.12.5] - 2026-12-13

- 兼容 DSH 0.3.0-rc.1 的桌面文件接口，保留旧版打开和定位操作。
- 区分用户分支、回退和子代理，过滤分支继承的任务证据。
- 读取 DSH 目标的创建、变更和清除。目标受阻、轮次异常或输出截断时，不再用已完成的待办推断整个任务完成。
- Codex 主会话列表排除挂靠线程和后台审查。Claude Code 优先使用已核实目录中的手动改名。
- 自动研判遮盖常见凭据。模型切换时丢弃过时的目录响应，异常结束的输出不再写入看板。
- 新一轮未结束时，规则和模型摘要不再沿用上轮完成标记。异常助手消息不会中断后续解析。模型漏填状态时重新核对原生完成依据，保留人工锁定。
- 点击页头提醒只看逾期和今天到期的任务，保留当前搜索和项目范围。可直接改期并返回完整日程。
- 拆分外部索引适配器，统一发现、分页、刷新与自动建卡的来源校验。DSH 已迁移到 SQLite 的会话暂不解析，扫描会提示覆盖不完整。

English: This release supports DSH 0.3.0-rc.1 alongside the existing 0.2 line. It separates branch work from inherited evidence, checks native goals and unfinished turns before accepting model suggestions, improves local agent metadata matching and adds a filtered deadline view with quick rescheduling. DSH scans require v4 file logs and report partial coverage for SQLite migrations.

## [0.12.4] - 2026-12-11

### 修复

- Windows DSH 全页模式的任务详情按宿主标题栏实际高度让位，恢复「返回」「更多操作」及后续操作的点击；矮窗口的快聊、设置与任务操作菜单也让开标题栏，全屏与右侧停靠不重复留白。见 [#28](https://github.com/topmindspace/dsh-super-kanban/issues/28)。
- 自动进度区分原生待办快照缺失和完整清单；列表展示截断不再作为进度分母。保留手工锁定和人工验收，手动完成不会冒充验收。
- 备份恢复不会隐式重连外部来源、放宽 AI 额度或撤销本机排除；不含该卡的历史备份不会让已删除的自动卡重新出现。跨窗口版本冲突、任务替换和合并/删除回执不会把操作写到另一张卡。
- 重载后的看板不会使用旧模型目录；审批、续做草稿和右侧弹层按当前会话和实例处理。

### 新增与改进

- 列表的到期日视图可按 DSH 原生计划查看下一次安排、近期投递和原会话。与普通卡片到期日分开，不添加状态列、重复调度或用标题猜测归并。见 [#29](https://github.com/topmindspace/dsh-super-kanban/issues/29)。
- 项目概览和详情优先展示状态、真实进展、阻碍和下一步；来源控制与 AI 研判提示更明确。其他工具仍按明确授权的工具和目录读元数据，自动建卡、刷新可分别控制。
- 增加只读的 `./install.sh --check`，核对磁盘上的源码链接、启用状态和生成包；强化 CI、市场 pin 和实际 npm 打包清单的一致性检查。

English: This patch restores drawer and global overlay controls around the Windows DSH title bar, exposes upcoming native DSH schedules and recent deliveries separately from task deadlines, and improves progress evidence, human acceptance, backup consent, and cross-window writes. Source installations now have a read-only consistency check.

## [0.12.3] - 2026-12-11

- 修复 macOS DSH 桌面版的任务详情和悬浮看板按钮落入窗口拖拽区后无法点击的问题。浮层只在实际交互区域排除拖拽。见 [Issue #27](https://github.com/topmindspace/dsh-super-kanban/issues/27)。
- 任务详情可直接改状态、跳到首个未完成子任务，并从底栏恢复归档任务。深色主题的状态下拉沿用统一配色。待处理、看板和列表优先显示阻塞原因、可执行操作与有依据的进度。
- 简化看板和设置。窄屏保留文字新建入口，项目范围与时间范围独立切换。高级设置按需展开，保留数据发送、额度和保存反馈。
- 项目创建结果丢失时按原请求和原版本核对回执，避免备份恢复后补建旧项目。绑定会话时验证当前原生日志与缓存，按实际会话谱系归属跨目录子会话。
- 快速调整任务状态与归档共用写入保护。全局扫描失败或取消后遵守补扫间隔，迟到的侧栏导航结果不会覆盖当前目标。

**English.** Restore pointer access to the task drawer and floating board over macOS title bars. This patch puts status and checklist actions at the top of task details, preserves readable dark-theme selectors, simplifies settings, and hardens scan timing, project creation retries, and native session binding.

## [0.12.2] - 2026-12-10

- 任务菜单可确认归档任务及其 DSH 主会话。会话须已结束且没有其他任务关联。已归档的会话可从卡片核对、恢复并打开；普通归档、恢复及批量操作只改卡片。见 [Issue #26](https://github.com/topmindspace/dsh-super-kanban/issues/26)。
- 窄屏保留看板、待处理和项目三个入口。加载失败提供本地化提示，重试成功后键盘焦点回到看板。后台更新可从标题区查看变更记录。
- 置顶交付物和验收条件，收起续做草稿已有的用途与位置选项。项目概览展示优先任务和外部会话，可从关联结果打开任务。
- 新建任务、项目和便签重试时复用保存结果。跨窗口改动会挡住过期的拖动、批量编辑和归档确认。AI 扫描失败时可查看原因并重试，草稿与已完成结果会保留。
- 改善共享看板的存储冲突处理和本地安装脚本。插件继续支持 DSH 0.2，版本范围排除 0.3 的预发布版。
- 扫描取消后丢弃在途解压结果，等解压退出后回收线程，避免 Node 22 偶发崩溃。

**English.** Archive a task and its primary DSH session from one review, or restore and open an archived conversation from its card. This patch also improves narrow navigation, first-load recovery, delivery review, draft recovery, and concurrent edits. The host range excludes DSH 0.3 prereleases.

## [0.12.1] - 2026-12-09

### 修复与改进

- 首次打开时，加载占位随面板宽度切换。连接失败和响应缺少任务列表都会显示重试入口；刷新失败时保留最近一次有效数据。时间线日期随界面语言显示，并跳过无效时间。
- 编辑灵感便签时，退出前可保留或放弃草稿。任务、设置、续做与 AI 润色的在途操作，以及跨窗口编辑、验收与删除，按用户实际核对的版本处理。
- 列表、产出、待处理项和维护记录支持分页；在筛选视图创建任务后可定位新卡。已归档任务、项目目录选择、外部来源部分刷新和多任务关系恢复提供相应反馈。
- 会话读取和扫描减少重复 I/O。网页备份按同一大小上限导入与导出；AI 调用在派发前记录额度，服务重启后可核对用量。
- 在 Windows 恢复其他系统的备份后，可以按原路径断开本地工具连接，避免误操作当前盘符的同名目录。
- 采纳 [PR #25](https://github.com/topmindspace/dsh-super-kanban/pull/25) 中的 Playwright 1.65.2 更新。浏览器测试宿主继续使用 React / React DOM 18 的 UMD 构建。

**English.** The loading layout now follows the panel width. Failed or incomplete board reads can be retried, and a failed refresh keeps the last usable snapshot. Idea edits support explicit discard, timeline dates follow the interface language, and filtered views can locate newly created cards. This release also improves cross-window edits and approvals, paginated navigation, partial scans, backup recovery, and AI usage accounting.

## [0.12.0] - 2026-12-09

### 新增

- **多工具项目视图与本地来源预览**：项目卡自动标记同目录近 7 天有主会话的工具（支持 Codex、OpenCode 及实验性的 Claude Code、WorkBuddy、Antigravity，可在项目页关闭）。导入与管理连接支持多选目录合并，项目内可按时间合看已启用外部工具的近期动态，随时逐项暂停、按标题或 ID 搜索全部历史、从「已忽略」恢复，或一键建待办、关联已有任务（大项目超过 50 项时提供任务搜索）并附加文件凭据。
- **灵感便签**：全局看板与右侧看板支持点击灯泡或按 `I` 打开灵感便签，回车即存、可置顶/完成或一键转为任务（原文填入任务备注）。支持跨窗口并发编辑冲突对比、已删除便签另存新草稿、按清单版本批量清理已完成项，以及原位二次确认删除（不再弹出浏览器原生 `confirm` 弹窗）。
- **项目概览、历史与重置预览**：全局看板默认进入任务列并记住上次视图；项目卡和项目概览集中显示进展、DSH 实际研判结果与待处理原因；维护页支持「重置自动任务并重扫」前预览将重建的任务，并可浏览与恢复最近的本机恢复点。
- **独立演示页与 OpenMotion 产品片重制**：新增 `npm run build:demo` 与基于 OpenMotion（Hyperframes + GSAP）原生重制的 64 秒双语动态产品演示（突出初次打开自动研判上板、看板内知情审批、自动刷新落位、人工验收与多工具项目整合，配 120 BPM 卡点配乐、可选中英字幕与 8 章节键盘导航），彻底清理旧版 `super-kanban-launch.mp4` 预告片。

### 改进

- **架构与模块化拆分**：将前端拆分为 22 个职责清晰的子模块（经零依赖 `scripts/build-client.mjs` 装配为 `client.js`），将服务端核心拆出 `sse.mjs`、`ai-route.mjs`、`continue-prompt.mjs`、`task-merge.mjs`、`local-source-commands.mjs`、`scan-task-index.mjs`、`board-response.mjs`、`ideas.mjs`、`source-records.mjs` 等独立模块，保持零第三方运行时依赖。
- **续做草稿与搜索体验**：续做草稿按用途与放入位置组织；AI 润色先预览再采纳并支持撤销，超限或设置变更时自动中止并保留原稿。搜索支持任务 ID 与子任务并按快照复用搜索文本；空状态支持保留当前搜索与项目直达另一时间范围。
- **扫描调度与 AI 研判引擎**：扫描使用任务索引加速会话归属查询，保留当前轮次 AI 跳过结论；手动重判按实际读取轮次更新，同名 DSH 待办与手动记录优先于 AI 推断；输出截断时在单次预算内用精简格式重试并保留引文原字；AI 引文自动纠错编号；按每次尝试累计实际报告的 token；派发上下文仅选择一次且最多保留三张相关卡；设置首屏收敛常用项并按需展开额度、扫描范围与入口样式。
- **无障碍、窄屏布局与响应式加固**：窄屏项目视图不再隐藏视图切换器；看板增加 `overscroll-behavior-x: contain` 与中宽自适应列宽；审批提醒条消除嵌套按钮、弹窗统一使用 `React.useId()` 关联标签与 `inert` 隔离双模态；补齐 `prefers-reduced-motion`、`@media (hover: none)`、`@media (pointer: coarse)` 与 `forced-colors` 适配，并优化低对比度文本与英文翻译细节。
- **工程质量门禁**：加固 `validate.mjs`、`check-docs.mjs`、`check-version.mjs`、`check-privacy.mjs`、`build-client.mjs` 与 `build-market-index.mjs --check`，覆盖全部 25 个服务端模块、同文件锚点、双语文档互链与 `docs/index.html` 防版本硬编码检查。

### 修复

- **首次使用与筛选**：空看板集中提供扫描、手动建卡和连接本地工具。取消、失败或尚有会话待研判时，界面会显示对应状态。标签下拉列出所有可用标签，并随「含归档」选项更新。
- **模型切换与会话来源**：切换模型后，旧模型尚未应用的结果留待下一次扫描重新研判。用量统计合并流式响应和结束时返回的计数。暂停或断开本地工具后，在途刷新不能写回看板。Codex 优先按对话活动时间排序并过滤可识别的后台审查和子代理；Claude Code 补齐跨读取边界的日志行并优先采用显式标题。
- **iOS Safari**：悬浮待验收卡片恢复随内容定高。感谢 FuLuTang 的贡献。[PR #24](https://github.com/topmindspace/dsh-super-kanban/pull/24)
- **安全与数据一致性**：`POST /command` 与 `POST /backup` 强制校验 `application/json`；手动任务 ID 扩展为 16 位十六进制并判重；`task.delete` 级联清理反向任务关系并在 `task.restore` 时无损还原；`validateRelationGraph` 严格拦截未知关系类型、自引用、悬空目标与环路；`task.move`、抽屉置顶/归档/删除/解锁/子任务操作与关系编辑补齐修订冲突检查（`expectedUpdatedAt` / 409）。
- **并发与边界竞态**：修复 `TaskDrawer` 首次挂载 `initialEditing` 被误清空、304 条件响应弹回乐观拖拽、`LocalSourcesDialog` 扫描读取旧筛选闭包、SSE 切回可见未重建关闭连接、`openResource` 未拦截 `..` 路径穿越等问题；备份预览切换文件或并发变更时强制清除旧确认并刷新预览；会话轮次「标记已查看」与整卡人工验收相互隔离，未完成子任务阻断提前验收；快聊按用户语言回答并按原语言润色，附带任务参考作为独立内容块发送。
- **Summary (EN)**: Added multi-tool project previews (Codex, OpenCode, and experimental Claude Code / WorkBuddy / Antigravity adapters), the cross-window conflict-safe idea pad with in-place delete confirmation, workspace scan summaries, backup preview diffs, and the standalone demo builder (`npm run build:demo`). Modularized both client (`client/`) and server (`server/`) without adding runtime dependencies, hardened JSON content-type checks, optimistic locking, relation graph validation, cascade delete/restore, accessibility, narrow-screen layouts, and CI/doc/market-index gates, and removed the legacy launch trailer. A bilingual empty board guides first use, and the tag picker includes all available tags. Model changes discard stale scan results, paused or disconnected sources cannot write back, and iOS Safari floating review cards now size to their content.

## [0.11.1] - 2026-11-26

### 修复与改进

- 取消扫描或重启后，增量扫描会继续更新已读取但尚未应用的近期会话。补齐已有 AI 结论的会话在预算不足或失败冷却结束后的增量研判重试。
- 会话目录读取不全时保留已有索引，异常投影、重复会话和过大的日志各自处理。无法读取的主状态文件及新版看板数据保持只读，避免启动或退出时覆盖。
- 看板首次加载超时可重试，实时连接不可用时继续轮询。顶部显示取消进度、首次和全量扫描结论、空结果及失败状态，可按原范围重试。
- 全局看板在 700px 以下切换为单列。安装和卸载脚本原子更新 profile 清单，避免写入中断造成损坏。
- Incremental scans resume pending card updates after cancellation or restart and retry eligible AI work. Discovery retains the existing index when directories are unavailable, and unreadable or newer board files are protected from overwrite. The board now recovers from stalled state requests and shows scan outcomes and retry actions in place.

## [0.11.0] - 2026-11-26

### 新增

- **看板内知情审批**：支持在全局看板、右侧看板、任务详情抽屉、悬浮看板与悬浮入口直接处理 DSH 会话的待审批请求，不再必须「点卡片 → 打开会话 → 在会话中审批」：
  - **工具权限审批**：通过 DSH 原生 `useSessionStatus` 交互载体直接「允许一次」或「拒绝」，并新增 Host 侧只读接口 `GET /super-kanban/api/session/:id/tool-call`（内存实时 `tool/call` LRU 缓存优先、日志回退）展示待执行的完整命令、工作目录、工具说明、越权理由与高权限级别警示（如 `require_escalated` / `danger-full-access`），支持命令复制与详情未命中时「重试读取」，杜绝盲批；
  - **方案审阅与应用授权**：支持在看板内展开完整 Markdown 方案正文后一键「批准方案」，并支持 CUA 应用/系统授权（保持最小权限「允许」为主按钮，「始终允许」为次级选项并附风险提示）；普通提问展示问题摘要并保留一键「打开会话」；
  - **全形态触达与连续审核**：全局/右侧看板顶部实时提醒条、「待处理」视图与悬浮面板未建卡活跃会话置顶区块、任务卡底部「审批」按钮与右键菜单「处理待审批请求」、悬浮入口各样式（角标/胶囊/状态条）及上方后台待审批提醒卡，支持轻量审批队列弹窗按 `1 / N` 连续审核（`Esc` 仅关闭弹窗不误拒，提交后即时锁定防重并自动归还焦点），并在旧版 DSH 上自动平滑降级为「打开会话」。
- **In-board informed approvals**: handle DSH pending approvals, plan reviews, and application authorization prompts directly across the full-page board, sidebar, task drawer, floating board, and floating launcher without switching away to the session. A new read-only owner-authenticated host endpoint `GET /super-kanban/api/session/:id/tool-call` (backed by a bounded pre-clipped live `tool/call` cache with session-log fallback) surfaces the exact command, working directory, justification, and elevated sandbox warnings with retry support before deciding, keeping least-privilege Allow as the primary action and graceful fallback on older DSH versions.

### 修复与改进

- 修复深色主题下看板内原生下拉展开后选项列表被画成白底、选项文字难以辨认的问题：选项浮层由 UA 以白色底座绘制，再叠加 select 自身的 `background-color`，此前 `transparent` 与半透明的悬停底色会把整个列表冲成白色。现在下拉展开时改用不透明的 `--sk-surface` 底色，并将 `.sk-select` 与筛选栏下拉的悬停背景改为基于 `--sk-surface` 混合的不透明等价色，兼顾不支持 `:open` 伪类的旧版浏览器内核，并补齐自动化 CSS 回归测试。
- 全面代码与体验加固：实时 `tool/call` 缓存改为写入前即刻裁剪并兼容 `workdir`/`working_directory` 与不可序列化对象兜底，避免大文件写入参数占用内存；修复悬浮面板展开时底部状态提示重复渲染问题；增强弹窗关闭焦点兜底归还、浅深色警示文本对比度与窄右侧栏审批条排版；修正多处英文翻译空格与按钮文案歧义。
- Fixed white option lists when a native `<select>` opens in dark themes (opaque `--sk-surface` on `:open` plus opaque hover surface blends for older engines without `:open`), clipped live `tool/call` payloads before caching, fixed duplicate floating status banners when the floating panel is open, improved dialog focus restoration and warning contrast, and polished English copy and tests.

感谢 [@cinvymoe](https://github.com/cinvymoe) 深入定位并修复深色主题原生下拉白底问题（[#20](https://github.com/topmindspace/dsh-super-kanban/issues/20)、[#21](https://github.com/topmindspace/dsh-super-kanban/pull/21)），以及 [@FantDing](https://github.com/FantDing) 提出看板审批功能建议（[#22](https://github.com/topmindspace/dsh-super-kanban/issues/22)）。

## [0.10.8] - 2026-11-24

### 修复与改进

- 修复在 DeepSeek Harness `v0.2.3-alpha.2` 及更高桌面版本中打开看板时报 `看板加载失败 · unauthorized` 的问题：路由显式声明 `auth: "required"` 并优先校验 `WebServer` 传入的 `owner` `PeerScope`（非 `owner` 或已中止连接严格拦截且绝不回退），同时在旧版 DSH（`0.2.1-rc.5`–`0.2.2-rc.5`）无缝回退 `connection.admit(req)`，并在认证错误响应中附带双语可读提示与 `Cache-Control: no-store` 安全响应头。
- 修复英文界面下任务详情「重新研判」遇到并发冲突（`busy`）时未能识别结构化错误码的问题，并修正两处英文翻译重复词条。
- 改进无障碍与视觉细节：任务详情子任务删除按钮在键盘聚焦与触控设备上保持可见，减弱动态效果（`prefers-reduced-motion`）扩展覆盖悬浮看板、快聊浮层与会话页头，统一看板输入框焦点样式与深色模式原生下拉选项对比度，并为 GitHub Pages 落地页补齐截图固有尺寸与跳过导航链接。
- 补齐 `scripts/validate.mjs` 对全部服务端模块、语言包、插件详情文档与测试套件的强校验，同步更新架构、接口契约与排障文档。
- Fixed `unauthorized` board load failures on DeepSeek Harness `v0.2.3-alpha.2+` desktop by validating the `WebServer`-supplied `owner` `PeerScope` directly (while preserving `connection.admit(req)` fallback for DSH `< 0.2.3` and localized `no-store` error messages), fixed `task.analyze` busy error handling in English UI, improved keyboard focus/reduced-motion/dark-select/landing-page accessibility, and aligned repository validation and troubleshooting docs.

感谢 [@huangbaba1992](https://github.com/huangbaba1992) 反馈 DSH `v0.2.3-alpha.2` 认证兼容问题（[#19](https://github.com/topmindspace/dsh-super-kanban/issues/19)）。

## [0.10.7] - 2026-11-23

### 修复与改进

- 多会话任务的陈旧待处理自动收敛现会检查全部关联会话（含辅助会话）的实时活跃态并取最新活跃时间，辅助会话仍在运行时不会误将旧卡移出待处理。
- 维护页「重置自动任务并重扫」的默认天数在设置变更后自动跟随最新的活跃周期（二次确认期间保持已选天数不变）。
- 同步更新日常使用文档与接口契约（默认 7 天活跃周期、`completionBasis: "history_completed"` 与批量确认/重置重扫说明）。
- Hardened stale-review cleanup for multi-session cards so active supporting sessions are respected, synced the Maintenance reset window with updated settings, and aligned workflow/contract documentation.

## [0.10.6] - 2026-11-23

### 修复

- 首次扫描与历史回填不再把多日沉寂的旧会话堆满「待处理」与「待验收」。全新安装的默认活跃周期缩短为 7 天（设置补充 3 天档位，已有用户的活跃周期保留不变）；扩大周期或全量扫描纳入超过 7 天无活动的旧会话时，正常结束且由 AI 判定已完成的会话归入「已完成」（`history_completed`），其余沉寂旧会话归入「待办」并清空 `review` / `interrupted` / `waiting_user` 提醒；旧会话若产生新轮次则立即恢复活跃。升级后的扫描会自动清理存量未编辑自动卡上的陈旧待处理提示，不改动人工编辑、置顶、锁定或带验收条件的卡片。
- 插件自己的后台维护会话不再变成任务卡。dsh-mnemon 的空闲审查从 v0.5.48 起改为独立顶层会话（`origin` 为 `main`、`delegationDepth` 为 0），看板原先只按「不是子代理」过滤，于是每次维护都会长出一张 `Mnemon · Idle review` 卡，AI 还会把审查里读到的检查点当成真实任务、在旁边建出重复卡。现在会话解析识别插件写在委托提示开头的标记（`[dsh-mnemon:delegated review]`），这类会话既不建卡也不参与证据归集；标记只认首个助手回复之前出现的，因此你在对话里引用同样的文字不会被误判。
- 已经建出来的维护卡在下次扫描时自动收尾：没有动过的删除（写入 `recovery`，可用「恢复」撤销），你改过状态或锁定过字段的只归档、不删。

### 改进

- 扫描进度在 AI 研判阶段实时显示当日预算用量（`AI 研判 N/M（今日预算 U/L）`），扫描过程对预算消耗更透明。
- 「待处理」视图在存在多项待确认卡片时提供「批量整理」入口，「列表」视图新增「仅显示待确认」快捷筛选与一键「确认完成」批量操作（`task.batch` 支持 `accept: true`）。
- 「维护 → 扫描与存储」新增「重置自动任务并重扫」（`board.reset`），可选择 3 / 7 / 14 / 30 天等窗口清空自动卡片并重扫，自动保存恢复点并保留手动任务、自建项目、忽略清单与当日 AI 预算。
- Historical backfill no longer floods Needs attention with stale review cards: fresh installs now default to a 7-day activity window (with a 3-day option), sessions inactive for over 7 days settle out of review/interrupted/waiting_user attention (AI-completed historical sessions settle as done, others as backlog, and upgrade scans clean up legacy untouched auto cards), AI scan progress displays live daily budget usage, list view adds an awaiting-review filter and bulk confirm-done action, and Maintenance adds a safe reset-auto-tasks-and-rescan action.
- A plugin's own background maintenance session no longer becomes a task card. Since dsh-mnemon v0.5.48 its idle review runs as an ordinary top-level session, so the board's "not a subagent" filter no longer recognised it and added a card per pass. Cards built that way are retired on the next scan.

感谢 [@huangbaba1992](https://github.com/huangbaba1992) 详细反馈首次扫描历史回填问题（[#18](https://github.com/topmindspace/dsh-super-kanban/issues/18)）。

## [0.10.5] - 2026-11-17

- 看板显示分阶段扫描进度，首次或全量扫描后可直接进入列表整理。
- 列表支持批量改状态、归档、恢复和筛选已有闲聊卡片。纯寒暄会话跳过自动建卡，有实质回复、图片或工作记录的会话仍会处理。
- 任务详情可按任务、会话和工作区搜索合并来源。其他来源会话的证据和产出随任务归集，后续扫描继续更新同一张卡。
- 产出页支持按文件扩展名筛选，也可查看无扩展名的文件。
- See scan progress, organize tasks in bulk, merge related sessions into one task, and filter artifacts by file extension. Automatic task creation skips small talk and keeps sessions with work signals.

## [0.10.4] - 2026-11-17

- 插件管理页和市场介绍跟随 DSH 切换中英文，npm 简介同时提供两种语言。
- 切换语言后立即刷新看板数据和本轮扫描提示，避免旧请求覆盖新语言的内容。
- Plugin introductions follow the DSH language, with a bilingual npm summary.
- Switching languages refreshes board data and current scan messages and discards stale responses.

## [0.10.3] - 2026-11-17

### 改进

- 更新 DSH 插件管理页和市场的 Super Kanban 图标。新版以蓝绿三列卡片呈现看板，适配浅色和深色主题。

## [0.10.2] - 2026-11-15

### 新增

- 英文界面和共享文案目录。界面跟随 DSH 语言：中文，或尚未选择语言时，服务端生成的说明和标签仍为中文；明确选择英文或其他语言时使用英文。可选的本机旧文案投影只用于显示和续做草稿，不改已保存的任务、证据、路径和标识符。

### 改进

- CI 在 Windows 上用 Node.js 22.19 和 24 运行离线检查（测试、仓库校验、隐私、文档、版本和打包演练）。这不表示 Windows 桌面界面已经逐一验证。

### 修复

- 自动任务标题跟随来源会话的最新标题：解析时优先采用日志里的 `session/title` 事件，投影缓存中的早期占位（「会话 + id 后六位」）只作兜底；扫描在会话改名后刷新尚未被用户改过的自动任务标题，导出和任务卡同步更新。用户编辑过的标题、手动任务的标题，以及多会话任务上非主会话的改名，都不会覆盖任务标题。升级后首次增量扫描会重新解析一次旧缓存，不必等会话文件再变化或做全量扫描。

感谢 [@mufanmu](https://github.com/mufanmu) 定位标题问题，[@tangyixiao](https://github.com/tangyixiao) 补上 Windows 离线 CI，[@evgyur](https://github.com/evgyur) 贡献英文界面。

## [0.10.1] - 2026-11-13

### 新增

- 悬浮入口上方新增待审批卡片条。会话一轮结束（`turn/end`）后，任务卡立刻钉在入口上方，不依赖扫描是否开启或正忙；点卡片本体直接回到对应会话，悬停出现的绿色对号才通过 `task.accept` 把它确认到「已完成」。不点就一直保留，刷新或重启后仍在。卡片左侧是工作区首字的彩色圆标（按工作区 id 固定取色，超出后循环），右侧是会话标题（取侧栏展示标题，缺失时回退任务标题），下面一行是工作区/目录名和相对时间；标题放不下时悬停横向滚动，两侧淡出。正在运行、等待回答、或用户当前打开的那条会话会先收起，切走或闲下来再回来，直到点对号；当前会话的卡收起后，入口上方保留一颗悬浮对号，在会话里也能直接完成验收。默认显示三张，其余折叠为「还有 N 项」，展开悬浮面板时整条让位。

### 改进

- 扫描按会话记录已处理到的 `turn/end` 序号（`state.reviewSeen`，上限 500 个会话）：安装时只播种账本，历史会话不会一次性堆满待审批条，此后每个新轮次只弹一次。验收、手动改状态、拖到完成或忽略来源会话都会清空 `review`。

### 修复

- 实时 `turn/end` 尚未带上序号（`review.seq` 为 0）时，若用户先点对号验收，结算扫描只会补记账本，不会把同一轮再钉回待审批条；若在扫描前同一会话又结束了新轮次，仍会钉一张新卡。尚未看到该轮的提前扫描（日志还停在更早的序号）不会把清除标记吃掉。
- 忽略来源会话时把该轮记入 `reviewSeen`，取消忽略后再扫描不会把已清除的卡片重新挂上。
- 待审批卡片只在它自己的会话正在运行或等待回答时收起；同一任务上其他关联会话的活动不再把它藏起来，条上的对号也仍可点。

感谢 [@mufanmu](https://github.com/mufanmu) 贡献待审批卡片条。

## [0.10.0] - 2026-11-13

### 新增

- 悬浮入口默认在会话界面常驻。可以拖动调整位置，右键菜单可展开悬浮看板、切换到其他形态、打开快聊或隐藏入口，隐藏后可撤销。
- 悬浮看板的面板更大，可放大和固定。面板包含待验收、待处理、运行中和最近四个类别，支持搜索，底部可随手记一条待办。
- 快聊新增写提示词、解释、总结和润色模式。回答按 Markdown 显示，可放入当前会话的输入框、存为任务或重新生成。任务详情可「就此任务快聊」，把任务摘要作为参考资料。
- 快聊可从悬浮看板、悬浮入口菜单和会话页头菜单打开。记录在当前窗口内保留，刷新窗口或开始新对话时清空。

### 改进

- 全局、右侧和悬浮三种形态同一时刻只显示一种。打开悬浮看板会回到会话并关闭右侧的看板标签页，打开全局或右侧看板会收起悬浮面板。全局或右侧看板显示时，悬浮入口暂时让位。
- 会话页头入口改为图标加菜单，看板工具栏用三个图标切换形态。设置分为三组，「显示与入口」排在最前。
- 卡片、列表和任务详情用「工作区 › 项目」显示任务归属。「项目」页说明工作区、自建项目、任务和会话的关系。
- 快聊用 Enter 发送，Shift + Enter 换行。单次回答限时 60 秒，输出上限提高到 2,000 tokens。重新生成成功后才替换原回答。
- 浮层和快聊使用与看板一致的细滚动条，输入框不再出现双重焦点框。
- 更新 README 封面、悬浮看板和快聊截图，文档补充核心概念、三种形态和快聊工作流。

### 修复

- Windows 上产物、写入重叠和研判摘要里的相对路径统一使用 `/`。
- 浮层渲染出错时静默退出，不再出现覆盖整个窗口的错误页。
- 输入法组词时按 Enter 不再触发发送或提交。
- 快聊回答过程中点「新对话」不会再把中断的回答写回记录；重试成功后清空已发送的输入。
- DSH 收起右侧栏后，悬浮入口会重新出现。

## [0.9.0] - 2026-11-12

### 新增

- 会话页头和看板工具栏可切换全局、右侧和悬浮三种形态。常驻悬浮入口可选择左右位置、圆形角标／胶囊／状态条、摘要类别和空闲隐藏。新待验收任务到达时，入口给出轻提示。
- 悬浮摘要集中显示待验收、待处理和运行中的任务。可以查看交付物、打开准确的来源会话、就地确认验收，或编辑草稿继续工作。多条待审批或待回答会话各有独立入口。
- 项目视图自动显示工作区项目，并支持跨工作区的自建项目。每个项目可直接打开看板、日程和时间线。时间线按本地日期汇总任务变更、会话证据和交付，并合并重复来源。

### 改进

- 近期视图和增量扫描共用滚动活跃周期，默认 30 天。旧任务保留在历史视图，手动、置顶、运行中、待会话交互和未完成的排期任务继续可见。会话产生新活动后自动回到范围内，也可按需扫描全部历史。
- AI 研判保留已关联任务作为上下文，其他候选按同工作区的会话活动时间优先，减少陈旧任务干扰。全局、右侧和悬浮形态共用刷新连接，修改后同步刷新并丢弃过期响应。
- 补齐日常工作流、升级路径、扫描与验收说明，并同步中英文 README、插件市场页面和接口契约。

## [0.8.0] - 2026-11-11

### 新增

- 工具栏显示当前模型。可从工具栏、快聊或设置切换模型，也可跟随 DSH 默认。扫描、重新研判、润色和快聊共用这份选择。
- 快聊支持连续追问、逐条复制和清空问答。翻译独立处理当前原文。换模型后从新一轮开始记忆，已有回答仍可查看。

### 优化与修复

- 快聊显示实际应答的模型，停止或失败时保留草稿和已收到的回答。模型目录支持手动刷新，选择失败会在弹窗中提示。
- DSH 未设置默认模型时，扫描使用本地规则，快聊提示配置模型。已选模型不可用时保留选择并提示处理。
- 更新安装、接口、隐私和排障指南，移除过时的设置布局、重复示例和历史验收说明。

## [0.7.0] - 2026-11-11

### 新增

- 项目可跨 DSH 工作区。支持项目和任务备注、到期日、批量归属、按工作区自动归入未来任务，以及项目归档与恢复。
- 日程按到期时间整理未完成的任务。从项目卡可进入该项目的日程，任务详情可直接编辑备注和到期日。
- 快聊用 DSH 默认模型流式回答短问答或翻译，支持停止和复制。

### 优化与修复

- 全页与右栏使用 DSH 原生实时状态，提供运行提示和筛选。开启自动扫描后，会话轮次结束可提前触发增量更新。
- 保存后丢弃迟到的旧读取。跨窗口编辑时自动合并不同字段的改动，同一字段冲突时保留草稿供用户确认。
- 扫描可提前取消，迟到的研判结果遵守任务删除和会话排除设置。模型超时后释放扫描，失败请求计入当日研判预算。
- 整板恢复保留仍有效的合并撤销，并校验项目引用。恢复较早的备份会保留当日已消耗的预算。

## [0.6.1] - 2026-11-10

### 新增

- 任务卡和任务列表支持右键快捷操作。产物可复制文件名和路径，并通过 DSH 预览、用默认应用打开或在文件管理器中定位。
- 长列每页显示 30 张卡，可在列底翻页。「已完成」列支持折叠，折叠时仍显示计数并接受拖入。

### 优化与修复

- 页头收为两行，视图和筛选共用工具栏，完整扫描结果移到扫描按钮提示。
- 修复长列被撑高而无法滚动、矮窗口和窄侧栏的抽屉底栏菜单被裁切。归档成功后自动关闭详情。
- 菜单共用方向键导航和焦点恢复。修复宽屏工作区下拉被隐藏、跨会话产物预览落到错误侧栏，以及外部文本拖入看板可能触发换列的问题。

## [0.6.0] - 2026-11-10

### 新增

- **待处理**汇总同一任务下等待审批、回答或审阅的 DSH 会话，直接打开对应来源。新增列表、层级、产出和维护视图，侧栏支持当前会话范围。
- **任务概览**集中展示目标、验收条件、当前阻塞与主交付物。人工验收记录完成依据，活动与证据可按来源会话筛选。
- **续做草稿**包含验收条件、关键决策、未完成项与产物，支持放入关联会话或新会话。确认放入后记录新会话关联。
- 两个运行中的会话近期在同一 Git 工作树成功写入同一文件时提示可能同时修改。
- 增加任务依赖、显式关联与合并、问题管理、批量操作、置顶、回收站和备份恢复。

### 修复

- 保存失败时回滚内存修改，编辑与验收检查任务版本。普通轮次结束需补充完成依据，相似标题仅提示用户检查，手动子任务独立保留。
- 备份恢复校验预览的文件内容与看板版本。删除共享会话的一张卡时，其他卡继续扫描。
- 全页预览先定位产物来源会话，窄屏保留任务操作和单列看板。

## [0.5.2] - 2026-11-08

Documentation-only patch release: no runtime code changes. It publishes the
rewritten user documentation to the npm package page and keeps the repository
docs/market landing page in sync.

### Changed

- **User-first README** (Chinese and English): a 30-second overview, typical
  usage scenarios, result-first feature highlights, performance and limits, a
  user-readable version policy, a documentation map, and copy-paste
  **exact-version install examples** for the plugin market version list, npm
  (`dsh-super-kanban@0.5.2`), a Git tag (`git checkout v0.5.2`) and local
  source installs (with the `bash`/`python3` prerequisite called out).
- **Install guide**: every install path now has an exact-version example,
  positive/negative SemVer examples for the cross-minor trap, a corrected
  source-change behaviour note (client refresh vs host profile reload), and a
  stable heading anchor for the local-directory section.
- **Market landing page**: feature cards, all three install paths (including
  exact-version selection), first-run steps, two screenshots, compatibility
  line, FAQ and the data/privacy note now live on GitHub Pages as well.
- **Cross-document consistency**: release links point at tag trees (they
  survive Release pruning), the changelog maintenance notes were deduplicated,
  SECURITY's supported-version policy was aligned with the README, the MARKET
  release flow was clarified, ARCHITECTURE documents the parsed-session LRU and
  the lightweight polling signature, and CONTRIBUTING's test command was fixed.
- Repository maintenance: `main` now requires a pull request with one
  approving review in addition to the passing CI checks (maintainers can still
  bypass for release commits); GitHub Releases are pruned to the newest three
  after every release, while tags and commits are retained so historical
  version pins and changelog tag links keep working. Older changelog entries
  (0.3.0/0.4.0) link to their tag trees instead of pruned release pages.
- `check-docs` now follows GitHub's real heading-slug rules (each space becomes
  one hyphen), so multi-space anchors are validated instead of silently
  passing.

## [0.5.1] - 2026-11-08

Patch release focused on performance, editor consistency and maintenance after
the v0.5.0 release review.

### Changed

- **Faster session parsing**: the host now keeps a bounded LRU (6 entries) of
  parsed session logs, keyed by file signature plus a metadata fingerprint.
  Repeated reads from the session drawer polling, “重新研判” and todo import
  skip decompression/re-parsing, while changed files or metadata still force a
  fresh parse. Failures are never cached.
- **Lighter board polling**: the browser half now compares a compact state
  signature (task id/updatedAt/status/archived plus scan/settings/usage/stats/
  activity/workspaces) instead of stringifying the complete `/state` payload on
  every 4s/1.2s poll; large boards no longer pay the evidence-array serialization
  cost on each tick.
- **Auto-card identity is kept on no-op edits**: `task.update` only turns an
  `auto` card into `auto+edited` when a field or lock actually changed, and
  `task.move` only does so on a real column change, so duplicate-card merging
  and “untouched auto card” semantics stay consistent.
- **Safer uninstall**: the uninstall helper now removes only the plugin’s
  dependency and bundle entry from the DSH profile instead of restoring the
  whole pre-install profile backup, preserving other plugins and profile edits
  made after installation. `install.sh` still records a first-install backup,
  now documented as a snapshot only (never auto-restored).
- **Third-party privacy hint uses an official-route whitelist**
  (`deepseek-account` / `deepseek-official`); custom providers named
  `deepseek-*` now correctly show the “digest will be sent to this provider”
  notice.
- Narrow-sidebar status tabs now expose `aria-controls`/`tabpanel` wiring for
  assistive technology.
- Documentation: version examples updated to 0.5.1, the `main` branch protection
  and release flow documented, and the targeted uninstall behaviour described in
  INSTALL/CONTRIBUTING/DEVELOPMENT.

## [0.5.0] - 2026-11-08

### Added

- **AI analysis through the DSH native model service**: analysis requests now go
  through DSH's `llm` service instead of the plugin's built-in DeepSeek API
  client. Model catalogue, default model, third-party providers and credentials
  are all managed by DSH; the plugin no longer reads `.credentials.yaml` or
  hard-codes a model endpoint, and old DSH builds without the service fall back
  to the rules engine with an explicit scan message.
- **AI model selection**: new board settings `aiProvider`/`aiModel` (empty =
  follow the DSH default model, which is a live reference), an “AI 研判模型”
  block in the settings dialog with a native grouped select and a refresh
  button, and support for models configured in **DSH Settings → Models**
  (catalogue providers or custom OpenAI/Anthropic-compatible endpoints), which
  become selectable without restarting the board.
- **Model catalogue endpoint** `GET /super-kanban/api/ai/models` (flat
  `{ok, catalogAvailable, default, providers, models, failures, fetchedAt}`,
  owner-only, 30s host cache, per-provider failure isolation) and
  `task.ai.provider` for the drawer (“provider / model”; rules results now carry
  `model:""`, `provider:null`).
- **Automatic AI budget**: new `settings.aiBudgetMode` (`"auto"` default =
  min(sessions due this scan, daily remainder) or `"fixed"`); the per-scan limit
  `maxAiCallsPerScan` can now be set up to **150** (5–150, fixed mode only), the
  daily limit stays 150 budget units, and a 10-minute AI-phase wall clock plus a
  5-minute per-session failure cooldown keep long scans bounded.
- **Budget observability and continuation**: new optional scan fields
  `aiDue/aiBudget/aiAttempts/aiPending/aiDeferredReason`; scans prioritise
  never-analysed sessions, then changed, then most recently active; messages
  such as “剩余 N 个会话下次扫描继续” / “今日 AI 预算已用完（150/150）· 剩余 N 个会话明日继续”
  explain deferred work, and the settings page shows used/limit/remaining,
  tokens and the last scan.

- **Task-level AI review and re-analysis**: the drawer shows an “AI 研判 / 规则推断”
  block (engine, model, confidence, last-analysis time, one-line reason) and a
  “重新研判” action in the ⋯ menu that reruns `task.analyze` for a single card.
  “可能已过期” appears only when the source session has activity newer than the
  analysis; re-analysis reports engine/calls/tokens in a toast.
- **Persistent scan outcome** in the board header: the last-scan line keeps the
  host message (sessions processed, AI calls/tokens, “本次无 AI 调用”, budget
  fallback, cancellation, failure + retry), and the scan button reads
  “扫描（仅规则）” when AI is disabled.
- **Accessibility and keyboard support**: dialogs/drawer use `role="dialog"` +
  `aria-modal` + `aria-labelledby` with a focus trap and focus restore; cards are
  keyboard-openable with visible focus rings; icon-only buttons have
  `aria-label`s; subtask rows are real toggle + delete buttons; toasts and scan
  state are announced via `aria-live`; Esc closes the topmost layer.
- **Board and drawer usability**: backlog/archived counts in the summary (zero
  values hidden), expand-all for issues/next steps, draft edits survive
  background polls (with a quiet “后台已更新” note), the continue prompt keeps
  user edits when the target changes, search covers goal/key facts/issues/next
  steps, completed cards no longer draw the coloured progress line, archived
  cards get a “已归档” marker, and the right-sidebar workspace filter stays
  visible at every width.
- **Backend**: new test-covered modules `server/auth.mjs`, `server/http.mjs` and
  `server/titles.mjs`; the host test suite grew from 55 to 177 tests
  (`sessions`, `service`, `store-robustness`, `http`, `auth`, `titles`,
  `host-entry`, `analyzer-llm`); `server/sessions.mjs` now parses session-event
  payloads from `event.data` (lineage/cwd had silently fallen back to the
  projection cache).
- **CI/CD**: `scripts/check-docs.mjs` and `scripts/check-version.mjs` with
  `npm run check` / `check:docs` / `check:version` aggregates wired into CI and
  the release workflow; non-blocking coverage report; stricter `npm pack`
  contents assertions; Dependabot for GitHub Actions.
- Maintainer documentation for the git-ignored `dev/` and
  `internal/docs-internal/` trees, plus reproducible dev scripts.

### Changed

- **AI budget default behaviour change**: upgrading from 0.4.x switches the AI
  budget from a fixed 40 calls to “auto” (up to the daily remainder). The daily
  limit (150), the local-day rollover and the rules-engine fallback are
  unchanged; pick “固定 40 次” in settings to restore the old behaviour.
- **Analysis results record the provider**: the drawer shows provider / model
  for new analyses; `task.ai.model` is empty and `task.ai.provider` is `null`
  for rules results (the rules engine no longer copies the deprecated
  `settings.model`). Existing tasks are not rewritten and keep rendering with
  the model they show today.
- **Old clients stay compatible**: a `settings.update` whose patch contains
  only the budget keys (`maxAiCallsPerScan`/`dailyAiCallLimit`, no
  `aiBudgetMode`) is treated as `"fixed"` for that update; a legacy page saving
  its full settings form no longer silently switches an auto budget to fixed.
  Loading an old `state.json` still defaults to `"auto"`.
- `settings.model` is deprecated and no longer used for analysis; it is kept
  only for old-state / old-client compatibility and will be removed in v0.6.
- README (zh/en), SECURITY, CONTRACT, ARCHITECTURE, DESIGN, INSTALL, MARKET and
  TROUBLESHOOTING now describe the DSH-native model path, third-party data
  recipients, the new budget semantics and the 0.5 upgrade notes.
- Text limits are now a single source of truth (`TEXT_LIMITS` in
  `server/store.mjs`): title 80, goal 280, tags 4×12, subtasks 12×60,
  issues/next steps 5×160, milestones 20×120, key facts 6×60, evidence 8
  (text 200 / quote 160), artifact name 80; client forms use the same maxima so
  edits are no longer silently truncated.
- Evidence/issue/key-fact/subtask/milestone `seq` may be `null` when a citation
  cannot be resolved against the session timeline (never a misleading `#0`); the
  UI hides unresolved `#N` badges.
- “今日” AI usage and the daily budget roll over at the user’s local midnight
  instead of UTC.
- AI/rules “done” is kept as `in_progress` (with a history note) while unfinished
  manual or locked subtasks remain; locked status always wins; generated
  subtasks still auto-close on done.
- HTTP edge validation: malformed command bodies, unknown/prototype-inherited
  ops, malformed session ids and oversized bodies now return 400 instead of 500;
  routes and successful response shapes are unchanged.
- README.zh/README.en, INSTALL, CONTRACT, DESIGN, ARCHITECTURE, DEVELOPMENT,
  TROUBLESHOOTING and the market landing page were re-checked against the code
  (export filenames, `/ping`, `/session` limits, `TEXT_LIMITS`, nullable `seq`,
  trust rule, local-day budget, the real re-analysis path, and an explicit
  roadmap for features that are not available yet). `docs/screenshots/*.png`
  were regenerated from the synthetic demo dataset and pass the demo privacy
  audit (no forbidden strings in visible text).

### Fixed

- The budget-exhausted scan message no longer reports pre-scan “used/limit”
  numbers (it could show e.g. 23/24 while the scan had actually used 24/24);
  all counters in the scan message are now post-scan.
- A failed analysis no longer leaves the session to be retried on every scan:
  failures write `llmError`/`aiErrorAt` and honour the 5-minute cooldown, while
  a cancelled scan no longer records a failure.
- `task.analyze` now counts analyses that decide “no card needed” (ignore/empty)
  against the budget and reports the consumption honestly.
- The “budget used up” flag is now set for mixed success/failure batches too, so
  the scan message no longer silently omits that the budget ran out.
- Clicking “锁定字段” in the task drawer no longer throws (`EDITABLE_FIELDS` was
  referenced but never defined).
- Scan finalization can no longer leave the scan mutex locked (and emit an
  unhandled rejection) when the host logger or persistence throws.
- Corrupt/partially written session logs no longer force a full re-parse on
  every scan; unchanged sessions are not re-parsed just because AI is enabled
  without credentials.
- Single-task “AI 润色” reports failure honestly instead of claiming success when
  AI is disabled/unavailable.
- Background polling no longer discards unsaved drawer edits or continue-prompt
  edits.
- Search matches goal text again (it previously compared against
  `[object Object]`).
- SSE clients that half-close are dropped (plus a client cap), request bodies
  have byte/time limits, and store loading sanitizes hostile-but-valid JSON;
  backup retention also prunes `.migrate-failed` files.
- Duplicate-title merge helpers were consolidated (a duplicate `dedupeByText`
  definition silently overrode the first).
- Privacy scanner no longer flags long kebab-case `sk-*` UI ids as API keys.
- `scripts/release.mjs` regenerates the market index before running checks.
- The new-task dialog no longer claims sessions can be linked from the drawer
  (relinking is a documented roadmap item).
- **AI commands and scans are now mutually exclusive**: `task.analyze` and
  `task.polishPrompt` share one in-process mutex with scans, so a long
  re-analysis can no longer race an automatic scan, overwrite the shared
  analyzer budget or skew daily usage; concurrent explicit commands return 409
  with a specific message, and auto scans simply defer to the next tick.
- **“重新研判” re-judges exactly one session**: it now targets the card's
  `primarySessionId` (falling back to the first linked session), consuming at
  most one budget unit; previously a multi-session/relinked card ran up to 12
  analyses and kept only the last result. A broken source log now returns
  `400 session-parse-failed` instead of silently producing a rules result.
- SSE clients that stop reading are dropped on backpressure (1MB buffer or a
  failed write) instead of growing the host buffer without bound.
- The legacy-client budget inference is now limited to budget-only patches
  (see “Changed”); unrelated saves from an old page keep the current mode.
- Token accounting falls back to input+output+cache tokens when a provider
  omits `totalTokens`.
- Host logs no longer print the DSH home path or task titles; merge/build logs
  use ids and the ready line only reports counts.
- The bundle patch no longer carries an unused `config:` block (settings live in
  the board state), and the validator now requires `server/native-llm.mjs` in
  the shipped server files; CI's `npm pack` assertions also cover it.
- README.md/README.en.md were rewritten to a ~110-line user-first quick start
  (install → first steps → features → model/privacy → FAQ), and public docs
  were corrected after a pre-release accuracy/privacy review (third-party data
  recipients, polling vs SSE, `/session` status enum, workspace source enum,
  release flow, settings order and version examples).

### Security

- **Third-party model disclosure**: the compressed session digest (≤1.5KB per
  session, including session excerpts) is sent to the model provider selected
  through DSH; explicitly choosing a third-party provider sends it to that
  provider. The settings dialog, README and SECURITY document this, and the
  previous “nothing is sent to third-party servers” wording has been removed.
- **Credential handling moved to DSH**: the plugin no longer reads or parses
  `.credentials.yaml`, no longer holds a DeepSeek token and no longer
  hard-codes an API endpoint; requests go through DSH's native model service
  and its credentials seam, so the plugin never sees provider credentials.
- **No session-log upload**: analysis requests do not pass a `sessionId`, so
  DSH's official session-log extension is not attached to model requests.

## [0.4.1] - 2026-11-05

Documentation-only patch release: the plugin code is unchanged from 0.4.0.

### Added

- **Upgrade guide**: how to update an installed plugin, how to verify the
  installed version, the SemVer-range pitfall (`^0.3.0` never resolves 0.4.x;
  cross-minor upgrades need an exact version or a reinstall), and how to roll
  back.
- **Troubleshooting guide** (`docs/TROUBLESHOOTING.md`): stale UI after an
  update, missing entry point, blank board, 401/403, scanning and AI issues,
  artifact previews, sidebar widths, uninstall/data retention and diagnostics.
- **Absolute README asset and document links**, so screenshots, the demo GIF
  and docs links render correctly on the npm package page as well as GitHub.

### Changed

- README (Chinese and English), INSTALL, MARKET, DESIGN, ARCHITECTURE,
  DEVELOPMENT and CONTRACT were re-checked against the 0.4 UI and updated where
  they still described earlier behaviour (toolbar actions, accent marks, board
  status markers).

## [0.4.0] - 2026-11-05

UI refinement release: put the frequently used toolbar actions back on the
toolbar and bring back restrained emphasis and status marks without returning
to the earlier visual clutter.

### Added

- **Toolbar actions are visible**: Settings and "open in right sidebar" are
  now persistent icon buttons in the board header and the compact right-panel
  header. The overflow menu keeps only **Export JSON**.
- **Restrained emphasis and status marks**: cards show a small status dot and a
  state-tinted progress line (backlog neutral, in progress brand, blocked
  amber, done green), colored priority text (P0 error, P1 amber), issue count,
  artifact count, subtask progress and a low-key AI/rules marker. Column
  headers and the summary line carry matching status dots.
- **Task drawer depth**: colored status/priority text, type icons for key
  facts, severity-colored issues, and a brand-colored session link, while the
  primary button and DSH typography stay neutral.
- **English README** (`README.en.md`) alongside the Chinese README.

### Changed

- Color is now limited to dots, thin progress lines, small icons and short
  labels; there are no colored blocks, gradients or glow effects. Light and
  dark themes, the full board, the compact sidebar and narrow windows were all
  checked against the DSH type scale and spacing.

## [0.3.0] - 2026-11-05

First public release. Super Kanban turns the sessions of a DeepSeek Harness
workspace into a maintainable task board.

### Added

- **Automatic task analysis**: sessions are scanned on a schedule and turned
  into tasks with goal, status, progress, priority, issues, next steps,
  milestones and traceable evidence.
- **Two analysis engines**: a zero-dependency rules engine that always works
  offline, and an optional LLM engine that reuses the local DSH account quota
  and degrades to rules when disabled, over budget or offline.
- **Task detail drawer**: key facts first, editable status, subtasks, issues /
  next steps, session context, artifacts and evidence with a direct jump back
  to the source session.
- **Session hand-off**: one-click "continue this task" prompt built locally
  from the task context (no model call), inserted into the original session or
  a new session in the same workspace.
- **Subtask, artifact and goal tracking**: deterministic extraction from todo
  snapshots, write/edit tool calls and presented deliverables, plus DSH session
  goals when available.
- **Dual presentation**: a full-page board panel and a compact right-sidebar
  panel, with configurable entry visibility and a shortcut from the session
  header.
- **Manual task management**: create, edit, drag between columns, archive,
  delete, relink sessions, lock fields so analysis never overwrites them.
- **Local-first storage**: board state under the DSH home storage directory,
  atomic writes, corrupt-file recovery and version migration.
- **DSH-native visual language**: monochrome-first styling, a restrained type
  scale, hairline borders and DSH design tokens for light and dark themes.

### Changed

- Analysis output and storage are budgeted: compact session digests, incremental
  gating, per-scan and daily AI call limits, and capped evidence, key facts,
  subtasks, artifacts and history.
- Evidence and task payloads are trimmed for density; the board and drawer
  prioritise "what matters now" over raw transcript dumps.

### Security

- The plugin runs locally inside DSH, reads session storage read-only, serves
  its HTTP API to the authenticated owner only, and sends nothing to third
  parties. When the LLM engine is enabled it calls the DeepSeek inference API
  with the local DSH account token; tokens are never logged or persisted by the
  plugin. See [SECURITY.md](./SECURITY.md). *(Historical v0.3.0 note; since
  v0.5.0 model requests go through the DSH native model service — see the
  current SECURITY.md.)*

[Unreleased]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.14.2...HEAD
[0.14.2]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.13.3...v0.14.2
[0.13.3]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.13.2...v0.13.3
[0.13.2]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.13.1...v0.13.2
[0.13.1]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.13.0...v0.13.1
[0.13.0]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.12.11...v0.13.0
[0.12.11]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.12.10...v0.12.11
[0.12.10]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.12.9...v0.12.10
[0.12.9]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.12.8...v0.12.9
[0.12.8]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.12.7...v0.12.8
[0.12.7]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.12.5...v0.12.7
[0.12.5]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.12.4...v0.12.5
[0.12.4]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.12.3...v0.12.4
[0.12.3]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.12.2...v0.12.3
[0.12.2]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.12.1...v0.12.2
[0.12.1]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.12.0...v0.12.1
[0.12.0]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.11.1...v0.12.0
[0.11.1]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.11.0...v0.11.1
[0.11.0]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.10.8...v0.11.0
[0.10.8]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.10.7...v0.10.8
[0.10.7]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.10.6...v0.10.7
[0.10.6]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.10.5...v0.10.6
[0.10.5]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.10.4...v0.10.5
[0.10.4]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.10.3...v0.10.4
[0.10.3]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.10.2...v0.10.3
[0.10.2]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.10.1...v0.10.2
[0.10.1]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.10.0...v0.10.1
[0.10.0]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/topmindspace/dsh-super-kanban/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/topmindspace/dsh-super-kanban/tree/v0.8.0
[0.7.0]: https://github.com/topmindspace/dsh-super-kanban/tree/v0.7.0
[0.6.1]: https://github.com/topmindspace/dsh-super-kanban/tree/v0.6.1
[0.6.0]: https://github.com/topmindspace/dsh-super-kanban/tree/v0.6.0
[0.5.2]: https://github.com/topmindspace/dsh-super-kanban/tree/v0.5.2
[0.5.1]: https://github.com/topmindspace/dsh-super-kanban/tree/v0.5.1
[0.3.0]: https://github.com/topmindspace/dsh-super-kanban/tree/v0.3.0
[0.4.0]: https://github.com/topmindspace/dsh-super-kanban/tree/v0.4.0
[0.4.1]: https://github.com/topmindspace/dsh-super-kanban/tree/v0.4.1
[0.5.0]: https://github.com/topmindspace/dsh-super-kanban/tree/v0.5.0
