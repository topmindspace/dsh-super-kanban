# 后台作业回执（DSH 开发预览）

训练、仿真等后台作业可能在会话结束后继续运行。任务详情可以按需显示本地工具报告的状态。**检查通过仍由你决定是否验收任务。** 看板不派发、不重试，也不处理作业审批。

这个入口默认关闭。需要本地工具按下方格式导出文件。这里提供的是 [#37](https://github.com/topmindspace/dsh-super-kanban/issues/37) 的通用对接约定，未包含 Quest 适配器。MiniMax Code 不读取这份文件。

## 怎样使用

1. 在「看板设置 → 任务更新方式 → 后台作业」勾选「在任务详情显示作业回执」，保存设置。
2. 打开一张已关联 DSH 主会话的任务卡，在右上角「更多任务操作」选择「复制作业关联信息」。把这段 JSON 交给可信的本地工具。它包含任务 ID、建卡时间和主会话 ID，请勿公开粘贴。
3. 工具导出后重新打开任务详情。仅匹配的卡片显示「后台作业」。核对节点、运行 ID 和更新时间，点「刷新回执」可重新读取。看板不轮询作业，也不会用会话是否结束来推断结果。

看不到区块时，先查导出文件、任务关联和主会话。任务被替换、主会话变更或同一会话拆出另一张卡时，需要重新核对关联信息。显示「未知」时，请回到作业工具核实本次运行。

## 导出工具如何对接

在 **DSH 服务所在设备** 的看板数据目录内生成一个 `job-receipts.json`。默认位置为 `~/.dsh/storages/super-kanban/job-receipts.json`。自定义 `DSH_HOME` 时使用对应目录。只写这个文件，不修改看板的 `state.json`，无需读取其他任务或会话。

以下是**虚构示例**。前三个关联字段须替换为这张卡复制出的值。节点 `train` 已重跑。尽管旧的 `r1` 更晚报告通过，抽屉仍显示 `r2` 运行中。

```json
{
  "version": 1,
  "jobs": [
    {
      "taskId": "example-card",
      "taskCreatedAt": "2026-02-01T10:00:00.000Z",
      "sessionId": "example-session",
      "nodeId": "train",
      "runId": "r2",
      "updatedAt": "2026-02-01T12:00:00.000Z",
      "receipts": [
        { "runId": "r2", "status": "running", "updatedAt": "2026-02-01T12:01:00.000Z" },
        { "runId": "r1", "status": "passed", "updatedAt": "2026-02-01T12:02:00.000Z" }
      ]
    }
  ]
}
```

| 字段 | 约定 |
| --- | --- |
| `taskId`、`taskCreatedAt`、`sessionId` | 原样复制，三者同时匹配。老卡无主会话字段时以第一个关联会话为准 |
| `nodeId` | 在同一张卡的主会话内唯一。重复声明同一节点时隐藏该节点 |
| 外层 `runId`、`updatedAt` | 工具声明的本次运行及其起始时间。每次重跑都换 ID，先更新外层，再接收结果 |
| `receipts` | 可省略，每节点最多 32 条。只取同一运行 ID 中不早于本次起点的最新结果。同一最新时间的矛盾结果、缺失或无效的本次回执显示「未知」，并显示本次起点时间 |
| `status` | `planned` 待派发、`running` 运行中、`passed` 检查已通过、`failed` 检查未通过 |

- 两层 `updatedAt` 都用 UTC 毫秒时间，格式同示例。节点和运行 ID 会在界面显示，只能使用 1–48 个英文字母、数字、下划线或连字符，以字母或数字开头。用无敏感含义的短标识。禁止在任何字段放入命令、日志、凭据或路径。不要添加额外字段。
- 单文件 UTF-8 JSON，最多 256 KiB、256 个节点。使用普通文件，避免软链接或硬链接。仅允许当前用户访问。导出器应串行更新，在同一目录写临时文件后原子替换。重跑后迟到的旧回执只能追加到内层，**不得用旧快照覆盖当前运行声明**。看板只读当前快照，无法识别导出器回滚整个文件。
- 只有已开启此项的 DSH 看板所有者能请求 `GET /super-kanban/api/job-receipts?id=…&createdAt=…&updatedAt=…`。参数对应当前任务的 ID、创建时间和最近修改时间，任务版本不符时返回 409。响应只投影匹配的节点、运行 ID、状态和更新时间。回执不写入任务，不加入提示词、备份或同步。关闭开关会停止读取，导出文件仍由原工具管理。

## English quick reference

DSH only, off by default. In **Board settings → How tasks update → Background jobs**, enable **Show job receipts in task details** and save. On a task linked to a DSH session, choose **More task actions → Copy job link details**. Share the identifiers only with your trusted local adapter. Reopen the drawer or choose **Refresh receipts**. A check result never changes task acceptance or triggers a retry.

The synthetic example above shows the v1 snapshot format. Replace the first three job fields with the copied values. Write `job-receipts.json` atomically in the board storage directory. Use a unique node ID per card and primary session and a fresh run ID for every attempt. Only the latest matching receipt at or after the outer UTC timestamp counts. Missing or conflicting results show **Unknown**. Never let a late event overwrite the current run pointer. Use non-sensitive identifiers only. Keep commands, paths, logs and credentials out of this file.
